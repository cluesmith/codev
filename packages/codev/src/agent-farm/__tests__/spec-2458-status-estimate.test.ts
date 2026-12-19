/**
 * Spec 2458: `afx status` shows each builder's own estimate. The table has an Estimate column after
 * Phase (`40%`, or an empty cell when the builder has said none; never `0%` for "not said"), and
 * `--json` carries `estimate` and `estimateSetAt`, both null when unset. Both are read from the
 * builder's worktree, like its phase, so they are the same with Tower down.
 *
 * Drives the real `status()` against a temp workspace with real worktree status.yaml files and
 * estimate records; Tower and state.db are mocked (air-1893's fixtures).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockGetConfig = vi.fn();
const mockLoadState = vi.fn();
const mockIsRunning = vi.fn();
const mockGetHealth = vi.fn();
const mockGetWorkspaceStatus = vi.fn();
const mockGetOverview = vi.fn();
const mockLoggerRow = vi.fn();

vi.mock('../utils/config.js', () => ({ getConfig: () => mockGetConfig() }));
vi.mock('../state.js', () => ({ loadState: (...a: any[]) => mockLoadState(...a) }));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    isRunning: (...a: any[]) => mockIsRunning(...a),
    probeHealth: async () => ((await mockIsRunning()) ? { state: 'running' } : { state: 'not-running' }),
    getHealth: (...a: any[]) => mockGetHealth(...a),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: (...a: any[]) => mockGetWorkspaceStatus(...a),
    getOverview: (...a: any[]) => mockGetOverview(...a),
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../lib/builder-activity.js', () => ({ gatherBuilderActivity: vi.fn() }));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    kv: vi.fn(),
    blank: vi.fn(),
    row: (...a: any[]) => mockLoggerRow(...a),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

import { status } from '../commands/status.js';
import { writeEstimate } from '../../lib/builder-estimate.js';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const SET_AT = '2026-12-18T09:30:00.000Z';

let workspace: string;

/** Write a worktree's status.yaml; returns its project folder. */
function writeStatus(worktreeName: string, id: string): string {
  const projectDir = path.join(workspace, '.builders', worktreeName, 'codev', 'projects', `${id}-feature`);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'status.yaml'), [`id: '${id}'`, 'protocol: aspir', 'phase: implement', ''].join('\n'));
  return projectDir;
}

function builderRow(id: string, worktreeName: string) {
  return {
    id,
    name: worktreeName,
    type: 'protocol',
    status: 'implementing',
    phase: 'init',
    worktree: path.join(workspace, '.builders', worktreeName),
    branch: `builder/${worktreeName}`,
    terminalId: `term-${id}`,
    spawnedByArchitect: 'main',
    protocolName: 'aspir',
  };
}

function header(): string[] {
  return mockLoggerRow.mock.calls.map((c: any[]) => c[0] as string[]).find((cols) => cols[0] === 'ID')!;
}

/** Each builder's row by id, the cells as printed (colour stripped). */
function rowsById(): Record<string, string[]> {
  const rows = mockLoggerRow.mock.calls
    .map((c: any[]) => (c[0] as string[]).map((cell) => stripAnsi(String(cell))))
    .filter((cols) => cols[0] !== 'ID' && cols[0] !== '──');
  return Object.fromEntries(rows.map((r) => [r[0], r]));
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

describe('afx status — the builder\'s estimate (Spec 2458)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2458-status-'));
    mockGetConfig.mockReturnValue({ workspaceRoot: workspace });

    writeEstimate(writeStatus('aspir-40', '40'), 40, new Date(SET_AT));
    writeEstimate(writeStatus('aspir-41', '41'), 0, new Date(SET_AT));
    writeStatus('aspir-42', '42'); // a porch project whose builder has said nothing
    fs.mkdirSync(path.join(workspace, '.builders', 'task-AbCd'), { recursive: true }); // no porch project

    mockLoadState.mockReturnValue({
      architects: [],
      builders: [
        builderRow('builder-aspir-40', 'aspir-40'),
        builderRow('builder-aspir-41', 'aspir-41'),
        builderRow('builder-aspir-42', 'aspir-42'),
        builderRow('builder-task-AbCd', 'task-AbCd'),
      ],
      utils: [],
      annotations: [],
    });
    // Tower down: everything below is read from the worktrees.
    mockIsRunning.mockResolvedValue(false);
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  it('puts an Estimate column after Phase', async () => {
    await status({});
    const cols = header();
    expect(cols.indexOf('Estimate')).toBe(cols.indexOf('Phase') + 1);
    expect(cols.slice(4)).toEqual(['Phase', 'Estimate', 'Gate', 'Last active']);
  });

  it("shows the builder's figure, 0% included, and an empty cell when it has said none", async () => {
    await status({});
    const estimate = header().indexOf('Estimate');
    const byId = rowsById();
    expect(byId['builder-aspir-40'][estimate]).toBe('40%');
    expect(byId['builder-aspir-41'][estimate]).toBe('0%');
    expect(byId['builder-aspir-42'][estimate]).toBe('');
    expect(byId['builder-task-AbCd'][estimate]).toBe('');
  });

  it('keeps the cell within its width, so no row grows', async () => {
    writeEstimate(path.join(workspace, '.builders', 'aspir-40', 'codev', 'projects', '40-feature'), 100, new Date(SET_AT));
    await status({});
    const widths = mockLoggerRow.mock.calls.find((c: any[]) => (c[0] as string[])[0] === 'ID')![1] as number[];
    const estimate = header().indexOf('Estimate');
    expect(widths[estimate]).toBe(9);
    expect(rowsById()['builder-aspir-40'][estimate]).toBe('100%');
  });

  it('carries estimate and estimateSetAt in --json, both null when unset, with Tower down', async () => {
    const payload = await runJson();
    const of = (id: string) => payload.builders.find((b: any) => b.id === id);
    expect(of('builder-aspir-40')).toMatchObject({ estimate: 40, estimateSetAt: SET_AT });
    expect(of('builder-aspir-41')).toMatchObject({ estimate: 0, estimateSetAt: SET_AT });
    for (const id of ['builder-aspir-42', 'builder-task-AbCd']) {
      expect(of(id).estimate, id).toBeNull();
      expect(of(id).estimateSetAt, id).toBeNull();
    }
  });

  it("reads the worktree's record with Tower up, never Tower's row", async () => {
    mockIsRunning.mockResolvedValue(true);
    mockGetHealth.mockResolvedValue({ uptime: 1, activeWorkspaces: 1, memoryUsage: 0 });
    mockGetWorkspaceStatus.mockResolvedValue({ name: 'ws', active: true, terminals: [] });
    mockGetOverview.mockResolvedValue({
      builders: [{ roleId: 'builder-aspir-40', lastDataAt: null, estimate: 90 }, { roleId: 'builder-aspir-42', lastDataAt: null, estimate: 70 }],
      heldCount: 0,
      mailboxEscalated: false,
    });
    const payload = await runJson();
    const of = (id: string) => payload.builders.find((b: any) => b.id === id);
    expect(of('builder-aspir-40')).toMatchObject({ estimate: 40, estimateSetAt: SET_AT });
    expect(of('builder-aspir-42')).toMatchObject({ estimate: null, estimateSetAt: null });
  });
});
