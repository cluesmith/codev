/**
 * The interrupt watch (Spec 2141 R7.5, #2128; SC2.9's automated half; plan phase 7): after an interrupt
 * Tower knows of, the served state leaves `working` when Claude Code's own recorded screen shows the
 * turn ended (its interrupt row under the turn's prompt, or that prompt back in its box), within 2 s of
 * the Esc on the capture's own clock, and never on a screen that only looks idle.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentLifecycleEvent } from '@cluesmith/codev-types';
import { SessionScreen } from '../../../../terminal/session-screen.js';
import type { BoxClock, SettledBox } from '../../conversation/input/composer.js';
import { loadCapture, type Capture, type Expected } from '../../conversation/live/__tests__/harness.js';
import { INTERRUPT_WATCH_MS, InterruptWatch, signOf, type InterruptTarget } from '../interrupt-watch.js';
import { AgentStateStore } from '../store.js';

const WS = '/repo';
const ID = 'builder-spir-2141';
const TERMINAL = 'term-claude';
const SESSION = 'session-1';

/** The time SC2.9 allows from the interrupt to the served state leaving `working`. */
const LEAVES_WORKING_WITHIN_MS = 2_000;
/** The captures that show the sign: within this long of their Esc (plan phase 7's acceptance). */
const SIGN_WITHIN_MS = 1_500;

/** A served state, optionally with the report that set it named. */
type State = Expected['states'][number] & { event?: AgentLifecycleEvent['event'] };

