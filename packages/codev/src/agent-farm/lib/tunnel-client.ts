/**
 * HTTP/2 Role-Reversal Tunnel Client (Spec 0097 Phase 3, TICK-001)
 *
 * Opens a WebSocket connection to codevos.ai/tunnel, authenticates
 * with JSON messages, then runs an HTTP/2 *server* over the WebSocket
 * stream. codevos.ai acts as the HTTP/2 *client*, sending requests
 * through the tunnel. The tower proxies those requests to localhost.
 *
 * TICK-001: Transport changed from raw TCP/TLS to WebSocket.
 * The H2 role-reversal is transport-agnostic — it works over any duplex stream.
 *
 * Spec 1967: the client is also the receiving Tower's peer entry point. It states the
 * protocol and the remote-messaging switch in `auth`, keeps the session secret `auth_ok`
 * hands it in this session's state and nowhere else, and answers `POST /__tower/peer`
 * itself: steps 1 to 8 of the contract's section 5, then a verified request goes to the
 * handler the Tower injects. Nothing at or under that path is proxied to the local
 * listener. See `answerPeerRequest`.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import http2 from 'node:http2';
import http from 'node:http';
import { Duplex } from 'node:stream';
import { URL } from 'node:url';
import WebSocket, { createWebSocketStream } from 'ws';
import {
  TOWER_KEY_HEADER,
  LEGACY_WEB_KEY_HEADER,
  PEER_MAX_PAYLOAD_BYTES,
  PEER_RECEIVER_ANSWER_MS,
  PEER_STATEMENT_ID_MEMORY_MS,
  RATE_LIMITED_FAILURE,
  type PeerRequestKind,
  type PeerStatement,
  type PeerSwitchState,
  TOWER_METADATA_PATH,
  isUnderPeerEntryPath,
} from '@cluesmith/codev-types';
import {
  PEER_ENTRY_PATH,
  PEER_HEADER,
  buildPeerHandshake,
  encodeReceiverAnswer,
  isSecureCloudTransport,
  readRelayOffer,
  verifyRelayedRequest,
  type EncodedAnswer,
  type RelayOffer,
  type RelayVerification,
} from '../peer/contract.js';
import { getExpectedKey, TUNNEL_PROXY_HEADER, isOverTunnel } from '../utils/server-utils.js';
import { backoffDelayMs } from './reconnect-backoff.js';

export interface TunnelClientOptions {
  serverUrl: string;      // codevos.ai URL (e.g. "https://codevos.ai")
  apiKey: string;         // Tower API key (ctk_...)
  towerId: string;        // Tower ID (confirmed after auth handshake)
  localPort: number;      // localhost port to proxy to (4100)
  /**
   * The peer entry point (Spec 1967). Absent: this client does not state the protocol,
   * takes no relay, and answers every request at the entry point `not-verified`.
   */
  peer?: TunnelPeerOptions;
  /**
   * Issue #2180: how long a connection must last before the back-off and the flap record reset.
   * Absent: {@link STABLE_CONNECTION_MS}. Only a test Tower sets its own (`AF_TEST_TUNNEL_STABLE_MS`).
   */
  stableAfterMs?: number;
  /**
   * Issue #2444: told once for each socket that opened (its sign-in sent) when it ends, after the
   * next try is scheduled: who ended it, how, and when the next try is. Tower logs it with
   * `describeTunnelClose`.
   */
  onClose?: (close: TunnelClose) => void;
  /** @deprecated Use serverUrl protocol (ws:// vs wss://) instead */
  tunnelPort?: number;
  /** @deprecated No longer needed — WebSocket handles TLS via wss:// */
  usePlainTcp?: boolean;
}

// ============================================================================
// The peer entry point's types (Spec 1967)
// ============================================================================

/**
 * What this session's `auth_ok` said of a relay, as this Tower took it (contract section
 * 1). Only `available` holds a session secret.
 *
 * - `available`: a relay this Tower can use;
 * - `absent`: no `relay` field, a cloud that predates the contract;
 * - `null`: `relay: null`, a cloud that explicitly has none;
 * - `malformed`: a relay that did not fit the contract's shape, ignored;
 * - `unsupported`: a relay for no version this Tower speaks, ignored;
 * - `insecure`: a relay offered on a tunnel without TLS to a host that is not loopback,
 *   whose secret this Tower refuses (the TLS rule);
 * - `not-stated`: this client did not state the protocol, so it took no relay.
 */
export type TunnelRelayStatus = 'available' | 'absent' | 'null' | 'malformed' | 'unsupported' | 'insecure' | 'not-stated';

/** A connected tunnel session as the rest of Tower may see it: never its secret. */
export interface TunnelPeerSession {
  sessionId: string;
  /** This Tower's id, as `auth_ok` confirmed it. */
  towerId: string;
  /** This Tower's own name while connected (`auth_ok.slug`); `null` from a cloud that sends none. */
  slug: string | null;
  relay: TunnelRelayStatus;
  /** The versions the relay states it carries; empty without one. */
  relayProtocols: number[];
}

/** A request that passed steps 1 to 8: what the Tower's handler is given. */
export interface VerifiedPeerRequest {
  /** The tunnel session it arrived on. */
  sessionId: string;
  /** This Tower's clock when the body had been read, the time steps 7 and 8 used. */
  receivedAt: number;
  /**
   * This Tower's clock by which the answer is due: {@link PEER_RECEIVER_ANSWER_MS} after the
   * request arrived, a deadline the body read has already spent part of.
   */
  answerBy: number;
  statement: PeerStatement;
  /** The forwarded body exactly as received: the bytes `payloadSha256` covers. */
  payload: Uint8Array;
}

/** Steps 9 on (plan phase 6): the answer to a verified request, encoded by `contract.ts`. */
export type PeerRequestHandler = (request: VerifiedPeerRequest) => Promise<EncodedAnswer>;

/** Where a request at the entry point ended: the step that stopped it, or handed on. */
export type PeerEntryResult =
  | { outcome: 'not-verified'; step: 1 | 2 | 4 | 5 | 6 | 8 }
  | { outcome: 'unsupported-version'; step: 3 }
  | { outcome: 'clock-skew'; step: 7 }
  | { outcome: 'handed-on'; step: null };

/** What an entry event may say of the request, and from which step on. */
export interface PeerEntryFacts {
  /** The sending Tower's id, once the MAC has verified (step 2) and when it fits its rule. */
  fromTowerId: string | null;
  /** Once every field of the statement has fit its rule (step 4). */
  requestId: string | null;
  kind: PeerRequestKind | null;
}

/**
 * One event for every request that reaches the entry point, whatever its fate. It never
 * carries the secret, the statement, the MAC or the body.
 */
export type PeerEntryEvent = PeerEntryResult &
  PeerEntryFacts & {
    /** This Tower's clock when the request was decided. */
    at: number;
    sessionId: string;
  };

/** What the Tower injects into the entry point. */
export interface TunnelPeerOptions {
  /**
   * The remote-messaging switch, read for every `auth`, so each reconnect states it afresh.
   * A throw fails the connect attempt, and its message becomes the state reason and the last
   * failure (`afx tower status`): it names the cause and nothing else.
   */
  remoteMessaging: () => PeerSwitchState;
  /** Where a verified request goes. */
  onVerifiedRequest: PeerRequestHandler;
  /** The audit hook: one event per request at the entry point. */
  onEntryEvent: (event: PeerEntryEvent) => void;
  /** This Tower's clock for steps 7 and 8. Default `Date.now`. */
  now?: () => number;
}

/**
 * `deregistered` (Issue #1871) is terminal: the cloud rejected a key that had
 * already connected in this client's lifetime, which means the tower was
 * deleted in the cloud or its key replaced. Unlike `auth_failed`, it never
 * half-opens.
 *
 * `displaced` (issue #2180): the service closed the current connection because another Tower
 * signed in with this registration. Any retry takes the registration back from the Tower that
 * holds it, so the client retries on a slow curve only (DISPLACED_RETRY_DELAYS_MS), and every
 * failed attempt meanwhile stays `displaced`. A person tries at once with `retryNow()` (issue
 * #2193: `afx tower connect --retry`, the page's Try now), which keeps the curve's place; a Tower
 * restart makes a new client, which starts the curve over.
 */
export type TunnelState = 'disconnected' | 'connecting' | 'connected' | 'auth_failed' | 'deregistered' | 'displaced';

/** Since when this Tower is displaced, and its place on the slow curve: the slow retries made (issue #2180). */
export interface TunnelDisplaced {
  since: number;
  tries: number;
}

/** Sign-ins closed in a row within STABLE_CONNECTION_MS (issue #2180). */
export interface TunnelFlapping {
  closes: number;
  /** When the first of them signed in (epoch ms). */
  since: number;
}

/** The identity the cloud confirms in `auth_ok` (Issue #1871). */
export interface TunnelIdentity {
  towerId: string;
  /** The routing slug; absent from a cloud that predates codev-cloud#17. */
  slug?: string;
  /** The display name; absent from a cloud that predates codev-cloud#17. */
  name?: string;
  /** What this Tower took of the cloud's relay (Spec 1967). */
  relay: TunnelRelayStatus;
}

export interface TowerMetadata {
  workspaces: Array<{ path: string; name: string }>;
  terminals: Array<{ id: string; workspacePath: string }>;
}

type StateChangeCallback = (
  state: TunnelState,
  previousState: TunnelState,
  reason?: string
) => void;

type AuthOkCallback = (identity: TunnelIdentity) => void;

/** Headers that must be stripped when proxying between HTTP/2 and HTTP/1.1 */
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

/** Paths that are local-only management endpoints — block from tunnel */
const BLOCKED_PATH_PREFIX = '/api/tunnel/';

