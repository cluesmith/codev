/**
 * Render-empty gate (Spec 1313, Phase 2) — the sole authority that answers
 * "is this screen a clean, empty prompt?".
 *
 * A message body is only ever written to a prompt this gate proves empty, so
 * corruption is eliminated by construction: a message can never fuse with a
 * draft because it is never delivered while one exists. The classifier is a direct
 * port of the G-lite classifier validated against the real claude/codex TUIs in
 * spike 1265 (`codev/spikes/1265-poc/exp-g2-glite-prod-path.mjs`).
 *
 * WHAT it reads (Spec 1313 render-gate round 2 — capped-ring reconciliation): the gate
 * classifies a rendered terminal SCREEN via the sync core {@link classifyBuffer}. In
 * PRODUCTION that screen is the session's persistent bounded mirror (`SessionScreen`,
 * terminal layer): one long-lived `@xterm/headless` Terminal fed the session's output
 * incrementally — from birth on the live path — whose current viewport IS the live screen. The gate originally
 * REBUILT the screen every check by replaying the whole output ring
 * (`ringBuffer.getAll().join('\n')`) through a throwaway Terminal — but #1205 capped the ring's
 * newline-free `partial` at 2 MiB (`trimPartial` halves to ~1 MiB), and a claude/codex
 * alt-screen frame (`\x1b[?1049h`) is exactly one giant newline-free partial. So once a busy
 * long-lived agent's frame crossed the cap, the gate was handed a TORN front — dropping the
 * composer marker (→ false `no-composer-marker`) or the composer's lower rule (→ the region
 * spills into status chrome → false `user-text`) — and held its mail PERMANENTLY. That is the
 * over-ceiling delivery outage the whole-ring render was meant to eliminate, resurrected one
 * layer down for exactly the busiest agents. A bounded terminal mirror needs only the live byte
 * stream, not the whole ring, so the cap is irrelevant, the live-ring tear is gone, each classify is
 * O(viewport) rather than O(ring size), and the whole-render era's unbounded-`partial` OOM risk
 * (#1047: one classify allocating a multi-hundred-MB string) is closed. The whole-ring
 * {@link classifyScreen} entry survives for the fixture suite and any transient one-shot
 * classify; it shares the SAME classifier core, so the two paths can never diverge.
 *
 * Caveat — adopt/reconnect seed: after a Tower restart the mirror is seeded from a bounded replay
 * tail (`capRingSeed`, 1 MiB), not the live-from-birth stream, so a long-lived alt-screen frame can
 * be born torn on adopt. That classifies not-clean → the gate HOLDS (fail-safe, never a misdelivery)
 * and self-heals on the next repaint/viewer nudge. Pre-existing (the pre-round-2 whole-ring gate saw
 * the same capped seed), not a round-2 regression; tracked as #1361.
 *
 * Classifier (fail-toward-not-clean): CLEAN requires
 *   (a) a recognized composer marker on the screen (claude's includes its ASCII-fallback `>`,
 *       #1920) — a text match, plus whatever further
 *       positive evidence the profile demands that the row is the LIVE composer and not
 *       just a row the app prefixes alike (agy anchors on the cursor row and the marker's
 *       own colour and weight; see `markerRequiresCursorRow` / `markerFg`), AND
 *   (b) a positively-bounded composer region (a rule/status line BELOW the
 *       marker — never a scan to the screen bottom), AND
 *   (c) zero normal-intensity (non-dim), non-whitespace, non-chrome cells in that
 *       region — with one measured exemption: claude's suggested-command *ghost* cursor
 *       cell (an inverse, non-dim char at the cursor followed by a non-empty dim run), which
 *       is composer chrome, not typed text (see `isGhostCursorCell`).
 * The placeholder-vs-user-text distinction is an SGR attribute — both TUIs
 * render rotating placeholder/hint text DIM while typed text is normal-intensity
 * (measured, spike g2) — so no placeholder allowlist is needed. Anything
 * unrecognized (no marker, no region boundary, a menu, a picker, a draft, a
 * wrapper/boot screen, or a mirror that has not yet repainted a coherent frame) → NOT clean →
 * the message stays held. There is no force path.
 *
 * Cost (spike g2, @xterm/headless 6.0.0): classifying a rendered viewport is sub-millisecond
 * (bounded rows × cols, independent of history); the mirror pays a normal terminal-emulator
 * parse per output chunk — the cost any emulator pays for the byte stream — amortised across
 * the session instead of spent in a per-check whole-history burst.
 */

// `@xterm/headless` resolves to its CommonJS entry (no `exports` map, no
// `type: module`), and its named exports are not statically analyzable, so a
// native-node ESM `import { Terminal }` throws "Named export 'Terminal' not
// found" when the compiled dist runs under node (production; masked under vitest
// by vite's CJS interop). Default-import the module object — the codebase's
// convention for CJS deps (cf. `import Database from 'better-sqlite3'`).
import xtermHeadless from '@xterm/headless';
// Type-only: erased at compile time, so it adds no runtime import (the named
// runtime binding is unavailable — see above); the .d.ts still provides the type.
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import { dialogGateDetail, firstRunGateDetail, type RecognisedScreenDetail } from '@cluesmith/codev-sdk/hold-verdict';
import { isCursorHidden } from '../../terminal/session-screen.js';
import {
  panelOn,
  readAccountConfirm,
  readAccountDialog,
  recognizeDialog,
  recognizeFirstRunScreen,
  type AccountConfirmReading,
  type AccountDialogReading,
} from './first-run-screens.js';

const { Terminal } = xtermHeadless;

