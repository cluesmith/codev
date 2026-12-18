/**
 * Issue #2300: when an interrupt looks, and for how long, on a clock of the test's own. Where it writes is
 * tested at the route (tower-routes.test.ts). Every screen is a recording; no Claude Code runs.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionScreen } from '../../terminal/session-screen.js';
import { BOX_LOOK_MS, readBox, type BoxClock } from '../servers/conversation/input/composer.js';
import { CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import { loadCapture } from '../servers/conversation/live/__tests__/harness.js';
import { INTERRUPT_KEY_BYTES, writeDelayedInterruptKey, writeInterrupt, type EnterSession, type InterruptKey } from '../servers/interrupt-enter.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../servers/mailbox-delivery.js';
import { CLAUDE_INPUT } from '../servers/conversation/input/profiles.js';

const recorded = (file: string): string => readFileSync(join(import.meta.dirname, 'fixtures', file), 'utf8');
const IDLE = recorded('gate/claude-idle.clean.txt');
/** The box back after a dialog, under which Claude Code hides the cursor. */
const BOX_BACK = `${IDLE}\x1b[?25h`;
const PANEL = recorded('panels/claude-2.1.346-config-open-110x40.txt');
const T0 = 1_000_000;

/** What a capture shows at `t`, and after every frame from then on. */
function* shownFrom(name: string, t: number): Generator<{ t: number; bytes: string }> {
  const { prelude, frames } = loadCapture(name);
  let bytes = prelude;
  for (const [i, frame] of frames.entries()) {
    bytes += frame.d;
    if ((frames[i + 1]?.t ?? Infinity) > t) yield { t: frame.t, bytes };
  }
}
const PROMPT = [...shownFrom('permission', 2_200)][0].bytes;

/** A session showing `bytes`, typed into a moment ago, and an interrupt of it: the writes, each with its time. */
async function interrupting(bytes: string, at: Record<number, string | (() => void)> = {}, askReportedAt = Infinity) {
  const screen = new SessionScreen(110, 40);
  screen.feed(bytes);
  await screen.read();
  const writes: Array<[number, string]> = [];
  const clock: BoxClock & { at: number } = {
    at: T0,
    now: () => clock.at,
    sleep: async ms => {
      clock.at += ms;
      const then = at[clock.at - T0];
      if (typeof then === 'function') then();
      else if (then !== undefined) {
        screen.feed(`\x1b[2J\x1b[H${then}`);
        await screen.read();
      }
    },
  };
  const session = {
    gateScreen: screen,
    lastInputAt: T0 - 10,
    lastResizeAt: 0,
    inputSeq: 1,
    write: (data: string) => {
      writes.push([clock.at - T0, data]);
      session.lastInputAt = clock.at;
      session.inputSeq += 1;
      return true;
    },
  };
  const outcome = writeInterrupt(session, CLAUDE_PROFILE, {
    firstKey: key => session.write(INTERRUPT_KEY_BYTES[key]), askReported: () => clock.at - T0 >= askReportedAt, message: 'stop', noEnter: true, withoutLooking: false,
  }, clock);
  return { outcome: await outcome, writes, session, screen };
}

describe('Issue #2300 — an interrupt\'s two looks', () => {
  it('on the box: the Ctrl+C at once, though someone typed just now; the message once the Ctrl+C has settled', async () => {
    const { outcome, writes } = await interrupting(IDLE);
    expect(outcome).toEqual({ status: 'written' });
    expect(writes).toEqual([[0, '\x03'], [INPUT_SETTLE_BEFORE_WRITE_MS, 'stop']]);
  });

  it('a panel that closes while it looks: then the Ctrl+C', async () => {
    const { outcome, writes } = await interrupting(PANEL, { 400: IDLE });
    expect(outcome).toEqual({ status: 'written' });
    expect(writes[0]).toEqual([400, '\x03']);
  });

  it('a panel that stays: refused after one look\'s time, with nothing written', async () => {
    const { outcome, writes } = await interrupting(PANEL, {});
    expect(outcome).toEqual({ status: 'refused', saw: 'no-box' });
    expect(writes).toEqual([]);
  });

  it('a box back late after the Ctrl+C: the message then', async () => {
    const { outcome, writes } = await interrupting(IDLE, { 50: PANEL, 700: IDLE });
    expect(outcome).toEqual({ status: 'written' });
    expect(writes).toEqual([[0, '\x03'], [700, 'stop']]);
  });

  it('a panel up for the whole second look: held, the Ctrl+C alone', async () => {
    const { outcome, writes } = await interrupting(IDLE, { 50: PANEL, [BOX_LOOK_MS + 100]: IDLE });
    expect(outcome).toEqual({ status: 'held', key: 'ctrl-c', saw: 'no-box' });
    expect(writes).toEqual([[0, '\x03']]);
  });

  it('a screen that cannot be read: refused, never taken for a box', async () => {
    const screen = new SessionScreen(110, 40);
    screen.peek = () => null;
    const writes: string[] = [];
    const session: EnterSession = { gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, inputSeq: 0, write: data => { writes.push(data); return true; } };
    let now = 0;
    const clock: BoxClock = { now: () => now, sleep: async ms => { now += ms; } };
    expect(await writeInterrupt(session, CLAUDE_PROFILE, { firstKey: key => session.write(INTERRUPT_KEY_BYTES[key]), askReported: () => true, message: 'stop', noEnter: true, withoutLooking: true }, clock))
      .toEqual({ status: 'refused', saw: 'unread' });
    expect(writes).toEqual([]);
  });

  it('a permission prompt: Esc, and the message once the box is back', async () => {
    const { outcome, writes } = await interrupting(PROMPT, { 50: BOX_BACK }, 0);
    expect(outcome).toEqual({ status: 'written' });
    expect(writes).toEqual([[0, '\x1b'], [INPUT_SETTLE_BEFORE_WRITE_MS, 'stop']]);
  });

  it('a permission prompt just drawn, its report still on its way: Esc when the report is in', async () => {
    const { writes } = await interrupting(PROMPT, {}, 100);
    expect(writes).toEqual([[100, '\x1b']]);
  });

  it('a permission prompt never reported: refused as a panel is, with nothing written', async () => {
    const { outcome, writes } = await interrupting(PROMPT);
    expect(outcome).toEqual({ status: 'refused', saw: 'no-box' });
    expect(writes).toEqual([]);
  });

  it('a prompt that gave way to a panel while it looked: no Esc, whatever was reported', async () => {
    const { outcome, writes } = await interrupting(PROMPT, { 50: PANEL }, 100);
    expect(outcome).toEqual({ status: 'refused', saw: 'no-box' });
    expect(writes).toEqual([]);
  });

  it('a prompt that stays after the Esc: held, the Esc alone, never a second key', async () => {
    const { outcome, writes } = await interrupting(PROMPT, {}, 0);
    expect(outcome).toEqual({ status: 'held', key: 'esc', saw: 'ask' });
    expect(writes).toEqual([[0, '\x1b']]);
  });

  it.each<[string, InterruptKey]>([[IDLE, 'ctrl-c'], [PROMPT, 'esc']])('a first key the terminal did not take: held, and no message', async (bytes, key) => {
    const { session } = await interrupting(bytes);
    const clock: BoxClock = { now: () => T0 + 10_000, sleep: async () => undefined };
    expect(await writeInterrupt(session, CLAUDE_PROFILE, { firstKey: () => false, askReported: () => true, message: 'stop', noEnter: true, withoutLooking: false }, clock))
      .toEqual({ status: 'held', key, saw: 'no-key' });
  });
});

