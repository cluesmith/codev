/**
 * Lines, keys and drafts into Codex's box (Spec 2414; R3, R5.1–R5.3, R5.5, R6, R7; SC2, SC3, SC5), on the
 * captured Codex sessions (`codex-captures/`): the line path is driven against a terminal whose mirror is
 * fed Codex's recorded output up to a chosen mark, and every write it makes is recorded, with whether the
 * terminal's lock was held for it. Where the line path waits for Codex to answer (an image's placeholder,
 * the box emptied), the terminal answers with the output Codex recorded for those very keys.
 *
 * No test launches Codex: the captures stand in for it (SC9).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_ATTACH_WAIT_MS, cleanLine, type ControlMessage } from '@cluesmith/codev-types';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { ownPasteImage, pasteImageDir, writePasteImage } from '../../../paste-images.js';
import { PASTE_BEGIN, PASTE_CHUNK_BYTES, PASTE_END } from '../../../message-write.js';
import { holdSessionToRead, isSubmissionInFlight, resetSubmissionChains } from '../../../session-submit.js';
import { CLEAR_KEY_GAP_MS } from '../clear-box.js';
import { INPUT_SETTLE_BEFORE_WRITE_MS } from '../../../mailbox-delivery.js';
import { BOX_LOOK_MS, readBox, type BoxClock, type BoxReading } from '../composer.js';
import { LINE_ENTER_DELAY_MS, deliverLine, frameDraft, frameLine, framePath, type DeliveredStatus, type LineSession } from '../deliver-line.js';
import { putDraft, takeDraft } from '../draft.js';
import { pressKey } from '../keys.js';
import { LineChannel, type LineFrameType } from '../line-channel.js';
import { CLAUDE_INPUT, CODEX_INPUT } from '../profiles.js';
import { CODEX_CAPTURES, loadCodexCapture, textBetweenRules, type CodexCaptureName, type RawEvent } from './codex-replay.js';

// The lock as it is, its holds recorded: a line, a key and a draft each name the kind they hold it as.
vi.mock('../../../session-submit.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../session-submit.js')>();
  return { ...actual, holdSessionToRead: vi.fn(actual.holdSessionToRead) };
});

const ESC = '\x1b';
const ENTER = '\r';
const CTRL_E = '\x05';
const CTRL_U = '\x15';
const BACKSPACE_CTRL_U = '\x7f\x15';

const b64 = (data: string): string => Buffer.from(data, 'base64').toString('utf8');
const paste = (text: string): string => `${PASTE_BEGIN}${text}${PASTE_END}`;

/** `events` from the one after mark `from` (the first, when null) up to mark `to`, which must come. */
function between(events: readonly RawEvent[], from: string | null, to: string): RawEvent[] {
  const start = from === null ? 0 : events.findIndex(event => event.mark === from) + 1;
  const end = events.findIndex((event, index) => index >= start && event.mark === to);
  if (start === 0 && from !== null) throw new Error(`no mark ${from}`);
  if (end < 0) throw new Error(`no mark ${to} after ${from ?? 'the start'}`);
  return events.slice(start, end);
}

/** Feed `events`' output and resizes into `screen` in their order, each resize after what came before it is parsed. */
async function feed(screen: SessionScreen, events: readonly RawEvent[]): Promise<void> {
  for (const event of events) {
    if (event.resize) {
      await screen.read();
      screen.resize(event.resize.cols, event.resize.rows);
    } else if (event.o !== undefined) {
      screen.feed(b64(event.o));
    }
  }
  await screen.read();
}

/** Codex's screen at mark `mark` of capture `name`: its output from the start, at its recorded size, parsed. */
async function codexScreen(name: CodexCaptureName, mark: string): Promise<SessionScreen> {
  const events = loadCodexCapture(name);
  const start = events[0]?.start;
  if (!start) throw new Error(`${name}: the capture does not open with its size`);
  const screen = new SessionScreen(start.cols, start.rows);
  await feed(screen, between(events, null, mark));
  return screen;
}

/** What was written to Codex between two marks of a capture, in order. */
function written(name: CodexCaptureName, from: string, to: string): string[] {
  return between(loadCodexCapture(name), from, to).flatMap(event => (event.i === undefined ? [] : [b64(event.i)]));
}

/** Codex's output between two marks of a capture, as one string (no resize between them). */
function output(name: CodexCaptureName, from: string, to: string): string {
  return between(loadCodexCapture(name), from, to).map(event => (event.o === undefined ? '' : b64(event.o))).join('');
}