/** A served state as the report that set it: the first `working` a turn start, later ones tool activity. */
function reportOf(state: State, first: boolean): AgentLifecycleEvent {
  const base = { agent: { kind: 'builder' as const, worktreePath: '/repo/.builders/spir-2141' }, sessionId: SESSION, at: state.t };
  if (state.event !== undefined) return { ...base, event: state.event };
  switch (state.activity) {
    case 'working':
      return { ...base, event: first ? 'turn-started' : 'tool-activity' };
    case 'needs-input':
      return { ...base, event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' } };
    case 'idle':
      return { ...base, event: 'turn-ended' };
  }
}

interface Run {
  /** Arguments and capture time of each `interrupted` call. */
  interrupts: Array<{ args: unknown[]; at: number }>;
  store: AgentStateStore;
  logs: string[];
  /** How long the watch ran, from arming. */
  watched: number;
}

interface RunOptions {
  /** When the watch is armed (the capture's Esc by default). */
  armAt?: number;
  /** When Tower last wrote to the terminal (the arming time by default: the Esc). */
  inputAt?: number;
  /** The served states, reported as the capture's clock reaches them (the capture's own by default). */
  states?: State[];
  /** Arm with the mirror holding output it has not parsed yet. */
  unparsedAtArm?: boolean;
  /** A second interrupt, this long after arming. */
  rearmAfter?: number;
  /** The store answers every interrupt `unchanged`, as one whose state moved on would. */
  storeRefuses?: boolean;
}

/**
 * Replay `name` into a mirror up to the arming time, report its served states to a real store as its
 * clock passes them, and arm the watch as Tower would after writing the Esc: every reading the watch
 * takes sees exactly the capture's output up to that moment.
 */
async function watchCapture(name: string, options: RunOptions = {}): Promise<Run> {
  const capture: Capture = loadCapture(name);
  const armAt = options.armAt ?? capture.expected.escapeAt!;
  const screen = new SessionScreen(capture.cols, capture.rows);
  let fed = 0;
  const feedOnly = (until: number): void => {
    let chunk = '';
    while (fed < capture.frames.length && capture.frames[fed].t <= until) chunk += capture.frames[fed++].d;
    if (chunk !== '') screen.feed(chunk);
  };
  const states = options.states ?? capture.expected.states;
  let reported = 0;
  let now = armAt;
  const store = new AgentStateStore(() => now);
  const report = (until: number): void => {
    while (reported < states.length && states[reported].t <= until) {
      const first = states.slice(0, reported).every(s => s.activity !== 'working');
      store.apply(WS, ID, reportOf(states[reported], first));
      reported += 1;
    }
  };
  screen.feed(capture.prelude);
  if (options.unparsedAtArm === true) {
    feedOnly(armAt - 200);
    await screen.read();
    feedOnly(armAt);
  } else {
    feedOnly(armAt);
    await screen.read();
  }
  report(armAt);

  let rearmAt = options.rearmAfter === undefined ? null : armAt + options.rearmAfter;
  let rearm = (): void => undefined;
  const clock: BoxClock = {
    now: () => now,
    sleep: async ms => {
      now += ms;
      feedOnly(now);
      await screen.read();
      report(now);
      if (rearmAt !== null && now >= rearmAt) {
        rearmAt = null;
        rearm();
      }
    },
  };
  const interrupts: Run['interrupts'] = [];
  const interrupted = store.interrupted.bind(store);
  vi.spyOn(store, 'interrupted').mockImplementation((...args) => {
    interrupts.push({ args, at: now });
    return options.storeRefuses === true ? 'unchanged' : interrupted(...args);
  });
  const session = { gateScreen: screen, lastInputAt: options.inputAt ?? armAt, lastResizeAt: 0 };
  const target: InterruptTarget = { workspacePath: WS, agentId: ID, session };
  const logs: string[] = [];
  const watch = new InterruptWatch({
    store,
    targetOf: terminalId => (terminalId === TERMINAL ? target : null),
    log: (_level, message) => logs.push(message),
    clock,
  });
  rearm = () => watch.arm(TERMINAL, now);
  watch.arm(TERMINAL, armAt);
  await watch.settled();
  screen.dispose();
  return { interrupts, store, logs, watched: now - armAt };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the interrupt watch on the recorded Stops (SC2.9, automated half)', () => {
  it.each([
    ['stop-early', 'prompt-back'],
    ['stop-text', 'interrupt-row'],
    ['stop-text-40', 'interrupt-row'],
  ])('%s: the turn ends within 2 s of the Esc (%s), at the Esc\'s time', async (name, sign) => {
    const escapeAt = loadCapture(name).expected.escapeAt!;
    const run = await watchCapture(name);
    expect(run.interrupts).toHaveLength(1);
    expect(run.interrupts[0].args).toEqual([WS, ID, SESSION, escapeAt]);
    expect(run.interrupts[0].at - escapeAt).toBeLessThanOrEqual(LEAVES_WORKING_WITHIN_MS);
    expect(run.store.get(WS, ID)).toMatchObject({ activity: 'idle', activitySince: escapeAt, turnStartedAt: null });
    expect(run.logs).toEqual([expect.stringContaining(`the turn ended (${sign}, seen `)]);
  });

  it.each(['stop-early', 'stop-text', 'stop-text-40'])('%s shows its sign within 1.5 s of the Esc (the acceptance\'s premise)', async name => {
    const run = await watchCapture(name);
    // Two readings 250 ms apart, the first after the input settle: the sign was on screen 250 ms before the end.
    expect(run.interrupts[0].at - 250 - loadCapture(name).expected.escapeAt!).toBeLessThanOrEqual(SIGN_WITHIN_MS);
  });

  it('stop-early with output still unparsed when armed: the turn\'s prompt is read once parsed, and the turn ends the same', async () => {
    const run = await watchCapture('stop-early', { unparsedAtArm: true });
    expect(run.interrupts).toHaveLength(1);
    expect(run.logs).toEqual([expect.stringContaining('(prompt-back, ')]);
  });

  it('stop-queued: its Esc lands on an idle Claude Code with no sign under the turn\'s prompt, so a state still served as working stays so', async () => {
    // As if Tower had served the queued line's turn as working (the capture's own states end idle at
    // 6116, and the watch is then not armed at all).
    const capture = loadCapture('stop-queued');
    const working = capture.expected.states.filter(state => state.activity === 'working');
    const run = await watchCapture('stop-queued', { states: working });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)?.activity).toBe('working');
    expect(run.watched).toBe(INTERRUPT_WATCH_MS);
    expect(run.logs).toEqual([`interrupt watch on ${TERMINAL}: no sign the turn ended in ${INTERRUPT_WATCH_MS} ms; the state is left as reported`]);
  });

  it('stop-queued with its own states: idle at the Esc, so nothing is watched', async () => {
    const run = await watchCapture('stop-queued');
    expect(run.interrupts).toEqual([]);
    expect(run.watched).toBe(0);
    expect(run.logs).toEqual([]);
  });
});

