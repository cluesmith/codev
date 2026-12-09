/**
 * Hand-built Claude Code screens for the live card's unit tests (Spec 2136, phase 4): drawn the way
 * Claude Code 2.1.340 draws (each frame between `CSI ?25l` and `CSI ?25h`, rows written in place with
 * cursor positioning, never an erase of the whole screen), from the row layout the captures show.
 */

import type { SessionScreen } from '../../../../../terminal/session-screen.js';

export const COLS = 60;
export const ROWS = 24;
export const RULE = '─'.repeat(COLS);

/** The rows under the turn's text: the input box and the mode line. */
export function inputBox(composer = '❯ '): string[] {
  return [RULE, composer, RULE, '  ⏸ manual mode on · esc to interrupt'];
}

/**
 * Draw `rows` as the whole screen, top row first, padded with empty rows to the screen's height; the
 * cursor left on the composer row (the last `❯` row), visible. `hidden` leaves the frame unfinished
 * (the cursor hidden), as a read in the middle of a frame sees it.
 */
export function draw(screen: SessionScreen, rows: string[], options: { hidden?: boolean } = {}): void {
  const all = [...rows];
  while (all.length < screen.rows) all.push('');
  const lines = all.slice(-screen.rows);
  let composer = -1;
  lines.forEach((row, i) => {
    if (row.startsWith('❯')) composer = i;
  });
  let out = '\x1b[?25l';
  lines.forEach((row, i) => {
    out += `\x1b[${i + 1};1H\x1b[2K${row}`;
  });
  out += `\x1b[${(composer === -1 ? lines.length - 1 : composer) + 1};3H`;
  if (options.hidden !== true) out += '\x1b[?25h';
  screen.feed(out);
}

/** Output that scrolls the screen up by `n` rows (new rows written at the bottom). */
export function scroll(screen: SessionScreen, n: number): void {
  screen.feed(`\x1b[?25l\x1b[${screen.rows};1H${'\r\n'.repeat(n)}\x1b[?25h`);
}

/** A turn's screen: an earlier turn, this turn's prompt, then `body` rows, then the input box. */
export function turnScreen(body: string[], prompt = 'write about the sea'): string[] {
  return [
    '❯ an earlier prompt',
    '',
    '⏺ An earlier reply, finished.',
    '',
    '✻ Worked for 3s · done 12:00 AM',
    '',
    `❯ ${prompt}`,
    '',
    ...body,
    '',
    ...inputBox(),
  ];
}