// Buffer cell/line types derived from the public Terminal type rather than imported by
// name: `@xterm/headless`'s `IBufferCell`/`IBufferLine` are declared without `export`
// inside its ambient module, so a named `import type` is not guaranteed to resolve —
// deriving via the exported `Terminal` surface is import-stable.
type BufferCell = ReturnType<HeadlessTerminal['buffer']['active']['getNullCell']>;
type BufferLine = NonNullable<ReturnType<HeadlessTerminal['buffer']['active']['getLine']>>;

/**
 * A one-shot replay-string snapshot for the TRANSIENT {@link classifyScreen} path.
 * `replay` is a rendered byte stream (e.g. a `ringBuffer.getAll().join('\n')` or a test
 * fixture); `cols`/`rows` size the throwaway headless terminal to match the captured
 * session so wrapping reconstructs identically. Production no longer builds this from the
 * (capped) ring — it reads the session's persistent {@link SessionScreen} mirror instead
 * (see the module header); this shape survives for the fixture suite and any transient
 * one-shot classify.
 */
export interface RingSnapshot {
  replay: string;
  cols: number;
  rows: number;
}

/**
 * One foreground colour a profile accepts: a palette index (`ESC[38;5;Nm` and the 16-colour
 * SGRs) or a 24-bit RGB value (`ESC[38;2;R;G;Bm`). An app may change between the two across
 * versions — agy drew its composer in palette colours on 1.1.x and in 24-bit colour on 1.5.x
 * (Issue #2015) — so a profile lists every measured entry rather than a single value.
 *
 * `notBold` additionally rejects a cell rendered bold. It exists for one measured case: on agy
 * 1.5.x the composer glyph and the transcript echo of a submitted turn are the SAME RGB colour,
 * and only the echo is bold (see `AGY_PROFILE`).
 */
export type FgColor =
  | { palette: number; notBold?: boolean }
  | { rgb: readonly [number, number, number]; notBold?: boolean };

/**
 * A per-app classifier profile (instances + `resolveProfile` live in
 * `gate-profiles.ts`). Marker + region bounds are per-app data by design
 * (spike constraint 9): a TUI layout change is a profile drift, never a silent
 * misdelivery — an unmatched marker defaults to NOT clean.
 */
export interface GateProfile {
  /** App identity this profile classifies (e.g. 'claude', 'codex'). */
  app: string;
  /** Matches the composer prompt marker at the START of the input row. */
  markerPattern: RegExp;
  /**
   * A line matching any of these ENDS the composer region (the rule/status lines
   * rendered directly below the input). Scanning stops there so status chrome
   * below the composer is never counted as user text.
   */
  regionEndPatterns: RegExp[];
  /**
   * Optional per-app marker anchor: when true, the marker row must ALSO be the row
   * holding the buffer cursor. `markerPattern` alone is a text test, and a text test
   * cannot tell a composer from any other row an app happens to prefix the same way —
   * agy's `> ` matches its slash-menu selection cursor and its per-turn transcript echo
   * as readily as its composer (measured, #1474). The cursor is the one signal only the
   * live input row carries, so this converts "a row that looks like a prompt" into "the
   * row the user would actually type into". Fail-safe: an app whose cursor is parked
   * elsewhere yields NO marker ⇒ `no-composer-marker` ⇒ hold. Left unset, the marker is
   * the text match alone (claude/codex behavior is unchanged).
   */
  markerRequiresCursorRow?: boolean;
  /**
   * Optional per-app marker anchor: the foreground colours the marker GLYPH cell may render
   * in — it must match at least one entry. The colour-attribute analogue of
   * {@link markerRequiresCursorRow}, and the signal that separates agy's composer marker from
   * its transcript echo of a submitted turn (#1474, #2015; the measured entries and what each
   * separates are on `AGY_PROFILE`). Left unset, the marker cell's colour is not examined.
   */
  markerFg?: readonly FgColor[];
  /**
   * Does this app ACCEPT input while a turn is running, and queue it for the next one
   * (Issue #1664)?
   *
   * This is the capability the composer-stability gate rests on. When true, a message written
   * onto an empty composer mid-turn is safe: the TUI takes the bytes, shows them as queued, and
   * submits them when the turn ends — so the delivery path may write as soon as the COMPOSER
   * REGION has held still, and the recipient's own output is not a reason to wait. When false or
   * unset, the delivery path keeps the original whole-screen output settle (Issue #1573): an app
   * that DROPS input arriving mid-turn must only ever be written to while it is quiet, and
   * inheriting a capability by default is how a silently-lossy app would be created.
   *
   * MEASURED PER APP, never assumed — the acceptance harness
   * (`scripts/bugfix-1664-streaming-delivery-harness.mts --scenario streaming`) drives a live TUI
   * through the production delivery path and reports whether mid-turn deliveries land intact and
   * are submitted. Evidence lives in `codev/evidence/1664-streaming-delivery/`.
   */
  queuesInputMidTurn?: boolean;
  /**
   * Does this app echo a command above the panel it opens, so that the echo, bounded by the panel's
   * top rule, is located as a composer holding that command (Issue #2310)? When true, text in a located
   * composer is `user-text` only where {@link isTypedText} says it was typed there; else there is no
   * composer on screen. Measured per app: left unset, every such text is `user-text`.
   */
  echoesAbovePanels?: boolean;
  /**
   * Optional per-app placeholder signal: foreground colours whose cells are treated as
   * placeholder/hint chrome (ignored), NOT user text. This is the color-attribute analogue
   * of the universal dim-placeholder skip. claude/codex de-emphasize their placeholder with
   * SGR-dim (handled universally); agy instead renders its idle mode-hint in gray at normal
   * intensity while user-typed text is default-fg — measured, Spec 1313 Phase 3 and #2015 —
   * so agy lists its gray here. Left unset, only the dim rule applies (claude/codex behavior
   * is unchanged).
   */
  placeholderFg?: readonly FgColor[];
}

