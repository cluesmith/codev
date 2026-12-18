/**
 * Replaying a captured Codex session (`codex-captures/`, Spec 2414) into a screen mirror, reading Codex's
 * box with its input profile as it goes, as `replay.ts` does for Claude Code's captures.
 *
 * Output is fed whole through each stretch where Codex has hidden the cursor (it is drawing a frame, or
 * showing its approval dialog) and read once at its end; through each stretch where the cursor is shown it
 * is fed one character at a time, read after each. Parsing runs on the mirror's own timers, faked, so every
 * reading sees exactly the bytes fed. The script's marks are kept with each reading, so a test names the
 * moment it checks.
 *
 * Each reading is taken at the capture time of the bytes fed so far, a resize the capture records is the
 * session's last resize from then on, and each input it records reaches the mirror as `PtySession.write`
 * gives it (`noteInput`; none is a terminal's reply), so a reading in the quiet after a resize (Spec 2414,
 * R4.4) reads as one would have read at that moment.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { vi } from 'vitest';
import { SessionScreen, type ScreenView } from '../../../../../terminal/session-screen.js';
import { readBox, type BoxReading } from '../composer.js';
import { CODEX_INPUT } from '../profiles.js';

/** The captured sessions, by the name the measuring script gave each. */
export const CODEX_CAPTURES = ['box', 'turn', 'approval', 'edges', 'extra', 'images', 'early', 'slash-1', 'slash-2'] as const;
export type CodexCaptureName = (typeof CODEX_CAPTURES)[number];

/** One event of a capture, as `codex-captures/README.md` describes it. */
export interface RawEvent {
  t: number;
  o?: string;
  i?: string;
  who?: 'tower' | 'person';
  key?: string;
  mark?: string;
  start?: { cols: number; rows: number };
  resize?: { cols: number; rows: number };
  cut?: string;
}

/** Something written to Codex. */
export interface CodexInput {
  t: number;
  who: 'tower' | 'person';
  data: string;
  key: string | null;
}

/** One reading: the capture time of the bytes fed so far, and what was read. */
export interface CodexReading {
  t: number;
  reading: BoxReading;
  /** Fed one character at a time (a shown stretch), or at the end of a stretch fed whole. */
  fine: boolean;
  /** The cursor hidden when read, as the mirror has it (a show split across two writes is seen only once whole). */
  hidden: boolean;
  /** The last mark passed, or `null` before the first. */
  mark: string | null;
  /** A frame was left out before this reading (`cut`): the mirror may not show what Codex showed. */
  afterCut: boolean;
  /**
   * For an empty reading only: whether the rows between the last two rules on screen hold any text drawn
   * at normal intensity, the marker aside. Codex draws its box between two full-width rules, so this reads
   * the box by its geometry, not as the reader does. `null` when the screen has no two rules.
   */
  textBetweenRules?: boolean | null;
}

export interface CodexReplay {
  name: CodexCaptureName;
  cols: number;
  rows: number;
  readings: CodexReading[];
  /** Each mark and the index of the first reading after it. */
  marks: Map<string, number>;
  inputs: CodexInput[];
  /** Each resize the capture records, at its capture time. */
  resizes: Array<{ t: number; cols: number; rows: number }>;
}

/**
 * Capture time 0 on the reading clock: far from any input (the replay has no input of its own, so the input
 * settle never applies).
 */
const NOW = 1e12;

const TOGGLE = /\x1b\[\?25[hl]/g;
const RULE = /^─{20,}\s*$/u;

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

const b64 = (data: string): string => Buffer.from(data, 'base64').toString('utf8');

/** A capture's events, in their order. */
export function loadCodexCapture(name: CodexCaptureName): RawEvent[] {
  const path = join(import.meta.dirname, 'codex-captures', `raw-${name}.jsonl.gz`);
  return gunzipSync(readFileSync(path)).toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line) as RawEvent);
}

