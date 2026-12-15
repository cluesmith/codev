/**
 * Spec 1595, Test 2 (ordering half) and Test 6 (persistence half): the in-memory
 * agent activity store.
 */

import { describe, it, expect, vi } from 'vitest';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import {
  AgentStateStore,
  AGENT_LIFECYCLE_EVENT,
  AGENT_STATE_CHANGED,
  MAX_FUTURE_SKEW_MS,
} from '../store.js';

const WS = '/repo';
const ID = 'builder-spir-1595';
const NOW = 1_800_000_000_000;

function event(overrides: Partial<AgentLifecycleEvent> = {}): AgentLifecycleEvent {
  return {
    agent: { kind: 'builder', worktreePath: '/repo/.builders/spir-1595' },
    sessionId: 's1',
    event: 'turn-started',
    at: NOW - 1000,
    ...overrides,
  };
}

function makeStore(): AgentStateStore {
  return new AgentStateStore(() => NOW);
}

describe('AgentStateStore: event to activity', () => {
  it('a fresh store holds no state', () => {
    expect(makeStore().get(WS, ID)).toBeUndefined();
  });

  it('maps each neutral event to its activity', () => {
    const store = makeStore();
    const cases: Array<[Partial<AgentLifecycleEvent>, string]> = [
      [{ event: 'session-started' }, 'idle'],
      [{ event: 'turn-started' }, 'working'],
      [{ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' } }, 'needs-input'],
      [{ event: 'tool-activity' }, 'working'],
      [{ event: 'turn-ended' }, 'idle'],
      [{ event: 'turn-ended', backgroundWork: true }, 'idle'],
    ];
    let at = NOW - 10_000;
    for (const [overrides, activity] of cases) {
      at += 10;
      store.apply(WS, ID, event({ ...overrides, at }));
      expect(store.get(WS, ID)?.activity).toBe(activity);
    }
  });

  it('records background work only from a turn-ended report', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }));
    expect(store.get(WS, ID)?.backgroundWork).toBe(true);
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 50 }));
    expect(store.get(WS, ID)?.backgroundWork).toBe(false);
  });

  // Issue #2336: the owner's ruling. An ended turn is over, whatever it left running.
  it('a turn that ends with background work running is idle from its end, with the work kept beside it', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 500 }));
    const changes = vi.fn();
    store.on(AGENT_STATE_CHANGED, changes);
    expect(store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }))).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({
      activity: 'idle', activitySince: NOW - 100, backgroundWork: true, turnStartedAt: null,
    });
    // A change of state, so it is broadcast promptly.
    expect(changes).toHaveBeenCalledWith({ workspacePath: WS, agentId: ID, timestampOnly: false });
  });

  // What Claude Code reports when the task finishes: a new turn, then its end with no task left.
  it('the task finishing wakes the agent: working, then idle with no background work', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 200 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', backgroundWork: false, turnStartedAt: NOW - 200 });
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: false, at: NOW - 100 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: NOW - 100, backgroundWork: false });
  });

  // A subagent left running in the background: its hooks go on after the agent's own turn ended.
  it('a background subagent\'s tool calls leave the agent idle, changing only the order of reports', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 300 }));
    const changes = vi.fn();
    store.on(AGENT_STATE_CHANGED, changes);
    expect(store.apply(WS, ID, event({ event: 'tool-activity', subagent: true, at: NOW - 200 }))).toBe('unchanged');
    expect(store.get(WS, ID)).toMatchObject({
      activity: 'idle', backgroundWork: true, activitySince: NOW - 300, reportedAt: NOW - 300, latestHookAt: NOW - 200,
    });
    expect(changes).not.toHaveBeenCalled();
  });

  it('a background subagent that asks something needs input, and is idle again once it goes on', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 400 }));
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 300 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'needs-input', backgroundWork: true, needsInput: { tool: 'Bash' } });
    store.apply(WS, ID, event({ event: 'tool-activity', subagent: true, at: NOW - 200 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: NOW - 200, backgroundWork: true });
    expect(store.get(WS, ID)).not.toHaveProperty('needsInput');
  });

  it.each([
    ['a turn end that listed no background work', { event: 'turn-ended', backgroundWork: false }],
    ['a session start', { event: 'session-started' }],
  ] as const)('a subagent\'s tool call after %s starts no turn', (_label, before) => {
    const store = makeStore();
    store.apply(WS, ID, event({ ...before, at: NOW - 300 }));
    expect(store.apply(WS, ID, event({ event: 'tool-activity', subagent: true, at: NOW - 200 }))).toBe('unchanged');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', backgroundWork: false, activitySince: NOW - 300, latestHookAt: NOW - 200 });
  });

  it('an interrupt at what a background subagent asks ends no turn: that turn had already ended', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 400 }));
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 300 }));
    expect(store.interrupted(WS, ID, 's1', NOW - 200)).toBe('unchanged');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'needs-input', backgroundWork: true });
  });

  it('a subagent\'s tool call inside a turn is the turn\'s: the agent is working', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 400 }));
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'tool-activity', subagent: true, at: NOW - 200 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', backgroundWork: false });
  });

  it('the agent\'s own tool call after the turn ended is a turn under way, even with its start unreported', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 300 }));
    expect(store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }))).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', backgroundWork: false });
  });

  // Phase 8 real-session finding: Claude's idle_prompt (a turn-ended with no
  // background claim) fires 60 s after Stop while the background task still runs.
  it('a claim-less turn end repeated in the session keeps the background work and the idle time', () => {
    const store = makeStore();
    const listener = vi.fn();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }));
    store.on(AGENT_STATE_CHANGED, listener);
    expect(store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 40 }))).toBe('unchanged');
    expect(store.get(WS, ID)).toMatchObject({
      activity: 'idle', backgroundWork: true, activitySince: NOW - 100, reportedAt: NOW - 100,
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it('an ignored claim-less turn end still advances the ordering watermark (SC17)', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }));
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 40 }));
    // A delayed report from between the two must not regress the held state.
    expect(store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 70 }))).toBe('stale');
    expect(store.get(WS, ID)).toMatchObject({
      activity: 'idle', backgroundWork: true, reportedAt: NOW - 100, latestHookAt: NOW - 40,
    });
    // A newer report is accepted as usual.
    expect(store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 10 }))).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ backgroundWork: false, reportedAt: NOW - 10, latestHookAt: NOW - 10 });
  });

  it('the background work is cleared by a turn end that says there is none, a new turn, or a new session', () => {
    const releases: Array<[Partial<AgentLifecycleEvent>, string]> = [
      [{ event: 'turn-ended', backgroundWork: false }, 'idle'],
      [{ event: 'turn-started' }, 'working'],
      [{ event: 'turn-ended', sessionId: 's2' }, 'idle'],
    ];
    for (const [overrides, activity] of releases) {
      const store = makeStore();
      store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }));
      expect(store.apply(WS, ID, event({ ...overrides, at: NOW - 40 }))).toBe('changed');
      expect(store.get(WS, ID)).toMatchObject({ activity, backgroundWork: false });
    }
  });

  it('a claim-less turn end still ends a working turn whose own turn end was lost', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 100 }));
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 40 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', backgroundWork: false });
  });

  it('keeps activitySince across reports of the same activity, and moves it on a change', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', activitySince: NOW - 300, reportedAt: NOW - 200 });
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 100 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: NOW - 100 });
  });
});

