/**
 * Persistent bounded headless screen (Spec 1313 render-gate round 2).
 *
 * The render gate answers "is this session's composer a clean, empty prompt?" by
 * inspecting a rendered terminal screen. It originally rebuilt that screen on every
 * check by replaying the WHOLE output ring (`ringBuffer.getAll().join('\n')`) through
 * a throwaway `@xterm/headless` Terminal. That worked only while the ring held the
 * whole cumulative stream — but #1205 capped the ring's incomplete-line `partial` at
 * 2 MiB (`trimPartial` halves it to ~1 MiB), and a claude/codex alt-screen frame is
 * exactly one giant newline-free partial. So once a busy long-lived agent's frame
 * crossed the cap, the gate received a TORN front (missing the alt-screen-enter and the
 * composer marker/rule) and classified `no-region-end`/`no-composer-marker` → held the
 * mail PERMANENTLY. That is the over-ceiling delivery outage, resurrected one layer down.
 *
 * The fix is to stop reconstructing the screen from the (now-capped) ring and instead
 * mirror the session's output into ONE long-lived headless Terminal, fed the same bytes
 * the PTY emits, incrementally, from session birth. A terminal emulator is already a
 * BOUNDED screen model (rows × cols + a little scrollback), so:
 *   - the ring's partial cap is irrelevant — the screen never needs the whole stream,
 *     only the live byte sequence, which it folds into a fixed-size grid;
 *   - the LIVE-path tear is gone — a session mirrored from its first byte always shows the
 *     real current screen (the adopt/reconnect *seed* is a separate bounded case — see below);
 *   - the #1047 unbounded-`partial` OOM risk the old whole-ring render carried is closed
 *     (no multi-hundred-MB string is ever allocated to classify);
 *   - each classify is O(viewport), not O(ring size) — no per-check whole-render cost,
 *     so the cost-aware backstop backoff the whole-render era needed is retired.
 *
 * This wrapper is deliberately gate-agnostic: it only feeds/resizes/reads a screen. The
 * classifier (marker + region + cell scan) lives in `render-gate.ts` and reads the live
 * buffer this hands back via {@link read}. `PtySession` owns one of these and feeds it at
 * its single output chokepoint (`onPtyData`), so on the LIVE path the mirror captures every byte
 * from its first frame. On adopt/reconnect after a Tower restart it is instead seeded from the
 * bounded replay tail (`capRingSeed`, 1 MiB, in `tower-terminals.ts`), so a long-lived alt-screen
 * frame whose coherent start predates that tail can be **born torn** — that classifies not-clean, so
 * the gate HOLDS (fail-safe: mail is delayed, never fused onto a non-empty screen) and self-heals on
 * the agent's next full repaint or a viewer's post-connect resize nudge. This is pre-existing (before
 * round 2 the whole-ring gate classified that same 1 MiB seed) and tracked as a fast-follow, #1361.
 */

// `@xterm/headless` resolves to its CommonJS entry (no `exports` map / `type: module`),
// and its named exports are not statically analyzable, so a native-node ESM
// `import { Terminal }` throws "Named export 'Terminal' not found" under the compiled
// dist (see the identical note in render-gate.ts). Default-import the module object.
// `@xterm/addon-serialize` ships the same way (same repo and release train).
import xtermHeadless from '@xterm/headless';
import type { Terminal as HeadlessTerminal, ITerminalAddon } from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;

/**
 * Scrollback retained by the mirror, now serving two consumers (PIR #1354):
 *
 * - The render gate reads ONLY the current viewport (`viewportY … viewportY + rows`),
 *   never scrollback, and its verdict is identical for any scrollback ≥ rows (asserted
 *   by the production-path tests) — so for the gate this value is a free variable.
 * - {@link SessionScreen.serialize} is the viewer-attach replay payload, and its
 *   scrollback IS the history a reconnecting viewer gets back. 1000 matches the ring
 *   buffer's default line capacity (`ringBufferLines`), so snapshot replay does not
 *   regress history depth versus the raw-ring replay it replaces.
 *
 * Memory: measured ~509 KB per fully-scrolled 200x50 terminal at 1000 lines (~215 KB
 * at the previous 200) — the bounded per-session budget the plan commits to.
 */
export const SCREEN_SCROLLBACK = 1000;

/** xterm's parser state between sequences (`ParserState.GROUND`). */
const PARSER_GROUND = 0;

