/**
 * Spec 1448 — `afx cleanup` end to end: evaluate, then act, on real scratch worktrees.
 *
 * Git is real: the `codev check` fixtures make a temp bare `origin`, a main clone with isolated
 * git config, and builder worktrees under `<main>/.builders/`; cleanup removes them for real
 * inside that temp tree. The forge is the `pr-search` / `pr-view` override scripts.
 *
 * Faked: the registry rows (state module), global.db (an empty stand-in), the mailbox and file
 * tabs, Tower (`TowerClient`), the caller's identity, and the process capability (the census,
 * working directories and Tower's terminal list the verdict reads, and the shellper stop and
 * wait). HOME is a temp directory and the kept folder is under the fixture. Nothing here reads or
 * writes this workspace's `.builders/`, `~/.agent-farm/global.db` or the real kept folder, and no
 * long-lived process is started.
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Builder as BuilderRow, BuilderType } from '../types.js';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import type { LiveTerminal } from '../lib/worktree-users.js';

const shared = vi.hoisted(() => ({
  workspaceRoot: '',
  builders: [] as Array<import('../types.js').Builder>,
  removed: [] as Array<[string, string | undefined]>,
  logged: [] as string[],
  killedTerminals: [] as string[],
  /** Issue #2176: the pid Tower answers it did not see end, for the next stopped terminal. */
  notEndedPid: null as number | null,
  refreshed: 0,
  gitCalls: [] as string[][],
  /** Each cleanup git call's first two words and the time limit it asked for (#2137). */
  gitLimits: [] as Array<[string, number | null | undefined]>,
  /** A delay before `git worktree remove` runs, standing in for a large worktree (#2137). */
  removalDelayMs: 0,
  identity: (() => ({ type: 'architect', workspace: 'w', name: 'main', address: 'w:architect:main' })) as () => unknown,
}));

vi.mock('../state.js', () => ({
  getBuilders: () => shared.builders,
  getBuilder: (id: string) => shared.builders.find((b) => b.id === id) ?? null,
  removeBuilder: (id: string, ws?: string) => {
    shared.removed.push([id, ws]);
    shared.builders = shared.builders.filter((b) => b.id !== id);
  },
}));
vi.mock('../db/index.js', () => {
  const db = { prepare: () => ({ all: () => [], get: () => undefined, run: () => ({ changes: 0 }) }) };
  return { getDb: () => db, getGlobalDb: () => db, closeDb: () => {}, closeGlobalDb: () => {}, getGlobalDbPath: () => '/nonexistent/global.db' };
});
vi.mock('../db/mailbox.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/mailbox.js')>()),
  dismissHeldForAgent: vi.fn(() => 0),
}));
vi.mock('../utils/file-tabs.js', () => ({ deleteFileTabsByPathPrefix: vi.fn(() => 0) }));
vi.mock('../utils/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/config.js')>()),
  getConfig: () => ({
    workspaceRoot: shared.workspaceRoot,
    codevDir: `${shared.workspaceRoot}/codev`,
    buildersDir: `${shared.workspaceRoot}/.builders`,
    stateDir: `${shared.workspaceRoot}/.codev`,
    templatesDir: `${shared.workspaceRoot}/templates`,
    serversDir: `${shared.workspaceRoot}/servers`,
    bundledRolesDir: `${shared.workspaceRoot}/roles`,
    terminalBackend: 'node-pty',
  }),
}));
vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  TowerClient: class {
    async stopTerminal(id: string) {
      shared.killedTerminals.push(id);
      const pid = shared.notEndedPid;
      return pid === null ? { stopped: true } : { stopped: true, sessionProcessNotEnded: { terminalId: id, pid } };
    }
    async refreshOverview() {
      shared.refreshed++;
    }
  },
}));
// Every git call cleanup makes outside the check runner, recorded, then run for real.
vi.mock('../lib/git-argv.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/git-argv.js')>();
  return {
    ...actual,
    gitArgv: async (args: readonly string[], cwd: string, options?: { timeoutMs?: number | null }) => {
      shared.gitCalls.push([...args]);
      const command = args[0] === '-c' ? args.slice(2) : args;
      shared.gitLimits.push([command.slice(0, 2).join(' '), options?.timeoutMs]);
      if (command[0] === 'worktree' && command[1] === 'remove') await new Promise((r) => setTimeout(r, shared.removalDelayMs));
      return actual.gitArgv(args, cwd, options);
    },
  };
});
// The Windows removal (Spec 1658), recorded in order with the git calls, then run for real.
vi.mock('../lib/worktree-links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/worktree-links.js')>();
  return {
    ...actual,
    removeWorktreeDirectory: vi.fn(async (dir: string) => {
      shared.gitCalls.push(['(removeWorktreeDirectory)', dir]);
      await actual.removeWorktreeDirectory(dir);
    }),
  };
});
vi.mock('../commands/whoami.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/whoami.js')>()),
  resolveIdentity: () => shared.identity(),
}));
vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const capture = Object.fromEntries(
    Object.keys(actual.logger).map((k) => [k, (msg?: unknown) => { shared.logged.push(`${k}: ${String(msg)}`); }]),
  );
  return { ...actual, logger: capture };
});

import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { parseWorktreeList } from '../../commands/check/roots.js';
import { checkWorktree } from '../../commands/check/worktree.js';
import { windowsShellperCmdline } from '../../terminal/__tests__/windows-cmdline-fixtures.js';
import { useFakeHome } from '../../commands/check/__tests__/helpers/fake-home.js';
import { createFixture, type Fixture } from '../../commands/check/__tests__/helpers/git-fixture.js';
import { prViewOverride, writeConfig, type PrViewOverride } from '../../commands/check/__tests__/helpers/pr-fixture.js';
import {
  addBuilder,
  builderView,
  mergeBuilder,
  prSearchOverride,
  SCAFFOLD_FILES,
  writeFiles,
  writeScaffold,
  type Builder,
  type PrSearchOverride,
  type SearchItem,
} from '../../commands/check/__tests__/helpers/worktree-fixture.js';
import { posixProgram } from '../../terminal/__tests__/census-fixtures.js';

const { cleanup } = await import('../commands/cleanup.js');
const { hold, unhold } = await import('../commands/hold.js');
const { deleteFileTabsByPathPrefix } = await import('../utils/file-tabs.js');
const { dismissHeldForAgent } = await import('../db/mailbox.js');
const { formatHoldReason } = await import('../lib/worktree-hold.js');
const { keptRecordFor, writeKeptRecord } = await import('../lib/keep-files.js');
const { removeWorktreeDirectory } = await import('../lib/worktree-links.js');
type CleanupDeps = import('../commands/cleanup.js').CleanupDeps;
type CleanupOptions = import('../commands/cleanup.js').CleanupOptions;

const isWindows = process.platform === 'win32';
const home = useFakeHome();

let fx: Fixture;
let view: PrViewOverride;
let search: PrSearchOverride;
let agentFarmDir: string;
let prs: SearchItem[];
const savedEnv: Record<string, string | undefined> = {};

