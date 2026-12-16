/**
 * Typed access to the Tower-to-Tower messaging tables (Spec 1967; schema in
 * `db/schema.ts` PEER_SCHEMA, migration v21).
 *
 * This is the only file that writes `peer_settings`, `peer_grants`, `peer_towers`,
 * `peer_tower_names`, `peer_outbox`, `peer_answer_runs`, `peer_accepted` and `peer_records`. Like
 * `db/mailbox.ts`, every function takes an explicit `db` handle and a caller-supplied
 * epoch-ms `now`, and none opens a connection, logs, or holds state.
 *
 * Enumerated values carry no CHECK in SQLite (see PEER_SCHEMA), so this module is their
 * enforcement: a writer refuses a value outside its set, and a reader throws on a stored
 * value it does not recognise rather than passing it on.
 *
 * The one write to `peer_accepted` that is not made here directly is its mirror of a
 * remote mailbox row's state: `db/mailbox.ts` calls {@link insertAccepted} and
 * {@link mirrorAcceptedState} inside the same transaction as the mailbox write, so the
 * two can never disagree.
 */

import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { coordinatorAmong, isRoleList, type ListingCoordinator, type ReceiverAnswer } from './contract.js';
import {
  PEER_MESSAGE_LIFETIME_MS,
  PEER_QUERY_WHATS,
  PEER_READ_CAPABILITIES,
  type PeerCloudLimits,
  type PeerCoordinatorVia,
  type PeerHeldReason,
  type PeerListedSwitchState,
  type PeerListingTower,
  type PeerOutcome,
  type PeerQueryWhat,
  type PeerReadCapabilityName,
  type PeerRequestKind,
  type PeerSwitchState,
} from '@cluesmith/codev-types';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** A Tower keeps its own record, and resolved outbox rows, for at least this long (contract section 8). */
export const PEER_MIN_RETENTION_DAYS = 30;

// ===========================================================================
// Value sets
// ===========================================================================

export const PEER_GRANT_SCOPES = ['front-door', 'architect', 'architects', 'every-architect', 'all'] as const;
/**
 * What a mail grant covers (Decision 4; Spec 2125 section 3): a workspace's front door (resolved
 * when mail arrives), one architect by name, every architect of a workspace, every architect of
 * every workspace on this Tower, or everything on this Tower.
 */
export type PeerGrantScope = (typeof PEER_GRANT_SCOPES)[number];

/** The scopes that name no workspace: they cover the whole Tower. */
const TOWER_WIDE_SCOPES: readonly PeerGrantScope[] = ['every-architect', 'all'];

export const PEER_GRANT_SUBJECTS = ['tower', 'coordinator'] as const;
/** Who a grant is for (Spec 2125 section 3): a peer Tower, by its id, or the account's coordinator role. */
export type PeerGrantSubject = (typeof PEER_GRANT_SUBJECTS)[number];

export const PEER_GRANT_CAPABILITIES = ['mail', ...PEER_READ_CAPABILITIES] as const;
/**
 * What a grant lets its subject do (Spec 2125 section 3): send mail to its recipients, make the
 * `machine` and `agents` reads, or make the `decisions` read.
 */
export type PeerGrantCapability = (typeof PEER_GRANT_CAPABILITIES)[number];
/** The capabilities that are reads: they have no recipients and no mode, and cover the whole Tower. */
export type PeerReadCapability = PeerReadCapabilityName;

export const PEER_GRANT_MODES = ['deliver', 'hold'] as const;
/** What happens to mail a grant admits: delivered, or held for release by a human. */
export type PeerGrantMode = (typeof PEER_GRANT_MODES)[number];

export const PEER_OUTBOX_STATES = ['held', 'accepted', 'refused', 'dismissed', 'expired'] as const;
/** A sender-side row: still waiting for its peer (`held`), or resolved one of four ways. */
export type PeerOutboxState = (typeof PEER_OUTBOX_STATES)[number];
/** The states that end a sender-side row. */
export type PeerOutboxResolvedState = Exclude<PeerOutboxState, 'held'>;

export const PEER_ACCEPTED_STATES = ['delivered', 'held', 'dismissed'] as const;
/** A message accepted here, as a duplicate of it is told. */
export type PeerAcceptedState = (typeof PEER_ACCEPTED_STATES)[number];

const HELD_REASONS: readonly PeerHeldReason[] = ['busy', 'no-profile', 'no-live-pty', 'held-for-release'];
const OUTCOMES: readonly PeerOutcome[] = ['delivered', 'held', 'refused', 'not-verified', 'answered', 'unavailable'];
const KINDS: readonly PeerRequestKind[] = ['message', 'query'];
const LISTED_SWITCH_STATES: readonly PeerListedSwitchState[] = ['on', 'off', 'unknown'];

export const PEER_RECORD_DIRECTIONS = ['outbound', 'inbound'] as const;
export type PeerRecordDirection = (typeof PEER_RECORD_DIRECTIONS)[number];

/** A query's read, as the record keeps it (Spec 2125 section 8): discovery is `addresses`. */
export { PEER_QUERY_WHATS, type PeerQueryWhat };

/** Where an observation of the account's coordinator came from (Spec 2125 section 2). */
export const PEER_COORDINATOR_SOURCES = ['statement', 'listing'] as const;
export type PeerCoordinatorSource = (typeof PEER_COORDINATOR_SOURCES)[number];

/**
 * A reason as the record and the outbox store it. Reasons come from answers (the contract's
 * sets) and from the sending Tower's own checks, so the store holds them to the shape every
 * one of them has, lower-case words joined by hyphens, rather than to one list.
 */
const REASON_TOKEN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`peer store: unrecognised ${what} ${JSON.stringify(value)}`);
}

function reasonToken(value: unknown, what: string): string | null {
  if (value === null) return null;
  if (typeof value === 'string' && REASON_TOKEN.test(value)) return value;
  throw new Error(`peer store: unrecognised ${what} ${JSON.stringify(value)}`);
}

function nonNegativeInt(value: unknown, what: string): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  throw new Error(`peer store: ${what} must be a non-negative integer, got ${JSON.stringify(value)}`);
}

function epochMs(value: unknown, what: string): number {
  return nonNegativeInt(value, `${what} (epoch ms)`);
}

function nonEmpty(value: unknown, what: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  throw new Error(`peer store: ${what} must be a non-empty string, got ${JSON.stringify(value)}`);
}

function protocolList(value: unknown, what: string): number[] {
  if (Array.isArray(value) && value.every((v) => Number.isSafeInteger(v) && v > 0)) return [...value];
  throw new Error(`peer store: ${what} must be an array of positive integers, got ${JSON.stringify(value)}`);
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`peer store: ${what} is not valid JSON`);
  }
}

function cloudLimits(value: unknown): PeerCloudLimits {
  const v = value as Record<string, unknown> | null;
  const field = (name: keyof PeerCloudLimits): number => {
    const n = v?.[name];
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) return n;
    throw new Error(`peer store: listing limit ${name} must be a non-negative integer, got ${JSON.stringify(n)}`);
  };
  if (typeof v !== 'object' || v === null) throw new Error('peer store: listing limits must be an object');
  return {
    messagesPerTowerPerMinute: field('messagesPerTowerPerMinute'),
    messagesPerPairPerMinute: field('messagesPerPairPerMinute'),
    queriesPerPairPerMinute: field('queriesPerPairPerMinute'),
  };
}

// ===========================================================================
// peer_settings: the switch, and the cached listing's own fields
// ===========================================================================

interface DbPeerSettings {
  id: 1;
  remote_messaging: number;
  remote_messaging_changed_at: number | null;
  listing_refreshed_at: number | null;
  listing_relay_protocols: string | null;
  listing_limits: string | null;
  listing_scope: string | null;
  listing_self_roles: string | null;
  coordinator_tower_id: string | null;
  coordinator_slug: string | null;
  coordinator_observed_at: number | null;
  coordinator_scope: string | null;
  coordinator_answer: string | null;
  coordinator_answered_at: number | null;
  coordinator_answer_scope: string | null;
  coordinator_answer_via: string | null;
}

function readSettingsRow(db: Database.Database): DbPeerSettings | null {
  return (db.prepare('SELECT * FROM peer_settings WHERE id = 1').get() as DbPeerSettings | undefined) ?? null;
}

export interface RemoteMessagingSetting {
  state: PeerSwitchState;
  /** When a human last turned it on or off; `null` if never. */
  changedAt: number | null;
}

