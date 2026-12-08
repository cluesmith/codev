/**
 * Bugfix #2101: `afx spawn <n> --resume` fetched the issue from the forge before
 * it resumed, so on a machine whose forge CLI was absent or signed out a builder
 * could not be resumed, though its worktree and porch record were all there.
 *
 * The forge is now asked only when its answer is needed:
 *   - a resumable conversation keeps the prompt it was spawned with, so the
 *     resume fetches nothing and names the builder from its porch project;
 *   - a resume with no conversation rebuilds the prompt, which carries the
 *     issue, so it fetches, and a failed fetch is fatal and says why.
 *
 * Also #782 (adjacent): a resume without --protocol dispatches on the protocol
 * read from the worktree, so a PIR worktree no longer dies "Spec not found" and
 * a BUGFIX one no longer runs through the spec handler.
 *
 * Drives the real spawn() against a temp git workspace with real worktrees, the
 * protocol files copied in, and a fake forge command that records every call.
 * Only the Tower-facing steps are faked: the PTY start, the db row, and which
 * conversation the harness reports for the worktree.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

type Session = { sessionId: string; args: string[]; scriptFragment: string };

const holder = vi.hoisted(() => ({
  session: null as Session | null,
  started: [] as Array<{ prompt: string; resume: unknown }>,
  rows: [] as Array<{ name: string; type: string }>,
}));

// Which conversation the builder harness finds for the worktree.
vi.mock('../utils/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/index.js')>();
  return { ...actual, getBuilderHarness: () => ({ buildResume: () => holder.session }) };
});

// The PTY start (Tower).
vi.mock('../commands/spawn-worktree.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../commands/spawn-worktree.js')>();
  return {
    ...actual,
    startBuilderSession: async (...args: unknown[]) => {
      holder.started.push({ prompt: args[4] as string, resume: args[7] });
      return { terminalId: 'term-2101' };
    },
  };
});

// The builder row (global.db).
vi.mock('../state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state.js')>();
  return { ...actual, upsertBuilder: (row: { name: string; type: string }) => { holder.rows.push(row); } };
});

const { spawn } = await import('../commands/spawn.js');

const repoRoot = resolve(__dirname, '..', '..', '..', '..', '..');
const SESSION: Session = { sessionId: '2101abcd-0000-4000-8000-000000000000', args: [], scriptFragment: '--resume 2101abcd' };
const ISSUE = { title: 'Resume needs the forge', body: 'BODY-OF-ISSUE-2101' };

let ws: string;
let forgeLog: string;
let originalCwd: string;
let originalHome: string | undefined;
let errorSpy: ReturnType<typeof vi.spyOn>;

function git(args: string[], cwd = ws): void {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

/** Point `forge.issue-view` at a script that logs each call, then answers or fails. */
function useForge(mode: 'ok' | 'fail'): void {
  const script = join(ws, '..', 'fake-forge.cjs');
  writeFileSync(script, [
    `require('fs').appendFileSync(${JSON.stringify(forgeLog)}, 'issue-view ' + process.env.CODEV_ISSUE_ID + '\\n');`,
    mode === 'fail'
      ? `process.stderr.write('gh: not logged in\\n'); process.exit(1);`
      : `process.stdout.write(${JSON.stringify(JSON.stringify(ISSUE))});`,
  ].join('\n'));
  writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({
    forge: { 'issue-view': `"${process.execPath}" "${script}"` },
  }));
}

function forgeCalls(): string[] {
  return existsSync(forgeLog) ? readFileSync(forgeLog, 'utf-8').trim().split('\n') : [];
}

/** A builder's worktree as a spawn left it: a real git worktree holding its porch project. */
function addWorktree(dir: string, porchDir?: string): void {
  git(['worktree', 'add', '-q', join('.builders', dir), '-b', `builder/${dir}`]);
  if (porchDir) {
    const project = join(ws, '.builders', dir, 'codev', 'projects', porchDir);
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'status.yaml'), `id: x\nprotocol: x\nphase: x\n`);
  }
}

/** The fatal message spawn printed before exiting. */
function fatalMessage(): string {
  return errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
}

beforeEach(() => {
  originalCwd = process.cwd();
  originalHome = process.env.HOME;
  const root = mkdtempSync(join(tmpdir(), 'bugfix-2101-'));
  ws = join(root, 'ws');
  forgeLog = join(root, 'forge-calls.log');
  mkdirSync(join(ws, '.codev'), { recursive: true });
  for (const dir of ['roles', 'protocols/bugfix', 'protocols/pir', 'protocols/spir']) {
    cpSync(join(repoRoot, 'codev-skeleton', dir), join(ws, 'codev', dir), { recursive: true });
  }
  git(['init', '-q']);
  git(['config', 'user.email', 'test@test.local']);
  git(['config', 'user.name', 'Test']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(ws, '.gitignore'), '.builders/\n.codev/\n');
  git(['add', '.gitignore', 'codev']);
  git(['commit', '-q', '-m', 'init']);
  // Isolate HOME so a developer's ~/.codev/config.json cannot supply its own forge.
  process.env.HOME = root;
  process.chdir(ws);
  holder.session = null;
  holder.started = [];
  holder.rows = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  rmSync(join(ws, '..'), { recursive: true, force: true });
});