/** The process table the verdict and the re-check read; the fake stop removes what it stops. */
let census: ProcessCensusEntry[];
let cwds: Map<number, string>;
let terminals: LiveTerminal[];
let stopCalls: ProcessCensusEntry[][];
let waitCalls: number[];
/** Set to make stopped shellpers survive the stop. */
let survive: boolean;

const LAUNCHD: ProcessCensusEntry = { pid: 1, ppid: 0, rssKb: 1, cmdline: '/sbin/launchd' };

/** A shellper's command line as this host's process table reports it: on Windows its JSON config carries Node's argv quoting. */
function shellperCmdline(cwd: string): string {
  return isWindows ? windowsShellperCmdline({ cwd }) : `node shellper-main.js ${JSON.stringify({ cwd })}`;
}

beforeEach(() => {
  fx = createFixture();
  view = prViewOverride(fx);
  search = prSearchOverride(fx);
  agentFarmDir = path.join(fx.root, 'agent-farm');
  prs = [];
  shared.workspaceRoot = fx.main;
  shared.builders = [];
  shared.removed = [];
  shared.logged = [];
  shared.killedTerminals = [];
  shared.notEndedPid = null;
  shared.refreshed = 0;
  shared.gitCalls = [];
  shared.gitLimits = [];
  shared.removalDelayMs = 0;
  census = [LAUNCHD];
  cwds = new Map();
  terminals = [];
  stopCalls = [];
  waitCalls = [];
  survive = false;
  vi.mocked(deleteFileTabsByPathPrefix).mockClear();
  vi.mocked(dismissHeldForAgent).mockClear();
  // Cleanup's own git calls run from process.env: isolate them from the developer's git config too.
  for (const [key, value] of Object.entries(fx.env)) {
    savedEnv[key] = process.env[key];
    process.env[key] = value;
  }
  // Ignore rules every builder branch inherits: a keep-list folder, dependency output, and spawn's `.env` link.
  fx.commit(fx.main, { '.gitignore': 'tmp/\nnode_modules/\n.env\n' }, 'ignore rules');
  fx.git(fx.main, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(fx.main, '.env'), 'SECRET=1\n');
  configure();
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fx.cleanup();
});

function configure(cleanupSettings?: Record<string, unknown>): void {
  writeConfig(fx, { forge: { 'pr-view': view.script, 'pr-search': search.script }, ...(cleanupSettings ? { cleanup: cleanupSettings } : {}) });
}

function prIs(b: Builder, number: number, state: 'OPEN' | 'MERGED' | 'CLOSED'): void {
  prs = [...prs.filter((p) => p.number !== number && p.headRefName !== b.branch), { number, headRefName: b.branch, baseRefName: 'main', state }];
  search.answer(prs);
  view.answerFor(number, builderView(b, state));
}

let nextPr = 100;

/** A finished lane: scaffold, a keep-list file, dependency output, and (POSIX) spawn's `.env` link; merged, its PR MERGED. */
function finished(id: string): Builder {
  const b = addBuilder(fx, id);
  writeFiles(b.dir, { 'tmp/notes.md': `notes of ${id}\n`, 'node_modules/dep/index.js': 'module.exports = 1;\n' });
  if (!isWindows) fs.symlinkSync(path.join(fx.main, '.env'), path.join(b.dir, '.env'));
  mergeBuilder(fx, b);
  prIs(b, nextPr++, 'MERGED');
  return b;
}

function rowFor(b: Builder, type: BuilderType = 'protocol', extra: Partial<BuilderRow> = {}): BuilderRow {
  const row: BuilderRow = { id: `builder-${b.id}`, name: b.id, status: 'complete', phase: 'review', worktree: b.dir, branch: b.branch, type, ...extra };
  shared.builders.push(row);
  return row;
}

function deps(over: Partial<CleanupDeps> = {}): Partial<CleanupDeps> {
  return {
    verdict: {
      // The POSIX census's second read: each process's program, as `ps -o ucomm` gives it (#2201).
      strictCensus: async () => {
        if (!isWindows) for (const e of census) e.program = posixProgram(e.cmdline);
        return census;
      },
      workingDirectories: async () => ({ supported: true, cwds }),
      towerTerminals: async () => ({ ok: true, terminals }),
      recordedShellperPid: () => null,
      cwd: () => fx.main,
      selfPid: process.pid,
      homeDir: () => home.dir(),
      agentFarmDir,
      processReadLimitMs: 5_000,
    },
    check: { env: fx.env, timeoutMs: 20_000 },
    stopShellpers: async (_worktree, only) => {
      stopCalls.push([...only]);
      if (!survive) census = census.filter((e) => !only.some((o) => o.pid === e.pid));
      return only.map((e) => ({ pid: e.pid, snapshot: { rootPid: e.pid, members: [] } }));
    },
    waitForTreeExit: async (pid) => {
      waitCalls.push(pid);
      return !survive;
    },
    startTime: async (pid) => 1_000 + pid,
    ...over,
  };
}

function run(options: CleanupOptions, over: Partial<CleanupDeps> = {}): Promise<number> {
  return cleanup(options, deps(over));
}

function output(): string {
  return shared.logged.join('\n');
}

function localTip(branch: string): string | null {
  try {
    return fx.git(fx.main, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).trim();
  } catch {
    return null;
  }
}

function originTip(branch: string): string | null {
  try {
    return fx.git(fx.origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).trim();
  } catch {
    return null;
  }
}

/** Whether git lists `dir` as a worktree (paths resolved: git for Windows prints them with forward slashes). */
function listed(dir: string): boolean {
  const wanted = path.resolve(dir);
  return parseWorktreeList(fx.git(fx.main, 'worktree', 'list', '--porcelain')).some((e) => e.path === wanted);
}

function keptDir(key: string): string {
  return path.join(agentFarmDir, 'kept', path.basename(fx.main), key);
}

/** Every file under `dir`, relative, `/`-separated, sorted. */
function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk('');
  return out.sort();
}

function lock(b: Builder, reason: string): void {
  fx.git(fx.main, 'worktree', 'lock', '--reason', reason, b.dir);
}

/** The worktree, its branches, the row and the kept folder are exactly as they were. */
function expectUntouched(b: Builder, row: BuilderRow | null): void {
  expect(fs.existsSync(b.dir)).toBe(true);
  expect(listed(b.dir)).toBe(true);
  expect(localTip(b.branch)).toBe(b.head);
  expect(originTip(b.branch)).toBe(b.head);
  if (row) expect(shared.builders).toContainEqual(row);
  expect(shared.removed).toEqual([]);
  expect(fs.existsSync(path.join(agentFarmDir, 'kept'))).toBe(false);
}

function expectNoForceNoPush(): void {
  for (const call of shared.gitCalls) {
    expect(call, call.join(' ')).not.toContain('--force');
    expect(call, call.join(' ')).not.toContain('-f');
    expect(call[0], call.join(' ')).not.toBe('push');
  }
}