/** The gate's verdict. `reason` is the mailbox why-held reason when not clean. */
export interface GateVerdict {
  clean: boolean;
  /** Present only when not clean — the busy-line hold reason. */
  reason?: 'busy';
  /**
   * Internal classification detail (telemetry/debugging only — NOT a delivery
   * reason). `no-composer-marker` = wrapper/boot/picker/unknown screen (or a torn
   * replay that dropped the marker), or an open panel, also one under the echo of the
   * command that opened it ({@link isTypedText}); `no-region-end` = a marker with no rule/status
   * line beneath it to bound the composer (a partial/mid-repaint frame) — held
   * rather than scanning into status chrome; `user-text` = a draft or menu occupies
   * the composer; `empty` = clean.
   *
   * Spec 2104 (F1, #2047): on a not-clean screen of an app whose first-run screens are
   * recognized (Claude Code), a screen positively identified as its folder-trust question,
   * onboarding, bypass-permissions warning or sign-in replaces the detail with that screen's,
   * so the hold names what the person has to answer. Issue #2146 adds its dialogs that wait for
   * a choice (`dialog:account`, `dialog`): {@link RecognisedScreenDetail}.
   */
  detail: 'no-composer-marker' | 'no-region-end' | 'user-text' | 'empty' | RecognisedScreenDetail;
  /**
   * Issue #2427: with `user-text`, the input box's text ({@link inputBoxText}), so the delivery path
   * can tell a line that starts with a message Tower itself delivered from a person's draft. Held in
   * memory for that one comparison; never logged or stored.
   */
  inputBoxText?: string;
}

/**
 * Box-drawing / prompt chrome that is never "user text". The composer marker
 * glyphs (❯ ›) live here too; the marker cell is additionally skipped by
 * position so a profile whose marker is not listed still never self-trips.
 */
const IGNORE_CHARS = new Set(['❯', '›', '│', '▌', '─', '━', '╌', '┄', '╭', '╰', '┌', '└', '']);

/** All-whitespace (incl. NBSP and other Unicode spaces) → ignorable. */
const WHITESPACE = /^\s+$/u;

/** Rendered viewport lines, right-trimmed — the same extraction the spike asserts on. */
export function screenLines(term: HeadlessTerminal, rows: number): string[] {
  const buf = term.buffer.active;
  const top = buf.viewportY;
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) {
    const line = buf.getLine(top + i);
    lines.push(line ? line.translateToString(true).trimEnd() : '');
  }
  return lines;
}

/**
 * Every line the mirror still holds — scrollback AND viewport — right-trimmed (Issue #1573).
 *
 * The gate itself deliberately reads only the viewport ({@link screenLines}): a composer lives
 * at the bottom of the screen, and history is noise for classifying it. Echo verification wants
 * the opposite reach. A long message pushes its own header off the top while it is still being
 * typed, so the only place the header survives is scrollback — measured with a 300-line send,
 * where the header sat at buffer line 6 under a viewport starting at 209.
 *
 * Bounded by the mirror's own `SCREEN_SCROLLBACK` (1000 lines), and read once per delivery
 * rather than per gate check, so the O(history) scan is not on any hot path.
 */
export function bufferLines(term: HeadlessTerminal): string[] {
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    const line = buf.getLine(i);
    lines.push(line ? line.translateToString(true).trimEnd() : '');
  }
  return lines;
}

/**
 * Last row index that is the profile's composer marker, or -1 when no row qualifies.
 *
 * The text match (`markerPattern`) is the necessary condition; a profile may demand
 * further POSITIVE evidence that the row is the live composer and not merely a row the
 * app prefixes the same way (`markerRequiresCursorRow`, `markerFg` — both measured
 * per app, see their docs on {@link GateProfile}). Last-match-wins is retained: with the
 * anchors applied, the qualifying rows are the composer, and the lowest one is it.
 *
 * Why the anchors exist (#1474): agy's marker is `> `, which its slash-menu selection
 * cursor and its per-turn transcript echo also render — and the menu's item rows sit BELOW
 * the composer, so text-only last-match-wins bounded the wrong region on real screens.
 * Requiring the cursor row (and the marker's own color) makes the composer the only row
 * that can qualify. A row that fails the anchors is simply not a marker, so an app that
 * drifts fails toward `no-composer-marker` ⇒ hold, never toward a false clean.
 *
 * `cursorRow` is viewport-relative, matching `lines`' indexing from `viewportY` (the same
 * convention {@link isGhostCursorCell} uses) — the caller converts it from xterm's
 * baseY-relative `cursorY`.
 */
function findMarkerRow(
  lines: string[],
  profile: GateProfile,
  buf: HeadlessTerminal['buffer']['active'],
  top: number,
  cursorRow: number,
  cell: BufferCell,
): number {
  let markerRow = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!profile.markerPattern.test(lines[i])) continue;
    if (profile.markerRequiresCursorRow && i !== cursorRow) continue;
    if (profile.markerFg !== undefined) {
      const line = buf.getLine(top + i);
      if (!line) continue;
      line.getCell(0, cell);
      if (!fgMatches(cell, profile.markerFg)) continue;
    }
    markerRow = i;
  }
  return markerRow;
}

