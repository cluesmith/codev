/**
 * An ask that is over without a report (Spec 2294, #1851): the store's own rules, on a clock the test
 * holds. What a screen says is `box-back.test.ts`'s; the two together are `stuck-judgment.test.ts`'s.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { serveAgentState } from '../serve.js';
import {
  AGENT_LIFECYCLE_EVENT,
  AGENT_STATE_CHANGED,
  ASK_DRAWN_MS,
  AgentStateStore,
  BOX_BACK_READINGS_APART_MS,
  servedActivity,
  type AgentStateChange,
  type InputBoxSeen,
} from '../store.js';

const WS = '/repo';
const ID = 'builder-spir-1';
const ASKED = 1_800_000_000_000;
const DRAWN = ASKED + ASK_DRAWN_MS;
const APART = BOX_BACK_READINGS_APART_MS;
const PERMISSION = { kind: 'permission', tool: 'Bash', summary: 'sleep 600' } as const;

const WORKING = { back: true, idle: false } as const;
const IDLE = { back: true, idle: true } as const;
/** The box is back with a draft in it, and nothing says what the agent does. */
const DRAFT = { back: true, idle: null } as const;
const PROMPT = { back: false } as const;

let now: number;
let store: AgentStateStore;
let changes: AgentStateChange[];

function report(event: AgentLifecycleEvent['event'], at: number, more: Partial<AgentLifecycleEvent> = {}): void {
  now = Math.max(now, at);
  const outcome = store.apply(WS, ID, { agent: { kind: 'builder', worktreePath: '/repo/.builders/spir-1' }, sessionId: 's1', event, at, ...more });
  expect(['changed', 'unchanged']).toContain(outcome);
  changes.length = 0;
}

/** Read the box at `at`, and say what is then served. */
function look(at: number, box: InputBoxSeen): string {
  now = at;
  store.inputBoxRead(WS, ID, box, at);
  return served().state;
}

const served = () =>
  serveAgentState(WS, ID, { blocked: false, blockedSince: null, phase: 'implement' }, { store, liveness: () => undefined, now: () => now })!;

beforeEach(() => {
  now = ASKED;
  store = new AgentStateStore(() => now);
  changes = [];
  store.on(AGENT_STATE_CHANGED, (change: AgentStateChange) => changes.push(change));
  report('turn-started', ASKED - 60_000);
  report('needs-input', ASKED, { needsInput: PERMISSION });
});

describe('the proof', () => {
  it('two readings with the box back, a second apart: working, since the first of them, without the ask', () => {
    expect(look(DRAWN, WORKING)).toBe('needs-input');
    expect(look(DRAWN + APART - 1, WORKING)).toBe('needs-input');
    expect(look(DRAWN + APART, WORKING)).toBe('working');
    expect(served()).toMatchObject({ state: 'working', since: new Date(DRAWN).toISOString() });
    expect(served()).not.toHaveProperty('needsInput');
  });

  it('refused: idle, once two readings a second apart find it so', () => {
    expect(look(DRAWN, IDLE)).toBe('needs-input');
    expect(look(DRAWN + APART, IDLE)).toBe('idle');
    expect(served().since).toBe(new Date(DRAWN).toISOString());
  });

  it('a question, and an ask with no detail, go the same way', () => {
    for (const [i, needsInput] of [{ kind: 'question' } as const, undefined].entries()) {
      const at = ASKED + 100_000 * (i + 1);
      report('tool-activity', at - 1);
      report('needs-input', at, { needsInput });
      expect(look(at + ASK_DRAWN_MS, WORKING)).toBe('needs-input');
      expect(look(at + ASK_DRAWN_MS + APART, WORKING)).toBe('working');
    }
  });

  it('readings in the first five seconds do not count: the prompt may not be drawn yet', () => {
    expect(look(ASKED + 1, WORKING)).toBe('needs-input');
    expect(look(DRAWN - 1, WORKING)).toBe('needs-input');
    expect(look(DRAWN + APART - 1, WORKING)).toBe('needs-input'); // the first that counts
    expect(look(DRAWN + 2 * APART - 1, WORKING)).toBe('working');
  });

  it('a reading without the box between them starts the count again', () => {
    look(DRAWN, WORKING);
    look(DRAWN + 500, PROMPT);
    expect(look(DRAWN + APART, WORKING)).toBe('needs-input');
    expect(look(DRAWN + 2 * APART, WORKING)).toBe('working');
  });

  it('one reading is never enough, however long ago it was', () => {
    expect(look(DRAWN + 3_600_000, WORKING)).toBe('needs-input');
  });
});