/**
 * The receiving Tower's switch. Off unless a human has turned it on: with no settings row
 * (a fresh install, or one just upgraded by migration v21) it reads as off.
 */
export function readRemoteMessaging(db: Database.Database): RemoteMessagingSetting {
  const row = readSettingsRow(db);
  if (!row) return { state: 'off', changedAt: null };
  if (row.remote_messaging !== 0 && row.remote_messaging !== 1) {
    throw new Error(`peer store: unrecognised remote_messaging ${JSON.stringify(row.remote_messaging)}`);
  }
  return { state: row.remote_messaging === 1 ? 'on' : 'off', changedAt: row.remote_messaging_changed_at };
}

/** Turn the switch on or off. Only phase 4's human-only command reaches this. */
export function writeRemoteMessaging(db: Database.Database, state: PeerSwitchState, now: number): void {
  const value = oneOf(state, ['on', 'off'] as const, 'switch state') === 'on' ? 1 : 0;
  db.prepare(
    `INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET remote_messaging = excluded.remote_messaging,
                                   remote_messaging_changed_at = excluded.remote_messaging_changed_at`,
  ).run(value, epochMs(now, 'now'));
}

// ===========================================================================
// peer_settings: the key that signs read cursors (Spec 2125 section 6, "Pages")
// ===========================================================================

/** The length of the key that signs read cursors, in bytes. */
export const READ_CURSOR_KEY_BYTES = 32;

/**
 * The key that signs this Tower's read cursors: 32 random bytes, made on first use and kept, so a
 * cursor still verifies after a restart. Made by a statement that keeps a key already there and a
 * read back, so two first uses agree on one key. A row made here leaves the switch off, as no row does.
 */
export function readCursorKey(db: Database.Database): Buffer {
  const kept = storedCursorKey(db);
  if (kept !== null) return kept;
  db.prepare(
    `INSERT INTO peer_settings (id, read_cursor_key) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET read_cursor_key = COALESCE(peer_settings.read_cursor_key, excluded.read_cursor_key)`,
  ).run(randomBytes(READ_CURSOR_KEY_BYTES));
  const made = storedCursorKey(db);
  if (made === null) throw new Error('peer store: the read cursor key was not kept');
  return made;
}

/** The kept cursor key; `null` when none is kept yet. One of any other length is refused loudly. */
function storedCursorKey(db: Database.Database): Buffer | null {
  const row = db.prepare('SELECT read_cursor_key FROM peer_settings WHERE id = 1').get() as { read_cursor_key: unknown } | undefined;
  const key = row?.read_cursor_key ?? null;
  if (key === null) return null;
  if (!Buffer.isBuffer(key) || key.length !== READ_CURSOR_KEY_BYTES) {
    throw new Error(`peer store: the read cursor key is not ${READ_CURSOR_KEY_BYTES} bytes`);
  }
  return key;
}

// ===========================================================================
// peer_settings: a person's answer about the account's coordinator (Spec 2125 section 4)
// ===========================================================================

export const PEER_COORDINATOR_ANSWERS = ['allow', 'deny', 'grant'] as const;
/**
 * What a person answered: a yes (`allow`), a no (`deny`), or a choice of what the role may do
 * (`grant`, from `afx peer grant --coordinator`).
 */
export type PeerCoordinatorAnswer = (typeof PEER_COORDINATOR_ANSWERS)[number];

export const PEER_COORDINATOR_VIAS = ['command', 'page', 'cloud'] as const satisfies readonly PeerCoordinatorVia[];

export interface CoordinatorAnswerRecord {
  answer: PeerCoordinatorAnswer;
  answeredAt: number;
  /** The registration the answer was given under (`listingScope`): it stands only while Tower holds it. */
  registration: string;
  /** Which way it came (Spec 2388); `null` for an answer recorded before migration v36. */
  via: PeerCoordinatorVia | null;
}

/** The last answer a person gave, under whichever registration; `null` if none was ever given. */
export function readCoordinatorAnswer(db: Database.Database): CoordinatorAnswerRecord | null {
  const row = readSettingsRow(db);
  if (row === null || row.coordinator_answer === null) return null;
  return {
    answer: oneOf(row.coordinator_answer, PEER_COORDINATOR_ANSWERS, 'coordinator answer'),
    answeredAt: epochMs(row.coordinator_answered_at, 'coordinator answer time'),
    registration: nonEmpty(row.coordinator_answer_scope, 'coordinator answer registration'),
    via: row.coordinator_answer_via === null ? null : oneOf(row.coordinator_answer_via, PEER_COORDINATOR_VIAS, 'coordinator answer way'),
  };
}

/**
 * Record a person's answer, with its time, the registration it was given under and which way it came:
 * it replaces any earlier one as the answer that stands, and adds a line to the answers' history
 * (Spec 2388). Callers run it inside their own transaction, with what the answer changed.
 */
export function writeCoordinatorAnswer(
  db: Database.Database,
  answer: PeerCoordinatorAnswer,
  registration: string,
  now: number,
  via: PeerCoordinatorVia,
): void {
  const values = [
    oneOf(answer, PEER_COORDINATOR_ANSWERS, 'coordinator answer'),
    epochMs(now, 'now'),
    nonEmpty(registration, 'coordinator answer registration'),
    oneOf(via, PEER_COORDINATOR_VIAS, 'coordinator answer way'),
  ] as const;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO peer_settings (id, coordinator_answer, coordinator_answered_at, coordinator_answer_scope, coordinator_answer_via) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET coordinator_answer = excluded.coordinator_answer,
                                     coordinator_answered_at = excluded.coordinator_answered_at,
                                     coordinator_answer_scope = excluded.coordinator_answer_scope,
                                     coordinator_answer_via = excluded.coordinator_answer_via`,
    ).run(...values);
    db.prepare('INSERT INTO peer_coordinator_answers (answer, at, registration, via) VALUES (?, ?, ?, ?)').run(...values);
  })();
}

/** One line of the answers' history (Spec 2388). */
export interface CoordinatorAnswerRow {
  id: number;
  at: number;
  answer: PeerCoordinatorAnswer;
  via: PeerCoordinatorVia;
  registration: string;
}

interface DbCoordinatorAnswer {
  id: number;
  at: number;
  answer: string;
  via: string;
  registration: string;
}

/** The answers' history, newest first: those at or after `since` when it is given, at most `limit`. */
export function listCoordinatorAnswers(db: Database.Database, options: { since?: number; limit: number }): CoordinatorAnswerRow[] {
  const rows = db
    .prepare('SELECT * FROM peer_coordinator_answers WHERE at >= @since ORDER BY at DESC, id DESC LIMIT @limit')
    .all({ since: options.since ?? 0, limit: nonNegativeInt(options.limit, 'limit') }) as DbCoordinatorAnswer[];
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    answer: oneOf(r.answer, PEER_COORDINATOR_ANSWERS, 'coordinator answer'),
    via: oneOf(r.via, PEER_COORDINATOR_VIAS, 'coordinator answer way'),
    registration: nonEmpty(r.registration, 'coordinator answer registration'),
  }));
}

// ===========================================================================
// peer_towers, peer_tower_names: the cached listing
// ===========================================================================

/** The listing fields the cache keeps (the caller's own `self` is kept with the Tower's name, #1871). */
export interface ListingToCache {
  relay: { protocols: number[] } | null;
  limits: PeerCloudLimits;
  towers: readonly PeerListingTower[];
  /** The roles the listing's `self` holds (Spec 2125, C-5); absent when the listing did not say (an older cloud). */
  selfRoles?: readonly string[];
  /**
   * The registration the listing was fetched under (`listingScope` in `peer/peer-list.ts`):
   * the cloud's server URL and this Tower's id. A cache for another is not this Tower's.
   */
  fetchedFor: string;
}

export interface CachedListing {
  /** When the cached listing was fetched; `null` if this Tower has never listed its peers. */
  refreshedAt: number | null;
  /** The relay the last listing stated: its protocols, or `null` when it stated none (or never listed). */
  relayProtocols: number[] | null;
  /** The cloud's own limits as the last listing gave them; `null` if never listed. */
  limits: PeerCloudLimits | null;
  /**
   * The roles this Tower holds, as the last listing's `self` gave them (Spec 2125, C-5). Absent
   * when this Tower has never listed its peers, or its cloud predates roles and said nothing.
   */
  selfRoles?: string[];
  /** Each Tower carries `roles` only when it holds one; absent reads as none (C-5). */
  towers: PeerListingTower[];
}

interface DbPeerTower {
  tower_id: string;
  slug: string;
  online: number;
  protocols: string;
  remote_messaging: string;
  roles: string;
}

function roleList(value: unknown, what: string): string[] {
  if (isRoleList(value)) return [...value];
  throw new Error(`peer store: ${what} must be a list of roles, got ${JSON.stringify(value)}`);
}

function toListingTower(row: DbPeerTower): PeerListingTower {
  const roles = roleList(parseJson(row.roles, 'peer_towers.roles'), 'peer_towers.roles');
  return {
    towerId: row.tower_id,
    slug: row.slug,
    online: row.online === 1,
    protocols: protocolList(parseJson(row.protocols, 'peer_towers.protocols'), 'peer_towers.protocols'),
    remoteMessaging: oneOf(row.remote_messaging, LISTED_SWITCH_STATES, 'listed switch state'),
    ...(roles.length > 0 ? { roles } : {}),
  };
}

/**
 * Replace the cached listing with a newly fetched one, in one transaction: the Tower rows
 * are replaced wholesale, every slug seen is added to (or refreshed in) the former-names
 * table, which is never pruned while the registration stays the same, and the listing's
 * own fields, time and registration are stored. A listing for another registration than
 * the cached one starts the former names afresh.
 */
export function writeListing(db: Database.Database, listing: ListingToCache, now: number): void {
  const at = epochMs(now, 'now');
  const scope = nonEmpty(listing.fetchedFor, 'listing registration');
  const relay = listing.relay === null ? null : JSON.stringify(protocolList(listing.relay.protocols, 'relay protocols'));
  const limits = JSON.stringify(cloudLimits(listing.limits));
  const selfRoles = listing.selfRoles === undefined ? null : JSON.stringify(roleList(listing.selfRoles, 'listing self roles'));
  const towers = listing.towers.map((t) => ({
    tower_id: nonEmpty(t.towerId, 'tower id'),
    slug: nonEmpty(t.slug, 'tower slug'),
    online: t.online === true ? 1 : 0,
    protocols: JSON.stringify(protocolList(t.protocols, 'tower protocols')),
    remote_messaging: oneOf(t.remoteMessaging, LISTED_SWITCH_STATES, 'listed switch state'),
    roles: JSON.stringify(roleList(t.roles ?? [], 'tower roles')),
  }));
  db.transaction(() => {
    if (readListingScope(db) !== scope) db.prepare('DELETE FROM peer_tower_names').run();
    db.prepare('DELETE FROM peer_towers').run();
    const insertTower = db.prepare(
      'INSERT INTO peer_towers (tower_id, slug, online, protocols, remote_messaging, roles) VALUES (@tower_id, @slug, @online, @protocols, @remote_messaging, @roles)',
    );
    const noteName = db.prepare(
      `INSERT INTO peer_tower_names (tower_id, slug, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(tower_id, slug) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
    );
    for (const tower of towers) {
      insertTower.run(tower);
      noteName.run(tower.tower_id, tower.slug, at, at);
    }
    db.prepare(
      `INSERT INTO peer_settings (id, listing_refreshed_at, listing_relay_protocols, listing_limits, listing_scope, listing_self_roles)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET listing_refreshed_at = excluded.listing_refreshed_at,
                                     listing_relay_protocols = excluded.listing_relay_protocols,
                                     listing_limits = excluded.listing_limits,
                                     listing_scope = excluded.listing_scope,
                                     listing_self_roles = excluded.listing_self_roles`,
    ).run(at, relay, limits, scope, selfRoles);
  })();
}