/** Whether a cell's foreground (and, where an entry demands it, its weight) matches any entry. */
function fgMatches(cell: BufferCell, accepted: readonly FgColor[]): boolean {
  return accepted.some((c) => {
    if (c.notBold && cell.isBold()) return false;
    if ('palette' in c) return cell.isFgPalette() && cell.getFgColor() === c.palette;
    const [r, g, b] = c.rgb;
    return cell.isFgRGB() && cell.getFgColor() === ((r << 16) | (g << 8) | b);
  });
}

/**
 * First region-ending row after the marker (the rule/status line beneath the
 * composer), or -1 when none is found. -1 means the composer has no proven lower
 * bound (a partial/mid-repaint frame, or a torn replay) — the caller MUST hold, not
 * scan to the screen bottom: scanning further counts status chrome below the
 * composer as user text (the old bug) OR, if that chrome renders empty/dim, returns
 * a false CLEAN. A missing boundary is indeterminate, and indeterminate is not-clean.
 */
function findRegionEnd(lines: string[], markerRow: number, endPatterns: RegExp[]): number {
  for (let i = markerRow + 1; i < lines.length; i++) {
    if (endPatterns.some((p) => p.test(lines[i]))) return i;
  }
  return -1;
}

/**
 * Ghost-suggestion cursor cell (Spec 1313 render-gate hardening — false-`busy` on an idle
 * claude composer). When claude's own last reply mentioned a runnable command it paints
 * that command into the otherwise-empty composer as a *suggested-command ghost*, and the
 * ghost's first character doubles as the software block cursor: it is rendered SGR-7
 * INVERSE at normal intensity while the rest of the ghost is SGR-2 dim
 * (`❯ ␛[7m a ␛[27m␛[2mfx cleanup …␛[22m`, measured live — captured as
 * `claude-ghost-suggestion-empty.replay.bin`). The universal dim rule already skips the
 * ghost body, but the lone inverse cursor cell was counted as user text → the composer
 * classified `user-text`/`busy` FOREVER while genuinely empty, so mail to an idle
 * (unattended) agent was never delivered (fail-safe becomes fail-forever for an idle
 * recipient — the exact agent `afx send` exists to wake).
 *
 * This exempts exactly that cell: the cell at the headless buffer's cursor position,
 * rendered inverse at normal intensity, whose following run on the same row is dim or
 * empty (the measured ghost tail). It is deliberately NARROW — NOT the blanket inverse
 * skip the finding warns against — and does not false-clean a real draft:
 *   - measured, claude renders the block cursor inverse only on the trailing WHITESPACE
 *     past a real draft (already skipped as whitespace) and never inverse-renders typed
 *     characters, so a real draft's typed cells are non-inverse and still counted;
 *   - an inverse *selection* over real multi-char text fails the dim-tail test (its
 *     following cells are non-dim) and, even if it passed, only this one cell is skipped
 *     while every other selected cell keeps the verdict `busy`.
 * A lone inverse cursor cell with NO dim tail (a 1-char draft with the cursor sitting on its
 * only char, empty composer otherwise) is NOT exempted — it stays `busy` — because the
 * exemption requires positive ghost evidence (≥1 dim suggestion-body cell). That closes the
 * false-clean an empty-tail exemption would have opened, honoring the no-new-corruption-vector
 * / fail-toward-hold invariant (Codex CMAP, 2026-08-06). Real ghosts always carry a multi-char
 * dim command body (the captured fixture's tail is 23 dim cells), so nothing real is lost.
 *
 * Two anchors place the software cursor, and either suffices (M15, Spec 1658): the headless
 * cursor position, as measured on POSIX, or the composer's FIRST INPUT CELL (the cell after the
 * marker and its one space). Under Windows ConPTY the position anchor never matches: claude
 * hides the hardware cursor while it draws its own, and ConPTY's repaints park that hidden
 * cursor at the end of the last row, so an idle claude showing its software cursor over a
 * suggestion classified `user-text` and mail to it held (owner's ConPTY capture, claude
 * 2.1.326, 2026-11-17: `claude-conpty-ghost-idle.replay.bin.gz`). Everything else is unchanged:
 * inverse at normal intensity and the positive dim-tail test, so a draft still holds.
 */
function isGhostCursorCell(
  line: BufferLine,
  row: number,
  col: number,
  cols: number,
  cursorRow: number,
  cursorCol: number,
  markerRow: number,
  cell: BufferCell,
  probe: BufferCell,
): boolean {
  const atCursor = row === cursorRow && col === cursorCol;
  if (!atCursor && !isFirstInputCell(line, row, col, markerRow, probe)) return false;
  if (!cell.isInverse()) return false; // typed text is never inverse-rendered; only the software cursor is
  // Require POSITIVE ghost evidence: at least one dim, non-whitespace, non-chrome cell must
  // follow on this row (the SGR-2 suggestion body), and EVERY following such cell must be dim.
  // An empty / whitespace-only tail is NOT a ghost — it is a 1-char draft with the cursor on
  // its only char, which must stay `busy` (fail-toward-hold; a lone inverse cell is not proof
  // of a ghost). Any non-dim text to the right ⇒ real content, also not a ghost.
  let sawDimTail = false;
  for (let c = col + 1; c < cols; c++) {
    line.getCell(c, probe);
    const ch = probe.getChars();
    if (!ch || WHITESPACE.test(ch) || IGNORE_CHARS.has(ch)) continue;
    if (!probe.isDim()) return false;
    sawDimTail = true;
  }
  return sawDimTail;
}

/**
 * Whether (row, col) is the composer's first input cell: on the marker row, immediately after
 * the marker glyph (column 0) and its one space (column 1).
 */
function isFirstInputCell(line: BufferLine, row: number, col: number, markerRow: number, probe: BufferCell): boolean {
  if (row !== markerRow || col !== 2) return false;
  line.getCell(1, probe);
  return WHITESPACE.test(probe.getChars() || ' ');
}

