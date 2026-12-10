/**
 * Spec 1229, contract 5 (S8): the GitHub, GitLab and Gitea `pr-merge` presets merge only the
 * named head when `CODEV_PR_HEAD_SHA` is given, and behave as before without it.
 *
 * Each preset runs for real under `sh`, with recording stubs of `gh`, `glab` and `tea` first on
 * PATH: the argument lists (and Gitea's request body) are what the stubs received. POSIX only,
 * as the `codev check` stub tests are. The one real-`gh` check reads `gh pr merge --help` in an
 * empty config directory, with no network and no account.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const FORGE_DIR = path.resolve(__dirname, '..', '..', 'scripts', 'forge');
const HEAD = '0123456789abcdef0123456789abcdef01234567';

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return null;
}

/** A stub that writes its arguments (one per line) and its stdin to `$STUB_OUT/<name>.*`, prints `$STUB_RESPONSE`, exits `$STUB_EXIT`. */
const STUB = (name: string): string => [
  '#!/bin/sh',
  `for a in "$@"; do printf '%s\\n' "$a"; done > "$STUB_OUT/${name}.args"`,
  `cat > "$STUB_OUT/${name}.stdin"`,
  'printf "%s" "$STUB_RESPONSE"',
  'exit "${STUB_EXIT:-0}"',
  '',
].join('\n');

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('Spec 1229 S8: pr-merge presets bind the head when CODEV_PR_HEAD_SHA is set', () => {
  let root: string;
  let bin: string;
  let out: string;

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-pr-merge-')));
    bin = path.join(root, 'bin');
    out = path.join(root, 'out');
    fs.mkdirSync(bin);
    fs.mkdirSync(out);
    for (const name of ['gh', 'glab', 'tea']) fs.writeFileSync(path.join(bin, name), STUB(name), { mode: 0o755 });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  interface Run {
    status: number | null;
    stderr: string;
    args: (stub: string) => string[];
    stdin: (stub: string) => string;
  }

  function runPreset(provider: string, opts: { head?: string; response?: string; exit?: number } = {}): Run {
    for (const file of fs.readdirSync(out)) fs.rmSync(path.join(out, file));
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      STUB_OUT: out,
      STUB_RESPONSE: opts.response ?? '',
      STUB_EXIT: String(opts.exit ?? 0),
      CODEV_PR_NUMBER: '42',
      CODEV_REPO: 'acme/widgets',
    };
    delete env.CODEV_PR_HEAD_SHA;
    if (opts.head !== undefined) env.CODEV_PR_HEAD_SHA = opts.head;
    const result = spawnSync('sh', [path.join(FORGE_DIR, provider, 'pr-merge.sh')], { cwd: root, env, input: '', encoding: 'utf-8' });
    const read = (file: string): string => fs.readFileSync(path.join(out, file), 'utf-8');
    return {
      status: result.status,
      stderr: result.stderr,
      args: (stub) => read(`${stub}.args`).split('\n').slice(0, -1),
      stdin: (stub) => read(`${stub}.stdin`),
    };
  }

  it('GitHub passes --match-head-commit <S> only when the variable is set', () => {
    const bound = runPreset('github', { head: HEAD });
    expect(bound.status).toBe(0);
    expect(bound.args('gh')).toEqual(['pr', 'merge', '42', '--merge', '--match-head-commit', HEAD]);

    const unbound = runPreset('github');
    expect(unbound.status).toBe(0);
    expect(unbound.args('gh')).toEqual(['pr', 'merge', '42', '--merge']);
  });

  it('GitHub passes the forge\'s refusal through as the exit code', () => {
    const refused = runPreset('github', { head: HEAD, exit: 1 });
    expect(refused.status).toBe(1);
  });

  it('GitLab passes --sha <S> only when the variable is set', () => {
    const bound = runPreset('gitlab', { head: HEAD });
    expect(bound.status).toBe(0);
    expect(bound.args('glab')).toEqual(['mr', 'merge', '42', '--yes', '--sha', HEAD]);

    const unbound = runPreset('gitlab');
    expect(unbound.status).toBe(0);
    expect(unbound.args('glab')).toEqual(['mr', 'merge', '42', '--yes']);
  });

  const withJq = onPath('jq') ? it : it.skip;

  withJq('Gitea POSTs head_commit_id through tea api when the variable is set; an empty answer is the merge', () => {
    const bound = runPreset('gitea', { head: HEAD });
    expect(bound.status).toBe(0);
    expect(bound.args('tea')).toEqual(['api', '-X', 'POST', '-d', '@-', 'repos/acme/widgets/pulls/42/merge']);
    expect(JSON.parse(bound.stdin('tea'))).toEqual({ Do: 'merge', head_commit_id: HEAD });
  });

  it('Gitea keeps tea pulls merge when the variable is unset', () => {
    const unbound = runPreset('gitea');
    expect(unbound.status).toBe(0);
    expect(unbound.args('tea')).toEqual(['pulls', 'merge', '42']);
  });

  withJq('Gitea treats a non-empty answer (tea api exits 0 on HTTP errors) as a refusal, printing it', () => {
    const refused = runPreset('gitea', { head: HEAD, response: '{"message":"head out of date"}' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`the merge of pull 42 at ${HEAD} was refused: {"message":"head out of date"}`);
  });

  withJq('Gitea fails when tea api itself fails', () => {
    const failed = runPreset('gitea', { head: HEAD, exit: 2 });
    expect(failed.status).toBe(1);
  });

  const withGh = onPath('gh') ? it : it.skip;

  withGh('the real gh pr merge --help lists --match-head-commit', () => {
    const home = path.join(root, 'gh-home');
    fs.mkdirSync(home, { recursive: true });
    const help = execFileSync('gh', ['pr', 'merge', '--help'], {
      encoding: 'utf-8',
      env: { PATH: process.env.PATH ?? '', HOME: home, GH_CONFIG_DIR: home, GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' },
    });
    expect(help).toContain('--match-head-commit');
  });
});
