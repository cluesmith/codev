/**
 * The Tower-to-Tower wire contract, protocol version 1 (Spec 1967, Wire Contract section,
 * revision 4). This is the ONE production module that speaks it:
 *
 * - the header names, and building and reading the relay headers;
 * - the tunnel handshake's fields, and the TLS rule for the cloud's transport;
 * - the statement: base64url, the MAC in constant time, R's steps 1 to 7, and the field
 *   rules of section 5 as one table, with the excluded code points written out as data;
 * - the payload: Decision 7's line endings and removals, literal UTF-8 serialisation, the
 *   field rules of section 4, and the payload hash;
 * - the answer: R's encoding, and S's reading of whatever comes back, including the mapping
 *   from an HTTP status to an outcome and who decided;
 * - the cloud's three routes as S calls them: their paths, the switch-state report's body,
 *   the listing read strictly, and what S makes of each route's answer;
 * - the order of S's own refusals, as a list of named checks.
 *
 * No other production file builds a contract header, parses a statement or maps a status
 * to an outcome (a structural test enforces it), so a correction from the cloud is a
 * change to this file and its tests. The shapes and the constants are in
 * `@cluesmith/codev-types` (`peer-wire.ts`).
 *
 * Statement ids already seen (R's step 8) are session state and live with the tunnel
 * session, not here.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIPv4 } from 'node:net';
import {
  PEER_COORDINATOR_ROLE,
  PEER_FRESHNESS_MS,
  PEER_MAX_ANSWER_BYTES,
  PEER_MAX_BODY_BYTES,
  PEER_MAX_DETAIL_CHARS,
  PEER_MAX_PAYLOAD_BYTES,
  PEER_MAX_ROLES,
  PEER_MAX_STATEMENT_HEADER_BYTES,
  PEER_MESSAGE_LIFETIME_MS,
  PEER_PROTOCOL_VERSION,
  PEER_PROTOCOLS_SPOKEN,
  PEER_QUERY_WHATS,
  PEER_READ_MAX_CURSOR_CHARS,
  PEER_READ_NAMES,
  PEER_ROLE_NAME_PATTERN,
  PEER_SENDER_CHECKS,
  type PeerAnswer,
  type PeerAnswerReason,
  type PeerCloudLimits,
  type PeerCloudRefusalReason,
  type PeerDiscoveredAddress,
  type PeerDiscoveredManager,
  type PeerHandshake,
  type PeerHeldReason,
  type PeerListedSwitchState,
  type PeerListing,
  type PeerListingTower,
  type PeerMessagePayload,
  type PeerOutcome,
  type PeerQueryPayload,
  type PeerReadName,
  type PeerReadPage,
  type PeerReceiverRefusalReason,
  type PeerRequestKind,
  type PeerRole,
  type PeerStatement,
  type PeerSwitchState,
  type PeerUnavailableReason,
  type PeerWireAddress,
  type PeerWireMachineManager,
  type PeerWireRecipient,
  type PeerWireSender,
  type PeerWireSenderAddress,
} from '@cluesmith/codev-types';
import { isAddressComponent, MAX_ADDRESS_LENGTH, parseTowerRef, tryFormatAddress } from '@cluesmith/codev-sdk/address';

// ===========================================================================
// Names on the wire
// ===========================================================================

/** Every header this protocol adds. All start with `x-codev-peer-`; all are lower-case. */
export const PEER_HEADER = {
  version: 'x-codev-peer-version',
  kind: 'x-codev-peer-kind',
  to: 'x-codev-peer-to',
  requestId: 'x-codev-peer-request-id',
  statement: 'x-codev-peer-statement',
  mac: 'x-codev-peer-mac',
  outcome: 'x-codev-peer-outcome',
} as const;

/** The one path C forwards peer traffic to, down R's tunnel: defined with the path rules, in the types package. */
export { PEER_ENTRY_PATH } from '@cluesmith/codev-types';

/** The media type of every payload and every answer. */
const JSON_MEDIA_TYPE = 'application/json';

/** The size of a session secret and of a MAC, in bytes. */
const SECRET_BYTES = 32;
const MAC_BYTES = 32;

// ===========================================================================
// Primitive rules
// ===========================================================================

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const CLOUD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** A Tower's slug as a statement carries it (`fromTowerSlug`). */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const HANDLE_PATTERN = /^[a-z][a-z0-9-]{0,62}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATEMENT_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
/** In a `u` regex a surrogate class matches only a surrogate that is not half of a pair. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const MIN_EMAIL_BYTES = 1;
const MAX_EMAIL_BYTES = 254;

const utf8Encoder = new TextEncoder();
/** Refuses invalid UTF-8 and keeps a leading byte-order mark, so JSON.parse refuses it too. */
const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/** A JSON number that is an integer in the range every party can represent exactly. */
function isJsonInteger(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function isWellFormedString(value: unknown): value is string {
  return typeof value === 'string' && !LONE_SURROGATE.test(value);
}

function matches(pattern: RegExp): (value: unknown) => boolean {
  return (value) => typeof value === 'string' && pattern.test(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Is `text` a UUID in canonical lower-case form, as a request id must be? */
export function isCanonicalUuid(text: unknown): text is string {
  return typeof text === 'string' && UUID_PATTERN.test(text);
}

// ===========================================================================
// Code point lists (data, fixed by the contract; they do not follow a Unicode version)
// ===========================================================================

/** An inclusive range of code points. */
type CodePointRange = readonly [first: number, last: number];

/**
 * What Decision 7 removes from a remote body, after its line-ending rule has turned CR LF,
 * a lone CR, U+2028 and U+2029 into line feeds. Tab and line feed are kept.
 */
export const REMOTE_BODY_REMOVED_CODE_POINTS: readonly CodePointRange[] = [
  [0x0000, 0x0008], // C0 controls before tab
  [0x000b, 0x001f], // C0 controls after line feed
  [0x007f, 0x009f], // DEL and the C1 controls
  [0x00ad, 0x00ad], // soft hyphen
  [0x061c, 0x061c], // Arabic letter mark
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200f], // zero-width space, non-joiner, joiner, the two direction marks
  [0x202a, 0x202e], // the embedding and override controls
  [0x2060, 0x2064], // word joiner and the invisible operators
  [0x2066, 0x2069], // the isolate controls
  [0xfeff, 0xfeff], // byte-order mark, zero-width no-break space
];

/**
 * The excluded code points for `fromOwnerEmail` [r2-C], one entry per line of the
 * contract's list: Decision 7's removals plus the four it keeps or converts (tab, line
 * feed, U+2028, U+2029), because the value reaches a header line in stage 3. The same
 * list is what S strips from an answer's `detail` before printing it.
 */
export const EXCLUDED_CODE_POINTS: readonly CodePointRange[] = [
  [0x0000, 0x001f], // all C0 controls, tab and line feed included
  [0x007f, 0x009f], // DEL and the C1 controls
  [0x00ad, 0x00ad], // soft hyphen
  [0x061c, 0x061c], // Arabic letter mark
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200f], // zero-width space, non-joiner, joiner, the two direction marks
  [0x2028, 0x2029], // line separator, paragraph separator
  [0x202a, 0x202e], // the embedding and override controls
  [0x2060, 0x2064], // word joiner and the invisible operators
  [0x2066, 0x2069], // the isolate controls
  [0xfeff, 0xfeff], // byte-order mark, zero-width no-break space
];

function codePointClass(ranges: readonly CodePointRange[]): string {
  const hex = (codePoint: number) => `\\u{${codePoint.toString(16)}}`;
  return `[${ranges.map(([first, last]) => (first === last ? hex(first) : `${hex(first)}-${hex(last)}`)).join('')}]`;
}

const REMOVED_PATTERN = new RegExp(codePointClass(REMOTE_BODY_REMOVED_CODE_POINTS), 'gu');
const EXCLUDED_PATTERN = new RegExp(codePointClass(EXCLUDED_CODE_POINTS), 'u');
const EXCLUDED_PATTERN_GLOBAL = new RegExp(codePointClass(EXCLUDED_CODE_POINTS), 'gu');
const LINE_ENDINGS = /\r\n|\r|\u2028|\u2029/g;

/**
 * Decision 7's line-ending rule and removals, in that order. S applies them before it
 * serialises a payload; R applies them again (with its frame-marker rule) before storing.
 */
export function normalizeRemoteBody(text: string): string {
  return text.replace(LINE_ENDINGS, '\n').replace(REMOVED_PATTERN, '');
}

const LONE_SURROGATES = /[\uD800-\uDFFF]/gu;

/**
 * `text` without the excluded code points and without lone surrogates: what the receiving Tower
 * does to every string a read carries (Spec 2125 section 6, "Bounds").
 */
export function withoutExcludedCodePoints(text: string): string {
  return text.replace(LONE_SURROGATES, '').replace(EXCLUDED_PATTERN_GLOBAL, '');
}

/** Does `text` hold an excluded code point or a lone surrogate? The asking Tower refuses a read string that does. */
export function holdsExcludedCodePoint(text: string): boolean {
  return EXCLUDED_PATTERN.test(text) || LONE_SURROGATE.test(text);
}

/** An answer's `detail`, made safe to print: no excluded code point, at most 500 characters. */
export function printableDetail(detail: string): string {
  return capCodePoints(detail.replace(EXCLUDED_PATTERN_GLOBAL, ''), PEER_MAX_DETAIL_CHARS);
}

/** Characters, as the contract counts them for `detail`, are code points. */
function codePointLength(text: string): number {
  return Array.from(text).length;
}

function capCodePoints(text: string, max: number): string {
  const codePoints = Array.from(text);
  return codePoints.length <= max ? text : codePoints.slice(0, max).join('');
}

// ===========================================================================
// base64url, the MAC and the hash
// ===========================================================================

/** RFC 4648 §5 base64url, without padding. */
export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
}