/** A line's text as the measurement wrote it: its paste's body, Codex's `\r` row breaks as the page's `\n`. */
function lineOf(pastes: readonly string[]): string {
  const body = pastes.join('');
  if (!body.startsWith(PASTE_BEGIN) || !body.endsWith(PASTE_END)) throw new Error('not one bracketed paste');
  return body.slice(PASTE_BEGIN.length, -PASTE_END.length).replace(/\r/gu, '\n');
}

interface Written {
  at: number;
  data: string;
  /** The terminal's submit lock was held when it was written. */
  held: boolean;
}

let terminals = 0;

/**
 * A Codex terminal as the line path sees it: its mirror, its input and resize times, and every write
 * recorded with its time and whether the lock was held. `answer` is Codex's: called with each write, it
 * may feed the mirror what Codex drew for it.
 */
class CodexTerminal implements LineSession {
  readonly id = `codex-line-${++terminals}`;
  readonly input = CODEX_INPUT;
  lastInputAt = -1e12;
  lastResizeAt = -1e12;
  writable = true;
  readonly writes: Written[] = [];
  typed = 0;
  answer: (data: string) => void = () => undefined;

  constructor(readonly gateScreen: SessionScreen, private readonly now: () => number = () => Date.now()) {}

  /** As `PtySession.write` for an external writer: the input signal moves, and the mirror is told. */
  write(data: string): boolean {
    this.lastInputAt = this.now();
    this.gateScreen.noteInput();
    this.writes.push({ at: this.now(), data, held: isSubmissionInFlight(this.id) });
    this.answer(data);
    return true;
  }

  lineTyped(): void {
    this.typed += 1;
  }

  /** The writes' data, in order. */
  data(): string[] {
    return this.writes.map(w => w.data);
  }

  /** Each write's time from `start`, and its data. */
  timed(start: number): Array<[number, string]> {
    return this.writes.map(w => [w.at - start, w.data]);
  }
}

/** A reading of `screen`'s box with Codex's profile, as the line path takes it (no input in the settle). */
const reading = (screen: SessionScreen): BoxReading => readBox({ gateScreen: screen, lastInputAt: -1e12, lastResizeAt: -1e12, input: CODEX_INPUT }, Date.now());

afterEach(() => {
  vi.useRealTimers();
  resetSubmissionChains();
  vi.mocked(holdSessionToRead).mockClear();
});

describe("framing a line or a draft for Codex's box (R3.2, R3.3, R7.2)", () => {
  it('a line is one bracketed paste whatever its length; Claude Code types the same line', () => {
    for (const text of ['hello', 'two\nrows', 'a\ttab', 'é'.repeat(2_500)]) {
      const framed = frameLine(text, CODEX_INPUT);
      expect(framed.pasted).toBe(true);
      expect(framed.enterDelayMs).toBe(LINE_ENTER_DELAY_MS);
      const joined = framed.pieces.join('');
      expect(joined.startsWith(PASTE_BEGIN) && joined.endsWith(PASTE_END)).toBe(true);
      expect(joined.split(PASTE_BEGIN)).toHaveLength(2);
      expect(joined.split(PASTE_END)).toHaveLength(2);
      expect(lineOf(framed.pieces)).toBe(text);
    }
    expect(frameLine('hello', CLAUDE_INPUT)).toMatchObject({ pieces: ['hello'], pasted: false });
  });

  it('a line of 5,000 bytes is one paste in pieces no longer than the message writer\'s, 5 ms apart', () => {
    const text = 'x'.repeat(5_000);
    const framed = frameLine(text, CODEX_INPUT);
    expect(framed.pieces.length).toBeGreaterThan(1);
    expect(Math.max(...framed.pieces.map(piece => Buffer.byteLength(piece)))).toBeLessThanOrEqual(PASTE_CHUNK_BYTES);
    expect(framed.gapMs).toBe(5);
    expect(lineOf(framed.pieces)).toBe(text);
  });

  it('a line ending in an @ word gains one space inside the paste; a draft is put as written, one paste, no space', () => {
    expect(frameLine('look at @READ', CODEX_INPUT).pieces).toEqual([paste('look at @READ ')]);
    expect(frameDraft('look at @READ', CODEX_INPUT)).toMatchObject({ pieces: [paste('look at @READ')], pasted: true });
    expect(frameDraft('a short draft', CLAUDE_INPUT)).toMatchObject({ pieces: ['a short draft'], pasted: false });
  });

  it.each([
    ['box', 'turn:one-row', 'one-row-sent'],
    ['box', 'turn:three-rows', 'three-rows-sent'],
    ['box', 'turn:long-six-rows', 'long-six-rows-before-enter'],
    ['extra', 'turn:at-word', 'at-word-with-space'],
    ['extra', 'turn:after-esc', 'after-esc-sent'],
  ] as const)('the %s capture\'s %s, framed as the line path frames it, is byte for byte what Codex took and recorded (M3)', (name, from, to) => {
    const captured = written(name, from, to);
    const pastes = captured.filter(data => data !== ENTER);
    // The measurement wrote an `@` word's space itself; the line path adds it to a line as the page sends it.
    const text = lineOf(pastes).replace(/(@\S*) $/u, '$1');
    expect(cleanLine(text)?.text).toBe(text);
    expect(frameLine(text, CODEX_INPUT).pieces).toEqual(pastes);
  });
});

