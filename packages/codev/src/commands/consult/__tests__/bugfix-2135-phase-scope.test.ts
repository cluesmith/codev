/**
 * Issue #2135: a per-phase implementation review (`consult --type impl --plan-phase <p>`) lists
 * that phase's files only, from the commit where porch recorded the previous phase done (read
 * from status.yaml's history, never from commit subjects), and the first phase's from the
 * branch's base. The base is the merge-base with the remote-tracking default branch, so a stale
 * local one changes nothing. With no record of the previous phase done, the whole branch is
 * listed and the prompt says why.
 *
 * A fixture repository: a branch with three plan phases, each reviewed at the commit it would be
 * (its work committed, before porch records it complete).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { _resolveBuilderQuery as resolveBuilderQuery } from '../index.js';

let root: string;
const at: Record<string, string> = {};
const STATUS = 'codev/projects/42-three-phases/status.yaml';

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(file: string, content: string, subject: string): string {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
  git('add', file);
  git('commit', '-q', '-m', subject);
  return git('rev-parse', 'HEAD');
}

/** porch's record, with each phase's status. */
function status(p1: string, p2: string, p3: string, current: string): string {
  return [
    "id: '42'",
    'title: three phases',
    'protocol: spir',
    'phase: implement',
    `current_plan_phase: ${current}`,
    'plan_phases:',
    `  - { id: p1, title: One, status: ${p1} }`,
    `  - { id: p2, title: Two, status: ${p2} }`,
    `  - { id: p3, title: Three, status: ${p3} }`,
    '',
  ].join('\n');
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2135-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  at.stale = commit('base.txt', 'base\n', 'base');
  // The remote's default branch is one commit ahead of the local main, which stays stale.
  at.base = commit('upstream.txt', 'upstream\n', 'upstream');
  git('update-ref', 'refs/remotes/origin/main', at.base);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('checkout', '-q', '-b', 'builder/spir-42');
  git('branch', '-f', 'main', at.stale);

  commit(STATUS, status('in_progress', 'pending', 'pending', 'p1'), 'chore(porch): 42 init');
  at.w1 = commit('one.ts', 'one\n', 'phase one work');
  // Subjects that name the wrong phase: only status.yaml's contents count.
  at.t1 = commit(STATUS, status('complete', 'in_progress', 'pending', 'p2'), 'chore(porch): 42 p3 phase-transition');
  at.w2 = commit('two.ts', 'two\n', 'phase two work, p2 complete');
  at.t2 = commit(STATUS, status('complete', 'complete', 'in_progress', 'p3'), 'chore(porch): 42 p1 phase-transition');
  at.w3 = commit('three.ts', 'three\n', 'phase three work');
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** The impl review prompt for `planPhase`, at commit `sha` (a detached checkout). */
async function promptAt(sha: string, planPhase?: string): Promise<string> {
  git('checkout', '-q', '--detach', sha);
  return resolveBuilderQuery(root, 'impl', { projectId: '42', planPhase } as Parameters<typeof resolveBuilderQuery>[2]);
}

function fileList(prompt: string): string[] {
  const list = prompt.split('### File List\n')[1]?.split('\n\n')[0] ?? '';
  return list.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2)).sort();
}

const short = (sha: string) => git('rev-parse', '--short', sha);

describe('consult: a phase review lists that phase\'s files (#2135)', () => {
  it('the first phase starts at the branch\'s base', async () => {
    const prompt = await promptAt(at.w1, 'p1');
    expect(fileList(prompt)).toEqual([STATUS, 'one.ts']);
    expect(prompt).toContain(`These are plan phase "p1"'s files: changed since the branch's base ${short(at.base)} (it is the first phase).`);
  });

  it('a later phase starts where porch recorded the previous phase done, and counts what earlier phases changed', async () => {
    const second = await promptAt(at.w2, 'p2');
    expect(fileList(second)).toEqual(['two.ts']);
    expect(second).toContain(`These are plan phase "p2"'s files: changed since ${short(at.t1)}, where porch recorded plan phase "p1" done.`);
    expect(second).toContain(`Earlier phases changed 2 files, not listed; \`git diff --stat ${short(at.base)} ${short(at.t1)}\` lists them.`);
    expect(second).toContain('The files above are the canonical scope of this phase\'s review.');

    const third = await promptAt(at.w3, 'p3');
    expect(fileList(third)).toEqual(['three.ts']);
    expect(third).toContain(`changed since ${short(at.t2)}, where porch recorded plan phase "p2" done.`);
    expect(third).toContain('Earlier phases changed 3 files, not listed;');
  });

  it('a stale local default branch changes nothing: the base is the remote-tracking branch\'s', async () => {
    expect(fileList(await promptAt(at.w1, 'p1'))).not.toContain('upstream.txt');
    // The whole-branch review (no plan phase) too.
    const whole = await promptAt(at.w3);
    expect(fileList(whole)).toEqual([STATUS, 'one.ts', 'three.ts', 'two.ts']);
    expect(whole).not.toContain('These are plan phase');
  });

  it('with no record of the previous phase done, lists the whole branch and says why', async () => {
    // At w1, porch has not yet recorded p1 done, so p2's start is not known.
    const prompt = await promptAt(at.w1, 'p2');
    expect(fileList(prompt)).toEqual([STATUS, 'one.ts']);
    expect(prompt).toContain(
      `This is the whole branch's file list, since its base ${short(at.base)}: where plan phase "p2" starts is not known `
        + '(porch\'s record does not show plan phase "p1" (the one before "p2") done on this branch).',
    );
    const unknown = await promptAt(at.w3, 'p9');
    expect(unknown).toContain('(porch\'s record has no plan phase "p9")');
  });
});