/**
 * Strict RFC 4648 §5 base64url without padding: only the alphabet, a possible length, and
 * the one canonical spelling of its bytes. `null` for anything else. (Node's own decoder
 * skips characters it does not know, which this must not.)
 */
export function decodeBase64Url(text: string): Uint8Array | null {
  if (!BASE64URL_PATTERN.test(text) || text.length % 4 === 1) return null;
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text) return null;
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The session secret from `auth_ok.relay.sessionSecret`: 32 bytes, or `null`. */
export function decodeSessionSecret(value: unknown): Uint8Array | null {
  if (typeof value !== 'string') return null;
  const bytes = decodeBase64Url(value);
  return bytes !== null && bytes.length === SECRET_BYTES ? bytes : null;
}

/** base64url of HMAC-SHA-256(key = secret, message = statement bytes): `x-codev-peer-mac`. */
export function computeStatementMac(secret: Uint8Array, statementBytes: Uint8Array): string {
  return createHmac('sha256', secret).update(statementBytes).digest('base64url');
}

/** The SHA-256 of exactly these bytes, lowercase hex: a statement's `payloadSha256`. */
export function payloadSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function macVerifies(secret: Uint8Array, statementBytes: Uint8Array, mac: Uint8Array): boolean {
  if (mac.length !== MAC_BYTES) return false;
  const expected = createHmac('sha256', secret).update(statementBytes).digest();
  return timingSafeEqual(expected, mac);
}

// ===========================================================================
// Section 1: the tunnel handshake, and the TLS rule
// ===========================================================================

/** The `peer` field of this Tower's `auth`: the versions it speaks, and its switch as it stands. */
export function buildPeerHandshake(remoteMessaging: PeerSwitchState): PeerHandshake {
  return { protocols: [...PEER_PROTOCOLS_SPOKEN], remoteMessaging };
}

/**
 * What an `auth_ok` says of a relay, read strictly. Whether the secret may be kept is the
 * TLS rule's ({@link isSecureCloudTransport}), applied by the tunnel client, which knows
 * the transport.
 *
 * - `absent`: no `relay` field, a cloud that predates the contract;
 * - `null`: `relay: null`, a cloud that explicitly has none;
 * - `malformed`: a `relay` that is not an object whose `protocols` is an array of positive
 *   integers and whose `sessionSecret` is 32 bytes in strict base64url;
 * - `unsupported`: a relay for no version this Tower speaks;
 * - `offered`: a relay this Tower can use, with the session's secret.
 */
export type RelayOffer =
  | { relay: 'absent' | 'null' | 'malformed' }
  | { relay: 'unsupported'; protocols: number[] }
  | { relay: 'offered'; protocols: number[]; secret: Uint8Array };

/** The `relay` field of an `auth_ok` message (section 1). A Tower infers a relay from nothing else. */
export function readRelayOffer(authOk: Readonly<Record<string, unknown>>): RelayOffer {
  if (!Object.hasOwn(authOk, 'relay')) return { relay: 'absent' };
  const relay = authOk.relay;
  if (relay === null) return { relay: 'null' };
  if (!isPlainObject(relay) || !Array.isArray(relay.protocols) || !relay.protocols.every((v) => isJsonInteger(v, 1))) {
    return { relay: 'malformed' };
  }
  const secret = decodeSessionSecret(relay.sessionSecret);
  if (secret === null) return { relay: 'malformed' };
  const protocols = [...(relay.protocols as number[])];
  if (!protocols.some((v) => PEER_PROTOCOLS_SPOKEN.includes(v))) return { relay: 'unsupported', protocols };
  return { relay: 'offered', protocols, secret };
}

/**
 * The contract's TLS rule: a Tower accepts a session secret only on a `wss:` tunnel, and
 * makes the calls of sections 2 to 4 only over `https:`, unless the cloud's host is a
 * loopback address (tests). A cloud reached any other way is treated as having no relay.
 */
export function isSecureCloudTransport(url: URL): boolean {
  return url.protocol === 'wss:' || url.protocol === 'https:' || isLoopbackHostname(url.hostname);
}

/**
 * `localhost`, an address in 127.0.0.0/8, or `::1`, as a parsed URL spells its host (the
 * parser has already turned `127.1` or `0x7f.0.0.1` into dotted-quad form). Anything else,
 * an IPv4-mapped IPv6 address included, is not loopback here: the rule fails closed.
 */
function isLoopbackHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return true;
  return isIPv4(hostname) && hostname.startsWith('127.');
}

// ===========================================================================
// Strict JSON objects
// ===========================================================================

type JsonObjectResult = { ok: true; value: Record<string, unknown>; duplicateKeys: boolean } | { ok: false };

/**
 * Bytes that are valid UTF-8 and parse as one JSON object. Also reports whether any
 * object in it repeats a key, which JSON.parse silently resolves to the last one.
 */
function parseJsonObject(bytes: Uint8Array): JsonObjectResult {
  let text: string;
  let value: unknown;
  try {
    text = strictUtf8Decoder.decode(bytes);
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!isPlainObject(value)) return { ok: false };
  return { ok: true, value, duplicateKeys: hasDuplicateKeys(text) };
}

/**
 * Does any object in this text repeat a key (compared after unescaping)? The text has
 * already parsed as JSON, so a scan of its strings and brackets is enough.
 */
function hasDuplicateKeys(json: string): boolean {
  /** One entry per open bracket: the keys seen so far for an object, `null` for an array. */
  const open: Array<Set<string> | null> = [];
  let expectingKey = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === '"') {
      let end = i + 1;
      while (json[end] !== '"') end += json[end] === '\\' ? 2 : 1;
      const keys = open[open.length - 1];
      if (expectingKey && keys) {
        const key = JSON.parse(json.slice(i, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
        expectingKey = false;
      }
      i = end;
    } else if (c === '{') {
      open.push(new Set());
      expectingKey = true;
    } else if (c === '[') {
      open.push(null);
      expectingKey = false;
    } else if (c === '}' || c === ']') {
      open.pop();
      expectingKey = false;
    } else if (c === ',') {
      expectingKey = open.length > 0 && open[open.length - 1] !== null;
    }
  }
  return false;
}

// ===========================================================================
// Section 5: the statement's field rules, as one table
// ===========================================================================

function isStatementEmail(value: unknown): boolean {
  if (!isWellFormedString(value) || EXCLUDED_PATTERN.test(value)) return false;
  const bytes = utf8ByteLength(value);
  return bytes >= MIN_EMAIL_BYTES && bytes <= MAX_EMAIL_BYTES;
}

/**
 * A list of roles under Spec 2125's rule (C-4, C-5): an array of at most 8 strings, each a role
 * name, none repeated. Names this Tower does not know fit the rule and are ignored by readers.
 */
export function isRoleList(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length > PEER_MAX_ROLES) return false;
  const seen = new Set<string>();
  for (const role of value) {
    if (typeof role !== 'string' || !PEER_ROLE_NAME_PATTERN.test(role) || seen.has(role)) return false;
    seen.add(role);
  }
  return true;
}

/** The statement's fields that every version 1 statement carries. */
type RequiredStatementField = Exclude<keyof PeerStatement, 'fromTowerRoles'>;

/**
 * Every field a version 1 statement must carry, and the rule its value must fit. The one optional
 * field, `fromTowerRoles`, is read by its own rule (`isRoleList`) when present.
 */
export const STATEMENT_FIELD_RULES: { readonly [Field in RequiredStatementField]: (value: unknown) => boolean } = {
  v: (value) => isJsonInteger(value, 1),
  kind: (value) => value === 'message' || value === 'query',
  toTowerId: matches(CLOUD_ID_PATTERN),
  fromTowerId: matches(CLOUD_ID_PATTERN),
  fromTowerSlug: matches(SLUG_PATTERN),
  fromOwnerId: matches(CLOUD_ID_PATTERN),
  fromOwnerHandle: (value) => value === null || matches(HANDLE_PATTERN)(value),
  fromOwnerEmail: isStatementEmail,
  sameOwner: (value) => typeof value === 'boolean',
  requestId: matches(UUID_PATTERN),
  issuedAt: (value) => isJsonInteger(value, 1),
  statementId: matches(STATEMENT_ID_PATTERN),
  payloadSha256: matches(SHA256_HEX_PATTERN),
};

const STATEMENT_FIELDS = Object.keys(STATEMENT_FIELD_RULES) as RequiredStatementField[];

/**
 * The statement's fields if every required one is present and fits its rule, and
 * `fromTowerRoles`, when present, fits the role rule (a present value outside it fails, as
 * C-4 says); unknown fields are dropped.
 */