describe('an Esc the turn survives leaves it working', () => {
  it('long-110: a turn that goes on drawing itself working is never ended', async () => {
    const run = await watchCapture('long-110', { armAt: 3_000 });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)?.activity).toBe('working');
    expect(run.watched).toBe(INTERRUPT_WATCH_MS);
  });

  it('draft-while-working: a draft in the box mid-reply hides every working sign, and is still no sign the turn ended', async () => {
    const run = await watchCapture('draft-while-working', { armAt: 3_000 });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)?.activity).toBe('working');
    expect(run.watched).toBe(INTERRUPT_WATCH_MS);
  });

  it('permission, served as needs-input: armed, and the dialog on screen is no box, so the ask stands', async () => {
    const capture = loadCapture('permission');
    const asked = capture.expected.states.find(state => state.activity === 'needs-input')!;
    // Served needs-input from the ask on, its answer never reported: the watch reads the whole 5 s.
    const states = capture.expected.states.filter(state => state.t <= asked.t);
    const run = await watchCapture('permission', { armAt: asked.t + 300, states });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)?.activity).toBe('needs-input');
    expect(run.watched).toBe(INTERRUPT_WATCH_MS);
  });

  it('permission: a dialog on screen is no box, so no sign', async () => {
    const capture = loadCapture('permission');
    const asked = capture.expected.states.find(state => state.activity === 'needs-input')!.t;
    // Served as working at the dialog (its needs-input report not yet in).
    const states = capture.expected.states.filter(state => state.t < asked);
    const run = await watchCapture('permission', { armAt: asked + 300, states });
    expect(run.interrupts).toEqual([]);
  });
});

describe('what arms the watch, and what ends it', () => {
  it('the turn ended by its own report while watched: the watch stops and calls nothing', async () => {
    // long-110's reporter ends the turn at 15637; armed 1 s before, the watch sees the report.
    const run = await watchCapture('long-110', { armAt: 14_637 });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)?.activity).toBe('idle');
    expect(run.watched).toBeLessThan(INTERRUPT_WATCH_MS);
  });

  it('a newer turn started after the interrupt: the watch stops and calls nothing', async () => {
    const capture = loadCapture('stop-text');
    const escapeAt = capture.expected.escapeAt!;
    const states: State[] = [...capture.expected.states, { t: escapeAt + 100, activity: 'working', event: 'turn-started' }];
    const run = await watchCapture('stop-text', { states });
    expect(run.interrupts).toEqual([]);
    expect(run.store.get(WS, ID)).toMatchObject({ activity: 'working', turnStartedAt: escapeAt + 100 });
    expect(run.logs).toEqual([]);
  });

  it('a straggler of the interrupted turn reported after the Esc does not keep it open: the screen\'s sign ends it', async () => {
    const capture = loadCapture('stop-text');
    const escapeAt = capture.expected.escapeAt!;
    const states: State[] = [...capture.expected.states, { t: escapeAt + 100, activity: 'working', event: 'tool-activity' }];
    const run = await watchCapture('stop-text', { states });
    expect(run.interrupts).toHaveLength(1);
    expect(run.store.get(WS, ID)?.activity).toBe('idle');
  });

  it('a second interrupt while one is watched gives the watch its time again, with the first interrupt\'s time', async () => {
    const run = await watchCapture('long-110', { armAt: 3_000, rearmAfter: 4_000 });
    expect(run.interrupts).toEqual([]);
    expect(run.watched).toBe(4_000 + INTERRUPT_WATCH_MS);
    expect(run.logs).toEqual([`interrupt watch on ${TERMINAL}: no sign the turn ended in ${4_000 + INTERRUPT_WATCH_MS} ms; the state is left as reported`]);
  });

  it('is not armed for a terminal that is not Claude Code\'s, an agent not working, or one whose turn ended with background work running', () => {
    const store = new AgentStateStore(() => 10_000);
    const target: InterruptTarget = { workspacePath: WS, agentId: ID, session: { gateScreen: null, lastInputAt: 0, lastResizeAt: 0 } };
    const logs: string[] = [];
    const sleep = vi.fn(async () => undefined);
    const watch = new InterruptWatch({ store, targetOf: id => (id === TERMINAL ? target : null), log: (_l, m) => logs.push(m), clock: { now: () => 10_000, sleep } });
    const report = (event: AgentLifecycleEvent['event'], at: number, extra: Partial<AgentLifecycleEvent> = {}): void => {
      store.apply(WS, ID, { agent: { kind: 'builder', worktreePath: '/w' }, sessionId: SESSION, event, at, ...extra });
    };
    watch.arm('term-shell', 9_000);
    watch.arm(TERMINAL, 9_000); // no state at all
    report('session-started', 8_000);
    watch.arm(TERMINAL, 9_000); // idle
    report('turn-started', 8_100);
    report('turn-ended', 8_200, { backgroundWork: true });
    watch.arm(TERMINAL, 9_000); // background work
    report('turn-started', 9_500);
    watch.arm(TERMINAL, 9_000); // an interrupt older than the turn
    expect(sleep).not.toHaveBeenCalled();
    expect(logs).toEqual([]);
  });

  it('a target that cannot be identified is logged, never thrown', () => {
    const store = new AgentStateStore();
    const logs: string[] = [];
    const watch = new InterruptWatch({
      store,
      targetOf: () => {
        throw new Error('registry unreadable');
      },
      log: (_l, m) => logs.push(m),
    });
    expect(() => watch.arm(TERMINAL)).not.toThrow();
    expect(logs).toEqual([`interrupt watch on ${TERMINAL}: not armed: registry unreadable`]);
  });

  it('a reading that throws ends the watch, logged as an error; nothing changes', async () => {
    const store = new AgentStateStore(() => 10_000);
    store.apply(WS, ID, { agent: { kind: 'builder', worktreePath: '/w' }, sessionId: SESSION, event: 'turn-started', at: 9_000 });
    // Output unparsed when armed, and the mirror freed before it could be read.
    const broken = { peek: () => null, read: async () => { throw new Error('mirror freed'); } };
    const target = { workspacePath: WS, agentId: ID, session: { gateScreen: broken, lastInputAt: 0, lastResizeAt: 0 } } as unknown as InterruptTarget;
    const logs: Array<[string, string]> = [];
    let now = 10_000;
    const watch = new InterruptWatch({
      store,
      targetOf: () => target,
      log: (level, message) => logs.push([level, message]),
      clock: { now: () => now, sleep: async ms => { now += ms; } },
    });
    watch.arm(TERMINAL);
    await watch.settled();
    expect(logs).toEqual([['ERROR', `interrupt watch on ${TERMINAL} failed: mirror freed`]]);
    expect(store.get(WS, ID)?.activity).toBe('working');
  });

  it('a store that no longer takes the interrupt when the sign is seen: said, not claimed', async () => {
    const run = await watchCapture('stop-text', { storeRefuses: true });
    expect(run.interrupts).toHaveLength(1);
    expect(run.logs).toEqual([`interrupt watch on ${TERMINAL}: the turn ended (interrupt-row), but the state had already moved on`]);
  });

  it('a terminal not Claude Code\'s, armed through the same path: nothing read, nothing logged', async () => {
    const store = new AgentStateStore();
    const targetOf = vi.fn(() => null);
    const watch = new InterruptWatch({ store, targetOf, log: () => { throw new Error('nothing to log'); } });
    watch.arm('term-shell');
    await watch.settled();
    expect(targetOf).toHaveBeenCalledWith('term-shell');
  });

  it('stop ends every watch, and later interrupts arm nothing', async () => {
    const store = new AgentStateStore(() => 10_000);
    store.apply(WS, ID, { agent: { kind: 'builder', worktreePath: '/w' }, sessionId: SESSION, event: 'turn-started', at: 9_000 });
    const target: InterruptTarget = { workspacePath: WS, agentId: ID, session: { gateScreen: null, lastInputAt: 0, lastResizeAt: 0 } };
    let now = 10_000;
    const watch = new InterruptWatch({
      store,
      targetOf: () => target,
      log: () => undefined,
      clock: { now: () => now, sleep: async ms => { now += ms; } },
    });
    const interrupted = vi.spyOn(store, 'interrupted');
    watch.arm(TERMINAL);
    watch.stop();
    await watch.settled();
    expect(now - 10_000).toBeLessThanOrEqual(250);
    watch.arm(TERMINAL);
    await watch.settled();
    expect(interrupted).not.toHaveBeenCalled();
  });
});