/**
 * Matches an `api/tunnel/`, `api/ide`, `api/shutdown` or `api/agent-lifecycle` management
 * segment anywhere in a normalized path, not just at the root (#1370, #1668).
 *
 * A root-anchored prefix check misses the workspace-scoped form the dashboard
 * actually uses — `/workspace/<base64url>/api/tunnel/disconnect` — which
 * `handleWorkspaceRoutes` strips and dispatches to the very same
 * `handleTunnelEndpoint`. That path sailed through this blocklist and
 * deregistered the tower.
 *
 * `api/ide` (Issue #1668) is the IDE-server lifecycle endpoint — it spawns and
 * kills a local process, so it is local-only like the tunnel endpoints. It is
 * matched with a `(\/|$)` boundary (`/api/ide` and `/api/ide/…`, but not
 * `/api/ideas`). The `/ide/` *forward* prefix carries no `api/` segment and is
 * deliberately NOT blocked — it must reach Tower through the tunnel.
 *
 * `api/shutdown` (Spec 1658) stops Tower itself, so it is local-only too, with
 * the same `(\/|$)` boundary. Tower refuses a tunnel-borne one as well; this
 * keeps it from leaving the proxy at all.
 *
 * `api/agent-lifecycle` (Spec 1595) is the lifecycle-reporter ingestion route.
 * Its only legitimate caller is the reporter hook, which always posts to
 * 127.0.0.1, so a tunnel-proxied call could only spoof an agent's state.
 */
const BLOCKED_PATH_SEGMENT = /(^|\/)api\/(tunnel\/|ide(\/|$)|shutdown(\/|$)|agent-lifecycle(\/|$))/;

// The marker this client stamps on every request it proxies in from the cloud (#1370), and the
// one check of it, live with Tower's request authentication (`server-utils.ts`), which reads them
// too (#2403); re-exported here for the routes that import them from this module.
export { TUNNEL_PROXY_HEADER, isOverTunnel };

/** The refusal's text, one sentence naming the act: "<act> is done on this Tower's own machine, …". */
export function notOverTunnelMessage(act: string): string {
  return `${act} is done on this Tower's own machine, not through Codev Cloud.`;
}

/**
 * Headers this client owns outright: whatever the cloud side sent under these
 * names is dropped before ours is stamped, so none of them can be forged or
 * suppressed from outside (#1586).
 */
const CLIENT_OWNED_HEADERS = new Set([
  TUNNEL_PROXY_HEADER,
  TOWER_KEY_HEADER,
  LEGACY_WEB_KEY_HEADER,
  'host',
]);

/**
 * Rewrite the headers of a tunnel-borne request into what a *local* caller
 * would have sent (#1586).
 *
 * Tower authenticates local actors with the shared local key and rejects any
 * `Host` outside its allowlist (advisory GHSA-xvjp-7748-v88v). A request that
 * arrives through the tunnel carries the cloud edge's `Host` and no key, so
 * without this it is rejected twice over — the Host guard runs even ahead of
 * the public-route allowlist, so every page 401s too, not just the API.
 *
 * The cloud edge has already authenticated the remote user; `TunnelClient`
 * runs inside the Tower process and is itself a local actor, so it
 * legitimately holds the key. Host, key and proxy marker are stamped together
 * here so the three can never drift apart.
 */
function stampLocalHeaders(
  headers: Record<string, string | string[]>,
  localPort: number
): void {
  for (const key of Object.keys(headers)) {
    if (CLIENT_OWNED_HEADERS.has(key.toLowerCase())) delete headers[key];
  }
  headers['Host'] = `localhost:${localPort}`;
  headers[TUNNEL_PROXY_HEADER] = '1';
  // Fails closed: with no local key readable, the request goes on unkeyed and
  // Tower rejects it, exactly as it did before this stamp existed.
  const key = getExpectedKey();
  if (key) headers[TOWER_KEY_HEADER] = key;
}

/**
 * HTTP/2 flow-control windows for the tunnel session (#1677).
 *
 * Both browser WebSockets (VS Code *management* and *extension-host*) are
 * proxied as two streams on ONE relay↔tower H2 session. Node's default 64 KB
 * per-stream and connection windows let a large transfer on one stream starve
 * tiny RPCs on the other: with a ~150 ms relay↔tower RTT a 64 KB shared window
 * caps the session, so a 1.3 MB upload delays a ~100 B management RPC by many
 * round-trips (measured: a 39 s explorer `resolve`).
 *
 * - `STREAM` is advertised via `settings.initialWindowSize` — the per-stream
 *   receive window the tower offers the relay.
 * - `SESSION` is applied via `session.setLocalWindowSize(...)` — the
 *   connection-level receive window. Kept larger than one stream so a big
 *   transfer can never consume the whole shared window and block a small RPC.
 *
 * Both stay under Node's default `maxSessionMemory` (10 MB), so no extra buffer
 * budget is needed. These raise the tower's *inbound* windows (relay→tower); the
 * relay's own `http2.connect` must raise its windows for the outbound direction.
 */
export const TUNNEL_H2_STREAM_WINDOW_SIZE = 1024 * 1024; // 1 MiB per stream
export const TUNNEL_H2_SESSION_WINDOW_SIZE = 4 * 1024 * 1024; // 4 MiB connection

/** Heartbeat ping interval — send a WebSocket ping every 30 seconds */
export const PING_INTERVAL_MS = 30_000;

/** Pong timeout — if no pong received within 10 seconds, declare connection dead */
export const PONG_TIMEOUT_MS = 10_000;

/**
 * Connect watchdog (#1372) — maximum time the client may sit in `connecting`.
 *
 * Neither the WebSocket handshake nor the auth-response wait has a deadline of
 * its own: `ws` only enforces one when `handshakeTimeout` is passed, and Node
 * applies no socket timeout by default. After an uplink flap a half-open path
 * (stale NAT/conntrack entry) accepts the TCP connection and then goes silent,
 * so no `error` or `close` event ever fires. The heartbeat can't help — it is
 * armed only after `connected`. Without this watchdog the client parks in
 * `connecting` forever and only a brand-new TunnelClient recovers it.
 */
export const CONNECT_TIMEOUT_MS = 20_000;

/**
 * Auth circuit-breaker half-open interval (#1372).
 *
 * `invalid_api_key` used to be terminal, which turns any misclassified auth
 * error during a network blip into a permanent cloud outage. Retrying at a long
 * interval costs one cheap round-trip every 15 minutes; a genuinely revoked key
 * just fails again and re-parks.
 */
export const AUTH_RETRY_INTERVAL_MS = 15 * 60_000;

/**
 * Marks an `auth_failed` transition as a *repeat* park after a half-open retry
 * (#1372). `tower-tunnel.ts` keys its "log the alarm once" rule off this, so it
 * is a shared contract, not a free-form string — do not inline the literal.
 */
export const AUTH_RETRY_FAILED_MARKER = 'half-open retry failed';

/**
 * How long a connection must last before it counts as good (issue #2180). Only then does the
 * back-off counter reset, so a sign-in the service closes again within seconds climbs the
 * normal curve to its cap instead of retrying every 2 to 3 s for ever. A minute outlasts one
 * heartbeat round (PING_INTERVAL_MS + PONG_TIMEOUT_MS), so a connection that lives through it
 * has carried traffic both ways.
 */
export const STABLE_CONNECTION_MS = 60_000;

/**
 * Issue #2444: the loss of a connection that had lasted STABLE_CONNECTION_MS is no failed attempt,
 * so the first try goes at once, within this spread: enough that the Towers one service release
 * drops do not all arrive in the same instant. If it fails, the back-off curve goes on from there.
 */
export const IMMEDIATE_RETRY_SPREAD_MS = 300;

/** The code `ws` reports for a socket that ended with no close frame; never sent in one (RFC 6455, 7.4.1). */
const NO_CLOSE_FRAME_CODE = 1006;

/** A far side's "try again later" (RFC 6455, 7.4.1): never answered with the immediate try (issue #2444). */
export const TRY_AGAIN_LATER_CLOSE_CODE = 1013;

/**
 * Issue #2444: who ended a tunnel connection. `far side`: the socket closed without this side
 * asking (the service, or something on the path), with the close code and sanitized reason text
 * that arrived. `this side`: this Tower ended it, for `cause`. `socket error`: neither side closed
 * it; the socket failed (the `ws` error event), with its sanitized `error`.
 */
type TunnelEnd =
  | { by: 'far side'; code: number; reason: string }
  | { by: 'this side'; cause: string }
  | { by: 'socket error'; error: string };

/** Issue #2444: when a socket opened (its sign-in sent) and its last pong arrived. */
interface OpenedSocket {
  at: number;
  lastPongAt: number | null;
}

/**
 * Issue #2444: how one tunnel connection ended, for the line Tower logs per close. Only a socket
 * that opened has one. It carries no token, key or account detail.
 */
export type TunnelClose = TunnelEnd & {
  /** Since the socket opened. */
  livedMs: number;
  /** Since this connection's last pong; null when none arrived. */
  lastPongAgoMs: number | null;
  /** Until the next try; null when none is scheduled (a stop, a parked client). */
  nextTryInMs: number | null;
  /** The next try is the one made at once after a connection that had lasted. */
  immediate: boolean;
};

function span(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** Issue #2444: the Tower log's line for one close. */
export function describeTunnelClose(close: TunnelClose): string {
  const how = close.by === 'far side'
    ? `closed by the far side: code ${close.code}${close.reason ? ` "${close.reason}"` : ''}, ${close.code === NO_CLOSE_FRAME_CODE ? 'no close frame arrived' : 'close frame arrived'}`
    : close.by === 'socket error'
      ? `ended by a socket error: ${close.error}`
      : `closed by this side: ${close.cause}`;
  const pong = close.lastPongAgoMs === null ? 'no pong on it' : `last pong ${span(close.lastPongAgoMs)} ago`;
  const next = close.nextTryInMs === null
    ? 'no next try scheduled'
    : close.immediate ? `next try at once (in ${close.nextTryInMs} ms)` : `next try in ${span(close.nextTryInMs)}`;
  return `Tunnel ${how}; lived ${span(close.livedMs)}, ${pong}; ${next}`;
}

/** Sign-ins closed in a row within STABLE_CONNECTION_MS before the link counts as flapping: one is a blip. */
export const FLAPPING_AFTER_CLOSES = 2;

/**
 * The close the service sends a connection it replaces (issue #2180): another connection has
 * signed in with this Tower's id and key and now holds its place. Honoured only on the
 * connection the client still considers current; a Tower that reconnects by itself after a
 * blip displaces its own older session, and that close lands on a socket already given up.
 */
export const DISPLACED_CLOSE_CODE = 4409;
export const DISPLACED_CLOSE_REASON = 'displaced';

/**
 * The slow curve a displaced Tower retries on (issue #2180): 15 minutes after the displacing
 * close, then 30, then every 60, never the 1 to 60 s curve. A retry takes the registration back
 * from the Tower holding it, so each costs at most one swap per interval; it exists because a
 * Tower may be a machine whose owner's only way in is this link, and a park for ever there is a
 * lock-out. A retry that is displaced again, refused, or fails stays on this curve. A connection
 * that lasts STABLE_CONNECTION_MS ends the displaced state; the curve's position is kept until one
 * holds DISPLACED_CURVE_HOLD_MS.
 */
export const DISPLACED_RETRY_DELAYS_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000] as const;