/** The two ways to clear the screen before a redraw (Issue #2210; {@link SessionScreen.clearSequence}). */
export interface ScreenClear {
  /** Push what the screen shows into the scrollback, then erase: for an app that redraws part. */
  push: string;
  /** Erase only: for an app that redraws its whole screen from the top. */
  erase: string;
}

/** The live-buffer read handle the gate classifies (see {@link SessionScreen.read}). */
export interface ScreenView {
  term: HeadlessTerminal;
  cols: number;
  rows: number;
}

/**
 * Whether the emulated app has hidden the cursor (DECTCEM `CSI ?25 l`), or `undefined`
 * when it cannot be read. `@xterm/headless` 6.0's public `IModes` has no visibility
 * field, so this reads the emulator's own state, the private
 * `_core.coreService.isCursorHidden` (present in 6.0.0). Reading the emulator's state
 * rather than tracking the sequence with a parser hook keeps one source of truth: every
 * reset path (RIS, DECSTR, multi-parameter DECSET) is already handled there. If an
 * upgrade moves the field this returns `undefined` and {@link SessionScreen.serialize} falls
 * back to the addon's output alone; a test pins the field so that shows up in CI.
 */
export function isCursorHidden(term: HeadlessTerminal): boolean | undefined {
  const core = (term as unknown as { _core?: { coreService?: { isCursorHidden?: unknown } } })._core;
  const hidden = core?.coreService?.isCursorHidden;
  return typeof hidden === 'boolean' ? hidden : undefined;
}

export class SessionScreen {
  private readonly term: HeadlessTerminal;
  private readonly serializer: InstanceType<typeof SerializeAddon>;
  private _cols: number;
  private _rows: number;
  // Promise of the most recently issued write's parse completion. `@xterm/headless`
  // parses asynchronously and processes writes FIFO, so awaiting the LATEST write's
  // callback guarantees every earlier write is parsed too — the flush {@link read} needs.
  private pending: Promise<void> = Promise.resolve();
  // Chunk counters backing {@link hasUnparsedOutput}: `feed` numbers each chunk, its parse
  // callback records the number. Equal means the grid shows every byte fed so far.
  private fedSeq = 0;
  private parsedSeq = 0;
  private disposed = false;
  private _seedGeneration = 0;
  private _redrawGeneration = 0;
  // Spec 2414 (R4.4): whether the app has shown the cursor since the last resize that changed the size,
  // whether input reached it before it did, and the last chunk fed before that resize (see
  // {@link drawnSinceResize}).
  private _drawnSinceResize = true;
  private inputBeforeDrawn = false;
  private resizedAfterSeq = 0;
  private readonly scrollback: number;

