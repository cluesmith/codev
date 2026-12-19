/**
 * Spec 1229, plan phase 4: `afx status` judges each builder's gate by its PR's state (S1, S2).
 *
 * - Tower up: the gate and its note come from the overview row Tower judged (`prGatePr` present),
 *   matched by role id, with no forge read of its own.
 * - Tower down, an older Tower (rows without `prGatePr`), or a builder Tower does not list:
 *   `afx status` reads each waiting gate's PR itself, once per distinct PR, and applies the same
 *   overlay. A successful read ends a merged or closed gate (`PR #N merged` in the Gate column);
 *   a failed one keeps the gate with `PR state not checked: <reason>`.
 *
 * Drives the real `status()` against a temp workspace with real worktree status.yaml files; Tower
 * and state.db are mocked, and the PR read is injected (`setPrStateReaderForTests`).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrState } from '../../lib/pr-state.js';
import { setPrStateReaderForTests } from '../../lib/pr-state-read.js';

const mockGetConfig = vi.fn();
const mockLoadState = vi.fn();
const mockIsRunning = vi.fn();
const mockGetOverview = vi.fn();
const mockLoggerRow = vi.fn();

vi.mock('../utils/config.js', () => ({ getConfig: () => mockGetConfig() }));
vi.mock('../state.js', () => ({ loadState: (...a: any[]) => mockLoadState(...a) }));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    isRunning: (...a: any[]) => mockIsRunning(...a),
    probeHealth: async () => ((await mockIsRunning()) ? { state: 'running' } : { state: 'not-running' }),
    getHealth: async () => ({ uptime: 1, activeWorkspaces: 1, memoryUsage: 0 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: async () => ({ name: 'ws', active: true, terminals: [] }),
    getOverview: (...a: any[]) => mockGetOverview(...a),
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../lib/builder-activity.js', () => ({ gatherBuilderActivity: vi.fn() }));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn(), kv: vi.fn(), blank: vi.fn(),
    row: (...a: any[]) => mockLoggerRow(...a),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

import { status } from '../commands/status.js';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const HOUR = 3_600_000;
const REQUESTED = new Date(Date.now() - 2 * HOUR - 60_000).toISOString();
const MERGED: PrState = { state: 'merged', mergedAt: '2026-11-26T10:00:00Z' };
const UNAVAILABLE: PrState = { state: 'not checked', reason: 'unavailable: gh: could not resolve host' };

let workspace: string;
let reads: number[];
let answers: Record<number, PrState>;

/** A builder at its `pr` gate, requested 2h ago and tied to PR `n`. */
function builderAtPrGate(dir: string, id: string, n: number | null): void {
  const projectDir = path.join(workspace, '.builders', dir, 'codev', 'projects', `${id}-feature`);
  fs.mkdirSync(projectDir, { recursive: true });
  const lines = [`id: '${id}'`, 'protocol: spir', 'phase: review', 'gates:', '  pr:', '    status: pending', `    requested_at: '${REQUESTED}'`];
  if (n !== null) lines.push(`    pr: ${n}`, 'pr_history:', '  - phase: review', `    pr_number: ${n}`);
  fs.writeFileSync(path.join(projectDir, 'status.yaml'), `${lines.join('\n')}\n`);
}

function builderRow(id: string, worktreeName: string) {
  return {
    id, name: worktreeName, type: 'protocol', status: 'implementing', phase: 'init',
    worktree: path.join(workspace, '.builders', worktreeName), branch: `builder/${worktreeName}`,
    terminalId: `term-${id}`, spawnedByArchitect: 'main', protocolName: 'spir',
  };
}

/** The Gate column, by builder id (the seventh since Spec 2178 added Profile and Spec 2458 Estimate). */
function gateCells(): Record<string, string> {
  const rows = mockLoggerRow.mock.calls
    .map((c: any[]) => (c[0] as string[]).map((cell) => stripAnsi(String(cell))))
    .filter((cols) => cols[0] !== 'ID' && cols[0] !== '──');
  return Object.fromEntries(rows.map((cols) => [cols[0], cols[6]]));
}

async function runJson(): Promise<any> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await status({ json: true });
    return JSON.parse(log.mock.calls[0][0]);
  } finally {
    log.mockRestore();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-status-'));
  mockGetConfig.mockReturnValue({ workspaceRoot: workspace });
  builderAtPrGate('spir-42', '42', 420);
  builderAtPrGate('spir-43', '43', 430);
  mockLoadState.mockReturnValue({
    architects: [], builders: [builderRow('builder-spir-42', 'spir-42'), builderRow('builder-spir-43', 'spir-43')], utils: [], annotations: [],
  });
  reads = [];
  answers = {};
  setPrStateReaderForTests(async (n) => {
    reads.push(n);
    return answers[n] ?? UNAVAILABLE;
  });
});

