/**
 * Issue #2290: the Enter after `afx interrupt`'s Esc goes only onto the app's input box.
 *
 * It was written 50 ms after the Esc whatever was on screen. On Claude Code 2.1.346's `/config` the Esc
 * only leaves the panel's search field, and that Enter would act on the first setting of its list.
 * Every screen here is a recording; no Claude Code, codex or agy runs.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionScreen } from '../../terminal/session-screen.js';
import { BOX_LOOK_MS, type BoxClock } from '../servers/conversation/input/composer.js';
import { AGY_PROFILE, CLAUDE_PROFILE, CODEX_PROFILE } from '../servers/gate-profiles.js';
import { enterAfterEscape, type EnterSession } from '../servers/interrupt-enter.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../servers/mailbox-delivery.js';
import type { GateProfile } from '../servers/render-gate.js';
import { LINE_LOCK_WAIT_MS, resetSubmissionChains, submitToSession } from '../servers/session-submit.js';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const T0 = 1_000_000;

function recorded(file: string): string {
  const raw = readFileSync(join(FIXTURES, file));
  return (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
}

/** A session showing `bytes`, its Esc written at T0, and what was written to it with the time. */
async function showing(bytes: string, cols: number, rows: number): Promise<{ session: EnterSession & { lastInputAt: number; inputSeq: number }; screen: SessionScreen; writes: Array<[number, string]>; clock: BoxClock & { at: number; onSleep?: () => Promise<void> } }> {
  const screen = new SessionScreen(cols, rows);
  screen.feed(bytes);
  await screen.read();
  const writes: Array<[number, string]> = [];
  const clock: BoxClock & { at: number; onSleep?: () => Promise<void> } = {
    at: T0,
    now: () => clock.at,
    sleep: async ms => { clock.at += ms; await clock.onSleep?.(); },
  };
  const session = {
    gateScreen: screen,
    lastInputAt: T0,
    lastResizeAt: 0,
    inputSeq: 1,
    write: (data: string) => { writes.push([clock.at - T0, data]); return true; },
  };
  return { session, screen, writes, clock };
}

afterEach(() => resetSubmissionChains());

const PANEL_OPEN = 'panels/claude-2.1.346-config-open-110x40.txt';
/** The recording ends inside a frame, the cursor hidden; here the frame is finished. */
const CLAUDE_DRAFT = `${recorded('gate/claude-draft.busy.txt')}\x1b[?25h`;
const PANEL_REWIND = 'panels/claude-2.1.346-rewind-110x40.txt';
const PANEL_AFTER_ESC = 'panels/claude-2.1.346-config-after-one-esc-110x40.txt';

