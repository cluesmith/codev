/**
 * The turn's mark (Spec 2136, R6.3): set on the turn's prompt above the input box with the cursor
 * below, on or above that row; following it as output scrolls; gone when it leaves the scrollback; and
 * void after a seed, an erase, a reset or a resize.
 */

import { describe, expect, it } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { bufferLines } from '../../../render-gate.js';
import { markCurrent, markTurn, turnRows, type TurnMark } from '../mark.js';
import { COLS, ROWS, draw, scroll, turnScreen } from './screens.js';

const PROMPT_ROW = 6; // `turnScreen`'s row of this turn's prompt

async function screenWithTurn(body: string[] = ['✻ Pondering…'], scrollback?: number): Promise<SessionScreen> {
  const screen = new SessionScreen(COLS, ROWS, scrollback);
  draw(screen, turnScreen(body));
  await screen.read();
  return screen;
}

async function mark(screen: SessionScreen): Promise<TurnMark> {
  const result = markTurn(screen, await screen.read());
  if (typeof result === 'string') throw new Error(`no mark: ${result}`);
  return result;
}

describe('setting the mark', () => {
  for (const [where, row] of [['below it (on the composer)', null], ['on it', PROMPT_ROW], ['above it', 0]] as const) {
    it(`the cursor ${where}: the mark lands on the turn's prompt`, async () => {
      const screen = await screenWithTurn();
      if (row !== null) screen.feed(`\x1b[${row + 1};1H`);
      const set = await mark(screen);
      const view = await screen.read();
      expect(set.marker.line).toBe(view.term.buffer.active.baseY + PROMPT_ROW);
      expect(bufferLines(view.term)[set.marker.line]).toBe('❯ write about the sea');
    });
  }

  it('follows the prompt as output scrolls, and is gone once it leaves the scrollback', async () => {
    const screen = await screenWithTurn(['✻ Pondering…'], 10);
    const set = await mark(screen);
    scroll(screen, 4);
    let view = await screen.read();
    expect(bufferLines(view.term)[set.marker.line]).toBe('❯ write about the sea');
    expect(turnRows(set, screen, view)).toEqual({ start: set.marker.line, markGone: false });
    scroll(screen, 40);
    view = await screen.read();
    expect(set.marker.isDisposed).toBe(true);
    expect(turnRows(set, screen, view)).toEqual({ start: 0, markGone: true });
  });

  it('no mark: the prompt shown is an earlier turn\'s (a reply or a finished turn below it)', async () => {
    const screen = new SessionScreen(COLS, ROWS);
    draw(screen, ['❯ an earlier prompt', '', '⏺ Its reply.', '', '✻ Worked for 2s', '', '─'.repeat(COLS), '❯ ', '─'.repeat(COLS)]);
    expect(markTurn(screen, await screen.read())).toBe('no-prompt');
  });

  it('no mark: inside a frame, on the alternate screen, with no input box, on a disposed mirror', async () => {
    const partial = new SessionScreen(COLS, ROWS);
    draw(partial, turnScreen(['✻ Pondering…']), { hidden: true });
    expect(markTurn(partial, await partial.read())).toBe('part-frame');

    const alternate = await screenWithTurn();
    alternate.feed('\x1b[?1049h');
    draw(alternate, turnScreen(['✻ Pondering…']));
    expect(markTurn(alternate, await alternate.read())).toBe('alternate');

    const bare = new SessionScreen(COLS, ROWS);
    draw(bare, ['$ a shell prompt']);
    expect(markTurn(bare, await bare.read())).toBe('no-input-box');

    const gone = await screenWithTurn();
    const view = await gone.read();
    gone.dispose();
    expect(markTurn(gone, view)).toBe('disposed');
  });
});

describe('a mark that no longer belongs to the drawing', () => {
  for (const [what, act] of [
    ['a seed (a reconnect\'s replay)', (screen: SessionScreen) => screen.markSeeded()],
    ['an erase of the screen', (screen: SessionScreen) => screen.feed('\x1b[2J')],
    ['an erase of the scrollback', (screen: SessionScreen) => screen.feed('\x1b[3J')],
    ['a reset', (screen: SessionScreen) => screen.feed('\x1bc')],
    ['a resize', (screen: SessionScreen) => screen.resize(COLS - 10, ROWS)],
  ] as const) {
    it(`is void after ${what}: no turn rows`, async () => {
      const screen = await screenWithTurn();
      const set = await mark(screen);
      expect(markCurrent(set, screen)).toBe(true);
      act(screen);
      const view = await screen.read();
      expect(markCurrent(set, screen)).toBe(false);
      expect(turnRows(set, screen, view)).toBeNull();
    });
  }

  it('an erase of one line or the rest of the screen leaves it current (Claude Code draws that way)', async () => {
    const screen = await screenWithTurn();
    const set = await mark(screen);
    screen.feed('\x1b[2K\x1b[J\x1b[0J');
    await screen.read();
    expect(markCurrent(set, screen)).toBe(true);
  });

  it('a mark of another mirror is not this one\'s', async () => {
    const one = await screenWithTurn();
    const other = await screenWithTurn();
    expect(markCurrent(await mark(one), other)).toBe(false);
  });
});