/**
 * Where the composer is on a rendered screen, or why it could not be found. The failure arm
 * carries the classifier's own detail, so {@link classifyBuffer} does not have to re-derive it.
 */
export type LocatedRegion =
  | { lines: string[]; top: number; markerRow: number; endRow: number; cursorRow: number; cursorCol: number }
  | { detail: 'no-composer-marker' | 'no-region-end' };

/** Narrows {@link LocatedRegion} to the located case. */
export function isLocated(r: LocatedRegion): r is Extract<LocatedRegion, { markerRow: number }> {
  return 'markerRow' in r;
}

/**
 * Locate the composer: the marker row, the row that bounds it from below, and the cursor —
 * everything both {@link classifyBuffer} and {@link composerRegionFingerprint} need.
 *
 * Shared so the two can never disagree about WHICH rows are the composer. The fingerprint is
 * the delivery path's stability signal, and a fingerprint computed over a different span than
 * the one the classifier judged would be a stability claim about the wrong rows — the sort of
 * divergence the render gate's whole design exists to make impossible.
 *
 * Exported for the conversation view's live card (Spec 2136, R6.3), which finds the input box this
 * way when a turn starts and marks the turn's prompt above it; the gate's own use of it is unchanged.
 * `lines`, `markerRow`, `endRow` and `cursorRow` index the viewport (from `top`, the buffer's
 * `viewportY`).
 */
export function locateComposerRegion(term: HeadlessTerminal, rows: number, profile: GateProfile): LocatedRegion {
  const buf = term.buffer.active;
  const lines = screenLines(term, rows);
  const top = buf.viewportY;
  // Cursor position, made viewport-relative to match `lines`/`row`, which index from
  // `viewportY`. `cursorY` is baseY-relative, NOT viewport-relative — the two coincide only
  // while the viewport sits at the bottom of the scrollback, which is the usual case but not
  // xterm's contract. Converting through baseY costs nothing and removes the assumption; the
  // marker anchor below compares row indices, so a stale scroll position would otherwise
  // move the cursor off the composer row and hold forever.
  const cursorRow = buf.baseY + buf.cursorY - top;
  const cursorCol = buf.cursorX;
  const markerRow = findMarkerRow(lines, profile, buf, top, cursorRow, buf.getNullCell());
  if (markerRow === -1) return { detail: 'no-composer-marker' };
  const endRow = findRegionEnd(lines, markerRow, profile.regionEndPatterns);
  if (endRow === -1) return { detail: 'no-region-end' };
  return { lines, top, markerRow, endRow, cursorRow, cursorCol };
}

/**
 * Whether the cursor is in the located box. Claude Code keeps it there (every recorded box that holds
 * text has it), and takes it along into a panel it opens. It echoes the command above that panel
 * (`❯ /config`), and the panel's top rule under the echo is drawn like a box's, so the located "box" is
 * then the echo, with the cursor below it (Issue #2290). Asked only of a box that holds text: an empty
 * box may have the cursor elsewhere (two recorded Windows screens that deliver).
 */
export function cursorInBox(box: { markerRow: number; endRow: number; cursorRow: number }): boolean {
  return box.cursorRow >= box.markerRow && box.cursorRow < box.endRow;
}

/**
 * Whether the text in a located composer is text typed there, rather than a command or a prompt echoed
 * above an open panel or dialog (Issue #2310): the screen does not end in a panel's footer, and the
 * cursor is in the box. The cursor counts only while it is shown: the app hides it while it draws a
 * frame, and half-drawn frames over a real draft have it elsewhere (measured, `draft-while-working`).
 *
 * The one reading the gate, the conversation view's box (`readBox`) and everything that goes by the
 * gate's detail share. {@link classifyBuffer} asks it only of a screen that is already not clean, so
 * it names a hold and can never turn a delivery into a hold, or a hold into a delivery.
 */
function isTypedText(
  term: HeadlessTerminal,
  located: Extract<LocatedRegion, { markerRow: number }>,
  profile: GateProfile,
): boolean {
  if (profile.echoesAbovePanels !== true) return true;
  if (panelOn(located.lines)) return false;
  return isCursorHidden(term) !== false || cursorInBox(located);
}

/**
 * FNV-1a step. A non-cryptographic rolling hash is the right tool here: this digest only ever
 * answers "did these cells change?", it is recomputed from scratch every call, and it is on the
 * in-lock path where a crypto hash's cost would be paid per delivery for no benefit.
 */
function fnv1a(h: number, byte: number): number {
  return Math.imul(h ^ byte, 0x01000193) >>> 0;
}

/**
 * A digest of the composer region's per-cell SGR ATTRIBUTES — dim, inverse, and the foreground
 * palette index (Issue #1664, architect integration review).
 *
 * The rendered TEXT alone is not enough for the in-lock precheck, and this is the one place it
 * matters. Everywhere else the classifier re-runs beside the fingerprint, and emptiness IS an
 * attribute question — {@link classifyBuffer} skips dim placeholder chrome and counts
 * normal-intensity cells as user text. But the precheck is SYNCHRONOUS and compares fingerprints
 * only: it never re-classifies. So a composer whose characters stay identical while their
 * attributes flip — a dim placeholder becoming normal-intensity typed text of the same string,
 * which is exactly what a human retyping a suggestion produces — would compare EQUAL and let the
 * write through onto a draft. Folding the attributes in closes that by construction, at the cost
 * of one bounded scan over a region that is a handful of rows tall.
 *
 * Empty cells are skipped: they carry no visible attribute, and their SGR state is whatever the
 * app last left set, which drifts without anything on screen changing.
 *
 * Weight (bold) is left out on purpose, although agy 1.5.x's marker anchor reads it (#2015): the
 * only weight flip that changes a verdict is the marker glyph turning bold, and that row then
 * stops qualifying as the marker, so the fingerprint is `null` (moved) before any digest is taken.
 */