/**
 * How long a connection must hold before a displaced Tower's place on the slow curve is forgotten
 * (issue #2180): twice its longest step. Two live Towers on one registration each hold until the
 * other's next try, up to the longest step plus its jitter; were the place forgotten at the stable
 * minute (or at an hour), each would start over at 15 minutes and they would swap that often for
 * ever. Kept this long, they settle at one swap an hour.
 */
export const DISPLACED_CURVE_HOLD_MS = 2 * DISPLACED_RETRY_DELAYS_MS[DISPLACED_RETRY_DELAYS_MS.length - 1];

/** Up to a minute of jitter on each slow retry, so Towers displaced together do not all return at once. */
export const DISPLACED_RETRY_JITTER_MS = 60_000;

/** The delay before a displaced Tower's next try, given the tries already made since it was displaced. */
export function displacedRetryDelay(triesMade: number, randomFn: () => number = Math.random): number {
  const step = DISPLACED_RETRY_DELAYS_MS[Math.min(triesMade, DISPLACED_RETRY_DELAYS_MS.length - 1)];
  return step + Math.floor(randomFn() * DISPLACED_RETRY_JITTER_MS);
}

/**
 * The last failure while the service refuses sign-ins as rate limited: a shared contract with
 * tower-tunnel.ts and the Overview's machine line, so it lives in codev-types (issue #2193).
 */
export { RATE_LIMITED_FAILURE };

/** The close a deliberate disconnect sends (issue #2193): this Tower's connection is going away. */
export const GOING_AWAY_CLOSE_CODE = 1001;
export const GOING_AWAY_CLOSE_REASON = 'going away';

/**
 * How long a deliberate disconnect waits for the service to answer its close frame before it drops
 * the socket (issue #2193). A stopping Tower waits this long at most for a service that does not answer.
 */
export const CLOSE_WAIT_MS = 1_500;

/**
 * Calculate reconnection backoff with exponential increase and jitter.
 * Exported for unit testing.
 *
 * Formula: min(1000 * 2^attempt + random(0, 1000), 60000)
 * After 10 consecutive failures: 300000ms (5 min)
 *
 * Thin wrapper over the shared backoff curve (#961). The tunnel keeps its own
 * tuning — 60s cap, 1s jitter, and a 5-minute floor after 10 failures — and its
 * host-side circuit breaker (auth_failed / rate-limit handling stays below).
 */
export function calculateBackoff(attempt: number, randomFn: () => number = Math.random): number {
  return backoffDelayMs(attempt, {
    baseMs: 1000,
    capMs: 60_000,
    jitterMs: 1000,
    floor: { afterAttempts: 10, delayMs: 300_000 },
    random: randomFn,
  });
}

/**
 * Check if a request path should be blocked from tunnel proxying.
 * Normalizes percent-encoding and collapses dot segments before checking,
 * preventing bypass via encoded slashes (%2F), double dots, etc.
 * Exported for unit testing.
 */
export function isBlockedPath(path: string): boolean {
  try {
    // Decode percent-encoding, then resolve dot segments via URL normalization
    const decoded = decodeURIComponent(path);
    // Collapse duplicate slashes and resolve . / .. segments
    const normalized = new URL(decoded, 'http://localhost').pathname;
    return BLOCKED_PATH_SEGMENT.test(normalized);
  } catch {
    // If decoding fails, check the raw path as a fallback (fail closed)
    return path.startsWith(BLOCKED_PATH_PREFIX) || BLOCKED_PATH_SEGMENT.test(path);
  }
}

/**
 * Filter hop-by-hop headers from a headers object.
 * Returns a new object with only end-to-end headers.
 * Exported for unit testing.
 */
export function filterHopByHopHeaders(
  headers: Record<string, string | string[] | undefined>
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Make any relay-supplied text safe to log: strip control characters (a
 * newline would otherwise forge a tower log entry) and cap the length (an
 * oversized payload would otherwise inflate the log). Every externally derived
 * string that reaches a state-change reason must pass through here.
 * Exported for testing.
 */
export function sanitizeRemoteDetail(text: string): string {
  // eslint-disable-next-line no-control-regex
  const stripped = text
    .replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
    .trim();
  return stripped.length > 120 ? `${stripped.slice(0, 120)}…` : stripped;
}

/**
 * Build the WebSocket tunnel URL from the server URL.
 * https:// → wss://, http:// → ws://
 */
function buildTunnelWsUrl(serverUrl: string): string {
  const parsed = new URL(serverUrl);
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProtocol}//${parsed.host}/tunnel`;
}

/**
 * The reason given for an auth response that is not a JSON object. Its text is never
 * echoed, only its size (Spec 1967): a response to `auth` may carry a session secret, and
 * one that does not parse cannot be searched for it reliably.
 */
function unreadableAuthResponse(text: string): string {
  return `invalid auth response (${Buffer.byteLength(text, 'utf8')} bytes, not shown: it may carry a session secret)`;
}

/**
 * Whether a field of `auth_ok` that Tower keeps or logs (`towerId`, `slug`, `name`) repeats
 * the session secret the same response carries. Such an `auth_ok` is not used at all (Spec
 * 1967: the secret lives only in the tunnel session and never reaches a file or a log).
 *
 * The spellings compared come from what was sent, whatever becomes of the offer (taken,
 * refused as insecure, unsupported or malformed): the sent text itself, and the bytes it
 * decodes to, written as base64url, base64 with and without padding, and hex in either case.
 * It is decoded one way only: as hex when it is written in hex, otherwise tolerantly as
 * base64 of either alphabet (hex text read as base64 is bytes nobody sent).
 */
function authOkRepeatsSecret(authOk: Readonly<Record<string, unknown>>): boolean {
  const relay = authOk.relay;
  const sent = typeof relay === 'object' && relay !== null ? (relay as Record<string, unknown>).sessionSecret : undefined;
  // Shorter than any secret could be written: it could match ordinary text.
  if (typeof sent !== 'string' || sent.length < 16) return false;
  const forms = [sent];
  let hex: string | null = null;
  const isHex = /^[0-9a-fA-F]+$/.test(sent) && sent.length % 2 === 0;
  const bytes = Buffer.from(sent, isHex ? 'hex' : 'base64');
  if (bytes.length >= 16) {
    const base64 = bytes.toString('base64');
    forms.push(bytes.toString('base64url'), base64, base64.replace(/=+$/, ''));
    hex = bytes.toString('hex');
  }
  return ['towerId', 'slug', 'name'].some((field) => {
    const value = authOk[field];
    if (typeof value !== 'string') return false;
    if (forms.some((form) => value.includes(form))) return true;
    return hex !== null && value.toLowerCase().includes(hex);
  });
}

/** An auth response type, shown only when it has the shape of one. */
function shownAuthType(type: unknown): string {
  return typeof type === 'string' && /^[a-z_]{1,32}$/.test(type) ? type : '(not shown)';
}

/**
 * What a log line says of an error thrown by code that held a verified statement, its
 * payload or an auth response: its class, never its message, which could quote any of them.
 */
function errorKind(err: unknown): string {
  if (err instanceof Error) return err.constructor.name;
  return typeof err;
}

// ============================================================================
// The peer entry point (Spec 1967, contract sections 1, 5 and 10)
// ============================================================================

// `isUnderPeerEntryPath`, the Tower's reading of a path at or under the entry point, lives in
// the types package beside the cloud's `judgeTowerPath`, so both halves use one implementation.

/** What a session takes from its `auth_ok`'s relay. */
export interface TakenRelay {
  relay: TunnelRelayStatus;
  protocols: number[];
  /** The decoded session secret: only for `available`. */
  secret: Uint8Array | null;
}

/**
 * The session's relay: a secret only when this client stated the protocol, the relay fits
 * and speaks a version this Tower speaks, and the tunnel passes the TLS rule (`wss:`, or a
 * loopback host). Exported for unit testing.
 */
export function takeRelay(offer: RelayOffer, tunnelUrl: URL, statesProtocol: boolean): TakenRelay {
  if (!statesProtocol) return { relay: 'not-stated', protocols: [], secret: null };
  if (offer.relay !== 'offered') {
    return { relay: offer.relay, protocols: offer.relay === 'unsupported' ? offer.protocols : [], secret: null };
  }
  if (!isSecureCloudTransport(tunnelUrl)) return { relay: 'insecure', protocols: offer.protocols, secret: null };
  return { relay: 'available', protocols: offer.protocols, secret: offer.secret };
}

/** One tunnel connection's peer state. It dies with the connection, and its secret with it. */
interface TunnelSession {
  readonly id: string;
  /** This Tower's id as `auth_ok` confirmed it: what step 5 compares `toTowerId` with. */
  readonly towerId: string;
  readonly slug: string | null;
  readonly relay: TunnelRelayStatus;
  readonly relayProtocols: readonly number[];
  /** The only copy of the decoded secret; `null` without a usable relay, and once the session ends. */
  secret: Uint8Array | null;
  /** Statement ids used in this session (step 8), with when each was first presented. */
  readonly statementIds: Map<string, number>;
}

/**
 * Step 8: if this statement id has been presented in this session in the last 10 minutes,
 * `false`. Otherwise it is used up now, `true`. Ids are forgotten as they age out of the
 * memory (they were remembered in the order they were first seen). Pruning stops at the
 * first id still in memory, so after the clock steps back some ids are kept longer than
 * 10 minutes: that only refuses more, never less, and ends with the session.
 */
function useStatementId(session: TunnelSession, statementId: string, now: number): boolean {
  for (const [id, seenAt] of session.statementIds) {
    if (now - seenAt <= PEER_STATEMENT_ID_MEMORY_MS) break;
    session.statementIds.delete(id);
  }
  if (session.statementIds.has(statementId)) return false;
  session.statementIds.set(statementId, now);
  return true;
}

/** A request body as read: whole, or cut where it passed the cap. */
interface ReadBody {
  bytes: Buffer;
  /** The body went past the cap and was not read further. */
  overCap: boolean;
}

/** Why a body was not read: the stream died first, or the body did not end within the deadline. */
type UnreadBody = 'stream-died' | 'deadline';

