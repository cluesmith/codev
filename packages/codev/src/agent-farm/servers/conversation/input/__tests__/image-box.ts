/**
 * Claude Code's input box taking a line with images (Spec 2337), as Claude Code 2.1.347 took one in the
 * spec's measurement, for Tower's unit tests. Drawn with the stand-in's drawer (`ClaudeScreen`, the box
 * word-wrapped as 2.1.345 wraps it) into a screen mirror, and moved on by the line's writes and by the
 * timers (fake ones in the tests):
 *
 * - a bracketed paste of a path to an image (`.png`, `.jpg`, `.gif`, `.webp`): the path is drawn in the box
 *   as text at once; `attachMs(index)` later (Claude Code has read the file) it is replaced by the next
 *   `[Image #N]` and a space. `null`: it stays text, as a path to no file, or to a file that is not an
 *   image, stays (the measurement);
 * - any other paste, and typed text: into the box after what it holds, a paste longer than 800
 *   characters as Claude Code's `[Pasted text #N +M lines]`;
 * - Enter: the box's text is taken, and the box emptied; with `turns`, Claude Code then shows itself
 *   working until an Esc;
 * - Ctrl+U: the last row the box draws is taken back; Backspace: its last character (the spec's
 *   measurement: Clear it's keys). A path taken back before it was attached is gone, unless `lateImages`:
 *   its placeholder is then put into the box when Claude Code has read the file (not measured: the worst
 *   case a cancelled line can leave).
 *
 * Every change is drawn on the next timer tick, as Claude Code echoes once it has read its input.
 */

import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { ClaudeScreen, boxRows } from '../../../../__tests__/e2e/conversation-screen.js';
import { PASTE_BEGIN, PASTE_END } from '../../../message-write.js';

/** A paste longer than this shows as Claude Code's placeholder (the stand-in's figure). */
const PLACEHOLDER_OVER = 800;

const IMAGE_PATH = /^\/\S+\.(?:png|jpg|gif|webp)$/u;

/** A mirror showing an idle Claude Code whose box holds `box`, drawn by the stand-in's drawer and parsed. */
export async function drawnBox(box: string, cols: number, rows = 24): Promise<SessionScreen> {
  const screen = new SessionScreen(cols, rows);
  const drawer = new ClaudeScreen(async data => screen.feed(data), async () => ({ cols, rows }));
  drawer.box = box;
  await drawer.status(null);
  await screen.read();
  return screen;
}

export interface ImageBoxOptions {
  cols: number;
  rows: number;
  /** For the `index`th image pasted (from 0): how long until Claude Code shows it attached; null for never. */
  attachMs(index: number): number | null;
  /** The number of the first image's placeholder: a session's numbering goes on. 1 by default. */
  firstImage?: number;
  /** Enter begins a turn: Claude Code draws itself working until an Esc. */
  turns?: boolean;
  /** An image whose path was taken back while it was read is attached all the same. */
  lateImages?: boolean;
  /** Ctrl+U and Backspace change nothing. */
  ignoresClear?: boolean;
}

export class ImageBox {
  readonly screen: SessionScreen;
  /** What Claude Code took with Enter, each prompt's text as its box held it. */
  readonly taken: string[] = [];
  /** When (on the timers' clock) each image's placeholder was drawn, in the order pasted. */
  readonly attachedAt: number[] = [];
  private readonly drawer: ClaudeScreen;
  private segments: Array<{ text: string }> = [];
  private working = false;
  private pastes = 0;
  private texts = 0;
  private nextImage: number;
  /** A bracketed paste begun and not yet ended: its body so far. */
  private pasting: string | null = null;
  private drawing: Promise<void> = Promise.resolve();

  private constructor(private readonly options: ImageBoxOptions) {
    this.screen = new SessionScreen(options.cols, options.rows);
    this.drawer = new ClaudeScreen(async data => this.screen.feed(data), async () => ({ cols: options.cols, rows: options.rows }));
    this.nextImage = options.firstImage ?? 1;
  }

  /** An idle Claude Code, its box empty, drawn and parsed. */
  static async open(options: ImageBoxOptions): Promise<ImageBox> {
    const box = new ImageBox(options);
    await box.drawer.status(null);
    await box.screen.read();
    return box;
  }

  /** The box's text as Claude Code holds it. */
  text(): string {
    return this.segments.map(segment => segment.text).join('');
  }

  /** Claude Code reads `data` from its terminal. */
  take(data: string): void {
    if (this.pasting !== null || data.startsWith(PASTE_BEGIN)) {
      this.pasting = (this.pasting ?? '') + data;
      if (!this.pasting.endsWith(PASTE_END)) return;
      const body = this.pasting.slice(PASTE_BEGIN.length, -PASTE_END.length);
      this.pasting = null;
      if (IMAGE_PATH.test(body)) this.pasteImage(body);
      else this.segments.push({ text: body.length > PLACEHOLDER_OVER ? `[Pasted text #${++this.texts} +${body.split('\r').length - 1} lines]` : body.replace(/\r/gu, '\n') });
    } else if (data === '\r') {
      this.taken.push(this.text().trim());
      this.segments = [];
      this.working = this.options.turns === true;
    } else if (data === '\x1b') {
      this.working = false;
    } else if (data.includes('\x15')) {
      if (this.options.ignoresClear !== true) for (const key of data) this.takeBack(key === '\x15' ? this.lastRowLength() : 1);
    } else if (!data.startsWith('\x1b')) {
      this.segments.push({ text: data });
    }
    this.redraw();
  }

  /** The length of the last row the box draws, its marker or indent off. */
  private lastRowLength(): number {
    return (boxRows(this.text(), this.options.cols).at(-1) ?? '').slice(2).length;
  }

  /** Take back the box's last `count` characters; a segment touched is no longer the one pasted. */
  private takeBack(count: number): void {
    let left = count;
    while (left > 0 && this.segments.length > 0) {
      const last = this.segments.pop()!;
      if (last.text.length > left) this.segments.push({ text: last.text.slice(0, -left) });
      left -= last.text.length;
    }
  }

  private pasteImage(path: string): void {
    const segment = { text: path };
    this.segments.push(segment);
    const after = this.options.attachMs(this.pastes);
    this.pastes += 1;
    if (after === null) return;
    setTimeout(() => {
      if (!this.segments.includes(segment)) {
        if (this.options.lateImages !== true) return;
        this.segments.push(segment);
      }
      segment.text = `[Image #${this.nextImage++}] `;
      this.attachedAt.push(Date.now());
      this.redraw();
    }, after);
  }

  /** Draw the box as it stands on the next tick; frames one after another, each whole. */
  private redraw(): void {
    setTimeout(() => {
      this.drawing = this.drawing.then(async () => {
        this.drawer.box = this.text();
        await this.drawer.status(this.working ? { thinking: true } : null);
      });
    }, 0);
  }

  dispose(): void {
    this.screen.dispose();
  }
}
