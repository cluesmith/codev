/**
 * Spec 2045 (plan phase 3): the machine's agents read, `GET /api/machine/agents`'s answer, over real
 * temporary workspaces, a temporary global.db and a real overview cache, with Tower's terminals
 * and PTY sessions injected.
 *
 * - Exactly the contract's fields; every known workspace listed, a stopped one with no agents.
 * - Architects: live ones only, `main` first, with the dashboard's tab ids; a running workspace
 *   with no architect has none.
 * - Builders: only those with a terminal; owner from the builders table (none recorded, one not
 *   running); the last `pr_history` entry's number and merged flag; served state; tab id only
 *   while its session is live.
 * - The forge: a cold cache gives `status.yaml` titles and unknown drafts, a warm one its titles
 *   and drafts, and neither makes the cache fetch.
 * - One workspace whose builders cannot be read carries its error; the others are intact.
 * - Shared: ten concurrent calls build once; a call within 1 s of a settled build reuses it.
 * - Budget: 50 known and 15 running workspaces with builders, timed (median of 5), with no process
 *   spawned and no network call made.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  MachineAgentsReport,
  MachineAgentsWorkspace,
  MachineArchitectRow,
  MachineBuilderPr,
  MachineBuilderRow,
  MachineIdeAvailability,
  PeerReadResult,
} from '@cluesmith/codev-types';
import type { PtySession } from '../../terminal/pty-session.js';

// Every way to start a process, watched (and still working), so a read that spawned one is seen.
const spawned = vi.hoisted(() => ({ calls: [] as string[] }));
async function watchedChildProcess(importOriginal: () => Promise<typeof import('node:child_process')>) {
  const actual = await importOriginal();
  const watch = <T extends (...args: never[]) => unknown>(name: string, fn: T) =>
    ((...args: Parameters<T>) => { spawned.calls.push(name); return fn(...args); }) as T;
  const watchedFns = {
    spawn: watch('spawn', actual.spawn),
    spawnSync: watch('spawnSync', actual.spawnSync),
    exec: watch('exec', actual.exec),
    execSync: watch('execSync', actual.execSync),
    execFile: watch('execFile', actual.execFile),
    execFileSync: watch('execFileSync', actual.execFileSync),
    fork: watch('fork', actual.fork),
  };
  return { ...actual, ...watchedFns, default: { ...actual, ...watchedFns } };
}
vi.mock('node:child_process', (importOriginal) => watchedChildProcess(importOriginal as never));
vi.mock('child_process', (importOriginal) => watchedChildProcess(importOriginal as never));

// The overview cache's forge fetches: recorded, and answered from `forge.lists` (the four-call mode).
const { forge, dbState } = vi.hoisted(() => ({
  forge: {
    calls: [] as string[],
    lists: {} as Record<string, unknown>,
  },
  dbState: { globalDbPath: '' },
}));
vi.mock('../../lib/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/github.js')>();
  return {
    ...actual,
    overviewBackend: () => 'gh',
    overviewPlan: () => ({
      mode: 'four-call',
      cause: { kind: 'bundle-disabled' },
      runnable: ['pr-list', 'issue-list', 'recently-closed', 'recently-merged'],
    }),
    fetchForOverview: async (concept: string) => {
      forge.calls.push(concept);
      return { data: forge.lists[concept] ?? [], error: null };
    },
  };
});
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDbPath: () => dbState.globalDbPath };
});

import { OverviewCache, loadStoredBuilderIdentities } from '../servers/overview.js';
import { builderOwnersOf, readMachineStatus, type MachineStatusSources } from '../servers/machine-status.js';
import {
  SharedMachineAgentsRead,
  readMachineAgents,
  machineAgentsReport,
  withoutLiveTerminals,
  type MachineAgentsSources,
  type MachineAgentsWorkspaceSource,
} from '../servers/machine-agents.js';
import { SHARED_BUILD_REUSE_MS } from '../servers/shared-builds.js';
import { agentStateStore } from '../servers/agent-state/store.js';
import { normalizeWorkspacePath } from '../servers/tower-utils.js';
import { workspaceKey } from '../utils/workspace-path.js';
import type { WorkspaceTerminals } from '../servers/tower-types.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { projectAgents } from '../peer/reads.js';
import { renderMachineAgents } from '../commands/machine-render.js';
import { writeEstimate } from '../../lib/builder-estimate.js';

/** Each type's fields, each named once: the compiler fails these if one is added or dropped. */
const REPORT_FIELDS = Object.keys({ generatedAt: true, ide: true, workspaces: true } satisfies Record<keyof MachineAgentsReport, true>).sort();
const WORKSPACE_FIELDS = Object.keys({
  path: true, name: true, running: true, lastUsed: true, error: true, architects: true, builders: true,
  // `architectsNotStarted` (Spec 2178) is there only when an architect has yet to start.
} satisfies Record<Exclude<keyof MachineAgentsWorkspace, 'architectsNotStarted'>, true>).sort();
// `terminalId` and `harness` (Issue #2492) are there only for a live writable session, which these
// fixtures' sessions are not.
type LiveTerminalField = 'terminalId' | 'harness';
const ARCHITECT_FIELDS = Object.keys({
  name: true, tabId: true, agentState: true, lastDataAt: true,
} satisfies Record<Exclude<keyof MachineArchitectRow, LiveTerminalField>, true>).sort();
const BUILDER_FIELDS = Object.keys({
  id: true, roleId: true, tabId: true, issueId: true, issueTitle: true, protocol: true, phase: true, protocolPhase: true,
  planPhases: true, progress: true, estimate: true, estimateAt: true, estimateChangedAt: true, phaseSince: true, blockedGate: true, blockedSince: true, spawnedByArchitect: true,
  worktreePath: true, pr: true, agentState: true, lastDataAt: true,
} satisfies Record<Exclude<keyof MachineBuilderRow, LiveTerminalField>, true>).sort();
const PR_FIELDS = Object.keys({ number: true, merged: true, draft: true } satisfies Record<keyof MachineBuilderPr, true>).sort();