/**
 * Read a request body until it ends, or until it passes `cap` by at least a byte, when
 * reading stops (contract section 5, step 1). Gives up after `deadlineMs`: the body read
 * spends the answer's deadline, so a body that has not ended by then is never answered late.
 *
 * Where reading stops, the stream is left flowing with no 'data' listener, so the rest is
 * discarded, never kept, until sendPeerAnswer bounds it (discardRestThenClose). It is
 * never paused: a paused stream keeps what arrives, and the tunnel session never gets
 * back what it holds (#2161).
 */
function readCappedBody(stream: http2.ServerHttp2Stream, cap: number, deadlineMs: number): Promise<ReadBody | UnreadBody> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let length = 0;
    let settled = false;
    const timer = setTimeout(() => settle('deadline'), Math.max(0, deadlineMs));
    const settle = (body: ReadBody | UnreadBody) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.removeListener('data', onData);
      resolve(body);
    };
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      length += chunk.length;
      if (length > cap) settle({ bytes: Buffer.concat(chunks), overCap: true });
    };
    stream.on('data', onData);
    stream.once('end', () => settle({ bytes: Buffer.concat(chunks), overCap: false }));
    stream.once('aborted', () => settle('stream-died'));
    stream.once('close', () => settle('stream-died'));
  });
}

/**
 * Write one of R's answers. When the request's body was not read to its end, the rest is
 * discarded until it ends (discardRestThenClose), so the session gets its window back.
 */
function sendPeerAnswer(stream: http2.ServerHttp2Stream, answer: EncodedAnswer, requestUnread: boolean): void {
  if (!canRespond(stream)) return;
  stream.respond({ ':status': answer.status, ...answer.headers });
  stream.end(answer.body);
  if (requestUnread) discardRestThenClose(stream);
}

/** How much of an unread peer request body is discarded, at most, before its stream is closed. */
const PEER_DISCARD_MAX_BYTES = TUNNEL_H2_STREAM_WINDOW_SIZE;
/** How long an unread peer request body may go on being discarded before its stream is closed. */
export const PEER_DISCARD_MAX_MS = 1_000;

/**
 * Discard the rest of a request body nobody reads, so the tunnel session's flow-control
 * window is credited back: a body left unread stays held, and a few of them stalled every
 * request on the session, the owner's proxied pages included, or failed it with
 * ENHANCE_YOUR_CALM (#2161). Used for a peer early refusal, and for a proxied request whose
 * local request closed before the upload ended. A body that ends within PEER_DISCARD_MAX_BYTES and
 * PEER_DISCARD_MAX_MS ends its stream as usual; one that goes past either has its stream
 * closed with NO_ERROR, so the cloud stops sending it. Nothing is kept, and the timer is
 * cleared when the stream ends or closes and never keeps the process alive.
 */
const discarding = new WeakSet<http2.ServerHttp2Stream>();

function discardRestThenClose(stream: http2.ServerHttp2Stream): void {
  if (stream.readableEnded || stream.closed || stream.destroyed) return;
  // A pipe into a local request that is gone may have paused the stream: it reads nothing more.
  stream.unpipe();
  if (discarding.has(stream)) {
    stream.resume();
    return;
  }
  discarding.add(stream);
  let discarded = 0;
  let stopping = false;
  const done = (): void => {
    clearTimeout(timer);
    stream.removeListener('data', onData);
    stream.removeListener('finish', close);
  };
  const close = (): void => {
    done();
    stream.close(http2.constants.NGHTTP2_NO_ERROR);
  };
  // Past a bound: close once the answer has gone out whole. close() ends the answer where it is,
  // and a proxied answer may still be arriving from the local server; until then, keep discarding
  // (the window is still credited back, so the session is unaffected). That wait lasts as long as
  // the local answer does: one that ends or fails ends it, and one held open keeps it discarding.
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    clearTimeout(timer);
    if (stream.writableFinished) close();
    else stream.once('finish', close);
  };
  const onData = (chunk: Buffer): void => {
    discarded += chunk.length;
    if (discarded > PEER_DISCARD_MAX_BYTES) stop();
  };
  const timer = setTimeout(stop, PEER_DISCARD_MAX_MS);
  timer.unref();
  stream.on('data', onData);
  stream.once('end', done);
  stream.once('close', done);
  stream.resume();
}

/**
 * Whether a tunnel stream can still take an answer's headers. respond() throws on a stream
 * that is destroyed, closed (the far side reset it) or already answered, and a throw out of
 * an event handler exits Tower (#2161).
 */
function canRespond(stream: http2.ServerHttp2Stream): boolean {
  return !stream.destroyed && !stream.closed && !stream.headersSent;
}

/**
 * Fail a tunnel stream when the local side of a proxied request fails (#2161). Nothing sent
 * yet: the given status, as before. An answer already started: the stream is destroyed with
 * an error, which resets it, so the far side sees a failed answer, not a truncated good one.
 * (close(code) and destroy() without an error both end the stream cleanly first.) A stream
 * already gone: nothing to do.
 */
function failTunnelStream(stream: http2.ServerHttp2Stream, status: number, body?: string): void {
  if (stream.destroyed || stream.closed) return;
  if (stream.writableEnded) {
    // The answer was relayed whole: what failed is only the rest of the upload, and the far side
    // keeps its answer (a reset could drop it before it is sent).
    discardRestThenClose(stream);
    return;
  }
  if (stream.headersSent) {
    stream.destroy(new Error('the local answer failed'));
    return;
  }
  stream.respond({ ':status': status });
  stream.end(body);
}

const NO_FACTS: PeerEntryFacts = { fromTowerId: null, requestId: null, kind: null };

function statementFacts(statement: PeerStatement): PeerEntryFacts {
  return { fromTowerId: statement.fromTowerId, requestId: statement.requestId, kind: statement.kind };
}

/**
 * A request stopped in steps 1 to 7: its result, what its event may say (a sender only
 * after step 2, the request's id and kind only after step 4), and the contract's answer.
 */
function stoppedBy(verification: Exclude<RelayVerification, { verdict: 'verified' }>): {
  result: PeerEntryResult;
  facts: PeerEntryFacts;
  answer: EncodedAnswer;
} {
  switch (verification.step) {
    case 1:
    case 2:
      return { result: { outcome: 'not-verified', step: verification.step }, facts: NO_FACTS, answer: notVerified() };
    case 3:
      return {
        result: { outcome: 'unsupported-version', step: 3 },
        facts: { ...NO_FACTS, fromTowerId: verification.fromTowerId },
        answer: encodeReceiverAnswer({ outcome: 'refused', reason: 'unsupported-version', supported: verification.supported }),
      };
    case 4:
      return {
        result: { outcome: 'not-verified', step: 4 },
        facts: { ...NO_FACTS, fromTowerId: verification.fromTowerId },
        answer: notVerified(),
      };
    case 5:
    case 6:
      return {
        result: { outcome: 'not-verified', step: verification.step },
        facts: statementFacts(verification.statement),
        answer: notVerified(),
      };
    case 7:
      return {
        result: { outcome: 'clock-skew', step: 7 },
        facts: statementFacts(verification.statement),
        answer: encodeReceiverAnswer({ outcome: 'refused', reason: 'clock-skew' }),
      };
  }
}

function notVerified(): EncodedAnswer {
  return encodeReceiverAnswer({ outcome: 'not-verified' });
}

export class TunnelClient {
  private options: TunnelClientOptions;
  private state: TunnelState = 'disconnected';
  private connectedAt: number | null = null;
  private stateListeners: StateChangeCallback[] = [];
  private authOkListeners: AuthOkCallback[] = [];
  /** Set once this client reaches `connected`: its key was good (Issue #1871) */
  private hasConnected = false;
  private ws: WebSocket | null = null;
  private wsStream: Duplex | null = null;
  private h2Server: http2.Http2Server | null = null;
  private h2Session: http2.ServerHttp2Session | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** When `reconnectTimer` fires (epoch ms); null while none is pending. */
  private nextAttemptAt: number | null = null;
  /** Issue #2444: the pending attempt is the one made at once after a connection that had lasted. */
  private nextAttemptImmediate = false;
  /** Issue #2444: when the current socket opened and its last pong arrived; null until it opens. */
  private opened: OpenedSocket | null = null;
  private connectTimeout: ReturnType<typeof setTimeout> | null = null;
  /** Pending while the current connection is younger than STABLE_CONNECTION_MS (issue #2180). */
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  /** Connections in a row that ended before `stableTimer` fired, and when the first signed in. */
  private flapCloses = 0;
  private flapSince: number | null = null;
  /** Set by a displacing close; while set, every attempt waits on the slow curve. See `getDisplaced`. */
  private displacedSince: number | null = null;
  /** Issue #2193: a deliberate disconnect's close still waiting for the service's answer. */
  private closing: Promise<void> | null = null;
  /** The place on the slow curve: kept past the displaced state, until a connection holds DISPLACED_CURVE_HOLD_MS. */
  private displacedTries = 0;
  /** Pending while a connection is younger than DISPLACED_CURVE_HOLD_MS and the curve has a place to forget. */
  private curveHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailures = 0;
  private rateLimitCount = 0;
  private destroyed = false;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private pongTimeout: ReturnType<typeof setTimeout> | null = null;
  private pongReceived = false;
  private heartbeatWs: WebSocket | null = null;
  /** Suppresses repeat auth-failure alarms while the breaker half-opens (#1372) */
  private authFailureLogged = false;
  /** The current connection's peer state, from its `auth_ok` until it ends (Spec 1967). */
  private session: TunnelSession | null = null;
  /** See `getLastFailure`. */
  private lastFailure: string | null = null;

  constructor(options: TunnelClientOptions) {
    this.options = options;
  }

  getState(): TunnelState {
    return this.state;
  }

  /** The connected session's identity and relay (Spec 1967); `null` unless connected. Never the secret. */
  getPeerSession(): TunnelPeerSession | null {
    const session = this.session;
    if (this.state !== 'connected' || session === null) return null;
    return {
      sessionId: session.id,
      towerId: session.towerId,
      slug: session.slug,
      relay: session.relay,
      relayProtocols: [...session.relayProtocols],
    };
  }

  /**
   * The Codev Cloud server address this client was made for, while it is connected; `null`
   * otherwise (#2403). Only a socket from that server's `Origin` is admitted to a terminal without
   * the key in the browser, so it is the address this connection was made with, never the config
   * file as it reads now.
   */
  connectedServerUrl(): string | null {
    return this.state === 'connected' ? this.options.serverUrl : null;
  }

