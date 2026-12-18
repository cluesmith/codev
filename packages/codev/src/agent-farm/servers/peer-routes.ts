/**
 * The local Tower routes behind `afx peer on|off|list|grants|grant|revoke|limits|show` (Spec 1967).
 *
 * Reached only through `handleRequest`'s key check, like every other route. Most are the
 * receiving Tower's own decisions about who may message whom, made by its owner:
 *
 *   GET  /api/peer/switch         the remote-messaging switch
 *   PUT  /api/peer/switch         turn it on (a human's act) or off; the change is reported to Codev Cloud
 *   GET  /api/peer/towers         my other Towers, from Codev Cloud within its call budget, else cached
 *   GET  /api/peer/panel          the same, for the Peers panel on Tower's home page, and whether it came through the cloud
 *   GET  /api/peer/grants         this Tower's grants [?tower=<tower-ref>]
 *   POST /api/peer/grants         add grants (a human's act)
 *   POST /api/peer/grants/revoke  remove grants
 *   GET  /api/peer/limits         the limits this Tower enforces itself, and Codev Cloud's
 *   GET  /api/peer/show           what a peer lets this Tower message ?tower=<tower-ref>, asked of it
 *   GET  /api/peer/status         remote messaging at a glance, from what this Tower knows (no cloud call)
 *   GET  /api/peer/outbox         mail from a workspace waiting here for a peer ?workspace=<path>,
 *                                 or the Machine Manager's ?scope=machine (Issue #2105)
 *   GET  /api/peer/log            the record of cross-Tower attempts [?tower=<tower-ref>][&limit=<n>]
 *   GET  /api/peer/coordinator    the account's coordinator here: who, what it may do and why, the sentence (no cloud call)
 *   POST /api/peer/coordinator    turn the account's coordinator off here (anyone), or back on (a person, at this machine)
 *   GET  /api/peer/read           one read ?read=machine|agents|decisions|quota[&tower=<tower-ref>][&workspace=<name>]: this Tower's, or another's asked of it (Spec 2125; quota, Issue #2452, takes no workspace)
 *
 * Turning the switch on and adding a grant widen who may put text into an agent's prompt, or
 * read this Tower, so each requires `humanApproved: true`, which the CLI sends only for
 * `--a-human-explicitly-approved-this` (Decision 9), and neither is accepted from Codev
 * Cloud's tunnel: they are acts of the owner at this machine, and the dashboard has no
 * control that makes them. Turning the switch off and removing grants only narrow access,
 * and need neither.
 *
 * A grant's subject is a peer Tower or the account's coordinator role (Spec 2125). What the role
 * may do here is the rule's (Spec 2402, `peer/coordinator-access.ts`): by connecting, the yes
 * bundle, unstored, until a choice is made at this machine; then exactly what is stored. Every
 * change to the role is bound to the registration Tower holds, and refused without one:
 *
 * - a no (`deny`, `afx peer coordinator deny`) is anyone's, through Codev Cloud's tunnel too, and
 *   always recorded: under a default of yes, an unrecorded no would undo itself;
 * - a yes (`allow`) is a person's, at this machine. It stores what is missing of the bundle and
 *   leaves the switch alone: off always wins, and turning it on is its own act;
 * - a grant or a revoke made while the role has the default stores the bundle first, in the same
 *   transaction, so it widens or narrows what the role has, never falls back to it; a revoke that
 *   leaves nothing records a no, and a revoke never clears one.
 *
 * An answer names the registration it was given under, and is refused unless Tower holds that one
 * now: it is never bound to an earlier registration. No change to the role needs the listing to
 * name a coordinator: the bundle already belongs to one named later.
 *
 * Everything the handlers read is injected ({@link PeerRouteDeps}), so the tests drive the
 * real handlers over HTTP against a temporary database.
 */

import type http from 'node:http';
import type Database from 'better-sqlite3';
import {
  PEER_READ_NAMES,
  REMOTE_REFUSED_ERROR,
  type PeerCloudRelay,
  type PeerGrantChange,
  type PeerGrantModeName,
  type PeerGrantResponse,
  type PeerGrantSubjectView,
  type PeerGrantsResponse,
  type PeerGrantView,
  type PeerLimitsResponse,
  type PeerCoordinatorAnswerResponse,
  type PeerCoordinatorResponse,
  type PeerLogResponse,
  type PeerOutboxResponse,
  type PeerPanelResponse,
  type PeerReadName,
  type PeerReadResponse,
  type PeerRevokeResponse,
  type PeerShowResponse,
  type PeerStatusResponse,
  type PeerSwitchReport,
  type PeerSwitchResponse,
  type PeerSwitchState,
  type PeerTowersResponse,
} from '@cluesmith/codev-types';
import type { ResolvedPeerSettings } from '../../lib/config.js';
import { parseJsonBody, BodyTooLargeError, refuseOversizedBody } from '../utils/server-utils.js';
import { isOverTunnel, notOverTunnelMessage } from '../lib/tunnel-client.js';
import {
  describeGrant,
  grantHasTarget,
  namesRecipients,
  peerNameOf,
  resolveGrantTargets,
  resolvePeerTower,
  type GrantRecipientsInput,
  type GrantSubject,
  type GrantTarget,
  type GrantWorld,
  type OwnTower,
} from '../peer/grants.js';
import { HUMAN_APPROVAL_FLAG, readSwitch, setSwitch } from '../peer/switch.js';
import { withdrawRemoteMail } from '../peer/receiver.js';
import { coordinatorNow } from '../peer/coordinator.js';
import { coordinatorView } from '../peer/consent.js';
import { COORDINATOR_BUNDLE, ROLE_GRANTS, coordinatorAccess, roleHasDefault, unstoredBundle } from '../peer/coordinator-access.js';
import { ALLOW_IS_A_PERSONS, COORDINATOR_NOT_CONNECTED, roleChangeSentence } from '../peer/coordinator-words.js';
import { listingScope, type PeerListRefresh } from '../peer/peer-list.js';
import type { PeerReadAskResult, PeerShowResult } from '../peer/sender.js';
import type { Outbox } from '../peer/outbox.js';
import { buildRead, type PeerReadSources } from '../peer/reads.js';
import { clockSkewSince } from '../peer/records.js';
import {
  heldOutboxForMachineManager,
  heldOutboxForWorkspace,
  marksByPeer,
  outboxMessageView,
  peerNamer,
  queueHeads,
  readLog,
} from '../peer/surfaces.js';
import { countReleasedWaiting, countReleasedWaitingFromCoordinator } from '../db/mailbox.js';
import {
  listGrants,
  listTowerNames,
  putGrant,
  readListing,
  removeGrant,
  writeCoordinatorAnswer,
  PEER_GRANT_MODES,
  type PeerGrant,
  type PeerGrantSubjects,
  type PeerReadCapability,
} from '../peer/store.js';

