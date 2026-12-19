/**
 * Spec 2458: `porch progress [id] <percent>` records the builder's own estimate in a file of
 * porch's own beside `status.yaml`, out of git.
 *
 * Real git (`helpers/real-repo.ts`): the project sits on a builder branch in a scratch clone with a
 * bare `origin`, so "nothing git sees" is git's own answer: an empty `status --porcelain`, the same
 * HEAD, the same pushed tip. Tower is never reached: the client porch notifies after a command is
 * mocked here.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { cli, progress, status } from '../index.js';
import { next } from '../next.js';
import { writeState, getStatusPath } from '../state.js';
import type { ProjectState } from '../types.js';
import { estimatePath, readEstimate } from '../../../lib/builder-estimate.js';
import { useRealRepo, type RealRepo } from './helpers/real-repo.js';

const refreshOverview = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../../agent-farm/lib/tower-client.js', () => ({
  TowerClient: class { refreshOverview = refreshOverview; },
}));

const ID = '2458';
const TITLE = 'estimate';
const BRANCH = 'builder/aspir-2458';

const PROTOCOL = {
  name: 'spec2458-proto',
  version: '1.0.0',
  phases: [
    { id: 'implement', name: 'Implement', type: 'once', checks: { lint: 'true' }, next: 'review' },
    { id: 'review', name: 'Review', type: 'once', gate: 'pr', next: null },
  ],
};

function projectState(): ProjectState {
  return {
    id: ID,
    title: TITLE,
    protocol: 'spec2458-proto',
    phase: 'implement',
    plan_phases: [],
    current_plan_phase: null,
    gates: { pr: { status: 'pending' } },
    iteration: 1,
    build_complete: false,
    history: [],
    started_at: '2026-12-18T06:00:00.000Z',
    updated_at: '2026-12-18T06:00:00.000Z',
  };
}

/** The protocol on `main`, pushed; the builder branch carrying the project, pushed with tracking. */
function seedProject(repo: RealRepo): void {
  repo.commit(repo.checkout, { 'codev/protocols/spec2458-proto/protocol.json': JSON.stringify(PROTOCOL, null, 2) }, 'protocol');
  repo.git(repo.checkout, 'push', '-q', 'origin', 'main');
  repo.cutBranch(BRANCH);
  writeState(statusPath(repo), projectState());
  repo.git(repo.checkout, 'add', '--', 'codev/projects');
  repo.git(repo.checkout, 'commit', '-q', '-m', `chore(porch): ${ID} seed`);
  repo.git(repo.checkout, 'push', '-q', '-u', 'origin', BRANCH);
}

function statusPath(repo: RealRepo, root = repo.checkout): string {
  return getStatusPath(root, ID, TITLE);
}

function projectDir(repo: RealRepo, root = repo.checkout): string {
  return path.dirname(statusPath(repo, root));
}

function head(repo: RealRepo): string {
  return repo.git(repo.checkout, 'rev-parse', 'HEAD').trim();
}

/** What git sees: the porcelain status (untracked included), HEAD, and the pushed tip. */
function gitView(repo: RealRepo): { porcelain: string; head: string; tip: string | null; untracked: string } {
  return {
    porcelain: repo.git(repo.checkout, 'status', '--porcelain', '--untracked-files=all').trim(),
    head: head(repo),
    tip: repo.tip(repo.origin, BRANCH),
    untracked: repo.git(repo.checkout, 'ls-files', '--others', '--exclude-standard').trim(),
  };
}

async function runCli(repo: RealRepo, args: string[]): Promise<{ exited: number | null; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  let exited: number | null = null;
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.map(String).join(' ')); });
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    if (exited === null) exited = code ?? 0;
    throw new Error('__process_exit__');
  }) as never);
  const cwd = process.cwd();
  try {
    process.chdir(repo.checkout);
    await cli(args).catch(() => { /* __process_exit__ */ });
  } finally {
    process.chdir(cwd);
    vi.restoreAllMocks();
  }
  // eslint-disable-next-line no-control-regex
  const strip = (lines: string[]) => lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
  return { exited, out: strip(out), err: strip(err) };
}

