/**
 * Where a per-phase implementation review's file list starts (Issue #2135).
 *
 * A review of one plan phase used to list every file the branch had changed since it left the
 * local default branch, so a late phase's reviewer was handed every earlier phase's files. Now
 * the list starts at the commit where porch recorded the previous plan phase done, and the first
 * phase's at the branch's base. That commit is read from porch's own record: status.yaml, which
 * porch commits at every transition. Commit subjects are never parsed.
 *
 * The branch's base is the merge-base with the remote-tracking default branch when there is one,
 * else the local default branch: a local branch behind or ahead of the remote gives the wrong base.
 */

import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

export type PhaseScope =
  /** The phase's own files: from `start`, where porch recorded `previousPhase` done (null for the first phase). */
  | { kind: 'phase'; start: string; previousPhase: string | null; base: string }
  /** The whole branch, and why the phase's starting point is not known. */
  | { kind: 'branch'; base: string; reason: string };

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
}

/** The merge-base of HEAD and the default branch: its remote-tracking ref when there is one, else the local. */
export function branchBase(root: string, defaultBranch: string): string {
  let target = defaultBranch;
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${defaultBranch}^{commit}`]);
    target = `refs/remotes/origin/${defaultBranch}`;
  } catch {
    // No remote-tracking branch: the local one.
  }
  return git(root, ['merge-base', 'HEAD', target]).trim();
}

interface RecordedPhase {
  id: string;
  status: string;
}

function planPhases(content: string): RecordedPhase[] | null {
  const state = yaml.load(content) as { plan_phases?: unknown } | null;
  if (!state || !Array.isArray(state.plan_phases)) return null;
  return state.plan_phases.filter(
    (p): p is RecordedPhase => typeof p === 'object' && p !== null && typeof (p as RecordedPhase).id === 'string',
  );
}

/**
 * Where plan phase `phase`'s review starts. `statusPath` is the project's status.yaml. The phase
 * before it in porch's record must have been recorded complete (or skipped) in a commit on this
 * branch since its base; else, or when anything cannot be read, the whole branch, with why.
 */
export function phaseScope(root: string, statusPath: string, phase: string, defaultBranch: string): PhaseScope {
  const base = branchBase(root, defaultBranch);
  const branch = (reason: string): PhaseScope => ({ kind: 'branch', base, reason });
  let phases: RecordedPhase[] | null;
  try {
    phases = planPhases(git(root, ['show', `HEAD:${path.relative(root, statusPath).split(path.sep).join('/')}`]));
  } catch {
    return branch('porch\'s record (status.yaml) cannot be read from this branch\'s last commit');
  }
  const index = phases?.findIndex((p) => p.id === phase) ?? -1;
  if (!phases || index < 0) return branch(`porch's record has no plan phase "${phase}"`);
  if (index === 0) return { kind: 'phase', start: base, previousPhase: null, base };
  const previous = phases[index - 1].id;
  const relative = path.relative(root, statusPath).split(path.sep).join('/');
  // Oldest first: the first commit since the base whose record has the previous phase done.
  const commits = git(root, ['log', '--reverse', '--format=%H', `${base}..HEAD`, '--', relative]).split('\n').filter(Boolean);
  for (const commit of commits) {
    let recorded: RecordedPhase[] | null;
    try {
      recorded = planPhases(git(root, ['show', `${commit}:${relative}`]));
    } catch {
      continue;
    }
    const status = recorded?.find((p) => p.id === previous)?.status;
    if (status === 'complete' || status === 'skipped') return { kind: 'phase', start: commit, previousPhase: previous, base };
  }
  return branch(`porch's record does not show plan phase "${previous}" (the one before "${phase}") done on this branch`);
}
