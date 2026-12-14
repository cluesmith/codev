/**
 * WebSocket binary protocol types for terminal communication.
 *
 * Protocol:
 * - 0x00 prefix: Control frame (remainder is UTF-8 JSON)
 * - 0x01 prefix: Data frame (remainder is raw PTY bytes)
 */

export const FRAME_CONTROL = 0x00;
export const FRAME_DATA = 0x01;

/**
 * Request-authentication wire contracts (advisory GHSA-xvjp-7748-v88v). The
 * Tower server enforces these; clients only transport the shared local key.
 *
 * - `TOWER_KEY_HEADER`: the HTTP header carrying the key on authenticated
 *   requests. `LEGACY_WEB_KEY_HEADER` is the former name (`codev-web-key`),
 *   which the server still accepts for one release so an already-installed
 *   VS Code / Stream Deck client (bundling an older sdk) keeps working while it
 *   updates. New clients send `TOWER_KEY_HEADER`.
 * - WebSocket key transport: browsers cannot set headers on a WebSocket, so the
 *   key travels as a `Sec-WebSocket-Protocol` subprotocol. A client offers
 *   `WS_MARKER_PROTOCOL` (a non-secret marker the server echoes back so strict
 *   `ws` clients accept the handshake) plus a `${WS_KEY_PROTOCOL_PREFIX}<key>`
 *   token the server validates at the upgrade and never echoes.
 */
export const TOWER_KEY_HEADER = 'codev-tower-key';
export const LEGACY_WEB_KEY_HEADER = 'codev-web-key';
export const WS_MARKER_PROTOCOL = 'codev.tower.v1';
export const WS_KEY_PROTOCOL_PREFIX = 'codev-key.';

/**
 * Build the `Sec-WebSocket-Protocol` list for a Tower terminal WebSocket: the
 * non-secret marker the server echoes back on the handshake, plus a
 * `codev-key.<key>` token the server validates at the upgrade and never echoes.
 * Returns `undefined` when there is no key (the caller offers no subprotocol).
 *
 * Lives here — beside the wire constants, in the contract package both server
 * and every client import — so the subprotocol shape has a single source of
 * truth shared by the two terminal-WS clients (the VS Code node-`ws` adapter and
 * the browser dashboard). It cannot live in the sdk: the sdk forbids runtime use
 * of these constants (codev-types is `import type`-only there, zero runtime deps).
 */
export function terminalWsProtocols(authKey: string | null | undefined): string[] | undefined {
  return authKey ? [WS_MARKER_PROTOCOL, `${WS_KEY_PROTOCOL_PREFIX}${authKey}`] : undefined;
}

/**
 * `replay-complete` (Issue #2119): sent once per connection, after the attach replay (the
 * screen snapshot, or the ring lines on a resume), even when that replay is empty. A client
 * holds the replay until it arrives and paints it in one piece. A client of an older Tower
 * never receives it, so it keeps a fallback timer. `pause`/`resume` stay what they were
 * (#1047): the backpressure bracket around a non-empty replay, never sent for an empty one,
 * so they cannot mark the replay's end. New clients key off `replay-complete`.
 */
export interface ControlMessage {
  type:
    | 'resize'
    | 'ping'
    | 'pong'
    | 'pause'
    | 'resume'
    | 'error'
    | 'seq'
    | 'replay-complete'
    | 'take'
    | 'size'
    | 'redraw'
    // Spec 2141: typing from the conversation view (`conversation-input.ts`).
    | 'line-hello'
    | 'input-ready'
    | 'line'
    | 'line-result'
    | 'key'
    | 'key-result'
    // Issue #2260: a draft moved between the view's box and the terminal's.
    | 'draft'
    | 'draft-result';
  payload: Record<string, unknown>;
}