function regionAttributeDigest(
  buf: HeadlessTerminal['buffer']['active'],
  top: number,
  markerRow: number,
  endRow: number,
  cols: number,
  cell: BufferCell,
): string {
  let h = 0x811c9dc5;
  for (let row = markerRow; row < endRow; row++) {
    const line = buf.getLine(top + row);
    if (!line) continue;
    for (let col = 0; col < cols; col++) {
      line.getCell(col, cell);
      if (!cell.getChars()) continue;
      h = fnv1a(h, col & 0xff);
      h = fnv1a(h, (cell.isDim() ? 1 : 0) | (cell.isInverse() ? 2 : 0) | (cell.isFgPalette() ? 4 : 0));
      h = fnv1a(h, cell.getFgColor() & 0xff);
    }
  }
  return h.toString(36);
}

/**
 * A fingerprint of the composer REGION as it is rendered right now — the delivery path's
 * stability signal (Issue #1664), and the replacement for the whole-screen output quiescence
 * that used to gate every write.
 *
 * The render gate answers "is this composer empty?" and nothing else; the delivery path
 * additionally needs "and has it stopped being PAINTED?", because writing into a composer
 * mid-repaint is what ate the leading bytes in #1521. That question used to be asked of the
 * WHOLE SCREEN (`lastDataAt` / `bytesWritten`), which conflates the composer with everything
 * above it — and everything above it is exactly what a working agent repaints. Measured on a
 * real streaming claude PTY (#1664 investigation): the screen repainted a median of **8 times
 * a second** while the composer region stayed byte-identical for runs of 107 s, 60 s, 304 s,
 * 81 s and 149 s. So the whole-screen signal answered "still painting" for minutes about rows
 * the message never touches, and mail waited a mean of 54 s (max 561 s) for a turn to end.
 *
 * Comparing two of these instead scopes the question back to the rows that matter. It covers:
 *   - the rendered TEXT of the region — exactly the rows the classifier judges, marker row up to
 *     but not including the bounding rule/status line (a draft appearing, a placeholder rotating,
 *     a turn-end box redraw all move it; the bounding row's own chrome, such as codex's live
 *     context percentage, deliberately does not);
 *   - the region's POSITION, so a composer that slides up or down the screen counts as moved
 *     even when its text is unchanged;
 *   - the CURSOR, whose movement inside the composer is the app touching the input row (free:
 *     measured over 1500 consecutive real frames, including it added no additional churn);
 *   - the GEOMETRY, so a resize that reflows the same characters is never mistaken for calm.
 *
 * It also covers the region's per-cell SGR ATTRIBUTES (dim / inverse / fg-palette, via
 * {@link regionAttributeDigest}), because the in-lock precheck compares fingerprints WITHOUT
 * re-classifying: a dim placeholder becoming normal-intensity typed text of the same string
 * would otherwise compare equal and let a write through onto a draft.
 *
 * `null` when no composer region can be located — indeterminate, which every caller must treat
 * as "moved" (fail-toward-hold), exactly as the classifier treats it as not-clean.
 */
export function composerRegionFingerprint(
  term: HeadlessTerminal,
  cols: number,
  rows: number,
  profile: GateProfile,
): string | null {
  const region = locateComposerRegion(term, rows, profile);
  if (!isLocated(region)) return null;
  const { lines, top, markerRow, endRow, cursorRow, cursorCol } = region;
  const attrs = regionAttributeDigest(term.buffer.active, top, markerRow, endRow, cols, term.buffer.active.getNullCell());
  // EXACTLY the rows {@link classifyBuffer} judges — `markerRow` up to, not including, the
  // bounding row — so "the two can never disagree about which rows are the composer" is true of
  // the content as well as the bounds (CMAP round 3 — claude). The bounding row is chrome, and
  // for codex it is a STATUS line carrying a live context percentage: folding its text in would
  // make an unchanged composer look like it was repainting every few seconds, and hold that
  // app's mail for the very reason this issue exists to remove. Its POSITION is still in the
  // fingerprint below, so a composer whose region grows, shrinks or slides still counts as moved.
  const text = lines.slice(markerRow, endRow).join('\n');
  return `${cols}x${rows}:${markerRow}-${endRow}:${cursorRow},${cursorCol}:${attrs}:${text}`;
}

/**
 * The text in a located input box (Issue #2427): the rows {@link classifyBuffer} judges, the marker
 * glyph and the indent before each row's text taken off, joined by newlines and trimmed.
 *
 * Both of the delivery path's questions about Tower's own frame read it, so they cannot disagree
 * about what is on the line: does the line start with a message Tower delivered (the hold is then
 * `tower-frame`, not `user-text`), and has a message just written left the line after its Enter.
 * Characters only, dim placeholder included; a caller looks for a frame's own text in it.
 */
export function inputBoxText(located: Extract<LocatedRegion, { markerRow: number }>, profile: GateProfile): string {
  const rows = located.lines.slice(located.markerRow, located.endRow);
  rows[0] = rows[0].replace(profile.markerPattern, '');
  return rows.map((row) => row.trimStart()).join('\n').trim();
}

/** {@link inputBoxText} for a rendered screen, or null when it has no input box Tower can locate. */
export function readInputBox(term: HeadlessTerminal, rows: number, profile: GateProfile): string | null {
  const located = locateComposerRegion(term, rows, profile);
  return isLocated(located) ? inputBoxText(located, profile) : null;
}