describe('signOf: the box shown, not working, and a positive sign', () => {
  const PROMPT = 'Write about windmills,\nin plain prose.';
  const empty = (working: boolean): SettledBox => ({ settled: true, box: 'empty', working });
  const text = (body: string, working = false): SettledBox => ({ settled: true, box: 'text', text: body, working, rows: body.split('\n').length, caretAtEnd: true, caretOnLastRow: true, dim: false });

  it('the interrupt row under the turn\'s prompt, over an empty box or the person\'s next words', () => {
    expect(signOf(empty(false), true, PROMPT)).toBe('interrupt-row');
    expect(signOf(text('do this instead'), true, PROMPT)).toBe('interrupt-row');
  });

  it('the turn\'s prompt back in the box, white space aside', () => {
    expect(signOf(text('Write about windmills, in plain\nprose.'), false, PROMPT)).toBe('prompt-back');
  });

  it('nothing else: an idle-looking screen, other text, an unknown prompt, a dialog, a screen still working', () => {
    expect(signOf(empty(false), false, PROMPT)).toBeNull();
    expect(signOf(text('A draft line that is not sent yet'), false, PROMPT)).toBeNull();
    expect(signOf(text(PROMPT), false, null)).toBeNull();
    expect(signOf({ settled: true, box: 'none', working: false, screen: null, ask: false }, true, PROMPT)).toBeNull();
    expect(signOf(empty(true), true, PROMPT)).toBeNull();
    expect(signOf(text(PROMPT, true), false, PROMPT)).toBeNull();
  });
});