describe('AgentStateStore: the turn\'s start (Spec 2136, R7.1)', () => {
  it('is set by a turn start, kept through needs-input and back to working, and cleared at idle', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'session-started', at: NOW - 600 }));
    expect(store.get(WS, ID)?.turnStartedAt).toBeNull();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 500 }));
    expect(store.get(WS, ID)?.turnStartedAt).toBe(NOW - 500);
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 400 }));
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 300 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', activitySince: NOW - 300, turnStartedAt: NOW - 500 });
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 200 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', turnStartedAt: null });
  });

  it('is unknown for a turn whose start was not seen, and belongs to its session', () => {
    const store = makeStore();
    // Tower started mid-turn: working, with no turn start.
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 500 }));
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', turnStartedAt: null });
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 400 }));
    // Another session's report does not inherit this session's turn.
    store.apply(WS, ID, event({ event: 'tool-activity', sessionId: 's2', at: NOW - 300 }));
    expect(store.get(WS, ID)?.turnStartedAt).toBeNull();
  });

  it('a new turn start while working starts a new turn', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 500 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 400 }));
    expect(store.get(WS, ID)).toMatchObject({ activitySince: NOW - 500, turnStartedAt: NOW - 400 });
  });
});

describe('AgentStateStore: when the turn under way began (issue #2340)', () => {
  it('a line typed while the agent works, or one asking, is taken into the turn: its start stays', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 900 }));
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 850 }));
    // Claude Code reports the typed line's submission while the turn runs.
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 800 }));
    expect(store.get(WS, ID)).toMatchObject({ turnStartedAt: NOW - 800, turnBeganAt: NOW - 900 });
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 700 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 650 }));
    expect(store.get(WS, ID)?.turnBeganAt).toBe(NOW - 900);
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 600 }));
    expect(store.get(WS, ID)).toMatchObject({ turnStartedAt: null, turnBeganAt: null });
  });

  it('begins again for a prompt after the turn ended, for the notification after background work, and in another session', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 900 }));
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 800 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 700 }));
    expect(store.get(WS, ID)?.turnBeganAt).toBe(NOW - 700);
    // The turn ends with its background task running: still working, but the notification's turn is new.
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 600 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 500 }));
    expect(store.get(WS, ID)?.turnBeganAt).toBe(NOW - 500);
    store.apply(WS, ID, event({ event: 'turn-started', sessionId: 's2', at: NOW - 400 }));
    expect(store.get(WS, ID)?.turnBeganAt).toBe(NOW - 400);
  });

  it('is cleared by an interrupt, as the turn\'s start is', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 900 }));
    store.interrupted(WS, ID, store.get(WS, ID)!.sessionId, NOW - 800);
    expect(store.get(WS, ID)).toMatchObject({ turnStartedAt: null, turnBeganAt: null });
  });
});