describe('where the Enter goes', () => {
  it.each<[string, GateProfile, number, number]>([
    ['gate/claude-idle.clean.txt', CLAUDE_PROFILE, 110, 32],
    ['gate/codex-idle.clean.txt', CODEX_PROFILE, 110, 32],
    ['gate/codex-draft.busy.txt', CODEX_PROFILE, 110, 32],
    ['gate/agy-idle.clean.txt', AGY_PROFILE, 110, 32],
    ['gate/agy-draft.busy.txt', AGY_PROFILE, 110, 32],
    ['gate/agy15-idle.clean.txt', AGY_PROFILE, 110, 32],
    ['gate/agy15-draft.busy.txt', AGY_PROFILE, 110, 32],
  ])('%s: written, once the Esc has settled', async (file, profile, cols, rows) => {
    const { session, writes, clock } = await showing(recorded(file), cols, rows);
    expect(await enterAfterEscape('t', session, profile, clock)).toBe(true);
    expect(writes).toEqual([[INPUT_SETTLE_BEFORE_WRITE_MS, '\r']]);
  });

  it('what was queued, back in Claude Code\'s box: written', async () => {
    const { session, writes, clock } = await showing(CLAUDE_DRAFT, 110, 32);
    expect(await enterAfterEscape('t', session, CLAUDE_PROFILE, clock)).toBe(true);
    expect(writes).toEqual([[INPUT_SETTLE_BEFORE_WRITE_MS, '\r']]);
  });

  it.each<[string, GateProfile, number, number]>([
    [PANEL_OPEN, CLAUDE_PROFILE, 110, 40],
    [PANEL_AFTER_ESC, CLAUDE_PROFILE, 110, 40],
    [PANEL_REWIND, CLAUDE_PROFILE, 110, 40],
    ['gate/claude-picker.busy.txt', CLAUDE_PROFILE, 110, 32],
    ['gate/wrapper-boot.busy.txt', CLAUDE_PROFILE, 110, 32],
    ['dialogs/claude-account-dialog-98x46.txt', CLAUDE_PROFILE, 98, 46],
    ['first-run/claude-folder-trust.txt', CLAUDE_PROFILE, 110, 32],
    ['first-run/claude-bypass-permissions-warning.txt', CLAUDE_PROFILE, 110, 32],
    ['gate/codex-picker.busy.txt', CODEX_PROFILE, 110, 32],
    ['gate/agy-trust.busy.txt', AGY_PROFILE, 110, 32],
    ['gate/agy15-trust.busy.txt', AGY_PROFILE, 110, 32],
  ])('%s: none', async (file, profile, cols, rows) => {
    const { session, writes, clock } = await showing(recorded(file), cols, rows);
    expect(await enterAfterEscape('t', session, profile, clock)).toBe(false);
    expect(writes).toEqual([]);
    expect(clock.at - T0).toBe(BOX_LOOK_MS);
  });

  it('an app with no profile: none, at once', async () => {
    const { session, writes, clock } = await showing(recorded('gate/claude-idle.clean.txt'), 110, 32);
    expect(await enterAfterEscape('t', session, null, clock)).toBe(false);
    expect(writes).toEqual([]);
    expect(clock.at).toBe(T0);
  });

  it('no output yet: none', async () => {
    const { session, writes, clock } = await showing('', 110, 32);
    expect(await enterAfterEscape('t', { ...session, gateScreen: null }, CLAUDE_PROFILE, clock)).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe('when it goes', () => {
  it('a panel the Esc closes: written once the box is back', async () => {
    const { session, screen, writes, clock } = await showing(recorded(PANEL_AFTER_ESC), 110, 40);
    clock.onSleep = async () => {
      if (clock.at - T0 !== 600) return;
      screen.feed(`\x1b[2J\x1b[H${recorded('gate/claude-idle.clean.txt')}`);
      await screen.read();
    };
    expect(await enterAfterEscape('t', session, CLAUDE_PROFILE, clock)).toBe(true);
    expect(writes).toEqual([[600, '\r']]);
  });

  it('output not parsed yet is not read as a box', async () => {
    const { session, screen, writes, clock } = await showing(recorded('gate/claude-idle.clean.txt'), 110, 32);
    screen.peek = () => null;
    expect(await enterAfterEscape('t', session, CLAUDE_PROFILE, clock)).toBe(false);
    expect(writes).toEqual([]);
  });

  it('someone typing after the Esc: none, so their draft is not sent for them', async () => {
    const { session, writes, clock } = await showing(CLAUDE_DRAFT, 110, 32);
    clock.onSleep = async () => {
      if (clock.at - T0 !== 100) return;
      session.inputSeq += 1;
      session.lastInputAt = clock.at;
    };
    expect(await enterAfterEscape('t', session, CLAUDE_PROFILE, clock)).toBe(false);
    expect(writes).toEqual([]);
  });

  it('a writer already queued behind the Esc puts a draft in the box: none', async () => {
    const { session, writes, clock } = await showing(CLAUDE_DRAFT, 110, 32);
    let entered: Promise<boolean> | undefined;
    const esc = submitToSession('t', () => { entered = enterAfterEscape('t', session, CLAUDE_PROFILE, clock); return 0; });
    void submitToSession('t', () => { session.inputSeq += 1; return 0; });
    await esc;
    expect(await entered).toBe(false);
    expect(writes).toEqual([]);
  });

  it('a terminal that takes no bytes: said, not assumed written', async () => {
    const { session, clock } = await showing(recorded('gate/claude-idle.clean.txt'), 110, 32);
    expect(await enterAfterEscape('t', { ...session, write: () => false }, CLAUDE_PROFILE, clock)).toBe(false);
  });

  it('the terminal\'s lock not free in time: none', async () => {
    const { session, writes, clock } = await showing(recorded('gate/claude-idle.clean.txt'), 110, 32);
    let free!: () => void;
    const held = submitToSession('t', () => 1, { sleep: () => new Promise<void>(resolve => { free = resolve; }) });
    expect(await enterAfterEscape('t', session, CLAUDE_PROFILE, clock)).toBe(false);
    expect(writes).toEqual([]);
    expect(clock.at - T0).toBe(LINE_LOCK_WAIT_MS);
    free();
    await held;
  });
});