function readListingScope(db: Database.Database): string | null {
  return readSettingsRow(db)?.listing_scope ?? null;
}

/**
 * Drop the cached listing, every former name and the remembered coordinator (Spec 2125), in one
 * transaction, unless they were fetched under the registration `scope`: after this Tower registers
 * with another account, Tower id or cloud, the previous registration's Towers are not its peers.
 * Grants are a human's and stay, and so does the record of coordinator changes. Returns which of
 * the two was dropped: the listing (its Towers and former names), the remembered coordinator.
 *
 * Read on every peer-list read, so the common answers cost one row read: the scope is this
 * one's, or there is none. A cached Tower or name exists only with a scope, since
 * {@link writeListing} sets it and this drops all three together.
 */
export function forgetListingUnlessFor(db: Database.Database, scope: string): { listing: boolean; coordinator: boolean } {
  nonEmpty(scope, 'listing registration');
  const settings = readSettingsRow(db);
  const listingStale = settings?.listing_scope != null && settings.listing_scope !== scope;
  const holderStale = settings?.coordinator_scope != null && settings.coordinator_scope !== scope;
  const dropped = { listing: listingStale, coordinator: holderStale };
  if (!listingStale && !holderStale) return dropped;
  db.transaction(() => {
    if (listingStale) {
      db.prepare('DELETE FROM peer_towers').run();
      db.prepare('DELETE FROM peer_tower_names').run();
      db.prepare(
        `UPDATE peer_settings SET listing_refreshed_at = NULL, listing_relay_protocols = NULL, listing_limits = NULL, listing_scope = NULL,
                                  listing_self_roles = NULL WHERE id = 1`,
      ).run();
    }
    if (holderStale) {
      db.prepare(
        `UPDATE peer_settings SET coordinator_tower_id = NULL, coordinator_slug = NULL, coordinator_observed_at = NULL,
                                  coordinator_scope = NULL WHERE id = 1`,
      ).run();
    }
  })();
  return dropped;
}

/** The cached listing's time and stated relay, without its Towers (read on every relay decision). */
export function readListingRelay(db: Database.Database): Pick<CachedListing, 'refreshedAt' | 'relayProtocols'> {
  return listingRelayOf(readSettingsRow(db));
}

function listingRelayOf(settings: DbPeerSettings | null): Pick<CachedListing, 'refreshedAt' | 'relayProtocols'> {
  return {
    refreshedAt: settings?.listing_refreshed_at ?? null,
    relayProtocols:
      settings?.listing_relay_protocols == null
        ? null
        : protocolList(parseJson(settings.listing_relay_protocols, 'listing relay'), 'listing relay'),
  };
}

/** The cached listing, as the last {@link writeListing} left it. */
export function readListing(db: Database.Database): CachedListing {
  const settings = readSettingsRow(db);
  const towers = (db.prepare('SELECT * FROM peer_towers ORDER BY slug, tower_id').all() as DbPeerTower[]).map(toListingTower);
  const selfRoles =
    settings?.listing_self_roles == null ? null : roleList(parseJson(settings.listing_self_roles, 'listing self roles'), 'listing self roles');
  return {
    ...listingRelayOf(settings),
    limits: settings?.listing_limits == null ? null : cloudLimits(parseJson(settings.listing_limits, 'listing limits')),
    ...(selfRoles === null ? {} : { selfRoles }),
    towers,
  };
}

/**
 * Who the cached listing names as the account's coordinator (Spec 2125, C-5): this Tower, another,
 * or none (never listed, an older cloud, or an account without one). Read by the same rule as a
 * listing just fetched.
 */
export function cachedCoordinator(listing: CachedListing): ListingCoordinator {
  return coordinatorAmong(listing.selfRoles, listing.towers);
}