describe('AgentStateStore: needs-input detail', () => {
  it('holds the detail only while the agent needs input', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash', summary: 'pnpm test' }, at: NOW - 200 }));
    expect(store.get(WS, ID)?.needsInput).toEqual({ kind: 'permission', tool: 'Bash', summary: 'pnpm test' });
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 100 }));
    expect(store.get(WS, ID)?.needsInput).toBeUndefined();
  });

  it('a tool-less needs-input keeps the detail stored for the episode', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' }, at: NOW - 200 }));
    store.apply(WS, ID, event({ event: 'needs-input', at: NOW - 100 }));
    expect(store.get(WS, ID)?.needsInput).toEqual({ kind: 'permission', tool: 'Bash', summary: 'ls' });
  });

  it('a tool-less needs-input starting a new episode carries no stale detail', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }));
    store.apply(WS, ID, event({ event: 'needs-input', at: NOW - 100 }));
    expect(store.get(WS, ID)?.activity).toBe('needs-input');
    expect(store.get(WS, ID)?.needsInput).toBeUndefined();
  });

  it('a needs-input naming a tool replaces the stored detail', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 200 }));
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'question', tool: 'AskUserQuestion' }, at: NOW - 100 }));
    expect(store.get(WS, ID)?.needsInput).toEqual({ kind: 'question', tool: 'AskUserQuestion' });
  });
});

