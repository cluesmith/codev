/**
 * Experiment 2116, candidate B: local echo (`?typing=b`). EXPERIMENT CODE.
 *
 * Mosh-style: xterm only ever shows what the agent sent. Predicted characters are drawn in an
 * overlay above it, at the cursor plus the predictions still pending, dim and dotted-underlined,
 * with a predicted cursor after them (Claude Code hides the real cursor and draws its own).
 *
 *   predict   a single printable, single-width character typed while the socket is open and the
 *             predictor is not paused
 *   confirm   xterm's buffer holds that character at that cell and the agent's cursor is past it
 *   withdraw  not confirmed within max(3 × RTT, RTT + 500 ms); every later pending prediction
 *             is withdrawn with it (they were placed after it) and prediction pauses
 *   erase     Backspace over a pending prediction removes it
 *   pause     any other key (Enter, Tab, Esc, arrows, control keys, a paste, Backspace over
 *             confirmed text) pauses prediction for 1.5 × RTT + 100 ms; a key typed during the
 *             pause re-arms it, since it is in flight and unpredicted, so the agent's cursor is
 *             not yet where the next prediction would be placed
 *   ignore    focus reports and mouse reports: xterm sends them through the same `onData` as
 *             keys when the program asks (Claude Code enables both), but they are not typing
 *
 * Every prediction is logged with its outcome, for the harness.
 */
import type { IDisposable, Terminal as XTerm } from '@xterm/xterm';

export type Outcome = 'pending' | 'confirmed' | 'withdrawn' | 'erased' | 'disconnected';

export interface PredictionRecord {
  id: number;
  ch: string;
  absY: number;
  x: number;
  buffer: 'normal' | 'alternate';
  typedAt: number;
  paintedAt: number | null;
  settledAt: number | null;
  outcome: Outcome;
  /** For a withdrawn prediction: the character turned up within 3 cells (a jump) or not at all. */
  withdrawnKind?: 'jump' | 'gone';
  /** Withdrawn, then the character appeared at the predicted cell after all (a flicker). */
  lateConfirm?: boolean;
  /** Withdrawn because an earlier prediction was. */
  cascade?: boolean;
}

export interface SkipRecord {
  at: number;
  reason: 'paused' | 'pause-start';
  key: string;
}

const RTT_INITIAL_MS = 1000;
const WATCH_MS = 3000;

function isPredictable(data: string): boolean {
  const chars = Array.from(data);
  if (chars.length !== 1) return false;
  const code = chars[0].codePointAt(0)!;
  if (code < 0x20 || code === 0x7f) return false;
  if (code >= 0x80 && code < 0xa0) return false;
  // Wide characters (CJK, emoji) take two cells; not predicted.
  if (code >= 0x1100) return false;
  return true;
}

/** Focus in/out (`ESC[I`, `ESC[O`) and mouse reports (SGR `ESC[<b;x;yM`, X10 `ESC[M...`). */
const REPORTS = /^(?:\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3})+$/;

export function isReport(data: string): boolean {
  return REPORTS.test(data);
}

function describeKey(data: string): string {
  if (data === '\r') return 'Enter';
  if (data === '\t') return 'Tab';
  if (data === '\x1b') return 'Esc';
  if (data === '\x7f' || data === '\b') return 'Backspace';
  if (data.startsWith('\x1b[') || data.startsWith('\x1bO')) return 'CSI';
  if (data.length === 1 && data.charCodeAt(0) < 0x20) return `Ctrl+${String.fromCharCode(data.charCodeAt(0) + 64)}`;
  if (Array.from(data).length > 1) return `text(${Array.from(data).length})`;
  return 'other';
}