/** The prefix every route here is under. */
export const PEER_ROUTE_PREFIX = '/api/peer/';

/** A grant request is a handful of short strings; anything near this is not one. */
const MAX_BODY_BYTES = 64 * 1024;

/** How many rows `afx peer log` shows unless it asks for more, and the most it may ask for. */
export const PEER_LOG_DEFAULT_LIMIT = 50;
export const PEER_LOG_MAX_LIMIT = 1000;

/** What the routes ask of Codev Cloud and the peer list (`peer/cloud-wiring.ts` in production). */
export interface PeerCloudRouteDeps {
  /** Drop a cached peer list fetched under another registration than this Tower's now. */
  scopeToRegistration(): void;
  /**
   * The registration this Tower holds now (`listingScope`: the cloud's server URL and this Tower's
   * id), which a role grant is bound to (Spec 2125); `null` when it has none, or the cloud removed it.
   */
  registration(): string | null;
  /** Fetch the peer list on demand, within the call budget; the cached list stands on any failure. */
  refreshListing(): Promise<PeerListRefresh>;
  /** Whether the cloud has a relay, as this Tower knows it now. */
  relay(): PeerCloudRelay;
  /** Tell the cloud the switch changed, and say what was done. */
  reportSwitch(state: PeerSwitchState): PeerSwitchReport;
  /** Is this Tower's own tunnel up? */
  tunnelUp(): boolean;
  /** Look at held mail now: the switch has just turned on, which may let it leave. */
  wakeOutbox(): void;
  /** Ask a peer what it lets this Tower message (`afx peer show`): one discovery query, never held. */
  show(tower: string): Promise<PeerShowResult>;
  /** Read another Tower (Spec 2125 section 7): one page of one read, checked; never held. */
  read(tower: string, read: PeerReadName, workspace?: string): Promise<PeerReadAskResult>;
  /** The outbox, for what `afx inbox` shows of mail waiting for a peer. */
  outbox(): Pick<Outbox, 'inFlightFor' | 'pausedBecause'>;
}

/** What the handlers read. Each is called per request, so a test can change the world between calls. */
export interface PeerRouteDeps {
  db: () => Database.Database;
  now: () => number;
  /** This Tower's workspaces and architects now. */
  world: () => GrantWorld;
  /** This Tower's identity with Codev Cloud, when it has one. */
  ownTower: () => OwnTower;
  /** The `peer` settings of the user's config, checked; throws on a malformed value. */
  settings: () => ResolvedPeerSettings;
  /** Codev Cloud, as the sending Tower sees it. */
  cloud: () => PeerCloudRouteDeps;
  /** What this Tower's reads are built from (Spec 2125): the projection that also answers a peer. */
  reads: PeerReadSources;
  log: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A refusal made before the request's body is read, answered as an oversized body is
 * (`refuseOversizedBody`), so the client receives it while it may still be sending.
 */
class RefusedBeforeBody extends RequestError {}

/**
 * `POST /api/peer/coordinator`'s checks before its body is read (Spec 2402, "The route"): a
 * request whose declared media type is not `application/json` (compared case-insensitively and
 * without its parameters) is refused `415 UNSUPPORTED_MEDIA_TYPE`, and one the browser marks as
 * not from the same origin (`Sec-Fetch-Site` present and not `same-origin`) `403 CROSS_SITE`. A
 * request with no `Sec-Fetch-Site`, as the CLI's, passes the second. Together they refuse an
 * answer that another website makes the owner's browser send through Codev Cloud's address, where
 * the cloud's session authenticates the browser.
 */
function refuseUnlessSameOriginJson(req: http.IncomingMessage): void {
  const declared = req.headers['content-type'];
  const mediaType = typeof declared === 'string' ? declared.split(';')[0].trim().toLowerCase() : '';
  if (mediaType !== 'application/json') {
    throw new RefusedBeforeBody(415, 'UNSUPPORTED_MEDIA_TYPE', "An answer about the account's coordinator is sent as application/json.");
  }
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') {
    throw new RefusedBeforeBody(403, 'CROSS_SITE', "An answer about the account's coordinator is taken only from this Tower's own page or the CLI.");
  }
}

/**
 * A refusal made safe to print: a refusal can quote what the request named, and the CLI
 * prints it on a terminal. Control characters, format characters (bidi overrides, zero
 * widths) and line and paragraph separators become `?`; letters of any script are kept.
 */
function printable(message: string): string {
  return message.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readObject(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await parseJsonBody(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err;
    throw new RequestError(400, 'INVALID_PARAMS', `Request body refused (${(err as Error).message}).`);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError(400, 'INVALID_PARAMS', 'Request body must be a JSON object.');
  }
  return body as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, field: string): string | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new RequestError(400, 'INVALID_PARAMS', `'${field}' must be a string.`);
  return value;
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = optionalString(body, field);
  if (value === undefined) throw new RequestError(400, 'INVALID_PARAMS', `'${field}' is required.`);
  return value;
}

function optionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new RequestError(400, 'INVALID_PARAMS', `'${field}' must be true or false.`);
  return value;
}

function recipientsOf(body: Record<string, unknown>): GrantRecipientsInput {
  const addresses = body.addresses;
  if (addresses !== undefined && (!Array.isArray(addresses) || !addresses.every((a) => typeof a === 'string'))) {
    throw new RequestError(400, 'INVALID_PARAMS', "'addresses' must be an array of strings.");
  }
  return {
    addresses: addresses as string[] | undefined,
    workspace: optionalString(body, 'workspace'),
    architects: optionalBoolean(body, 'architects'),
    all: optionalBoolean(body, 'all'),
  };
}

