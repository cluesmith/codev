/**
 * Issue #2300: when an interrupt looks, and for how long, on a clock of the test's own. Where it writes is
 * tested at the route (tower-routes.test.ts). Every screen is a recording; no Claude Code runs.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionScreen } from '../../terminal/session-screen.js';
import { BOX_LOOK_MS, type BoxClock } from '../servers/conversation/input/composer.js';
import { CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import { ctrlCWouldStrandMail, writeInterrupt, type EnterSession } from '../servers/interrupt-enter.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../servers/mailbox-delivery.js';

const recorded = (file: string): string => readFileSync(join(import.meta.dirname, 'fixtures', file), 'utf8');
const IDLE = recorded('gate/claude-idle.clean.txt');
const PANEL = recorded('panels/claude-2.1.346-config-open-110x40.txt');
const T0 = 1_000_000;

/** A session showing `bytes`, typed into a moment ago, and an interrupt of it: the writes, each with its time. */
async function interrupting(bytes: string, at: Record<number, string | (() => void)> = {}) {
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
    inputSeq: 1,
    write: (data: string) => {
      writes.push([clock.at - T0, data]);
      session.lastInputAt = clock.at;
      session.inputSeq += 1;
      return true;
    },
  };
  const outcome = writeInterrupt(session, CLAUDE_PROFILE, { ctrlC: () => session.write('\x03'), message: 'stop', noEnter: true, withoutLooking: false }, clock);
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
    expect(outcome).toEqual({ status: 'held', saw: 'no-box' });
    expect(writes).toEqual([[0, '\x03']]);
  });

  it('a screen that cannot be read: refused, never taken for a box', async () => {
    const screen = new SessionScreen(110, 40);
    screen.peek = () => null;
    const writes: string[] = [];
    const session: EnterSession = { gateScreen: screen, lastInputAt: 0, inputSeq: 0, write: data => { writes.push(data); return true; } };
    let now = 0;
    const clock: BoxClock = { now: () => now, sleep: async ms => { now += ms; } };
    expect(await writeInterrupt(session, CLAUDE_PROFILE, { ctrlC: () => session.write('\x03'), message: 'stop', noEnter: true, withoutLooking: true }, clock))
      .toEqual({ status: 'refused', saw: 'unread' });
    expect(writes).toEqual([]);
  });

  it('a Ctrl+C the terminal did not take: held, and no message', async () => {
    const { session } = await interrupting(IDLE);
    const clock: BoxClock = { now: () => T0 + 10_000, sleep: async () => undefined };
    expect(await writeInterrupt(session, CLAUDE_PROFILE, { ctrlC: () => false, message: 'stop', noEnter: true, withoutLooking: false }, clock))
      .toEqual({ status: 'held', saw: 'no-ctrl-c' });
  });
});

describe('a Ctrl+C whose message waits in the inbox (--delay)', () => {
  it.each<[string, string, 'no-box' | null]>([['the box', IDLE, null], ['an open panel', PANEL, 'no-box']])('%s', async (_what, bytes, expected) => {
    const { session } = await interrupting(bytes);
    expect(ctrlCWouldStrandMail(session, CLAUDE_PROFILE)).toBe(expected);
  });

  it('an app with no profile', async () => {
    const { session } = await interrupting(IDLE);
    expect(ctrlCWouldStrandMail(session, null)).toBe('no-profile');
  });
});