describe('AgentStateStore: ordering (SC17)', () => {
  it('ignores a report older than the stored hook time', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 100 }));
    expect(store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 200 }))).toBe('stale');
    expect(store.get(WS, ID)?.activity).toBe('idle');
  });

  it('accepts a same-session report with an equal hook time', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 100 }));
    expect(store.apply(WS, ID, event({ event: 'needs-input', at: NOW - 100 }))).toBe('changed');
    expect(store.get(WS, ID)?.activity).toBe('needs-input');
  });

  // Two same-session reports in one millisecond come from adjacent hooks of one
  // turn step (PreToolUse and PermissionRequest, PermissionRequest and its
  // permission_prompt Notification), which carry the same state, so arrival
  // order is safe as the tie-break.
  it('same-session reports with an equal hook time apply in arrival order (last writer wins)', () => {
    const forward = makeStore();
    forward.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 100 }));
    forward.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 100 }));
    expect(forward.get(WS, ID)?.activity).toBe('idle');

    const reverse = makeStore();
    reverse.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 100 }));
    reverse.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 100 }));
    expect(reverse.get(WS, ID)?.activity).toBe('working');
    expect(reverse.get(WS, ID)?.latestHookAt).toBe(NOW - 100);
  });

  it('a different session supersedes only with a newer hook time', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ sessionId: 'new', event: 'session-started', at: NOW - 100 }));
    expect(store.apply(WS, ID, event({ sessionId: 'old', event: 'turn-started', at: NOW - 100 }))).toBe('stale');
    expect(store.apply(WS, ID, event({ sessionId: 'old', event: 'turn-started', at: NOW - 150 }))).toBe('stale');
    expect(store.get(WS, ID)).toMatchObject({ sessionId: 'new', activity: 'idle' });

    expect(store.apply(WS, ID, event({ sessionId: 'newer', event: 'session-started', at: NOW - 50 }))).toBe('changed');
    expect(store.get(WS, ID)?.sessionId).toBe('newer');
  });

  it('rejects a hook time more than 60 s in the future', () => {
    const store = makeStore();
    expect(store.apply(WS, ID, event({ at: NOW + MAX_FUTURE_SKEW_MS + 1 }))).toBe('future');
    expect(store.get(WS, ID)).toBeUndefined();
    expect(store.apply(WS, ID, event({ at: NOW + MAX_FUTURE_SKEW_MS }))).toBe('changed');
  });
});

describe('AgentStateStore: change event', () => {
  it('raises agent-state-changed when a served field moves, and not otherwise', () => {
    const store = makeStore();
    const listener = vi.fn();
    store.on(AGENT_STATE_CHANGED, listener);

    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 300 }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith({ workspacePath: WS, agentId: ID, timestampOnly: false });

    // Same activity, newer hook time: activityAt is served, so it changed, but only the
    // timestamp moved (Issue #2036).
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenLastCalledWith({ workspacePath: WS, agentId: ID, timestampOnly: true });

    // An identical report changes nothing served.
    expect(store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }))).toBe('unchanged');
    expect(listener).toHaveBeenCalledTimes(2);

    // A stale report raises nothing.
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 400 }));
    expect(listener).toHaveBeenCalledTimes(2);

    // Detail-only change at the same hook time still raises.
    store.apply(WS, ID, event({ event: 'needs-input', at: NOW - 100 }));
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 100 }));
    expect(listener).toHaveBeenCalledTimes(4);
  });

  // Issue #2036: only a report that moves nothing but the report time is timestamp-only.
  it('flags every state transition as not timestamp-only', () => {
    const cases: Array<[string, Array<Partial<AgentLifecycleEvent>>]> = [
      ['first report', [{ event: 'tool-activity', at: NOW - 100 }]],
      ['working -> needs-input', [{ event: 'turn-started', at: NOW - 200 }, { event: 'needs-input', at: NOW - 100 }]],
      ['needs-input -> working', [{ event: 'needs-input', at: NOW - 200 }, { event: 'tool-activity', at: NOW - 100 }]],
      ['working -> idle', [{ event: 'turn-started', at: NOW - 200 }, { event: 'turn-ended', at: NOW - 100 }]],
      ['background work set', [{ event: 'turn-ended', backgroundWork: false, at: NOW - 200 }, { event: 'turn-ended', backgroundWork: true, at: NOW - 100 }]],
      ['background work cleared', [{ event: 'turn-ended', backgroundWork: true, at: NOW - 200 }, { event: 'tool-activity', at: NOW - 100 }]],
      ['new session, same activity', [{ event: 'turn-started', at: NOW - 200 }, { event: 'turn-started', sessionId: 's2', at: NOW - 100 }]],
    ];
    for (const [label, reports] of cases) {
      const store = makeStore();
      const listener = vi.fn();
      for (const report of reports.slice(0, -1)) store.apply(WS, ID, event(report));
      store.on(AGENT_STATE_CHANGED, listener);
      store.apply(WS, ID, event(reports[reports.length - 1]));
      expect(listener, label).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].timestampOnly, label).toBe(false);
    }
  });
});