describe('a line into Codex\'s box (R3; SC2)', () => {
  it('an idle box: one bracketed paste, then Enter 80 ms after it, both inside a line hold, after a settled reading of the empty box', async () => {
    const screen = await codexScreen('box', 'turn:one-row');
    expect(reading(screen)).toEqual({ settled: true, box: 'empty', working: false });
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    const start = Date.now();
    const done = deliverLine(session, 'Reply with the single word: one.');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('written');
    expect(session.timed(start)).toEqual([
      [0, paste('Reply with the single word: one.')],
      [LINE_ENTER_DELAY_MS, ENTER],
    ]);
    // As the measurement wrote it: Codex recorded it (M3).
    expect(session.data()).toEqual(written('box', 'turn:one-row', 'one-row-sent'));
    expect(session.writes.every(w => w.held)).toBe(true);
    expect(vi.mocked(holdSessionToRead).mock.calls.map(call => [call[0], call[1]])).toEqual([[session.id, 'line']]);
    expect(session.typed).toBe(1);
  });

  it('a line of 5,000 bytes: still one paste, its Enter 80 ms after its last piece', async () => {
    const screen = await codexScreen('box', 'turn:one-row');
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    const start = Date.now();
    const text = 'x'.repeat(5_000);
    const done = deliverLine(session, text);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('written');
    const pieces = session.writes.slice(0, -1);
    expect(lineOf(pieces.map(w => w.data))).toBe(text);
    expect(session.writes.at(-1)!.data).toBe(ENTER);
    expect(session.writes.at(-1)!.at - pieces.at(-1)!.at).toBe(LINE_ENTER_DELAY_MS);
    expect(session.writes.every(w => w.held)).toBe(true);
    expect(session.writes[0].at).toBe(start);
  });

  it('a line ending in an @ word gains its space, inside the paste', async () => {
    const screen = await codexScreen('box', 'turn:one-row');
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    const done = deliverLine(session, 'look at @READ');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('written');
    expect(session.data()).toEqual([paste('look at @READ '), ENTER]);
  });

  it.each([
    ['box', 'half-typed', 'hello wor in the box', 'composer-busy'],
    ['box', 'draft-two-rows', 'two pasted rows in the box', 'composer-busy'],
    ['box', 'paste-1200', 'a paste shown as its placeholder', 'composer-busy'],
    ['slash-1', 'slash-unknown-after-enter-2s', 'an unknown command left in the box', 'composer-busy'],
    ['approval', 'approval', 'the approval dialog', 'not-ready'],
  ] as const)('the %s capture at %s (%s): %s, nothing written', async (name, mark, _what, status) => {
    const session = new CodexTerminal(await codexScreen(name, mark));
    expect(await deliverLine(session, 'a line from the page')).toBe(status);
    expect(session.writes).toEqual([]);
    expect(session.typed).toBe(0);
  });

  it('the box holding exactly this line gets Enter alone (R3.1), typed at the terminal or pasted over two rows', async () => {
    for (const [mark, text] of [['half-typed', 'hello wor'], ['draft-two-rows', 'first row of a draft\nsecond row of a draft']] as const) {
      const session = new CodexTerminal(await codexScreen('box', mark));
      expect(await deliverLine(session, text)).toBe('written');
      expect(session.data()).toEqual([ENTER]);
      expect(session.writes[0].held).toBe(true);
    }
  });

  it('a frame being drawn (the cursor hidden) is read again, not refused: the line goes once Codex shows the cursor', async () => {
    const events = loadCodexCapture('box');
    const out = between(events, null, 'turn:one-row').map(event => (event.o === undefined ? '' : b64(event.o))).join('');
    // Cut just after the last frame's hide: the rest of that frame, its cursor shown at its end, comes later.
    const hide = '\x1b[?25l';
    const show = out.lastIndexOf(hide) + hide.length;
    const screen = new SessionScreen(events[0]!.start!.cols, events[0]!.start!.rows);
    screen.feed(out.slice(0, show));
    await screen.read();
    expect(reading(screen)).toEqual({ settled: false, why: 'drawing' });
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    const start = Date.now();
    const done = deliverLine(session, 'after the frame');
    await vi.advanceTimersByTimeAsync(200);
    expect(session.writes).toEqual([]);
    screen.feed(out.slice(show));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toBe('written');
    expect(session.data()).toEqual([paste('after the frame'), ENTER]);
    expect(session.writes[0].at - start).toBeGreaterThanOrEqual(200);
  });

  it('a line with an image: its path pasted, Codex\'s [Image #1] waited for, then the text and Enter (R3.5)', async () => {
    const screen = await codexScreen('images', 'startup-idle');
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    const path = '/tower/paste-images/probe.png';
    // Codex draws its placeholder for the path pasted: the frames it drew for the measurement's PNG.
    session.answer = data => {
      if (data === framePath(path).join('')) screen.feed(output('images', 'startup-idle', 'image-png'));
    };
    const done = deliverLine(session, 'Reply with one word: the colour of this image.', { images: [path] });
    await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS);
    expect(await done).toBe('written');
    expect(session.data()).toEqual([...framePath(path), paste('Reply with one word: the colour of this image.'), ENTER]);
    // The text only once the placeholder was read, the input settle after the path's paste passed.
    expect(session.writes[1].at - session.writes[0].at).toBeGreaterThanOrEqual(300);
    expect(session.writes.every(w => w.held)).toBe(true);
  });

  it('an image Codex does not show attached: the line ends after its path, image-not-attached, no text and no Enter', async () => {
    const session = new CodexTerminal(await codexScreen('images', 'startup-idle'));
    vi.useFakeTimers();
    const done = deliverLine(session, 'never sent', { images: ['/tower/paste-images/lost.png'] });
    await vi.advanceTimersByTimeAsync(IMAGE_ATTACH_WAIT_MS + 1_000);
    expect(await done).toBe('image-not-attached');
    expect(session.data()).toEqual(framePath('/tower/paste-images/lost.png'));
  });
});