export interface PeerTowerName {
  towerId: string;
  slug: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

/** Every slug a Tower has been listed under, current and former; all Towers when `towerId` is omitted. */
export function listTowerNames(db: Database.Database, towerId?: string): PeerTowerName[] {
  const rows = (
    towerId === undefined
      ? db.prepare('SELECT * FROM peer_tower_names ORDER BY tower_id, first_seen_at, slug').all()
      : db.prepare('SELECT * FROM peer_tower_names WHERE tower_id = ? ORDER BY first_seen_at, slug').all(towerId)
  ) as Array<{ tower_id: string; slug: string; first_seen_at: number; last_seen_at: number }>;
  return rows.map((r) => ({ towerId: r.tower_id, slug: r.slug, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at }));
}

// ===========================================================================
// peer_settings, peer_coordinator_changes: the account's coordinator as this Tower last saw it
// (Spec 2125 section 2). For display and the record only: authorization never reads it.
// ===========================================================================

/** A Tower named as the account's coordinator. */
export interface CoordinatorHolder {
  towerId: string;
  slug: string;
}

/** What this Tower remembers of the account's coordinator, under one registration. */
export interface CoordinatorMemory {
  /** The Tower last seen holding the role; `null` when the last observation named none. */
  holder: CoordinatorHolder | null;
  /** When that observation was made (a statement's `issuedAt`, or a listing's arrival). */
  observedAt: number;
  /** The registration it was observed under (`listingScope`). */
  registration: string;
}

/** The remembered coordinator, under whichever registration; `null` if nothing has been observed. */
export function readCoordinatorMemory(db: Database.Database): CoordinatorMemory | null {
  const row = readSettingsRow(db);
  if (row === null || row.coordinator_observed_at === null) return null;
  const towerId = row.coordinator_tower_id;
  return {
    holder: towerId === null ? null : { towerId: nonEmpty(towerId, 'coordinator tower id'), slug: nonEmpty(row.coordinator_slug, 'coordinator slug') },
    observedAt: epochMs(row.coordinator_observed_at, 'coordinator observation time'),
    registration: nonEmpty(row.coordinator_scope, 'coordinator registration'),
  };
}

/** A change of holder, as the record keeps it. */
export interface CoordinatorChangeInput {
  at: number;
  from: CoordinatorHolder | null;
  to: CoordinatorHolder | null;
  source: PeerCoordinatorSource;
}

export interface CoordinatorChangeRow extends CoordinatorChangeInput {
  id: number;
}

/**
 * Remember `memory`, and record `change` when the holder changed, in one transaction: the record
 * never says a change the memory does not hold, nor the reverse.
 */
export function rememberCoordinator(db: Database.Database, memory: CoordinatorMemory, change: CoordinatorChangeInput | null): void {
  const holder = memory.holder === null ? null : { towerId: nonEmpty(memory.holder.towerId, 'coordinator tower id'), slug: nonEmpty(memory.holder.slug, 'coordinator slug') };
  const observedAt = epochMs(memory.observedAt, 'coordinator observation time');
  const registration = nonEmpty(memory.registration, 'coordinator registration');
  db.transaction(() => {
    db.prepare(
      `INSERT INTO peer_settings (id, coordinator_tower_id, coordinator_slug, coordinator_observed_at, coordinator_scope) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET coordinator_tower_id = excluded.coordinator_tower_id,
                                     coordinator_slug = excluded.coordinator_slug,
                                     coordinator_observed_at = excluded.coordinator_observed_at,
                                     coordinator_scope = excluded.coordinator_scope`,
    ).run(holder?.towerId ?? null, holder?.slug ?? null, observedAt, registration);
    if (change !== null) {
      db.prepare(
        'INSERT INTO peer_coordinator_changes (at, from_tower_id, from_slug, to_tower_id, to_slug, source) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(
        epochMs(change.at, 'coordinator change time'),
        change.from === null ? null : nonEmpty(change.from.towerId, 'former coordinator id'),
        change.from === null ? null : nonEmpty(change.from.slug, 'former coordinator slug'),
        change.to === null ? null : nonEmpty(change.to.towerId, 'coordinator id'),
        change.to === null ? null : nonEmpty(change.to.slug, 'coordinator slug'),
        oneOf(change.source, PEER_COORDINATOR_SOURCES, 'coordinator change source'),
      );
    }
  })();
}

interface DbCoordinatorChange {
  id: number;
  at: number;
  from_tower_id: string | null;
  from_slug: string | null;
  to_tower_id: string | null;
  to_slug: string | null;
  source: string;
}

function holderOf(towerId: string | null, slug: string | null, what: string): CoordinatorHolder | null {
  if (towerId === null) return null;
  return { towerId: nonEmpty(towerId, `${what} id`), slug: nonEmpty(slug, `${what} slug`) };
}

/**
 * The recorded changes of coordinator, newest first: those at or after `since` when it is given,
 * those a Tower was part of (before or after) when `towerId` is given, at most `limit`.
 */
export function listCoordinatorChanges(
  db: Database.Database,
  options: { since?: number; towerId?: string; limit: number },
): CoordinatorChangeRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM peer_coordinator_changes
       WHERE at >= @since AND (@tower IS NULL OR from_tower_id = @tower OR to_tower_id = @tower)
       ORDER BY at DESC, id DESC LIMIT @limit`,
    )
    .all({ since: options.since ?? 0, tower: options.towerId ?? null, limit: nonNegativeInt(options.limit, 'limit') }) as DbCoordinatorChange[];
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    from: holderOf(r.from_tower_id, r.from_slug, 'former coordinator'),
    to: holderOf(r.to_tower_id, r.to_slug, 'coordinator'),
    source: oneOf(r.source, PEER_COORDINATOR_SOURCES, 'coordinator change source'),
  }));
}

// ===========================================================================
// peer_grants
// ===========================================================================

/**
 * Which grant (Spec 2125 section 3): its subject, its capability and, for mail, what it covers.
 *
 * | Field | A Tower's grant | The role's grant |
 * |---|---|---|
 * | `peerTowerId` | the peer Tower's id | `null` |
 *
 * | Field | `mail` | `read`, `read-decisions` |
 * |---|---|---|
 * | `scope` | what it covers | `null` |
 * | `workspacePath` | the workspace key; `null` for `all` and `every-architect` | `null` |
 * | `architect` | set exactly when the scope is `architect` | `null` |
 */
export interface PeerGrantKey {
  subject: PeerGrantSubject;
  peerTowerId: string | null;
  capability: PeerGrantCapability;
  scope: PeerGrantScope | null;
  workspacePath: string | null;
  architect: string | null;
}

export interface PeerGrant extends PeerGrantKey {
  /** What happens to the mail it admits; `null` for a read capability. */
  mode: PeerGrantMode | null;
  /**
   * The registration a role grant was made under (`listingScope`: the cloud's server URL and this
   * Tower's id), and the only one it applies under; `null` for a Tower's grant.
   */
  registration: string | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * A key as a writer names it. `subject` and `capability` may be left out for a Tower's mail grant,
 * the only kind there was before Spec 2125 and the meaning migration v27 gives every row it copies
 * (the same defaults as the DDL's). A key that leaves them out and does not fit that kind is refused.
 */
export type PeerGrantKeyInput = Omit<PeerGrantKey, 'subject' | 'capability'> & Partial<Pick<PeerGrantKey, 'subject' | 'capability'>>;

/** A grant as a writer names it: its key, its mode, and for the role the registration it is bound to. */
export type PeerGrantInput = PeerGrantKeyInput & { mode: PeerGrantMode | null; registration?: string | null };

interface DbPeerGrant {
  subject: string;
  peer_tower_id: string;
  capability: string;
  workspace_path: string;
  scope: string;
  architect: string;
  mode: string;
  registration: string;
  created_at: number;
  updated_at: number;
}

interface DbPeerGrantKey {
  subject: PeerGrantSubject;
  peer_tower_id: string;
  capability: PeerGrantCapability;
  workspace_path: string;
  scope: string;
  architect: string;
}

const GRANT_KEY_WHERE =
  'subject = @subject AND peer_tower_id = @peer_tower_id AND capability = @capability AND workspace_path = @workspace_path AND scope = @scope AND architect = @architect';

/**
 * The stored form of a key, each field checked against the others: '' stands for "none" in the
 * columns the primary key needs non-null (see PEER_GRANTS_COLUMNS).
 */
function grantKeyColumns(key: PeerGrantKeyInput): DbPeerGrantKey {
  const subject = oneOf(key.subject ?? 'tower', PEER_GRANT_SUBJECTS, 'grant subject');
  const capability = oneOf(key.capability ?? 'mail', PEER_GRANT_CAPABILITIES, 'grant capability');
  if ((subject === 'tower') !== (key.peerTowerId !== null)) {
    throw new Error(`peer store: a grant names a peer Tower exactly when its subject is a Tower (subject ${subject})`);
  }
  const peer = key.peerTowerId === null ? '' : nonEmpty(key.peerTowerId, 'grant peer Tower id');
  if (capability !== 'mail') {
    if (key.scope !== null || key.workspacePath !== null || key.architect !== null) {
      throw new Error(`peer store: a ${capability} grant has no recipients (scope, workspace or architect)`);
    }
    return { subject, peer_tower_id: peer, capability, workspace_path: '', scope: '', architect: '' };
  }
  const scope = oneOf(key.scope, PEER_GRANT_SCOPES, 'grant scope');
  if (TOWER_WIDE_SCOPES.includes(scope) !== (key.workspacePath === null)) {
    throw new Error(`peer store: a message grant has a workspace exactly when its scope is not 'all' or 'every-architect' (scope ${scope})`);
  }
  if ((scope === 'architect') !== (key.architect !== null)) {
    throw new Error(`peer store: a grant names an architect exactly when its scope is 'architect' (scope ${scope})`);
  }
  return {
    subject,
    peer_tower_id: peer,
    capability,
    workspace_path: key.workspacePath === null ? '' : nonEmpty(key.workspacePath, 'grant workspace'),
    scope,
    architect: key.architect === null ? '' : nonEmpty(key.architect, 'grant architect'),
  };
}

function toGrant(row: DbPeerGrant): PeerGrant {
  const subject = oneOf(row.subject, PEER_GRANT_SUBJECTS, 'grant subject');
  const capability = oneOf(row.capability, PEER_GRANT_CAPABILITIES, 'grant capability');
  const peerTowerId = subject === 'tower' ? nonEmpty(row.peer_tower_id, 'grant peer Tower id') : null;
  const registration = subject === 'coordinator' ? nonEmpty(row.registration, 'role grant registration') : null;
  const times = { createdAt: row.created_at, updatedAt: row.updated_at };
  if (capability !== 'mail') {
    return { subject, peerTowerId, capability, scope: null, workspacePath: null, architect: null, mode: null, registration, ...times };
  }
  const scope = oneOf(row.scope, PEER_GRANT_SCOPES, 'grant scope');
  return {
    subject,
    peerTowerId,
    capability,
    scope,
    workspacePath: TOWER_WIDE_SCOPES.includes(scope) ? null : row.workspace_path,
    architect: scope === 'architect' ? row.architect : null,
    mode: oneOf(row.mode, PEER_GRANT_MODES, 'grant mode'),
    registration,
    ...times,
  };
}

/**
 * Add a grant, or update the one with this key (its creation time is kept): a mail grant's mode,
 * and a role grant's registration, which rebinds a role grant made under an earlier registration
 * to the one it is written under. The checks a human's command makes first (the workspace is
 * registered, the architect exists, the listing names a coordinator) are the routes'; this
 * enforces the key's shape, a mode exactly for mail, and a registration exactly for the role.
 */
export function putGrant(db: Database.Database, grant: PeerGrantInput, now: number): PeerGrant {
  const key = grantKeyColumns(grant);
  const mode = key.capability === 'mail' ? oneOf(grant.mode, PEER_GRANT_MODES, 'grant mode') : '';
  if (key.capability !== 'mail' && grant.mode !== null) {
    throw new Error(`peer store: a ${key.capability} grant has no mode`);
  }
  const registration = grant.registration ?? null;
  if ((key.subject === 'coordinator') !== (registration !== null)) {
    throw new Error(`peer store: a grant names a registration exactly when its subject is the coordinator role (subject ${key.subject})`);
  }
  const at = epochMs(now, 'now');
  db.prepare(
    `INSERT INTO peer_grants (subject, peer_tower_id, capability, workspace_path, scope, architect, mode, registration, created_at, updated_at)
     VALUES (@subject, @peer_tower_id, @capability, @workspace_path, @scope, @architect, @mode, @registration, @at, @at)
     ON CONFLICT(subject, peer_tower_id, capability, workspace_path, scope, architect)
     DO UPDATE SET mode = excluded.mode, registration = excluded.registration, updated_at = excluded.updated_at`,
  ).run({ ...key, mode, registration: registration === null ? '' : nonEmpty(registration, 'role grant registration'), at });
  return toGrant(db.prepare(`SELECT * FROM peer_grants WHERE ${GRANT_KEY_WHERE}`).get(key) as DbPeerGrant);
}

/** Remove one grant. Returns true if it existed. */
export function removeGrant(db: Database.Database, key: PeerGrantKeyInput): boolean {
  return db.prepare(`DELETE FROM peer_grants WHERE ${GRANT_KEY_WHERE}`).run(grantKeyColumns(key)).changes > 0;
}

/**
 * Remove every grant that covers one workspace, from any subject and in any scope that names one
 * (Spec 2041: the workspace was removed). Returns how many were removed.
 */
export function removeGrantsForWorkspace(db: Database.Database, workspacePath: string): number {
  return db.prepare('DELETE FROM peer_grants WHERE workspace_path = ?').run(nonEmpty(workspacePath, 'grant workspace')).changes;
}

/**
 * Whose grants to list: a Tower's (`towerId`), the coordinator role's, or both, as the grants
 * considered for one request are (Spec 2125 section 2, check 3).
 */
export interface PeerGrantSubjects {
  towerId: string | null;
  coordinator: boolean;
}

const GRANT_ORDER = "CASE subject WHEN 'tower' THEN 0 ELSE 1 END, peer_tower_id, capability, workspace_path, scope, architect";

/**
 * Grants in a stable order, a Tower's before the role's: every grant; one Tower's (`peerTowerId`,
 * as before Spec 2125); or those of a Tower, the role, or both. With none, this Tower admits no
 * remote mail and answers no read.
 */
export function listGrants(db: Database.Database, which?: string | PeerGrantSubjects): PeerGrant[] {
  const subjects: PeerGrantSubjects | undefined = typeof which === 'string' ? { towerId: which, coordinator: false } : which;
  let rows: DbPeerGrant[];
  if (subjects === undefined) {
    rows = db.prepare(`SELECT * FROM peer_grants ORDER BY ${GRANT_ORDER}`).all() as DbPeerGrant[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM peer_grants
         WHERE (subject = 'tower' AND peer_tower_id = @tower) OR (subject = 'coordinator' AND @coordinator = 1)
         ORDER BY ${GRANT_ORDER}`,
      )
      .all({ tower: subjects.towerId ?? '', coordinator: subjects.coordinator ? 1 : 0 }) as DbPeerGrant[];
  }
  return rows.map(toGrant);
}