describe('Spec 1448 — afx cleanup', { timeout: 120_000 }, () => {
  describe('a finished builder is removed, for every builder type', () => {
    it('removes the worktree and local branch, keeps the remote branch, copies the keep list, removes the row', async () => {
      const kinds: Array<[string, BuilderType, Partial<BuilderRow>]> = [
        ['spir-1', 'spec', {}],
        ['aspir-2', 'spec', { protocolName: 'aspir' }],
        ['air-3', 'protocol', { protocolName: 'air' }],
        ['experiment-4', 'protocol', { protocolName: 'experiment' }],
        ['pir-5', 'pir', {}],
        ['bugfix-6', 'bugfix', { issueNumber: 6 }],
        ['task-7', 'task', {}],
        ['worktree-8', 'worktree', {}],
      ];
      const lanes = kinds.map(([id, type, extra]) => ({ b: finished(id), type, extra }));
      for (const lane of lanes) {
        const row = rowFor(lane.b, lane.type, { ...lane.extra, terminalId: `term-${lane.b.id}` });
        shared.logged = [];
        const code = await run({ project: row.id });
        const label = `${lane.type} ${lane.b.id}: ${output()}`;

        expect(code, label).toBe(0);
        expect(fs.existsSync(lane.b.dir), label).toBe(false);
        expect(listed(lane.b.dir), label).toBe(false);
        expect(localTip(lane.b.branch), label).toBeNull();
        expect(originTip(lane.b.branch), label).toBe(lane.b.head);
        expect(shared.removed.at(-1), label).toEqual([row.id, fx.main]);
        expect(shared.killedTerminals.at(-1), label).toBe(`term-${lane.b.id}`);
        expect(filesUnder(keptDir(lane.b.id)), label).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());
        expect(fs.readFileSync(path.join(keptDir(lane.b.id), 'tmp/notes.md'), 'utf-8')).toBe(`notes of ${lane.b.id}\n`);
        const record = JSON.parse(fs.readFileSync(keptRecordFor(keptDir(lane.b.id)), 'utf-8'));
        expect(record).toMatchObject({ worktree: lane.b.dir, branch: lane.b.branch, tip: lane.b.head });
        expect(output(), label).toContain(
          `success: Removed .builders/${lane.b.id}: worktree removed, local branch deleted, remote branch kept; ` +
            `kept 1 keep-list file and 5 spawn files in ${keptDir(lane.b.id)}`,
        );
        expect(vi.mocked(deleteFileTabsByPathPrefix)).toHaveBeenLastCalledWith(expect.anything(), lane.b.dir);
        expect(vi.mocked(dismissHeldForAgent)).toHaveBeenLastCalledWith(expect.anything(), expect.any(String), row.id);
      }
      // The spawn link's target in the main checkout is untouched.
      expect(fs.readFileSync(path.join(fx.main, '.env'), 'utf-8')).toBe('SECRET=1\n');
      // No --force anywhere, and the plain non-force removal with argv; nothing pushed or deleted remotely.
      // On Windows the directory is removed without `git worktree remove`, then pruned (Spec 1658).
      expectNoForceNoPush();
      if (isWindows) {
        expect(shared.gitCalls).toContainEqual(['(removeWorktreeDirectory)', lanes[0].b.dir]);
        expect(shared.gitCalls).toContainEqual(['worktree', 'prune']);
      } else {
        expect(shared.gitCalls).toContainEqual(['-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', '--', lanes[0].b.dir]);
      }
      expect(shared.gitCalls).toContainEqual(['branch', '-D', '--', lanes[0].b.branch]);
      expect(shared.refreshed).toBe(lanes.length);
    });

    it('a shell builder (no worktree): terminal stopped, row removed, exit 0', async () => {
      shared.builders.push({ id: 'shell-1', name: 'shell', status: 'implementing', phase: '', worktree: '', branch: '', type: 'shell', terminalId: 'term-sh' });
      expect(await run({ project: 'shell-1' })).toBe(0);
      expect(shared.killedTerminals).toEqual(['term-sh']);
      expect(shared.removed).toEqual([['shell-1', fx.main]]);
      expect(output()).toContain('success: Removed shell-1: terminal stopped, registry row removed');
    });

    // Issue #2176: Tower answers that the session process outlived the stop; cleanup names it.
    it('names a session process Tower stopped the terminal of but did not see end', async () => {
      shared.builders.push({ id: 'shell-2', name: 'shell', status: 'implementing', phase: '', worktree: '', branch: '', type: 'shell', terminalId: 'term-sh2' });
      shared.notEndedPid = 4242;
      expect(await run({ project: 'shell-2' })).toBe(0);
      expect(output()).toContain('warn: Tower stopped terminal term-sh2, but did not see its session process (pid 4242) end');
    });
  });

  describe('a refusal changes nothing', () => {
    const cases: Array<[string, (b: Builder) => void, RegExp]> = [
      ['open PR', (b) => prIs(b, 7, 'OPEN'), /PR not merged: #7 is OPEN/],
      ['uncommitted file', (b) => writeFiles(b.dir, { 'src/draft.ts': 'x\n' }), /1 uncommitted file: src\/draft\.ts/],
      [
        'process',
        (b) => {
          census.push({ pid: 4121, ppid: 1, rssKb: 1, cmdline: 'node dist/server.js' });
          cwds.set(4121, b.dir);
        },
        /process 4121 running from it: node dist\/server\.js/,
      ],
      ['Codev hold', (b) => lock(b, formatHoldReason({ by: 'architect:streamdeck', at: '2026-12-04T18:00:00Z', reason: 'Elgato sideload target' })), /hold set by architect:streamdeck at 2026-12-04T18:00:00Z: Elgato sideload target/],
      ['no origin remote', () => fx.git(fx.main, 'remote', 'remove', 'origin'), /no origin remote: cannot verify that commits are saved/],
    ];

    it.each(cases)('%s: exit 1, the reason named, nothing stopped or removed', async (_name, block, reason) => {
      const b = finished('air-17');
      const row = rowFor(b, 'protocol', { terminalId: 'term-17' });
      census.push({ pid: 300, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) });
      terminals.push({ id: 'term-17', pid: 300, label: 'builder' });
      block(b);

      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain(`warn: Kept .builders/air-17 (builder-air-17). Nothing was changed.`);
      expect(output()).toMatch(reason);
      expect(shared.killedTerminals).toEqual([]);
      expect(stopCalls).toEqual([]);
      expect(vi.mocked(deleteFileTabsByPathPrefix)).not.toHaveBeenCalled();
      expect(vi.mocked(dismissHeldForAgent)).not.toHaveBeenCalled();
      if (_name === 'no origin remote') {
        expect(fs.existsSync(b.dir)).toBe(true);
        expect(localTip(b.branch)).toBe(b.head);
        expect(shared.removed).toEqual([]);
      } else {
        expectUntouched(b, row);
      }
      expectNoForceNoPush();
    });

    it('several failing parts: every reason is printed', async () => {
      const b = finished('air-18');
      rowFor(b);
      prIs(b, 8, 'OPEN');
      writeFiles(b.dir, { 'notes.md': 'mine\n' });
      lock(b, 'kept for bisect');
      expect(await run({ project: 'builder-air-18' })).toBe(1);
      const text = output();
      expect(text).toContain('  - PR not merged: #8 is OPEN');
      expect(text).toContain('  - 1 uncommitted file: notes.md');
      expect(text).toContain('  - locked outside Codev: kept for bisect');
    });

    it('a kept folder this worktree did not write (no record, or another\'s): exit 1, the session not stopped', async () => {
      const b = finished('air-19');
      rowFor(b, 'protocol', { terminalId: 'term-19' });
      fs.mkdirSync(path.join(keptDir('air-19'), 'tmp'), { recursive: true });
      fs.writeFileSync(path.join(keptDir('air-19'), 'tmp', 'old.md'), 'old\n');
      expect(await run({ project: 'builder-air-19' })).toBe(1);
      expect(output()).toContain(`kept folder already exists: ${keptDir('air-19')} (not from this worktree)`);
      writeKeptRecord(keptDir('air-19'), { worktree: path.join(fx.main, '.builders', 'other'), branch: 'builder/other', tip: b.head, at: '2026-12-01T00:00:00Z' });
      expect(await run({ project: 'builder-air-19' })).toBe(1);
      expect(shared.killedTerminals).toEqual([]);
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(filesUnder(keptDir('air-19'))).toEqual(['tmp/old.md']);
    });

    it('a detached HEAD is a failure (exit 2), with nothing changed', async () => {
      const b = finished('air-20');
      rowFor(b);
      fx.git(b.dir, 'checkout', '-q', '--detach');
      expect(await run({ project: 'builder-air-20' })).toBe(2);
      expect(output()).toMatch(/detached HEAD/);
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(localTip(b.branch)).toBe(b.head);
      expect(shared.removed).toEqual([]);
    });

    it('a run from inside the worktree is a failure (exit 2)', async () => {
      const b = finished('air-21');
      rowFor(b);
      const code = await run({ project: 'builder-air-21' }, { verdict: { ...deps().verdict, cwd: () => path.join(b.dir, 'tmp') } });
      expect(code).toBe(2);
      expect(output()).toContain('run afx cleanup from the main workspace root');
      expect(fs.existsSync(b.dir)).toBe(true);
    });
  });

  describe('the kept folder', () => {
    it("a configured cleanup.keepIgnored decides what is copied; dependency output and spawn's links never are", async () => {
      configure({ keepIgnored: ['tmp/**', 'logs/**'] });
      fx.commit(fx.main, { '.gitignore': 'tmp/\nnode_modules/\n.env\nlogs/\ncodev/projects/\n' }, 'more ignore rules');
      fx.git(fx.main, 'push', '-q', 'origin', 'main');
      const b = addBuilder(fx, 'air-35');
      writeFiles(b.dir, {
        'tmp/notes.md': 'notes\n',
        'tmp/review/out.md': 'review output\n',
        'logs/run.log': 'log\n',
        'tmp/node_modules/pkg/index.js': 'x\n',
        'node_modules/pkg/index.js': 'x\n',
        'codev/projects/35-x/status.yaml': 'on the default list, not this one\n',
      });
      if (!isWindows) fs.symlinkSync(path.join(fx.main, '.env'), path.join(b.dir, '.env'));
      mergeBuilder(fx, b);
      prIs(b, 35, 'MERGED');
      rowFor(b);

      expect(await run({ project: 'builder-air-35' })).toBe(0);
      expect(filesUnder(keptDir('air-35'))).toEqual(['logs/run.log', 'tmp/notes.md', 'tmp/review/out.md', ...SCAFFOLD_FILES].sort());
      expect(fs.readFileSync(path.join(keptDir('air-35'), 'tmp/review/out.md'), 'utf-8')).toBe('review output\n');
      expect(output()).toContain(`kept 3 keep-list files and 5 spawn files in ${keptDir('air-35')}`);
      expect(fs.existsSync(b.dir)).toBe(false);
    });

    it.skipIf(isWindows || process.getuid?.() === 0)('a copy that fails stops cleanup before anything is removed: exit 2, the row kept', async () => {
      const b = finished('air-36');
      const row = rowFor(b, 'protocol', { terminalId: 'term-36' });
      const parent = path.dirname(keptDir('air-36'));
      fs.mkdirSync(parent, { recursive: true });
      fs.chmodSync(parent, 0o555);
      try {
        expect(await run({ project: row.id })).toBe(2);
      } finally {
        fs.chmodSync(parent, 0o755);
      }
      expect(output()).toContain('could not copy the keep-list files out: ');
      expect(output()).toContain('Nothing was removed');
      expect(output()).not.toContain('success: Removed');
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(listed(b.dir)).toBe(true);
      expect(localTip(b.branch)).toBe(b.head);
      expect(shared.builders).toContainEqual(row);
      expect(fs.existsSync(keptDir('air-36'))).toBe(false);
      for (const rel of SCAFFOLD_FILES) expect(fs.existsSync(path.join(b.dir, rel)), rel).toBe(true);
    });
  });

  // #2347: git lists a nested repository as one path ending in `/`. The check counted it as a file
  // to keep, and the copy failed on it after the builder's session had been stopped.
  describe('what cleanup cannot copy out of the keep list is found before anything is stopped (#2347)', () => {
    /** A finished lane whose builder still has a terminal and a shellper to stop. */
    function running(id: string): { b: Builder; row: BuilderRow } {
      const b = finished(id);
      const row = rowFor(b, 'protocol', { terminalId: `term-${id}` });
      census.push({ pid: 300, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) });
      terminals.push({ id: `term-${id}`, pid: 300, label: 'builder' });
      return { b, row };
    }

    /** A repository of its own at `rel` in the worktree, holding one commit. Returns the commit. */
    function nestedRepo(b: Builder, rel: string): string {
      const dir = path.join(b.dir, ...rel.split('/'));
      fs.mkdirSync(dir, { recursive: true });
      fx.git(dir, 'init', '-q');
      return fx.commit(dir, { 'work.md': `work in ${rel}\n` }, 'work of its own');
    }

    /** `codev check worktree`'s answer for the same worktree: the verdict word and the `ignored` check. */
    async function checked(id: string): Promise<{ removable: string; exitCode: number; ignored: { status: string; summary: string; details: Record<string, unknown> } }> {
      const { report, exitCode } = await checkWorktree(id, { cwd: fx.main, env: fx.env, timeoutMs: 20_000 });
      if ('error' in report) throw new Error(report.error.message);
      const ignored = report.checks.find((c) => c.id === 'ignored');
      if (!ignored) throw new Error('no ignored check');
      return { removable: report.removable, exitCode, ignored };
    }

    /** Kept by the evaluation: exit 1, no terminal or shellper stopped, nothing copied or removed. */
    function expectNothingDone(b: Builder, row: BuilderRow): void {
      expect(output()).toContain(`warn: Kept .builders/${b.id} (${row.id}). Nothing was changed.`);
      expect(shared.killedTerminals).toEqual([]);
      expect(stopCalls).toEqual([]);
      expectUntouched(b, row);
      expectNoForceNoPush();
    }

    it('a nested repository: the check names it, cleanup keeps the worktree for it, and once it is moved out both let it go', async () => {
      const { b, row } = running('air-60');
      const commit = nestedRepo(b, 'tmp/x/clone');
      fs.writeFileSync(path.join(b.dir, 'tmp/x/clone/draft.md'), 'uncommitted\n');

      const before = await checked('air-60');
      expect(before).toMatchObject({ removable: 'not-removable', exitCode: 1 });
      expect(before.ignored.details).toMatchObject({ keep: ['tmp/notes.md'], nestedRepositories: ['tmp/x/clone/'] });

      for (const force of [false, true]) {
        shared.logged = [];
        expect(await run({ project: row.id, force })).toBe(1);
        expect(output()).toContain(
          '  - 1 nested repository would be lost: tmp/x/clone/ ' +
            '(cleanup does not copy one: push any work in it, move it out of the worktree or delete it, then run afx cleanup again)',
        );
        expectNothingDone(b, row);
      }
      expect(fx.git(path.join(b.dir, 'tmp/x/clone'), 'rev-parse', 'HEAD').trim()).toBe(commit);
      expect(fs.readFileSync(path.join(b.dir, 'tmp/x/clone/draft.md'), 'utf-8')).toBe('uncommitted\n');

      fs.renameSync(path.join(b.dir, 'tmp/x/clone'), path.join(fx.root, 'moved-clone'));
      expect(await checked('air-60')).toMatchObject({ removable: 'removable-after-keeping' });
      expect(await run({ project: row.id })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(filesUnder(keptDir('air-60'))).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());
    });

    it('several nested repositories are all named in one reason', async () => {
      const { b, row } = running('air-61');
      nestedRepo(b, 'tmp/b');
      nestedRepo(b, 'tmp/a');
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain('  - 2 nested repositories would be lost: tmp/a/, tmp/b/ (cleanup does not copy one: ');
      expectNothingDone(b, row);
    });

    it('a nested repository made while the session was stopping: the re-check keeps the worktree', async () => {
      const { b, row } = running('air-62');
      expect(await run({ project: row.id }, { afterStop: async () => void nestedRepo(b, 'tmp/late') })).toBe(1);
      expect(output()).toContain('The re-check before removal kept it: its session was stopped; nothing else was changed.');
      expect(output()).toContain('  - 1 nested repository would be lost: tmp/late/ ');
      expectUntouched(b, row);
    });

    // Copying a FIFO would wait for a writer for ever. Git lists neither a FIFO nor a socket, so
    // neither reaches the copy.
    it.skipIf(isWindows)('a FIFO under the keep list, or named like one of spawn\'s files, is never copied: the worktree is removed', async () => {
      const { b, row } = running('air-64');
      execFileSync('mkfifo', [path.join(b.dir, 'tmp/pipe'), path.join(b.dir, '.builder-pipe')]);
      expect((await checked('air-64')).ignored.details).toMatchObject({ keep: ['tmp/notes.md'], nestedRepositories: [] });
      expect(await run({ project: row.id })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(filesUnder(keptDir('air-64'))).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());
    });

    // Root reads a file whatever its mode, and Windows has no such mode.
    const unreadable: Array<[string, (b: Builder) => string, string]> = [
      [
        'a keep-list file that cannot be read',
        (b) => {
          writeFiles(b.dir, { 'tmp/locked.md': 'x\n' });
          return path.join(b.dir, 'tmp/locked.md');
        },
        'ignored files could not be read: could not read tmp/locked.md: EACCES',
      ],
      [
        'a keep-list folder that cannot be read',
        (b) => {
          writeFiles(b.dir, { 'tmp/locked/a.md': 'x\n' });
          return path.join(b.dir, 'tmp/locked');
        },
        'ignored files could not be read: could not read the directory tmp/locked/: Permission denied',
      ],
      [
        "one of spawn's files that cannot be read",
        (b) => path.join(b.dir, '.builder-prompt.txt'),
        'uncommitted files could not be read: could not read .builder-prompt.txt: EACCES',
      ],
    ];

    it.skipIf(isWindows || process.getuid?.() === 0).each(unreadable)('%s', async (_name, arrange, reason) => {
      const { b, row } = running('air-63');
      const locked = arrange(b);
      const mode = fs.statSync(locked).mode;
      fs.chmodSync(locked, 0o000);
      try {
        expect(await checked('air-63')).toMatchObject({ removable: 'not-removable', exitCode: 1 });
        expect(await run({ project: row.id })).toBe(1);
        expect(output()).toContain(`  - ${reason}`);
        expectNothingDone(b, row);
      } finally {
        fs.chmodSync(locked, mode);
      }
    });
  });

  describe('--force waives the merged PR only', () => {
    it('an open PR with clean data is removed without a PR lookup, the remote branch kept', async () => {
      const b = finished('air-30');
      rowFor(b);
      prIs(b, 30, 'OPEN');
      const searchesBefore = search.calls().length;
      expect(await run({ project: 'builder-air-30', force: true })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(localTip(b.branch)).toBeNull();
      expect(originTip(b.branch)).toBe(b.head);
      expect(search.calls().length).toBe(searchesBefore);
      expectNoForceNoPush();
    });

    it.each([
      ['a hold', (b: Builder) => lock(b, 'in use')],
      ['a process', (b: Builder) => { census.push({ pid: 77, ppid: 1, rssKb: 1, cmdline: 'vim x' }); cwds.set(77, b.dir); }],
      ['uncommitted work', (b: Builder) => writeFiles(b.dir, { 'draft.md': 'x\n' })],
    ])('does not remove a worktree with %s', async (_name, block) => {
      const b = finished('air-31');
      rowFor(b);
      prIs(b, 31, 'OPEN');
      block(b);
      expect(await run({ project: 'builder-air-31', force: true })).toBe(1);
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(localTip(b.branch)).toBe(b.head);
    });
  });

  describe('the session', () => {
    it("the builder's own shellper and an orphan are stopped, not blockers; a live dev terminal blocks", async () => {
      const b = finished('air-40');
      rowFor(b, 'protocol', { terminalId: 'term-own' });
      const own = { pid: 400, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) };
      const orphan = { pid: 401, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) };
      census.push(own, orphan);
      terminals.push({ id: 'term-own', pid: 400, label: 'builder' });

      expect(await run({ project: 'builder-air-40' })).toBe(0);
      expect(shared.killedTerminals).toEqual(['term-own']);
      expect(stopCalls).toEqual([[own, orphan]]);
      expect(waitCalls).toEqual([400, 401]);
      expect(fs.existsSync(b.dir)).toBe(false);
    });

    it('a dev server terminal in the worktree blocks, named with how to stop it', async () => {
      const b = finished('air-41');
      rowFor(b);
      const dev = { pid: 410, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) };
      census.push(dev);
      terminals.push({ id: 'term-dev', pid: 410, label: 'Dev: air-41' });
      expect(await run({ project: 'builder-air-41' })).toBe(1);
      expect(output()).toContain('afx dev server running from it (terminal term-dev); stop it with afx dev --stop');
      expect(stopCalls).toEqual([]);
    });

    it('a stopped shellper still alive at the limit fails the re-check: exit 1, row kept', async () => {
      const b = finished('air-42');
      const row = rowFor(b);
      census.push({ pid: 420, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) });
      survive = true;
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain('The re-check before removal kept it');
      expect(output()).toContain('shellper 420 still running from it after its session was stopped');
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(shared.builders).toContainEqual(row);
    });

    // #2100: node-pty starts the agent in a session of its own, so it is outside the shellper's
    // process group and outlives it for a moment after the stop.
    describe("the agent outside the shellper's process group (#2100)", () => {
      /** The builder's own shellper and its agent; the agent works in the worktree. */
      function session(b: Builder, shellperPid: number): ProcessCensusEntry {
        rowFor(b, 'protocol', { terminalId: `term-${shellperPid}` });
        const shellper = { pid: shellperPid, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) };
        const agent = { pid: shellperPid + 1, ppid: shellperPid, rssKb: 1, cmdline: 'claude --model haiku' };
        census.push(shellper, agent);
        cwds.set(agent.pid, b.dir);
        terminals.push({ id: `term-${shellperPid}`, pid: shellperPid, label: 'builder' });
        return agent;
      }

      /** The stop ends the shellper only; the agent exits once it is waited on, as a hangup would end it. */
      function stopEndsShellperOnly(waited: Array<{ pid: number; members: number[] }>, agentExits: boolean): Partial<CleanupDeps> {
        return {
          stopShellpers: async (_worktree, only) => {
            stopCalls.push([...only]);
            census = census.filter((e) => !only.some((o) => o.pid === e.pid));
            return only.map((e) => ({ pid: e.pid, snapshot: { rootPid: e.pid, members: [] } }));
          },
          waitForTreeExit: async (pid, snapshot) => {
            waited.push({ pid, members: snapshot.members.map((m) => m.pid) });
            if (!agentExits) return snapshot.members.length === 0;
            census = census.filter((e) => !snapshot.members.some((m) => m.pid === e.pid));
            return true;
          },
        };
      }

      it('the wait covers the agent, with its recorded start time, and one run removes the worktree', async () => {
        const b = finished('air-43');
        const agent = session(b, 430);
        const waited: Array<{ pid: number; members: number[] }> = [];
        let recorded: unknown;
        const over = stopEndsShellperOnly(waited, true);
        const wait = over.waitForTreeExit!;
        over.waitForTreeExit = async (pid, snapshot, ms) => {
          recorded = snapshot.members;
          return wait(pid, snapshot, ms);
        };
        expect(await run({ project: 'builder-air-43' }, over)).toBe(0);
        expect(waited).toEqual([{ pid: 430, members: [agent.pid] }]);
        expect(recorded).toEqual([{ pid: agent.pid, creationTime: 1_000 + agent.pid }]);
        expect(fs.existsSync(b.dir)).toBe(false);
      });

      it('an agent still running at the limit keeps the worktree, named as the stopped session\'s process', async () => {
        const b = finished('air-44');
        const agent = session(b, 440);
        expect(await run({ project: 'builder-air-44' }, stopEndsShellperOnly([], false))).toBe(1);
        expect(output()).toContain('The re-check before removal kept it');
        expect(output()).toContain(`process ${agent.pid} of the stopped session still running from it 10 s after the stop: claude --model haiku`);
        expect(fs.existsSync(b.dir)).toBe(true);
      });
    });
  });

  describe('races between evaluation and removal', () => {
    const races: Array<[string, (b: Builder) => void, RegExp]> = [
      ['a file written', (b) => writeFiles(b.dir, { 'late.md': 'x\n' }), /1 uncommitted file: late\.md/],
      ['a commit made', (b) => { fx.commit(b.dir, { 'late.md': 'x\n' }, 'late'); }, /new commit on builder\/air-50/],
      ['a hold set', (b) => lock(b, 'just now'), /locked outside Codev: just now/],
      ['a process started', (b) => { census.push({ pid: 501, ppid: 1, rssKb: 1, cmdline: 'npm run dev' }); cwds.set(501, b.dir); }, /process 501 running from it: npm run dev/],
    ];

    it.each(races)('%s after evaluation: stopped at the re-check, exit 1, row and worktree kept', async (_name, change, reason) => {
      const b = finished('air-50');
      const row = rowFor(b, 'protocol', { terminalId: 'term-50' });
      expect(await run({ project: row.id }, { afterStop: async () => change(b) })).toBe(1);
      expect(output()).toContain('Kept .builders/air-50 (builder-air-50). The re-check before removal kept it: its session was stopped; nothing else was changed.');
      expect(output()).toMatch(reason);
      expect(shared.killedTerminals).toEqual(['term-50']);
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(localTip(b.branch)).not.toBeNull();
      expect(shared.builders).toContainEqual(row);
      expect(shared.removed).toEqual([]);
      expect(fs.existsSync(keptDir('air-50'))).toBe(false);
    });

    it.skipIf(isWindows).each(['default', 'no'])("a file written after the re-check: git's non-force removal refuses, exit 2, no success line, row kept (status.showUntrackedFiles=%s)", async (setting) => {
      const b = finished('air-51');
      if (setting === 'no') fx.git(fx.main, 'config', '--local', 'status.showUntrackedFiles', 'no');
      const row = rowFor(b);
      expect(await run({ project: row.id }, { beforeRemove: async () => writeFiles(b.dir, { 'later.md': 'x\n' }) })).toBe(2);
      expect(output()).toMatch(/git worktree remove refused: .*contains modified or untracked files/);
      expect(output()).toContain('What remains:');
      expect(output()).not.toContain('success: Removed');
      expect(fs.existsSync(path.join(b.dir, 'later.md'))).toBe(true);
      expect(localTip(b.branch)).toBe(b.head);
      expect(shared.builders).toContainEqual(row);
    });

    // #2137: a large worktree's removal outran a fixed 30 s limit and was killed part-way.
    it.skipIf(isWindows)('a slow removal is not given a time limit, and says it is still running', async () => {
      const b = finished('air-53');
      const row = rowFor(b);
      shared.removalDelayMs = 250;
      expect(await run({ project: row.id }, { removalProgressMs: 50 })).toBe(0);
      expect(shared.gitLimits).toContainEqual(['worktree remove', null]);
      expect(shared.gitLimits).toContainEqual(['branch -D', null]);
      expect(output()).toContain('Removing .builders/air-53…');
      expect(output()).toMatch(/Still removing \.builders\/air-53 \(\d+ s so far\)…/);
      expect(fs.existsSync(b.dir)).toBe(false);
    });

    it.skipIf(isWindows)('a hold set after the re-check: git refuses (exit 2); after unhold a re-run reuses its own kept folder and completes', async () => {
      const b = finished('air-52');
      const row = rowFor(b);
      writeFiles(b.dir, { 'tmp/notes.md': 'notes v1\n' });
      expect(await run({ project: row.id }, { beforeRemove: async () => lock(b, 'late hold') })).toBe(2);
      expect(output()).not.toContain('success: Removed');
      expect(shared.builders).toContainEqual(row);
      expect(fs.existsSync(keptRecordFor(keptDir('air-52')))).toBe(true);
      // Spawn's files were deleted before removal: a re-run copies what is there now into the same folder.
      expect(filesUnder(keptDir('air-52'))).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());

      fx.git(fx.main, 'worktree', 'unlock', b.dir);
      writeFiles(b.dir, { 'tmp/notes.md': 'notes v2\n' });
      shared.logged = [];
      expect(await run({ project: row.id })).toBe(0);
      expect(output()).toContain(`kept 1 keep-list file and 0 spawn files in ${keptDir('air-52')}`);
      expect(fs.readFileSync(path.join(keptDir('air-52'), 'tmp/notes.md'), 'utf-8')).toBe('notes v2\n');
      expect(filesUnder(keptDir('air-52'))).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });
  });

  // Spec 1658 Phase 7, under the new flow: on Windows the directory is removed without git
  // (no link followed, busy entries retried) and pruned before the branch is deleted, since git
  // refuses to delete a branch a registered worktree still has checked out.
  describe('Spec 1658 — removal on Windows (the win32 seam)', () => {
    // Forced once the verdict is read: on win32 the forge runs its scripts through Git Bash, which
    // this host lacks. Everything from the re-check on runs under the seam.
    const windowsFromHere = async (): Promise<void> => forceHostPlatform('win32');

    it('removes the directory without git worktree remove, prunes, then deletes the branch; the remote branch kept', async () => {
      const b = finished('bugfix-7');
      const row = rowFor(b, 'bugfix', { issueNumber: 7 });
      expect(await run({ issue: 7 }, { afterStop: windowsFromHere })).toBe(0);
      const at = (call: string[]): number => shared.gitCalls.findIndex((c) => c.join('\0') === call.join('\0'));
      const removal = at(['(removeWorktreeDirectory)', b.dir]);
      const prune = at(['worktree', 'prune']);
      const branch = at(['branch', '-D', '--', b.branch]);
      expect(removal).toBeGreaterThanOrEqual(0);
      expect(prune).toBeGreaterThan(removal);
      expect(branch).toBeGreaterThan(prune);
      expect(shared.gitCalls.some((c) => c.includes('worktree') && c.includes('remove'))).toBe(false);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(listed(b.dir)).toBe(false);
      expect(localTip(b.branch)).toBeNull();
      expect(originTip(b.branch)).toBe(b.head);
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });

    it('a removal that fails names the blocking path; nothing is pruned, the branch and row are kept, exit 2', async () => {
      const b = finished('bugfix-8');
      const row = rowFor(b, 'bugfix', { issueNumber: 8 });
      vi.mocked(removeWorktreeDirectory).mockRejectedValueOnce(
        new Error(`Could not remove ${b.dir}\\node_modules\\x.node (EBUSY): a process may still have it open`),
      );
      expect(await run({ issue: 8 }, { afterStop: windowsFromHere })).toBe(2);
      expect(output()).toContain('node_modules\\x.node (EBUSY): a process may still have it open. Close what holds it and re-run afx cleanup');
      expect(output()).toContain('What remains:');
      // The worktree is still on disk without spawn's files: the write guard is gone, and the copies are named.
      expect(output()).toContain(`spawn's files, its write guard among them, were deleted from the worktree; copies are in ${keptDir('bugfix-8')}`);
      expect(output()).not.toContain('success: Removed');
      expect(shared.gitCalls).not.toContainEqual(['worktree', 'prune']);
      expect(shared.gitCalls.some((c) => c[0] === 'branch' && c[1] === '-D')).toBe(false);
      expect(localTip(b.branch)).toBe(b.head);
      expect(shared.builders).toContainEqual(row);
    });
  });

  describe('partial failure and resume', () => {
    it.skipIf(isWindows || process.getuid?.() === 0)('a removal git can only partly do: exit 2, what remains named, the row kept', async () => {
      const b = addBuilder(fx, 'air-60', { files: { 'ro/data.txt': 'tracked\n' } });
      mergeBuilder(fx, b);
      prIs(b, 60, 'MERGED');
      const row = rowFor(b);
      const ro = path.join(b.dir, 'ro');
      try {
        expect(await run({ project: row.id }, { beforeRemove: async () => fs.chmodSync(ro, 0o555) })).toBe(2);
      } finally {
        if (fs.existsSync(ro)) fs.chmodSync(ro, 0o755);
      }
      expect(output()).toContain('What remains:');
      expect(output()).toContain(`the directory .builders/air-60 is still on disk, but git no longer lists it as a worktree`);
      expect(output()).toContain(`registry row builder-air-60 (kept, so afx cleanup reaches it again)`);
      expect(output()).not.toContain('success: Removed');
      expect(shared.builders).toContainEqual(row);
      expect(localTip(b.branch)).toBe(b.head);
    });

    it('branch deletion fails: exit 2, row kept; a re-run takes the resume path and completes', async () => {
      const b = finished('air-61');
      const row = rowFor(b);
      const lockFile = path.join(fx.main, '.git', 'refs', 'heads', 'builder', 'air-61.lock');
      fs.writeFileSync(lockFile, '');
      expect(await run({ project: row.id })).toBe(2);
      expect(output()).toContain('could not delete local branch builder/air-61');
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(shared.builders).toContainEqual(row);

      fs.rmSync(lockFile);
      shared.logged = [];
      expect(await run({ project: row.id })).toBe(0);
      expect(output()).toContain('success: Removed .builders/air-61: worktree already gone, local branch deleted, remote branch kept');
      expect(localTip(b.branch)).toBeNull();
      expect(originTip(b.branch)).toBe(b.head);
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });

    it('a worktree removed by hand, its branch pushed and merged: branch deleted, row removed, exit 0', async () => {
      const b = finished('air-62');
      const row = rowFor(b);
      fx.git(fx.main, 'worktree', 'remove', '--force', b.dir);
      expect(await run({ project: row.id })).toBe(0);
      expect(localTip(b.branch)).toBeNull();
      expect(originTip(b.branch)).toBe(b.head);
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });

    it('a worktree directory deleted by hand (git lists it prunable): pruned, branch deleted, exit 0', async () => {
      const b = finished('air-63');
      const row = rowFor(b);
      fs.rmSync(b.dir, { recursive: true, force: true });
      expect(listed(b.dir)).toBe(true);
      expect(await run({ project: row.id })).toBe(0);
      expect(listed(b.dir)).toBe(false);
      expect(localTip(b.branch)).toBeNull();
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });

    it('a worktree removed by hand, its branch holding an unpushed commit: branch and row kept, exit 1', async () => {
      const b = finished('air-64');
      const row = rowFor(b);
      const extra = fx.commit(b.dir, { 'more.md': 'x\n' }, 'unpushed');
      fx.git(fx.main, 'worktree', 'remove', '--force', b.dir);
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain('Its worktree is already gone; its local branch builder/air-64 is kept. Nothing was changed.');
      expect(output()).toMatch(/1 commit/);
      expect(localTip(b.branch)).toBe(extra);
      expect(shared.builders).toContainEqual(row);
    });

    it('a row whose worktree and branch are both gone: row removed, exit 0', async () => {
      const b = finished('air-65');
      const row = rowFor(b);
      fx.git(fx.main, 'worktree', 'remove', '--force', b.dir);
      fx.git(fx.main, 'branch', '-D', b.branch);
      expect(await run({ project: row.id })).toBe(0);
      expect(output()).toContain('worktree already gone, no local branch, remote branch kept');
      expect(shared.removed).toEqual([[row.id, fx.main]]);
    });

    it('a missing path git still lists as locked is a hold: row and branch kept, exit 1', async () => {
      const b = finished('air-66');
      const row = rowFor(b);
      lock(b, 'sideload');
      fs.rmSync(b.dir, { recursive: true, force: true });
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain('Its directory is gone, but git still holds the worktree. Nothing was changed.');
      expect(output()).toContain('locked outside Codev: sideload');
      expect(localTip(b.branch)).toBe(b.head);
      expect(shared.builders).toContainEqual(row);
    });
  });

  describe('--keep-worktree and left-behind worktrees', () => {
    it('--keep-worktree stops the session and removes the row; the worktree is then cleaned rowless into the same kept folder', async () => {
      const b = finished('air-70');
      const row = rowFor(b, 'protocol', { terminalId: 'term-70' });
      const own = { pid: 700, ppid: 1, rssKb: 1, cmdline: shellperCmdline(b.dir) };
      census.push(own);
      terminals.push({ id: 'term-70', pid: 700, label: 'builder' });
      prIs(b, 70, 'OPEN'); // not evaluated: --keep-worktree never judges the rule

      expect(await run({ project: row.id, keepWorktree: true, force: true })).toBe(0);
      expect(shared.killedTerminals).toEqual(['term-70']);
      expect(stopCalls).toEqual([[own]]);
      expect(shared.removed).toEqual([[row.id, fx.main]]);
      expect(fs.existsSync(b.dir)).toBe(true);
      expect(localTip(b.branch)).toBe(b.head);
      expect(fs.existsSync(path.join(agentFarmDir, 'kept'))).toBe(false);
      expect(output()).toContain('Deregistered builder-air-70: session stopped, registry row removed; .builders/air-70 and its branches are kept');

      prIs(b, 70, 'MERGED');
      shared.logged = [];
      expect(await run({ project: 'air-70' })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(filesUnder(keptDir('air-70'))).toEqual(['tmp/notes.md', ...SCAFFOLD_FILES].sort());
    });

    it('a left-behind worktree (no row) is reached by its directory name and by its id, under the same rule', async () => {
      const b = finished('air-2071');
      expect(await run({ project: '2071' })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
      expect(fs.existsSync(keptRecordFor(keptDir('air-2071')))).toBe(true);
      expect(shared.removed).toEqual([]);

      const c = addBuilder(fx, 'air-2072');
      prIs(c, 2072, 'OPEN');
      expect(await run({ project: 'air-2072' })).toBe(1);
      expect(output()).toContain('Kept .builders/air-2072. Nothing was changed.');
    });

    it('a plain directory under .builders/ is refused (exit 2) and left on disk', async () => {
      const plain = path.join(fx.main, '.builders', 'air-80');
      fs.mkdirSync(plain, { recursive: true });
      fs.writeFileSync(path.join(plain, 'x.txt'), 'x\n');
      expect(await run({ project: 'air-80' })).toBe(2);
      expect(output()).toContain('is not a git worktree');
      expect(fs.existsSync(path.join(plain, 'x.txt'))).toBe(true);
    });

    it('-i <n> finds the bugfix builder -p <n> finds (#1445)', async () => {
      const b = finished('bugfix-90');
      rowFor(b, 'bugfix', { issueNumber: 90 });
      expect(await run({ issue: 90 })).toBe(0);
      expect(shared.removed).toEqual([['builder-bugfix-90', fx.main]]);
    });
  });

  describe('the hold, end to end', () => {
    it('afx hold keeps it (exit 1, nothing changed); after afx unhold by the setter the same cleanup removes it', async () => {
      const b = finished('air-95');
      const row = rowFor(b);
      expect(await hold({ target: 'air-95', reason: 'Elgato sideload target' })).toBe(0);
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toMatch(/hold set by architect:main at \S+: Elgato sideload target/);
      expectUntouched(b, row);

      expect(await unhold({ target: 'air-95' })).toBe(0);
      expect(await run({ project: row.id })).toBe(0);
      expect(fs.existsSync(b.dir)).toBe(false);
    });
  });

  describe('argv safety', () => {
    it("a branch name and a hold reason with quotes, $(…) and backticks pass through as text; nothing runs", async () => {
      // Windows stores a ref as a file, and `"` is not allowed in a Windows file name.
      const branch = 'builder/air-99-$(touch${IFS}pwned)-`touch${IFS}pwned2`-' + (isWindows ? '' : '"q"') + "'s";
      const dir = path.join(fx.main, '.builders', 'air-99');
      fx.git(fx.main, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
      const head = fx.commit(dir, { 'codev/state/air-99_thread.md': '# 99\n' }, 'work');
      writeScaffold(dir);
      fx.git(dir, 'push', '-q', 'origin', branch);
      const b: Builder = { id: 'air-99', branch, dir, head };
      mergeBuilder(fx, b);
      prIs(b, 99, 'MERGED');
      const row = rowFor(b);

      const reason = `"quoted" $(touch pwned3) \`touch pwned4\``;
      lock(b, formatHoldReason({ by: 'architect:main', at: '2026-12-05T00:00:00Z', reason }));
      expect(await run({ project: row.id })).toBe(1);
      expect(output()).toContain(`hold set by architect:main at 2026-12-05T00:00:00Z: ${reason}`);

      fx.git(fx.main, 'worktree', 'unlock', dir);
      expect(await run({ project: row.id })).toBe(0);
      expect(localTip(branch)).toBeNull();
      expect(originTip(branch)).toBe(head);
      for (const where of [fx.main, process.cwd(), dir]) {
        for (const name of ['pwned', 'pwned2', 'pwned3', 'pwned4']) expect(fs.existsSync(path.join(where, name)), `${where}/${name}`).toBe(false);
      }
    });
  });

  it('--keep-ignored only prints that it is no longer needed', async () => {
    const b = finished('air-98');
    rowFor(b);
    expect(await run({ project: 'builder-air-98', keepIgnored: true })).toBe(0);
    expect(output()).toContain('info: keep-list files are always kept now; --keep-ignored is no longer needed');
  });

  it('no selector, or two, is a failure (exit 2)', async () => {
    expect(await run({})).toBe(2);
    expect(await run({ project: 'a', task: 'b' })).toBe(2);
  });

  it('an empty selector value counts as not given', async () => {
    const b = finished('air-97');
    const row = rowFor(b);
    expect(await run({ project: row.id, issue: '' })).toBe(0);
    expect(fs.existsSync(b.dir)).toBe(false);
  });
});
