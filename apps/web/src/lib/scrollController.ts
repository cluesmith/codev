/**
 * ScrollController — unified scroll state management for Terminal.
 *
 * Replaces three competing mechanisms (safeFit, scroll monitor, post-flush
 * setTimeout) with a single state machine using explicit lifecycle phases.
 *
 * Phases:
 *   initial-load   → terminal mounted, no content yet
 *   buffer-replay  → reconnection replaying buffered content
 *   interactive    → user actively working
 *
 * Spec: codev/specs/627-terminal-scroll-management-nee.md
 */
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';

export type Phase = 'initial-load' | 'buffer-replay' | 'interactive';

/**
 * What fits the terminal to its container: the fit addon, or the terminal's own layout, which
 * leaves the grid at the real size in a window that does not hold it (Spec 2202).
 */
export type Fitter = Pick<FitAddon, 'fit'>;

export interface ScrollControllerOptions {
  term: Terminal;
  fitAddon: Fitter;
  getContainer: () => HTMLElement | null;
  debug?: boolean;
}

export class ScrollController {
  private readonly term: Terminal;
  private readonly fitAddon: Fitter;
  private readonly getContainer: () => HTMLElement | null;
  private readonly debug: boolean;

  private _phase: Phase = 'initial-load';
  private _viewportY = 0;
  private _baseY = 0;
  private _wasAtBottom = true;
  private _fitSuppressed = false;
  private _isProgrammaticScroll = false;

  private readonly scrollDisposable: { dispose: () => void };
  private readonly viewportScrollDisposable: { dispose: () => void };

  constructor(opts: ScrollControllerOptions) {
    this.term = opts.term;
    this.fitAddon = opts.fitAddon;
    this.getContainer = opts.getContainer;
    this.debug = opts.debug ?? false;

    this.scrollDisposable = this.term.onScroll(() => this.handleScroll());
    // Issue #2401: xterm moves its buffer for the person's own scroll of its viewport (a wheel, a drag,
    // a touch) with its scroll event suppressed, so onScroll alone never hears it, and the next fit sent
    // them to the end. The viewport's own scroll event says it; xterm's listener runs first, so the
    // buffer already holds the new place. Every terminal has the viewport once opened; a test's stand-in
    // terminal may not, and the browser tests hold that a fit keeps the person's place.
    const viewport = this.term.element?.querySelector('.xterm-viewport') ?? null;
    const onViewportScroll = () => this.handleScroll();
    viewport?.addEventListener('scroll', onViewportScroll, { passive: true });
    this.viewportScrollDisposable = { dispose: () => viewport?.removeEventListener('scroll', onViewportScroll) };
  }

  // --- Public accessors ---

  get phase(): Phase {
    return this._phase;
  }

  get state(): Readonly<{
    phase: Phase;
    viewportY: number;
    baseY: number;
    wasAtBottom: boolean;
    fitSuppressed: boolean;
    isProgrammaticScroll: boolean;
  }> {
    return {
      phase: this._phase,
      viewportY: this._viewportY,
      baseY: this._baseY,
      wasAtBottom: this._wasAtBottom,
      fitSuppressed: this._fitSuppressed,
      isProgrammaticScroll: this._isProgrammaticScroll,
    };
  }

  // --- Phase transitions ---

  beginReplay(): void {
    if (this._phase !== 'initial-load') {
      console.warn('[ScrollController] beginReplay called in phase:', this._phase);
      return;
    }
    this._phase = 'buffer-replay';
    this._fitSuppressed = true;
    this.log('phase', 'initial-load → buffer-replay');
  }

  endReplay(): void {
    if (this._phase !== 'buffer-replay') {
      console.warn('[ScrollController] endReplay called in phase:', this._phase);
      return;
    }
    this._fitSuppressed = false;
    this._phase = 'interactive';
    this._wasAtBottom = true;
    this.log('phase', 'buffer-replay → interactive');

    this.programmaticScroll(() => this.term.scrollToBottom());

    // Trigger a fit now that we're interactive and write is complete
    this.safeFit();
  }

  enterInteractive(): void {
    if (this._phase !== 'initial-load') {
      console.warn('[ScrollController] enterInteractive called in phase:', this._phase);
      return;
    }
    this._phase = 'interactive';
    this.log('phase', 'initial-load → interactive');
  }

  /**
   * Reset the controller back to initial-load phase. Called on reconnection
   * so the replay flow (beginReplay/endReplay) can run again.
   */
  reset(): void {
    this._phase = 'initial-load';
    this._viewportY = 0;
    this._baseY = 0;
    this._wasAtBottom = true;
    this._fitSuppressed = false;
    this._isProgrammaticScroll = false;
    this.log('reset', 'back to initial-load');
  }

