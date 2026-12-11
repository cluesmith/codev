/**
 * Replaying a recorded capture into a screen mirror, reading Claude Code's box as it goes (Spec 2141,
 * SC2.19).
 *
 * Output is fed whole through each stretch where Claude Code has hidden the cursor (it is drawing a
 * frame, or showing a dialog) and read once at its end; through each stretch where the cursor is shown
 * it is fed one character at a time, read after each. Readings inside a hidden stretch can only be
 * unsettled or a dialog's, so cutting there finely tests nothing new, and this keeps the run to
 * seconds. Parsing runs on the mirror's own timers, faked, so every reading sees exactly the bytes fed.
 */

import { vi } from 'vitest';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { readBox, type BoxReading } from '../composer.js';
import type { Capture } from '../../live/__tests__/harness.js';

/** One reading: the capture time of the bytes fed so far, and what was read. */
export interface Reading {
  t: number;
  reading: BoxReading;
  /** Fed one character at a time (a shown stretch), or at the end of a stretch fed whole. */
  fine: boolean;
}

/** Far from any input: the replay has no input of its own, so the input settle never applies. */
const NOW = 1e12;

const TOGGLE = /\x1b\[\?25[hl]/g;

/** `data` cut before each cursor show or hide. */
function pieces(data: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const match of data.matchAll(TOGGLE)) {
    if (match.index > from) out.push(data.slice(from, match.index));
    from = match.index;
  }
  if (from < data.length) out.push(data.slice(from));
  return out;
}

/** Feed the capture into a mirror at its size, reading the box as described above. */
export function replayReadings(capture: Capture): Reading[] {
  vi.useFakeTimers();
  try {
    const screen = new SessionScreen(capture.cols, capture.rows);
    const session = { gateScreen: screen, lastInputAt: 0 };
    const parse = (): void => {
      vi.advanceTimersByTime(0);
      if (screen.hasUnparsedOutput) throw new Error(`${capture.name}: the mirror did not parse what was fed`);
    };
    const readings: Reading[] = [];
    screen.feed(capture.prelude);
    parse();
    let shown = screen.cursorHidden === false;
    for (const frame of capture.frames) {
      for (const piece of pieces(frame.d)) {
        if (piece.startsWith('\x1b[?25h')) shown = true;
        else if (piece.startsWith('\x1b[?25l')) shown = false;
        if (shown) {
          for (const ch of piece) {
            screen.feed(ch);
            parse();
            readings.push({ t: frame.t, reading: readBox(session, NOW), fine: true });
          }
        } else {
          screen.feed(piece);
          parse();
          readings.push({ t: frame.t, reading: readBox(session, NOW), fine: false });
        }
      }
    }
    screen.dispose();
    return readings;
  } finally {
    vi.useRealTimers();
  }
}