// ===========================================================================
// peer_outbox: mail waiting at the sending Tower
// ===========================================================================

export interface PeerOutboxRow {
  /** Acceptance order: the per-peer queue sends a peer's held rows in ascending `seq`. */
  seq: number;
  messageId: string;
  peerTowerId: string;
  toAddress: string;
  /** The sender as this Tower writes it (the record's `from`); `null` when it has no address. */
  fromAddress: string | null;
  /** The exact payload bytes; every retry sends these unchanged. */
  payload: Buffer;
  sentAt: number;
  fromWorkspacePath: string;
  fromAgent: string | null;
  state: PeerOutboxState;
  lastOutcome: PeerOutcome | null;
  lastReason: string | null;
  attempts: number;
  nextAttemptAt: number | null;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
}

interface DbPeerOutbox {
  seq: number;
  message_id: string;
  peer_tower_id: string;
  to_address: string;
  from_address: string | null;
  payload: Buffer;
  sent_at: number;
  from_workspace_path: string;
  from_agent: string | null;
  state: string;
  last_outcome: string | null;
  last_reason: string | null;
  attempts: number;
  next_attempt_at: number | null;
  created_at: number;
  updated_at: number;
  resolved_at: number | null;
}

function toOutbox(row: DbPeerOutbox): PeerOutboxRow {
  return {
    seq: row.seq,
    messageId: row.message_id,
    peerTowerId: row.peer_tower_id,
    toAddress: row.to_address,
    fromAddress: row.from_address,
    payload: row.payload,
    sentAt: row.sent_at,
    fromWorkspacePath: row.from_workspace_path,
    fromAgent: row.from_agent,
    state: oneOf(row.state, PEER_OUTBOX_STATES, 'outbox state'),
    lastOutcome: row.last_outcome === null ? null : oneOf(row.last_outcome, OUTCOMES, 'outbox outcome'),
    lastReason: reasonToken(row.last_reason, 'outbox reason'),
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
  };
}

export interface OutboxInsert {
  messageId: string;
  peerTowerId: string;
  toAddress: string;
  fromAddress: string | null;
  payload: Uint8Array;
  sentAt: number;
  fromWorkspacePath: string;
  fromAgent: string | null;
}