  getUptime(): number | null {
    if (this.state !== 'connected' || this.connectedAt === null) return null;
    return Date.now() - this.connectedAt;
  }

  /**
   * Whether the link is flapping (issue #2180): at least FLAPPING_AFTER_CLOSES connections in a
   * row ended within STABLE_CONNECTION_MS of reaching `connected`. Clears once one lasts.
   */
  getFlapping(): TunnelFlapping | null {
    if (this.flapCloses < FLAPPING_AFTER_CLOSES || this.flapSince === null) return null;
    return { closes: this.flapCloses, since: this.flapSince };
  }

  /**
   * Issue #2180: since when another Tower's sign-in displaced this one, and its place on the slow
   * curve (the slow retries made, counted until a connection holds DISPLACED_CURVE_HOLD_MS); null
   * once a connection has lasted STABLE_CONNECTION_MS, or never displaced.
   */
  getDisplaced(): TunnelDisplaced | null {
    if (this.displacedSince === null) return null;
    return { since: this.displacedSince, tries: this.displacedTries };
  }

  /** When the next connect attempt is due (epoch ms); null while none is scheduled. */
  getNextAttemptAt(): number | null {
    return this.nextAttemptAt;
  }

  onStateChange(callback: StateChangeCallback): void {
    this.stateListeners.push(callback);
  }

  /** Called on every successful auth with the identity the cloud confirmed. */
  onAuthOk(callback: AuthOkCallback): void {
    this.authOkListeners.push(callback);
  }