/** The read capabilities a request names (`read`, `readDecisions`), in a fixed order. */
function readsOf(body: Record<string, unknown>): PeerReadCapability[] {
  const reads: PeerReadCapability[] = [];
  if (optionalBoolean(body, 'read') === true) reads.push('read');
  if (optionalBoolean(body, 'readDecisions') === true) reads.push('read-decisions');
  return reads;
}

/** The status a refusal from reading a request's recipients is answered with. */
function targetsRefusalStatus(code: string): number {
  return code === 'NOT_FOUND' ? 404 : code === 'AMBIGUOUS' ? 409 : 400;
}

/** A Tower subject's grants, or the role's, as {@link listGrants} selects them. */
function subjectsOf(subject: GrantSubject): PeerGrantSubjects {
  return subject.kind === 'tower' ? { towerId: subject.towerId, coordinator: false } : { towerId: null, coordinator: true };
}

/** The words that name the role in what the routes say. */
const COORDINATOR_WORDS = "the account's coordinator";

function refuseOverTunnel(act: string): never {
  throw new RequestError(403, 'NOT_OVER_TUNNEL', notOverTunnelMessage(act));
}

function requireHuman(approved: boolean | undefined, act: string, command: string): void {
  if (approved !== true) {
    throw new RequestError(403, 'HUMAN_APPROVAL_REQUIRED', `${act} is a human's decision. A human runs: ${command} ${HUMAN_APPROVAL_FLAG}`);
  }
}

/** Is `grant` the one with this key? Keys compare by their stored meaning, a workspace by its key. */
function sameGrantKey(grant: PeerGrant, key: Omit<PeerGrant, 'mode' | 'registration' | 'createdAt' | 'updatedAt'>): boolean {
  if (grant.subject !== key.subject || grant.peerTowerId !== key.peerTowerId || grant.capability !== key.capability) return false;
  if (key.capability !== 'mail' || key.scope === null) return true;
  return grantHasTarget(grant, { scope: key.scope, workspacePath: key.workspacePath, architect: key.architect });
}

/** A grant to write: its key, and its mode (`null` for a read). */
interface WantedGrant {
  key: Omit<PeerGrant, 'mode' | 'registration' | 'createdAt' | 'updatedAt'>;
  mode: PeerGrantModeName | null;
}

/**
 * Write each wanted grant that is not already there as wanted, bound to `registration` (a role
 * grant's; `null` for a Tower's), and say what each did. Nothing is removed. Called inside the
 * caller's transaction, with the subject's grants as they stood when it began.
 */
function writeGrants(
  db: Database.Database,
  existing: readonly PeerGrant[],
  wanted: readonly WantedGrant[],
  registration: string | null,
  now: number,
): Array<{ grant: PeerGrant; change: PeerGrantChange['change'] }> {
  return wanted.map(({ key, mode }) => {
    const before = existing.find((g) => sameGrantKey(g, key));
    if (before && before.mode === mode && before.registration === registration) {
      return { grant: before, change: 'unchanged' as const };
    }
    const grant = putGrant(db, { ...key, mode, registration }, now);
    const change = !before ? 'added' : before.registration !== registration ? 'rebound' : 'mode-changed';
    return { grant, change };
  });
}

/** A registration as a request names it (`{ serverUrl, towerId }`), as `listingScope` writes it. */
function registrationOf(body: Record<string, unknown>): string {
  const value = body.registration;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RequestError(400, 'INVALID_PARAMS', "'registration' is required: the Codev Cloud server and Tower id the answer was given under.");
  }
  const { serverUrl, towerId } = value as Record<string, unknown>;
  if (typeof serverUrl !== 'string' || serverUrl === '' || /\s/.test(serverUrl) || typeof towerId !== 'string' || towerId === '' || /\s/.test(towerId)) {
    throw new RequestError(400, 'INVALID_PARAMS', "'registration' must name a server URL and a Tower id.");
  }
  return listingScope({ serverUrl, towerId });
}

/** A subject's words at the start of a sentence: a Tower's name as it is, the role's capitalised. */
function sentenceStart(who: string): string {
  return who === COORDINATOR_WORDS ? "The account's coordinator" : who;
}

