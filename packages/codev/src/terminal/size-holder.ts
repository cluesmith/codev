/**
 * Who sets a terminal's size (Spec 2202).
 *
 * A terminal has one PTY and so one size, and several windows may show it at once: dashboard tabs
 * on different screens, a phone, VS Code. Each fits its own space and used to send that size the
 * moment it changed, so the last window to re-fit (often one nobody was looking at) set the size
 * for all, and every other window drew the app wrapped at the wrong width.
 *
 * Now one window holds the size, or none does:
 *
 * - A window takes it when the person uses it: types (`typed`), clicks or focuses it (`focused`),
 *   or asks (`asked`: a button, a command, a REST call). Its size is applied.
 * - When nobody holds it, any window's size report takes it (`unheld`): a window opening, coming
 *   back after a reconnect, or being shown again.
 * - A report from the holder applies (`resized`); a report from any other window is only
 *   recorded as what that window would fit (`wants`).
 * - The holder leaving lets go (`left`); the size stays as it is.
 * - A REST resize that names no window sets the size and leaves nobody holding it (`api`).
 * - `afx attach` takes the size over REST as `attach:<id>`, an id no connected window can have,
 *   on start, window resize and typing. Tower cannot see an attach leave, so it says when it
 *   does (`left`), and a hold it never let go of lapses ten minutes after its last take (`lapsed`).
 *
 * Every window is told the size Tower has and who holds it, and every change is logged once.
 * The size is applied only through {@link SizedSession.resize}, so a resize the process does not
 * take is not believed (Issue #1482): windows are told the real size, not the request.
 *
 * Memory only: a Tower restart forgets holders and windows, and the session keeps its size.
 */

import {
  isTerminalSize,
  type TerminalSizeEvent,
  type TerminalSizePayload,
  type TerminalTakeReason,
  type TerminalViewerKind,
  type TerminalViewerRef,
  type TerminalViewersReport,
} from '@cluesmith/codev-types';
import { viewerLabel } from './viewer-label.js';

/** What the holder needs of a terminal session. */
export interface SizedSession {
  readonly id: string;
  /** The size windows are told: the applied size, or during a repaint nudge the size it restores to. */
  readonly settledSize: { cols: number; rows: number };
  /**
   * The size still requested after a resize that did not land, which the session re-applies when
   * its process is reachable again (#1482); null when no request is outstanding.
   */
  readonly pendingSize: { cols: number; rows: number } | null;
  /** Apply a size; false when the process did not take it (the request stays outstanding). */
  resize(cols: number, rows: number): boolean;
}

/** A change the session made to its size that no window asked for. */
export type SessionGeometryChange = 'adopted' | 'reapplied' | 'restore-failed';

export interface SizeHolderOptions {
  clock?: () => number;
  log?: (line: string) => void;
}

interface Viewer extends TerminalViewerRef {
  wants: { cols: number; rows: number } | null;
  send: (payload: TerminalSizePayload) => void;
}

const TAKE_REASONS: readonly TerminalTakeReason[] = ['focused', 'asked'];

/** How long an `afx attach` hold lasts after its last take, since Tower cannot see it leave. */
export const ATTACH_HOLD_LAPSE_MS = 10 * 60 * 1000;

const ATTACH_VIEWER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `value` is an id `afx attach` may name itself by: 1–64 of `A–Z a–z 0–9 _ -`. */
export function isAttachViewerId(value: unknown): value is string {
  return typeof value === 'string' && ATTACH_VIEWER_ID.test(value);
}

/** Tower's id for an `afx attach` run; the colon keeps it apart from every connected window's. */
function attachHolderId(viewer: string): string {
  return `attach:${viewer}`;
}

/** A take's reason as sent; anything else counts as `asked`. */
export function takeReason(value: unknown): TerminalTakeReason {
  return (TAKE_REASONS as readonly unknown[]).includes(value) ? (value as TerminalTakeReason) : 'asked';
}