async function statusText(repo: RealRepo): Promise<string> {
  const out: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
  try {
    await status(repo.checkout, ID);
  } finally {
    log.mockRestore();
  }
  // eslint-disable-next-line no-control-regex
  return out.join('\n').replace(/\u001b\[[0-9;]*m/g, '');
}

describe('Spec 2458: porch progress', () => {
  const realRepo = useRealRepo();
  afterEach(() => {
    vi.restoreAllMocks();
    refreshOverview.mockClear();
  });

  it('records each of the eleven figures, with when it was set', async () => {
    const repo = realRepo();
    seedProject(repo);
    for (const value of [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) {
      const before = Date.now();
      const result = await runCli(repo, ['progress', ID, String(value)]);
      expect(result.exited, result.err).toBeNull();
      expect(result.out).toContain(`Estimate recorded: ${value}%`);
      const record = readEstimate(projectDir(repo));
      expect(record?.estimate).toBe(value);
      expect(Date.parse(record!.setAt)).toBeGreaterThanOrEqual(before - 1000);
    }
  });

  it('takes the id from the worktree when given only the figure', async () => {
    const repo = realRepo();
    seedProject(repo);
    // Run from inside a builder worktree's path shape: the id is detected from codev/projects.
    const result = await runCli(repo, ['progress', '40']);
    expect(result.exited, result.err).toBeNull();
    expect(readEstimate(projectDir(repo))?.estimate).toBe(40);
  });

  it.each([['45'], ['40%'], ['-10'], ['110'], ['040'], ['4e1'], ['']])('refuses %j, exit 1, writing nothing', async (value) => {
    const repo = realRepo();
    seedProject(repo);
    const result = await runCli(repo, ['progress', ID, value]);
    expect(result.exited).toBe(1);
    expect(result.err).toMatch(/0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100/);
    expect(fs.existsSync(path.join(projectDir(repo), 'local'))).toBe(false);
  });

  it('leaves an existing figure unchanged when it refuses one', async () => {
    const repo = realRepo();
    seedProject(repo);
    await runCli(repo, ['progress', ID, '40']);
    const before = fs.readFileSync(estimatePath(projectDir(repo)), 'utf-8');
    const result = await runCli(repo, ['progress', ID, '45']);
    expect(result.exited).toBe(1);
    expect(fs.readFileSync(estimatePath(projectDir(repo)), 'utf-8')).toBe(before);
  });

  it('gives usage for no figure, too many arguments, or an unknown flag', async () => {
    const repo = realRepo();
    seedProject(repo);
    for (const args of [['progress'], ['progress', ID, '40', '50'], ['progress', ID, '40', '--force']]) {
      const result = await runCli(repo, args);
      expect(result.exited, args.join(' ')).toBe(1);
      expect(result.err).toContain('Usage: porch progress [id] <percent>');
    }
    expect(fs.existsSync(path.join(projectDir(repo), 'local'))).toBe(false);
  });

  it('refuses a bad figure as a bad figure, even where no project can be found', async () => {
    const repo = realRepo();
    // No project in this checkout, so auto-detection would fail: the figure is checked first.
    const result = await runCli(repo, ['progress', '45']);
    expect(result.exited).toBe(1);
    expect(result.err).toMatch(/"45" is not an estimate.*0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100/);
  });

  it('refuses an unknown project', async () => {
    const repo = realRepo();
    seedProject(repo);
    const result = await runCli(repo, ['progress', '9999', '40']);
    expect(result.exited).toBe(1);
    expect(result.err).toContain('Project 9999 not found.');
  });

  it('may go down, and a repeat moves only the time', async () => {
    const repo = realRepo();
    seedProject(repo);
    await progress(repo.checkout, ID, '60');
    await progress(repo.checkout, ID, '30');
    expect(readEstimate(projectDir(repo))?.estimate).toBe(30);
    const first = readEstimate(projectDir(repo))!;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await progress(repo.checkout, ID, '30');
    const second = readEstimate(projectDir(repo))!;
    expect(second.estimate).toBe(30);
    expect(Date.parse(second.setAt)).toBeGreaterThan(Date.parse(first.setAt));
  });

  it('asks Tower to refresh its views, as other state-changing commands do', async () => {
    const repo = realRepo();
    seedProject(repo);
    await runCli(repo, ['progress', ID, '40']);
    expect(refreshOverview).toHaveBeenCalledTimes(1);
  });

  it('changes nothing git sees and never touches status.yaml', async () => {
    const repo = realRepo();
    seedProject(repo);
    const before = gitView(repo);
    const statusBefore = fs.readFileSync(statusPath(repo), 'utf-8');
    expect(before.porcelain).toBe('');

    await runCli(repo, ['progress', ID, '40']);
    await runCli(repo, ['progress', ID, '30']);

    expect(gitView(repo)).toEqual(before);
    expect(fs.readFileSync(statusPath(repo), 'utf-8')).toBe(statusBefore);
    expect(fs.readFileSync(path.join(projectDir(repo), 'local', '.gitignore'), 'utf-8')).toBe('*\n');
  });

  it('changes nothing git sees after the final record a merge task names', async () => {
    const repo = realRepo();
    seedProject(repo);
    // Porch's final record: committed and pushed, the head the merge task binds to.
    const state = projectState();
    state.phase = 'verified';
    writeState(statusPath(repo), state);
    repo.git(repo.checkout, 'commit', '-q', '-am', `chore(porch): ${ID} protocol complete`);
    repo.git(repo.checkout, 'push', '-q', 'origin', BRANCH);
    const named = gitView(repo);

    await runCli(repo, ['progress', ID, '100']);

    expect(gitView(repo)).toEqual(named);
    expect(readEstimate(projectDir(repo))?.estimate).toBe(100);
  });

  it('resolves the project as every porch command does: from the root, the builder worktree holding it', async () => {
    const repo = realRepo();
    seedProject(repo);
    // A builder worktree under the root holding the same project (a plain copy is enough here:
    // findStatusPath reads the folders, not git).
    const worktree = path.join(repo.checkout, '.builders', 'aspir-2458');
    fs.mkdirSync(path.dirname(statusPath(repo, worktree)), { recursive: true });
    fs.copyFileSync(statusPath(repo), statusPath(repo, worktree));

    await progress(repo.checkout, ID, '70');

    expect(readEstimate(projectDir(repo, worktree))?.estimate).toBe(70);
    expect(fs.existsSync(path.join(projectDir(repo), 'local'))).toBe(false);
  });

  it('an ordinary once-phase task ends with the estimate section, after its checks and the porch done line', async () => {
    const repo = realRepo();
    seedProject(repo);
    const result = await next(repo.checkout, ID);
    expect(result.status).toBe('tasks');
    const description = result.tasks![0].description;
    expect(description).toContain('After completing the work, run these checks:\n- lint');
    expect(description).toContain(`When complete, run: porch done ${ID}`);
    const section = description.indexOf('## Your estimate');
    expect(section).toBeGreaterThan(description.indexOf('After completing the work, run these checks:'));
    expect(section).toBeGreaterThan(description.indexOf(`When complete, run: porch done ${ID}`));
    expect(description.split('## Your estimate')).toHaveLength(2);
    expect(description.trimEnd()).toMatch(new RegExp(`## Your estimate\\n\\nRun \`porch progress ${ID} <percent>\`[^]*in your messages to the architect\\.$`));
  });

  it('porch status shows the figure, or says it is not set', async () => {
    const repo = realRepo();
    seedProject(repo);
    expect(await statusText(repo)).toContain('estimate: not set');
    await progress(repo.checkout, ID, '40');
    expect(await statusText(repo)).toMatch(/estimate: 40% \(set \d{4}-\d{2}-\d{2}T[\d:.]+Z\)/);
  });
});