describe('AgentStateStore: keys and drop', () => {
  it('keys by workspace and agent id', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started' }));
    expect(store.get('/other', ID)).toBeUndefined();
    expect(store.get(WS, 'builder-spir-1')).toBeUndefined();
  });

  it('drop forgets the agent', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started' }));
    store.drop(WS, ID);
    expect(store.get(WS, ID)).toBeUndefined();
  });

  it('agents lists every held agent', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started' }));
    store.apply('/other', 'main', event({ event: 'turn-started' }));
    expect(store.agents()).toEqual([
      { workspacePath: WS, agentId: ID },
      { workspacePath: '/other', agentId: 'main' },
    ]);
    store.drop(WS, ID);
    expect(store.agents()).toEqual([{ workspacePath: '/other', agentId: 'main' }]);
  });
});

describe('AgentStateStore: the session record and lifecycle notices (Spec 2136)', () => {
  const RECORD = '/home/x/.claude/projects/-repo/s1.jsonl';

  it('keeps a reported record for its session, through reports that carry none', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'session-started', record: RECORD, at: NOW - 300 }));
    expect(store.get(WS, ID)?.record).toBe(RECORD);
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 200 }));
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 100 }));
    expect(store.get(WS, ID)?.record).toBe(RECORD);
  });

  it('replaces the record when a later report names another', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ record: RECORD, at: NOW - 300 }));
    store.apply(WS, ID, event({ record: '/home/x/.claude/projects/-repo/moved.jsonl', at: NOW - 200 }));
    expect(store.get(WS, ID)?.record).toBe('/home/x/.claude/projects/-repo/moved.jsonl');
  });

  it('clears the record when the session changes without one', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ record: RECORD, at: NOW - 300 }));
    store.apply(WS, ID, event({ sessionId: 's2', event: 'session-started', at: NOW - 200 }));
    expect(store.get(WS, ID)?.record).toBeNull();
  });

  it('holds no record for an agent whose reporter sends none', () => {
    const store = makeStore();
    store.apply(WS, ID, event());
    expect(store.get(WS, ID)?.record).toBeNull();
  });

  it('a record alone changes no served field', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ at: NOW - 300 }));
    const listener = vi.fn();
    store.on(AGENT_STATE_CHANGED, listener);
    expect(store.apply(WS, ID, event({ record: RECORD, at: NOW - 300 }))).toBe('unchanged');
    expect(store.get(WS, ID)?.record).toBe(RECORD);
    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies every applied report, changed or not, with its event and session', () => {
    const store = makeStore();
    const notices = vi.fn();
    store.on(AGENT_LIFECYCLE_EVENT, notices);
    store.apply(WS, ID, event({ event: 'session-started', at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'session-started', at: NOW - 300 }));
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 200 }));
    expect(notices.mock.calls.map(([n]) => n)).toEqual([
      { workspacePath: WS, agentId: ID, event: 'session-started', sessionId: 's1', outcome: 'changed' },
      { workspacePath: WS, agentId: ID, event: 'session-started', sessionId: 's1', outcome: 'unchanged' },
      { workspacePath: WS, agentId: ID, event: 'turn-started', sessionId: 's1', outcome: 'changed' },
    ]);
  });

  it('notifies a claim-less turn end repeated over background work as unchanged', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 100 }));
    const notices = vi.fn();
    store.on(AGENT_LIFECYCLE_EVENT, notices);
    store.apply(WS, ID, event({ event: 'turn-ended', at: NOW - 40 }));
    expect(notices).toHaveBeenCalledWith(expect.objectContaining({ event: 'turn-ended', outcome: 'unchanged' }));
  });

  it('does not notify a stale or a future report', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ at: NOW - 100 }));
    const notices = vi.fn();
    store.on(AGENT_LIFECYCLE_EVENT, notices);
    expect(store.apply(WS, ID, event({ at: NOW - 200 }))).toBe('stale');
    expect(store.apply(WS, ID, event({ at: NOW + MAX_FUTURE_SKEW_MS + 1 }))).toBe('future');
    expect(notices).not.toHaveBeenCalled();
  });
});