describe("a document into Codex's box (Issue #2460 on Spec 2414's line path)", () => {
  it('a PDF and a text file on a Codex tab: one paste of the text, then "Attached: <path>" for each, then Enter; nothing pasted as an image', async () => {
    const state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2414-doc-')));
    try {
      const dir = pasteImageDir(state);
      const upload = (bytes: Buffer, name: string): string => {
        const made = writePasteImage(bytes, dir, {}, name);
        if (!made.ok) throw new Error(made.error);
        return made.path;
      };
      const paper = upload(Buffer.from('%PDF-1.7\ninvented'), 'paper.pdf');
      const notes = upload(Buffer.from('# Notes\n'), 'notes.md');
      const session = new CodexTerminal(await codexScreen('box', 'turn:one-row'));
      const sent: ControlMessage[] = [];
      const channel = new LineChannel({ session, input: () => CODEX_INPUT, send: message => sent.push(message), log: () => undefined, ownImage: file => ownPasteImage(file, dir) });
      vi.useFakeTimers();
      channel.take({ type: 'line', payload: { id: 1, text: 'Read these', attachments: [paper, notes] } } as ControlMessage & { type: LineFrameType });
      await vi.advanceTimersByTimeAsync(1_000);
      await channel.settled();
      expect(sent).toContainEqual({ type: 'line-result', payload: { id: 1, status: 'written' } });
      const writes = session.data();
      expect(writes.at(-1)).toBe(ENTER);
      expect(lineOf(writes.slice(0, -1))).toBe(`Read these\nAttached: ${paper}\nAttached: ${notes}`);
      expect(session.writes.every(w => w.held)).toBe(true);
    } finally {
      fs.rmSync(state, { recursive: true, force: true });
    }
  });
});