/**
 * The classifier CORE (Spec 1313 render-gate round 2): classify an already-rendered
 * headless buffer against a profile. Synchronous — it only READS the live buffer, it never
 * parses — so it is shared, unchanged, by BOTH gate paths: the production persistent-mirror
 * gate (`SessionScreen.read()` → this) and the transient {@link classifyScreen} (write a
 * replay into a throwaway term → this). One classifier core means the two paths can never
 * disagree about what "empty" means.
 *
 * Precondition: the caller has already parsed all input into `term` (the mirror flushes in
 * `read()`; `classifyScreen` awaits its `write`). Having no `await`, a single call is atomic
 * against concurrent feeds — nothing can mutate the buffer mid-scan.
 *
 * Returns `{ clean: true, detail: 'empty' }` only when a composer marker is present and the
 * composer region carries zero normal-intensity user cells; otherwise
 * `{ clean: false, reason: 'busy', … }`.
 */
export function classifyBuffer(
  term: HeadlessTerminal,
  cols: number,
  rows: number,
  profile: GateProfile
): GateVerdict {
  const buf = term.buffer.active;
  const cell = buf.getNullCell();
  const probe = buf.getNullCell(); // scratch cell for the ghost-tail look-ahead (never clobbers `cell`)

  const located = locateComposerRegion(term, rows, profile);
  if (!isLocated(located)) {
    // `no-composer-marker` — a wrapper/boot screen, a full-screen picker with no marker, a
    // mirror that has not yet repainted a coherent frame, or an unrenderable snapshot. Or
    // `no-region-end` — a marker with no rule/status line beneath it (a partial/mid-repaint
    // frame), whose composer has no proven lower bound: hold rather than scan into the status
    // chrome below it, which would either miscount chrome as user text or, if it renders
    // empty/dim, return a false CLEAN. Never clean — the safe direction.
    return { clean: false, reason: 'busy', detail: recognisedScreenDetail(term, rows, profile.app) ?? located.detail };
  }
  const { top, markerRow, endRow, cursorRow, cursorCol } = located;
  let userCells = 0;

  for (let row = markerRow; row < endRow; row++) {
    const line = buf.getLine(top + row);
    if (!line) continue;
    for (let col = 0; col < cols; col++) {
      line.getCell(col, cell);
      const ch = cell.getChars();
      if (!ch || WHITESPACE.test(ch) || IGNORE_CHARS.has(ch)) continue;
      if (row === markerRow && col === 0) continue; // the marker glyph itself
      if (cell.isDim()) continue; // placeholder / hint chrome renders dim (claude/codex)
      if (profile.placeholderFg !== undefined && fgMatches(cell, profile.placeholderFg)) {
        continue; // per-app placeholder color: agy renders its idle hint in gray
      }
      if (isGhostCursorCell(line, row, col, cols, cursorRow, cursorCol, markerRow, cell, probe)) {
        continue; // claude's suggested-command ghost cursor cell (see isGhostCursorCell)
      }
      userCells++;
    }
  }

  if (userCells === 0) return { clean: true, detail: 'empty' };
  const occupied = isTypedText(term, located, profile) ? 'user-text' : 'no-composer-marker';
  const recognised = recognisedScreenDetail(term, rows, profile.app);
  if (recognised !== null || occupied !== 'user-text') return { clean: false, reason: 'busy', detail: recognised ?? occupied };
  return { clean: false, reason: 'busy', detail: occupied, inputBoxText: inputBoxText(located, profile) };
}

/**
 * The gate detail of a screen only a person answers on the viewport, for `app` (the profile's app
 * id): a first-run screen (Spec 2104 F1) or, failing that, a Claude Code dialog (Issue #2146); null
 * when it is neither. {@link classifyBuffer} consults it only for a verdict that is already not
 * clean, so naming a screen relabels a hold and can never turn a delivery into a hold, or a hold
 * into a delivery.
 */
export function recognisedScreenDetail(term: HeadlessTerminal, rows: number, app: string): RecognisedScreenDetail | null {
  const text = screenLines(term, rows).join('\n');
  const screen = recognizeFirstRunScreen(app, text);
  if (screen !== null) return firstRunGateDetail(screen);
  const dialog = recognizeDialog(app, text);
  return dialog === null ? null : dialogGateDetail(dialog);
}

/** The account dialog on the viewport (Spec 2320), read from the same lines as {@link recognisedScreenDetail}; null when none. */
export function readAccountDialogOn(term: HeadlessTerminal, rows: number, app: string): AccountDialogReading | null {
  return readAccountDialog(app, screenLines(term, rows).join('\n'));
}

/** Claude Code's confirming screen after the account dialog on the viewport (Issue #2382); null when none. */
export function readAccountConfirmOn(term: HeadlessTerminal, rows: number, app: string): AccountConfirmReading | null {
  return readAccountConfirm(app, screenLines(term, rows).join('\n'));
}

/** How many rows, up from the bottom of the viewport, {@link describeScreenShape} describes. */
export const SHAPE_ROWS = 12;

/**
 * Rule-line characters, as the first glyph of a row (the rows that bound a composer, and a dialog's top edge, which
 * Claude Code 2.1.353 draws as `▔`: Issue #2510).
 */
const RULE_GLYPHS = new Set(['─', '━', '╌', '┄', '▔']);