export class SizeHolder {
  private readonly viewers = new Map<string, Viewer>();
  private nextViewer = 1;
  private holderId: string | null = null;
  /** The `afx attach` run holding the size, and the timer that lets go of it ({@link ATTACH_HOLD_LAPSE_MS}). */
  private attachHold: { ref: TerminalViewerRef; timer: ReturnType<typeof setTimeout> } | null = null;
  private setBy: { how: TerminalSizeEvent; by: TerminalViewerRef | null };
  private setAt: number;
  private readonly clock: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly session: SizedSession, options: SizeHolderOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.log = options.log ?? ((line) => console.log(line));
    this.setBy = { how: 'spawned', by: null };
    this.setAt = this.clock();
  }

  /**
   * Apply a size through the session. A size the process did not take stays requested and is
   * re-applied later (#1482); it is logged here, since the change line that follows names only
   * the real size, and a requested size that never landed is what makes a divergence visible.
   */
  private apply(cols: number, rows: number): boolean {
    const applied = this.session.resize(cols, rows);
    if (!applied) {
      const real = this.session.settledSize;
      this.log(
        `[terminal-size] ${this.session.id} resize to ${cols}x${rows} dropped (no live process or a dropped write): ` +
          `still ${real.cols}x${real.rows} until it is re-applied`,
      );
    }
    return applied;
  }

  /** Register a window; it is told nothing until {@link sizeFor} or the next change. Returns its id. */
  addViewer(kind: TerminalViewerKind, label: string, send: (payload: TerminalSizePayload) => void): string {
    const id = `v${this.nextViewer++}`;
    this.viewers.set(id, { id, kind, label, wants: null, send });
    return id;
  }

  /** A window closed or disconnected. If it held the size, nobody does now; the size stays. */
  removeViewer(id: string): void {
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    this.viewers.delete(id);
    if (this.holderId === id) {
      this.holderId = null;
      this.record('left', null);
    }
  }

  /**
   * A window's `resize`: the size its own space would fit. Applied when it holds the size or
   * nobody does (it then holds it); otherwise only recorded. False for a size out of bounds.
   */
  report(id: string, cols: unknown, rows: unknown): boolean {
    const viewer = this.validViewer(id, cols, rows, 'resize');
    if (!viewer) return false;
    viewer.wants = { cols: cols as number, rows: rows as number };
    if (this.holderId === null) {
      this.holderId = id;
      this.apply(cols as number, rows as number);
      this.record('unheld', viewer);
    } else if (this.holderId === id) {
      const change = this.change(cols as number, rows as number);
      if (change !== 'none') this.apply(cols as number, rows as number);
      if (change === 'size') this.record('resized', viewer);
    }
    return true;
  }

  /** A window's `take`: it holds the size now, at the size it sent. False for a size out of bounds. */
  take(id: string, cols: unknown, rows: unknown, reason: TerminalTakeReason): boolean {
    const viewer = this.validViewer(id, cols, rows, 'take');
    if (!viewer) return false;
    viewer.wants = { cols: cols as number, rows: rows as number };
    if (this.holderId === id) {
      const change = this.change(cols as number, rows as number);
      if (change === 'none') return true;
      if (change === 'request') {
        this.apply(cols as number, rows as number);
        return true;
      }
    }
    this.holderId = id;
    this.apply(cols as number, rows as number);
    this.record(reason, viewer);
    return true;
  }

  /**
   * The person typed or pasted in a window: it holds the size now, at the size it last reported.
   * A window that has reported none yet holds it at the current size; its first report applies.
   */
  input(id: string): void {
    const viewer = this.viewers.get(id);
    if (!viewer || this.holderId === id) return;
    this.holderId = id;
    if (viewer.wants) this.apply(viewer.wants.cols, viewer.wants.rows);
    this.record('typed', viewer);
  }

  /**
   * A REST resize that names no window: the size is set and nobody holds it. Returns whether the
   * process took it, or `'invalid'` for a size out of bounds (nothing changes).
   */
  apiResize(cols: unknown, rows: unknown): boolean | 'invalid' {
    if (!isTerminalSize(cols, rows)) {
      this.log(`[terminal-size] ${this.session.id} ignored REST resize ${String(cols)}x${String(rows)}: out of range`);
      return 'invalid';
    }
    this.holderId = null;
    const applied = this.apply(cols as number, rows as number);
    this.record('api', null);
    return applied;
  }

  /**
   * `afx attach` took the size (a REST resize naming `viewer`: on start, window resize, typing).
   * It holds the size now, at the size it sent, until it releases it, another window takes it, or
   * {@link ATTACH_HOLD_LAPSE_MS} pass without another take. Returns whether the process took the
   * size, or `'invalid'` for a size out of bounds (nothing changes).
   */
  attachTake(viewer: string, cols: unknown, rows: unknown): boolean | 'invalid' {
    const id = attachHolderId(viewer);
    if (!isTerminalSize(cols, rows)) {
      this.log(`[terminal-size] ${this.session.id} ignored take ${String(cols)}x${String(rows)} from attach (${id}): out of range`);
      return 'invalid';
    }
    const ref: TerminalViewerRef = { id, kind: 'attach', label: viewerLabel('attach', undefined) };
    const holds = this.holderId === id;
    this.armLapse(ref);
    if (holds) {
      const change = this.change(cols as number, rows as number);
      if (change === 'none') return true;
      if (change === 'request') return this.apply(cols as number, rows as number);
    }
    this.holderId = id;
    const applied = this.apply(cols as number, rows as number);
    this.record(holds ? 'resized' : 'asked', ref);
    return applied;
  }

  /** `afx attach` left cleanly. If it held the size, nobody does now; the size stays. */
  release(viewer: string): void {
    if (this.holderId !== attachHolderId(viewer)) return;
    this.holderId = null;
    this.record('left', null);
  }

  /**
   * Whether an `afx attach` holds the size (Spec 2320): someone typed in one, or opened one, within
   * {@link ATTACH_HOLD_LAPSE_MS} and no window has taken the size since. Tower sees no attach's keys.
   */
  get heldByAttach(): boolean {
    return this.attachHold !== null && this.attachHold.ref.id === this.holderId;
  }

  /** The session is gone: no hold lapses after this. */
  dispose(): void {
    this.endAttachHold();
  }

  /** The session changed its own size (Issue #1482's adoption and re-assert, a failed nudge restore). */
  noteGeometry(change: SessionGeometryChange): void {
    if (change === 'restore-failed') {
      // Not an event of its own: the size is not what windows were told, so tell them again.
      this.broadcast();
      return;
    }
    this.record(change, null);
  }

  /** The `size` frame for one window. */
  sizeFor(id: string): TerminalSizePayload {
    const { cols, rows } = this.session.settledSize;
    if (this.holderId === null) return { cols, rows, holder: 'none' };
    if (this.holderId === id) return { cols, rows, holder: 'you' };
    const holder = this.holderRef();
    return holder ? { cols, rows, holder: 'other', by: holder.label } : { cols, rows, holder: 'other' };
  }

  /** `GET /api/terminals/:id/viewers`. */
  viewersReport(): TerminalViewersReport {
    const { cols, rows } = this.session.settledSize;
    const holder = this.holderRef();
    return {
      cols,
      rows,
      holder,
      setBy: this.setBy.by ? { ...this.setBy.by, how: this.setBy.how } : { how: this.setBy.how },
      setAt: new Date(this.setAt).toISOString(),
      viewers: [...this.viewers.values()].map((viewer) => ({
        ...ref(viewer),
        wants: viewer.wants ? { ...viewer.wants } : null,
        holds: viewer.id === this.holderId,
      })),
    };
  }

  private validViewer(id: string, cols: unknown, rows: unknown, what: 'resize' | 'take'): Viewer | null {
    const viewer = this.viewers.get(id);
    if (!viewer) return null;
    if (!isTerminalSize(cols, rows)) {
      this.log(
        `[terminal-size] ${this.session.id} ignored ${what} ${String(cols)}x${String(rows)} from ` +
          `${describe(viewer)}: out of range`,
      );
      return null;
    }
    return viewer;
  }

  /**
   * What the holder's latest size changes. `size`: it is not the size windows are told. `request`:
   * it is, but a request for another size is outstanding (a resize that did not land) and would
   * be re-applied over it later (#1482); applying it replaces that request, nothing changes on the
   * PTY, and no event is recorded. `none`: nothing to do.
   */
  private change(cols: number, rows: number): 'size' | 'request' | 'none' {
    const size = this.session.settledSize;
    if (size.cols !== cols || size.rows !== rows) return 'size';
    const pending = this.session.pendingSize;
    return pending && (pending.cols !== cols || pending.rows !== rows) ? 'request' : 'none';
  }

  /** Who holds the size: a connected window, or an `afx attach` run. */
  private holderRef(): TerminalViewerRef | null {
    if (this.holderId === null) return null;
    const viewer = this.viewers.get(this.holderId);
    if (viewer) return ref(viewer);
    return this.attachHold?.ref.id === this.holderId ? { ...this.attachHold.ref } : null;
  }

  /**
   * (Re)start the lapse of `ref`'s hold; a hold that was another attach run's ends. Every change
   * of holder goes through {@link record}, which ends the hold of a run that no longer holds the
   * size, so when the timer fires `ref` still holds it.
   */
  private armLapse(ref: TerminalViewerRef): void {
    this.endAttachHold();
    const timer = setTimeout(() => {
      this.attachHold = null;
      this.holderId = null;
      this.record('lapsed', null);
    }, ATTACH_HOLD_LAPSE_MS);
    // A hold that lapses is no reason to keep Tower running.
    timer.unref?.();
    this.attachHold = { ref, timer };
  }

  private endAttachHold(): void {
    if (this.attachHold) clearTimeout(this.attachHold.timer);
    this.attachHold = null;
  }

  private record(how: TerminalSizeEvent, by: TerminalViewerRef | null): void {
    // The attach run no longer holds the size (a window took it, or it left): its lapse is moot.
    if (this.attachHold && this.attachHold.ref.id !== this.holderId) this.endAttachHold();
    this.setBy = { how, by: by ? ref(by) : null };
    this.setAt = this.clock();
    const { cols, rows } = this.session.settledSize;
    const holder = this.holderRef();
    this.log(`[terminal-size] ${this.session.id} ${cols}x${rows} holder=${holder ? describe(holder) : 'none'}: ${how}`);
    this.broadcast();
  }

  private broadcast(): void {
    for (const viewer of this.viewers.values()) viewer.send(this.sizeFor(viewer.id));
  }
}

function ref(viewer: TerminalViewerRef): TerminalViewerRef {
  return { id: viewer.id, kind: viewer.kind, label: viewer.label };
}

function describe(viewer: TerminalViewerRef): string {
  return `${viewer.kind} "${viewer.label}" (${viewer.id})`;
}