describe('the doubts', () => {
  it('a prompt drawn late, after the proof, brings the ask back as it was reported', () => {
    look(DRAWN, WORKING);
    expect(look(DRAWN + APART, WORKING)).toBe('working');
    expect(look(DRAWN + 3 * APART, PROMPT)).toBe('needs-input');
    expect(served()).toMatchObject({ since: new Date(ASKED).toISOString(), needsInput: PERMISSION });
    // And it takes the whole proof again.
    expect(look(DRAWN + 4 * APART, WORKING)).toBe('needs-input');
    expect(look(DRAWN + 5 * APART, WORKING)).toBe('working');
  });

  it('a report of the same prompt again starts the five seconds again', () => {
    look(DRAWN, WORKING);
    look(DRAWN + APART, WORKING);
    const again = DRAWN + 2 * APART;
    report('needs-input', again);
    expect(served()).toMatchObject({ state: 'needs-input', needsInput: PERMISSION });
    expect(look(again + ASK_DRAWN_MS - 1, WORKING)).toBe('needs-input');
    expect(look(again + ASK_DRAWN_MS + APART, WORKING)).toBe('needs-input');
    expect(look(again + ASK_DRAWN_MS + 2 * APART, WORKING)).toBe('working');
  });

  it('any other report is served as it is, and the next ask starts clean', () => {
    look(DRAWN, IDLE);
    look(DRAWN + APART, IDLE);
    report('turn-started', DRAWN + 2 * APART);
    expect(served().state).toBe('working');
    report('needs-input', DRAWN + 3 * APART, { needsInput: PERMISSION });
    expect(look(DRAWN + 3 * APART + ASK_DRAWN_MS, IDLE)).toBe('needs-input');
  });

  it('a reading says nothing when the latest report is no ask, or there is none', () => {
    report('turn-started', DRAWN);
    look(DRAWN + ASK_DRAWN_MS, IDLE);
    expect(look(DRAWN + ASK_DRAWN_MS + APART, IDLE)).toBe('working');
    expect(store.inputBoxRead(WS, 'builder-spir-2', IDLE, now)).toBe('unchanged');
    expect(store.get(WS, 'builder-spir-2')).toBeUndefined();
  });
});

describe('working and idle', () => {
  it('one idle look between two steps of a turn is not idle; two a second apart are; work is served at once', () => {
    look(DRAWN, WORKING);
    expect(look(DRAWN + APART, WORKING)).toBe('working');
    expect(look(DRAWN + 2 * APART, IDLE)).toBe('working');
    expect(look(DRAWN + 2.5 * APART, WORKING)).toBe('working');
    expect(look(DRAWN + 3 * APART, IDLE)).toBe('working');
    expect(look(DRAWN + 4 * APART, IDLE)).toBe('idle');
    expect(served().since).toBe(new Date(DRAWN + 3 * APART).toISOString());
    expect(look(DRAWN + 5 * APART, WORKING)).toBe('working');
    expect(served().since).toBe(new Date(DRAWN + 5 * APART).toISOString());
  });
});