/** Persist a message for a peer as `held`, due at once. Returns the stored row. */
export function insertOutbox(db: Database.Database, input: OutboxInsert, now: number): PeerOutboxRow {
  const at = epochMs(now, 'now');
  if (!(input.payload instanceof Uint8Array) || input.payload.length === 0) {
    throw new Error('peer store: an outbox payload must be non-empty bytes');
  }
  const info = db
    .prepare(
      `INSERT INTO peer_outbox (message_id, peer_tower_id, to_address, from_address, payload, sent_at, from_workspace_path,
                                from_agent, state, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'held', 0, ?, ?, ?)`,
    )
    .run(
      nonEmpty(input.messageId, 'message id'),
      nonEmpty(input.peerTowerId, 'peer Tower id'),
      nonEmpty(input.toAddress, 'recipient address'),
      input.fromAddress === null ? null : nonEmpty(input.fromAddress, 'sender address'),
      Buffer.from(input.payload),
      epochMs(input.sentAt, 'sentAt'),
      nonEmpty(input.fromWorkspacePath, 'sending workspace'),
      input.fromAgent === null ? null : nonEmpty(input.fromAgent, 'sending agent'),
      at,
      at,
      at,
    );
  return toOutbox(db.prepare('SELECT * FROM peer_outbox WHERE seq = ?').get(info.lastInsertRowid) as DbPeerOutbox);
}

export function getOutbox(db: Database.Database, messageId: string): PeerOutboxRow | null {
  const row = db.prepare('SELECT * FROM peer_outbox WHERE message_id = ?').get(messageId) as DbPeerOutbox | undefined;
  return row ? toOutbox(row) : null;
}