describe('recorded at the permission prompt of a real Claude Code 2.1.347, the key written by Tower', () => {
  /** How the box reads after every frame from the interrupt on. */
  async function readingsAfterInterrupt(name: string) {
    const { interrupt } = loadCapture(name).expected;
    const readings = [];
    for (const { bytes } of shownFrom(name, interrupt!.sentAt)) {
      const screen = new SessionScreen(110, 40);
      screen.feed(bytes);
      await screen.read();
      readings.push(readBox({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, T0));
    }
    return { interrupt, readings };
  }
  const prompt = expect.objectContaining({ box: 'none', ask: true });

  it('one Ctrl+C leaves the prompt up, and no input box comes back: why an ask gets Esc', async () => {
    const { interrupt, readings } = await readingsAfterInterrupt('permission-ctrl-c');
    expect(interrupt!.delivered).toBe(false);
    // "ctrl+c again to cancel" in its footer reads as no settled screen; then the prompt again.
    expect(readings).toEqual([prompt, { settled: false, why: 'drawing' }, prompt, prompt]);
  });

  it('Esc brings the empty box back, and the message goes into it', async () => {
    const { interrupt, readings } = await readingsAfterInterrupt('interrupt-permission');
    expect(interrupt).toMatchObject({ delivered: true, note: null });
    const boxes = readings.filter(reading => reading.settled).map(reading => (reading.box === 'text' ? reading.text : reading.box === 'none' ? 'the prompt' : 'empty'));
    expect(boxes.slice(0, 3)).toEqual(['the prompt', 'empty', 'Do not run that command. Reply with only the word stopped.']);
    expect(boxes.slice(3).every(box => box === 'empty')).toBe(true);
  });
});

describe('the key of an interrupt whose message waits in the inbox (--delay)', () => {
  /** The delayed key on a screen showing `bytes`: what it came to, and what was written. */
  async function delayed(bytes: string, reported: boolean, profile: typeof CLAUDE_PROFILE | null = CLAUDE_PROFILE) {
    const { session, writes } = await interrupting(bytes);
    const keys: string[] = [];
    writes.length = 0;
    let now = T0 + 10_000;
    const clock: BoxClock = { now: () => now, sleep: async ms => { now += ms; } };
    const came = await writeDelayedInterruptKey(session, profile, { firstKey: key => { keys.push(key); return true; }, askReported: () => reported }, clock);
    expect(writes).toEqual([]); // by `firstKey` alone
    return { came, keys };
  }

  it.each<[string, string, boolean, InterruptKey[], object]>([
    ['the box', IDLE, false, ['ctrl-c'], { key: 'ctrl-c', took: true }],
    ['an open panel', PANEL, true, [], { saw: 'no-box' }],
    ['a permission prompt', PROMPT, true, ['esc'], { key: 'esc', took: true }],
    ['a permission prompt not reported', PROMPT, false, [], { saw: 'no-box' }],
    ['a frame half drawn', `${IDLE}\x1b[?25l`, false, [], { saw: 'unread' }],
  ])('%s', async (_what, bytes, reported, keys, came) => {
    expect(await delayed(bytes, reported)).toMatchObject({ keys, came });
  });

  it('an app with no profile', async () => {
    expect(await delayed(IDLE, true, null)).toEqual({ keys: [], came: { saw: 'no-profile' } });
  });
});