const NOW = new Date('2026-12-02T12:00:00.000Z');
const LAST_DATA = Date.parse('2026-12-02T11:59:00.000Z');

let tmpDir: string;

beforeEach(() => {
  // Tower's own spelling of a workspace (on Windows the long name of the runner's 8.3 temp folder,
  // RUNNER~1), so the builders rows, worktree paths and expectations all match what Tower registers.
  tmpDir = normalizeWorkspacePath(fs.mkdtempSync(path.join(os.tmpdir(), 'machine-agents-')));
  dbState.globalDbPath = path.join(tmpDir, 'global.db');
  spawned.calls.length = 0;
  forge.calls.length = 0;
  forge.lists = {};
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------
// A stand-in Tower: workspaces on disk, the builders table, terminals and PTY sessions.
// ---------------------------------------------------------------------------------------------

interface StandInBuilder {
  /** The worktree's name, `spir-<n>`; its project id is `<n>`. */
  dir: string;
  statusYaml: string;
  /** The architect recorded as its spawner; `undefined` writes no row at all. */
  owner?: string | null;
  /** Whether Tower holds a terminal for it, and whether its PTY session is still there. */
  terminal: 'live' | 'session-gone' | 'none';
}

interface StandInWorkspace {
  source: MachineAgentsWorkspaceSource;
  terminals: WorkspaceTerminals;
}

const sessions = new Map<string, PtySession>();
const sessionLookup = { getSession: (id: string) => sessions.get(id) };

function status(id: string, lines: string[] = []): string {
  return [`id: '${id}'`, `title: slug-of-${id}`, 'protocol: spir', ...lines].join('\n');
}

function standInWorkspace(
  name: string,
  options: { running?: boolean; architects?: string[]; builders?: StandInBuilder[]; lastUsed?: string } = {},
): StandInWorkspace {
  const workspacePath = path.join(tmpDir, name);
  fs.mkdirSync(workspacePath, { recursive: true });
  const terminals: WorkspaceTerminals = { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() };
  for (const architect of options.architects ?? []) {
    const terminalId = `term-${name}-${architect}`;
    terminals.architects.set(architect, terminalId);
    sessions.set(terminalId, { lastDataAt: LAST_DATA, pid: 100, shellperBacked: true } as PtySession);
  }
  const rows: Array<{ worktree: string; id: string; owner: string | null }> = [];
  for (const builder of options.builders ?? []) {
    const projectId = builder.dir.replace(/^spir-/, '');
    const worktree = path.join(workspacePath, '.builders', builder.dir);
    const projectDir = path.join(worktree, 'codev', 'projects', `${projectId}-x`);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'status.yaml'), builder.statusYaml);
    const roleId = `builder-${builder.dir}`;
    if (builder.owner !== undefined) rows.push({ worktree, id: roleId, owner: builder.owner });
    if (builder.terminal !== 'none') {
      const terminalId = `term-${name}-${roleId}`;
      terminals.builders.set(roleId, terminalId);
      if (builder.terminal === 'live') {
        sessions.set(terminalId, { lastDataAt: LAST_DATA, pid: 200, shellperBacked: true } as PtySession);
      }
    }
  }
  if (rows.length > 0) writeBuilderRows(workspacePath, rows);
  return {
    source: {
      workspacePath,
      workspaceName: name,
      running: options.running ?? true,
      ...(options.lastUsed ? { lastUsed: options.lastUsed } : {}),
    },
    terminals,
  };
}

