/**
 * Spec 2104 (F1, #2047): the first-run screen words in `afx status` and `afx manager status`.
 *
 * In-process with a mocked Tower client, as the Spec 1313 and Spec 2041 status suites are,
 * because both commands always ask a Tower and an e2e test would read the live one. `afx status`
 * names the screen an architect's or builder's held mail waits on, from the overview's
 * `heldDetails` (the gate detail on its newest held row), and shows the Machine Manager's reason;
 * `afx manager status` shows the Machine Manager's reason. A detail that names no first-run screen,
 * and an overview from an older Tower without `heldDetails`, keep today's output.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { NO_INPUT_BOX_SCREEN, NO_INPUT_BOX_SUMMARY, NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/hold-verdict';

const mockLoadState = vi.fn();
const mockGetOverview = vi.fn();
const mockGetMachineManager = vi.fn();
const kv = vi.fn();
const info = vi.fn();

vi.mock('../utils/config.js', () => ({
  getConfig: vi.fn(() => ({ workspaceRoot: '/fake/workspace' })),
}));
vi.mock('../state.js', () => ({
  loadState: (...a: unknown[]) => mockLoadState(...a),
}));
vi.mock('../lib/tower-client.js', () => ({
  getTowerClient: () => ({
    probeHealth: async () => ({ state: 'running' }),
    getHealth: async () => ({ status: 'healthy', uptime: 1, activeWorkspaces: 1, memoryUsage: 0 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: async () => ({
      path: '/fake/workspace',
      name: 'project',
      active: true,
      terminals: [
        { type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main', pid: 1, terminalId: 's1' },
        { type: 'architect', id: 'architect:review', label: 'review', url: '', active: true, architectName: 'review', pid: 2, terminalId: 's2' },
      ],
    }),
    getOverview: (...a: unknown[]) => mockGetOverview(...a),
    getMachineManager: (...a: unknown[]) => mockGetMachineManager(...a),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
  }),
}));
vi.mock('../../lib/config.js', () => ({ loadConfig: vi.fn(() => ({})) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(), success: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(), blank: vi.fn(), row: vi.fn(),
    kv: (...a: unknown[]) => kv(...a),
    info: (...a: unknown[]) => info(...a),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(msg);
  }),
}));

import { status } from '../commands/status.js';
import { managerStatus } from '../commands/manager.js';

const ANSI = /\x1b\[[0-9;]*m/g;
const plain = (value: unknown) => String(value).replace(ANSI, '');

const TRUST_WORDS = 'waiting for your answer in its terminal: Claude Code asks whether to trust this folder';
const SIGN_IN_WORDS = 'waiting for you to sign in';
const SM_REASON = `${TRUST_WORDS}. Run \`afx manager attach\` to answer it, or answer it in its pane on Tower's page`;

function builder(id: string) {
  return {
    id, name: id, type: 'spec', status: 'implementing', phase: 'impl', worktree: `/fake/workspace/.builders/${id}`,
    branch: `builder/${id}`, terminalId: `term-${id}`, spawnedByArchitect: 'main',
  };
}

function machineManager(overrides: Partial<MachineManagerState> = {}): MachineManagerState {
  return {
    state: 'running', harness: 'claude', reason: null, firstRunScreen: null, readinessKnown: true, address: 'manager',
    since: '2026-12-08T00:00:00.000Z', terminalId: 'sm-terminal', ...overrides,
  };
}

function overview(heldDetails?: Record<string, string>) {
  return {
    builders: [{ roleId: 'builder-a', heldCount: 1 }, { roleId: 'builder-b', heldCount: 2 }],
    heldCount: 4,
    mailboxEscalated: false,
    pendingPRs: [],
    backlog: [],
    ...(heldDetails ? { heldDetails } : {}),
  };
}

/** Every line `afx status` printed through `logger.info`, plain. */
function infoLines(): string[] {
  return info.mock.calls.map(([text]) => plain(text));
}