  /**
   * `failure: false` marks a move to `disconnected` that is not a failed attempt (the breaker
   * reset, its half-open retry): it leaves the last failure in place.
   */
  private setState(newState: TunnelState, reason?: string, { failure = true }: { failure?: boolean } = {}): void {
    // Issue #2180: once displaced, a failed attempt leaves the Tower displaced (the reason still
    // says what failed), until a connection lasts or it is disconnected on purpose.
    if (newState === 'disconnected' && failure && this.displacedSince !== null) newState = 'displaced';
    // The last failure stays until the tunnel is up again (or disconnected on purpose).
    if (newState === 'connected') this.lastFailure = null;
    else if ((newState === 'disconnected' || newState === 'auth_failed' || newState === 'displaced') && reason && failure) this.lastFailure = reason;
    if (this.state === newState) return;
    const prev = this.state;
    this.state = newState;
    // Leaving `connecting` — the attempt resolved, so disarm its watchdog (#1372)
    if (newState !== 'connecting') this.clearConnectTimeout();
    if (newState === 'connected') {
      this.hasConnected = true;
      this.connectedAt = Date.now();
      this.authFailureLogged = false;
      // The back-off counters reset only once this connection has lasted (issue #2180).
      this.armStableTimer();
      this.armCurveHoldTimer();
    } else if (newState === 'disconnected' || newState === 'auth_failed' || newState === 'deregistered' || newState === 'displaced') {
      if (prev === 'connected' && this.stableTimer !== null && !this.destroyed) {
        this.flapCloses++;
        this.flapSince ??= this.connectedAt;
      } else if (prev === 'connecting') {
        // An attempt that failed before signing in is another fault (the service unreachable,
        // a refused sign-in), not a flap: the record says only what is happening now.
        this.flapCloses = 0;
        this.flapSince = null;
      }
      this.clearStableTimer();
      this.clearCurveHoldTimer();
      this.connectedAt = null;
    }
    for (const listener of this.stateListeners) {
      try {
        listener(newState, prev, reason);
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Initiate tunnel connection. Non-blocking — connection happens asynchronously.
   */
  connect(): void {
    if (this.state === 'connecting' || this.state === 'connected') return;
    this.destroyed = false;
    this.clearReconnectTimer();
    this.doConnect();
  }

  /**
   * Issue #2193: try again at once, on a person's word. What the waits are made of is kept: a
   * displaced Tower's place on the slow curve, the rate-limit count, the back-off. An attempt that
   * fails is scheduled from them like any other, and a refusal counts toward them, so a try never
   * shortens the wait the next refusal brings, nor loses the curve's place.
   *
   * Returns false, and does nothing, while connected or signing in, once disconnected on purpose
   * or deregistered, and while the auth breaker holds (`resetCircuitBreaker` is its way out).
   */
  retryNow(): boolean {
    if (this.destroyed || this.state === 'connecting' || this.state === 'connected' || this.state === 'auth_failed' || this.state === 'deregistered') {
      return false;
    }
    this.clearReconnectTimer();
    this.doConnect('trying again at once, on request');
    return true;
  }

  /**
   * Disconnect on purpose: the state is `disconnected` at once and no attempt follows. The socket
   * is closed with a close frame (GOING_AWAY_CLOSE_CODE), so the service sees this connection end
   * before a later sign-in with this registration (issue #2193). The promise settles once the
   * service has answered the close, or after CLOSE_WAIT_MS, when the socket is dropped. It never
   * rejects. Called again while that close is under way, it returns the same wait.
   */
  disconnect(): Promise<void> {
    this.destroyed = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    const opened = this.opened;
    const closed = this.closeSocket();
    // Disconnected on purpose: not a flap, not displaced, and no record of either for listeners.
    this.flapCloses = 0;
    this.flapSince = null;
    this.displacedSince = null;
    this.displacedTries = 0;
    this.clearCurveHoldTimer();
    this.setState('disconnected', 'disconnect() called');
    this.lastFailure = null;
    this.reportClose(opened, { by: 'this side', cause: 'disconnected on purpose' });
    return closed;
  }

  /**
   * Issue #2193: tear the connection down as cleanup() does, but end an open socket with a close
   * frame and wait, bounded, for the service's answer. cleanup() destroys the h2 session while the
   * socket is still open, so its GOAWAY is written before the close frame. The duplex over the
   * socket is destroyed only once the socket has closed: `createWebSocketStream` terminates a
   * socket that is not CLOSED when its duplex is destroyed, and the close frame would go with it.
   */
  private closeSocket(): Promise<void> {
    const ws = this.ws;
    const wsStream = this.wsStream;
    if (ws === null || ws.readyState !== WebSocket.OPEN) {
      this.cleanup();
      // A close already under way is what a second disconnect() waits for, not nothing.
      return this.closing ?? Promise.resolve();
    }
    // Detached first: cleanup() leaves this socket alone, and its late events are stale.
    this.ws = null;
    this.wsStream = null;
    // A write refused while the socket closes ends the duplex; heard here, it is not thrown.
    wsStream?.on('error', () => {});
    this.cleanup();
    const closing = new Promise<void>((resolve) => {
      let settled = false;
      const settle = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wsStream?.destroy();
        if (this.closing === closing) this.closing = null;
        resolve();
      };
      const timer = setTimeout(() => {
        ws.terminate();
        settle();
      }, CLOSE_WAIT_MS);
      ws.once('close', settle);
      ws.close(GOING_AWAY_CLOSE_CODE, GOING_AWAY_CLOSE_REASON);
    });
    this.closing = closing;
    return closing;
  }

  /**
   * Why the tunnel is not connected: the reason the last attempt failed, until it connects
   * again or is disconnected on purpose; `null` otherwise. Already sanitized, like every
   * state reason.
   */
  getLastFailure(): string | null {
    return this.lastFailure;
  }

  /**
   * Reset the circuit breaker (e.g. after config change).
   * Allows reconnection after auth_failed state.
   */
  resetCircuitBreaker(): void {
    if (this.state === 'auth_failed') {
      this.destroyed = false;
      this.consecutiveFailures = 0;
      this.rateLimitCount = 0;
      this.authFailureLogged = false;
      // Cancelling the pending half-open retry without scheduling a fresh
      // attempt would leave a standalone caller worse off than before, so
      // reconnect here rather than relying on the caller to build a new client.
      this.clearReconnectTimer();
      this.setState('disconnected', 'circuit breaker reset', { failure: false });
      this.scheduleReconnect();
    }
  }

  /**
   * Set the tower metadata served at `GET /__tower/metadata`, which the cloud may poll
   * through the tunnel. Call before `connect()` to set initial metadata, or after to
   * update it. (The push to `POST /api/tower/metadata`, a route the cloud never had, is
   * gone: issue #1986.)
   */
  sendMetadata(metadata: TowerMetadata): void {
    this._pendingMetadata = metadata;
  }

  /** Stored metadata for serving via GET /__tower/metadata */
  private _pendingMetadata: TowerMetadata | null = null;

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.nextAttemptAt = null;
    this.nextAttemptImmediate = false;
  }

  /** Run `attempt` after `delay`, replacing any pending attempt, and say when (`getNextAttemptAt`). */
  private setReconnectTimer(delay: number, attempt: () => void): void {
    this.clearReconnectTimer();
    this.nextAttemptAt = Date.now() + delay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.nextAttemptAt = null;
      this.nextAttemptImmediate = false;
      attempt();
    }, delay);
  }

  /**
   * Issue #2180: a connection that reaches `connected` resets the back-off only after it has
   * lasted STABLE_CONNECTION_MS. Reset at sign-in, a service that closes each connection a moment
   * after it signs in held the Tower at `calculateBackoff(1)`, 2 to 3 s, for ever.
   */
  private armStableTimer(): void {
    this.clearStableTimer();
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      this.consecutiveFailures = 0;
      this.rateLimitCount = 0;
      this.flapCloses = 0;
      this.flapSince = null;
      // Displaced no longer; the slow curve's place is kept (armCurveHoldTimer).
      this.displacedSince = null;
    }, this.options.stableAfterMs ?? STABLE_CONNECTION_MS);
  }

  /** Issue #2180: forget the slow curve's place once a connection has held DISPLACED_CURVE_HOLD_MS. */
  private armCurveHoldTimer(): void {
    this.clearCurveHoldTimer();
    if (this.displacedTries === 0) return;
    this.curveHoldTimer = setTimeout(() => {
      this.curveHoldTimer = null;
      this.displacedTries = 0;
    }, DISPLACED_CURVE_HOLD_MS);
  }

  private clearCurveHoldTimer(): void {
    if (this.curveHoldTimer) {
      clearTimeout(this.curveHoldTimer);
      this.curveHoldTimer = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  /**
   * Schedule the next connect attempt.
   *
   * Callers increment `consecutiveFailures` *before* calling this (#1372).
   * Previously the pong-timeout and close paths incremented first while the
   * error and auth paths incremented after, so the same failure drew a
   * different delay depending on which event happened to surface it — and for
   * a WebSocket an `error` is always followed by a `close`, making that
   * arbitrary. Unified on increment-first (what the majority of paths already
   * did); the error path's first retry moves ~1.5s → ~2.5s.
   *
   * `immediate` (issue #2444): only the close of a connection that had lasted asks for it. It
   * changes the delay alone, to within IMMEDIATE_RETRY_SPREAD_MS, and every guard above decides
   * first. The counter is left as the caller set it, so a failed try goes on along the curve.
   */
  private scheduleReconnect({ immediate = false }: { immediate?: boolean } = {}): void {
    if (this.destroyed) return;
    if (this.displacedSince !== null) {
      this.scheduleDisplacedRetry();
      return;
    }
    if (this.isParked()) return;
    const delay = immediate ? Math.floor(Math.random() * IMMEDIATE_RETRY_SPREAD_MS) : calculateBackoff(this.consecutiveFailures);
    this.setReconnectTimer(delay, () => {
      if (!this.destroyed && !this.isParked()) {
        this.doConnect();
      }
    });
    this.nextAttemptImmediate = immediate;
  }

  /** Issue #2444: one close line for a socket that opened, once its next try (if any) is scheduled. */
  private reportClose(opened: OpenedSocket | null, end: TunnelEnd): void {
    const onClose = this.options.onClose;
    if (opened === null || !onClose) return;
    const now = Date.now();
    try {
      onClose({
        ...end,
        livedMs: now - opened.at,
        lastPongAgoMs: opened.lastPongAt === null ? null : now - opened.lastPongAt,
        nextTryInMs: this.nextAttemptAt === null ? null : this.nextAttemptAt - now,
        immediate: this.nextAttemptImmediate,
      });
    } catch {
      // A listener's fault is not the tunnel's.
    }
  }

  /**
   * Issue #2180: the next try of a displaced Tower, on the slow curve only. Every failed attempt
   * while displaced comes here (through `scheduleReconnect`), so the curve never starts over
   * until a connection lasts.
   */
  private scheduleDisplacedRetry(): void {
    if (this.destroyed || this.displacedSince === null) return;
    this.setReconnectTimer(displacedRetryDelay(this.displacedTries), () => {
      if (this.destroyed || this.state === 'auth_failed' || this.state === 'deregistered') return;
      this.displacedTries++;
      this.doConnect(`retry ${this.displacedTries} after another Tower took this registration`);
    });
  }

  /**
   * Auth or displacement parked the client: only the breaker's half-open, a displaced Tower's
   * slow retry (or nothing) may reconnect.
   */
  private isParked(): boolean {
    return this.state === 'auth_failed' || this.state === 'deregistered' || this.state === 'displaced';
  }

  private clearConnectTimeout(): void {
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
  }

  /** Returns when the socket it ends had opened, and its last pong, for the close line (issue #2444). */
  private cleanup(): OpenedSocket | null {
    const opened = this.opened;
    this.opened = null;
    this.stopHeartbeat();
    this.clearConnectTimeout();

    // The session's secret dies with the connection (contract section 1). A request still
    // being read on it fails step 2 from now on.
    if (this.session) {
      this.session.secret = null;
      this.session.statementIds.clear();
      this.session = null;
    }

    if (this.h2Session && !this.h2Session.destroyed) {
      this.h2Session.destroy();
    }
    this.h2Session = null;

    if (this.h2Server) {
      this.h2Server.close();
    }
    this.h2Server = null;

    if (this.wsStream) {
      this.wsStream.destroy();
    }
    this.wsStream = null;

    // Detach *before* closing. `close()` on a CONNECTING socket aborts the
    // handshake and emits `error`; `ws` currently defers that via
    // process.nextTick, but if it ever emitted synchronously the handler would
    // still see `ws === this.ws`, run handleConnectionError, and overwrite the
    // caller's reason — the watchdog's "connect timeout" would be swallowed by
    // the same-state check in setState. Nulling first makes every late event
    // from this socket hit the stale guard regardless of when it fires.
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      ws.close();
    }
    return opened;
  }

  private startHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();
    this.heartbeatWs = ws;

    this.pingInterval = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;

      this.pongReceived = false;
      try {
        ws.ping();
      } catch {
        // ws.ping() can throw if the socket is in a transitional state.
        // Fall through to arm the pong timeout — it will trigger reconnect
        // if the socket remains unresponsive.
      }

      this.pongTimeout = setTimeout(() => {
        if (!this.pongReceived && ws === this.ws) {
          console.warn('Tunnel heartbeat: pong timeout, reconnecting');
          const opened = this.cleanup();
          this.consecutiveFailures++;
          this.setState('disconnected', `heartbeat pong timeout after ${PONG_TIMEOUT_MS}ms`);
          this.scheduleReconnect();
          this.reportClose(opened, { by: 'this side', cause: `no pong within ${PONG_TIMEOUT_MS} ms` });
        }
      }, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);

    ws.on('pong', () => {
      this.pongReceived = true;
      if (this.opened && ws === this.ws) this.opened.lastPongAt = Date.now();
      if (this.pongTimeout) {
        clearTimeout(this.pongTimeout);
        this.pongTimeout = null;
      }
    });
  }

  private stopHeartbeat(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.pongTimeout) {
      clearTimeout(this.pongTimeout);
      this.pongTimeout = null;
    }
    if (this.heartbeatWs) {
      this.heartbeatWs.removeAllListeners('pong');
      this.heartbeatWs = null;
    }
  }

  private doConnect(reason = 'connect attempt started'): void {
    this.setState('connecting', reason);

    // A synchronous throw anywhere in here — `new URL()` on a malformed
    // serverUrl, or the WebSocket constructor — would otherwise leave the
    // client in `connecting` with no watchdog armed, the very wedge this fix
    // exists to prevent. URL construction must stay inside the guard.
    let ws: WebSocket;
    try {
      // `perMessageDeflate: false` (#1677): a documented guard, not an active
      // fix. The relay's /tunnel WebSocket server currently runs `ws` defaults
      // (deflate off), verified with codev-cloud 2026-09-14, so the extension is
      // never negotiated and declining it here is a no-op today. It is kept
      // deliberately: the `ws` client offers deflate by default, so if the relay
      // server ever enables it, an accepted offer would CPU-inflate every large
      // H2 DATA frame multiplexed over this single tunnel on the event loop,
      // delaying the small outbound frames it must interleave. Declining the
      // offer means the tower never pays that cost regardless of the relay's
      // config, and it costs nothing here since the payloads are already binary.
      ws = new WebSocket(buildTunnelWsUrl(this.options.serverUrl), {
        perMessageDeflate: false,
      });
    } catch (err) {
      this.consecutiveFailures++;
      this.setState('disconnected', `websocket construction failed: ${(err as Error).message}`);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    // Watchdog (#1372): tear down and reschedule any attempt that neither
    // completes the handshake nor answers auth within CONNECT_TIMEOUT_MS.
    // Covers both silent-hang phases — no `error`/`close` event is emitted on
    // a half-open path, so this is the only thing that unsticks `connecting`.
    this.clearConnectTimeout();
    this.connectTimeout = setTimeout(() => {
      this.connectTimeout = null;
      if (ws !== this.ws || this.state !== 'connecting') return;
      console.warn(`Tunnel: connect attempt timed out after ${CONNECT_TIMEOUT_MS}ms, retrying`);
      const opened = this.cleanup();
      this.consecutiveFailures++;
      this.setState('disconnected', `connect timeout after ${CONNECT_TIMEOUT_MS}ms`);
      this.scheduleReconnect();
      this.reportClose(opened, { by: 'this side', cause: `connect attempt timed out after ${CONNECT_TIMEOUT_MS} ms` });
    }, CONNECT_TIMEOUT_MS);

    ws.on('open', () => {
      this.onWsOpen(ws);
    });

    ws.on('error', (err: Error) => {
      // Ignore events from stale WebSockets (e.g. after disconnect + reconnect)
      if (ws !== this.ws) return;
      this.handleConnectionError(err, { socketError: true });
    });

    ws.on('close', (code: number, reasonBuf: Buffer) => {
      // Ignore events from stale WebSockets (e.g. after disconnect + reconnect)
      if (ws !== this.ws) return;
      if (this.state === 'connected' || this.state === 'connecting') {
        // Issue #2444: a connection that had lasted (its stable timer fired, the flapping rule's own
        // boundary), read before setState clears the timer. A far side that asks to be tried later
        // (1013) is answered on the curve, as before.
        const atOnce = this.state === 'connected' && this.stableTimer === null && code !== TRY_AGAIN_LATER_CLOSE_CODE;
        const reasonText = reasonBuf?.length ? sanitizeRemoteDetail(reasonBuf.toString()) : '';
        const end = { by: 'far side', code, reason: reasonText } as const;
        const detail = reasonText ? `: ${reasonText}` : '';
        // Load-bearing (issue #2161): cleanup() runs here, synchronously, inside this same
        // 'close' event. The duplex from createWebSocketStream delivers EOF a tick after it;
        // were the h2 session still alive then, Node would auto-end the socket under it
        // (allowHalfOpen: false) and the session's next write (a SETTINGS ACK, the GOAWAY of
        // a later destroy()) would land on that pending shutdown and throw an uncaught
        // ERR_INTERNAL_ASSERTION (JSStreamSocket.doWrite), which exits Tower. Left open, that
        // is a race on every Node measured, and recent releases lose it often; tearing down
        // here closes it. Deferring this teardown (a timer, an await, a later event) reopens
        // it. bugfix-2161-tunnel-teardown.test.ts pins it.
        const opened = this.cleanup();
        // Issue #2180: the service replaced this connection with another Tower's sign-in under
        // the same registration. Reconnecting at once would displace that Tower in turn, so
        // retry on the slow curve only. The stale guard above keeps a close on a socket already
        // given up out of here.
        if (code === DISPLACED_CLOSE_CODE && reasonBuf?.toString() === DISPLACED_CLOSE_REASON) {
          this.displacedSince ??= Date.now();
          this.setState('displaced', `another Tower signed in with this registration (code ${code}: ${DISPLACED_CLOSE_REASON})`);
          this.scheduleDisplacedRetry();
          this.reportClose(opened, end);
          return;
        }
        this.consecutiveFailures++;
        this.setState('disconnected', `websocket closed (code ${code}${detail})`);
        // Issue #2444: losing a working connection is no failed attempt; waiting the curve's first
        // step after it only lengthened the outage. One immediate try per connection that lasted.
        this.scheduleReconnect({ immediate: atOnce });
        this.reportClose(opened, end);
      }
    });
  }

  private onWsOpen(ws: WebSocket): void {
    // Ignore a stale socket (e.g. one the connect watchdog already tore down)
    if (ws !== this.ws) return;
    this.opened = { at: Date.now(), lastPongAt: null };

    // Send JSON auth message (TICK-001 protocol). Its `peer` field (Spec 1967) states the
    // protocol and the switch as it stands now, so every reconnect announces the switch
    // afresh. A switch that cannot be read fails this attempt rather than state a guess.
    let auth: string;
    try {
      const peer = this.options.peer;
      auth = JSON.stringify({
        type: 'auth',
        apiKey: this.options.apiKey,
        ...(peer ? { peer: buildPeerHandshake(peer.remoteMessaging()) } : {}),
      });
    } catch (err) {
      this.handleConnectionError(new Error(`remote-messaging switch unreadable: ${(err as Error).message}`));
      return;
    }
    ws.send(auth);

    // Wait for auth response
    const onMessage = (data: WebSocket.RawData) => {
      ws.removeListener('message', onMessage);

      // The watchdog tears attempts down mid-flight, so an `auth_ok` queued
      // before cleanup can still arrive here. Without this guard it would
      // resurrect a dead socket: startH2Server() would clobber the h2 handles
      // and flip the state back to `connected` while a reconnect is pending.
      if (ws !== this.ws) return;

      const text = data.toString();
      let msg: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
        msg = parsed as Record<string, unknown>;
      } catch {
        this.handleConnectionError(new Error(unreadableAuthResponse(text)));
        return;
      }

      // An `auth_ok` carries the session secret, so nothing below echoes the response.
      try {
        if (msg.type === 'auth_ok') {
          if (authOkRepeatsSecret(msg)) {
            this.handleConnectionError(new Error('auth_ok not used: a field repeats its session secret (not shown)'));
            return;
          }
          this.options.towerId = msg.towerId as string;
          const session = this.openSession(msg, readRelayOffer(msg));
          this.session = session;
          this.emitAuthOk({
            towerId: msg.towerId as string,
            slug: session.slug ?? undefined,
            name: typeof msg.name === 'string' && msg.name ? msg.name : undefined,
            relay: session.relay,
          });
          this.startH2Server(ws, session);
        } else if (msg.type === 'auth_error') {
          this.handleAuthError(typeof msg.reason === 'string' && msg.reason ? msg.reason : 'unknown');
        } else {
          this.handleConnectionError(new Error(`unexpected auth response type: ${shownAuthType(msg.type)}`));
        }
      } catch (err) {
        this.handleConnectionError(new Error(`auth response not handled (${errorKind(err)})`));
      }
    };

    ws.on('message', onMessage);
  }

  /**
   * A new connection's peer state, from its `auth_ok` (Spec 1967, contract section 1):
   * its own id and name, and the relay as the TLS rule allows this Tower to take it.
   */
  private openSession(authOk: Record<string, unknown>, offer: RelayOffer): TunnelSession {
    const taken = takeRelay(offer, new URL(buildTunnelWsUrl(this.options.serverUrl)), this.options.peer !== undefined);
    return {
      id: randomUUID(),
      // An id that is not a string matches no statement's `toTowerId` (step 5).
      towerId: typeof authOk.towerId === 'string' ? authOk.towerId : '',
      slug: typeof authOk.slug === 'string' && authOk.slug ? authOk.slug : null,
      relay: taken.relay,
      relayProtocols: taken.protocols,
      secret: taken.secret,
      statementIds: new Map(),
    };
  }

  private emitAuthOk(identity: TunnelIdentity): void {
    for (const listener of this.authOkListeners) {
      try {
        listener(identity);
      } catch {
        // Ignore listener errors
      }
    }
  }

  private handleAuthError(reason: string): void {
    const opened = this.cleanup();
    const end = { by: 'this side', cause: `sign-in refused (${sanitizeRemoteDetail(reason)})` } as const;
    this.consecutiveFailures++;

    if (reason === 'invalid_api_key' && this.hasConnected) {
      // This key connected earlier in this client's life and the cloud now
      // rejects it: the tower was deleted in the cloud or its key replaced by a
      // newer registration (Issue #1871). Retrying cannot succeed, so stop.
      this.clearReconnectTimer();
      this.setState('deregistered', 'auth rejected: invalid_api_key after a successful connection');
      this.reportClose(opened, end);
      return;
    }

    if (reason === 'invalid_api_key') {
      // A revoked key re-parks here every AUTH_RETRY_INTERVAL_MS. Raise the
      // alarm once; tag later re-parks so the tower logs them quietly instead
      // of crying wolf every 15 minutes.
      const repeat = this.authFailureLogged;
      this.setState(
        'auth_failed',
        repeat
          ? `auth rejected: invalid_api_key (${AUTH_RETRY_FAILED_MARKER})`
          : 'auth rejected: invalid_api_key'
      );
      if (!repeat) {
        this.authFailureLogged = true;
        console.error(
          "Cloud connection failed: API key is invalid or revoked. Run 'afx tower connect --reauth' to update credentials."
        );
      }
      // Circuit breaker: park, but half-open on a long interval (#1372) so a
      // misclassified auth error during a network blip isn't a permanent outage.
      this.scheduleAuthRetry();
      this.reportClose(opened, end);
      return;
    }

    // Transient errors: rate_limited, internal_error, etc.
    this.setState('disconnected', reason === 'rate_limited' ? RATE_LIMITED_FAILURE : `auth rejected: ${sanitizeRemoteDetail(reason)}`);

    // A displaced Tower's retry refused as rate limited stays on the slow curve (scheduleReconnect).
    if (reason === 'rate_limited' && this.displacedSince === null) {
      this.rateLimitCount++;
      // First rate limit: 60s. Subsequent: 5 minutes (per spec).
      const delay = this.rateLimitCount <= 1 ? 60_000 : 300_000;
      this.setReconnectTimer(delay, () => {
        if (!this.destroyed) this.doConnect();
      });
    } else {
      this.scheduleReconnect();
    }
    this.reportClose(opened, end);
  }

  /**
   * Half-open the auth circuit breaker (#1372): after AUTH_RETRY_INTERVAL_MS,
   * leave `auth_failed` and try once more. A genuinely revoked key fails again
   * and re-parks here, so the cost is one round-trip per interval.
   */
  private scheduleAuthRetry(): void {
    if (this.destroyed) return;
    this.setReconnectTimer(AUTH_RETRY_INTERVAL_MS, () => {
      if (this.destroyed || this.state !== 'auth_failed') return;
      this.setState('disconnected', 'auth circuit breaker half-open, retrying', { failure: false });
      this.doConnect();
    });
  }

  /** `socketError`: from the socket's own `error` event, not this side refusing what arrived (issue #2444). */
  private handleConnectionError(err: Error, { socketError = false }: { socketError?: boolean } = {}): void {
    const opened = this.cleanup();
    if (this.isParked()) return; // Don't override circuit breaker
    this.consecutiveFailures++;
    // Choke point: some errors originate from the relay (e.g. `ws`'s
    // "Unexpected server response: <status>"), so sanitize here too.
    const error = sanitizeRemoteDetail(err.message);
    this.setState('disconnected', `connection error: ${error}`);
    this.scheduleReconnect();
    this.reportClose(opened, socketError ? { by: 'socket error', error } : { by: 'this side', cause: `connection error: ${error}` });
  }

  private startH2Server(ws: WebSocket, session: TunnelSession): void {
    // Belt and braces alongside the onWsOpen guard — never build h2 state on a
    // socket the client has already moved on from.
    if (ws !== this.ws) return;

    // Convert WebSocket to a Node.js duplex stream
    const wsStream = createWebSocketStream(ws);
    this.wsStream = wsStream;

    // Create an HTTP/2 server (plaintext — TLS is handled by the WebSocket layer)
    // Enable extended CONNECT for WebSocket proxying (RFC 8441)
    const h2Server = http2.createServer({
      settings: {
        enableConnectProtocol: true,
        // Per-stream receive window advertised to the relay (#1677).
        initialWindowSize: TUNNEL_H2_STREAM_WINDOW_SIZE,
      },
    });
    this.h2Server = h2Server;

    h2Server.on('session', (h2Session: http2.ServerHttp2Session) => {
      // The session lands a tick later; the attempt may have been torn down since.
      if (ws !== this.ws) {
        h2Session.destroy();
        return;
      }
      this.h2Session = h2Session;
      // Raise the connection-level receive window above one stream's window so a
      // large transfer can't consume the whole session window and starve a small
      // RPC on the other stream (#1677).
      h2Session.setLocalWindowSize(TUNNEL_H2_SESSION_WINDOW_SIZE);
      this.setState('connected', 'h2 session established');
      this.startHeartbeat(ws);
    });

    // Every stream is bound to the session it arrived on, so a request is verified under
    // that session's secret and no other.
    h2Server.on('stream', (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
      this.handleH2Stream(stream, headers, session);
    });

    h2Server.on('error', () => {
      // H2 server error — will be handled by ws close
    });

    // Emit the duplex stream as a connection to the H2 server
    // This is the "role reversal" — the H2 server runs over an outbound WebSocket
    h2Server.emit('connection', wsStream);
  }

  private handleH2Stream(
    stream: http2.ServerHttp2Stream,
    headers: http2.IncomingHttpHeaders,
    session: TunnelSession,
  ): void {
    const method = headers[':method'] as string;
    const path = headers[':path'] as string;
    const protocol = headers[':protocol'] as string | undefined;

    // A stream the far side resets with an error code emits 'error'; with no listener that is
    // an uncaught exception, which exits Tower (#2161). Each path below adds its own handling
    // (the proxy destroys its local request, the WebSocket path its socket); this one is
    // there from the stream's first moment, whatever the path is still waiting on.
    stream.on('error', () => {});

    // The peer entry point first (Spec 1967): nothing at or under its path is ever proxied.
    if (path && isUnderPeerEntryPath(path)) {
      this.answerPeerRequest(stream, headers, session).catch((err: unknown) => {
        console.warn(`Tunnel: peer entry point failed (${errorKind(err)}); the request was reset unanswered`);
        if (!stream.destroyed) stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      });
      return;
    }

    // Check blocklist
    if (path && isBlockedPath(path)) {
      if (!canRespond(stream)) return;
      stream.respond({
        ':status': 403,
        'content-type': 'application/json',
      });
      stream.end(JSON.stringify({ error: 'Forbidden: tunnel management endpoints are local-only' }));
      return;
    }

    // Handle metadata requests from the server
    if (method === 'GET' && path === TOWER_METADATA_PATH) {
      if (!canRespond(stream)) return;
      stream.respond({
        ':status': 200,
        'content-type': 'application/json',
      });
      stream.end(JSON.stringify(this._pendingMetadata ?? { workspaces: [], terminals: [] }));
      return;
    }

    // Handle WebSocket CONNECT (RFC 8441)
    if (method === 'CONNECT' && protocol === 'websocket') {
      this.handleWebSocketConnect(stream, headers);
      return;
    }

    // Regular HTTP proxy
    this.proxyHttpRequest(stream, headers, method, path);
  }

  /**
   * The peer entry point (Spec 1967, contract section 5): steps 1 to 8, in order, for a
   * request at or under `/__tower/peer` on the tunnel session it arrived on.
   *
   * - Step 1's method and path are checked here; the rest of step 1 and steps 2 to 7 are
   *   `contract.ts`'s, under this session's secret and this Tower's id and clock.
   * - Step 8, the statement-id memory, is this session's. From there the statement is used
   *   up, whatever happens to it next.
   * - A request that passes all eight goes to the Tower's handler, and its answer is sent.
   *   One that fails gets the contract's answer for that step: `not-verified`, or `refused`
   *   with `unsupported-version` or `clock-skew`.
   *
   * Nothing here stores anything. Every request produces exactly one entry event.
   */
  private async answerPeerRequest(
    stream: http2.ServerHttp2Stream,
    headers: http2.IncomingHttpHeaders,
    session: TunnelSession,
  ): Promise<void> {
    stream.on('error', () => {
      // A stream the cloud resets ends here; the request's event is emitted below.
    });
    const peer = this.options.peer;
    const now = peer?.now ?? Date.now;

    // Step 1, the part only the tunnel client sees: exactly `POST /__tower/peer`.
    if (headers[':method'] !== 'POST' || headers[':path'] !== PEER_ENTRY_PATH) {
      this.emitEntryEvent(session, { outcome: 'not-verified', step: 1 }, NO_FACTS, now());
      sendPeerAnswer(stream, notVerified(), true);
      return;
    }

    // The answer is due PEER_RECEIVER_ANSWER_MS after the request arrived, and the body read
    // spends that time too (contract section 5).
    const answerBy = now() + PEER_RECEIVER_ANSWER_MS;
    const body = await readCappedBody(stream, PEER_MAX_PAYLOAD_BYTES, PEER_RECEIVER_ANSWER_MS);
    const receivedAt = now();
    if (body === 'stream-died') {
      // The stream died before its body ended: there is nothing to answer on.
      this.emitEntryEvent(session, { outcome: 'not-verified', step: 1 }, NO_FACTS, receivedAt);
      return;
    }
    if (body === 'deadline') {
      // Step 1 never completed: no whole body arrived in time to verify.
      this.emitEntryEvent(session, { outcome: 'not-verified', step: 1 }, NO_FACTS, receivedAt);
      sendPeerAnswer(stream, notVerified(), true);
      return;
    }

    // Steps 1 to 7. A client that did not state the protocol holds no secret: step 2 fails.
    const verification = verifyRelayedRequest({
      statementHeader: headers[PEER_HEADER.statement],
      macHeader: headers[PEER_HEADER.mac],
      body: body.bytes,
      sessionSecret: session.secret,
      receiverTowerId: session.towerId,
      now: receivedAt,
    });
    if (verification.verdict !== 'verified') {
      const stop = stoppedBy(verification);
      this.emitEntryEvent(session, stop.result, stop.facts, receivedAt);
      sendPeerAnswer(stream, stop.answer, body.overCap);
      return;
    }
    const { statement } = verification;
    const facts = statementFacts(statement);

    // Step 8.
    if (!useStatementId(session, statement.statementId, receivedAt)) {
      this.emitEntryEvent(session, { outcome: 'not-verified', step: 8 }, facts, receivedAt);
      sendPeerAnswer(stream, notVerified(), false);
      return;
    }

    this.emitEntryEvent(session, { outcome: 'handed-on', step: null }, facts, receivedAt);
    // A session holds a secret only when `peer` was given, so a verified request has a handler.
    const answer = await peer!.onVerifiedRequest({
      sessionId: session.id,
      receivedAt,
      answerBy,
      statement,
      payload: body.bytes,
    });
    sendPeerAnswer(stream, answer, false);
  }

  /** The audit hook. Its failure is logged and never changes the answer. */
  private emitEntryEvent(session: TunnelSession, result: PeerEntryResult, facts: PeerEntryFacts, at: number): void {
    const hook = this.options.peer?.onEntryEvent;
    if (!hook) return;
    try {
      hook({ ...result, ...facts, at, sessionId: session.id });
    } catch (err) {
      console.warn(`Tunnel: peer entry event not recorded (${errorKind(err)})`);
    }
  }

  private handleWebSocketConnect(stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders): void {
    const path = headers[':path'] as string || '/';

    // WebSocket CONNECT: proxy to local server. `stampLocalHeaders` rewrites
    // Host to localhost — Tower's Host guard (advisory GHSA-xvjp-7748-v88v)
    // rejects the tunnel's public authority — and stamps the marker and the key
    // in place of any the far side sent. The browser's own
    // `Sec-WebSocket-Protocol: codev-key.<KEY>` offer and its `Origin` are
    // forwarded untouched: the offer authenticates the upgrade, or, on a
    // terminal route, the stamp with Codev Cloud's `Origin` does (#2403).

    // Forward non-hop-by-hop headers from the H2 CONNECT to the local WS upgrade
    const forwardHeaders: Record<string, string | string[]> = {
      'Upgrade': 'websocket',
      'Connection': 'Upgrade',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
    };
    for (const [key, value] of Object.entries(headers)) {
      if (key.startsWith(':')) continue;
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      if (value !== undefined) {
        forwardHeaders[key] = value as string | string[];
      }
    }
    stampLocalHeaders(forwardHeaders, this.options.localPort);

    // Make HTTP/1.1 WebSocket upgrade request to localhost
    const wsReq = http.request({
      hostname: 'localhost',
      port: this.options.localPort,
      path,
      method: 'GET',
      headers: forwardHeaders,
    });

    wsReq.on('upgrade', (_res, socket, head) => {
      // Respond 200 to the H2 CONNECT
      if (!canRespond(stream)) { socket.destroy(); return; }
      stream.respond({ ':status': 200 });

      // If there's buffered data from upgrade, push it
      if (head.length > 0) {
        stream.write(head);
      }

      // Bidirectional pipe
      socket.pipe(stream);
      stream.pipe(socket);

      socket.on('error', () => { stream.destroy(); });
      stream.on('error', () => { socket.destroy(); });
      socket.on('close', () => { if (!stream.destroyed) stream.destroy(); });
      stream.on('close', () => { if (!socket.destroyed) socket.destroy(); });
    });

    // Handle non-upgrade responses (e.g. 404 for missing terminal). This path never reads the
    // CONNECT stream, and Node closes a stream it answered whole and never read with NO_ERROR,
    // so what the far side still sends cannot leave it open (unlike the proxy path, #2161).
    wsReq.on('response', (res) => {
      if (!canRespond(stream)) { res.resume(); return; }
      stream.respond({ ':status': res.statusCode || 502 });
      res.pipe(stream);
      res.on('error', () => failTunnelStream(stream, 502));
    });

    // Also fires after a relayed 'response' when the local socket then fails.
    wsReq.on('error', () => failTunnelStream(stream, 502));

    wsReq.end();
  }

  private proxyHttpRequest(
    stream: http2.ServerHttp2Stream,
    h2Headers: http2.IncomingHttpHeaders,
    method: string,
    path: string
  ): void {
    // Build HTTP/1.1 request headers, filtering H2 pseudo-headers and hop-by-hop
    const reqHeaders: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(h2Headers)) {
      if (key.startsWith(':')) continue; // Skip H2 pseudo-headers
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      if (value !== undefined) {
        reqHeaders[key] = value as string | string[];
      }
    }
    stampLocalHeaders(reqHeaders, this.options.localPort);

    const proxyReq = http.request(
      {
        hostname: 'localhost',
        port: this.options.localPort,
        path,
        method,
        headers: reqHeaders,
      },
      (proxyRes) => {
        // Filter hop-by-hop headers from response
        const responseHeaders: Record<string, string | string[] | number> = {
          ':status': proxyRes.statusCode ?? 500,
        };
        for (const [key, value] of Object.entries(proxyRes.headers)) {
          if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase()) && value !== undefined) {
            responseHeaders[key] = value;
          }
        }

        if (!canRespond(stream)) { proxyRes.resume(); return; }
        stream.respond(responseHeaders);
        proxyRes.pipe(stream);

        // The local answer broke off: the far side must see a failed answer.
        proxyRes.on('error', () => failTunnelStream(stream, 502));
      }
    );

    // Also fires after the answer has started, when the local socket then fails (a route
    // that answers and then resets, #2161): respond() again would throw and exit Tower.
    proxyReq.on('error', () => {
      failTunnelStream(stream, 502, JSON.stringify({ error: 'Bad Gateway: local server unavailable' }));
    });

    // Pipe request body
    stream.pipe(proxyReq);

    // The local request can close, with no error, before the upload on the tunnel stream has
    // ended: a local answer that is complete (its Content-Length reached) and says
    // `Connection: close`, as Tower's over-limit refusals do, makes Node's client end the socket
    // under the rest of the upload. The pipe then stops reading the stream, and a stream nobody
    // reads hangs half-open for good, holding its flow-control window (#2161). Answer if nothing
    // was, and discard the rest, bounded, as for a peer early refusal.
    proxyReq.on('close', () => {
      if (stream.readableEnded || stream.closed || stream.destroyed) return;
      if (!stream.headersSent) failTunnelStream(stream, 502, JSON.stringify({ error: 'Bad Gateway: local server unavailable' }));
      discardRestThenClose(stream);
    });

    stream.on('error', () => {
      if (!proxyReq.destroyed) proxyReq.destroy();
    });
  }
}
