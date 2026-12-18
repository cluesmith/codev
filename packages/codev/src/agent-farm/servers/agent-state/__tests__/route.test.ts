/**
 * Spec 1595, Test 2 (route half) and Test 6 (persistence half):
 * `POST /api/agent-lifecycle`.
 *
 * The validation cases drive `handleAgentLifecycle` directly with an injected
 * store and resolver. The end-to-end cases go through the real `handleRequest`
 * dispatch, so the key check is the real `isRequestAllowed` choke point, and the
 * real resolver reads a real in-memory `global.db` (the standard tower-routes
 * harness: everything else tower-routes imports is stubbed).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { join, resolve as resolvePath } from 'node:path';
import Database from 'better-sqlite3';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';

const holder = vi.hoisted(() => ({ db: null as unknown as Database.Database }));
vi.mock('../../../db/index.js', () => ({ getGlobalDb: () => holder.db }));

vi.mock('../../tower-cron.js', () => ({
  getAllTasks: vi.fn(() => []),
  executeTask: vi.fn(async () => ({ result: 'success', output: 'ok' })),
  getTaskId: vi.fn((ws: string, name: string) => `${ws}:${name}`),
  loadWorkspaceTasks: vi.fn(() => []),
}));
vi.mock('../../tower-instances.js', () => ({
  getInstances: vi.fn(async () => []),
  getKnownWorkspacePaths: vi.fn(() => []),
  getDirectorySuggestions: vi.fn(async () => []),
  launchInstance: vi.fn(async () => ({ success: true })),
  stopTerminal: vi.fn(async () => ({ found: true, notEndedPid: null })),
  stopInstance: vi.fn(async () => ({ ok: true })),
}));
vi.mock('../../tower-terminals.js', () => ({
  getWorkspaceTerminals: vi.fn(() => new Map()),
  getTerminalManager: vi.fn(() => ({ getSession: vi.fn(), listSessions: vi.fn(() => []) })),
  getWorkspaceTerminalsEntry: vi.fn(),
  getNextShellId: vi.fn(),
  saveTerminalSession: vi.fn(),
  isSessionPersistent: vi.fn(),
  deleteTerminalSession: vi.fn(),
  removeTerminalFromRegistry: vi.fn(),
  deleteWorkspaceTerminalSessions: vi.fn(),
  saveFileTab: vi.fn(),
  removeFileTab: vi.fn(),
  getTerminalsForWorkspace: vi.fn(() => []),
}));
vi.mock('../../tower-messages.js', () => ({
  resolveTarget: vi.fn(),
  broadcastMessage: vi.fn(),
  isResolveError: vi.fn(() => false),
}));
vi.mock('../../tower-tunnel.js', () => ({
  initTunnel: vi.fn(),
  shutdownTunnel: vi.fn(),
  handleTunnelEndpoint: vi.fn(),
}));
vi.mock('../../tower-websocket.js', () => ({ setupUpgradeHandler: vi.fn() }));
vi.mock('../../overview.js', async (importActual) => ({
  ...(await importActual<typeof import('../../overview.js')>()),
  OverviewCache: class {
    getOverview = vi.fn(async () => ({ builders: [], pendingPRs: [], backlog: [] }));
    invalidate = vi.fn();
  },
}));
vi.mock('../../../../terminal/session-manager.js', () => ({ SessionManager: class {} }));
vi.mock('../../../../terminal/index.js', () => ({ DEFAULT_COLS: 120, defaultSessionOptions: {} }));

const { handleRequest } = await import('../../tower-routes.js');
const { resetExpectedKeyCache } = await import('../../../utils/server-utils.js');
const { AgentStateStore, agentStateStore, AGENT_LIFECYCLE_EVENT } = await import('../store.js');
const { handleAgentLifecycle, MAX_LIFECYCLE_BODY_BYTES, UNAPPLIED_LOG_EVERY_MS, resetUnappliedLog, RECEIVED_REPORT_MARKER } = await import('../route.js');
const { invalidateAgentIdentityMemo } = await import('../identity.js');
const { MACHINE_SCOPE_KEY, MachineManagerAgentState, machineManagerAgentState } = await import('../machine-scope.js');
type RouteContext = import('../../tower-routes.js').RouteContext;

const KEY = 'a'.repeat(64);
// Host-resolved, as the resolver normalizes it (a drive-rooted path on Windows),
// so the store key the assertions read is the one the route writes.
const WS = resolvePath('/nonexistent-spec-1595/workspace');
const WORKTREE = join(WS, '.builders', 'spir-1595-agent-attention');
const NOW = Date.now();

const RECORD = '/home/x/.claude/projects/-repo/session-1.jsonl';

function report(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agent: { kind: 'builder', worktreePath: WORKTREE },
    sessionId: 'session-1',
    event: 'turn-started',
    at: NOW,
    ...overrides,
  };
}

function makeReq(body: string, headers: Record<string, string> = {}): http.IncomingMessage {
  const req = Readable.from([Buffer.from(body)]) as unknown as http.IncomingMessage;
  req.method = 'POST';
  req.url = '/api/agent-lifecycle';
  req.headers = { host: 'localhost:4100', ...headers };
  return req;
}

function makeRes(): http.ServerResponse & { status: number; body: string } {
  const res = new EventEmitter() as http.ServerResponse & { status: number; body: string };
  res.status = 0;
  res.body = '';
  res.writeHead = vi.fn((code: number) => {
    res.status = code;
    return res;
  }) as unknown as http.ServerResponse['writeHead'];
  res.write = vi.fn((data: string) => {
    res.body += data;
    return true;
  }) as unknown as http.ServerResponse['write'];
  res.end = vi.fn((data?: string) => {
    if (data) res.body = data;
    return res;
  }) as unknown as http.ServerResponse['end'];
  res.setHeader = vi.fn() as unknown as http.ServerResponse['setHeader'];
  return res;
}

function makeCtx(): RouteContext {
  return {
    log: vi.fn(),
    port: 4100,
    version: '9.9.9',
    startedAt: '2026-01-01T00:00:00.000Z',
    templatePath: null,
    reactDashboardPath: '/tmp/dash',
    hasReactDashboard: false,
    getShellperManager: () => null,
    broadcastNotification: vi.fn(),
    addSseClient: vi.fn(),
    removeSseClient: vi.fn(),
  } as unknown as RouteContext;
}

// ============================================================================
// Validation, driven directly
// ============================================================================

describe('handleAgentLifecycle: validation', () => {
  const RESOLVED = { workspacePath: WS, agentId: 'builder-spir-1595' };
  let store: InstanceType<typeof AgentStateStore>;
  let resolve: ReturnType<typeof vi.fn>;
  let machine: InstanceType<typeof MachineManagerAgentState>;

  beforeEach(() => {
    store = new AgentStateStore(() => NOW);
    resolve = vi.fn(() => RESOLVED);
    machine = new MachineManagerAgentState(() => NOW);
  });

  async function post(body: unknown): Promise<{ status: number; body: string }> {
    const res = makeRes();
    const raw = typeof body === 'string' ? body : JSON.stringify(body);
    await handleAgentLifecycle(makeReq(raw), res, { store, resolve, machine });
    return { status: res.status, body: res.body };
  }

  it('applies a valid report and answers an empty 204', async () => {
    const res = await post(report({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash', summary: 'pnpm test' } }));
    expect(res).toEqual({ status: 204, body: '' });
    expect(resolve).toHaveBeenCalledWith({ kind: 'builder', worktreePath: WORKTREE });
    expect(store.get(WS, 'builder-spir-1595')).toMatchObject({
      activity: 'needs-input',
      needsInput: { kind: 'permission', tool: 'Bash', summary: 'pnpm test' },
    });
  });

  it.each([
    ['builder', { kind: 'builder', worktreePath: WORKTREE }, 'builder-spir-1595'],
    ['architect', { kind: 'architect', workspacePath: WS, name: 'main' }, 'main'],
  ])('Spec 2410 (SC-REP-3): a Codex %s\'s reports, as its reporter sends them, set the served state', async (_kind, agent, agentId) => {
    resolve.mockReturnValue({ workspacePath: WS, agentId });
    const record = '/home/x/.codex/sessions/2026/12/16/rollout-2026-12-16T10-00-00-019b2410.jsonl';
    const codex = (overrides: Record<string, unknown>) => post(report({ agent, sessionId: '019b2410-0000-7000-8000-000000000001', record, ...overrides }));
    const state = () => store.get(WS, agentId);
    expect((await codex({ event: 'session-started', at: NOW - 500 })).status).toBe(204);
    expect((await codex({ event: 'turn-started', at: NOW - 400 })).status).toBe(204);
    expect(resolve).toHaveBeenCalledWith(agent);
    expect(state()).toMatchObject({ activity: 'working', sessionId: '019b2410-0000-7000-8000-000000000001', record });
    expect((await codex({ event: 'tool-activity', at: NOW - 300 })).status).toBe(204);
    expect((await codex({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'shell', summary: 'Remove the build folder' }, at: NOW - 200 })).status).toBe(204);
    expect(state()).toMatchObject({ activity: 'needs-input', needsInput: { kind: 'permission', tool: 'shell', summary: 'Remove the build folder' } });
    // Codex's Interrupt hook reports an ended turn.
    expect((await codex({ event: 'turn-ended', at: NOW - 100 })).status).toBe(204);
    expect(state()).toMatchObject({ activity: 'idle', record });
  });

  it('Issue #2336: an ended turn with a background subagent at work stays idle through its tool calls', async () => {
    await post(report({ event: 'turn-ended', backgroundWork: true, at: NOW - 300 }));
    expect((await post(report({ event: 'tool-activity', subagent: true, at: NOW - 200 }))).status).toBe(204);
    expect(store.get(WS, 'builder-spir-1595')).toMatchObject({ activity: 'idle', backgroundWork: true });
  });

  it('accepts an architect identity', async () => {
    const res = await post(report({ agent: { kind: 'architect', workspacePath: WS, name: 'main' } }));
    expect(res.status).toBe(204);
    expect(resolve).toHaveBeenCalledWith({ kind: 'architect', workspacePath: WS, name: 'main' });
  });

  const malformed: Array<[string, unknown]> = [
    ['invalid JSON', '{not json'],
    ['a non-object body', '[]'],
    ['an unknown top-level key', report({ extra: 1 })],
    ['an unknown identity key', report({ agent: { kind: 'builder', worktreePath: WORKTREE, cwd: '/x' } })],
    ['an unknown identity kind', report({ agent: { kind: 'shell', worktreePath: WORKTREE } })],
    ['a machine-manager identity with another key (Spec 2245)', report({ agent: { kind: 'machine-manager', name: 'main' } })],
    ['a machine-manager identity with a workspace (Spec 2245)', report({ agent: { kind: 'machine-manager', workspacePath: WS } })],
    ['a relative worktree path', report({ agent: { kind: 'builder', worktreePath: 'repo/.builders/x' } })],
    ['an unknown event', report({ event: 'PreToolUse' })],
    ['a missing sessionId', report({ sessionId: undefined })],
    ['an empty sessionId', report({ sessionId: '' })],
    ['a non-finite at', report({ at: 'soon' })],
    ['a zero at', report({ at: 0 })],
    ['needsInput on a non-needs-input event', report({ needsInput: { kind: 'permission' } })],
    ['backgroundWork on a non-turn-ended event', report({ backgroundWork: true })],
    ['a non-boolean backgroundWork', report({ event: 'turn-ended', backgroundWork: 'yes' })],
    ['subagent on a non-tool-activity event', report({ event: 'turn-ended', subagent: true })],
    ['a subagent that is not true', report({ event: 'tool-activity', subagent: false })],
    ['an unknown needs-input kind', report({ event: 'needs-input', needsInput: { kind: 'menu' } })],
    ['an unknown needs-input key', report({ event: 'needs-input', needsInput: { kind: 'other', html: '<b>' } })],
    ['a control character in the summary', report({ event: 'needs-input', needsInput: { kind: 'permission', summary: 'a\nb' } })],
    ['a relative record', report({ record: 'projects/p/session-1.jsonl' })],
    ['an empty record', report({ record: '' })],
    ['a record that is not a string', report({ record: 42 })],
    ['a control character in the record', report({ record: '/home/x/.claude/projects/p/a\nb.jsonl' })],
  ];
  for (const [label, body] of malformed) {
    it(`rejects ${label} with a 400 and only a code`, async () => {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(Object.keys(JSON.parse(res.body))).toEqual(['error']);
      expect(resolve).not.toHaveBeenCalled();
    });
  }

  const overLimit: Array<[string, Record<string, unknown>]> = [
    ['worktreePath over 4096', { agent: { kind: 'builder', worktreePath: `/${'p'.repeat(4096)}` } }],
    ['workspacePath over 4096', { agent: { kind: 'architect', workspacePath: `/${'p'.repeat(4096)}`, name: 'main' } }],
    ['name over 128', { agent: { kind: 'architect', workspacePath: WS, name: 'n'.repeat(129) } }],
    ['sessionId over 128', { sessionId: 's'.repeat(129) }],
    ['tool over 64', { event: 'needs-input', needsInput: { kind: 'permission', tool: 't'.repeat(65) } }],
    ['summary over 200', { event: 'needs-input', needsInput: { kind: 'permission', summary: 's'.repeat(201) } }],
    ['record over 4096', { record: `/${'r'.repeat(4096)}` }],
  ];
  for (const [label, overrides] of overLimit) {
    it(`rejects a field over its limit: ${label}`, async () => {
      expect((await post(report(overrides))).status).toBe(400);
    });
  }

  it.each([['session-started'], ['turn-started'], ['tool-activity'], ['turn-ended']])('keeps a record on a %s report (Spec 2136; every event since Issue #2274)', async (event) => {
    const res = await post(report({ event, record: RECORD }));
    expect(res.status).toBe(204);
    expect(store.get(WS, 'builder-spir-1595')).toMatchObject({ record: RECORD });
  });

  it('keeps a record on a needs-input report (every event since Issue #2274)', async () => {
    const res = await post(report({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, record: RECORD }));
    expect(res.status).toBe(204);
    expect(store.get(WS, 'builder-spir-1595')).toMatchObject({ record: RECORD });
  });

  it('accepts a record exactly at its limit', async () => {
    expect((await post(report({ record: `/${'r'.repeat(4095)}` }))).status).toBe(204);
  });

  it('accepts fields exactly at their limits', async () => {
    const res = await post(report({
      sessionId: 's'.repeat(128),
      event: 'needs-input',
      needsInput: { kind: 'permission', tool: 't'.repeat(64), summary: 's'.repeat(200) },
    }));
    expect(res.status).toBe(204);
  });

  it('rejects a body over 8 KB with a 413', async () => {
    const res = await post(JSON.stringify(report({ pad: 'x'.repeat(MAX_LIFECYCLE_BODY_BYTES) })));
    expect(res.status).toBe(413);
  });

  it('Spec 2410 (R13.4): with traceReceived, each report received is logged with its session and record, never an ask\'s text', async () => {
    const lines: string[] = [];
    const traceReceived = (line: string) => lines.push(line);
    const body = report({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'shell', summary: 'SECRET-SUMMARY' }, record: RECORD });
    const res = makeRes();
    await handleAgentLifecycle(makeReq(JSON.stringify(body)), res, { store, resolve, machine, traceReceived });
    expect(res.status).toBe(204);
    expect(lines).toEqual([
      `${RECEIVED_REPORT_MARKER}${JSON.stringify({ agent: body.agent, sessionId: 'session-1', event: 'needs-input', at: NOW, record: RECORD, needsInput: { kind: 'permission' } })}`,
    ]);
    expect(lines[0]).not.toContain('SECRET-SUMMARY');
    expect(lines[0]).not.toContain('shell');
    // A body refused before it parses as a report is not a report received.
    await handleAgentLifecycle(makeReq('{not json'), makeRes(), { store, resolve, machine, traceReceived });
    await handleAgentLifecycle(makeReq(JSON.stringify(report({ event: 'no-such-event' }))), makeRes(), { store, resolve, machine, traceReceived });
    expect(lines).toHaveLength(1);
  });

  describe('Issue #2274: a report that does not take effect is logged, by its code and agent, never its content', () => {
    let log: ReturnType<typeof vi.fn>;
    let clock: number;

    beforeEach(() => {
      resetUnappliedLog();
      log = vi.fn();
      clock = NOW;
    });

    async function logged(body: unknown, terminalOf = (): string | null => 't-1'): Promise<number> {
      const res = makeRes();
      const raw = typeof body === 'string' ? body : JSON.stringify(body);
      await handleAgentLifecycle(makeReq(raw), res, { store, resolve, machine, log, terminalOf, now: () => clock });
      return res.status;
    }

    it('an unknown agent: its code and the agent it names; once a minute for the same agent and code', async () => {
      resolve.mockReturnValue(null);
      const architect = report({ agent: { kind: 'architect', workspacePath: WS, name: 'quad' }, record: '/secret/record.jsonl' });
      expect(await logged(architect)).toBe(404);
      expect(log).toHaveBeenCalledWith('WARN', `Lifecycle report not applied (UNKNOWN_AGENT) for architect 'quad' of ${WS}`);
      expect(await logged(architect)).toBe(404);
      expect(log).toHaveBeenCalledTimes(1);
      clock += UNAPPLIED_LOG_EVERY_MS;
      expect(await logged(architect)).toBe(404);
      expect(log).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(log.mock.calls)).not.toContain('session-1');
      expect(JSON.stringify(log.mock.calls)).not.toContain('/secret/');
    });

    it('a malformed report: its code, and the agent when the identity itself parses', async () => {
      expect(await logged('{not json')).toBe(400);
      expect(log).toHaveBeenLastCalledWith('WARN', 'Lifecycle report not applied (INVALID_JSON) for an agent it does not name');
      expect(await logged(report({ event: 'PreToolUse' }))).toBe(400);
      expect(log).toHaveBeenLastCalledWith('WARN', `Lifecycle report not applied (INVALID_EVENT) for builder at ${WORKTREE}`);
    });

    it('a report from the future names the agent\'s terminal', async () => {
      expect(await logged(report({ at: NOW + 60 * 60_000 }))).toBe(400);
      expect(log).toHaveBeenCalledWith('WARN', `Lifecycle report not applied (AT_IN_FUTURE) for builder at ${WORKTREE} (terminal t-1)`);
    });

    it('a report naming a session positively not the agent\'s is refused with a 409, and changes nothing: not the state, not what the stream and row follow', async () => {
      expect(await logged(report({ at: NOW - 10 }))).toBe(204);
      const before = store.get(WS, 'builder-spir-1595');
      const applied = vi.fn();
      store.on(AGENT_LIFECYCLE_EVENT, applied);
      const foreign = vi.fn(() => true);
      const res = makeRes();
      const moved = 'bbbbbbbb-0000-4000-8000-000000000002';
      await handleAgentLifecycle(makeReq(JSON.stringify(report({ sessionId: moved, event: 'turn-ended', record: RECORD }))), res, { store, resolve, machine, log, terminalOf: () => 't-1', now: () => clock, foreign });
      expect(res.status).toBe(409);
      expect(JSON.parse(res.body)).toEqual({ error: 'FOREIGN_SESSION' });
      expect(foreign).toHaveBeenCalledWith({ kind: 'builder', worktreePath: WORKTREE }, expect.objectContaining({ sessionId: moved, record: RECORD }));
      expect(store.get(WS, 'builder-spir-1595')).toEqual(before);
      expect(applied).not.toHaveBeenCalled();
      // The session's prefix tells the conversation apart; never the whole id, never the record.
      expect(log).toHaveBeenCalledWith('WARN', `Lifecycle report not applied (FOREIGN_SESSION) for builder at ${WORKTREE} (terminal t-1), session bbbbbbbb…`);
      expect(JSON.stringify(log.mock.calls)).not.toContain(moved);
      expect(JSON.stringify(log.mock.calls)).not.toContain(RECORD);
      store.off(AGENT_LIFECYCLE_EVENT, applied);
    });

    it('a report the check cannot place (its record not found, or none) is applied as today', async () => {
      const res = makeRes();
      await handleAgentLifecycle(makeReq(JSON.stringify(report({ record: RECORD }))), res, { store, resolve, machine, log, now: () => clock, foreign: () => false });
      expect(res.status).toBe(204);
      expect(store.get(WS, 'builder-spir-1595')).toMatchObject({ sessionId: 'session-1', record: RECORD });
    });

    it('an applied report logs nothing; a stale one for another session than the stored one does, within a session nothing', async () => {
      expect(await logged(report({ at: NOW - 10 }))).toBe(204);
      expect(await logged(report({ at: NOW - 20, event: 'tool-activity' }))).toBe(204);
      expect(log).not.toHaveBeenCalled();
      expect(await logged(report({ at: NOW - 30, sessionId: 'session-0' }))).toBe(204);
      expect(log).toHaveBeenCalledWith('WARN', `Lifecycle report not applied (STALE_SESSION) for builder at ${WORKTREE} (terminal t-1), session session-…`);
      expect(store.get(WS, 'builder-spir-1595')?.sessionId).toBe('session-1');
    });
  });

  it('rejects an unknown agent with a 404 and leaves the store empty', async () => {
    resolve.mockReturnValue(null);
    const res = await post(report());
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body)).toEqual({ error: 'UNKNOWN_AGENT' });
    expect(store.get(WS, 'builder-spir-1595')).toBeUndefined();
  });

  it('rejects a far-future hook time and ignores an older one', async () => {
    expect((await post(report({ at: NOW + 61_000 }))).status).toBe(400);
    expect(store.get(WS, 'builder-spir-1595')).toBeUndefined();

    expect((await post(report({ event: 'turn-ended', at: NOW }))).status).toBe(204);
    expect((await post(report({ event: 'turn-started', at: NOW - 1 }))).status).toBe(204);
    expect(store.get(WS, 'builder-spir-1595')?.activity).toBe('idle');

    expect((await post(report({ sessionId: 'session-0', event: 'turn-started', at: NOW }))).status).toBe(204);
    expect(store.get(WS, 'builder-spir-1595')).toMatchObject({ sessionId: 'session-1', activity: 'idle' });
  });

  describe('a machine-manager report (Spec 2245)', () => {
    const MM = { kind: 'machine-manager' };

    it('parses with only its kind, and is applied to the machine-scope store, never resolved', async () => {
      machine.beginRun(NOW - 10_000);
      const res = await post(report({ agent: MM }));
      expect(res).toEqual({ status: 204, body: '' });
      expect(resolve).not.toHaveBeenCalled();
      expect(machine.store.get(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)).toMatchObject({ sessionId: 'session-1', activity: 'working' });
      expect(store.agents()).toEqual([]);
    });

    it('carries a record on session-started and turn-started, as any agent\'s', async () => {
      machine.beginRun(NOW - 10_000);
      expect((await post(report({ agent: MM, event: 'session-started', record: RECORD }))).status).toBe(204);
      expect(machine.store.get(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)?.record).toBe(RECORD);
    });

    it('with no Machine Manager run, answers 404 UNKNOWN_AGENT and stores nothing', async () => {
      const res = await post(report({ agent: MM }));
      expect(res.status).toBe(404);
      expect(JSON.parse(res.body)).toEqual({ error: 'UNKNOWN_AGENT' });
      expect(machine.store.agents()).toEqual([]);
      expect(resolve).not.toHaveBeenCalled();
    });

    it('a report from before the run\'s start answers 204 and changes nothing, as an ordering-stale report does', async () => {
      machine.beginRun(NOW - 1000);
      const res = await post(report({ agent: MM, at: NOW - 2000 }));
      expect(res).toEqual({ status: 204, body: '' });
      expect(machine.store.agents()).toEqual([]);
    });

    it('a far-future hook time answers 400 AT_IN_FUTURE', async () => {
      machine.beginRun(NOW - 1000);
      const res = await post(report({ agent: MM, at: NOW + 61_000 }));
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ error: 'AT_IN_FUTURE' });
      expect(machine.store.agents()).toEqual([]);
    });
  });
});

// ============================================================================
// End to end through handleRequest: auth, real resolver, no persistence
// ============================================================================

describe('POST /api/agent-lifecycle through handleRequest', () => {
  const originalKey = process.env.CODEV_TOWER_KEY;

  beforeEach(() => {
    process.env.CODEV_TOWER_KEY = KEY;
    resetExpectedKeyCache();
    invalidateAgentIdentityMemo();
    holder.db = new Database(':memory:');
    holder.db.exec(GLOBAL_SCHEMA);
    holder.db.prepare(
      `INSERT INTO builders (workspace_path, id, name, worktree, branch, type, status)
       VALUES (?, 'builder-spir-1595', 'b', ?, 'builder/spir-1595', 'spec', 'implementing')`,
    ).run(WS, WORKTREE);
    agentStateStore.drop(WS, 'builder-spir-1595');
  });

  afterEach(() => {
    holder.db.close();
    if (originalKey === undefined) delete process.env.CODEV_TOWER_KEY;
    else process.env.CODEV_TOWER_KEY = originalKey;
    resetExpectedKeyCache();
  });

  async function send(body: Record<string, unknown>, headers: Record<string, string>) {
    const res = makeRes();
    await handleRequest(makeReq(JSON.stringify(body), headers), res, makeCtx());
    return res;
  }

  it('rejects a report without the key, before it reaches the store', async () => {
    const res = await send(report(), {});
    expect(res.status).toBe(401);
    expect(agentStateStore.get(WS, 'builder-spir-1595')).toBeUndefined();
  });

  it('Spec 2245: a keyed machine-manager report goes to Tower\'s machine-scope holder, not the workspace store', async () => {
    const machine = machineManagerAgentState();
    machine.beginRun(NOW - 10_000);
    try {
      const workspaceAgents = agentStateStore.agents();
      const res = await send(report({ agent: { kind: 'machine-manager' } }), { [TOWER_KEY_HEADER]: KEY });
      expect(res.status).toBe(204);
      expect(machine.store.get(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)?.activity).toBe('working');
      expect(agentStateStore.agents()).toEqual(workspaceAgents);
    } finally {
      machine.endRun();
    }
  });

  it('rejects a report with a wrong key', async () => {
    const res = await send(report(), { [TOWER_KEY_HEADER]: 'b'.repeat(64) });
    expect(res.status).toBe(401);
  });

  it('applies a keyed report for a registered builder under its canonical id, writing nothing to global.db', async () => {
    const changesBefore = holder.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    const res = await send(report({ agent: { kind: 'builder', worktreePath: `${WORKTREE}/` } }), { [TOWER_KEY_HEADER]: KEY });
    expect(res.status).toBe(204);
    expect(agentStateStore.get(WS, 'builder-spir-1595')?.activity).toBe('working');

    const changesAfter = holder.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    expect(changesAfter.n).toBe(changesBefore.n);
    const tables = holder.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    expect(tables.some(t => /agent.?state|lifecycle/i.test(t.name))).toBe(false);
  });

  it('rejects a keyed report for an unregistered builder', async () => {
    const res = await send(report({ agent: { kind: 'builder', worktreePath: `${WS}/.builders/bugfix-9-x` } }), { [TOWER_KEY_HEADER]: KEY });
    expect(res.status).toBe(404);
  });

  describe('Spec 2410 (R13.4): the received-report line, only under CODEV_DEBUG', () => {
    const originalDebug = process.env.CODEV_DEBUG;

    afterEach(() => {
      if (originalDebug === undefined) delete process.env.CODEV_DEBUG;
      else process.env.CODEV_DEBUG = originalDebug;
    });

    async function sendLogged(): Promise<ReturnType<typeof vi.fn>> {
      const ctx = makeCtx();
      const res = makeRes();
      await handleRequest(makeReq(JSON.stringify(report({ record: RECORD })), { [TOWER_KEY_HEADER]: KEY }), res, ctx);
      expect(res.status).toBe(204);
      return ctx.log as unknown as ReturnType<typeof vi.fn>;
    }

    it('with CODEV_DEBUG, Tower logs each report received at INFO', async () => {
      process.env.CODEV_DEBUG = '1';
      const log = await sendLogged();
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining(RECEIVED_REPORT_MARKER));
    });

    it('without CODEV_DEBUG, it logs no such line', async () => {
      delete process.env.CODEV_DEBUG;
      const log = await sendLogged();
      expect(JSON.stringify(log.mock.calls)).not.toContain(RECEIVED_REPORT_MARKER);
    });
  });
});

describe('a fresh store', () => {
  it('holds no state for any agent (nothing is loaded from a previous Tower)', () => {
    const fresh = new AgentStateStore();
    expect(fresh.get(WS, 'builder-spir-1595')).toBeUndefined();
    expect(fresh.get(WS, 'main')).toBeUndefined();
  });
});