afterEach(() => {
  setPrStateReaderForTests(null);
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe('afx status with Tower up: the overview\'s judgement', () => {
  beforeEach(() => {
    mockIsRunning.mockResolvedValue(true);
    mockGetOverview.mockResolvedValue({
      builders: [
        { roleId: 'builder-spir-42', lastDataAt: null, blockedGate: null, blockedSince: null, gatePrNote: 'PR #420 merged', prGatePr: 420 },
        {
          roleId: 'builder-spir-43', lastDataAt: null, blockedGate: 'pr', blockedSince: REQUESTED,
          gatePrNote: 'PR state not checked: rate-limited until 2026-11-26T12:15:00.000Z', prGatePr: 430,
        },
      ],
      heldCount: 0,
      mailboxEscalated: false,
    });
  });

  it('S1/S2: the Gate column shows Tower\'s answer, and no forge read is made', async () => {
    await status({});
    expect(gateCells()).toEqual({
      'builder-spir-42': 'PR #420 merged',
      'builder-spir-43': 'pr (2h) — PR state not checked: rate-limited until 2026-11-26T12:15:00.000Z',
    });
    expect(reads).toEqual([]);
  });

  it('--json carries the note beside the gate', async () => {
    const payload = await runJson();
    const byId = Object.fromEntries(payload.builders.map((b: any) => [b.id, b]));
    expect(byId['builder-spir-42']).toMatchObject({ gate: null, gatePrNote: 'PR #420 merged' });
    expect(byId['builder-spir-43']).toMatchObject({
      gate: { name: 'pr', since: REQUESTED },
      gatePrNote: 'PR state not checked: rate-limited until 2026-11-26T12:15:00.000Z',
    });
  });

  it('an older Tower (rows without prGatePr) or a builder it does not list: afx status reads the PR itself', async () => {
    mockGetOverview.mockResolvedValue({
      builders: [{ roleId: 'builder-spir-42', lastDataAt: null, blockedGate: 'pr', blockedSince: REQUESTED }],
      heldCount: 0,
    });
    answers[420] = MERGED;
    answers[430] = { state: 'closed' };
    await status({});
    expect(gateCells()).toEqual({ 'builder-spir-42': 'PR #420 merged', 'builder-spir-43': 'PR #430 closed' });
    expect(reads.sort()).toEqual([420, 430]);
  });
});

describe('afx status with Tower down: its own read', () => {
  beforeEach(() => {
    mockIsRunning.mockResolvedValue(false);
  });

  it('S2: a successful read ends the merged gate; an open PR keeps its gate', async () => {
    answers[420] = MERGED;
    answers[430] = { state: 'open' };
    await status({});
    expect(gateCells()).toEqual({ 'builder-spir-42': 'PR #420 merged', 'builder-spir-43': 'pr (2h)' });
    expect(reads.sort()).toEqual([420, 430]);
  });

  it('S2: a failed read keeps the gate waiting, with the read\'s reason', async () => {
    answers[420] = MERGED;
    await status({});
    expect(gateCells()).toEqual({
      'builder-spir-42': 'PR #420 merged',
      'builder-spir-43': 'pr (2h) — PR state not checked: unavailable: gh: could not resolve host',
    });
    const payload = await runJson();
    const b43 = payload.builders.find((b: any) => b.id === 'builder-spir-43');
    expect(b43).toMatchObject({ gate: { name: 'pr' }, gatePrNote: 'PR state not checked: unavailable: gh: could not resolve host' });
  });

  it('one read per distinct PR; a gate with no PR on record costs none', async () => {
    fs.rmSync(path.join(workspace, '.builders', 'spir-43'), { recursive: true, force: true });
    builderAtPrGate('spir-43', '43', 420);
    builderAtPrGate('spir-44', '44', null);
    mockLoadState.mockReturnValue({
      architects: [],
      builders: [builderRow('builder-spir-42', 'spir-42'), builderRow('builder-spir-43', 'spir-43'), builderRow('builder-spir-44', 'spir-44')],
      utils: [],
      annotations: [],
    });
    answers[420] = MERGED;
    await status({});
    expect(reads).toEqual([420]);
    expect(gateCells()).toEqual({ 'builder-spir-42': 'PR #420 merged', 'builder-spir-43': 'PR #420 merged', 'builder-spir-44': 'pr (2h)' });
  });
});