/*
 * Who sets a terminal's size (Spec 2202). A terminal has one PTY and so one size; one window
 * holds it at a time, or none does.
 *
 * - `resize {cols, rows}` (window → Tower): the size this window's own space would fit, never the
 *   grid it is drawing. Applied when the sender holds the size or nobody does (the sender then
 *   holds it); otherwise only recorded.
 * - `take {cols, rows, reason}` (window → Tower): the person is using this window; it becomes the
 *   holder and its size is applied.
 * - `size` (Tower → window): the real size and who holds it, sent before every attach's replay and
 *   on every change. A client that sees no `size` before `replay-complete` is talking to an older
 *   Tower and keeps its old behaviour.
 * - `redraw` (window → Tower; Issue #2210): the person asks for the app's real picture (Refresh).
 *   Tower makes the app draw its screen again at the size it has. From any window; it takes no size.
 */

/** How a window says what it is, on the terminal WebSocket URL: `?kind=dashboard`. */
export type TerminalViewerKind = 'dashboard' | 'vscode' | 'attach' | 'other';

/** Why a window takes the size: the person clicked or focused it, or asked (button, command). */
export type TerminalTakeReason = 'focused' | 'asked';

export interface TerminalTakePayload {
  cols: number;
  rows: number;
  /** Missing or unknown counts as `asked`. */
  reason?: TerminalTakeReason;
}

/** The `size` frame: the real size, and who holds it from the receiving window's point of view. */
export interface TerminalSizePayload {
  cols: number;
  rows: number;
  holder: 'you' | 'other' | 'none';
  /** A short label of the holder ("Chrome on macOS", "VS Code", "afx attach") when it is another window. */
  by?: string;
}

/** The longest holder label a client accepts; Tower's labels come from a short fixed list. */
export const TERMINAL_SIZE_LABEL_MAX = 64;

/**
 * Whether a `size` frame's payload is one a client can use: whole positive columns and rows, a
 * known holder, and a short text label if any ({@link TERMINAL_SIZE_LABEL_MAX}). Every client
 * checks Tower's frames with this one function.
 */
export function isTerminalSizePayload(payload: unknown): payload is TerminalSizePayload {
  const p = payload as Partial<TerminalSizePayload> | null;
  return Boolean(
    p &&
      Number.isInteger(p.cols) && (p.cols as number) > 0 &&
      Number.isInteger(p.rows) && (p.rows as number) > 0 &&
      (p.holder === 'you' || p.holder === 'other' || p.holder === 'none') &&
      (p.by === undefined || (typeof p.by === 'string' && p.by.length <= TERMINAL_SIZE_LABEL_MAX)),
  );
}

/** The event behind a change of a terminal's size or holder (`GET /api/terminals/:id/viewers`, Tower's log). */
export type TerminalSizeEvent =
  | 'typed'
  | 'focused'
  | 'asked'
  | 'unheld'
  | 'resized'
  | 'left'
  | 'reapplied'
  | 'api'
  | 'lapsed'
  | 'spawned'
  | 'adopted';

export interface TerminalViewerRef {
  id: string;
  kind: TerminalViewerKind;
  label: string;
}

/** `GET /api/terminals/:id/viewers`. */
export interface TerminalViewersReport {
  cols: number;
  rows: number;
  holder: TerminalViewerRef | null;
  /** Window fields are absent when no window caused the change (`left`, `spawned`, `adopted`, `api`, `reapplied`). */
  setBy: (Partial<TerminalViewerRef> & { how: TerminalSizeEvent }) | null;
  setAt: string | null;
  viewers: Array<TerminalViewerRef & { wants: { cols: number; rows: number } | null; holds: boolean }>;
}

/** The sizes a window may ask for: whole numbers, 2–1000 columns and 1–500 rows. */
export const TERMINAL_SIZE_LIMITS = { minCols: 2, maxCols: 1000, minRows: 1, maxRows: 500 } as const;

/** Whether `cols`×`rows` is a size a window may ask for ({@link TERMINAL_SIZE_LIMITS}). */
export function isTerminalSize(cols: unknown, rows: unknown): boolean {
  return (
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    (cols as number) >= TERMINAL_SIZE_LIMITS.minCols &&
    (cols as number) <= TERMINAL_SIZE_LIMITS.maxCols &&
    (rows as number) >= TERMINAL_SIZE_LIMITS.minRows &&
    (rows as number) <= TERMINAL_SIZE_LIMITS.maxRows
  );
}

export type DecodedFrame =
  | { type: 'control'; message: ControlMessage }
  | { type: 'data'; data: Uint8Array };