  /**
   * `scrollback` is the rows kept above the screen, {@link SCREEN_SCROLLBACK} unless a test needs a
   * shorter one (Spec 2136: a reply longer than the scrollback, replayed from a short capture).
   */
  constructor(cols: number, rows: number, scrollback: number = SCREEN_SCROLLBACK) {
    this._cols = cols;
    this._rows = rows;
    this.scrollback = scrollback;
    this.term = new Terminal({ cols, rows, allowProposedApi: true, scrollback });
    this.serializer = new SerializeAddon();
    // The addon's typings bind to the full `@xterm/xterm` Terminal; its runtime touches
    // only the buffer/parser surface the headless build shares (proven by the round-trip
    // suite), so the declared-type gap is bridged explicitly here.
    this.term.loadAddon(this.serializer as unknown as ITerminalAddon);
    // Spec 2136: count what erases or resets the screen, so the live card's turn mark (an xterm
    // marker) is known void after it rather than mistaken for one that scrolled away. Each handler
    // returns false, so xterm's own handling runs exactly as before.
    const erased = (params: (number | number[])[]): boolean => {
      const mode = params[0];
      if (mode === 2 || mode === 3) this._redrawGeneration += 1;
      return false;
    };
    this.term.parser.registerCsiHandler({ final: 'J' }, erased);
    // The selective form (`CSI ? 2 J`, DECSED) erases the screen too. An erase below or above the
    // cursor (`CSI 0 J`, `CSI 1 J`) is not counted: Claude Code draws every frame that way, it clears
    // rows in place without disposing markers, and a frame that then draws different rows under the
    // mark is caught by the held text's overlap rule (R6.4), never spliced.
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'J' }, erased);
    this.term.parser.registerEscHandler({ final: 'c' }, () => {
      this._redrawGeneration += 1;
      return false;
    });
    // Spec 2414 (R4.4): a cursor show (DECTCEM, `CSI ? 25 h`, among any other modes the same DECSET
    // sets) ends each frame Codex draws, so one parsed from output fed after a resize is the app's
    // first frame at the new size. Chunks are parsed in order and each one's parse callback runs
    // before the next is parsed, so while chunk N is parsed `parsedSeq` is N - 1: a show in a chunk
    // fed before the resize, parsed after it, is not counted.
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, params => {
      if (params.includes(25) && this.parsedSeq >= this.resizedAfterSeq && !this.inputBeforeDrawn) this._drawnSinceResize = true;
      return false;
    });
  }

  /**
   * Fold one chunk of PTY output into the screen. Called at the session's single output
   * chokepoint for EVERY byte (live output and the reconnect-replay seed alike), so the
   * mirror stays a faithful copy of what the real terminal shows. Cheap: a terminal
   * emulator parse of the delta, not a whole-history re-render. A no-op after
   * {@link dispose} — a late PTY frame arriving during teardown must not touch a freed term.
   */
  feed(data: string): void {
    if (this.disposed) return;
    // Number every chunk and record the number its parse callback completes, so a synchronous
    // caller can tell whether the grid is CURRENT (Issue #1664, CMAP round 2 — codex). xterm
    // parses asynchronously and FIFO, so `parsedSeq !== fedSeq` means bytes have been fed that
    // the grid does not show yet — and a composer redraw hiding in them is invisible to
    // {@link peek}.
    const seq = ++this.fedSeq;
    this.pending = new Promise<void>((resolve) =>
      this.term.write(data, () => {
        this.parsedSeq = seq;
        resolve();
      }),
    );
  }

  /** Have bytes been fed that the grid has not parsed yet? See {@link feed} and {@link peek}. */
  get hasUnparsedOutput(): boolean {
    return this.parsedSeq !== this.fedSeq;
  }

  /**
   * Resize the mirror to match the live session (Spec 1313: the gate renders at the
   * session's geometry so wrapping reconstructs identically). Kept in lockstep with
   * `PtySession.resize`. A no-op after {@link dispose}.
   */
  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    if (cols !== this._cols || rows !== this._rows) {
      this._redrawGeneration += 1;
      this._drawnSinceResize = false;
      this.inputBeforeDrawn = false;
      this.resizedAfterSeq = this.fedSeq;
    }
    this._cols = cols;
    this._rows = rows;
    this.term.resize(cols, rows);
  }

  /**
   * Flush the parser and hand back the live buffer for the gate to read SYNCHRONOUSLY.
   *
   * `await this.pending` drains every byte fed up to this call into the grid, so the returned
   * buffer reflects AT LEAST the output counted by `ringBuffer.bytesWritten` at the moment the
   * caller sampled its change-token (xterm parses writes FIFO but may run ahead into later queued
   * writes, so the buffer can reflect *more* — never less). The caller MUST read the returned
   * buffer with no intervening `await` (the classifier is synchronous), so no `feed` can
   * interleave the read.
   *
   * Issue #1664 retired the `bytesWritten` re-check this note used to point at — the delivery
   * path no longer holds on whole-screen output, because a working agent always has some. What
   * covers output landing after the flush is now {@link peek}, which refuses to answer at all
   * while any fed byte is still unparsed.
   *
   * After {@link dispose} the term is freed and its parse callback may never fire, so this returns
   * the current view WITHOUT awaiting `pending` — a disposed screen has no coherent frame, the
   * classifier finds no marker → fail-safe hold, and `PtySession.cleanup` nulls `gateScreen` so the
   * wiring already holds before a read() can reach a disposed mirror in practice.
   */
  async read(): Promise<ScreenView> {
    if (this.disposed) return { term: this.term, cols: this._cols, rows: this._rows };
    await this.pending;
    return { term: this.term, cols: this._cols, rows: this._rows };
  }

  /**
   * The live buffer WITHOUT flushing the parser (Issue #1664) — the synchronous counterpart of
   * {@link read}, for a caller that cannot await.
   *
   * The delivery path's in-lock precheck runs inside the per-terminal submission lock,
   * immediately before the first byte, and is synchronous by contract; it re-reads the composer
   * region there to confirm the screen it measured is still the screen it is about to write
   * onto. Awaiting a parse callback in that position is not available to it.
   *
   * `null` when the grid is not CURRENT — any byte fed but not yet parsed, or a disposed mirror
   * (CMAP round 2 — codex). Without that, this would hand back a grid missing exactly the
   * composer redraw the caller is checking for: output arriving after the stable sample and
   * immediately before the in-lock precheck is queued for parsing, absent from the buffer, and
   * the fingerprint would compare EQUAL and permit the write — the corruption race #1521 is
   * about, which the retired `bytesWritten` comparison used to catch. Refusing to answer is the
   * fail-safe direction: every caller treats `null` as "the composer moved" and holds, and the
   * hold is self-clearing on the next pass a parse-turn later.
   *
   * This is why `peek()` is not simply "read without awaiting": a synchronous caller cannot
   * flush, so the only honest answers are a coherent frame or none.
   */
  peek(): ScreenView | null {
    if (this.disposed || this.hasUnparsedOutput) return null;
    return { term: this.term, cols: this._cols, rows: this._rows };
  }

  /**
   * Serialize the current screen state (both buffers, colors/attrs, cursor, alt-screen
   * mode, plus up to {@link SCREEN_SCROLLBACK} lines of history) back into a terminal
   * byte stream a client can replay — the O(screen) viewer-attach payload (PIR #1354).
   *
   * SYNCHRONOUS by design: it reads whatever is parsed into the grid right now.
   * Callers wanting a coherent frame must flush first ({@link read}) and must call this
   * with no intervening `await` afterward — the same no-interleave discipline the render
   * gate's classifier relies on. `PtySession.replaySnapshot` owns that protocol.
   *
   * Throws whatever the addon throws; the caller maps failures to the raw-replay
   * fallback. After {@link dispose} the term is freed — return '' rather than touching it
   * (callers treat an empty snapshot for a non-empty session as a fallback signal).
   */
  serialize(): string {
    if (this.disposed) return '';
    const snapshot = this.serializer.serialize({ scrollback: this.scrollback });
    // An empty addon payload is `PtySession.replaySnapshot`'s `empty-snapshot` desync
    // canary: pass it through untouched so the raw-ring fallback (which carries the real
    // DECTCEM bytes) still fires and logs.
    if (!snapshot) return snapshot;
    // `@xterm/addon-serialize` writes the terminal modes but not cursor visibility
    // (DECTCEM), so without this a viewer attach re-showed a cursor the app had hidden,
    // wherever it was parked (Issue #1917, Spec 1658 M2: under ConPTY that is the end of
    // the last row, a second cursor beside claude's drawn one). Stated explicitly in both
    // directions so a client terminal reused across a reconnect cannot keep a stale state.
    // DECTCEM does not move the cursor, so it is safe after the addon's position restore.
    const hidden = this.cursorHidden;
    if (hidden === undefined) return snapshot;
    return snapshot + (hidden ? '\x1b[?25l' : '\x1b[?25h');
  }

  /** {@link isCursorHidden} for this screen; `undefined` too once disposed. */
  get cursorHidden(): boolean | undefined {
    return this.disposed ? undefined : isCursorHidden(this.term);
  }

  /**
   * Which buffer the emulated app is currently in. 'alternate' identifies the
   * full-screen-TUI case whose delta resume is unservable from the line-based ring
   * (`RingBuffer.getSince` returns [] for a caught-up client), so the attach path
   * routes it to {@link serialize} instead. Read without flushing: worst case the
   * routing decision lags the last few unparsed bytes, and both routes remain correct
   * (the raw path keeps its client-nudge recovery).
   */
  get bufferType(): 'normal' | 'alternate' {
    return this.term.buffer.active.type;
  }

  /**
   * How many times this mirror has been seeded from a replay (Spec 2136, R6.2): advanced by
   * `PtySession.attachShellper` whenever it feeds a reconnect's replay into the mirror. A seed can
   * leave the mirror torn (#1361), so the live card's turn mark, which remembers the generation it was
   * set in, is void once this moves.
   */
  get seedGeneration(): number {
    return this._seedGeneration;
  }

  /** Record that a replay was just fed in as a seed (see {@link seedGeneration}). */
  markSeeded(): void {
    this._seedGeneration += 1;
  }

  /**
   * How many times the screen has been erased whole (`CSI 2 J`, `CSI 3 J`), reset (`ESC c`) or resized
   * (Spec 2136, R6.4): each redraws or reflows what the app drew, and erasing the scrollback disposes
   * the markers in it. The live card's turn mark is void once this moves, so a marker gone this way is
   * never read as one that scrolled off the top of the scrollback.
   */
  get redrawGeneration(): number {
    return this._redrawGeneration;
  }

  /**
   * Whether the app has drawn a frame since the last {@link resize} that changed the size (Spec 2414,
   * R4.4): it has shown the cursor (`CSI ? 25 h`) in output fed after that resize, and no input reached
   * it before ({@link noteInput}). True until a resize changes the size; a resize to the same size leaves
   * it as it was. Codex draws nothing for seconds after a resize, and until it draws, the mirror shows
   * its old frame re-wrapped, not what its box holds. Not "any output since": Codex writes terminal
   * queries and window titles outside its frames.
   *
   * Input given in that quiet keeps it false until the next resize: Codex draws its resize first and
   * input it held after (the `edges` capture: its first frame drew the box empty, a paste written 0.8 s
   * before it drawn 2 ms later), and how many frames it takes to draw all of it is not known.
   */
  get drawnSinceResize(): boolean {
    return this._drawnSinceResize;
  }

  /**
   * Input reached the app (Spec 2414, R4.4): `PtySession.write`, for a person's keys, a line, a key from
   * the view and a message alike, but not a terminal's replies to the app's queries. Before the app has
   * drawn since the last resize, it says no frame from then on counts as drawn (see
   * {@link drawnSinceResize}).
   */
  noteInput(): void {
    if (!this._drawnSinceResize) this.inputBeforeDrawn = true;
  }

  /** Whether {@link dispose} has run: the terminal is freed and its markers with it. */
  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * The bytes that clear the screen so the app's next drawing lands on nothing old (Issue #2210), in
   * two forms: `push` moves what the screen shows up into the scrollback first, so an app that
   * redraws only part of its screen does not take the rest with it; `erase` only erases, for an app
   * that redraws its whole screen and would leave a copy of it in the scrollback. An alternate
   * screen has no scrollback: both erase. The cursor stays where the app left it, since an app that
   * draws in place moves from there. They are valid only until the app's next byte.
   *
   * `null` where writing them could break what the app is in the middle of, so the caller goes
   * without: output not parsed yet, part of an escape sequence, a scrolling region or origin mode.
   * The parser's and the region's state have no public API; a test pins the fields.
   */
  clearSequence(): ScreenClear | null {
    if (this.disposed || this.hasUnparsedOutput) return null;
    const core = (this.term as unknown as {
      _core?: {
        _inputHandler?: { _parser?: { currentState?: unknown } };
        _bufferService?: { buffer?: { scrollTop?: unknown; scrollBottom?: unknown } };
      };
    })._core;
    const region = core?._bufferService?.buffer;
    if (core?._inputHandler?._parser?.currentState !== PARSER_GROUND) return null;
    if (region?.scrollTop !== 0 || region.scrollBottom !== this._rows - 1 || this.term.modes.originMode) return null;
    const buffer = this.term.buffer.active;
    if (buffer.type === 'alternate') return { push: '\x1b[2J', erase: '\x1b[2J' };
    let shown = this._rows;
    while (shown > 0 && !buffer.getLine(buffer.baseY + shown - 1)?.translateToString(true)) shown -= 1;
    // One empty row more than it shows: growing a terminal by a row (a redraw's restore) can take
    // the newest row of the scrollback back onto the screen.
    const away = `\x1b[${this._rows};1H${'\n'.repeat(shown > 0 ? shown + 1 : 0)}`;
    const erase = `\x1b[2J\x1b[${buffer.cursorY + 1};${buffer.cursorX + 1}H`;
    return { push: away + erase, erase };
  }

  /** Current mirror geometry (matches the live session). */
  get cols(): number {
    return this._cols;
  }
  get rows(): number {
    return this._rows;
  }

  /** Release the headless Terminal. Idempotent; feeds/resizes/reads after it are no-ops. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.term.dispose();
    // Settle `pending` so a read() that samples it after dispose resolves immediately rather than
    // awaiting a parse callback the freed term may never fire — otherwise an in-flight classify (and,
    // via the drainer's `ticking` flag, the backstop) could wedge (Claude round-2 CMAP). Belt-and-
    // suspenders with read()'s disposed early-return; not reachable on the pinned @xterm/headless.
    this.pending = Promise.resolve();
  }
}