function readStatementFields(object: Record<string, unknown>): PeerStatement | null {
  for (const field of STATEMENT_FIELDS) {
    if (!Object.hasOwn(object, field) || !STATEMENT_FIELD_RULES[field](object[field])) return null;
  }
  const hasRoles = Object.hasOwn(object, 'fromTowerRoles');
  if (hasRoles && !isRoleList(object.fromTowerRoles)) return null;
  const statement = {} as Record<keyof PeerStatement, unknown>;
  for (const field of STATEMENT_FIELDS) statement[field] = object[field];
  if (hasRoles) statement.fromTowerRoles = [...(object.fromTowerRoles as string[])];
  return statement as unknown as PeerStatement;
}

/**
 * The roles this Tower knows in a list: absent reads as none, and unknown names are ignored. One
 * role is known today (`PeerRole`); a second one changes this and the one-coordinator count together.
 */
function knownRoles(roles: readonly string[] | undefined): PeerRole[] {
  return roles?.includes(PEER_COORDINATOR_ROLE) ? [PEER_COORDINATOR_ROLE] : [];
}

/** The known roles a verified statement says its sending Tower holds (C-4). */
export function statementRoles(statement: PeerStatement): PeerRole[] {
  return knownRoles(statement.fromTowerRoles);
}

// ===========================================================================
// Section 5: R's checks, steps 1 to 7
// ===========================================================================

/** A request at `POST /__tower/peer`, as the tunnel client read it. */
export interface RelayedRequest {
  /** The `x-codev-peer-statement` header: absent, or repeated, fails step 1. */
  statementHeader: string | string[] | undefined;
  /** The `x-codev-peer-mac` header. */
  macHeader: string | string[] | undefined;
  /** The body as read. A reader that stops past the cap passes what it read, over the cap. */
  body: Uint8Array;
  /** The decoded secret of the session this arrived on; `null` when its `auth_ok` carried no relay. */
  sessionSecret: Uint8Array | null;
  /** R's own Tower id. */
  receiverTowerId: string;
  /** R's clock, epoch ms. */
  now: number;
}

/**
 * R's verdict on steps 1 to 7 of section 5. Step 8 (a statement id seen in the last 10
 * minutes) is the caller's, against its session's memory, and only after `verified`.
 *
 * What each verdict may tell a record: nothing about the sender before step 2 has passed;
 * the sending Tower's id once the MAC has verified (if that field fits its rule); the
 * whole statement once step 4 has passed.
 */
export type RelayVerification =
  | { verdict: 'verified'; statement: PeerStatement }
  | { verdict: 'not-verified'; step: 1 | 2 }
  | { verdict: 'not-verified'; step: 4; fromTowerId: string | null }
  | { verdict: 'not-verified'; step: 5 | 6; statement: PeerStatement }
  | {
      verdict: 'refused';
      step: 3;
      reason: 'unsupported-version';
      supported: readonly number[];
      fromTowerId: string | null;
    }
  | { verdict: 'refused'; step: 7; reason: 'clock-skew'; statement: PeerStatement };