describe('Stop on Codex (R5.1–R5.3, R5.5; SC3)', () => {
  it.each([
    ['turn', 't1-working', 'the box empty, the Working row above it before the reply streams'],
    ['turn', 't3-working', 'the box empty, the footer saying esc to interrupt as the reply streams'],
    ['turn', 't1-working-with-draft', 'a draft in the box'],
    ['turn', 't4-working-with-draft', 'half typ in the box'],
  ] as const)('working (%s, %s: %s): Esc, alone, in an operator hold', async (name, mark, _what) => {
    const screen = await codexScreen(name, mark);
    expect(reading(screen)).toMatchObject({ settled: true, working: true });
    const session = new CodexTerminal(screen);
    expect(await pressKey(session, 'escape', null)).toEqual({ status: 'written' });
    expect(session.data()).toEqual([ESC]);
    expect(session.writes[0].held).toBe(true);
    expect(vi.mocked(holdSessionToRead).mock.calls.map(call => call[1])).toEqual(['operator']);
  });

  it.each([
    ['box', 'startup-idle', 'the idle box', 'not-working'],
    ['box', 'esc-empty-after-turn', 'the idle box after "esc again to edit previous message"', 'not-working'],
    ['turn', 'esc-empty-after-turns-3s', 'the idle box after a run of turns', 'not-working'],
    // R5.2: Codex shows itself working with text in its box (M4), so text and no sign is an idle box, not one
    // whose state the screen hides (Claude Code's box-holds-text).
    ['box', 'half-typed', 'the idle box holding hello wor', 'not-working'],
    ['box', 'esc-on-half-typed', 'the idle box holding hello wor after an Esc', 'not-working'],
    ['approval', 'approval', 'the approval dialog, where Esc answers "No"', 'no-box'],
    ['approval', 'approval-5s', 'the approval dialog, 5 s on', 'no-box'],
  ] as const)('refused on %s at %s (%s): %s, nothing written', async (name, mark, _what, refusal) => {
    const session = new CodexTerminal(await codexScreen(name, mark));
    expect(await pressKey(session, 'escape', null)).toEqual({ status: 'not-ready', refusal });
    expect(session.writes).toEqual([]);
  });

  it('a Stop from the view is answered once, and no hand-back is watched for: Codex puts nothing back', async () => {
    const session = new CodexTerminal(await codexScreen('turn', 't1-working'));
    const sent: ControlMessage[] = [];
    const watch = vi.fn(async () => null);
    const channel = new LineChannel({ session, input: () => CODEX_INPUT, send: message => sent.push(message), log: () => undefined, watch });
    channel.take({ type: 'key', payload: { id: 1, key: 'escape' } } as ControlMessage & { type: LineFrameType });
    await channel.settled();
    expect(sent).toEqual([{ type: 'key-result', payload: { id: 1, status: 'written' } }]);
    expect(session.data()).toEqual([ESC]);
    expect(watch).not.toHaveBeenCalled();
  });
});

describe('Press Enter on Codex (R6.1; SC5)', () => {
  /** The six-row line of the box capture, as the page sent it. */
  const LONG = lineOf(written('box', 'turn:long-six-rows', 'long-six-rows-before-enter'));

  it('the box showing [Pasted Content 1659 chars] holds the 1,659-character line: Enter', async () => {
    expect([...LONG]).toHaveLength(1_659);
    const screen = await codexScreen('box', 'long-six-rows-before-enter');
    expect(reading(screen)).toMatchObject({ box: 'text', text: '[Pasted Content 1659 chars]' });
    const session = new CodexTerminal(screen);
    const last = { text: LONG, pasted: CODEX_INPUT.shownAsPlaceholder(LONG) };
    expect(last.pasted).toBe(true);
    expect(await pressKey(session, 'enter', last)).toEqual({ status: 'written' });
    expect(session.data()).toEqual([ENTER]);
    // As the measurement pressed it, which sent the line (M3).
    expect(written('box', 'long-six-rows-before-enter', 'long-six-rows-sent')).toEqual([ENTER]);
  });

  it('a line of 1,000 characters is not Codex\'s placeholder; other text is not the line: not-the-line, nothing written', async () => {
    const placeholder = new CodexTerminal(await codexScreen('box', 'long-six-rows-before-enter'));
    const short = 'z'.repeat(1_000);
    expect(await pressKey(placeholder, 'enter', { text: short, pasted: CODEX_INPUT.shownAsPlaceholder(short) })).toEqual({ status: 'not-ready', refusal: 'not-the-line' });
    const typed = new CodexTerminal(await codexScreen('box', 'half-typed'));
    expect(await pressKey(typed, 'enter', { text: 'Reply with the single word: one.', pasted: false })).toEqual({ status: 'not-ready', refusal: 'not-the-line' });
    expect(await pressKey(typed, 'enter', null)).toEqual({ status: 'not-ready', refusal: 'not-the-line' });
    expect([...placeholder.writes, ...typed.writes]).toEqual([]);
  });

  it('the box holding the line with its image: Enter', async () => {
    const screen = await codexScreen('images', 'image-png');
    expect(reading(screen)).toMatchObject({ box: 'text', text: '[Image #1]' });
    const session = new CodexTerminal(screen);
    expect(await pressKey(session, 'enter', { text: '', pasted: false, images: 1 })).toEqual({ status: 'written' });
    expect(session.data()).toEqual([ENTER]);
  });
});

