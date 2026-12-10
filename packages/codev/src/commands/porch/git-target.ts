/**
 * Where a porch state record may be committed and pushed (Spec 1229, contract 8).
 *
 * Porch records every state change as a commit on the project's builder branch, and the record
 * reaches the base branch only through that branch's PR. So porch refuses to commit when:
 *
 * - HEAD is detached (there is no branch to carry the record);
 * - the current branch is a base branch: a default branch recorded by any remote
 *   (`refs/remotes/<remote>/HEAD`; in a fork workspace `origin/HEAD` is the upstream's);
 * - no remote records a default branch, since porch cannot tell the base apart and refuses
 *   rather than guess (unlike `resolveDefaultBranch`, which guesses `main` for a diff base,
 *   where a wrong guess costs a wrong diff and not a commit on the base);
 * - the repository has no remote, or the branch's push remote is `.` (a local upstream), as no
 *   remote would carry the record.
 *
 * Otherwise it pushes to the remote git itself would push the branch to:
 * `branch.<b>.pushRemote`, then `remote.pushDefault`, then `branch.<b>.remote`, then `origin`.
 * `-u` is passed only when the branch has no upstream yet, so a fork's configured upstream
 * (say `origin/main` with `pushRemote=fork`) is never rewritten.
 *
 * Every check runs before anything is written. A git read that fails for a reason other than
 * the answer it is asking for (not a repository, git missing) throws, naming the command; it is
 * never read as "no branch" or "no remote".
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface WriteTarget {
  /** The checked-out branch the record is committed on. */
  branch: string;
  /** Default branch names recorded by the repository's remotes, each with its remotes. */
  baseNames: Map<string, string[]>;
  /** The remote the branch is pushed to. */
  pushRemote: string;
  /** The config key the push remote came from, or `default` when it fell back to `origin`. */
  pushRemoteSource: string;
  /** Whether `<branch>@{upstream}` resolves. When it does not, the push sets it with `-u`. */
  hasUpstream: boolean;
}

export type WriteRefusalReason =
  | 'detached-head'
  | 'no-remote'
  | 'no-remote-head'
  | 'base-branch'
  | 'local-push-remote';

export type WriteTargetResult =
  | { ok: true; target: WriteTarget }
  | { ok: false; reason: WriteRefusalReason; message: string };

/** Thrown by porch's state writer when the write target refuses; nothing has been written. */
export class StateWriteRefusedError extends Error {
  constructor(readonly reason: WriteRefusalReason, message: string) {
    super(message);
    this.name = 'StateWriteRefusedError';
  }
}

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runGit(cwd: string, args: string[]): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, { cwd, windowsHide: true, encoding: 'utf-8' });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    if (typeof e.code === 'number') {
      return { code: e.code, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
    }
    throw new Error(`porch could not run git ${args.join(' ')} in ${cwd}: ${e.message ?? String(err)}`);
  }
}

/** Fail for any exit code the caller did not expect, naming the command and git's own words. */
function unexpected(cwd: string, args: string[], result: GitResult): Error {
  const detail = result.stderr.trim() || result.stdout.trim() || '(no output)';
  return new Error(`porch could not read git state in ${cwd}: git ${args.join(' ')} exited ${result.code}: ${detail}`);
}

/** A config value, or null when the key is unset (git exits 1). */
async function configValue(cwd: string, key: string): Promise<string | null> {
  const args = ['config', '--get', key];
  const result = await runGit(cwd, args);
  if (result.code === 0) return result.stdout.trim();
  if (result.code === 1) return null;
  throw unexpected(cwd, args, result);
}

/** The checked-out branch, or null for a detached HEAD (git exits 1). */
async function currentBranch(cwd: string): Promise<string | null> {
  const args = ['symbolic-ref', '-q', '--short', 'HEAD'];
  const result = await runGit(cwd, args);
  if (result.code === 0) return result.stdout.trim();
  if (result.code === 1) return null;
  throw unexpected(cwd, args, result);
}