function singleHeader(value: string | string[] | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function verifiedFromTowerId(object: Record<string, unknown> | null): string | null {
  const value = object?.fromTowerId;
  return STATEMENT_FIELD_RULES.fromTowerId(value) ? (value as string) : null;
}

/** Steps 1 to 7 of section 5, in order. Stores nothing and keeps no state. */
export function verifyRelayedRequest(request: RelayedRequest): RelayVerification {
  // Step 1: both headers, once each; the statement header and the body within their caps.
  const statementHeader = singleHeader(request.statementHeader);
  const macHeader = singleHeader(request.macHeader);
  if (
    statementHeader === null ||
    macHeader === null ||
    utf8ByteLength(statementHeader) > PEER_MAX_STATEMENT_HEADER_BYTES ||
    request.body.length > PEER_MAX_PAYLOAD_BYTES
  ) {
    return { verdict: 'not-verified', step: 1 };
  }

  // Step 2: the MAC verifies, in constant time, under this session's secret.
  const statementBytes = decodeBase64Url(statementHeader);
  const mac = decodeBase64Url(macHeader);
  if (
    request.sessionSecret === null ||
    statementBytes === null ||
    mac === null ||
    !macVerifies(request.sessionSecret, statementBytes, mac)
  ) {
    return { verdict: 'not-verified', step: 2 };
  }

  // Step 3: a JSON object whose `v` is a version this Tower speaks.
  const parsed = parseJsonObject(statementBytes);
  if (!parsed.ok || !PEER_PROTOCOLS_SPOKEN.includes(parsed.value.v as number)) {
    return {
      verdict: 'refused',
      step: 3,
      reason: 'unsupported-version',
      supported: PEER_PROTOCOLS_SPOKEN,
      fromTowerId: verifiedFromTowerId(parsed.ok ? parsed.value : null),
    };
  }

  // Step 4: every field present and fitting its rule, and no key given twice.
  const statement = parsed.duplicateKeys ? null : readStatementFields(parsed.value);
  if (statement === null) {
    return { verdict: 'not-verified', step: 4, fromTowerId: verifiedFromTowerId(parsed.value) };
  }

  // Step 5: addressed to this Tower.
  if (statement.toTowerId !== request.receiverTowerId) {
    return { verdict: 'not-verified', step: 5, statement };
  }

  // Step 6: the body is the one the statement was issued for.
  if (payloadSha256(request.body) !== statement.payloadSha256) {
    return { verdict: 'not-verified', step: 6, statement };
  }

  // Step 7: issued within 5 minutes of this Tower's clock, either way (inclusive).
  if (Math.abs(statement.issuedAt - request.now) > PEER_FRESHNESS_MS) {
    return { verdict: 'refused', step: 7, reason: 'clock-skew', statement };
  }

  return { verdict: 'verified', statement };
}

// ===========================================================================
// Section 4: the payload
// ===========================================================================

/**
 * An address in a payload, read off the wire: stage 1's structured address without
 * `tower` or `owner`, every component fitting the component rule, and a text form that
 * reads back as itself within stage 1's length limit. Returns a fresh object holding only
 * the address's own fields, or `null`.
 */
function readWireAddress(value: unknown, workspaceRequired: true): PeerWireAddress | null;
function readWireAddress(value: unknown, workspaceRequired: false): PeerWireSenderAddress | null;
function readWireAddress(value: unknown, workspaceRequired: boolean): PeerWireSenderAddress | null {
  if (!isPlainObject(value) || Object.hasOwn(value, 'tower') || Object.hasOwn(value, 'owner')) return null;
  const isComponent = (part: unknown): part is string => typeof part === 'string' && isAddressComponent(part);
  const { workspace, kind, name } = value;

  if (workspace === undefined) {
    if (workspaceRequired) return null;
  } else if (!isComponent(workspace)) {
    return null;
  }
  const location = workspace === undefined ? {} : { workspace };

  // A Machine Manager (`kind: 'machine-manager'`) has no workspace and no name: it is read by
  // {@link readWireRecipient} and {@link readWireSenderAddress} (Issue #2105), never here, where it
  // falls to the refusal below and is never read as an id.
  let address: PeerWireSenderAddress;
  if (kind === 'architect' && name === undefined) {
    address = { ...location, kind: 'architect' };
  } else if (kind === 'architect' && isComponent(name)) {
    address = { ...location, kind: 'architect', name };
  } else if (kind === 'id' && isComponent(name)) {
    address = { ...location, kind: 'id', name };
  } else {
    return null;
  }

  const text = tryFormatAddress(address);
  return text.ok && text.text.length <= MAX_ADDRESS_LENGTH ? address : null;
}

/**
 * Is this an agent of a workspace that a payload may carry as its recipient (`workspace`
 * required)? A discovery answer's addresses are these only: never the Machine Manager.
 */
export function isWireAddress(value: unknown): value is PeerWireAddress {
  return readWireAddress(value, true) !== null;
}

/** A Machine Manager as a payload carries it (Issue #2105), read as a fresh object, or `null`. */
function readWireMachineManager(value: unknown): PeerWireMachineManager | null {
  return isMachineManagerWireAddress(value) ? { kind: 'machine-manager' } : null;
}

/**
 * A payload's recipient, read as a fresh object holding only its own fields, or `null` when it
 * does not fit: an agent of a workspace on the receiving Tower, or that Tower's Machine Manager
 * (Issue #2105).
 */
function readWireRecipient(value: unknown): PeerWireRecipient | null {
  return readWireMachineManager(value) ?? readWireAddress(value, true);
}

/**
 * A sender as a payload may carry it, read as a fresh object holding only its own fields, or
 * `null` when it does not fit: an agent (`workspace` optional), or the sending Tower's Machine
 * Manager (Issue #2105). The mailbox stores a remote row's sender through this, and the frame
 * checks it, so neither holds a value the payload reader would not.
 */
export function readWireSenderAddress(value: unknown): PeerWireSender | null {
  return readWireMachineManager(value) ?? readWireAddress(value, false);
}

/** Why a message body cannot be sent. */
export type RemoteBodyResult = { ok: true; body: string; bytes: number } | { ok: false; reason: 'malformed' | 'too-large' };

/**
 * A body as S sends it: valid Unicode, normalised by Decision 7, and at most 48 KiB as
 * UTF-8 once normalised. S's check 6 (`too-large`) is this.
 */
export function prepareRemoteBody(body: string): RemoteBodyResult {
  if (!isWellFormedString(body)) return { ok: false, reason: 'malformed' };
  const normalized = normalizeRemoteBody(body);
  const bytes = utf8ByteLength(normalized);
  if (bytes > PEER_MAX_BODY_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true, body: normalized, bytes };
}

/** A payload ready for the relay call: these exact bytes are stored and resent on every retry. */
export interface EncodedPayload {
  bytes: Uint8Array;
  sha256: string;
}

export type PayloadEncodeResult = ({ ok: true } & EncodedPayload) | { ok: false; reason: 'malformed' | 'too-large' };

/**
 * Serialise the payload of kind `message`. JSON.stringify writes every non-ASCII character
 * as literal UTF-8 and escapes only `"`, `\` and U+0000 to U+001F; with the body already
 * well-formed and normalised, every escape costs at most two bytes, so any legal body fits
 * the payload cap.
 */
export function encodeMessagePayload(message: {
  sentAt: number;
  to: PeerWireRecipient;
  from: PeerWireSender | null;
  body: string;
}): PayloadEncodeResult {
  // Read by the payload reader's own rules, so this Tower never sends what it would refuse.
  const to = readWireRecipient(message.to);
  const from = message.from === null ? null : readWireSenderAddress(message.from);
  if (!isJsonInteger(message.sentAt, 0) || to === null || (message.from !== null && from === null)) {
    return { ok: false, reason: 'malformed' };
  }
  const body = prepareRemoteBody(message.body);
  if (!body.ok) return body;

  const payload: PeerMessagePayload = { sentAt: message.sentAt, to, from, body: body.body };
  return finishPayload(JSON.stringify(payload));
}

/** What a read query names (Spec 2125 section 7): the read, and a workspace and a page cursor when it has them. */
export interface ReadQuery {
  what: PeerReadName;
  workspace?: string;
  page?: string;
}

/** A page cursor as the query carries it: 1 to 512 base64url characters. */
const CURSOR_PATTERN = new RegExp(`^[A-Za-z0-9_-]{1,${PEER_READ_MAX_CURSOR_CHARS}}$`);

function isReadQueryWorkspace(value: unknown): value is string {
  return typeof value === 'string' && isAddressComponent(value);
}

/** Serialise the payload of kind `query`: discovery without `read`, else the read it names. */
export function encodeQueryPayload(sentAt: number, read?: ReadQuery): PayloadEncodeResult {
  if (!isJsonInteger(sentAt, 0)) return { ok: false, reason: 'malformed' };
  if (read === undefined) return finishPayload(JSON.stringify({ sentAt, what: 'addresses' } satisfies PeerQueryPayload));
  if (
    !(PEER_READ_NAMES as readonly unknown[]).includes(read.what) ||
    (read.what === 'quota' && (read.workspace !== undefined || read.page !== undefined)) ||
    (read.workspace !== undefined && !isReadQueryWorkspace(read.workspace)) ||
    (read.page !== undefined && !(typeof read.page === 'string' && CURSOR_PATTERN.test(read.page)))
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const payload: PeerQueryPayload = {
    sentAt,
    what: read.what,
    ...(read.workspace === undefined ? {} : { workspace: read.workspace }),
    ...(read.page === undefined ? {} : { page: read.page }),
  };
  return finishPayload(JSON.stringify(payload));
}

function finishPayload(json: string): PayloadEncodeResult {
  const bytes = utf8Encoder.encode(json);
  if (bytes.length > PEER_MAX_PAYLOAD_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true, bytes, sha256: payloadSha256(bytes) };
}

/**
 * R's step 12: what a payload's rules can refuse it for. `not-addressable` is a message to the
 * Machine Manager by Codev 4.0.0's kind, `site-manager` (Issue #2126), which only an older
 * sending Tower writes. (A Tower since Spec 2041 and before Issue #2105 also refuses the current
 * kind so; this one never does.)
 */
export type PayloadRefusalReason = 'malformed' | 'clock-skew' | 'expired' | 'too-large' | 'not-addressable';

/**
 * Is `value` the address of a Tower's Machine Manager as a payload carries it, `{ kind:
 * 'machine-manager' }` and nothing else (Spec 2041)? As `to` it is the receiving Tower's, as
 * `from` the sending Tower's (Issue #2105). With a workspace, a name or any other key it is no
 * address, and the payload is `malformed`.
 */
export function isMachineManagerWireAddress(value: unknown): boolean {
  return isPlainObject(value) && value.kind === 'machine-manager' && Object.keys(value).length === 1;
}

/**
 * Issue #2126: the same address under Codev 4.0.0's name, `{ kind: 'site-manager' }`. Only an older
 * Tower would write it (and 4.0.0's own sender refuses to), so it is refused as `not-addressable`
 * with a detail saying the sending Tower is older; it is never read as the Machine Manager.
 */
export function isRetiredMachineManagerWireAddress(value: unknown): boolean {
  return isPlainObject(value) && value.kind === 'site-manager' && Object.keys(value).length === 1;
}

/** The detail of the refusal of {@link isRetiredMachineManagerWireAddress}'s address. */
export const RETIRED_MACHINE_MANAGER_KIND_DETAIL =
  "the sending Tower is older: it names the Machine Manager by Codev 4.0.0's kind, site-manager. Update the sending Tower";

export type PayloadReadResult<Payload> =
  | { ok: true; payload: Payload }
  | { ok: false; reason: PayloadRefusalReason; detail?: string };

/** `sentAt` against R's clock: at most 5 minutes ahead, at most 30 days behind (both inclusive). */
function sentAtRefusal(sentAt: number, now: number): 'clock-skew' | 'expired' | null {
  if (sentAt - now > PEER_FRESHNESS_MS) return 'clock-skew';
  if (now - sentAt > PEER_MESSAGE_LIFETIME_MS) return 'expired';
  return null;
}

/**
 * R's step 12 for kind `message`: the payload parses and fits section 4's field rules
 * (otherwise `malformed`), then `sentAt` is not too far ahead (`clock-skew`) nor too old
 * (`expired`), then the body is at most 48 KiB (`too-large`). The body is returned as
 * received; R normalises it with its frame rules before storing it. `to` and `from` may each be
 * the Machine Manager (Issue #2105); `to` by Codev 4.0.0's kind is `not-addressable`, said in
 * `detail` ({@link RETIRED_MACHINE_MANAGER_KIND_DETAIL}).
 */
export function readMessagePayload(bytes: Uint8Array, now: number): PayloadReadResult<PeerMessagePayload> {
  const parsed = parseJsonObject(bytes);
  if (!parsed.ok || parsed.duplicateKeys) return { ok: false, reason: 'malformed' };
  const { sentAt, to: rawTo, from: rawFrom, body } = parsed.value;
  const to = readWireRecipient(rawTo);
  const toRetiredMachineManager = isRetiredMachineManagerWireAddress(rawTo);
  const from = rawFrom === null ? null : readWireSenderAddress(rawFrom);
  if (
    !isJsonInteger(sentAt, 0) ||
    (to === null && !toRetiredMachineManager) ||
    (rawFrom !== null && from === null) ||
    !isWellFormedString(body)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const refusal = sentAtRefusal(sentAt, now);
  if (refusal !== null) return { ok: false, reason: refusal };
  if (utf8ByteLength(body) > PEER_MAX_BODY_BYTES) return { ok: false, reason: 'too-large' };
  // The detail names Codev 4.0.0's kind only for that kind; any other `to` the reader refuses is malformed.
  if (toRetiredMachineManager) return { ok: false, reason: 'not-addressable', detail: RETIRED_MACHINE_MANAGER_KIND_DETAIL };
  if (to === null) return { ok: false, reason: 'malformed' };
  return { ok: true, payload: { sentAt, to, from, body } };
}

/**
 * R's step 12 for kind `query`: discovery (`addresses`, and nothing else), or a read (Spec 2125
 * section 7) with an optional `workspace` that is an address component and an optional `page` of
 * 1 to 512 base64url characters; `quota` (Issue #2452), which is machine-wide and one page, with
 * neither. Anything else is `malformed`, which is also how a Tower older than reads answers a read,
 * and a Tower older than #2452 the `quota` read.
 */
export function readQueryPayload(bytes: Uint8Array, now: number): PayloadReadResult<PeerQueryPayload> {
  const parsed = parseJsonObject(bytes);
  if (!parsed.ok || parsed.duplicateKeys) return { ok: false, reason: 'malformed' };
  const { sentAt, what, workspace, page } = parsed.value;
  if (!isJsonInteger(sentAt, 0)) return { ok: false, reason: 'malformed' };
  let payload: PeerQueryPayload;
  if (what === 'addresses') {
    if (workspace !== undefined || page !== undefined) return { ok: false, reason: 'malformed' };
    payload = { sentAt, what };
  } else if ((PEER_READ_NAMES as readonly unknown[]).includes(what)) {
    if (what === 'quota' && (workspace !== undefined || page !== undefined)) return { ok: false, reason: 'malformed' };
    if (workspace !== undefined && !isReadQueryWorkspace(workspace)) return { ok: false, reason: 'malformed' };
    if (page !== undefined && !(typeof page === 'string' && CURSOR_PATTERN.test(page))) return { ok: false, reason: 'malformed' };
    payload = {
      sentAt,
      what: what as PeerReadName,
      ...(workspace === undefined ? {} : { workspace }),
      ...(page === undefined ? {} : { page }),
    };
  } else {
    return { ok: false, reason: 'malformed' };
  }
  const refusal = sentAtRefusal(sentAt, now);
  if (refusal !== null) return { ok: false, reason: refusal };
  return { ok: true, payload };
}

// ===========================================================================
// Section 4: the relay call's headers
// ===========================================================================

/** The headers of a relay call, other than `Authorization`, which the cloud client adds. */
export function buildRelayRequestHeaders(request: {
  kind: PeerRequestKind;
  toTowerId: string;
  requestId: string;
}): Record<string, string> {
  if (!isCanonicalUuid(request.requestId)) {
    throw new Error('A relay request id must be a UUID in canonical lower-case form.');
  }
  return {
    'content-type': JSON_MEDIA_TYPE,
    [PEER_HEADER.version]: String(PEER_PROTOCOL_VERSION),
    [PEER_HEADER.kind]: request.kind,
    [PEER_HEADER.to]: request.toTowerId,
    [PEER_HEADER.requestId]: request.requestId,
  };
}

export type RelayHeadersReadResult =
  | { ok: true; version: number; kind: PeerRequestKind; toTowerId: string; requestId: string }
  | { ok: false; reason: 'malformed' | 'unsupported-version' };

/**
 * A relay call's headers read as C's step 2 reads them (lower-case header names, as Node
 * gives them). The `x-codev-peer-to` check against the caller's own Tower is C's, which
 * knows who called.
 *
 * This is the cloud's check, not the Tower's: no Tower code calls it. It is kept in the one
 * module that speaks the wire so the contract's tests pin C's step 2 beside the rules the
 * Tower does apply.
 */
export function readRelayRequestHeaders(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): RelayHeadersReadResult {
  const requestId = singleHeader(headers[PEER_HEADER.requestId]);
  const kind = singleHeader(headers[PEER_HEADER.kind]);
  const toTowerId = singleHeader(headers[PEER_HEADER.to]);
  const version = singleHeader(headers[PEER_HEADER.version]);
  // The version first: the other headers' rules belong to a version, so a caller speaking
  // one C does not relay must hear that, whatever else its call gets wrong.
  const spoken = PEER_PROTOCOLS_SPOKEN.find((v) => String(v) === version);
  if (spoken === undefined) return { ok: false, reason: 'unsupported-version' };
  if (
    !isCanonicalUuid(requestId) ||
    (kind !== 'message' && kind !== 'query') ||
    // Absent, repeated or empty: a missing required header. A value that is present but is
    // no Tower id is left to step 5, which answers it as an unknown Tower.
    toTowerId === null ||
    toTowerId === '' ||
    headers['content-encoding'] !== undefined
  ) {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, version: spoken, kind, toTowerId, requestId };
}

// ===========================================================================
// Section 6: answers, as R writes them
// ===========================================================================

/** An answer ready to go back down the tunnel. R always answers 200. */
export interface EncodedAnswer {
  status: 200;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** R's answers, without `v`, which encoding adds. */
export type ReceiverAnswer =
  | { outcome: 'delivered'; duplicate?: boolean; detail?: string }
  | { outcome: 'held'; reason: PeerHeldReason; duplicate?: boolean; detail?: string }
  | {
      outcome: 'refused';
      reason: Exclude<PeerReceiverRefusalReason, 'unsupported-version' | 'rate-limited' | 'busy'>;
      detail?: string;
      duplicate?: boolean;
    }
  | {
      outcome: 'refused';
      /** Spec 2125: a read not built within its deadline. Given only to a read. */
      reason: 'busy';
      retryAfterSec: number;
      detail?: string;
    }
  | {
      outcome: 'refused';
      reason: 'rate-limited';
      /** The seconds left in the per-peer minute; omitted when the undelivered cap tripped. */
      retryAfterSec?: number;
      detail?: string;
    }
  | { outcome: 'refused'; reason: 'unsupported-version'; supported: readonly number[]; detail?: string }
  | { outcome: 'not-verified' };

function encodeAnswerJson(outcome: PeerOutcome, json: string): EncodedAnswer {
  const body = utf8Encoder.encode(json);
  if (body.length > PEER_MAX_ANSWER_BYTES) {
    throw new Error(`A peer answer of ${body.length} bytes exceeds the ${PEER_MAX_ANSWER_BYTES}-byte cap.`);
  }
  return {
    status: 200,
    headers: { 'content-type': JSON_MEDIA_TYPE, [PEER_HEADER.outcome]: outcome },
    body,
  };
}

/** Encode one of R's answers to a message (or a refusal of a query). `detail` is capped at 500 characters. */
export function encodeReceiverAnswer(answer: ReceiverAnswer): EncodedAnswer {
  const out: Record<string, unknown> = { v: PEER_PROTOCOL_VERSION, ...answer };
  if (typeof out.detail === 'string') out.detail = capCodePoints(out.detail, PEER_MAX_DETAIL_CHARS);
  return encodeAnswerJson(answer.outcome, JSON.stringify(out));
}

/**
 * Encode R's answer to a discovery query: the addresses, the reads the asker may make (Spec
 * 2125, `reads`; known names, each once, in the wire's order), and whether it may message this
 * Tower's Machine Manager (Issue #2105, `manager`). An address that does not fit section 4's
 * rules cannot be reached from another Tower and is left out (S would refuse the whole answer
 * over it). If the rest do not fit the answer cap, as many as fit are kept, in order, and
 * `truncated` is `true`; `reads` and `manager` are part of the envelope and always kept.
 */
export function encodeDiscoveryAnswer(
  addresses: readonly PeerDiscoveredAddress[],
  reads: readonly PeerReadName[],
  manager: PeerDiscoveredManager,
): EncodedAnswer {
  const entries: string[] = [];
  for (const entry of addresses) {
    const address = readWireAddress(entry.address, true);
    if (address !== null) entries.push(JSON.stringify({ address, live: entry.live }));
  }
  const readsJson = JSON.stringify(knownReads(reads));
  const checkedManager = discoveredManagerOf(manager);
  if (checkedManager === null) throw new Error("encodeDiscoveryAnswer: the Machine Manager's reach does not fit the answer's rule");
  const managerJson = JSON.stringify(checkedManager);
  const answerWith = (truncated: boolean, kept: string[]) =>
    `{"v":${PEER_PROTOCOL_VERSION},"outcome":"answered","truncated":${truncated},"addresses":[${kept.join(',')}],"reads":${readsJson},"manager":${managerJson}}`;

  let json = answerWith(false, entries);
  if (utf8ByteLength(json) > PEER_MAX_ANSWER_BYTES) {
    // Budgeted against the untruncated envelope: then not every address can fit, so
    // `truncated: true` always means at least one was left out.
    let budget = PEER_MAX_ANSWER_BYTES - utf8ByteLength(answerWith(false, []));
    const kept: string[] = [];
    for (const entry of entries) {
      const cost = utf8ByteLength(entry) + (kept.length > 0 ? 1 : 0);
      if (cost > budget) break;
      kept.push(entry);
      budget -= cost;
    }
    json = answerWith(true, kept);
  }
  return encodeAnswerJson('answered', json);
}

/** The reasons a discovery answer's `manager` may give for `no` (Issue #2105). */
const DISCOVERED_MANAGER_REASONS: readonly string[] = ['no-grant', 'no-such-agent'] satisfies Array<
  Extract<PeerDiscoveredManager, { reach: 'no' }>['reason']
>;

/**
 * A discovery answer's `manager` (Issue #2105), read as a fresh object holding only its own
 * fields, or `null` when it does not fit: `{ reach: 'yes', live }` with a boolean `live`, or
 * `{ reach: 'no', reason }` with a known reason. Its encoder and its reader are this one rule.
 */
function discoveredManagerOf(value: unknown): PeerDiscoveredManager | null {
  if (!isPlainObject(value)) return null;
  if (value.reach === 'yes' && typeof value.live === 'boolean') return { reach: 'yes', live: value.live };
  if (value.reach === 'no' && DISCOVERED_MANAGER_REASONS.includes(value.reason as string)) {
    return { reach: 'no', reason: value.reason as Extract<PeerDiscoveredManager, { reach: 'no' }>['reason'] };
  }
  return null;
}

/** The read names this Tower knows among `names`, each once, in the wire's order; the rest are dropped. */
function knownReads(names: readonly unknown[]): PeerReadName[] {
  return PEER_READ_NAMES.filter((name) => names.includes(name));
}

/**
 * The JSON of one page of a read (Spec 2125 section 7), its envelope first:
 * `{ "v", "outcome", "read", "next", "unlisted", "<read>" }`.
 */
export function readPageJson(page: PeerReadPage): string {
  const object = (page as unknown as Record<string, unknown>)[page.read];
  return JSON.stringify({ v: page.v, outcome: page.outcome, read: page.read, next: page.next, unlisted: page.unlisted, [page.read]: object });
}

/**
 * Encode one page of a read; `json`, when given, is its {@link readPageJson} already made. It must
 * fit the answer cap: past it this throws, as every encoder here does.
 */
export function encodeReadAnswer(page: PeerReadPage, json: string = readPageJson(page)): EncodedAnswer {
  return encodeAnswerJson('answered', json);
}

// ===========================================================================
// Section 6: answers, as S reads them
// ===========================================================================

const HELD_REASONS: readonly PeerHeldReason[] = ['busy', 'no-profile', 'no-live-pty', 'held-for-release'];
const RECEIVER_REFUSAL_REASONS: readonly PeerReceiverRefusalReason[] = [
  'remote-off',
  'no-grant',
  'no-such-agent',
  'not-addressable',
  'rate-limited',
  'too-large',
  'expired',
  'clock-skew',
  'unsupported-version',
  'mismatch',
  'dismissed',
  'malformed',
  'busy',
];

/** The outcomes R may give, by the kind of request. */
const RECEIVER_OUTCOMES: Readonly<Record<PeerRequestKind, readonly PeerOutcome[]>> = {
  message: ['delivered', 'held', 'refused', 'not-verified'],
  query: ['answered', 'refused', 'not-verified'],
};

/**
 * C's answers, by HTTP status: the outcome and the reasons each status may carry. A
 * non-200 that is not in this table, or whose body does not fit its row, is an answer
 * without the body.
 */
const CLOUD_ANSWERS: Readonly<
  Record<number, { outcome: 'refused' | 'unavailable'; reasons: ReadonlyArray<PeerCloudRefusalReason | PeerUnavailableReason> }>
> = {
  400: { outcome: 'refused', reasons: ['malformed', 'unsupported-version'] },
  401: { outcome: 'refused', reasons: ['unauthenticated'] },
  404: { outcome: 'refused', reasons: ['unknown-tower'] },
  409: { outcome: 'refused', reasons: ['peer-unsupported'] },
  413: { outcome: 'refused', reasons: ['too-large'] },
  429: { outcome: 'refused', reasons: ['rate-limited'] },
  500: { outcome: 'unavailable', reasons: ['cloud-error'] },
  502: { outcome: 'unavailable', reasons: ['tower-error'] },
  503: { outcome: 'unavailable', reasons: ['tower-offline'] },
  504: { outcome: 'unavailable', reasons: ['no-answer'] },
};

/**
 * What came back from a call to one of the cloud's peer routes (the relay, the listing or
 * the switch-state report), as the cloud client saw it.
 */
export type RelayCallResult =
  /** No answer at all: a connection error, or nothing within S's 20-second call timeout. */
  | { answered: false }
  | {
      answered: true;
      status: number;
      contentType: string | undefined;
      /** The `x-codev-peer-outcome` header. */
      outcomeHeader: string | undefined;
      body: Uint8Array;
    };

/** S's own reasons for an answer it could not read as the contract's. */
export type PeerLocalAnswerReason = 'cloud-unreachable' | 'no-relay';

/**
 * S's reading of a receiving Tower's refusal of the Machine Manager's address (Issue #2105): the
 * Tower is too old to carry it. Still R's answer, never one of C's (`tooOldAnswer`, outbox.ts).
 */
export type PeerInferredAnswerReason = 'peer-too-old';

/**
 * A relay call's answer as S must act on it. `decidedBy` is read from the status only:
 * `receiver` for a 200 that fits the answer shape, `cloud` for a non-200 carrying the
 * contract's body for its status, and `none` when nothing that speaks the contract
 * answered (no answer, an answer without the body, or a 200 that does not fit).
 */
export interface ClassifiedAnswer {
  decidedBy: 'receiver' | 'cloud' | 'none';
  /** The HTTP status, or `null` when there was no answer. */
  status: number | null;
  outcome: PeerOutcome;
  reason: PeerAnswerReason | PeerLocalAnswerReason | PeerInferredAnswerReason | null;
  /** The validated body, when the answer carried the contract's. `null` for a read's page, which is in {@link page}. */
  answer: PeerAnswer | null;
  /** A read's page (Spec 2125), set only when a read was answered: its envelope checked, its object not yet. */
  page?: ReadAnswerPage;
  /** The size in bytes of the receiving Tower's answer (status 200), whether or not it fit; absent for any other status. */
  size?: number;
}

/** What a query expects back (Spec 2125): discovery's addresses, or the page of one read. */
export type QueryExpectation = 'addresses' | PeerReadName;

/** What S asked, which fixes the answers R may give: a message, or a query and what it expects back. */
export type RelayAsked = { kind: 'message' } | { kind: 'query'; expect: QueryExpectation };

/**
 * One page of a read as S takes it from the relay (Spec 2125 section 7): `read` is the read asked,
 * `next` null or a cursor within the cursor rule, `unlisted` a non-negative integer, and the read's
 * object a plain object. The object is not checked here: `validateReadPage` (`reads.ts`) reads it
 * against the read's rules.
 */
export interface ReadAnswerPage {
  read: PeerReadName;
  next: string | null;
  unlisted: number;
  object: Record<string, unknown>;
}

function isMediaTypeJson(contentType: string | undefined): boolean {
  return contentType?.split(';')[0].trim().toLowerCase() === JSON_MEDIA_TYPE;
}

/** Who an answer's status says decided, which fixes the outcomes and fields its body may have. */
type AnswerSource = ({ decidedBy: 'receiver' } & RelayAsked) | { decidedBy: 'cloud'; status: number };

/** An answer's body as S reads it: the contract's answer, or a read's answered page, which carries no discovery fields. */
type AnswerBody = { answer: PeerAnswer; page: null } | { answer: null; page: ReadAnswerPage };

/**
 * `busy` refuses only a read (Spec 2125): a message or a discovery query refused `busy` does not
 * fit, and is `tower-error` (a message's is held as one).
 */
const NOT_A_READ_REFUSAL_REASONS = RECEIVER_REFUSAL_REASONS.filter((reason) => reason !== 'busy');

function allowedReasons(source: AnswerSource, outcome: PeerOutcome): readonly string[] {
  if (source.decidedBy === 'cloud') return CLOUD_ANSWERS[source.status]?.reasons ?? [];
  if (outcome === 'held') return HELD_REASONS;
  if (outcome === 'refused') return source.kind === 'query' && source.expect !== 'addresses' ? RECEIVER_REFUSAL_REASONS : NOT_A_READ_REFUSAL_REASONS;
  return [];
}

function allowedOutcomes(source: AnswerSource): readonly PeerOutcome[] {
  if (source.decidedBy === 'receiver') return RECEIVER_OUTCOMES[source.kind];
  const row = CLOUD_ANSWERS[source.status];
  return row ? [row.outcome] : [];
}

/**
 * The body of an answer if it fits section 6's shape for its source, else `null`: the
 * media type, the cap, `v`, an outcome the source may give that matches the outcome
 * header, a reason where the outcome needs one, and the type (and, for `detail`, the
 * 500-character limit) of every known field present except discovery's optional manager.
 * Unknown fields, fields that go with
 * a reason the outcome does not have, and fields only a 200 carries (`detail`,
 * `duplicate`) when C answered, are dropped.
 */
function readAnswerBody(call: Extract<RelayCallResult, { answered: true }>, source: AnswerSource, warn?: (problem: string) => void): AnswerBody | null {
  if (!isMediaTypeJson(call.contentType) || call.body.length > PEER_MAX_ANSWER_BYTES) return null;
  const parsed = parseJsonObject(call.body);
  if (!parsed.ok || parsed.duplicateKeys) return null;
  const body = parsed.value;

  const outcome = body.outcome as PeerOutcome;
  if (body.v !== PEER_PROTOCOL_VERSION || !allowedOutcomes(source).includes(outcome) || call.outcomeHeader !== outcome) {
    return null;
  }
  const out: Record<string, unknown> = { v: body.v, outcome };

  const reasons = allowedReasons(source, outcome);
  if (reasons.length > 0) {
    if (!reasons.includes(body.reason as string)) return null;
    out.reason = body.reason;
  }
  // Fields that go with a reason are read only with the reason the outcome accepted. A refused
  // `busy` (a read) carries `retryAfterSec`; a held `busy` (a message) never does.
  const retries = out.reason === 'rate-limited' || (outcome === 'refused' && out.reason === 'busy');
  if (retries && body.retryAfterSec !== undefined) {
    if (!isJsonInteger(body.retryAfterSec, 0)) return null;
    out.retryAfterSec = body.retryAfterSec;
  }
  if (out.reason === 'unsupported-version') {
    const supported = body.supported;
    if (!Array.isArray(supported) || !supported.every((v) => isJsonInteger(v, 1))) return null;
    out.supported = [...supported];
  }
  if (source.decidedBy === 'receiver') {
    if (body.detail !== undefined) {
      if (typeof body.detail !== 'string' || codePointLength(body.detail) > PEER_MAX_DETAIL_CHARS) return null;
      out.detail = body.detail;
    }
    if (body.duplicate !== undefined) {
      if (typeof body.duplicate !== 'boolean') return null;
      out.duplicate = body.duplicate;
    }
  }
  if (outcome === 'answered' && source.decidedBy === 'receiver' && source.kind === 'query' && source.expect !== 'addresses') {
    const page = readPageEnvelope(body, source.expect);
    return page === null ? null : { answer: null, page };
  }
  if (outcome === 'answered') {
    if (typeof body.truncated !== 'boolean' || !Array.isArray(body.addresses)) return null;
    const addresses: PeerDiscoveredAddress[] = [];
    for (const entry of body.addresses) {
      const address = isPlainObject(entry) ? readWireAddress(entry.address, true) : null;
      if (address === null || typeof entry.live !== 'boolean') return null;
      addresses.push({ address, live: entry.live });
    }
    out.addresses = addresses;
    out.truncated = body.truncated;
    // Spec 2125: the reads the asker may make, from a receiving Tower that knows reads. A list of
    // names; names this Tower does not know are dropped. Absent from an older receiving Tower.
    if (body.reads !== undefined) {
      if (!Array.isArray(body.reads) || !body.reads.every((name) => typeof name === 'string')) return null;
      out.reads = knownReads(body.reads);
    }
    // Issue #2105: the Machine Manager there, from a receiving Tower that can carry its address.
    // If missing or unreadable (for example a future reason), leave it absent. The asker
    // reads that as too old without losing the readable addresses and reads.
    const manager = discoveredManagerOf(body.manager);
    if (manager !== null) out.manager = manager;
    else if (body.manager !== undefined) warn?.('unreadable discovery manager field (invalid shape or unknown reach/reason); ignored');
  }
  return { answer: out as unknown as PeerAnswer, page: null };
}

/**
 * A read's answered envelope (Spec 2125 section 7): the read asked, `next` null or a cursor (always
 * null for `quota`, which is one page: Issue #2452), `unlisted` a non-negative integer, and the read's
 * object a plain object; `null` when any does not fit. The other fields of the envelope are dropped.
 */
function readPageEnvelope(body: Record<string, unknown>, read: PeerReadName): ReadAnswerPage | null {
  const { next, unlisted } = body;
  const object = body[read];
  if (body.read !== read || !isJsonInteger(unlisted, 0) || !isPlainObject(object)) return null;
  if (next !== null && (read === 'quota' || !(typeof next === 'string' && CURSOR_PATTERN.test(next)))) return null;
  return { read, next, unlisted, object };
}

function reasonOf(answer: PeerAnswer): PeerAnswerReason | null {
  return 'reason' in answer ? answer.reason : null;
}

/** No answer, or one that did not carry the contract's body, once it is known to be held. */
function cloudUnreachable(status: number | null): ClassifiedAnswer {
  return { decidedBy: 'none', status, outcome: 'unavailable', reason: 'cloud-unreachable', answer: null };
}

/**
 * Section 6 from S's side: who decided, and what. Who decided comes from the status
 * alone. `relayStated` is whether this cloud has ever stated a relay (its last `auth_ok`
 * carried a `relay` object, or its last listing a non-null `relay`); it decides what a
 * `404` without the body means. A query's `expect` chooses how an `answered` body is read
 * (Spec 2125): discovery's addresses, as before, or a read's page envelope, which lands in
 * `page` with its object unchecked.
 */
export function classifyRelayAnswer(call: RelayCallResult, context: RelayAsked & { relayStated: boolean; warn?: (problem: string) => void }): ClassifiedAnswer {
  // A query names what it expects back: the `answered` branch is chosen by it, never guessed.
  if (context.kind === 'query' && !(PEER_QUERY_WHATS as readonly unknown[]).includes(context.expect)) {
    throw new Error(`classifyRelayAnswer: a query must name what it expects back, got ${JSON.stringify(context.expect)}`);
  }
  if (!call.answered) return cloudUnreachable(null);

  if (call.status === 200) {
    const asked: RelayAsked = context.kind === 'query' ? { kind: 'query', expect: context.expect } : { kind: 'message' };
    const body = readAnswerBody(call, { decidedBy: 'receiver', ...asked }, context.warn);
    const size = call.body.length;
    if (body === null) {
      // R's status with a body that does not fit: treated as `tower-error`, and held.
      return { decidedBy: 'none', status: 200, outcome: 'unavailable', reason: 'tower-error', answer: null, size };
    }
    if (body.page !== null) return { decidedBy: 'receiver', status: 200, outcome: 'answered', reason: null, answer: null, page: body.page, size };
    return { decidedBy: 'receiver', status: 200, outcome: body.answer.outcome, reason: reasonOf(body.answer), answer: body.answer, size };
  }

  const answer = readAnswerBody(call, { decidedBy: 'cloud', status: call.status })?.answer ?? null;
  if (answer !== null) {
    return { decidedBy: 'cloud', status: call.status, outcome: answer.outcome, reason: reasonOf(answer), answer };
  }
  // An answer without the body. Before the cloud has ever stated a relay, a 404 means it
  // has none; anything else, and everything once a relay has been stated, is held.
  if (!context.relayStated && call.status === 404) {
    return { decidedBy: 'none', status: 404, outcome: 'refused', reason: 'no-relay', answer: null };
  }
  return cloudUnreachable(call.status);
}

// ===========================================================================
// Sections 2 and 3: the switch-state report and the peer listing
// ===========================================================================

/** The cloud's peer routes, each relative to the cloud's server URL. */
export const PEER_CLOUD_PATHS = {
  relay: '/api/peer/relay',
  towers: '/api/peer/towers',
  state: '/api/peer/state',
} as const;

/** The body of `PUT /api/peer/state` (section 2). */
export function encodeSwitchStateReport(state: PeerSwitchState): Uint8Array {
  return utf8Encoder.encode(JSON.stringify({ remoteMessaging: state }));
}

const LISTED_SWITCH_STATES: readonly PeerListedSwitchState[] = ['on', 'off', 'unknown'];
const LISTING_LIMIT_FIELDS = ['messagesPerTowerPerMinute', 'messagesPerPairPerMinute', 'queriesPerPairPerMinute'] as const;

export type ListingReadResult = { ok: true; listing: PeerListing } | { ok: false; problem: string };

/**
 * A Tower's name as the listing carries it: the slug rule (as a statement's `fromTowerSlug`)
 * and the shared Tower-name rule, written exactly, so that every listed name can be written
 * in an address and parses back to itself.
 */
function isListedTowerName(value: unknown): value is string {
  if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) return false;
  const parsed = parseTowerRef(value);
  return parsed.ok && parsed.ref.owner === undefined && parsed.ref.tower === value;
}

function isProtocolList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((v) => isJsonInteger(v, 1));
}

/**
 * A `200` listing's body read strictly (section 3), or the first thing about it that does
 * not fit. Unknown fields are ignored and left out. Every listed name must be a Tower name,
 * and the listing must name each Tower once: no two entries with one id or one name, and
 * none with the caller's own id or name. The problem names a field, never its value.
 */
export function readPeerListing(bytes: Uint8Array): ListingReadResult {
  const bad = (problem: string): ListingReadResult => ({ ok: false, problem });
  const parsed = parseJsonObject(bytes);
  if (!parsed.ok) return bad('the body is not one JSON object');
  if (parsed.duplicateKeys) return bad('the body repeats a key');
  const body = parsed.value;
  if (body.v !== PEER_PROTOCOL_VERSION) return bad('v is not 1');

  let relay: PeerListing['relay'];
  if (body.relay === null) relay = null;
  else if (isPlainObject(body.relay) && isProtocolList(body.relay.protocols)) relay = { protocols: [...body.relay.protocols] };
  else return bad('relay is neither null nor an object with a list of protocol versions');

  const self = body.self;
  if (!isPlainObject(self) || !matches(CLOUD_ID_PATTERN)(self.towerId) || !isListedTowerName(self.slug)) {
    return bad('self is not an object with a Tower id and a Tower name');
  }
  if (Object.hasOwn(self, 'roles') && !isRoleList(self.roles)) return bad('self.roles is not a list of roles');
  let coordinators = knownRoles(self.roles as string[] | undefined).length;

  if (!isPlainObject(body.limits)) return bad('limits is not an object');
  const limits = {} as PeerCloudLimits;
  for (const field of LISTING_LIMIT_FIELDS) {
    const value = body.limits[field];
    if (!isJsonInteger(value, 0)) return bad(`limits.${field} is not a non-negative integer`);
    limits[field] = value;
  }

  if (!Array.isArray(body.towers)) return bad('towers is not an array');
  const towers: PeerListingTower[] = [];
  const ids = new Set<string>([self.towerId as string]);
  const names = new Set<string>([self.slug as string]);
  for (const [i, entry] of body.towers.entries()) {
    const at = `towers[${i}]`;
    if (!isPlainObject(entry)) return bad(`${at} is not an object`);
    if (!matches(CLOUD_ID_PATTERN)(entry.towerId)) return bad(`${at}.towerId is not a Tower id`);
    if (!isListedTowerName(entry.slug)) return bad(`${at}.slug is not a Tower name`);
    if (typeof entry.online !== 'boolean') return bad(`${at}.online is not true or false`);
    if (!isProtocolList(entry.protocols)) return bad(`${at}.protocols is not a list of protocol versions`);
    if (!LISTED_SWITCH_STATES.includes(entry.remoteMessaging as PeerListedSwitchState)) {
      return bad(`${at}.remoteMessaging is not "on", "off" or "unknown"`);
    }
    if (Object.hasOwn(entry, 'roles') && !isRoleList(entry.roles)) return bad(`${at}.roles is not a list of roles`);
    if (ids.has(entry.towerId as string)) return bad(`${at}.towerId repeats this Tower's or another entry's`);
    if (names.has(entry.slug as string)) return bad(`${at}.slug repeats this Tower's or another entry's`);
    coordinators += knownRoles(entry.roles as string[] | undefined).length;
    if (coordinators > 1) return bad(`${at}.roles names a second coordinator in one listing`);
    ids.add(entry.towerId as string);
    names.add(entry.slug as string);
    const tower: PeerListingTower = {
      towerId: entry.towerId as string,
      slug: entry.slug as string,
      online: entry.online,
      protocols: [...entry.protocols],
      remoteMessaging: entry.remoteMessaging as PeerListedSwitchState,
    };
    if (Object.hasOwn(entry, 'roles')) tower.roles = [...(entry.roles as string[])];
    towers.push(tower);
  }
  const listedSelf: PeerListing['self'] = { towerId: self.towerId as string, slug: self.slug as string };
  if (Object.hasOwn(self, 'roles')) listedSelf.roles = [...(self.roles as string[])];
  return { ok: true, listing: { v: PEER_PROTOCOL_VERSION, relay, self: listedSelf, limits, towers } };
}

/** Who a fitting listing names as the account's coordinator (C-5): this Tower, another, or none. */
export type ListingCoordinator = 'self' | { towerId: string; slug: string } | null;

/** The account's coordinator as a listing read by `readPeerListing` names it. */
export function listingCoordinator(listing: PeerListing): ListingCoordinator {
  return coordinatorAmong(listing.self.roles, listing.towers);
}

/**
 * Does a listing speak of roles at all (Spec 2125, C-5)? Yes when `self` states roles, or some Tower
 * states a list that is not empty. A cloud that predates roles states them nowhere: its listing
 * says nothing of the account's coordinator (`not-said`), where one that speaks of roles and names
 * nobody says there is none. A Tower listed with `roles: []` while `self` states none is read as
 * saying nothing, because the cached copy keeps a Tower's roles only when it holds one: a listing
 * just read and the cached copy of it are both read by this one rule, so they never disagree.
 */
export function speaksOfRoles(
  selfRoles: readonly string[] | undefined,
  towers: readonly Pick<PeerListingTower, 'roles'>[],
): boolean {
  return selfRoles !== undefined || towers.some((entry) => entry.roles !== undefined && entry.roles.length > 0);
}

/**
 * The account's coordinator among a listing's `self` roles and its Towers: the one rule a listing
 * just read and the cached copy of one are both read by.
 */
export function coordinatorAmong(
  selfRoles: readonly string[] | undefined,
  towers: readonly Pick<PeerListingTower, 'towerId' | 'slug' | 'roles'>[],
): ListingCoordinator {
  if (knownRoles(selfRoles).length > 0) return 'self';
  const tower = towers.find((entry) => knownRoles(entry.roles).length > 0);
  return tower ? { towerId: tower.towerId, slug: tower.slug } : null;
}

/** Why a call to the listing or the switch-state report did not succeed. */
export type CloudRouteFailureReason =
  /** C's answer with the contract's body: the key did not authenticate. */
  | 'unauthenticated'
  /** C's answer with the contract's body: a limit tripped, `retryAfterSec` with it. */
  | 'rate-limited'
  /** C's answer with the contract's body: the switch-state report's body did not fit. */
  | 'malformed'
  /** A `200` listing whose body does not fit section 3. */
  | 'bad-listing'
  | PeerLocalAnswerReason;

export interface CloudRouteFailure {
  ok: false;
  /** The HTTP status, or `null` when there was no answer. */
  status: number | null;
  reason: CloudRouteFailureReason;
  retryAfterSec: number | null;
  /** Worth trying again (section 2's rule for the report): no answer, a 5xx or a `429`, or the cloud unreachable. */
  retryable: boolean;
  /** For `bad-listing`: what did not fit, naming a field and never its value. */
  problem?: string;
}

export type ListingAnswer = { ok: true; listing: PeerListing } | CloudRouteFailure;
export type SwitchReportAnswer = { ok: true } | CloudRouteFailure;

/** The statuses each route answers with the contract's body, and the reasons each may carry. */
const ROUTE_ANSWERS: Readonly<Record<'listing' | 'state', Readonly<Record<number, readonly CloudRouteFailureReason[]>>>> = {
  listing: { 401: ['unauthenticated'], 429: ['rate-limited'] },
  state: { 400: ['malformed'], 401: ['unauthenticated'], 429: ['rate-limited'] },
};

/**
 * A failed call to the listing or the switch-state report, as section 6 reads an answer:
 * C's body for a status the route gives, else an answer without the body, which before
 * the cloud has ever stated a relay means no relay for a `404`, and the cloud unreachable
 * for anything else.
 */
function cloudRouteFailure(
  call: RelayCallResult,
  route: 'listing' | 'state',
  relayStated: boolean,
): CloudRouteFailure {
  if (!call.answered) return { ok: false, status: null, reason: 'cloud-unreachable', retryAfterSec: null, retryable: true };
  const retryableStatus = call.status >= 500 || call.status === 429;
  const reasons = ROUTE_ANSWERS[route][call.status];
  if (reasons !== undefined) {
    const answer = readAnswerBody(call, { decidedBy: 'cloud', status: call.status })?.answer ?? null;
    const reason = answer === null ? null : reasonOf(answer);
    if (answer !== null && reasons.includes(reason as CloudRouteFailureReason)) {
      const retryAfterSec = 'retryAfterSec' in answer && answer.retryAfterSec !== undefined ? answer.retryAfterSec : null;
      return { ok: false, status: call.status, reason: reason as CloudRouteFailureReason, retryAfterSec, retryable: retryableStatus };
    }
  }
  if (!relayStated && call.status === 404) {
    return { ok: false, status: 404, reason: 'no-relay', retryAfterSec: null, retryable: false };
  }
  return { ok: false, status: call.status, reason: 'cloud-unreachable', retryAfterSec: null, retryable: true };
}

/**
 * `GET /api/peer/towers` from S's side (sections 3 and 6): a `200` whose body fits is the
 * listing; a `200` that does not fit is `bad-listing`; anything else is read as
 * {@link cloudRouteFailure} reads it. `relayStated` is as for {@link classifyRelayAnswer}.
 * The contract sets no size for a listing; `maxBytes` is the reader's own bound.
 */
export function classifyListingAnswer(call: RelayCallResult, context: { relayStated: boolean; maxBytes: number }): ListingAnswer {
  if (call.answered && call.status === 200) {
    const unfit = (problem: string): ListingAnswer => ({ ok: false, status: 200, reason: 'bad-listing', retryAfterSec: null, retryable: false, problem });
    if (!isMediaTypeJson(call.contentType)) return unfit('the media type is not application/json');
    if (call.body.length > context.maxBytes) return unfit(`the body is longer than ${context.maxBytes} bytes`);
    const read = readPeerListing(call.body);
    return read.ok ? { ok: true, listing: read.listing } : unfit(read.problem);
  }
  return cloudRouteFailure(call, 'listing', context.relayStated);
}

/**
 * `PUT /api/peer/state` from S's side (sections 2 and 6): `204` is done. A failure is
 * retryable on no answer, a 5xx or a `429` (with or without the body), and on an answer
 * without the body once a relay has been stated (the cloud unreachable, as section 6 holds
 * it); never on C's `400` or `401`, or on no relay.
 */
export function classifySwitchReportAnswer(call: RelayCallResult, context: { relayStated: boolean }): SwitchReportAnswer {
  if (call.answered && call.status === 204) return { ok: true };
  return cloudRouteFailure(call, 'state', context.relayStated);
}

// ===========================================================================
// Section 4: the order of S's own refusals
// ===========================================================================

/**
 * S's checks before it calls, in the contract's order. The first that applies is the
 * answer, and no call is made; after the last, S persists the message and queues it.
 *
 * - `address`: the address as text, unchanged from stage 1 (malformed, or naming an owner);
 * - `remote-off`, `not-connected`, `not-registered`, `no-relay`: this Tower's own state;
 * - `option-not-allowed`: `--raw`, `--interrupt`, `--no-enter` or `--delay`;
 * - `too-large`: the body over 48 KiB ({@link prepareRemoteBody});
 * - `unknown-tower`: a slug not in the peer list (or the cached one);
 * - `builder-rule`: a builder naming an architect that is not its own;
 * - `rate-limited`: 50 messages already waiting for that peer.
 *
 * The list itself is in codev-types (`PEER_SENDER_CHECKS`, Issue #2263), where `afx send --json`'s
 * reason codes are listed once.
 */
export const SENDER_CHECK_ORDER = PEER_SENDER_CHECKS;

export type SenderCheck = (typeof SENDER_CHECK_ORDER)[number];
