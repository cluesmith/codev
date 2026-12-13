/**
 * Spec 2245: the Machine Manager's machine-scope agent state.
 *
 * - The holder: runs (SC16), emptying, and its change events on the machine store only.
 * - SC7: a Machine Manager report, applied through the real lifecycle route with the real
 *   workspace store, changes nothing any workspace reader sees. The machine store is a separate
 *   instance that no workspace reader is given, so these tests guard the wiring (a reader handed
 *   the wrong instance, or the route writing to the workspace store), one reader at a time:
 *   the `overview-changed` broadcast's two sources, the served state the overview, the machine's
 *   agents and a workspace's `/api/state` read, and the liveness sweep.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type http from 'node:http';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { AgentStateStore, agentStateStore, AGENT_LIFECYCLE_EVENT, AGENT_STATE_CHANGED, type AgentStateChange } from '../store.js';
import { MACHINE_SCOPE_KEY, MachineManagerAgentState, machineManagerAgentState } from '../machine-scope.js';
import { handleAgentLifecycle } from '../route.js';
import { serveAgentState } from '../serve.js';
import { AgentLivenessTracker, type RegisteredAgent } from '../liveness.js';

const NOW = 1_800_000_000_000;
const K = MACHINE_SCOPE_KEY;

function event(overrides: Partial<AgentLifecycleEvent> = {}): AgentLifecycleEvent {
  return {
    agent: { kind: 'machine-manager' },
    sessionId: 'mm-session-1',
    event: 'turn-started',
    at: NOW - 1000,
    ...overrides,
  };
}

function holder(): MachineManagerAgentState {
  return new MachineManagerAgentState(() => NOW);
}

describe('MachineManagerAgentState: runs', () => {
  it('with no run, a report is refused as no-run and nothing is stored', () => {
    const state = holder();
    expect(state.runStart).toBeNull();
    expect(state.apply(event())).toBe('no-run');
    expect(state.store.get(K, K)).toBeUndefined();
  });

  it('after beginRun, a report from the run is applied under the fixed key', () => {
    const state = holder();
    state.beginRun(NOW - 5000);
    expect(state.runStart).toBe(NOW - 5000);
    expect(state.apply(event())).toBe('changed');
    expect(state.store.get(K, K)).toMatchObject({ sessionId: 'mm-session-1', activity: 'working' });
  });

  it('a report stamped exactly at the run start is applied; one before it is a previous run\'s', () => {
    const state = holder();
    state.beginRun(NOW - 5000);
    expect(state.apply(event({ at: NOW - 5001 }))).toBe('previous-run');
    expect(state.store.get(K, K)).toBeUndefined();
    expect(state.apply(event({ at: NOW - 5000 }))).toBe('changed');
  });

  it('SC16: a late report from the ended run cannot refill the store after a restart', () => {
    const state = holder();
    state.beginRun(NOW - 10_000);
    expect(state.apply(event({ at: NOW - 9000 }))).toBe('changed');
    state.endRun();
    expect(state.store.get(K, K)).toBeUndefined();
    expect(state.apply(event({ at: NOW - 8000 }))).toBe('no-run');

    state.beginRun(NOW - 5000);
    // The old run's straggler, older than the new run's start, even though the store is empty.
    expect(state.apply(event({ event: 'tool-activity', at: NOW - 6000 }))).toBe('previous-run');
    expect(state.store.get(K, K)).toBeUndefined();
  });

  it('SC16: a /clear within the run (a new session, newer hook time) supersedes', () => {
    const state = holder();
    state.beginRun(NOW - 10_000);
    state.apply(event({ sessionId: 'before-clear', event: 'turn-ended', at: NOW - 9000 }));
    expect(state.apply(event({ sessionId: 'after-clear', event: 'session-started', at: NOW - 8000 }))).toBe('changed');
    expect(state.store.get(K, K)).toMatchObject({ sessionId: 'after-clear', activity: 'idle' });
    // The cleared session's late report changes nothing.
    expect(state.apply(event({ sessionId: 'before-clear', event: 'turn-started', at: NOW - 8500 }))).toBe('stale');
    expect(state.store.get(K, K)?.sessionId).toBe('after-clear');
  });

  it('a far-future hook time is the store\'s own future outcome', () => {
    const state = holder();
    state.beginRun(NOW - 1000);
    expect(state.apply(event({ at: NOW + 61_000 }))).toBe('future');
  });

  it('endRun empties the store and clears the start', () => {
    const state = holder();
    state.beginRun(NOW - 5000);
    state.apply(event());
    state.endRun();
    expect(state.runStart).toBeNull();
    expect(state.store.get(K, K)).toBeUndefined();
    expect(state.store.agents()).toEqual([]);
  });

  it('beginRun on a run already held (a relaunch) empties the store', () => {
    const state = holder();
    state.beginRun(NOW - 10_000);
    state.apply(event({ at: NOW - 9000 }));
    state.beginRun(NOW - 2000);
    expect(state.store.get(K, K)).toBeUndefined();
    expect(state.runStart).toBe(NOW - 2000);
  });

  it('beginRun and endRun each raise one AGENT_STATE_CHANGED on the machine store, with the fixed key, after which no state is served', () => {
    const state = holder();
    state.beginRun(NOW - 10_000);
    state.apply(event({ at: NOW - 9000 }));
    const changes: AgentStateChange[] = [];
    state.store.on(AGENT_STATE_CHANGED, (change: AgentStateChange) => {
      changes.push(change);
      // At the event the store is already empty, so a listener re-reading it finds no reported
      // activity, and nothing is served for it: the state is not known, never the ended run's.
      expect(state.store.get(K, K)).toBeUndefined();
      expect(serveAgentState(K, K, { blocked: false, blockedSince: null, phase: '' }, {
        store: state.store, liveness: () => ({ alive: true, since: NOW - 60_000 }), now: () => NOW,
      })).toBeNull();
    });

    state.beginRun(NOW - 2000);
    expect(changes).toEqual([{ workspacePath: K, agentId: K, timestampOnly: false }]);
    state.endRun();
    expect(changes).toHaveLength(2);
    expect(changes[1]).toEqual({ workspacePath: K, agentId: K, timestampOnly: false });
  });

  it('the store\'s report events carry the fixed key', () => {
    const state = holder();
    state.beginRun(NOW - 10_000);
    const changes: AgentStateChange[] = [];
    const notices: Array<{ workspacePath: string; agentId: string }> = [];
    state.store.on(AGENT_STATE_CHANGED, (c: AgentStateChange) => changes.push(c));
    state.store.on(AGENT_LIFECYCLE_EVENT, (n: { workspacePath: string; agentId: string }) => notices.push(n));
    state.apply(event());
    expect(changes).toEqual([{ workspacePath: K, agentId: K, timestampOnly: false }]);
    expect(notices).toMatchObject([{ workspacePath: K, agentId: K, event: 'turn-started' }]);
  });

  it('reads the clock at each report, not the one current when it was made (Tower makes it lazily, so a test file\'s fake clock could be held)', () => {
    // The holder is made on first use. Under a test file's fake timers that can be an earlier test's
    // clock, which stops when that test ends; a report stamped "now" by a later clock then looked
    // more than MAX_FUTURE_SKEW_MS ahead and was refused as `future` (seen on a slow Windows runner).
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(NOW);
      const made = new MachineManagerAgentState();
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW + 10 * 60_000);
      made.beginRun(Date.now());
      expect(made.apply(event({ at: Date.now() }))).toBe('changed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Tower\'s one holder is made once, with a store of its own that is not the workspace store', () => {
    expect(machineManagerAgentState()).toBe(machineManagerAgentState());
    expect(machineManagerAgentState().store).not.toBe(agentStateStore);
    expect(machineManagerAgentState().store).toBeInstanceOf(AgentStateStore);
  });
});

// ============================================================================
// SC7: invisible to every workspace reader
// ============================================================================

const WS = '/nonexistent-spec-2245/workspace';
const ARCHITECT = 'main';
const BUILDER = 'builder-spir-2245';

function makeReq(body: unknown): http.IncomingMessage {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as http.IncomingMessage;
  req.method = 'POST';
  req.url = '/api/agent-lifecycle';
  req.headers = { host: 'localhost:4100' };
  return req;
}

function makeRes(): http.ServerResponse & { status: number } {
  const res = new EventEmitter() as http.ServerResponse & { status: number };
  res.status = 0;
  res.writeHead = vi.fn((code: number) => {
    res.status = code;
    return res;
  }) as unknown as typeof res.writeHead;
  res.end = vi.fn(() => res) as unknown as typeof res.end;
  res.setHeader = vi.fn() as unknown as typeof res.setHeader;
  return res;
}

describe('SC7: a Machine Manager report reaches no workspace reader', () => {
  let machine: MachineManagerAgentState;
  const resolve = vi.fn();
  const at = Date.now() - 1000;

  /** A Machine Manager report through the real route, with the real workspace store. */
  async function postMachineReport(overrides: Partial<AgentLifecycleEvent> = {}): Promise<number> {
    const res = makeRes();
    await handleAgentLifecycle(makeReq(event({ at, ...overrides })), res, { store: agentStateStore, resolve, machine });
    return res.status;
  }

  beforeEach(() => {
    machine = new MachineManagerAgentState();
    machine.beginRun(at - 10_000);
    resolve.mockReset();
    // Two workspace agents with reported state, as the overview would serve them.
    agentStateStore.apply(WS, ARCHITECT, { agent: { kind: 'architect', workspacePath: WS, name: ARCHITECT }, sessionId: 'a', event: 'turn-started', at: at - 5000 });
    agentStateStore.apply(WS, BUILDER, { agent: { kind: 'builder', worktreePath: `${WS}/.builders/spir-2245` }, sessionId: 'b', event: 'turn-ended', at: at - 5000 });
  });

  afterEach(() => {
    agentStateStore.drop(WS, ARCHITECT);
    agentStateStore.drop(WS, BUILDER);
  });

  it('the report is applied to the machine store, never resolved as a workspace agent', async () => {
    expect(await postMachineReport()).toBe(204);
    expect(resolve).not.toHaveBeenCalled();
    expect(machine.store.get(K, K)?.activity).toBe('working');
    expect(agentStateStore.get(K, K)).toBeUndefined();
  });

  it('broadcast: no AGENT_STATE_CHANGED or lifecycle event on the workspace store, nor on liveness (the two sources of overview-changed)', async () => {
    const workspaceChanges = vi.fn();
    const workspaceNotices = vi.fn();
    const livenessChanges = vi.fn();
    const liveness = new AgentLivenessTracker({ agents: () => [], census: async () => [], now: () => at });
    agentStateStore.on(AGENT_STATE_CHANGED, workspaceChanges);
    agentStateStore.on(AGENT_LIFECYCLE_EVENT, workspaceNotices);
    liveness.on(AGENT_STATE_CHANGED, livenessChanges);
    try {
      expect(await postMachineReport()).toBe(204);
      expect(await postMachineReport({ event: 'needs-input', at: at + 1 })).toBe(204);
    } finally {
      agentStateStore.off(AGENT_STATE_CHANGED, workspaceChanges);
      agentStateStore.off(AGENT_LIFECYCLE_EVENT, workspaceNotices);
    }
    expect(workspaceChanges).not.toHaveBeenCalled();
    expect(workspaceNotices).not.toHaveBeenCalled();
    expect(livenessChanges).not.toHaveBeenCalled();
  });

  it('overview, machine agents and workspace state: the served state of a workspace architect and builder is unchanged, and the workspace store holds the same agents', async () => {
    const serve = (agentId: string) => serveAgentState(WS, agentId, { blocked: false, blockedSince: null, phase: '' }, {
      liveness: () => ({ alive: true, since: at - 60_000 }),
      now: () => at,
    });
    const before = { architect: serve(ARCHITECT), builder: serve(BUILDER), agents: agentStateStore.agents() };
    expect(await postMachineReport()).toBe(204);
    expect(await postMachineReport({ sessionId: 'mm-session-2', event: 'session-started', at: at + 1 })).toBe(204);
    expect({ architect: serve(ARCHITECT), builder: serve(BUILDER), agents: agentStateStore.agents() }).toEqual(before);
    expect(agentStateStore.agents().some(a => a.workspacePath === K || a.agentId === K)).toBe(false);
  });

  it('liveness: a sweep after the report neither lists nor drops anything it did not before, and the machine entry stays', async () => {
    const registered: RegisteredAgent[] = [
      { workspacePath: WS, agentId: ARCHITECT, kind: 'architect', session: undefined },
      { workspacePath: WS, agentId: BUILDER, kind: 'builder', session: undefined },
    ];
    const tracker = new AgentLivenessTracker({ agents: () => registered, census: async () => [], now: () => at });
    await tracker.sweep();
    const agentsBefore = agentStateStore.agents();

    expect(await postMachineReport()).toBe(204);
    const workspaceDrop = vi.spyOn(agentStateStore, 'drop');
    const machineDrop = vi.spyOn(machine.store, 'drop');
    try {
      await tracker.sweep();
      expect(workspaceDrop).not.toHaveBeenCalled();
      expect(machineDrop).not.toHaveBeenCalled();
    } finally {
      workspaceDrop.mockRestore();
      machineDrop.mockRestore();
    }
    expect(agentStateStore.agents()).toEqual(agentsBefore);
    expect(tracker.get(K, K)).toBeUndefined();
    expect(machine.store.get(K, K)?.activity).toBe('working');
  });
});
