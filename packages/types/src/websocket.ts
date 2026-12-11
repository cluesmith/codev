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
 *
 * `resize`'s payload is `{ cols, rows }`, and may carry `onlyIfChanged: true` (Spec 2136): Tower then
 * applies it only if it differs from the terminal's size. A dashboard terminal the conversation view
 * covered sends its size that way once, when it is shown again; every other resize is applied as sent.
 */
export interface ControlMessage {
  type: 'resize' | 'ping' | 'pong' | 'pause' | 'resume' | 'error' | 'seq' | 'replay-complete';
  payload: Record<string, unknown>;
}

export type DecodedFrame =
  | { type: 'control'; message: ControlMessage }
  | { type: 'data'; data: Uint8Array };