describe('AgentStateStore: an interrupted turn (Spec 2141 R7.5, #2128)', () => {
  /** A store whose agent works on a turn started at NOW - 5000, as its reporter reported it. */
  function working(): AgentStateStore {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 5000, record: '/records/s1.jsonl' }));
    store.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 4000 }));
    return store;
  }
  const INTERRUPT = NOW - 3000;

  it('ends the turn: idle since the interrupt, the turn start cleared, the record kept', () => {
    const store = working();
    expect(store.interrupted(WS, ID, 's1', INTERRUPT)).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({
      sessionId: 's1',
      activity: 'idle',
      activitySince: INTERRUPT,
      reportedAt: INTERRUPT,
      latestHookAt: INTERRUPT,
      backgroundWork: false,
      record: '/records/s1.jsonl',
      turnStartedAt: null,
      closedTurnAt: INTERRUPT,
    });
  });

  it('raises a transition and a turn-ended notice, as a reported turn end does', () => {
    const store = working();
    const changes = vi.fn();
    const notices = vi.fn();
    store.on(AGENT_STATE_CHANGED, changes);
    store.on(AGENT_LIFECYCLE_EVENT, notices);
    store.interrupted(WS, ID, 's1', INTERRUPT);
    expect(changes).toHaveBeenCalledWith({ workspacePath: WS, agentId: ID, timestampOnly: false });
    expect(notices).toHaveBeenCalledWith({ workspacePath: WS, agentId: ID, event: 'turn-ended', sessionId: 's1', outcome: 'changed' });
  });

  it('changes nothing for another session, an agent with no state, or an idle agent', () => {
    const store = working();
    expect(store.interrupted(WS, ID, 's2', INTERRUPT)).toBe('unchanged');
    expect(store.interrupted(WS, 'builder-other', 's1', INTERRUPT)).toBe('unchanged');
    expect(store.get(WS, ID)?.activity).toBe('working');

    const idle = makeStore();
    idle.apply(WS, ID, event({ event: 'session-started', at: NOW - 5000 }));
    expect(idle.interrupted(WS, ID, 's1', INTERRUPT)).toBe('unchanged');
    expect(idle.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: NOW - 5000, closedTurnAt: null });
  });

  it('an ask declined by the interrupt: needs-input ends too, its detail gone (Spec 1595: no hook for a declined ask)', () => {
    const store = working();
    store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at: NOW - 3500 }));
    expect(store.interrupted(WS, ID, 's1', INTERRUPT)).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: INTERRUPT, closedTurnAt: INTERRUPT });
    expect(store.get(WS, ID)?.needsInput).toBeUndefined();
    // Claude Code's redundant permission notification, a few seconds on, is the declined ask's.
    expect(store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission' }, at: INTERRUPT + 6000 }))).toBe('stale');
  });

  it('ordering: an interrupt older than the turn changes nothing; a turn whose start was not seen ends', () => {
    const store = working();
    expect(store.interrupted(WS, ID, 's1', NOW - 6000)).toBe('unchanged');
    expect(store.get(WS, ID)?.activity).toBe('working');

    const midTurn = makeStore();
    midTurn.apply(WS, ID, event({ event: 'tool-activity', at: NOW - 4000 }));
    expect(midTurn.interrupted(WS, ID, 's1', INTERRUPT)).toBe('changed');
  });

  it('a report in between: a newer turn started after the interrupt, or the turn ended by itself, is left alone', () => {
    const newer = working();
    newer.apply(WS, ID, event({ event: 'turn-started', at: INTERRUPT + 200 }));
    expect(newer.interrupted(WS, ID, 's1', INTERRUPT)).toBe('unchanged');
    expect(newer.get(WS, ID)).toMatchObject({ activity: 'working', turnStartedAt: INTERRUPT + 200 });

    const ended = working();
    ended.apply(WS, ID, event({ event: 'turn-ended', at: INTERRUPT + 200 }));
    const changes = vi.fn();
    ended.on(AGENT_STATE_CHANGED, changes);
    expect(ended.interrupted(WS, ID, 's1', INTERRUPT)).toBe('unchanged');
    expect(ended.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: INTERRUPT + 200, closedTurnAt: null });
    expect(changes).not.toHaveBeenCalled();
  });

  it('a straggler of the same turn accepted before the interrupt was seen does not keep the turn open; the watermark never moves back', () => {
    const store = working();
    store.apply(WS, ID, event({ event: 'tool-activity', at: INTERRUPT + 100 }));
    expect(store.interrupted(WS, ID, 's1', INTERRUPT)).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', latestHookAt: INTERRUPT + 100 });
  });

  it('background work: a turn that ended with its own task running is not interrupted by an Esc', () => {
    const store = makeStore();
    store.apply(WS, ID, event({ event: 'turn-started', at: NOW - 5000 }));
    store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at: NOW - 4000 }));
    expect(store.interrupted(WS, ID, 's1', INTERRUPT)).toBe('unchanged');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: NOW - 4000, backgroundWork: true });
  });

  it.each([
    ['before', INTERRUPT - 500],
    ['at', INTERRUPT],
    ['after', INTERRUPT + 500],
  ])('delayed reports: the interrupted turn\'s tool-activity, needs-input and turn-ended with hook times %s it change nothing', (_when, at) => {
    const store = working();
    store.interrupted(WS, ID, 's1', INTERRUPT);
    const changes = vi.fn();
    const notices = vi.fn();
    store.on(AGENT_STATE_CHANGED, changes);
    store.on(AGENT_LIFECYCLE_EVENT, notices);
    expect(store.apply(WS, ID, event({ event: 'tool-activity', at }))).toBe('stale');
    expect(store.apply(WS, ID, event({ event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' }, at }))).toBe('stale');
    expect(store.apply(WS, ID, event({ event: 'turn-ended', backgroundWork: true, at }))).toBe('stale');
    // Claude Code's own idle notice, a minute on.
    expect(store.apply(WS, ID, event({ event: 'turn-ended', at: NOW }))).toBe('stale');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: INTERRUPT, closedTurnAt: INTERRUPT });
    expect(changes).not.toHaveBeenCalled();
    expect(notices).not.toHaveBeenCalled();
  });

  it('the next turn-started, with a later hook time, opens it again; one no later than the interrupt does not', () => {
    const store = working();
    store.interrupted(WS, ID, 's1', INTERRUPT);
    expect(store.apply(WS, ID, event({ event: 'turn-started', at: INTERRUPT }))).toBe('stale');
    expect(store.get(WS, ID)?.activity).toBe('idle');
    expect(store.apply(WS, ID, event({ event: 'turn-started', at: INTERRUPT + 1 }))).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'working', turnStartedAt: INTERRUPT + 1, closedTurnAt: null });
    // The new turn's own reports count again.
    expect(store.apply(WS, ID, event({ event: 'turn-ended', at: INTERRUPT + 2000 }))).toBe('changed');
    expect(store.get(WS, ID)?.activity).toBe('idle');
  });

  it('a new session, or the same session starting again, opens it', () => {
    const other = working();
    other.interrupted(WS, ID, 's1', INTERRUPT);
    expect(other.apply(WS, ID, event({ event: 'tool-activity', sessionId: 's2', at: INTERRUPT + 100 }))).toBe('changed');
    expect(other.get(WS, ID)).toMatchObject({ sessionId: 's2', activity: 'working', closedTurnAt: null });

    const again = working();
    again.interrupted(WS, ID, 's1', INTERRUPT);
    expect(again.apply(WS, ID, event({ event: 'session-started', at: INTERRUPT + 100 }))).not.toBe('stale');
    expect(again.get(WS, ID)?.closedTurnAt).toBeNull();
    expect(again.apply(WS, ID, event({ event: 'tool-activity', at: INTERRUPT + 200 }))).toBe('changed');
  });
});