async function remoteNames(cwd: string): Promise<string[]> {
  const args = ['remote'];
  const result = await runGit(cwd, args);
  if (result.code !== 0) throw unexpected(cwd, args, result);
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * The default branches recorded by remotes: each `refs/remotes/<remote>/HEAD` symref with its
 * `refs/remotes/<remote>/` prefix removed, mapped to the remotes that record it.
 */
async function recordedBaseNames(cwd: string): Promise<Map<string, string[]>> {
  // Only each remote's HEAD: `**` crosses the slashes a remote's name may hold (`up/stream`),
  // which a single `*` does not, and the full ref list is never read on a state write.
  const args = ['for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/**/HEAD'];
  const result = await runGit(cwd, args);
  if (result.code !== 0) throw unexpected(cwd, args, result);
  const names = new Map<string, string[]>();
  for (const line of result.stdout.split('\n')) {
    const [refname, symref] = line.trim().split(' ');
    if (!refname || !symref || !refname.endsWith('/HEAD')) continue;
    const prefix = refname.slice(0, -'HEAD'.length);
    const remote = prefix.slice('refs/remotes/'.length, -1);
    if (!symref.startsWith(prefix)) {
      throw new Error(
        `porch could not read the default branch of remote ${remote} in ${cwd}: ${refname} points at ` +
        `${symref}, outside ${prefix}. Repair it with: git remote set-head ${remote} --auto`,
      );
    }
    const name = symref.slice(prefix.length);
    names.set(name, [...(names.get(name) ?? []), remote]);
  }
  return names;
}

async function resolvePushRemote(cwd: string, branch: string): Promise<{ remote: string; source: string }> {
  for (const key of [`branch.${branch}.pushRemote`, 'remote.pushDefault', `branch.${branch}.remote`]) {
    const value = await configValue(cwd, key);
    if (value) return { remote: value, source: key };
  }
  return { remote: 'origin', source: 'default' };
}

async function hasUpstream(cwd: string, branch: string): Promise<boolean> {
  const result = await runGit(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`]);
  return result.code === 0;
}

/** Resolve where porch may commit and push a state record in `checkout`, or why it may not. */
export async function resolveWriteTarget(checkout: string): Promise<WriteTargetResult> {
  const branch = await currentBranch(checkout);
  if (branch === null) {
    return {
      ok: false,
      reason: 'detached-head',
      message: [
        'porch will not record a state change on a detached HEAD.',
        `  Checkout: ${checkout}`,
        "  A state record is committed on the project's builder branch and reaches the base through its PR.",
        '  Check out the builder branch (git switch <branch>) and run the command again.',
      ].join('\n'),
    };
  }

  const remotes = await remoteNames(checkout);
  if (remotes.length === 0) {
    return {
      ok: false,
      reason: 'no-remote',
      message: [
        'porch will not record a state change: this repository has no remote.',
        `  Branch:   ${branch}`,
        `  Checkout: ${checkout}`,
        '  Porch pushes each state record so that it can reach the base through a PR, and that needs a remote.',
        '  Add one (git remote add origin <url>) and run the command again.',
      ].join('\n'),
    };
  }

  const baseNames = await recordedBaseNames(checkout);
  if (baseNames.size === 0) {
    const remote = remotes.includes('origin') ? 'origin' : remotes[0];
    return {
      ok: false,
      reason: 'no-remote-head',
      message: [
        'porch will not record a state change: no remote records a default branch, so porch cannot tell',
        'whether this branch is the base. It refuses rather than guess, as a wrong guess could commit on the base.',
        `  Branch:   ${branch}`,
        `  Checkout: ${checkout}`,
        `  Record ${remote}'s default branch, then run the command again. Either:`,
        `    offline: git symbolic-ref refs/remotes/${remote}/HEAD refs/remotes/${remote}/<default-branch>`,
        `    online:  git remote set-head ${remote} --auto`,
      ].join('\n'),
    };
  }

  const recordedBy = baseNames.get(branch);
  if (recordedBy) {
    const refs = recordedBy.map((remote) => `refs/remotes/${remote}/HEAD`).join(', ');
    return {
      ok: false,
      reason: 'base-branch',
      message: [
        `porch will not commit a state change on the base branch ${branch}.`,
        `  Branch:   ${branch} (the default branch recorded by ${refs})`,
        `  Checkout: ${checkout}`,
        "  A state record reaches the base only through a PR. Run the command from the project's builder worktree.",
      ].join('\n'),
    };
  }

  const push = await resolvePushRemote(checkout, branch);
  if (push.remote === '.') {
    return {
      ok: false,
      reason: 'local-push-remote',
      message: [
        `porch will not push a state change to "." (a local upstream, from ${push.source}).`,
        `  Branch:   ${branch}`,
        `  Checkout: ${checkout}`,
        '  The record needs a remote to reach the base. Point the branch at a remote with',
        `  git config branch.${branch}.pushRemote <remote>, and run the command again.`,
      ].join('\n'),
    };
  }

  return {
    ok: true,
    target: {
      branch,
      baseNames,
      pushRemote: push.remote,
      pushRemoteSource: push.source,
      hasUpstream: await hasUpstream(checkout, branch),
    },
  };
}