  // --- Fit suppression ---

  suppressFit(): void {
    this._fitSuppressed = true;
    this.log('fit', 'suppressed');
  }

  unsuppressFit(): void {
    this._fitSuppressed = false;
    this.log('fit', 'unsuppressed');
  }

  // --- Core operations ---

  /**
   * Scroll-aware fit: preserves viewport scroll position across fit() calls.
   * Phase-aware behavior:
   *   initial-load:   just fit, no scroll preservation
   *   buffer-replay:  skip (fitSuppressed)
   *   interactive:    fit with scroll position save/restore
   */
  safeFit(): void {
    if (this._fitSuppressed) {
      this.log('safeFit', 'skipped (fit suppressed)');
      return;
    }

    if (!this.isContainerVisible()) {
      this.log('safeFit', 'skipped (container not visible)');
      return;
    }

    if (this._phase === 'initial-load') {
      this.fitAddon.fit();
      this.log('safeFit', 'fit (initial-load, no scroll preservation)');
      return;
    }

    // Interactive phase: preserve scroll position
    const hasScrollback = this._baseY > 0 || (this.term.buffer?.active?.baseY ?? 0) > 0;

    if (!hasScrollback) {
      this.fitAddon.fit();
      this.log('safeFit', 'fit (no scrollback)');
      return;
    }

    const wasAtBottom = this._wasAtBottom;
    const restoreY = this._viewportY;

    this.fitAddon.fit();

    if (wasAtBottom) {
      this.programmaticScroll(() => this.term.scrollToBottom());
      this.log('safeFit', 'fit + scrollToBottom (was at bottom)');
    } else {
      // The person's own place, the top (line 0) included (Issue #2401): the controller hears their
      // scrolls of the viewport and ignores those of a hidden box (Issue #560), so a 0 here is where
      // they are, not a reset. That ignoring (isContainerVisible in handleScroll) is now the only thing
      // between a hidden box's reset and this place: keep it.
      this.programmaticScroll(() => this.term.scrollToLine(restoreY));
      this.log('safeFit', `fit + scrollToLine(${restoreY})`);
    }
  }

  scrollToBottom(): void {
    this.programmaticScroll(() => this.term.scrollToBottom());
    this._wasAtBottom = true;
    this.log('scrollToBottom', 'explicit');
  }

  isContainerVisible(): boolean {
    const el = this.getContainer();
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  dispose(): void {
    this.scrollDisposable.dispose();
    this.viewportScrollDisposable.dispose();
    this.log('dispose', 'cleaned up');
  }

  // --- Internal ---

  private handleScroll(): void {
    // During programmatic scrolls: update internal state but don't take
    // corrective action. This ensures state stays fresh after controller-
    // initiated scrolls (e.g., scrollToLine to same position is a no-op
    // in xterm and won't fire onScroll, so we pre-update in programmaticScroll).
    if (this._isProgrammaticScroll) {
      const baseY = this.term.buffer?.active?.baseY ?? 0;
      const viewportY = this.term.buffer?.active?.viewportY ?? 0;
      this._baseY = baseY;
      this._viewportY = viewportY;
      this._wasAtBottom = !baseY || viewportY >= baseY;
      this.log('onScroll', `programmatic update: viewportY=${viewportY} baseY=${baseY}`);
      return;
    }

    // Ignore during non-interactive phases
    if (this._phase !== 'interactive') {
      this.log('onScroll', `ignored (phase: ${this._phase})`);
      return;
    }

    // Ignore when container is hidden (display:none causes viewportY reset)
    if (!this.isContainerVisible()) {
      this.log('onScroll', 'ignored (container not visible)');
      return;
    }

    const baseY = this.term.buffer?.active?.baseY ?? 0;
    const viewportY = this.term.buffer?.active?.viewportY ?? 0;

    this._baseY = baseY;
    this._viewportY = viewportY;
    // "At bottom" when viewportY is at or near baseY. During active output,
    // viewportY can lag baseY by 1-2 lines due to write batching, so use
    // a small tolerance instead of exact equality.
    this._wasAtBottom = !baseY || viewportY >= baseY - 2;

    this.log('onScroll', `viewportY=${viewportY} baseY=${baseY} wasAtBottom=${this._wasAtBottom}`);
  }

  private programmaticScroll(fn: () => void): void {
    this._isProgrammaticScroll = true;
    try {
      fn();
    } finally {
      this._isProgrammaticScroll = false;
    }
  }

  private log(action: string, details: string): void {
    if (this.debug) {
      console.debug(`[ScrollController] ${action}: ${details}`);
    }
  }
}
