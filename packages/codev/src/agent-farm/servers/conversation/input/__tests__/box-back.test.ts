/**
 * Whether Claude Code has its input box back after a prompt (Spec 2294, SC14), on its own recorded
 * output: a permission prompt approved, one refused, and panels open under the command that opened them.
 *
 * The prompt being up is read off the mirror's rows by its question, not by the code under test.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../../../mailbox-delivery.js';
import { loadCapture, type Capture } from '../../live/__tests__/harness.js';
import { inputBox, draw } from '../../live/__tests__/screens.js';
import type { InputBoxSeen } from '../../../agent-state/store.js';
import { readBoxBack } from '../composer.js';
import { CLAUDE_INPUT } from '../profiles.js';

const NOW = 1e12;
const BACK_AND_IDLE: InputBoxSeen = { back: true, idle: true };
const BACK_AND_WORKING: InputBoxSeen = { back: true, idle: false };
const NOT_BACK: InputBoxSeen = { back: false };

const PROMPT = /^\s*Do you want to /u;

interface Look {
  t: number;
  /** The prompt's question is on the screen. */
  prompt: boolean;
  hidden: boolean | undefined;
  box: InputBoxSeen | null;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function parse(screen: SessionScreen): void {
  vi.advanceTimersByTime(0);
  if (screen.hasUnparsedOutput) throw new Error('the mirror did not parse what was fed');
}

function rowsOf(screen: SessionScreen): string[] {
  const { term, rows } = screen.peek()!;
  const buffer = term.buffer.active;
  return Array.from({ length: rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? '');
}

/** The capture fed into a mirror, looked at after every chunk, and after every character of those `finely` names. */
function looks(capture: Capture, finely: (t: number) => boolean = () => false): Look[] {
  const screen = new SessionScreen(capture.cols, capture.rows);
  const found: Look[] = [];
  screen.feed(capture.prelude);
  parse(screen);
  for (const { t, d } of capture.frames) {
    for (const piece of finely(t) ? d : [d]) {
      screen.feed(piece);
      parse(screen);
      found.push({
        t, prompt: rowsOf(screen).some((row) => PROMPT.test(row)), hidden: screen.cursorHidden,
        box: readBoxBack({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, NOW),
      });
    }
  }
  screen.dispose();
  return found;
}

/** When the prompt was first and last on the screen, at the end of a chunk. */
function promptUp(capture: Capture): { from: number; to: number } {
  const up = looks(capture).filter((look) => look.prompt);
  expect(up.length).toBeGreaterThan(0);
  return { from: up[0].t, to: up.at(-1)!.t };
}

const back = (look: Look): boolean => look.box?.back === true;

describe.each(['permission', 'permission-refused'])('a recorded permission prompt: %s', (name) => {
  it('is never back while the prompt is up, and is afterwards', () => {
    const capture = loadCapture(name);
    const all = looks(capture);
    const up = all.filter((look) => look.prompt);
    expect(up.filter(back)).toEqual([]);
    expect(up.some((look) => look.box !== null)).toBe(true); // some readings of it settle, and say so
    const after = all.slice(all.indexOf(up.at(-1)!) + 1);
    expect(after.some(back)).toBe(true);
    expect(after.at(-1)!.box).toEqual(BACK_AND_IDLE);
  });

  it('cut at every byte while the prompt is drawn and taken down: no half frame, and no frame with the prompt, is back', () => {
    const capture = loadCapture(name);
    const { from, to } = promptUp(capture);
    const closed = capture.frames.find(({ t }) => t > to)!.t;
    const all = looks(capture, (t) => t >= from && t <= closed + 100).filter(({ t }) => t >= from && t <= closed + 100);
    expect(all.length).toBeGreaterThan(1_000);
    expect(all.filter((look) => back(look) && (look.prompt || look.hidden !== false))).toEqual([]);
  });
});

it('approved: back and working until the turn ends, idle after', () => {
  const capture = loadCapture('permission');
  const { to } = promptUp(capture);
  const idleAt = capture.expected.states.at(-1)!.t;
  const during = looks(capture).filter((look) => look.t > to && look.t < idleAt - 200 && back(look));
  expect(during.length).toBeGreaterThan(5);
  expect(during.map((look) => look.box)).toEqual(during.map(() => BACK_AND_WORKING));
});

const PANELS = join(import.meta.dirname, '..', '..', '..', '..', '__tests__', 'fixtures', 'panels');

describe.each([
  'claude-2.1.346-config-open-110x40.txt', 'claude-2.1.346-config-after-one-esc-110x40.txt', 'claude-2.1.346-rewind-110x40.txt',
])('a panel open under the command that opened it (#2290): %s', (file) => {
  it('is not back, with the cursor shown or hidden', () => {
    const screen = new SessionScreen(110, 40);
    screen.feed(readFileSync(join(PANELS, file), 'utf8'));
    for (const cursor of ['\x1b[?25h', '\x1b[?25l']) {
      screen.feed(cursor);
      parse(screen);
      expect(readBoxBack({ gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, NOW)).toEqual(NOT_BACK);
    }
    screen.dispose();
  });
});

describe('a drawn screen', () => {
  function read(rows: string[], options: { hidden?: boolean; lastInputAt?: number } = {}): InputBoxSeen | null {
    const screen = new SessionScreen(60, 24);
    draw(screen, rows, options);
    parse(screen);
    const box = readBoxBack({ gateScreen: screen, lastInputAt: options.lastInputAt ?? 0, lastResizeAt: 0, input: CLAUDE_INPUT }, NOW);
    screen.dispose();
    return box;
  }
  const footed = (footer: string, composer?: string): string[] => [...inputBox(composer).slice(0, -1), footer];
  const IDLE_FOOTER = '  ? for shortcuts';

  it('an empty box is back and idle; with "esc to interrupt" under it, back and working; with a draft, back, and it cannot tell', () => {
    expect(read(footed(IDLE_FOOTER))).toEqual(BACK_AND_IDLE);
    expect(read(footed('  ⏸ manual mode on · esc to interrupt'))).toEqual(BACK_AND_WORKING);
    expect(read(footed(IDLE_FOOTER, '❯ a draft'))).toEqual({ back: true, idle: null });
    expect(read(footed('  ⏸ manual mode on · esc to interrupt', '❯ a draft'))).toEqual(BACK_AND_WORKING);
  });

  it.each(['Esc to cancel', 'Enter to confirm · Esc to exit', 'esc to close', 'Esc to go back'])(
    'an empty box above a footer that says "%s" is not back: a dialog or panel is open', (footer) => {
      expect(read(footed(`  ${footer}`))).toEqual(NOT_BACK);
    });

  it('a frame being drawn, and input a moment ago, prove nothing', () => {
    expect(read(footed(IDLE_FOOTER), { hidden: true })).toBeNull();
    expect(read(footed(IDLE_FOOTER), { lastInputAt: NOW - INPUT_SETTLE_BEFORE_WRITE_MS + 1 })).toBeNull();
    expect(readBoxBack({ gateScreen: null, lastInputAt: 0, lastResizeAt: 0, input: CLAUDE_INPUT }, NOW)).toBeNull();
  });
});