/** A cell's foreground and weight, as numbers and words: never its character. */
function describeCellStyle(cell: BufferCell): string {
  let fg: string;
  if (cell.isFgRGB()) {
    const v = cell.getFgColor();
    fg = `rgb(${(v >> 16) & 0xff},${(v >> 8) & 0xff},${v & 0xff})`;
  } else if (cell.isFgPalette()) {
    fg = `palette ${cell.getFgColor()}`;
  } else {
    fg = 'default';
  }
  return `fg ${fg}${cell.isBold() ? ' bold' : ''}${cell.isDim() ? ' dim' : ''}`;
}

/**
 * Issue #2199: a MASKED description of the screen the gate could not verify, so a hold that
 * stays (`no-composer-marker`, `no-region-end`) can say which of the profile's anchors failed
 * without anyone reading the screen. Shape only, never text: the terminal's size and buffer, the
 * cursor, which rows carry this profile's marker text and which of its anchors each fails, and
 * for the bottom {@link SHAPE_ROWS} rows each row's trimmed length, the CLASS of its first glyph
 * (`marker`, `rule`, `other`; `blank` for an empty row) with that cell's column, colour and
 * weight, and whether it is the cursor row or a region-end row. No character of any cell is
 * copied; rows are numbered from 1 at the top of the viewport, like the terminal's own.
 */
export function describeScreenShape(term: HeadlessTerminal, cols: number, rows: number, profile: GateProfile): string[] {
  const buf = term.buffer.active;
  const top = buf.viewportY;
  const lines = screenLines(term, rows);
  const cursorRow = buf.baseY + buf.cursorY - top;
  const cell = buf.getNullCell();

  // The marker anchors, as `findMarkerRow` applies them, for one row whose text matches.
  const anchorFailures = (i: number): string[] => {
    const failed: string[] = [];
    if (profile.markerRequiresCursorRow && i !== cursorRow) failed.push('not the cursor row');
    if (profile.markerFg !== undefined) {
      const line = buf.getLine(top + i);
      if (line) line.getCell(0, cell);
      if (!line || !fgMatches(cell, profile.markerFg)) failed.push(`marker cell ${line ? describeCellStyle(cell) : 'unreadable'} is not a measured marker colour`);
    }
    return failed;
  };
  const markerRows = lines.flatMap((l, i) => (profile.markerPattern.test(l) ? [i] : []));
  const qualifying = markerRows.filter((i) => anchorFailures(i).length === 0);

  const out: string[] = [
    `${cols}x${rows}, ${buf.type} buffer, cursor at row ${cursorRow + 1} col ${buf.cursorX + 1}; profile ${profile.app}`,
  ];
  if (markerRows.length === 0) {
    out.push(`no row starts with this profile's marker`);
  } else {
    const shown = markerRows.slice(-3).map((i) => {
      const failed = anchorFailures(i);
      return `row ${i + 1} ${failed.length === 0 ? 'passes every anchor' : `fails: ${failed.join('; ')}`}`;
    });
    const more = markerRows.length > 3 ? ` (the lowest 3 of ${markerRows.length})` : '';
    out.push(`marker text on ${markerRows.length} row${markerRows.length === 1 ? '' : 's'}${more}: ${shown.join(', ')}`);
  }
  if (qualifying.length > 0) {
    const markerRow = qualifying[qualifying.length - 1];
    const ends = findRegionEnd(lines, markerRow, profile.regionEndPatterns) !== -1;
    out.push(`composer marker on row ${markerRow + 1}; ${ends ? 'a region-end row is below it' : 'no region-end row below it'}`);
  }

  for (let i = Math.max(0, rows - SHAPE_ROWS); i < rows; i++) {
    const flags: string[] = [];
    if (i === cursorRow) flags.push('cursor');
    const line = buf.getLine(top + i);
    let firstCol = -1;
    let glyph = '';
    if (line) {
      for (let col = 0; col < cols; col++) {
        line.getCell(col, cell);
        const ch = cell.getChars();
        if (ch && !WHITESPACE.test(ch)) {
          firstCol = col;
          glyph = ch;
          break;
        }
      }
    }
    if (firstCol === -1) {
      out.push(`  row ${i + 1}: ${[...flags, 'blank'].join(', ')}`);
      continue;
    }
    const kind = profile.markerPattern.test(glyph) || profile.markerPattern.test(`${glyph} `)
      ? 'marker'
      : RULE_GLYPHS.has(glyph) ? 'rule' : 'other';
    flags.push(`length ${lines[i].length}`, `first glyph ${kind} at col ${firstCol + 1}, ${describeCellStyle(cell)}`);
    if (profile.regionEndPatterns.some((p) => p.test(lines[i]))) flags.push('region end');
    out.push(`  row ${i + 1}: ${flags.join(', ')}`);
  }
  return out;
}

/**
 * Classify a one-shot replay snapshot by rendering it into a THROWAWAY headless terminal
 * (Spec 1313). The transient path — the fixture suite and any caller holding a replay string
 * rather than a live mirror. Production instead classifies the session's persistent
 * {@link SessionScreen} directly via {@link classifyBuffer} (see the module header). Async
 * because the headless terminal parses its input on a write callback; the shared
 * {@link classifyBuffer} then does the actual classification.
 */
export async function classifyScreen(snapshot: RingSnapshot, profile: GateProfile): Promise<GateVerdict> {
  const { cols, rows } = snapshot;
  // A throwaway terminal for this single classify. scrollback 2000 is ample for a
  // whole-replay render; the gate reads only the viewport, so the value never changes the
  // verdict (the persistent mirror uses a much smaller one for the same reason).
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 2000 });
  try {
    await new Promise<void>((resolve) => term.write(snapshot.replay, resolve));
    return classifyBuffer(term, cols, rows, profile);
  } finally {
    term.dispose();
  }
}