describe("Clear it on Codex: Ctrl+E, then Claude Code's keys (R6.2; SC5)", () => {
  /** The slash-2 capture's unknown command left in the box, and Codex's answer to Ctrl+E then Ctrl+U there (M2). */
  const UNKNOWN = 'slash-unknown-after-enter:ctrl-e+ctrl-u';
  const UNKNOWN_EMPTIED = 'slash-unknown-after-keys:ctrl-e+ctrl-u';

  it('the unknown command left in the box, the cursor at its start: Ctrl+E, then Ctrl+U, 15 ms apart, the keys that emptied it', async () => {
    const screen = await codexScreen('slash-2', UNKNOWN);
    expect(reading(screen)).toMatchObject({ box: 'text', text: '/arch-init', caretAtEnd: false, caretOnLastRow: true });
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    session.answer = data => {
      if (data === CTRL_U) screen.feed(output('slash-2', UNKNOWN, UNKNOWN_EMPTIED));
    };
    const start = Date.now();
    const done = pressKey(session, 'clear-composer', null);
    await vi.advanceTimersByTimeAsync(500);
    expect(await done).toEqual({ status: 'written' });
    expect(session.timed(start)).toEqual([[0, CTRL_E], [CLEAR_KEY_GAP_MS, CTRL_U]]);
    expect(session.data()).toEqual(written('slash-2', UNKNOWN, UNKNOWN_EMPTIED));
    expect(session.writes.every(w => w.held)).toBe(true);
    expect(reading(screen)).toEqual({ settled: true, box: 'empty', working: false });
  });

  it("Claude Code's keys alone leave it there: Ctrl+U at the text's start takes back nothing (slash-1)", async () => {
    expect(written('slash-1', 'slash-unknown-left-before-ctrl-u-1', 'slash-unknown-left-before-backspace-1')).toEqual([CTRL_U, CTRL_U, CTRL_U, CTRL_U]);
    expect(reading(await codexScreen('slash-1', 'slash-unknown-left-before-backspace-1'))).toMatchObject({ box: 'text', text: '/arch-init' });
  });

  it('three pasted rows: Ctrl+E, then the keys the measurement pressed, which emptied the box', async () => {
    const screen = await codexScreen('extra', 'three-rows-pasted');
    expect(reading(screen)).toMatchObject({ box: 'text', text: 'row one\nrow two\nrow three', caretOnLastRow: true });
    const session = new CodexTerminal(screen);
    expect(await pressKey(session, 'clear-composer', null)).toEqual({ status: 'written' });
    expect(session.data()).toEqual([CTRL_E, CTRL_U, BACKSPACE_CTRL_U, BACKSPACE_CTRL_U]);
    expect(session.data().slice(1)).toEqual(written('extra', 'three-rows-pasted', 'three-rows-after-clear-it-keys'));
    expect(reading(await codexScreen('extra', 'three-rows-after-clear-it-keys'))).toMatchObject({ settled: true, box: 'empty' });
  });

  it('the cursor moved up into the text: refused caret-not-at-end, its own refusal, nothing written', async () => {
    const screen = await codexScreen('extra', 'three-rows-pasted');
    // A person's Up in Codex's box: the cursor a row up, still in the box.
    screen.feed('\x1b[A');
    await screen.read();
    expect(reading(screen)).toMatchObject({ box: 'text', caretOnLastRow: false });
    const session = new CodexTerminal(screen);
    expect(await pressKey(session, 'clear-composer', null)).toEqual({ status: 'not-ready', refusal: 'caret-not-at-end' });
    expect(session.writes).toEqual([]);
  });

  it('an empty box: box-empty; the approval dialog: no-box', async () => {
    const idle = new CodexTerminal(await codexScreen('box', 'startup-idle'));
    expect(await pressKey(idle, 'clear-composer', null)).toEqual({ status: 'not-ready', refusal: 'box-empty' });
    const approval = new CodexTerminal(await codexScreen('approval', 'approval'));
    expect(await pressKey(approval, 'clear-composer', null)).toEqual({ status: 'not-ready', refusal: 'no-box' });
    expect([...idle.writes, ...approval.writes]).toEqual([]);
  });
});