describe('a draft in the box', () => {
  it('proves the ask past and not that the agent is idle', () => {
    look(DRAWN, DRAFT);
    expect(look(DRAWN + APART, DRAFT)).toBe('working');
    expect(look(DRAWN + 2 * APART, IDLE)).toBe('working');
    expect(look(DRAWN + 3 * APART, DRAFT)).toBe('working'); // one idle reading, and one that does not say
    expect(look(DRAWN + 4 * APART, IDLE)).toBe('idle');
  });

  it('typed at an idle agent does not make it working', () => {
    look(DRAWN, IDLE);
    expect(look(DRAWN + APART, IDLE)).toBe('idle');
    expect(look(DRAWN + 2 * APART, DRAFT)).toBe('idle');
    expect(served().since).toBe(new Date(DRAWN).toISOString());
    expect(look(DRAWN + 3 * APART, WORKING)).toBe('working');
  });
});

describe('an ask from background work (Issue #2336)', () => {
  it('is past to idle, beside the work, whatever the screen shows: the turn had ended', () => {
    const asked = ASKED + 2_000;
    const drawn = asked + ASK_DRAWN_MS;
    report('turn-ended', ASKED + 1_000, { backgroundWork: true });
    report('needs-input', asked, { needsInput: PERMISSION });
    expect(served()).toMatchObject({ state: 'needs-input', backgroundWork: true });
    look(drawn, WORKING);
    expect(look(drawn + APART, WORKING)).toBe('idle');
    expect(served()).toMatchObject({ since: new Date(drawn).toISOString(), backgroundWork: true });
    look(drawn + 2 * APART, IDLE);
    expect(look(drawn + 3 * APART, IDLE)).toBe('idle');
    expect(servedActivity(store.get(WS, ID)!)).toEqual({ activity: 'idle', activitySince: drawn, turnStartedAt: null, turnBeganAt: null });
    expect(look(drawn + 4 * APART, PROMPT)).toBe('needs-input');
  });
});

describe('what else it touches', () => {
  it('raises one change for each turn of what is served, and no report', () => {
    const reports: unknown[] = [];
    store.on(AGENT_LIFECYCLE_EVENT, (notice) => reports.push(notice));
    const turns: number[] = [];
    for (const [i, box] of [WORKING, WORKING, WORKING, IDLE, IDLE, IDLE, PROMPT, PROMPT].entries()) {
      changes.length = 0;
      look(DRAWN + i * APART, box);
      turns.push(changes.length);
    }
    expect(turns).toEqual([0, 1, 0, 0, 1, 0, 1, 0]);
    expect(changes.every((change) => change.timestampOnly === false)).toBe(true);
    expect(reports).toEqual([]);
  });

  it('leaves the report and its order alone: an older report is still ignored', () => {
    const before = store.get(WS, ID)!;
    look(DRAWN, WORKING);
    look(DRAWN + APART, WORKING);
    expect(store.get(WS, ID)).toEqual({ ...before, pastAsk: expect.anything() });
    expect(store.apply(WS, ID, {
      agent: { kind: 'builder', worktreePath: '/repo/.builders/spir-1' }, sessionId: 's1', event: 'tool-activity', at: ASKED - 1,
    })).toBe('stale');
  });

  it('an interrupt still ends the turn, as while the ask stood', () => {
    look(DRAWN, WORKING);
    look(DRAWN + APART, WORKING);
    expect(store.interrupted(WS, ID, 's1', DRAWN + 2 * APART)).toBe('changed');
    expect(store.get(WS, ID)).toMatchObject({ activity: 'idle' });
    expect(store.get(WS, ID)!.pastAsk).toBeUndefined();
  });

  it('a turn is under way while it works, and none once it is idle', () => {
    look(DRAWN, WORKING);
    look(DRAWN + APART, WORKING);
    expect(servedActivity(store.get(WS, ID)!).turnStartedAt).toBe(ASKED - 60_000);
    // The state line's start goes with it (issue #2340).
    expect(servedActivity(store.get(WS, ID)!).turnBeganAt).toBe(ASKED - 60_000);
    look(DRAWN + 2 * APART, IDLE);
    look(DRAWN + 3 * APART, IDLE);
    expect(servedActivity(store.get(WS, ID)!)).toEqual({ activity: 'idle', activitySince: DRAWN + 2 * APART, turnStartedAt: null, turnBeganAt: null });
  });
});