/** See {@link CodexReading.textBetweenRules}. */
export function textBetweenRules(view: ScreenView): boolean | null {
  const buffer = view.term.buffer.active;
  const rules: number[] = [];
  const rowText = (y: number): string => buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? '';
  for (let y = 0; y < view.rows; y += 1) if (RULE.test(rowText(y))) rules.push(y);
  if (rules.length < 2) return null;
  const top = rules[rules.length - 2]!;
  const bottom = rules[rules.length - 1]!;
  for (let y = top + 1; y < bottom; y += 1) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!line) continue;
    for (let x = 0; x < view.cols; x += 1) {
      const cell = line.getCell(x);
      if (!cell) continue;
      const chars = cell.getChars();
      if (chars.trim() === '' || cell.isDim()) continue;
      if (y === top + 1 && x === 0 && chars === '›') continue;
      return true;
    }
  }
  return false;
}

/**
 * Feed the capture into a mirror at its recorded size, reading Codex's box as described above. With
 * `noteInputs` false the mirror is not told of the capture's inputs: what a reading would be with
 * nothing written to Codex in a resize's quiet.
 */
export function replayCodex(name: CodexCaptureName, { noteInputs = true }: { noteInputs?: boolean } = {}): CodexReplay {
  const events = loadCodexCapture(name);
  const start = events[0]?.start;
  if (!start) throw new Error(`${name}: the capture does not open with its size`);
  vi.useFakeTimers();
  try {
    const screen = new SessionScreen(start.cols, start.rows);
    const session = { gateScreen: screen, lastInputAt: 0, lastResizeAt: 0, input: CODEX_INPUT };
    const parse = (): void => {
      vi.advanceTimersByTime(0);
      if (screen.hasUnparsedOutput) throw new Error(`${name}: the mirror did not parse what was fed`);
    };
    const readings: CodexReading[] = [];
    const marks = new Map<string, number>();
    const inputs: CodexInput[] = [];
    const resizes: CodexReplay['resizes'] = [];
    let mark: string | null = null;
    let afterCut = false;
    let shown = screen.cursorHidden === false;
    const read = (t: number, fine: boolean): void => {
      const reading = readBox(session, NOW + t);
      const entry: CodexReading = { t, reading, fine, hidden: screen.cursorHidden !== false, mark, afterCut };
      if (reading.settled && reading.box === 'empty') entry.textBetweenRules = textBetweenRules(screen.peek()!);
      readings.push(entry);
    };
    for (const event of events) {
      if (event.mark !== undefined) {
        mark = event.mark;
        if (marks.has(mark)) throw new Error(`${name}: mark ${mark} twice`);
        marks.set(mark, readings.length);
      } else if (event.cut !== undefined) {
        afterCut = true;
      } else if (event.resize) {
        screen.resize(event.resize.cols, event.resize.rows);
        session.lastResizeAt = NOW + event.t;
        resizes.push({ t: event.t, ...event.resize });
        parse();
      } else if (event.i !== undefined) {
        inputs.push({ t: event.t, who: event.who ?? 'person', data: b64(event.i), key: event.key ?? null });
        if (noteInputs) screen.noteInput();
      } else if (event.o !== undefined) {
        for (const piece of pieces(b64(event.o))) {
          if (piece.startsWith('\x1b[?25h')) shown = true;
          else if (piece.startsWith('\x1b[?25l')) shown = false;
          if (shown) {
            for (const ch of piece) {
              screen.feed(ch);
              parse();
              read(event.t, true);
            }
          } else {
            screen.feed(piece);
            parse();
            read(event.t, false);
            // A show split across two writes ends a stretch the cut above did not find: the mirror says.
            shown = screen.cursorHidden === false;
          }
        }
      }
    }
    const replay = { name, cols: screen.cols, rows: screen.rows, readings, marks, inputs, resizes };
    screen.dispose();
    return replay;
  } finally {
    vi.useRealTimers();
  }
}

/** The reading the screen gave just before `mark`: what a look at that moment saw. */
export function readingAt(replay: CodexReplay, mark: string): CodexReading {
  const index = replay.marks.get(mark);
  if (index === undefined) throw new Error(`${replay.name}: no mark ${mark}`);
  const reading = replay.readings[index - 1];
  if (!reading) throw new Error(`${replay.name}: no reading before ${mark}`);
  return reading;
}
