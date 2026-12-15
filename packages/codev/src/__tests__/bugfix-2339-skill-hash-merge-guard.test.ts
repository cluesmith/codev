/**
 * #2339: generate-skill-hashes reads skill history from HEAD. Mid-merge HEAD is still this
 * branch's commit, so a run then silently drops the versions only the other side has. The
 * script refuses while a merge, rebase or cherry-pick is in progress, and a clean tree still
 * generates. Every case runs the real script in a throwaway repository made here.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { hashSkillFiles } from '../lib/skill-refresh.js';
import { SKILL_PROVIDERS } from '../lib/scaffold.js';

const packageRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const repoRoot = path.join(packageRoot, '..', '..');
const script = path.join(packageRoot, 'scripts', 'generate-shipped-skill-hashes.mts');
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

const SKILL = 'codev-skeleton/.claude/skills/demo/SKILL.md';
const OUT = 'packages/codev/src/lib/shipped-skill-hashes.ts';
const hashOf = (content: string) => hashSkillFiles([{ path: 'SKILL.md', content }]);

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b2339-'));
  made.push(dir);
  return dir;
}

/** Run git in `cwd`; a conflict is expected of some commands, so only `ok` ones must succeed. */
function git(cwd: string, args: string[], ok = true): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, GIT_EDITOR: 'true' } });
  if (ok && result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}

function write(dir: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
}

/**
 * A repo laid out as the generator reads it: the demo skill changed on `main` and on `other`
 * from a shared base, so bringing `other` in conflicts on SKILL.md.
 */
function makeRepo(): string {
  const dir = tempDir();
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@test.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  for (const provider of SKILL_PROVIDERS) write(dir, `codev-skeleton/.${provider}/skills/demo/SKILL.md`, 'base\n');
  for (const doc of ['CLAUDE.md', 'AGENTS.md']) {
    write(dir, `codev-skeleton/templates/${doc}`, fs.readFileSync(path.join(repoRoot, 'codev-skeleton/templates', doc), 'utf-8'));
  }
  fs.mkdirSync(path.join(dir, 'packages/codev/src/lib'), { recursive: true });
  git(dir, ['add', 'codev-skeleton']);
  git(dir, ['commit', '-q', '-m', 'base']);
  git(dir, ['checkout', '-q', '-b', 'other']);
  write(dir, SKILL, 'other side\n');
  git(dir, ['commit', '-q', '-am', 'other side']);
  git(dir, ['checkout', '-q', 'main']);
  write(dir, SKILL, 'this side\n');
  git(dir, ['commit', '-q', '-am', 'this side']);
  return dir;
}

function generate(cwd: string) {
  return spawnSync(process.execPath, ['--import', tsxLoader, script], { cwd, encoding: 'utf-8' });
}

const IN_PROGRESS = [
  { what: 'merge', start: ['merge', 'other'], message: 'A merge is in progress: commit the merge, then run generate-skill-hashes again.' },
  { what: 'cherry-pick', start: ['cherry-pick', 'other'], message: 'A cherry-pick is in progress: commit it, then run generate-skill-hashes again.' },
  { what: 'rebase', start: ['rebase', 'other'], message: 'A rebase is in progress: finish it, then run generate-skill-hashes again.' },
  { what: 'rebase --apply', start: ['rebase', '--apply', 'other'], message: 'A rebase or git am is in progress: finish it, then run generate-skill-hashes again.' },
];

describe('generate-skill-hashes with an operation in progress (#2339)', () => {
  it.each(IN_PROGRESS)('refuses during a $what, saying what to do, and writes nothing', ({ start, message }) => {
    const dir = makeRepo();
    git(dir, start, false);

    const result = generate(dir);

    expect(result.status).toBe(1);
    expect(result.stderr.split('\n')).toContain(message);
    expect(fs.existsSync(path.join(dir, OUT))).toBe(false);
  }, 30_000);

  it('refuses during a merge in a linked worktree, whose git data is kept elsewhere', () => {
    const dir = makeRepo();
    const linked = path.join(tempDir(), 'linked');
    git(dir, ['worktree', 'add', '-q', '-b', 'linked', linked, 'main']);
    fs.mkdirSync(path.join(linked, 'packages/codev/src/lib'), { recursive: true }); // untracked, so not checked out
    git(linked, ['merge', 'other'], false);

    const result = generate(linked);

    expect(result.status).toBe(1);
    expect(result.stderr.split('\n')).toContain(IN_PROGRESS[0].message);
    expect(fs.existsSync(path.join(linked, OUT))).toBe(false);
  }, 30_000);

  it('lists the other side once the merge it refused is committed', () => {
    const dir = makeRepo();
    git(dir, ['merge', 'other'], false);
    write(dir, SKILL, 'merged\n');
    git(dir, ['add', SKILL]);
    expect(generate(dir).status).toBe(1);

    git(dir, ['commit', '-q', '--no-edit']);
    const result = generate(dir);

    expect(result.status).toBe(0);
    const out = fs.readFileSync(path.join(dir, OUT), 'utf-8');
    for (const version of ['base\n', 'this side\n', 'other side\n', 'merged\n']) expect(out).toContain(`'${hashOf(version)}'`);
  }, 30_000);
});

describe('generate-skill-hashes on a clean tree (#2339)', () => {
  it('generates every version in history and the working tree, as before', () => {
    const dir = makeRepo();
    write(dir, SKILL, 'edited, not committed\n');

    const result = generate(dir);

    expect(result.status).toBe(0);
    const out = fs.readFileSync(path.join(dir, OUT), 'utf-8');
    expect(out).toContain('export const SHIPPED_SKILL_HASHES');
    for (const version of ['base\n', 'this side\n', 'edited, not committed\n']) expect(out).toContain(`'${hashOf(version)}'`);
    expect(out).not.toContain(`'${hashOf('other side\n')}'`);
    expect(fs.existsSync(path.join(dir, 'packages/codev/src/lib/shipped-root-doc-hashes.ts'))).toBe(true);
  }, 30_000);
});