function writeBuilderRows(workspacePath: string, rows: Array<{ worktree: string; id: string; owner: string | null }>): void {
  const db = new Database(dbState.globalDbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS builders (
    workspace_path TEXT NOT NULL, id TEXT NOT NULL, worktree TEXT NOT NULL, issue_number TEXT,
    spawned_by_architect TEXT, PRIMARY KEY (workspace_path, id)
  )`);
  const insert = db.prepare('INSERT INTO builders (workspace_path, id, worktree, issue_number, spawned_by_architect) VALUES (?, ?, ?, ?, ?)');
  for (const row of rows) insert.run(normalizeWorkspacePath(workspacePath), row.id, row.worktree, null, row.owner);
  db.close();
}

function sources(
  list: StandInWorkspace[],
  cache = new OverviewCache(),
  harnessOf: MachineAgentsSources['harnessOf'] = () => null,
): MachineAgentsSources {
  // Keyed the way Tower keys its terminals (workspaceKey).
  const byPath = new Map(list.map((w) => [workspaceKey(w.source.workspacePath), w.terminals]));
  return {
    workspaces: async () => list.map((w) => w.source),
    terminals: async (root) => {
      const entry = byPath.get(root);
      if (!entry) throw new Error(`no terminals entry for ${root}`);
      return entry;
    },
    sessions: () => sessionLookup,
    forgeFacts: (root) => cache.peekForgeFacts(root),
    harnessOf,
    now: () => NOW,
  };
}

const AT_PR_GATE = [
  'phase: review',
  'gates:',
  '  pr:',
  '    status: pending',
  "    requested_at: '2026-12-02T10:00:00.000Z'",
  'pr_history:',
  '  - phase: implement',
  '    pr_number: 300',
  '    merged: true',
  '  - phase: review',
  '    pr_number: 301',
  '    branch: builder/spir-101',
];
const IMPLEMENTING = [
  'phase: implement',
  'current_plan_phase: phase_2',
  'plan_phases:',
  '  - id: phase_1',
  '    title: One',
  '    status: complete',
  '  - id: phase_2',
  '    title: Two',
  '    status: in_progress',
  '  - id: phase_3',
  '    title: Three',
  '    status: pending',
];

/** The machine the tests share: two architects and four builders in `codev`, and three more workspaces. */
function statusReport(): StandInWorkspace[] {
  return [
    standInWorkspace('codev', {
      architects: ['review', 'main'],
      builders: [
        { dir: 'spir-101', statusYaml: status('101', AT_PR_GATE), owner: 'review', terminal: 'live' },
        { dir: 'spir-102', statusYaml: status('102', IMPLEMENTING), terminal: 'live' },
        { dir: 'spir-103', statusYaml: status('103', ['phase: implement']), owner: 'ghost', terminal: 'live' },
        { dir: 'spir-104', statusYaml: status('104', ['phase: implement']), owner: null, terminal: 'session-gone' },
        { dir: 'spir-105', statusYaml: status('105', ['phase: implement']), owner: 'main', terminal: 'none' },
      ],
    }),
    standInWorkspace('solo', { builders: [{ dir: 'spir-201', statusYaml: status('201', ['phase: implement']), owner: 'main', terminal: 'live' }] }),
    standInWorkspace('stopped', { running: false, lastUsed: '2026-11-30T08:00:00.000Z' }),
    standInWorkspace('broken', { architects: ['main'] }),
  ];
}

const builderOf = (w: MachineAgentsWorkspace, id: string) => w.builders.find((b) => b.id === id)!;

describe('Spec 2045 — the machine agents read', () => {
  beforeEach(() => {
    sessions.clear();
  });

  it("answers for every known workspace with exactly the contract's fields", async () => {
    const list = statusReport();
    const build = await readMachineAgents(sources(list));
    const report = await machineAgentsReport(
      { read: async () => build } as unknown as SharedMachineAgentsRead,
      async () => ({ available: true, reason: null }),
    );

    expect(Object.keys(report).sort()).toEqual(REPORT_FIELDS);
    expect(report.generatedAt).toBe(NOW.toISOString());
    expect(report.workspaces.map((w) => w.name)).toEqual(['codev', 'solo', 'stopped', 'broken']);
    for (const w of report.workspaces) {
      expect(Object.keys(w).sort()).toEqual(WORKSPACE_FIELDS);
      for (const a of w.architects) expect(Object.keys(a).sort()).toEqual(ARCHITECT_FIELDS);
      for (const b of w.builders) {
        expect(Object.keys(b).sort()).toEqual(BUILDER_FIELDS);
        if (b.pr) expect(Object.keys(b.pr).sort()).toEqual(PR_FIELDS);
      }
    }
  });

  it("architects: live ones, main first, with the dashboard's tab ids and their live facts", async () => {
    const [codev] = (await readMachineAgents(sources(statusReport()))).workspaces;
    expect(codev.architects).toEqual([
      { name: 'main', tabId: 'architect', agentState: null, lastDataAt: new Date(LAST_DATA).toISOString() },
      { name: 'review', tabId: 'architect:review', agentState: null, lastDataAt: new Date(LAST_DATA).toISOString() },
    ]);
  });

  it('a running workspace with no architect has none; its builders are still listed', async () => {
    const solo = (await readMachineAgents(sources(statusReport()))).workspaces[1];
    expect(solo).toMatchObject({ name: 'solo', running: true, error: null, architects: [] });
    expect(solo.builders.map((b) => [b.id, b.spawnedByArchitect])).toEqual([['spir-201', 'main']]);
  });

  it('a stopped workspace is listed, not running, with when it was last used and no agents', async () => {
    const stopped = (await readMachineAgents(sources(statusReport()))).workspaces[2];
    expect(stopped).toEqual({
      path: path.join(tmpDir, 'stopped'), name: 'stopped', running: false, lastUsed: '2026-11-30T08:00:00.000Z',
      error: null, architects: [], builders: [],
    });
  });

  it('builders: only those with a terminal; the owner as recorded, none recorded, or one not running', async () => {
    const [codev] = (await readMachineAgents(sources(statusReport()))).workspaces;
    expect(codev.builders.map((b) => [b.id, b.spawnedByArchitect]).sort()).toEqual([
      ['spir-101', 'review'],
      ['spir-102', null], // no row in the builders table
      ['spir-103', 'ghost'], // recorded, but no such architect is running
      ['spir-104', null], // a row with no spawner
    ]);
    expect(codev.architects.map((a) => a.name)).not.toContain('ghost');
  });

  it("a builder's porch facts, PR and tab, from the overview's own functions", async () => {
    const [codev] = (await readMachineAgents(sources(statusReport()))).workspaces;
    const atGate = builderOf(codev, 'spir-101');
    expect(atGate).toMatchObject({
      roleId: 'builder-spir-101',
      tabId: 'builder-spir-101',
      issueId: '101',
      protocol: 'spir',
      protocolPhase: 'review',
      blockedGate: 'pr',
      blockedSince: '2026-12-02T10:00:00.000Z',
      worktreePath: path.join(tmpDir, 'codev', '.builders', 'spir-101'),
      // The LAST pr_history entry: its number, not merged; the draft flag is unknown (cold cache).
      pr: { number: 301, merged: false, draft: null },
      lastDataAt: new Date(LAST_DATA).toISOString(),
    });
    expect(atGate.agentState).toMatchObject({ state: 'blocked', source: 'tower' });

    const implementing = builderOf(codev, 'spir-102');
    expect(implementing).toMatchObject({ phase: 'phase_2', protocolPhase: 'implement', blockedGate: null, pr: null });
    expect(implementing.planPhases.map((p) => p.status)).toEqual(['complete', 'in_progress', 'pending']);
    expect(implementing.progress).toBeGreaterThan(0);

    // Registered, but its PTY session is gone: no tab to open, no last output.
    expect(builderOf(codev, 'spir-104')).toMatchObject({ roleId: 'builder-spir-104', tabId: null, lastDataAt: null });
  });

  it("Spec 2458: a builder's estimate as porch recorded it, null when it has said none", async () => {
    const list = statusReport();
    const projectDir = path.join(list[0].source.workspacePath, '.builders', 'spir-102', 'codev', 'projects', '102-x');
    writeEstimate(projectDir, 40, new Date('2026-12-02T11:00:00.000Z'));
    const [codev] = (await readMachineAgents(sources(list))).workspaces;
    expect(builderOf(codev, 'spir-102').estimate).toBe(40);
    expect(builderOf(codev, 'spir-101').estimate).toBeNull();
    // The computed figure is still on the wire, unchanged by the estimate.
    expect(builderOf(codev, 'spir-102').progress).toBeGreaterThan(0);
  });

  it("Spec 2492: a builder's timing facts from its estimate record and porch's phase_since, null where unrecorded", async () => {
    const list = statusReport();
    const projectDir = path.join(list[0].source.workspacePath, '.builders', 'spir-102', 'codev', 'projects', '102-x');
    const statusPath = path.join(projectDir, 'status.yaml');
    fs.writeFileSync(statusPath, `${fs.readFileSync(statusPath, 'utf-8').trimEnd()}\nphase_since: '2026-12-02T09:00:00.000Z'\n`);
    writeEstimate(projectDir, 30, new Date('2026-12-02T10:00:00.000Z'));
    writeEstimate(projectDir, 30, new Date('2026-12-02T11:00:00.000Z'));
    const [codev] = (await readMachineAgents(sources(list))).workspaces;
    expect(builderOf(codev, 'spir-102')).toMatchObject({
      estimateAt: '2026-12-02T11:00:00.000Z',
      estimateChangedAt: '2026-12-02T10:00:00.000Z',
      phaseSince: '2026-12-02T09:00:00.000Z',
    });
    expect(builderOf(codev, 'spir-101')).toMatchObject({ estimateAt: null, estimateChangedAt: null, phaseSince: null });
  });

  it("a builder's served state is the one the store holds (Spec 1595), what it asks included", async () => {
    const list = statusReport();
    const agentWorkspace = normalizeWorkspacePath(list[0].source.workspacePath);
    agentStateStore.apply(agentWorkspace, 'builder-spir-102', {
      agent: { kind: 'builder', worktreePath: path.join(list[0].source.workspacePath, '.builders', 'spir-102') },
      sessionId: 's1',
      event: 'needs-input',
      at: Date.now() - 1_000,
      needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm run deploy:preview' },
    });
    try {
      const [codev] = (await readMachineAgents(sources(list))).workspaces;
      expect(builderOf(codev, 'spir-102').agentState).toMatchObject({
        state: 'needs-input',
        needsInput: { kind: 'permission', tool: 'Bash', summary: 'npm run deploy:preview' },
      });
    } finally {
      agentStateStore.drop(agentWorkspace, 'builder-spir-102');
    }
  });

  it('serves a builder whose turn ended with a background task running as idle, the task as a detail (Issue #2336)', async () => {
    const list = statusReport();
    const agentWorkspace = normalizeWorkspacePath(list[0].source.workspacePath);
    const report = (event: 'turn-started' | 'turn-ended', at: number, extra: { backgroundWork?: boolean } = {}) =>
      agentStateStore.apply(agentWorkspace, 'builder-spir-102', {
        agent: { kind: 'builder', worktreePath: path.join(list[0].source.workspacePath, '.builders', 'spir-102') },
        sessionId: 's1', event, at, ...extra,
      });
    const served = async () => builderOf((await readMachineAgents(sources(list))).workspaces[0], 'spir-102').agentState;
    const t = Date.now();
    try {
      report('turn-started', t - 4_000);
      expect(await served()).toMatchObject({ state: 'working', backgroundWork: false });
      report('turn-ended', t - 3_000, { backgroundWork: true });
      expect(await served()).toMatchObject({ state: 'idle', since: new Date(t - 3_000).toISOString(), backgroundWork: true });
      report('turn-started', t - 2_000);
      expect(await served()).toMatchObject({ state: 'working', backgroundWork: false });
      report('turn-ended', t - 1_000, { backgroundWork: false });
      expect(await served()).toMatchObject({ state: 'idle', backgroundWork: false });
    } finally {
      agentStateStore.drop(agentWorkspace, 'builder-spir-102');
    }
  });

  it('a cold overview cache: titles from status.yaml, drafts not known, and the forge never asked', async () => {
    const [codev] = (await readMachineAgents(sources(statusReport(), new OverviewCache()))).workspaces;
    // Spec 1229: no PR state held, so the gate is shown as the file says.
    expect(builderOf(codev, 'spir-101')).toMatchObject({
      issueTitle: 'slug-of-101', blockedGate: 'pr', pr: { number: 301, merged: false, draft: null },
    });
    expect(builderOf(codev, 'spir-102').issueTitle).toBe('slug-of-102');
    expect(forge.calls).toEqual([]);
  });

  it("a warm overview cache: the issue titles and draft flags it holds, and still no fetch", async () => {
    const list = statusReport();
    const cache = new OverviewCache();
    forge.lists = {
      'pr-list': [{ number: 301, title: 'The PR', url: 'u', reviewDecision: '', body: '', createdAt: '2026-12-01T00:00:00Z', reviewRequests: [], isDraft: true }],
      'issue-list': [{ number: 101, title: 'Make the widget fast', url: 'u', labels: [] }],
    };
    await cache.getOverview(list[0].source.workspacePath);
    forge.calls.length = 0;

    const [codev] = (await readMachineAgents(sources(list, cache))).workspaces;
    expect(builderOf(codev, 'spir-101')).toMatchObject({ issueTitle: 'Make the widget fast', pr: { number: 301, merged: false, draft: true } });
    // Not in the held issue list (a closed issue, say): status.yaml's title.
    expect(builderOf(codev, 'spir-102').issueTitle).toBe('slug-of-102');
    expect(forge.calls).toEqual([]);
  });

  it('Spec 1229 (4b): a PR the held merged list holds is merged, and its gate is not waiting, with no merged flag on file', async () => {
    const list = statusReport();
    const cache = new OverviewCache();
    forge.lists = {
      'recently-merged': [{ number: 301, title: 'The PR', url: 'u', body: '', createdAt: '2026-12-01T00:00:00Z', mergedAt: '2026-12-02T11:00:00Z', headRefName: 'builder/spir-101' }],
    };
    await cache.getOverview(list[0].source.workspacePath);
    forge.calls.length = 0;
    spawned.calls.length = 0;

    const [codev] = (await readMachineAgents(sources(list, cache))).workspaces;
    expect(builderOf(codev, 'spir-101')).toMatchObject({ blockedGate: null, blockedSince: null, pr: { number: 301, merged: true, draft: null } });
    expect(forge.calls).toEqual([]);
    expect(spawned.calls).toEqual([]);
  });

  it("one workspace whose builders cannot be read carries its error; the others are intact", async () => {
    const list = statusReport();
    fs.writeFileSync(path.join(list[3].source.workspacePath, '.builders'), 'not a directory');
    const report = await readMachineAgents(sources(list));
    const broken = report.workspaces[3];
    expect(broken).toMatchObject({ name: 'broken', running: true, builders: [] });
    expect(broken.error).toMatch(/^could not read its builders directory: ENOTDIR/);
    // Its live architect, the way into it, is still listed.
    expect(broken.architects.map((a) => [a.name, a.tabId])).toEqual([['main', 'architect']]);
    expect(report.workspaces.slice(0, 3).map((w) => w.error)).toEqual([null, null, null]);
    expect(report.workspaces[0].builders).toHaveLength(4);
  });

  it("a workspace whose terminals cannot be read carries that as its error", async () => {
    const list = statusReport();
    const failing: MachineAgentsSources = {
      ...sources(list),
      terminals: async (root) => {
        if (root === workspaceKey(list[1].source.workspacePath)) throw new Error('shellper reconnect failed');
        return sources(list).terminals(root);
      },
    };
    const report = await readMachineAgents(failing);
    expect(report.workspaces.map((w) => w.error)).toEqual([null, 'shellper reconnect failed', null, null]);
    expect(report.workspaces[1]).toMatchObject({ architects: [], builders: [] });
  });
});

describe('Issue #2191 — afx machine agents shows an agent that needs a person', () => {
  beforeEach(() => {
    sessions.clear();
  });

  const fixtures = path.join(import.meta.dirname, 'fixtures');
  const ACCOUNT_WORDS =
    'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal';

  /** A Claude Code stand-in session whose screen mirror was fed a recorded capture. */
  async function claudeAt(file: string, cols: number, rows: number): Promise<PtySession> {
    const gateScreen = new SessionScreen(cols, rows);
    gateScreen.feed(fs.readFileSync(path.join(fixtures, file), 'utf8'));
    await gateScreen.read();
    return { lastDataAt: LAST_DATA, pid: 100, shellperBacked: true, command: 'claude', launchArgs: [], cwd: tmpDir, gateScreen } as unknown as PtySession;
  }

  it('lists an agent at the recorded account dialog as needing a person, with the words; one at a clean prompt is not', async () => {
    const ws = standInWorkspace('desk', {
      architects: ['main', 'review'],
      builders: [{ dir: 'spir-301', statusYaml: status('301', IMPLEMENTING), owner: 'main', terminal: 'live' }],
    });
    sessions.set('term-desk-main', await claudeAt('dialogs/claude-account-dialog-98x46.txt', 98, 46));
    sessions.set('term-desk-review', await claudeAt('gate/claude-idle.clean.txt', 110, 32));
    // The dialog's words quoted above a live composer mid-turn: not the dialog.
    sessions.set('term-desk-builder-spir-301', await claudeAt('dialogs/claude-account-dialog-quoted-168x83.negative.txt', 168, 83));

    const read = projectAgents(await readMachineAgents(sources([ws]))) as Extract<PeerReadResult, { read: 'agents' }>;

    // What the read carries, here and to another Tower: identifiers, none of the dialog's words.
    const [desk] = read.agents.workspaces;
    expect(desk.architects.map((a) => [a.name, a.agentState])).toEqual([
      ['main', { state: 'needs-input', since: new Date(LAST_DATA).toISOString(), needsInput: { kind: 'dialog', screen: 'dialog:account' } }],
      ['review', null],
    ]);
    expect(desk.builders[0].agentState?.needsInput).toBeUndefined();
    expect(JSON.stringify(read)).not.toContain('which account');

    // What afx machine agents prints: the words, written by the reader from the id.
    const lines = renderMachineAgents(read.agents);
    const needs = lines.slice(lines.indexOf('Needs a person') + 1, lines.indexOf('Workspaces') - 1);
    expect(needs).toHaveLength(1);
    expect(needs[0].startsWith(`  desk: architect main: ${ACCOUNT_WORDS}, since `), needs[0]).toBe(true);
  });

  it('prints none under Needs a person when no agent waits on one', async () => {
    const ws = standInWorkspace('quiet', { architects: ['main'] });
    sessions.set('term-quiet-main', await claudeAt('gate/claude-idle.clean.txt', 110, 32));
    const read = projectAgents(await readMachineAgents(sources([ws]))) as Extract<PeerReadResult, { read: 'agents' }>;
    const lines = renderMachineAgents(read.agents);
    expect(lines[lines.indexOf('Needs a person') + 1]).toBe('  none');
  });

  it('lists an agent at needs-input with no detail, as an older Tower reads it, as needing a person (CMAP)', () => {
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    const lines = renderMachineAgents({
      generatedAt: since,
      workspaces: [{
        path: '/srv/older-tower/desk', name: 'desk', running: true, unreadable: false,
        architects: [{ name: 'main', agentState: { state: 'needs-input', since } }],
        builders: [],
      }],
    });
    expect(lines[lines.indexOf('Needs a person') + 1]).toMatch(/^ {2}desk: architect main: needs a person, since /);
  });
});

describe('Spec 2045 — the agents read is shared across callers', () => {
  beforeEach(() => {
    sessions.clear();
  });

  function counted(list: StandInWorkspace[]) {
    const base = sources(list);
    let builds = 0;
    return {
      sources: { ...base, workspaces: () => { builds++; return base.workspaces(); } } satisfies MachineAgentsSources,
      builds: () => builds,
    };
  }

  it('ten concurrent calls produce one build; a call within 1 s of a settled build reuses it', async () => {
    let clock = 1_000_000;
    const { sources: counting, builds } = counted(statusReport());
    const shared = new SharedMachineAgentsRead(counting, () => clock);

    const results = await Promise.all(Array.from({ length: 10 }, () => shared.read()));
    expect(builds()).toBe(1);
    expect(new Set(results).size).toBe(1);

    clock += SHARED_BUILD_REUSE_MS - 1;
    await shared.read();
    expect(builds()).toBe(1);

    clock += 1;
    await shared.read();
    expect(builds()).toBe(2);

    // Tower drops it on every broadcast: the refetch an event triggers builds afresh.
    shared.drop();
    await shared.read();
    expect(builds()).toBe(3);
  });

  it("the IDE's availability is each request's own, over the one shared build", async () => {
    const { sources: counting, builds } = counted(statusReport());
    const shared = new SharedMachineAgentsRead(counting);
    const local: MachineIdeAvailability = { available: true, reason: null };
    const tunnel: MachineIdeAvailability = { available: false, reason: 'not running' };
    const [a, b] = await Promise.all([
      machineAgentsReport(shared, async () => local),
      machineAgentsReport(shared, async () => tunnel),
    ]);
    expect(builds()).toBe(1);
    expect([a.ide, b.ide]).toEqual([local, tunnel]);
    expect(a.workspaces).toBe(b.workspaces);
  });

  it('a failed build is not shared: the next call builds again', async () => {
    const list = statusReport();
    let fail = true;
    let builds = 0;
    const base = sources(list);
    const shared = new SharedMachineAgentsRead({
      ...base,
      workspaces: async () => {
        builds++;
        if (fail) throw new Error('the instance list failed');
        return base.workspaces();
      },
    });
    await expect(shared.read()).rejects.toThrow('the instance list failed');
    fail = false;
    await expect(shared.read()).resolves.toMatchObject({ workspaces: expect.any(Array) });
    expect(builds).toBe(2);
  });
});

/** `/api/machine`'s sources for the stand-in machine: quick stand-ins, but the real builder owners source. */
function machineStatusMachine(list: StandInWorkspace[]): MachineStatusSources {
  return {
    loadavg: () => [1, 1, 1],
    loadUnavailable: null,
    cpus: () => 8,
    totalmem: () => 1,
    freemem: () => 1,
    availableMemory: async () => ({ bytes: 1, basis: 'stand-in' }),
    availableMemoryBasis: 'stand-in',
    fleet: async () => ({ shellperPids: new Set(), fleetRssKb: 0, byWorkspaceKb: new Map() }),
    workspaces: async () => list.map((w) => ({
      ...w.source,
      terminals: [...w.terminals.builders.keys()].map((id) => ({ type: 'builder' as const, id, label: id, url: '', active: true })),
    })),
    agentFarmDir: '/af',
    device: async () => '1',
    statfs: async () => ({ free: 1, total: 1 }),
    origin: async () => ({ url: null, reason: 'stand-in' }),
    decisions: async (paths) => paths.map(() => ({ hasFile: false, filePath: 'codev/state/pending-decisions.md', open: null, reason: null })),
    requestCounts: () => ({ waiting: 0, responding: 0 }),
    builderOwners: (workspacePath) => builderOwnersOf(loadStoredBuilderIdentities(workspacePath)),
    codevVersion: '9.9.9',
    harnesses: () => [],
    machineManager: () => ({ state: 'off', harness: null, reason: null, readinessKnown: true, address: 'manager', since: NOW.toISOString(), terminalId: null }),
  };
}

async function medianOfFive(run: () => Promise<unknown>): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    await run();
    times.push(performance.now() - started);
  }
  return times.sort((x, y) => x - y)[2];
}

describe('Spec 2045 — budget: 50 known and 15 running workspaces', () => {
  beforeEach(() => {
    sessions.clear();
  });

  it('the read answers well under the 2 s poll, spawning no process and making no network call', async () => {
    const list = Array.from({ length: 50 }, (_, i) => {
      const running = i < 15;
      return standInWorkspace(`ws-${String(i).padStart(2, '0')}`, {
        running,
        architects: running ? ['main', 'review'] : [],
        builders: running
          ? Array.from({ length: 4 }, (_, j) => ({
            dir: `spir-${i * 10 + j + 1000}`,
            statusYaml: status(String(i * 10 + j + 1000), j === 0 ? AT_PR_GATE : IMPLEMENTING),
            owner: j % 2 === 0 ? 'main' : 'review',
            terminal: 'live' as const,
          }))
          : [],
      });
    });
    const connect = vi.spyOn(net.Socket.prototype, 'connect');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const read = sources(list);

    let started = performance.now();
    const first = await readMachineAgents(read);
    const coldMs = performance.now() - started;
    expect(first.workspaces).toHaveLength(50);
    expect(first.workspaces.filter((w) => w.running).every((w) => w.error === null && w.builders.length === 4 && w.architects.length === 2)).toBe(true);

    const warmMs = await medianOfFive(() => readMachineAgents(read));

    // R12's owner field on `/api/machine`: the builders table read for each workspace with a builder
    // terminal, through the real source.
    const machine = machineStatusMachine(list);
    const statusReport = await readMachineStatus(machine);
    expect(statusReport.workspaces.filter((w) => w.running).every((w) =>
      w.agents.filter((g) => g.kind === 'builder').map((g) => g.spawnedByArchitect).join() === 'main,review,main,review')).toBe(true);
    const machineMs = await medianOfFive(() => readMachineStatus(machine));

    if (process.env.SPEC_2045_TIMINGS) {
      console.info(`Spec 2045 budget: /api/machine/agents build cold ${coldMs.toFixed(1)} ms, warm ${warmMs.toFixed(1)} ms (warm: median of 5, unshared); ` +
        `/api/machine with the owner field warm ${machineMs.toFixed(1)} ms (median of 5)`);
    }
    // A generous ceiling, under the 2 s poll, so a loaded machine does not make it flaky.
    expect(warmMs).toBeLessThan(1_000);
    expect(machineMs).toBeLessThan(1_000);

    expect(spawned.calls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(forge.calls).toEqual([]);
  }, 30_000);
});

describe('Issue #2492 — each agent row names its live terminal and harness', () => {
  beforeEach(() => {
    sessions.clear();
  });

  /** Make the stand-in session of `terminalId` writable (or not). */
  function writable(terminalId: string, value = true): void {
    const session = sessions.get(terminalId)!;
    sessions.set(terminalId, { ...session, writable: value } as PtySession);
  }

  /** A workspace with two architects and three builders: live, live, exited. */
  function desk(): StandInWorkspace {
    return standInWorkspace('desk', {
      architects: ['main', 'review'],
      builders: [
        { dir: 'spir-401', statusYaml: status('401', IMPLEMENTING), owner: 'main', terminal: 'live' },
        { dir: 'spir-402', statusYaml: status('402', IMPLEMENTING), owner: 'main', terminal: 'live' },
        { dir: 'spir-403', statusYaml: status('403', IMPLEMENTING), owner: 'main', terminal: 'session-gone' },
      ],
    });
  }

  it('gives a live writable agent its terminal id and identified harness; an exited builder neither', async () => {
    const ws = desk();
    for (const id of ['term-desk-main', 'term-desk-review', 'term-desk-builder-spir-401', 'term-desk-builder-spir-402']) writable(id);
    const asked: Array<[string, string, string]> = [];
    const harnessOf: MachineAgentsSources['harnessOf'] = (_session, agent) => {
      asked.push([agent.kind, agent.scope, agent.name]);
      return agent.name === 'builder-spir-402' ? null : 'claude';
    };

    const [w] = (await readMachineAgents(sources([ws], undefined, harnessOf))).workspaces;

    expect(w.architects.map((a) => [a.name, a.terminalId, a.harness])).toEqual([
      ['main', 'term-desk-main', 'claude'],
      ['review', 'term-desk-review', 'claude'],
    ]);
    // Equal to the terminals entry's id, as the Stuck items name it.
    expect(builderOf(w, 'spir-401')).toMatchObject({ terminalId: ws.terminals.builders.get('builder-spir-401'), harness: 'claude' });
    // A writable session whose harness is not identified: the id, no harness.
    const unidentified = builderOf(w, 'spir-402');
    expect(unidentified.terminalId).toBe('term-desk-builder-spir-402');
    expect('harness' in unidentified).toBe(false);
    // Exited: nothing to open.
    const exited = builderOf(w, 'spir-403');
    expect('terminalId' in exited).toBe(false);
    expect('harness' in exited).toBe(false);
    // The identity the Stuck items resolve the harness by: the workspace's scope, the registered names.
    const scope = normalizeWorkspacePath(workspaceKey(ws.source.workspacePath));
    expect(asked.sort()).toEqual([
      ['architect', scope, 'main'],
      ['architect', scope, 'review'],
      ['builder', scope, 'builder-spir-401'],
      ['builder', scope, 'builder-spir-402'],
    ]);
  });

  it('gives a read-only session neither field, and asks for no harness', async () => {
    const ws = desk();
    writable('term-desk-main', false);
    writable('term-desk-builder-spir-401', false);
    const harnessOf = vi.fn(() => 'claude');

    const [w] = (await readMachineAgents(sources([ws], undefined, harnessOf))).workspaces;

    for (const row of [...w.architects, ...w.builders]) {
      expect('terminalId' in row, JSON.stringify(row)).toBe(false);
      expect('harness' in row, JSON.stringify(row)).toBe(false);
    }
    expect(harnessOf).not.toHaveBeenCalled();
  });

  it('withoutLiveTerminals: a copy without either field on any row, the shared build left whole', async () => {
    const ws = desk();
    for (const id of ['term-desk-main', 'term-desk-builder-spir-401']) writable(id);
    const build = await readMachineAgents(sources([ws], undefined, () => 'codex'));
    const before = structuredClone(build);

    const stripped = withoutLiveTerminals(build);

    expect(JSON.stringify(stripped)).not.toContain('terminalId');
    expect(JSON.stringify(stripped)).not.toContain('codex');
    // Everything else is the same report.
    const { terminalId: _a, harness: _b, ...main } = build.workspaces[0].architects[0];
    expect(stripped.workspaces[0].architects[0]).toEqual(main);
    expect(stripped.generatedAt).toBe(build.generatedAt);
    // A local reader after a stripped one still sees the fields.
    expect(build).toEqual(before);
    expect(build.workspaces[0].architects[0].terminalId).toBe('term-desk-main');
  });

  it('never carries them to another Tower: the peer agents read leaves both out', async () => {
    const ws = desk();
    for (const id of ['term-desk-main', 'term-desk-builder-spir-401']) writable(id);
    const local = await readMachineAgents(sources([ws], undefined, () => 'claude'));
    expect(local.workspaces[0].architects[0].terminalId).toBe('term-desk-main');

    const read = projectAgents(local) as Extract<PeerReadResult, { read: 'agents' }>;

    expect(read.agents.workspaces[0].builders.length).toBeGreaterThan(0);
    expect(JSON.stringify(read)).not.toContain('terminalId');
    expect(JSON.stringify(read)).not.toContain('harness');
    expect(JSON.stringify(read)).not.toContain('term-desk');
  });
});
