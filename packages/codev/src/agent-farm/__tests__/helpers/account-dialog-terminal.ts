/**
 * A terminal showing Claude Code's account dialog, for Spec 2320's tests: a real screen mirror, a made-up
 * program behind it that moves the mark as Claude Code's dialog does, and a clock the test owns. No
 * process runs. All accounts are invented.
 */

import { SessionScreen } from '../../../terminal/session-screen.js';
import type { AnswerClock, AnswerSession, DialogTerminal } from '../../servers/account-dialog/answer.js';

export const STARTED_AS = 'dana@example.org';
export const LOGGED_IN_AS = 'robin@example.com';
export const DOWN = '\x1b[B';
export const ENTER = '\r';

/** Time that passes only when someone sleeps: what is due runs, then every mirror is brought up to date. */
export class FakeClock implements AnswerClock {
  private t = 1_000_000;
  private queue: Array<{ at: number; run: () => void }> = [];
  readonly terminals: FakeTerminal[] = [];

  now(): number {
    return this.t;
  }

  after(ms: number, run: () => void): void {
    this.queue.push({ at: this.t + ms, run });
  }

  async sleep(ms: number): Promise<void> {
    const until = this.t + ms;
    for (;;) {
      const next = this.queue.filter((one) => one.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.queue.splice(this.queue.indexOf(next), 1);
      this.t = Math.max(this.t, next.at);
      next.run();
    }
    this.t = until;
    for (const terminal of this.terminals) await terminal.gateScreen.read();
  }
}

export type Shown = 'dialog' | 'box' | 'other';

export interface FakeTerminalOptions {
  id?: string;
  label?: string;
  cols?: number;
  rows?: number;
  startedAs?: string;
  loggedInAs?: string;
  /** How long the program takes to draw after a key; null never draws. */
  drawMs?: number | null;
  /** What the Enter on the last choice leads to. */
  afterEnter?: Shown;
}

export class FakeTerminal implements AnswerSession {
  readonly command = 'claude';
  readonly launchArgs: string[] = [];
  readonly cwd = '/srv/fake';
  readonly gateScreen: SessionScreen;
  readonly keys: string[] = [];
  readonly sizesSet: string[] = [];
  readonly id: string;
  inputSeq = 0;
  lastInputAt = 0;
  lastDataAt = 0;
  status: 'running' | 'exited' = 'running';
  diskLogLength: number | null = 4096;
  sizes = { heldByAttach: false };
  info: { cols: number; rows: number; resizeCount: number };
  shown: Shown = 'dialog';
  mark = 0;
  drawMs: number | null;
  /** Called with each key after the program has it; a test changes the world here. */
  onKey: ((key: string, nth: number) => void) | null = null;
  /** The rows drawn instead of the program's own. */
  override: ((rows: string[]) => string[]) | null = null;
  /** What {@link widen} gives: as the real one, or null, or a program that draws nothing. */
  widening: 'draws' | 'refused' | 'silent' = 'draws';
  private readonly own: { cols: number; rows: number };
  private readonly startedAs: string;
  private readonly loggedInAs: string;
  private readonly afterEnter: Shown;
  private readonly label: string;

  constructor(private readonly clock: FakeClock, options: FakeTerminalOptions = {}) {
    this.id = options.id ?? 'term-1';
    this.label = options.label ?? 'main (demo)';
    this.info = { cols: options.cols ?? 120, rows: options.rows ?? 40, resizeCount: 0 };
    this.own = { cols: this.info.cols, rows: this.info.rows };
    this.startedAs = options.startedAs ?? STARTED_AS;
    this.loggedInAs = options.loggedInAs ?? LOGGED_IN_AS;
    this.drawMs = options.drawMs === undefined ? 20 : options.drawMs;
    this.afterEnter = options.afterEnter ?? 'box';
    this.gateScreen = new SessionScreen(this.info.cols, this.info.rows);
    clock.terminals.push(this);
    this.draw();
  }

  get terminal(): DialogTerminal {
    return { id: this.id, label: this.label, session: this };
  }

  write(key: string): boolean {
    this.keys.push(key);
    this.inputSeq++;
    this.lastInputAt = this.clock.now();
    if (this.drawMs !== null) this.clock.after(this.drawMs, () => this.take(key));
    this.onKey?.(key, this.keys.length);
    return true;
  }

  /** Someone else's key, as a window's reaches the session. */
  typed(): void {
    this.inputSeq++;
    this.lastInputAt = this.clock.now();
  }

  async widen(cols: number): ReturnType<AnswerSession['widen']> {
    if (this.widening === 'refused') return null;
    this.resize(cols, this.info.rows);
    const at = this.info.resizeCount;
    if (this.widening === 'draws') this.draw();
    await this.clock.sleep(200);
    let restored = false;
    return {
      drew: this.widening === 'draws',
      stands: () => !restored && this.info.resizeCount === at,
      restore: () => {
        if (restored) return;
        restored = true;
        if (this.info.resizeCount !== at) return;
        this.resize(this.own.cols, this.own.rows);
        this.draw();
      },
    };
  }

  resize(cols: number, rows: number): void {
    this.info = { cols, rows, resizeCount: this.info.resizeCount + 1 };
    this.sizesSet.push(`${cols}x${rows}`);
    this.gateScreen.resize(cols, rows);
  }

  show(shown: Shown, mark = 0): void {
    this.shown = shown;
    this.mark = mark;
    this.draw();
  }

  draw(): void {
    const rows = this.override ? this.override(this.screen()) : this.screen();
    this.lastDataAt = this.clock.now();
    this.gateScreen.feed(`\x1b[H\x1b[2J\x1b[3J${rows.flatMap((row) => this.wrapped(row)).join('\r\n')}${this.shown === 'box' ? '\x1b[2A\x1b[3G' : ''}`);
  }

  private take(key: string): void {
    if (this.shown !== 'dialog') return;
    // As a list that wraps round: a Down past the last choice would land on "Exit Claude Code".
    if (key === DOWN) this.mark = (this.mark + 1) % 4;
    if (key === ENTER) this.shown = this.mark === 3 ? this.afterEnter : 'other';
    this.draw();
  }

  private screen(): string[] {
    const rule = '─'.repeat(this.info.cols);
    if (this.shown === 'other') return ['⏺ Something else is on the screen.', ''];
    if (this.shown === 'box') return ['⏺ All checks passed.', '', rule, '❯ ', rule, '  ? for shortcuts'];
    const choices = [
      'Exit Claude Code',
      'Change login',
      `Copy to ${this.loggedInAs} and continue`,
      `Continue, and don't ask again for ${this.startedAs} → ${this.loggedInAs}`,
    ];
    return [
      '⏺ All checks passed.', '', rule,
      '  This session belongs to another account', '',
      `  Started as    ${this.startedAs}`, `  Logged in as  ${this.loggedInAs}`, '',
      ...choices.map((words, i) => `  ${i === this.mark ? '❯' : ' '} ${words}`),
      '', '', '  enter to confirm · esc to exit', '',
    ];
  }

  /** Word-wrapped under its own indent, as a program that lays out its rows itself draws a narrow terminal. */
  private wrapped(row: string): string[] {
    if (row.length <= this.info.cols) return [row];
    const out: string[] = [];
    let line = row;
    while (line.length > this.info.cols) {
      const at = line.lastIndexOf(' ', this.info.cols);
      if (at <= 4) break;
      out.push(line.slice(0, at));
      line = `    ${line.slice(at + 1)}`;
    }
    return [...out, line];
  }
}