describe('a resumed conversation needs nothing from the forge (#2101)', () => {
  it('BUGFIX: resumes with the forge signed out, never runs it, names the builder from its porch project', async () => {
    addWorktree('bugfix-2101', 'bugfix-2101-resume-needs-the-forge');
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(holder.started).toHaveLength(1);
    expect(holder.started[0].resume).toBe(SESSION);
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101: resume-needs-the-forge', type: 'bugfix' })]);
  });

  it('spec handler, no spec file (the reported spike case): resumes without the forge, named from its porch project', async () => {
    addWorktree('spir-2101', '2101-resume-needs-the-forge');
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'spir', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(holder.started[0].resume).toBe(SESSION);
    expect(holder.rows).toEqual([expect.objectContaining({ name: '2101-resume-needs-the-forge', type: 'spec' })]);
  });

  it('a worktree with two porch projects for the id is named by the bare issue, not a guess', async () => {
    addWorktree('bugfix-2101', 'bugfix-2101-first-title');
    mkdirSync(join(ws, '.builders', 'bugfix-2101', 'codev', 'projects', 'bugfix-2101-second-title'));
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101' })]);
  });

  it('a worktree with no porch project is named by the bare issue', async () => {
    addWorktree('bugfix-2101');
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual([]);
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'Bugfix #2101' })]);
  });
});

describe('a resume that must rebuild the prompt still needs the issue (#2101)', () => {
  it('BUGFIX: a failed fetch is fatal, says the issue is needed to rebuild the prompt, and names the command', async () => {
    addWorktree('bugfix-2101', 'bugfix-2101-resume-needs-the-forge');
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true }))
      .rejects.toThrow('process.exit(1)');

    expect(forgeCalls()).toEqual(['issue-view 2101']);
    expect(fatalMessage()).toContain('Failed to fetch issue #2101, needed to rebuild the builder prompt');
    expect(fatalMessage()).toContain(`The 'issue-view' forge command failed: "${process.execPath}"`);
    expect(holder.started).toEqual([]);
    expect(holder.rows).toEqual([]);
  });

  it('spec handler, no spec file: a failed fetch is fatal with the same reason', async () => {
    addWorktree('spir-2101', '2101-resume-needs-the-forge');
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'spir', resume: true, noRole: true }))
      .rejects.toThrow('process.exit(1)');

    expect(fatalMessage()).toContain('Failed to fetch issue #2101, needed to rebuild the builder prompt');
    expect(holder.started).toEqual([]);
  });

  it('BUGFIX: with the forge working, the rebuilt prompt carries the issue', async () => {
    addWorktree('bugfix-2101', 'bugfix-2101-resume-needs-the-forge');
    useForge('ok');

    await spawn({ issueNumber: 2101, protocol: 'bugfix', resume: true, noRole: true });

    expect(forgeCalls()).toEqual(['issue-view 2101']);
    expect(holder.started[0].resume).toBeUndefined();
    expect(holder.started[0].prompt).toContain(ISSUE.title);
    expect(holder.started[0].prompt).toContain(ISSUE.body);
    expect(holder.rows).toEqual([expect.objectContaining({ name: `Bugfix #2101: ${ISSUE.title}` })]);
  });
});

describe('a fresh spawn still fetches first (#2101 reordering)', () => {
  it('a failed fetch is fatal before any worktree is made', async () => {
    useForge('fail');

    await expect(spawn({ issueNumber: 2101, protocol: 'bugfix', noRole: true, noComment: true }))
      .rejects.toThrow('process.exit(1)');

    expect(fatalMessage()).toContain('Failed to fetch issue #2101.');
    expect(fatalMessage()).not.toContain('needed to rebuild');
    expect(existsSync(join(ws, '.builders', 'bugfix-2101'))).toBe(false);
  });
});

describe('a resume without --protocol dispatches on the worktree protocol (#782)', () => {
  it('PIR: resumes through the PIR handler instead of dying "Spec not found"', async () => {
    addWorktree('pir-2101', '2101-resume-needs-the-forge');
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, resume: true, noRole: true });

    expect(fatalMessage()).not.toContain('Spec not found');
    expect(holder.rows).toEqual([expect.objectContaining({ name: 'PIR #2101: resume-needs-the-forge', type: 'pir' })]);
  });

  it('PIR with --soft: the worktree decides, not the --soft spec-file guess (which says bugfix)', async () => {
    addWorktree('pir-2101', '2101-resume-needs-the-forge');
    useForge('fail');
    holder.session = SESSION;

    await spawn({ issueNumber: 2101, resume: true, soft: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ type: 'pir' })]);
  });

  it('BUGFIX: resumes through the BUGFIX handler, so the rebuilt prompt is the issue\'s, not a spec\'s', async () => {
    addWorktree('bugfix-2101', 'bugfix-2101-resume-needs-the-forge');
    useForge('ok');

    await spawn({ issueNumber: 2101, resume: true, noRole: true });

    expect(holder.rows).toEqual([expect.objectContaining({ type: 'bugfix' })]);
    expect(holder.started[0].prompt).toContain('You are implementing work for issue #2101.');
    expect(holder.started[0].prompt).not.toContain('codev/specs/');
  });
});