describe('Spec 2104 F1 — `afx status` names the first-run screen an agent waits on', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadState.mockReturnValue({ architect: null, architects: [{ name: 'main', cmd: 'claude' }, { name: 'review', cmd: 'claude' }], builders: [builder('builder-a'), builder('builder-b')], utils: [], annotations: [] });
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager() });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('an architect and a builder whose newest held row names a screen show its words under their rows; others show nothing', async () => {
    mockGetOverview.mockResolvedValue(overview({ main: 'sign-in', 'builder-a': 'first-run:folder-trust', 'builder-b': 'user-text' }));
    await status({});
    const lines = infoLines();
    const mainRow = lines.findIndex((l) => l.startsWith('  main ('));
    expect(lines[mainRow + 1]).toBe(`    ↳ ${SIGN_IN_WORDS}`);
    const reviewRow = lines.findIndex((l) => l.startsWith('  review ('));
    expect(lines[reviewRow + 1]).not.toMatch(/↳/);
    expect(lines).toContain(`  ↳ ${TRUST_WORDS}`);
    // builder-b's detail names no first-run screen: nothing beside it.
    expect(lines.filter((l) => l.includes('↳'))).toHaveLength(2);
  });

  it('--json carries the words as `waiting` on each architect and builder, null where none', async () => {
    mockGetOverview.mockResolvedValue(overview({ main: 'sign-in', 'builder-a': 'first-run:folder-trust', 'builder-b': 'user-text' }));
    await status({ json: true });
    const payload = JSON.parse(String(logSpy.mock.calls[0][0]));
    // Spec 2178: each architect also carries its launch fields; these rows have no record.
    const unrecorded = { notStarted: null, profile: null, harness: null, launchUnreadable: null };
    expect(payload.architects).toEqual([
      { name: 'main', waiting: SIGN_IN_WORDS, ...unrecorded },
      { name: 'review', waiting: null, ...unrecorded },
    ]);
    expect(payload.builders.map((b: { id: string; waiting: string | null }) => [b.id, b.waiting])).toEqual([
      ['builder-a', TRUST_WORDS],
      ['builder-b', null],
    ]);
  });

  // Issue #2214: the served state carries a short line; `afx status` has room for the whole.
  it('an agent in whose terminal no input box is found shows the full words under its row, not the served short line', async () => {
    const agentState = { state: 'needs-input', needsInput: { kind: 'dialog', screen: NO_INPUT_BOX_SCREEN, summary: NO_INPUT_BOX_SUMMARY } };
    const base = overview();
    mockGetOverview.mockResolvedValue({
      ...base, builders: [{ ...base.builders[0], agentState }, base.builders[1]], architects: [{ name: 'main', agentState }],
    });
    await status({});
    expect(infoLines().filter((l) => l.includes('↳'))).toEqual([`    ↳ ${NO_INPUT_BOX_WORDS}`, `  ↳ ${NO_INPUT_BOX_WORDS}`]);
  });

  it("an overview from a Tower without heldDetails keeps today's output", async () => {
    mockGetOverview.mockResolvedValue(overview());
    await status({});
    expect(infoLines().some((l) => l.includes('↳'))).toBe(false);
  });

  it("the Machine Manager's line carries its reason: the words for a named screen", async () => {
    mockGetOverview.mockResolvedValue(overview());
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({ state: 'not-ready', reason: SM_REASON, firstRunScreen: 'folder-trust' }) });
    await status({});
    expect(plain(kv.mock.calls.find(([key]) => key === '  Machine Manager')?.[1])).toBe('not ready (claude)');
    expect(infoLines()).toContain(`    ${SM_REASON}`);
  });
});

describe('Spec 2104 F1 — `afx manager status` shows the words', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('its reason is the screen’s words and how to answer it', async () => {
    mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: machineManager({ state: 'not-ready', reason: SM_REASON, firstRunScreen: 'folder-trust' }) });
    await managerStatus({});
    expect(plain(kv.mock.calls.find(([key]) => key === 'Machine Manager')?.[1])).toBe('not ready (claude)');
    expect(kv.mock.calls.find(([key]) => key === '  Reason')?.[1]).toBe(SM_REASON);
  });

  it('--json carries the screen and the words', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const sm = machineManager({ state: 'not-ready', reason: SM_REASON, firstRunScreen: 'folder-trust' });
      mockGetMachineManager.mockResolvedValue({ ok: true, machineManager: sm });
      await managerStatus({ json: true });
      expect(JSON.parse(String(logSpy.mock.calls[0][0]))).toEqual(sm);
    } finally {
      logSpy.mockRestore();
    }
  });
});