describe("drafts and Codex's box (R7; SC5)", () => {
  it('take: hello wor is read whole, emptied with Ctrl+E first, and taken once Codex draws the box empty', async () => {
    const screen = await codexScreen('box', 'half-typed-before-ctrl-u-1');
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    // Ctrl+E at the text's end moves nothing; Codex's answer to the Ctrl+U is the one the measurement recorded.
    session.answer = data => {
      if (data === CTRL_U) screen.feed(output('box', 'half-typed-before-ctrl-u-1', 'half-typed-before-ctrl-u-2'));
    };
    const done = takeDraft(session, { own: '' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await done).toEqual({ status: 'taken', text: 'hello wor' });
    expect(session.data()).toEqual([CTRL_E, CTRL_U]);
    expect(session.writes.every(w => w.held)).toBe(true);
    expect(vi.mocked(holdSessionToRead).mock.calls.map(call => call[1])).toEqual(['line']);
  });

  it('take: the unknown command left in the box, the cursor at its start, is read whole and emptied with Ctrl+E first (R6.2)', async () => {
    const screen = await codexScreen('slash-2', 'slash-unknown-after-enter:ctrl-e+ctrl-u');
    vi.useFakeTimers();
    const session = new CodexTerminal(screen);
    session.answer = data => {
      if (data === CTRL_U) screen.feed(output('slash-2', 'slash-unknown-after-enter:ctrl-e+ctrl-u', 'slash-unknown-after-keys:ctrl-e+ctrl-u'));
    };
    const done = takeDraft(session, { own: '' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await done).toEqual({ status: 'taken', text: '/arch-init' });
    expect(session.data()).toEqual([CTRL_E, CTRL_U]);
  });

  it('take: a box showing [Pasted Content 1200 chars] is unreadable; two rows are too; nothing written', async () => {
    for (const mark of ['paste-1200', 'draft-two-rows']) {
      const session = new CodexTerminal(await codexScreen('box', mark));
      expect(await takeDraft(session, { own: '' })).toEqual({ status: 'unreadable' });
      expect(session.writes).toEqual([]);
    }
  });

  it('take: a 1,000-character paste is read as text but not whole (it wraps): unreadable', async () => {
    const session = new CodexTerminal(await codexScreen('extra', 'paste-1000'));
    expect(await takeDraft(session, { own: '' })).toEqual({ status: 'unreadable' });
  });

  it('take: the cursor moved up off the last row: not-cleared, nothing written', async () => {
    const screen = await codexScreen('box', 'draft-two-rows');
    screen.feed('\x1b[A');
    await screen.read();
    expect(reading(screen)).toMatchObject({ box: 'text', caretOnLastRow: false });
    const session = new CodexTerminal(screen);
    const text = 'first row of a draft\nsecond row of a draft';
    expect(await takeDraft(session, { own: text })).toEqual({ status: 'not-cleared', text });
    expect(session.writes).toEqual([]);
  });

  it('put: a short draft is one bracketed paste and no Enter, in a line hold', async () => {
    const session = new CodexTerminal(await codexScreen('box', 'startup-idle'));
    expect(await putDraft(session, 'a draft to finish here')).toEqual({ status: 'put' });
    expect(session.data()).toEqual([paste('a draft to finish here')]);
    expect(session.writes.every(w => w.held)).toBe(true);
    expect(vi.mocked(holdSessionToRead).mock.calls.map(call => call[1])).toEqual(['line']);
  });

  it('put: a box holding other text is not touched (differs); one holding the draft is left as it is (put)', async () => {
    const typed = new CodexTerminal(await codexScreen('box', 'half-typed'));
    expect(await putDraft(typed, 'mine')).toEqual({ status: 'differs', text: 'hello wor' });
    expect(await putDraft(typed, 'hello wor')).toEqual({ status: 'put' });
    expect(typed.writes).toEqual([]);
  });
});

/** How often a line is offered through each capture, after Codex first drew its box. */
const OFFER_EVERY_MS = 100;

/**
 * A line offered at `at` of capture `name`: Codex's screen as it stood then, moving on as the delivery's
 * clock does, with the capture's own writes to Codex moving the input signal and its resizes the resize
 * time, as they would on Tower. What it came to, and whether the box showed any text between its rules
 * (drawn at normal intensity) when the line's first byte was written.
 */
async function offer(name: CodexCaptureName, at: number): Promise<{ status: DeliveredStatus; textShown: boolean | null }> {
  const events = loadCodexCapture(name);
  const start = events[0]!.start!;
  const screen = new SessionScreen(start.cols, start.rows);
  let next = 0;
  let now = at;
  let session: CodexTerminal | null = null;
  const moveTo = async (t: number): Promise<void> => {
    while (next < events.length && events[next]!.t <= t) {
      const event = events[next++]!;
      if (event.resize) {
        await screen.read();
        screen.resize(event.resize.cols, event.resize.rows);
        if (session !== null) session.lastResizeAt = event.t;
        else resizedAt = event.t;
      } else if (event.o !== undefined) {
        screen.feed(b64(event.o));
      } else if (event.i !== undefined) {
        screen.noteInput();
        if (session !== null) session.lastInputAt = event.t;
        else inputAt = event.t;
      }
    }
    await screen.read();
  };
  let resizedAt = -1e12;
  let inputAt = -1e12;
  try {
    await moveTo(at);
    const clock: BoxClock = {
      now: () => now,
      sleep: async ms => {
        now += ms;
        await moveTo(now);
      },
    };
    session = new CodexTerminal(screen, () => now);
    session.lastInputAt = inputAt;
    session.lastResizeAt = resizedAt;
    let textShown: boolean | null = null;
    session.answer = () => {
      if (textShown === null) textShown = textBetweenRules(screen.peek()!) ?? false;
    };
    const status = await deliverLine(session, 'a line from the page', { clock });
    if (status !== 'written') expect(session.writes).toEqual([]);
    return { status, textShown };
  } finally {
    screen.dispose();
  }
}

describe.each(CODEX_CAPTURES)('a line offered at every 100 ms of the %s capture, from its idle box on (SC2)', name => {
  it('is written only into a box drawn empty, refused on text and on the approval dialog, and seldom busy', async () => {
    const events = loadCodexCapture(name);
    const idleAt = events.find(event => event.mark === 'startup-idle')!.t;
    const endAt = events.at(-1)!.t;
    const results: Array<{ at: number; status: DeliveredStatus; textShown: boolean | null }> = [];
    for (let at = idleAt; at <= endAt; at += OFFER_EVERY_MS) results.push({ at, ...(await offer(name, at)) });
    // A line is seldom busy where no one typed at the terminal around it: a person's keys keep the input settle open.
    const typedAround = (at: number): boolean => events.some(event => event.i !== undefined && event.t > at - INPUT_SETTLE_BEFORE_WRITE_MS && event.t <= at + BOX_LOOK_MS);
    const quiet = results.filter(r => !typedAround(r.at));
    for (const { at, status, textShown } of results) {
      expect({ at, ok: ['written', 'composer-busy', 'not-ready', 'busy'].includes(status) }).toEqual({ at, ok: true });
      // Never written onto a box showing text (the reader's empty checked by the box's geometry, as in codex-box).
      if (status === 'written') expect({ at, textShown }).toEqual({ at, textShown: false });
      // Refused for no box only where the approval dialog is up.
      if (status === 'not-ready') expect({ at, name }).toEqual({ at, name: 'approval' });
    }
    expect(results.filter(r => r.status === 'written').length).toBeGreaterThan(0);
    if (name === 'approval') expect(results.some(r => r.status === 'not-ready')).toBe(true);
    if (['box', 'turn', 'edges', 'extra', 'slash-1'].includes(name)) expect(results.some(r => r.status === 'composer-busy')).toBe(true);
    expect(quiet.filter(r => r.status === 'busy').map(r => r.at).length).toBeLessThanOrEqual(Math.ceil(quiet.length * 0.05));
  }, 120_000);
});