/** Several messages by id at once, for a view of many rows; an id with no message is left out. */
export function getOutboxMany(db: Database.Database, messageIds: readonly string[]): Map<string, PeerOutboxRow> {
  const found = new Map<string, PeerOutboxRow>();
  if (messageIds.length === 0) return found;
  const rows = db
    .prepare('SELECT * FROM peer_outbox WHERE message_id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(messageIds)) as DbPeerOutbox[];
  for (const row of rows) found.set(row.message_id, toOutbox(row));
  return found;
}

/** Held rows, a peer's or every peer's, in acceptance order. */
export function listHeldOutbox(db: Database.Database, peerTowerId?: string): PeerOutboxRow[] {
  const rows = (
    peerTowerId === undefined
      ? db.prepare("SELECT * FROM peer_outbox WHERE state = 'held' ORDER BY seq").all()
      : db.prepare("SELECT * FROM peer_outbox WHERE peer_tower_id = ? AND state = 'held' ORDER BY seq").all(peerTowerId)
  ) as DbPeerOutbox[];
  return rows.map(toOutbox);
}

/**
 * How many messages wait at this Tower for a peer, per sending workspace as stored (Spec 1967):
 * a count without reading any message's payload, for the overview built on every refresh.
 */
export function countHeldOutboxBySender(db: Database.Database): Array<{ fromWorkspacePath: string; count: number }> {
  const rows = db
    .prepare("SELECT from_workspace_path AS path, COUNT(*) AS n FROM peer_outbox WHERE state = 'held' GROUP BY from_workspace_path")
    .all() as Array<{ path: string; n: number }>;
  return rows.map((row) => ({ fromWorkspacePath: row.path, count: row.n }));
}

/** How many messages wait at this Tower for one peer (the sender's per-peer cap counts these). */
export function countHeldOutbox(db: Database.Database, peerTowerId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM peer_outbox WHERE peer_tower_id = ? AND state = 'held'")
    .get(peerTowerId) as { n: number };
  return row.n;
}

/**
 * Note an attempt that left a row held: its answer, and when to try again. Held rows only.
 * Returns true if a held row was updated.
 */
export function recordOutboxAttempt(
  db: Database.Database,
  messageId: string,
  attempt: { outcome: PeerOutcome; reason: string | null; nextAttemptAt: number },
  now: number,
): boolean {
  const info = db
    .prepare(
      `UPDATE peer_outbox SET attempts = attempts + 1, last_outcome = ?, last_reason = ?, next_attempt_at = ?, updated_at = ?
       WHERE message_id = ? AND state = 'held'`,
    )
    .run(
      oneOf(attempt.outcome, OUTCOMES, 'outbox outcome'),
      reasonToken(attempt.reason, 'outbox reason'),
      epochMs(attempt.nextAttemptAt, 'next attempt time'),
      epochMs(now, 'now'),
      messageId,
    );
  return info.changes > 0;
}

/**
 * End a held row: `accepted` (the peer took it, delivered or held there), `refused`,
 * `dismissed` (by a human, before it was sent) or `expired` (its lifetime ran out).
 * `outcome` and `reason` are the answer that ended it, and replace the last answer's pair
 * (a `null` reason included). When no answer ended it (a dismissal, an expiry), both are
 * `null` and the last answer's pair is kept. Only a held row can be resolved, so a resolved
 * row never changes again. Returns true if it was resolved.
 */
export function resolveOutbox(
  db: Database.Database,
  messageId: string,
  resolution: { state: PeerOutboxResolvedState; outcome: PeerOutcome | null; reason: string | null; attempted: boolean },
  now: number,
): boolean {
  const state = oneOf(resolution.state, PEER_OUTBOX_STATES, 'outbox state');
  if (state === 'held') throw new Error("peer store: resolveOutbox ends a row; 'held' is not a resolution");
  if (resolution.outcome === null && resolution.reason !== null) {
    throw new Error('peer store: a resolution with no answer has no reason either');
  }
  const answered = resolution.outcome === null ? 0 : 1;
  const at = epochMs(now, 'now');
  const info = db
    .prepare(
      `UPDATE peer_outbox SET state = ?, attempts = attempts + ?,
              last_outcome = CASE WHEN ? = 1 THEN ? ELSE last_outcome END,
              last_reason = CASE WHEN ? = 1 THEN ? ELSE last_reason END,
              next_attempt_at = NULL, updated_at = ?, resolved_at = ?
       WHERE message_id = ? AND state = 'held'`,
    )
    .run(
      state,
      resolution.attempted ? 1 : 0,
      answered,
      resolution.outcome === null ? null : oneOf(resolution.outcome, OUTCOMES, 'outbox outcome'),
      answered,
      reasonToken(resolution.reason, 'outbox reason'),
      at,
      at,
      messageId,
    );
  return info.changes > 0;
}

// ===========================================================================
// peer_answer_runs: a run of like answers to the messages for one peer
// ===========================================================================

export const PEER_RUN_ANSWERS = ['not-verified', 'cloud-error', 'clock-skew'] as const;
/** The answers whose run the sending Tower keeps (gaps G10, G15 and G12). */
export type PeerRunAnswer = (typeof PEER_RUN_ANSWERS)[number];

export interface PeerAnswerRun {
  peerTowerId: string;
  answer: PeerRunAnswer;
  /** How many answers in a row, for messages to this peer, were this one. */
  run: number;
  firstAt: number;
  lastAt: number;
}

/**
 * Note the answer a message for `peerTowerId` got: one of the run answers extends that
 * peer's run of it, or starts a new one; `null` (any other answer) ends the run. One
 * statement, so two answers noted at once cannot both start a run.
 */
export function notePeerAnswer(db: Database.Database, peerTowerId: string, answer: PeerRunAnswer | null, now: number): void {
  const peer = nonEmpty(peerTowerId, 'peer Tower id');
  const at = epochMs(now, 'now');
  if (answer === null) {
    db.prepare('DELETE FROM peer_answer_runs WHERE peer_tower_id = ?').run(peer);
    return;
  }
  db.prepare(
    `INSERT INTO peer_answer_runs (peer_tower_id, answer, run, first_at, last_at) VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(peer_tower_id) DO UPDATE SET
       run = CASE WHEN answer = excluded.answer THEN run + 1 ELSE 1 END,
       first_at = CASE WHEN answer = excluded.answer THEN first_at ELSE excluded.first_at END,
       answer = excluded.answer,
       last_at = excluded.last_at`,
  ).run(peer, oneOf(answer, PEER_RUN_ANSWERS, 'run answer'), at, at);
}

/** Every peer's current run, or one peer's. */
export function listPeerAnswerRuns(db: Database.Database, peerTowerId?: string): PeerAnswerRun[] {
  const rows = (
    peerTowerId === undefined
      ? db.prepare('SELECT * FROM peer_answer_runs ORDER BY peer_tower_id').all()
      : db.prepare('SELECT * FROM peer_answer_runs WHERE peer_tower_id = ?').all(peerTowerId)
  ) as Array<{ peer_tower_id: string; answer: string; run: number; first_at: number; last_at: number }>;
  return rows.map((r) => ({
    peerTowerId: r.peer_tower_id,
    answer: oneOf(r.answer, PEER_RUN_ANSWERS, 'run answer'),
    run: nonNegativeInt(r.run, 'run length'),
    firstAt: r.first_at,
    lastAt: r.last_at,
  }));
}

// ===========================================================================
// peer_accepted: accepted once, at the receiving Tower
// ===========================================================================

export interface PeerAcceptedRow {
  peerTowerId: string;
  messageId: string;
  payloadSha256: string;
  mailboxId: string;
  state: PeerAcceptedState;
  /** With `held`, the reason a duplicate is told; otherwise `null`. */
  reason: PeerHeldReason | null;
  /** `sentAt` plus the 30-day lifetime: the row is kept until then, whatever the mailbox retention. */
  expiresAt: number;
  acceptedAt: number;
  updatedAt: number;
}

interface DbPeerAccepted {
  peer_tower_id: string;
  message_id: string;
  payload_sha256: string;
  mailbox_id: string;
  state: string;
  reason: string | null;
  expires_at: number;
  accepted_at: number;
  updated_at: number;
}

function toAccepted(row: DbPeerAccepted): PeerAcceptedRow {
  const { state, reason } = checkedState(row.state, row.reason);
  return {
    peerTowerId: row.peer_tower_id,
    messageId: row.message_id,
    payloadSha256: row.payload_sha256,
    mailboxId: row.mailbox_id,
    state,
    reason,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    updatedAt: row.updated_at,
  };
}

/**
 * A state and reason as a duplicate is told them: a reason with `held` and only with `held`,
 * since a `held` answer always carries one. Checked on every write and every read, so a row
 * that breaks it fails where it is written, not when a duplicate arrives.
 */
function checkedState(state: unknown, reason: unknown): { state: PeerAcceptedState; reason: PeerHeldReason | null } {
  const s = oneOf(state, PEER_ACCEPTED_STATES, 'accepted state');
  const r = reason === null ? null : oneOf(reason, HELD_REASONS, 'accepted reason');
  if (s !== 'held' && r !== null) throw new Error(`peer store: an accepted message that is ${s} has no reason`);
  if (s === 'held' && r === null) throw new Error('peer store: an accepted message that is held needs its reason');
  return { state: s, reason: r };
}

export interface AcceptedInsert {
  peerTowerId: string;
  messageId: string;
  payloadSha256: string;
  mailboxId: string;
  /** The payload's send time; the row expires 30 days after it. */
  sentAt: number;
  state: PeerAcceptedState;
  reason: PeerHeldReason | null;
}

/**
 * Insert the accepted-once row for a message. Called only by `enqueueRemote` in
 * `db/mailbox.ts`, first, inside the transaction that also inserts the mailbox row.
 * Returns false, writing nothing, when a row for this peer and message id already exists:
 * the primary key is what decides a race between two arrivals of one message.
 */
export function insertAccepted(db: Database.Database, row: AcceptedInsert, now: number): boolean {
  const at = epochMs(now, 'now');
  const { state, reason } = checkedState(row.state, row.reason);
  if (!/^[0-9a-f]{64}$/.test(row.payloadSha256)) {
    throw new Error('peer store: payloadSha256 must be 64 lower-case hex digits');
  }
  const info = db
    .prepare(
      `INSERT INTO peer_accepted (peer_tower_id, message_id, payload_sha256, mailbox_id, state, reason, expires_at, accepted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(peer_tower_id, message_id) DO NOTHING`,
    )
    .run(
      nonEmpty(row.peerTowerId, 'peer Tower id'),
      nonEmpty(row.messageId, 'message id'),
      row.payloadSha256,
      nonEmpty(row.mailboxId, 'mailboxId'),
      state,
      reason,
      epochMs(row.sentAt, 'sentAt') + PEER_MESSAGE_LIFETIME_MS,
      at,
      at,
    );
  return info.changes > 0;
}

export function getAccepted(db: Database.Database, peerTowerId: string, messageId: string): PeerAcceptedRow | null {
  const row = db
    .prepare('SELECT * FROM peer_accepted WHERE peer_tower_id = ? AND message_id = ?')
    .get(peerTowerId, messageId) as DbPeerAccepted | undefined;
  return row ? toAccepted(row) : null;
}

/**
 * An accepted message's current state as an answer, from this row alone, so it holds after
 * the mailbox row has been pruned. A dismissed message is refused as `dismissed`. The first
 * arrival is answered with it once its gate attempt is over.
 */
export function currentAnswer(row: PeerAcceptedRow): Extract<ReceiverAnswer, { outcome: 'delivered' | 'held' }> | { outcome: 'refused'; reason: 'dismissed' } {
  switch (row.state) {
    case 'delivered':
      return { outcome: 'delivered' };
    case 'held':
      // checkedState refuses a held row without a reason on write and on read.
      if (row.reason === null) throw new Error(`peer store: accepted message ${row.messageId} is held with no reason`);
      return { outcome: 'held', reason: row.reason };
    case 'dismissed':
      return { outcome: 'refused', reason: 'dismissed' };
  }
}

/**
 * What a second arrival of an accepted message is told (contract section 5, step 9, same
 * payload hash): the first message's {@link currentAnswer}, marked as a duplicate.
 */
export function duplicateAnswer(row: PeerAcceptedRow): ReceiverAnswer {
  return { ...currentAnswer(row), duplicate: true };
}

/** Messages from one peer accepted here and not yet delivered or dismissed (the receiver's per-peer cap). */
export function countUndeliveredAccepted(db: Database.Database, peerTowerId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM peer_accepted WHERE peer_tower_id = ? AND state = 'held'")
    .get(peerTowerId) as { n: number };
  return row.n;
}

/**
 * Mirror a change of remote mailbox rows into their accepted-once rows: one statement over
 * exactly the mailbox ids given, all moving to the same state. Called only by the writers in
 * `db/mailbox.ts`, inside the transaction of the mailbox write, with the ids that write
 * actually changed. A row already in this state and reason is left alone, so a change that a
 * duplicate would not be told about (a gate detail moving under the same reason) rewrites
 * nothing. A mailbox id with no accepted row is skipped: that row expired and was pruned, and
 * a retry of its message is refused as expired. Returns how many accepted rows changed.
 */
export function mirrorAcceptedState(
  db: Database.Database,
  mailboxIds: readonly string[],
  state: PeerAcceptedState,
  reason: PeerHeldReason | null,
  now: number,
): number {
  if (mailboxIds.length === 0) return 0;
  const checked = checkedState(state, reason);
  const info = db
    .prepare(
      `UPDATE peer_accepted SET state = ?, reason = ?, updated_at = ?
       WHERE mailbox_id IN (SELECT value FROM json_each(?)) AND (state IS NOT ? OR reason IS NOT ?)`,
    )
    .run(checked.state, checked.reason, epochMs(now, 'now'), JSON.stringify(mailboxIds), checked.state, checked.reason);
  return info.changes;
}

// ===========================================================================
// peer_records: every cross-Tower attempt, without bodies
// ===========================================================================

/** One attempt, as either end records it. No field carries a body, statement, MAC or secret. */
export interface PeerRecordInput {
  direction: PeerRecordDirection;
  at: number;
  kind: PeerRequestKind | null;
  /** The other Tower: at the sender, the recipient; at the receiver, the verified sender. */
  peerTowerId: string | null;
  peerSlug: string | null;
  /** At the receiver, before the MAC has verified: the tunnel session it arrived on. */
  tunnelSession: string | null;
  messageId: string | null;
  fromAddress: string | null;
  toAddress: string | null;
  payloadSize: number | null;
  outcome: PeerOutcome;
  reason: string | null;
  /** A query's read (Spec 2125); `null` (or absent) for a message, and for a query recorded without one. */
  queryWhat?: PeerQueryWhat | null;
  /** An answered query's size in bytes, never its content; `null` (or absent) otherwise. */
  answerSize?: number | null;
  /** Inbound: the grant subject that admitted it (Spec 2125); `null` (or absent) when none did, and outbound. */
  admittedBy?: PeerGrantSubject | null;
}

/** A flooded attempt, counted rather than stored (Departures, C5). */
export interface PeerAggregateInput {
  direction: PeerRecordDirection;
  at: number;
  /** Who it is counted against: a Tower, or (unverified, at the receiver) a tunnel session. */
  sender: { peerTowerId: string } | { tunnelSession: string };
  outcome: PeerOutcome;
  reason: string | null;
  /** Kept apart in the count, so a minute of one read is not counted with discovery or mail. */
  queryWhat?: PeerQueryWhat | null;
  /** Kept apart in the count, so what the role admitted is not counted with what a Tower grant did. */
  admittedBy?: PeerGrantSubject | null;
}

export interface PeerRecordRow extends PeerRecordInput {
  id: number;
  /** For an aggregate row, its minute's last attempt (`at` is the first); otherwise equal to `at`. */
  lastAt: number;
  count: number;
  aggregate: boolean;
}

interface DbPeerRecord {
  id: number;
  direction: string;
  first_at: number;
  last_at: number;
  count: number;
  aggregate_key: string | null;
  kind: string | null;
  peer_tower_id: string | null;
  peer_slug: string | null;
  tunnel_session: string | null;
  message_id: string | null;
  from_address: string | null;
  to_address: string | null;
  payload_size: number | null;
  outcome: string;
  reason: string | null;
  query_what: string | null;
  answer_size: number | null;
  admitted_by: string | null;
}

function optionalOneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T | null {
  return value === null || value === undefined ? null : oneOf(value, allowed, what);
}

function toRecord(row: DbPeerRecord): PeerRecordRow {
  return {
    id: row.id,
    direction: oneOf(row.direction, PEER_RECORD_DIRECTIONS, 'record direction'),
    at: row.first_at,
    lastAt: row.last_at,
    count: row.count,
    aggregate: row.aggregate_key !== null,
    kind: row.kind === null ? null : oneOf(row.kind, KINDS, 'record kind'),
    peerTowerId: row.peer_tower_id,
    peerSlug: row.peer_slug,
    tunnelSession: row.tunnel_session,
    messageId: row.message_id,
    fromAddress: row.from_address,
    toAddress: row.to_address,
    payloadSize: row.payload_size,
    outcome: oneOf(row.outcome, OUTCOMES, 'record outcome'),
    reason: reasonToken(row.reason, 'record reason'),
    queryWhat: optionalOneOf(row.query_what, PEER_QUERY_WHATS, 'record query read'),
    answerSize: row.answer_size,
    admittedBy: optionalOneOf(row.admitted_by, PEER_GRANT_SUBJECTS, 'record admitting subject'),
  };
}

/** Record one attempt as its own row. */
export function insertRecord(db: Database.Database, record: PeerRecordInput): number {
  const at = epochMs(record.at, 'record time');
  const info = db
    .prepare(
      `INSERT INTO peer_records (direction, first_at, last_at, count, aggregate_key, kind, peer_tower_id, peer_slug, tunnel_session,
                                 message_id, from_address, to_address, payload_size, outcome, reason, query_what, answer_size, admitted_by)
       VALUES (?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      oneOf(record.direction, PEER_RECORD_DIRECTIONS, 'record direction'),
      at,
      at,
      record.kind === null ? null : oneOf(record.kind, KINDS, 'record kind'),
      record.peerTowerId,
      record.peerSlug,
      record.tunnelSession,
      record.messageId,
      record.fromAddress,
      record.toAddress,
      record.payloadSize === null ? null : nonNegativeInt(record.payloadSize, 'payload size'),
      oneOf(record.outcome, OUTCOMES, 'record outcome'),
      reasonToken(record.reason, 'record reason'),
      optionalOneOf(record.queryWhat, PEER_QUERY_WHATS, 'record query read'),
      record.answerSize == null ? null : nonNegativeInt(record.answerSize, 'answer size'),
      optionalOneOf(record.admittedBy, PEER_GRANT_SUBJECTS, 'record admitting subject'),
    );
  return Number(info.lastInsertRowid);
}

/**
 * Count one flooded attempt: the row for its direction, sender, outcome, reason, read, admitting
 * subject and minute gains one, keeping the first and last times; the first attempt of a minute
 * creates it. A counted row has no answer size, since it stands for many attempts.
 */
export function countAggregate(db: Database.Database, attempt: PeerAggregateInput): void {
  const at = epochMs(attempt.at, 'record time');
  const direction = oneOf(attempt.direction, PEER_RECORD_DIRECTIONS, 'record direction');
  const outcome = oneOf(attempt.outcome, OUTCOMES, 'record outcome');
  const reason = reasonToken(attempt.reason, 'record reason');
  const queryWhat = optionalOneOf(attempt.queryWhat, PEER_QUERY_WHATS, 'record query read');
  const admittedBy = optionalOneOf(attempt.admittedBy, PEER_GRANT_SUBJECTS, 'record admitting subject');
  const peerTowerId = 'peerTowerId' in attempt.sender ? nonEmpty(attempt.sender.peerTowerId, 'sender Tower id') : null;
  const tunnelSession = 'tunnelSession' in attempt.sender ? nonEmpty(attempt.sender.tunnelSession, 'tunnel session') : null;
  const minute = Math.floor(at / MINUTE_MS) * MINUTE_MS;
  // The two Spec 2125 fields join the key only when one is set: a count with neither (an unverified
  // request's, say) keeps the key it had before them. A rate-limited message now carries the grant
  // subject that admitted it, so its rows split by subject.
  const extra = queryWhat === null && admittedBy === null ? [] : [queryWhat, admittedBy];
  const key = JSON.stringify([direction, peerTowerId, tunnelSession, outcome, reason, minute, ...extra]);
  db.prepare(
    `INSERT INTO peer_records (direction, first_at, last_at, count, aggregate_key, peer_tower_id, tunnel_session, outcome, reason, query_what, admitted_by)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(aggregate_key) WHERE aggregate_key IS NOT NULL
     DO UPDATE SET count = count + 1, first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at)`,
  ).run(direction, at, at, key, peerTowerId, tunnelSession, outcome, reason, queryWhat, admittedBy);
}

/** The record, newest first; a peer's when `peerTowerId` is given. */
export function listRecords(db: Database.Database, options: { peerTowerId?: string; limit?: number } = {}): PeerRecordRow[] {
  const limit = options.limit ?? 1000;
  const rows = (
    options.peerTowerId === undefined
      ? db.prepare('SELECT * FROM peer_records ORDER BY last_at DESC, id DESC LIMIT ?').all(limit)
      : db.prepare('SELECT * FROM peer_records WHERE peer_tower_id = ? ORDER BY last_at DESC, id DESC LIMIT ?').all(options.peerTowerId, limit)
  ) as DbPeerRecord[];
  return rows.map(toRecord);
}

// ===========================================================================
// Prune
// ===========================================================================

export interface PeerPruneResult {
  /** The retention actually used: the one asked for, raised to 30 days. */
  retentionDays: number;
  records: number;
  outbox: number;
  accepted: number;
  /** Recorded changes of the account's coordinator (Spec 2125), pruned with the record. */
  coordinatorChanges: number;
  /** Lines of the coordinator answers' history (Spec 2388), pruned with the record; the answer that stands is kept. */
  coordinatorAnswers: number;
}

/**
 * Remove what the peer tables no longer need to keep. The retention asked for is raised to
 * {@link PEER_MIN_RETENTION_DAYS}, since a Tower keeps its record for at least 30 days.
 * Removes record rows, ordinary and aggregate, last touched before the retention; resolved
 * outbox rows resolved before it; recorded coordinator changes observed before it; the coordinator
 * answers' history given before it (the answer that stands, in `peer_settings`, is kept); and
 * accepted-once rows past their own expiry, which does not depend on the retention. A held
 * outbox row is never removed.
 */
export function prunePeerStorage(db: Database.Database, retentionDays: number, now: number): PeerPruneResult {
  if (!Number.isFinite(retentionDays)) {
    throw new Error(`peer store: retention must be a number of days, got ${JSON.stringify(retentionDays)}`);
  }
  const days = Math.max(PEER_MIN_RETENTION_DAYS, retentionDays);
  const at = epochMs(now, 'now');
  const cutoff = at - days * DAY_MS;
  return db.transaction(() => ({
    retentionDays: days,
    records: db.prepare('DELETE FROM peer_records WHERE last_at < ?').run(cutoff).changes,
    outbox: db
      .prepare("DELETE FROM peer_outbox WHERE state != 'held' AND resolved_at IS NOT NULL AND resolved_at < ?")
      .run(cutoff).changes,
    accepted: db.prepare('DELETE FROM peer_accepted WHERE expires_at < ?').run(at).changes,
    coordinatorChanges: db.prepare('DELETE FROM peer_coordinator_changes WHERE at < ?').run(cutoff).changes,
    coordinatorAnswers: db.prepare('DELETE FROM peer_coordinator_answers WHERE at < ?').run(cutoff).changes,
  }))();
}