export function createPeerRouteHandler(deps: PeerRouteDeps): (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
) => Promise<void> {
  /**
   * Every grant as the routes report it, read against the world as it is now, and a role grant
   * also against the registration Tower holds now (read once, and only when there is one).
   */
  const viewsOf = (grants: readonly PeerGrant[]): PeerGrantView[] => {
    const db = deps.db();
    const world = deps.world();
    const listing = readListing(db);
    const names = listTowerNames(db);
    const registration = grants.some((g) => g.subject === 'coordinator') ? deps.cloud().registration() : undefined;
    const holder = registration === undefined ? null : coordinatorName(registration);
    return grants.map((grant) => {
      const described = describeGrant(grant, world, registration);
      return {
        subject: grant.subject,
        peerTowerId: grant.peerTowerId,
        peerName: grant.peerTowerId === null ? null : peerNameOf(grant.peerTowerId, listing, names),
        coordinatorNow: grant.subject === 'coordinator' ? holder : null,
        capability: grant.capability,
        scope: grant.scope,
        mode: grant.mode,
        workspacePath: grant.workspacePath,
        workspaceName: described.workspaceName,
        architect: grant.architect,
        recipient: described.recipient,
        reaches: described.reaches,
        matchesNothing: described.matchesNothing,
        createdAt: grant.createdAt,
        updatedAt: grant.updatedAt,
      };
    });
  };

  /**
   * The Tower last seen holding the account's coordinator role under `registration`, by the name
   * this Tower knows it by now (its listed name, else the one it was seen under); `null` when none
   * was seen. For display only (Spec 2125 section 2).
   */
  function coordinatorName(registration: string | null): string | null {
    const db = deps.db();
    const holder = coordinatorNow(db, registration);
    if (holder === null) return null;
    return peerNameOf(holder.towerId, readListing(db), listTowerNames(db)) ?? holder.slug;
  }

  /**
   * The peer a tower-ref names. A name that is not in the cached list is looked up again
   * after a refresh within the call budget, since the Tower may be new or renamed.
   */
  const peerOf = async (text: string, purpose: 'grant' | 'existing') => {
    const resolve = () => {
      const db = deps.db();
      return resolvePeerTower(text, readListing(db), listTowerNames(db), deps.ownTower(), purpose);
    };
    let resolved = resolve();
    if (!resolved.ok && resolved.code === 'UNKNOWN_TOWER') {
      await deps.cloud().refreshListing();
      resolved = resolve();
    }
    if (!resolved.ok) {
      const status = resolved.code === 'UNKNOWN_TOWER' ? 404 : resolved.code === 'AMBIGUOUS' ? 409 : 400;
      throw new RequestError(status, resolved.code, resolved.message);
    }
    return resolved;
  };

  const switchResponse = (changed: boolean, cloudReport: PeerSwitchReport | null): PeerSwitchResponse => {
    const db = deps.db();
    const setting = readSwitch(db);
    return {
      state: setting.state,
      changed,
      changedAt: setting.changedAt,
      towerName: deps.ownTower().name,
      grantCount: listGrants(db).length,
      cloudReport,
      releasedWaiting: countReleasedWaiting(db),
    };
  };

  /**
   * Tell the cloud of a change made. The switch has changed whatever comes of this, so a
   * failure here is logged and reported, never turned into a failed request.
   */
  const reportSwitch = (state: PeerSwitchState): PeerSwitchReport => {
    try {
      return deps.cloud().reportSwitch(state);
    } catch (err) {
      deps.log('ERROR', `Peer: the switch change could not be reported to Codev Cloud: ${(err as Error).message}`);
      return 'failed';
    }
  };

  function logWithdrawn(count: number): void {
    if (count > 0) deps.log('INFO', `Peer: ${count} held remote message(s) moved to held for release`);
  }

  async function putSwitch(req: http.IncomingMessage): Promise<PeerSwitchResponse> {
    const body = await readObject(req);
    const state = body.state;
    if (state !== 'on' && state !== 'off') {
      throw new RequestError(400, 'INVALID_PARAMS', "'state' must be \"on\" or \"off\".");
    }
    if (state === 'on') {
      if (isOverTunnel(req)) refuseOverTunnel('Turning remote messaging on');
      requireHuman(optionalBoolean(body, 'humanApproved'), 'Turning remote messaging on', 'afx peer on');
    }
    // Switching off withdraws, in the same transaction, every held remote message: it moves to
    // held for release. Switching on releases nothing; a human releases held mail.
    const db = deps.db();
    const now = deps.now();
    const { change, withdrawn } = db.transaction(() => {
      const change = setSwitch(db, state, now);
      return { change, withdrawn: state === 'off' ? withdrawRemoteMail(db, deps.world(), deps.cloud().registration(), now) : 0 };
    })();
    if (change.changed) deps.log('INFO', `Peer: remote messaging turned ${state}`);
    logWithdrawn(withdrawn);
    const response = switchResponse(change.changed, change.changed ? reportSwitch(state) : null);
    // Mail held here while the switch was off paused, and may leave now.
    if (change.changed && state === 'on') deps.cloud().wakeOutbox();
    return response;
  }

  /**
   * The subject a grant or revoke request names: exactly one of `tower` (a tower-ref) and
   * `coordinator: true`.
   */
  async function subjectOf(
    body: Record<string, unknown>,
    purpose: 'grant' | 'existing',
  ): Promise<{ subject: GrantSubject; view: PeerGrantSubjectView; tower: { towerId: string; name: string } | null }> {
    const tower = optionalString(body, 'tower');
    const coordinator = optionalBoolean(body, 'coordinator') === true;
    if ((tower === undefined) === !coordinator) {
      throw new RequestError(400, 'INVALID_PARAMS', "Name one subject: a Tower ('tower'), or the account's coordinator ('coordinator').");
    }
    if (tower !== undefined) {
      const peer = await peerOf(tower, purpose);
      return {
        subject: { kind: 'tower', towerId: peer.towerId },
        view: { kind: 'tower', towerId: peer.towerId, name: peer.name },
        tower: { towerId: peer.towerId, name: peer.name },
      };
    }
    return { subject: { kind: 'coordinator' }, view: { kind: 'coordinator', now: coordinatorName(deps.cloud().registration()) }, tower: null };
  }

  /**
   * The registration every change to the role is bound to (Spec 2402): a no, a yes, a grant and a
   * revoke. Refused without one. The listing need not name a coordinator: the bundle already
   * belongs to one named later, so a choice made before one is named means as much as the default.
   */
  function roleRegistration(): string {
    const registration = deps.cloud().registration();
    if (registration === null) throw new RequestError(409, 'NOT_CONNECTED', COORDINATOR_NOT_CONNECTED);
    return registration;
  }

  /** The grants written, as the routes report them, each change logged. */
  function changesOf(written: ReadonlyArray<{ grant: PeerGrant; change: PeerGrantChange['change'] }>, who: string): PeerGrantChange[] {
    const views = viewsOf(written.map((w) => w.grant));
    const changes: PeerGrantChange[] = written.map((w, i) => ({ grant: views[i], change: w.change }));
    for (const c of changes) {
      if (c.change !== 'unchanged') {
        const what = c.grant.capability === 'mail' ? `${c.grant.recipient} (${c.grant.mode})` : `read ${c.grant.recipient}`;
        deps.log('INFO', `Peer: grant ${c.change} for ${who}: ${what}`);
      }
    }
    return changes;
  }

  async function postGrants(req: http.IncomingMessage): Promise<PeerGrantResponse> {
    if (isOverTunnel(req)) refuseOverTunnel('Adding a grant');
    const body = await readObject(req);
    const command = body.coordinator === true ? 'afx peer grant --coordinator …' : 'afx peer grant <tower> …';
    requireHuman(optionalBoolean(body, 'humanApproved'), 'Adding a grant', command);
    const recipients = recipientsOf(body);
    const reads = readsOf(body);
    const mailNamed = namesRecipients(recipients);
    if (body.mode !== undefined && !mailNamed) {
      throw new RequestError(400, 'INVALID_PARAMS', "'mode' is for message grants: name recipients with it.");
    }
    const modeValue = body.mode ?? 'deliver';
    if (!(PEER_GRANT_MODES as readonly unknown[]).includes(modeValue)) {
      throw new RequestError(400, 'INVALID_PARAMS', "'mode' must be \"deliver\" or \"hold\".");
    }
    const mode = modeValue as PeerGrantModeName;
    const { subject, view, tower } = await subjectOf(body, 'grant');
    let targets: GrantTarget[] = [];
    if (mailNamed || reads.length === 0) {
      const resolved = resolveGrantTargets(recipients, deps.world(), 'grant');
      if (!resolved.ok) throw new RequestError(targetsRefusalStatus(resolved.code), resolved.code, resolved.message);
      targets = resolved.targets ?? [];
    }
    const registration = subject.kind === 'coordinator' ? roleRegistration() : null;
    const peerTowerId = subject.kind === 'tower' ? subject.towerId : null;
    const wanted: WantedGrant[] = [
      ...targets.map((t) => ({ key: { subject: subject.kind, peerTowerId, capability: 'mail' as const, ...t }, mode })),
      ...reads.map((capability) => ({
        key: { subject: subject.kind, peerTowerId, capability, scope: null, workspacePath: null, architect: null },
        mode: null,
      })),
    ];

    const db = deps.db();
    const now = deps.now();
    // A hold grant now covering held mail withdraws it (hold wins), in the same transaction. For
    // the role: while it has the default, the bundle is stored first, so granting more never takes
    // the bundle away; then `grant` is recorded, which clears a no.
    const { written, bundleStored, withdrawn } = db.transaction(() => {
      const bundleStored =
        registration !== null && roleHasDefault(db, registration)
          ? writeGrants(db, listGrants(db, ROLE_GRANTS), COORDINATOR_BUNDLE, registration, now).length
          : 0;
      const written = writeGrants(db, listGrants(db, subjectsOf(subject)), wanted, registration, now);
      if (registration !== null) writeCoordinatorAnswer(db, 'grant', registration, now);
      // A role grant is checked against every peer's held mail, not one: whichever Tower held the
      // role when a message arrived, a hold grant to the role now covers it.
      const withdrawn = withdrawRemoteMail(db, deps.world(), deps.cloud().registration(), now, peerTowerId ?? undefined);
      return { written, bundleStored, withdrawn };
    })();
    if (bundleStored > 0) deps.log('INFO', `Peer: the account's coordinator's default stored as ${bundleStored} grant(s) before the grant`);
    const changes = changesOf(written, tower?.name ?? COORDINATOR_WORDS);
    logWithdrawn(withdrawn);
    return { subject: view, tower, changes, remoteMessaging: readSwitch(db).state };
  }

  async function postRevoke(req: http.IncomingMessage): Promise<PeerRevokeResponse> {
    const body = await readObject(req);
    const { subject, view, tower } = await subjectOf(body, 'existing');
    const recipients = recipientsOf(body);
    const reads = readsOf(body);
    const mailNamed = namesRecipients(recipients);
    let targets: GrantTarget[] | null = null;
    if (mailNamed) {
      const resolved = resolveGrantTargets(recipients, deps.world(), 'revoke');
      if (!resolved.ok) throw new RequestError(targetsRefusalStatus(resolved.code), resolved.code, resolved.message);
      targets = resolved.targets;
    }
    // Nothing named: every grant of the subject. Otherwise the mail grants to the recipients named
    // and the read capabilities named, and nothing else.
    const named = mailNamed || reads.length > 0;
    const chooses = (g: PeerGrant): boolean =>
      !named || (g.capability !== 'mail' && reads.includes(g.capability)) || (targets !== null && targets.some((t) => grantHasTarget(g, t)));
    // No Tower named: the subject is the role.
    if (tower === null) return revokeFromRole(view, chooses, named);

    const db = deps.db();
    const existing = listGrants(db, subjectsOf(subject));
    const chosen = existing.filter(chooses);
    if (chosen.length === 0) throw noSuchGrant(tower.name, existing.length === 0, tower);
    const removed = viewsOf(chosen);
    // Held mail the remaining grants no longer admit is withdrawn, in the same transaction.
    const withdrawn = db.transaction(() => {
      for (const grant of chosen) removeGrant(db, grant);
      return withdrawRemoteMail(db, deps.world(), deps.cloud().registration(), deps.now(), tower.towerId);
    })();
    logRemoved(removed, tower.name);
    logWithdrawn(withdrawn);
    return { subject: view, tower, removed, releasedWaiting: countReleasedWaiting(db, tower.towerId) };
  }

  /** The refusal of a revoke that names nothing the subject has. */
  function noSuchGrant(who: string, hasNone: boolean, tower: { name: string } | null): RequestError {
    const listCommand = tower === null ? 'afx peer grants' : `afx peer grants ${tower.name}`;
    return new RequestError(
      404,
      'NOT_FOUND',
      hasNone ? `${sentenceStart(who)} has no grant on this Tower.` : `${sentenceStart(who)} has no such grant on this Tower. Its grants: ${listCommand}`,
    );
  }

  function logRemoved(removed: readonly PeerGrantView[], who: string): void {
    for (const v of removed) {
      deps.log('INFO', `Peer: grant removed for ${who}: ${v.capability === 'mail' ? v.recipient : `read ${v.recipient}`}`);
    }
  }

  /**
   * A revoke from the role (Spec 2402, "Turning it off, and back on"). It takes what it names from
   * what the role has now: the stored role grants, or, while the role has the default, the bundle
   * as if stored, which is then stored first so the narrowing holds. Nothing left under this
   * registration, or nothing named, records a no and removes every stored role grant; otherwise it
   * records `grant`. With a no recorded it is refused, and nothing is stored, removed or recorded:
   * a revoke never clears a no. All of it, and the withdrawal of held mail no longer admitted, in
   * one transaction.
   */
  function revokeFromRole(view: PeerGrantSubjectView, chooses: (g: PeerGrant) => boolean, named: boolean): PeerRevokeResponse {
    const registration = roleRegistration();
    const db = deps.db();
    const access = coordinatorAccess(db, registration);
    if (access.why === 'denied') throw new RequestError(404, 'NOT_FOUND', deniedSentence());
    const hasDefault = access.why === 'connecting';
    const stored = listGrants(db, ROLE_GRANTS);
    const has = hasDefault ? [...unstoredBundle(registration), ...stored] : stored;
    if (!has.some(chooses)) throw noSuchGrant(COORDINATOR_WORDS, has.length === 0, null);
    const now = deps.now();
    const { removed, denied, withdrawn } = db.transaction(() => {
      if (hasDefault) writeGrants(db, stored, COORDINATOR_BUNDLE, registration, now);
      const chosen = listGrants(db, ROLE_GRANTS).filter(chooses);
      for (const grant of chosen) removeGrant(db, grant);
      const left = listGrants(db, ROLE_GRANTS);
      const denied = !named || !left.some((g) => g.registration === registration);
      if (denied) for (const grant of left) removeGrant(db, grant);
      writeCoordinatorAnswer(db, denied ? 'deny' : 'grant', registration, now);
      const removed = denied ? [...chosen, ...left] : chosen;
      return { removed, denied, withdrawn: withdrawRemoteMail(db, deps.world(), registration, now) };
    })();
    const views = viewsOf(removed);
    logRemoved(views, COORDINATOR_WORDS);
    if (denied) deps.log('INFO', "Peer: the account's coordinator was turned off here: nothing left after the revoke");
    logWithdrawn(withdrawn);
    return { subject: view, tower: null, removed: views, releasedWaiting: countReleasedWaitingFromCoordinator(db, registration) };
  }

  /**
   * The sentence a refusal gives while the role is denied here: the display's, and on the Tower
   * that holds the role itself (whose display says only that), the same words with the role as
   * its subject.
   */
  function deniedSentence(): string {
    return roleChangeSentence(currentCoordinator()) ?? COORDINATOR_NOT_CONNECTED;
  }

  async function getGrants(url: URL): Promise<PeerGrantsResponse> {
    const tower = url.searchParams.get('tower');
    const peerTowerId = tower === null ? undefined : (await peerOf(tower, 'existing')).towerId;
    const db = deps.db();
    return { remoteMessaging: readSwitch(db).state, grants: viewsOf(listGrants(db, peerTowerId)), coordinator: currentCoordinator() };
  }

  /** My other Towers, and what each may message here. Works whatever the switch says. */
  async function getTowers(): Promise<PeerTowersResponse> {
    const cloud = deps.cloud();
    const refresh = await cloud.refreshListing();
    const db = deps.db();
    const views = viewsOf(listGrants(db));
    const marks = marksByPeer(db);
    const coordinator = currentCoordinator();
    const named = coordinator.coordinator.state === 'named' ? coordinator.coordinator.towerId : null;
    return {
      remoteMessaging: readSwitch(db).state,
      towerName: deps.ownTower().name,
      tunnel: cloud.tunnelUp() ? 'up' : 'down',
      relay: cloud.relay(),
      listing: {
        fresh: refresh.fresh,
        refreshedAt: refresh.listing.refreshedAt,
        problem: refresh.problem,
        retryAfterSec: refresh.retryAfterSec,
      },
      towers: refresh.listing.towers.map((t) => ({
        towerId: t.towerId,
        name: t.slug,
        online: t.online,
        protocols: t.protocols,
        remoteMessaging: t.remoteMessaging,
        // Its own grants; what it may do as the account's coordinator is said apart.
        mayMessage: views.filter((v) => v.subject === 'tower' && v.peerTowerId === t.towerId && v.capability === 'mail'),
        mayRead: views.filter((v) => v.subject === 'tower' && v.peerTowerId === t.towerId && v.capability !== 'mail'),
        coordinator: t.towerId === named,
        asCoordinator: t.towerId === named ? coordinator.maySentence : null,
        marks: marks.get(t.towerId) ?? [],
      })),
      clockSkewSince: clockSkewSince(db, deps.now()),
      coordinator,
    };
  }

  /**
   * The read-only Peers panel on Tower's home page: what `afx peer list` shows, and whether the
   * page came through Codev Cloud, by the same test that refuses turning the switch on and adding
   * a grant there. The panel asks every 30 seconds, and the list is fetched within the call
   * budget `afx peer list` keeps, so an open page adds no calls beyond it.
   */
  async function getPanel(req: http.IncomingMessage): Promise<PeerPanelResponse> {
    return { ...(await getTowers()), viaTunnel: isOverTunnel(req) };
  }

  /** Remote messaging at a glance (`afx status`, `afx tower status`): the cached list only, never a call to the cloud. */
  function getStatus(): PeerStatusResponse {
    const db = deps.db();
    const listing = readListing(db);
    return {
      remoteMessaging: readSwitch(db).state,
      towerName: deps.ownTower().name,
      tunnel: deps.cloud().tunnelUp() ? 'up' : 'down',
      peers: {
        listed: listing.towers.length,
        online: listing.towers.filter((t) => t.online).length,
        listedAt: listing.refreshedAt,
      },
      coordinator: currentCoordinator(),
    };
  }

  /** The account's coordinator here, from what this Tower knows now (no cloud call). */
  function currentCoordinator(): PeerCoordinatorResponse {
    return coordinatorView(deps.db(), deps.world(), deps.cloud().registration(), deps.ownTower().name);
  }

  /**
   * `POST /api/peer/coordinator` (Spec 2402, "The route"), after {@link refuseUnlessSameOriginJson}.
   * The answer names the registration it was given under, and is refused unless Tower holds that
   * one now.
   *
   * - `deny` is anyone's, locally and through Codev Cloud's tunnel, with or without
   *   `humanApproved`: it only takes access away. It removes every grant of the role, under any
   *   registration, withdraws the held mail they admitted, and always records the no.
   * - `allow` is a person's (`humanApproved`), and refused through the tunnel. In one transaction
   *   it adds what is missing of the yes bundle under this registration (rebinding a bundle grant
   *   made under an earlier one, and making a bundle mail grant held for release a delivered one),
   *   removes nothing, and records the yes, which clears a no. It does not touch the switch.
   */
  async function postCoordinator(req: http.IncomingMessage): Promise<PeerCoordinatorAnswerResponse> {
    const body = await readObject(req);
    const answer = body.answer;
    if (answer !== 'allow' && answer !== 'deny') {
      throw new RequestError(400, 'INVALID_PARAMS', "'answer' must be \"allow\" or \"deny\".");
    }
    const humanApproved = optionalBoolean(body, 'humanApproved') === true;
    if (answer === 'allow') {
      if (isOverTunnel(req)) refuseOverTunnel("Turning the account's coordinator back on");
      if (!humanApproved) throw new RequestError(403, 'HUMAN_APPROVAL_REQUIRED', ALLOW_IS_A_PERSONS);
    }
    const answeredUnder = registrationOf(body);
    const held = deps.cloud().registration();
    if (held === null) throw new RequestError(409, 'NOT_CONNECTED', COORDINATOR_NOT_CONNECTED);
    if (held !== answeredUnder) {
      throw new RequestError(
        409,
        'REGISTRATION_CHANGED',
        "The answer was given under a Codev Cloud registration this Tower does not hold now: nothing was changed.",
      );
    }
    return answer === 'allow' ? allowCoordinator(held) : denyCoordinator(held);
  }

  function allowCoordinator(registration: string): PeerCoordinatorAnswerResponse {
    const db = deps.db();
    const now = deps.now();
    const { written, withdrawn } = db.transaction(() => {
      const written = writeGrants(db, listGrants(db, ROLE_GRANTS), COORDINATOR_BUNDLE, registration, now);
      writeCoordinatorAnswer(db, 'allow', registration, now);
      return { written, withdrawn: withdrawRemoteMail(db, deps.world(), registration, now) };
    })();
    deps.log('INFO', "Peer: a person allowed the account's coordinator");
    const changes = changesOf(written, COORDINATOR_WORDS);
    logWithdrawn(withdrawn);
    return { answer: 'allow', changes, removed: [], releasedWaiting: 0, coordinator: currentCoordinator() };
  }

  function denyCoordinator(registration: string): PeerCoordinatorAnswerResponse {
    const db = deps.db();
    const now = deps.now();
    const chosen = listGrants(db, ROLE_GRANTS);
    const removed = viewsOf(chosen);
    const withdrawn = db.transaction(() => {
      for (const grant of chosen) removeGrant(db, grant);
      writeCoordinatorAnswer(db, 'deny', registration, now);
      return withdrawRemoteMail(db, deps.world(), registration, now);
    })();
    deps.log('INFO', `Peer: the account's coordinator was turned off here; ${removed.length} grant(s) removed`);
    logWithdrawn(withdrawn);
    return {
      answer: 'deny',
      changes: [],
      removed,
      releasedWaiting: countReleasedWaitingFromCoordinator(db, registration),
      coordinator: currentCoordinator(),
    };
  }

  /**
   * Mail from one workspace waiting here for a peer, oldest first, and why none leaves when the
   * queues are paused. `?scope=machine` lists the Machine Manager's instead, which is no
   * workspace's (Issue #2105).
   */
  function getOutbox(url: URL): PeerOutboxResponse {
    const workspace = url.searchParams.get('workspace');
    const scope = url.searchParams.get('scope');
    if (scope !== null && scope !== 'machine') throw new RequestError(400, 'INVALID_PARAMS', "'scope' can only be 'machine'.");
    if (scope !== null && workspace !== null) {
      throw new RequestError(400, 'INVALID_PARAMS', 'Give either ?scope=machine or ?workspace=, not both.');
    }
    if (scope === null && (workspace === null || workspace === '')) {
      throw new RequestError(400, 'INVALID_PARAMS', "'workspace' is required, or ?scope=machine for the Machine Manager's.");
    }
    const db = deps.db();
    const queue = deps.cloud().outbox();
    const nameOf = peerNamer(db);
    const heads = queueHeads(db);
    const rows = workspace === null ? heldOutboxForMachineManager(db) : heldOutboxForWorkspace(db, workspace);
    return {
      paused: queue.pausedBecause(),
      messages: rows.map((row) => outboxMessageView(db, row, queue, nameOf, heads)),
    };
  }

  /** The record, newest first, with the marks set now: every peer's, or one peer's. */
  async function getLog(url: URL): Promise<PeerLogResponse> {
    const tower = url.searchParams.get('tower');
    const limitText = url.searchParams.get('limit');
    let limit = PEER_LOG_DEFAULT_LIMIT;
    if (limitText !== null) {
      if (!/^[1-9][0-9]{0,5}$/.test(limitText) || Number(limitText) > PEER_LOG_MAX_LIMIT) {
        throw new RequestError(400, 'INVALID_PARAMS', `'limit' must be a whole number from 1 to ${PEER_LOG_MAX_LIMIT}.`);
      }
      limit = Number(limitText);
    }
    const peerTowerId = tower === null ? undefined : (await peerOf(tower, 'existing')).towerId;
    const db = deps.db();
    const { entries, truncated, coordinatorChanges } = readLog(db, { peerTowerId, limit });
    const nameOf = peerNamer(db);
    const marks = [...marksByPeer(db)]
      .filter(([id]) => peerTowerId === undefined || id === peerTowerId)
      .flatMap(([id, list]) => list.map((mark) => ({ ...mark, peerTowerId: id, peer: nameOf(id) ?? id })));
    return { entries, coordinatorChanges, truncated, marks, clockSkewSince: clockSkewSince(db, deps.now()) };
  }

  /**
   * `afx peer show`: the peer's answer, or its refusal as a send's is (`403 REMOTE_REFUSED`,
   * the words in `message`). A query is never held, so there is nothing in between.
   */
  async function getShow(url: URL, res: http.ServerResponse): Promise<void> {
    const tower = url.searchParams.get('tower');
    if (tower === null) throw new RequestError(400, 'INVALID_PARAMS', "'tower' is required.");
    const shown = await deps.cloud().show(tower);
    if (shown.outcome === 'answered') {
      const body: PeerShowResponse = {
        tower: { towerId: shown.peer.towerId, name: shown.peer.name },
        addresses: shown.addresses,
        truncated: shown.truncated,
        reads: shown.reads,
        manager: shown.manager,
      };
      return sendJson(res, 200, body);
    }
    return sendJson(res, 403, {
      error: REMOTE_REFUSED_ERROR,
      message: printable(shown.message),
      refusedBy: shown.by,
      reason: shown.reason,
      retryAfterSec: shown.retryAfterSec,
      peer: shown.peer?.name ?? null,
    });
  }

  /**
   * `GET /api/peer/read` (Spec 2125 section 7): one read, from the projection that answers a peer, so
   * the local and remote shapes are one. Without `tower`, or with this Tower's own name, it is this
   * Tower's own read, whole (no answer cap applies to it). With another Tower's name it is that
   * Tower's answer, every page checked and joined, with `remote` and each page's time; a refusal of
   * its first page is `403 REMOTE_REFUSED`, as `afx peer show`'s is, and a read that stopped at a
   * later page is answered with what arrived, `remote.complete` false and `incomplete` saying why.
   * `workspace` narrows the read to the workspace that answers to that name on the Tower read; the
   * `quota` read (Issue #2452) is machine-wide and takes none.
   */
  async function getRead(url: URL, res: http.ServerResponse): Promise<void> {
    const read = url.searchParams.get('read');
    if (read === null || !(PEER_READ_NAMES as readonly string[]).includes(read)) {
      throw new RequestError(400, 'INVALID_PARAMS', `'read' must be one of: ${PEER_READ_NAMES.join(', ')}.`);
    }
    const name = url.searchParams.get('workspace');
    if (read === 'quota' && name !== null) {
      throw new RequestError(400, 'INVALID_PARAMS', "The quota read is the machine's: it takes no 'workspace'.");
    }
    const tower = url.searchParams.get('tower');
    if (tower !== null) {
      const asked = await deps.cloud().read(tower, read as PeerReadName, name ?? undefined);
      if (asked.outcome === 'refused') {
        return sendJson(res, 403, {
          error: REMOTE_REFUSED_ERROR,
          message: printable(asked.message),
          refusedBy: asked.by,
          reason: asked.reason,
          retryAfterSec: asked.retryAfterSec,
          peer: asked.peer?.name ?? null,
          detail: asked.detail === null ? null : printable(asked.detail),
        });
      }
      if (asked.outcome === 'answered') {
        const pageTimes = asked.pageTimes.map((at) => new Date(at).toISOString());
        const body: PeerReadResponse = {
          ...asked.result,
          remote: { tower: asked.peer.name, readAt: pageTimes[0], pages: pageTimes.length, complete: asked.incomplete === null },
          ...(asked.incomplete === null ? {} : { incomplete: { reason: asked.incomplete.reason, message: printable(asked.incomplete.message) } }),
          pageTimes,
        };
        return sendJson(res, 200, body);
      }
      // This Tower's own name: it reads itself.
    }
    let workspacePath: string | null = null;
    if (name !== null) {
      workspacePath = deps.reads.workspaceNamed(name);
      // Its own code, so a client tells it from a Tower without the route (a 404 with any other).
      if (workspacePath === null) throw new RequestError(404, 'NO_SUCH_AGENT', `No workspace here answers to ${name}.`);
    }
    const body: PeerReadResponse = await buildRead(deps.reads, read as PeerReadName, workspacePath);
    return sendJson(res, 200, body);
  }

  function getLimits(): PeerLimitsResponse {
    let settings: ResolvedPeerSettings;
    try {
      settings = deps.settings();
    } catch (err) {
      throw new RequestError(500, 'CONFIG_INVALID', `The peer settings in your Codev config are not valid: ${(err as Error).message}`);
    }
    const listing = readListing(deps.db());
    const cloud = listing.refreshedAt !== null && listing.limits !== null ? { limits: listing.limits, listedAt: listing.refreshedAt } : null;
    return { tower: settings.limits, recordRetentionDays: settings.recordRetentionDays, cloud };
  }

  return async (req, res, url) => {
    const method = req.method ?? 'GET';
    const route = url.pathname.slice(PEER_ROUTE_PREFIX.length);
    try {
      // Every handler below may read the cached peer list; none may read another registration's.
      deps.cloud().scopeToRegistration();
      switch (route) {
        case 'switch':
          if (method === 'GET') return sendJson(res, 200, switchResponse(false, null));
          if (method === 'PUT') return sendJson(res, 200, await putSwitch(req));
          break;
        case 'towers':
          if (method === 'GET') return sendJson(res, 200, await getTowers());
          break;
        case 'panel':
          if (method === 'GET') return sendJson(res, 200, await getPanel(req));
          break;
        case 'grants':
          if (method === 'GET') return sendJson(res, 200, await getGrants(url));
          if (method === 'POST') return sendJson(res, 200, await postGrants(req));
          break;
        case 'grants/revoke':
          if (method === 'POST') return sendJson(res, 200, await postRevoke(req));
          break;
        case 'limits':
          if (method === 'GET') return sendJson(res, 200, getLimits());
          break;
        case 'show':
          if (method === 'GET') return await getShow(url, res);
          break;
        case 'status':
          if (method === 'GET') return sendJson(res, 200, getStatus());
          break;
        case 'read':
          if (method === 'GET') return await getRead(url, res);
          break;
        case 'outbox':
          if (method === 'GET') return sendJson(res, 200, getOutbox(url));
          break;
        case 'log':
          if (method === 'GET') return sendJson(res, 200, await getLog(url));
          break;
        case 'coordinator':
          if (method === 'GET') {
            // `?refresh=1`: fetch the listing again first, within the call budget, for a caller that
            // names the Tower holding the role now.
            if (url.searchParams.get('refresh') === '1' && deps.cloud().registration() !== null) {
              await deps.cloud().refreshListing();
            }
            return sendJson(res, 200, currentCoordinator());
          }
          if (method === 'POST') {
            refuseUnlessSameOriginJson(req);
            return sendJson(res, 200, await postCoordinator(req));
          }
          break;
        default:
          return sendJson(res, 404, { error: 'NOT_FOUND', message: `No peer route ${url.pathname}` });
      }
      return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', message: `${method} is not allowed on ${url.pathname}` });
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return refuseOversizedBody(req, res, { error: 'BODY_TOO_LARGE', message: `A request body here is at most ${err.limit} bytes.` });
      }
      if (err instanceof RefusedBeforeBody) {
        return refuseOversizedBody(req, res, { error: err.code, message: printable(err.message) }, err.status);
      }
      if (err instanceof RequestError) return sendJson(res, err.status, { error: err.code, message: printable(err.message) });
      deps.log('ERROR', `Peer route ${method} ${url.pathname} failed: ${(err as Error).message}`);
      return sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'The peer route failed; see the Tower log.' });
    }
  };
}