export class LocalEcho {
  readonly log: PredictionRecord[] = [];
  readonly skips: SkipRecord[] = [];
  private pending: PredictionRecord[] = [];
  private watch: PredictionRecord[] = [];
  private rtt = RTT_INITIAL_MS;
  private haveRtt = false;
  private pausedUntil = 0;
  private nextId = 1;
  private readonly layer: HTMLDivElement;
  private readonly cursorEl: HTMLDivElement;
  private readonly spans = new Map<number, HTMLSpanElement>();
  private readonly disposables: IDisposable[] = [];
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly term: XTerm) {
    const screen = term.element?.querySelector('.xterm-screen') as HTMLElement | null;
    this.layer = document.createElement('div');
    this.layer.className = 'typing-echo-layer';
    this.cursorEl = document.createElement('div');
    this.cursorEl.className = 'typing-echo-cursor';
    this.cursorEl.style.display = 'none';
    this.layer.appendChild(this.cursorEl);
    screen?.appendChild(this.layer);
    this.disposables.push(term.onWriteParsed(() => this.check()));
    this.disposables.push(term.onRender(() => this.layout()));
    this.disposables.push(term.onResize(() => this.withdrawAll('disconnected')));
    this.timer = setInterval(() => this.expire(), 50);
  }

  get rttEstimateMs(): number {
    return this.rtt;
  }

  /** Called with each chunk of the person's input, just before it is sent to Tower. */
  onUserData(data: string): void {
    if (isReport(data)) return;
    const now = performance.now();
    if (data === '\x7f' || data === '\b') {
      const last = this.pending.pop();
      if (last) {
        last.outcome = 'erased';
        last.settledAt = now;
        this.removeSpan(last.id);
        this.layout();
        return;
      }
    }
    if (!isPredictable(data)) {
      this.pausedUntil = now + this.rtt * 1.5 + 100;
      this.skips.push({ at: now, reason: 'pause-start', key: describeKey(data) });
      return;
    }
    if (now < this.pausedUntil) {
      this.skips.push({ at: now, reason: 'paused', key: data });
      this.pausedUntil = now + this.rtt * 1.5 + 100;
      return;
    }
    const buf = this.term.buffer.active;
    const prev = this.pending[this.pending.length - 1];
    let absY = prev ? prev.absY : buf.baseY + buf.cursorY;
    let x = prev ? prev.x + 1 : buf.cursorX;
    if (x >= this.term.cols) {
      x = 0;
      absY += 1;
    }
    const rec: PredictionRecord = {
      id: this.nextId++,
      ch: data,
      absY,
      x,
      buffer: buf.type,
      typedAt: now,
      paintedAt: null,
      settledAt: null,
      outcome: 'pending',
    };
    this.pending.push(rec);
    this.log.push(rec);
    const span = document.createElement('span');
    span.className = 'typing-echo-cell';
    span.textContent = data;
    this.spans.set(rec.id, span);
    this.layer.appendChild(span);
    this.layout();
    requestAnimationFrame(() => {
      rec.paintedAt = performance.now();
    });
  }

  /** The socket closed: every pending prediction is withdrawn. */
  onDisconnect(): void {
    this.withdrawAll('disconnected');
  }

  dispose(): void {
    clearInterval(this.timer);
    for (const d of this.disposables) d.dispose();
    this.layer.remove();
  }

  private cellAt(absY: number, x: number): string | undefined {
    return this.term.buffer.active.getLine(absY)?.getCell(x)?.getChars();
  }

  private cursorPast(rec: PredictionRecord): boolean {
    const buf = this.term.buffer.active;
    const cy = buf.baseY + buf.cursorY;
    return cy > rec.absY || (cy === rec.absY && buf.cursorX > rec.x);
  }

  private check(): void {
    const now = performance.now();
    const bufType = this.term.buffer.active.type;
    for (const rec of [...this.pending]) {
      if (rec.buffer !== bufType) continue;
      if (this.cellAt(rec.absY, rec.x) === rec.ch && this.cursorPast(rec)) {
        rec.outcome = 'confirmed';
        rec.settledAt = now;
        const sample = now - rec.typedAt;
        this.rtt = this.haveRtt ? 0.8 * this.rtt + 0.2 * sample : sample;
        this.haveRtt = true;
        this.pending.splice(this.pending.indexOf(rec), 1);
        this.removeSpan(rec.id);
      }
    }
    for (const rec of [...this.watch]) {
      if (rec.buffer === bufType && this.cellAt(rec.absY, rec.x) === rec.ch && this.cursorPast(rec)) {
        rec.lateConfirm = true;
        this.watch.splice(this.watch.indexOf(rec), 1);
      }
    }
    this.layout();
  }

  private expire(): void {
    const now = performance.now();
    const timeout = Math.max(3 * this.rtt, this.rtt + 500);
    const first = this.pending[0];
    if (first && now - first.typedAt > timeout) {
      const [head, ...rest] = this.pending;
      this.withdraw(head, now, false);
      for (const rec of rest) this.withdraw(rec, now, true);
      this.pending = [];
      this.pausedUntil = now + this.rtt * 1.5 + 100;
      this.layout();
    }
    this.watch = this.watch.filter((rec) => now - (rec.settledAt ?? now) < WATCH_MS);
  }

  private withdraw(rec: PredictionRecord, now: number, cascade: boolean): void {
    rec.outcome = 'withdrawn';
    rec.settledAt = now;
    rec.cascade = cascade || undefined;
    let jump = false;
    for (let dx = -3; dx <= 3 && !jump; dx++) {
      if (dx !== 0 && this.cellAt(rec.absY, rec.x + dx) === rec.ch) jump = true;
    }
    rec.withdrawnKind = jump ? 'jump' : 'gone';
    this.removeSpan(rec.id);
    this.watch.push(rec);
  }

  private withdrawAll(outcome: 'disconnected'): void {
    const now = performance.now();
    for (const rec of this.pending) {
      rec.outcome = outcome;
      rec.settledAt = now;
      this.removeSpan(rec.id);
    }
    this.pending = [];
    this.layout();
  }

  private removeSpan(id: number): void {
    this.spans.get(id)?.remove();
    this.spans.delete(id);
  }

  private layout(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cell = (this.term as any)._core?._renderService?.dimensions?.css?.cell as { width: number; height: number } | undefined;
    if (!cell?.width) return;
    const buf = this.term.buffer.active;
    this.layer.style.font = `${this.term.options.fontSize}px ${this.term.options.fontFamily}`;
    this.layer.style.lineHeight = `${cell.height}px`;
    const place = (el: HTMLElement, absY: number, x: number): boolean => {
      const row = absY - buf.viewportY;
      if (row < 0 || row >= this.term.rows || x >= this.term.cols) {
        el.style.display = 'none';
        return false;
      }
      el.style.display = '';
      el.style.left = `${x * cell.width}px`;
      el.style.top = `${row * cell.height}px`;
      el.style.width = `${cell.width}px`;
      el.style.height = `${cell.height}px`;
      return true;
    };
    for (const rec of this.pending) {
      const span = this.spans.get(rec.id);
      if (span) place(span, rec.absY, rec.x);
    }
    const last = this.pending[this.pending.length - 1];
    if (!last) {
      this.cursorEl.style.display = 'none';
      return;
    }
    let cx = last.x + 1;
    let cy = last.absY;
    if (cx >= this.term.cols) {
      cx = 0;
      cy += 1;
    }
    place(this.cursorEl, cy, cx);
  }
}
