/**
 * Grants (Spec 1967; approved spec Decision 4, "Authorization"; Spec 2125 section 3): what a
 * peer may do on this Tower. Default deny: with no grant that covers a request, the answer is
 * refusal.
 *
 * A grant has a subject, a capability and, for mail, recipients and a mode. The subject is a peer
 * Tower, by its id, or the account's coordinator role (own account only; a role grant counts only
 * under the registration it was made under, and what the role may do is decided by the rule in
 * `coordinator-access.ts`, Spec 2402). The capability is `mail`, `read` (the `machine` and
 * `agents` reads) or `read-decisions` (the `decisions` read); a read has no recipients and covers
 * the whole Tower. A mail grant stores one of six scopes and, where its scope names one, the
 * workspace's key, so renaming the Tower or the workspace changes nothing:
 *
 * | Scope | Covers | Written |
 * |---|---|---|
 * | `front-door` | the workspace's front door (`main`, else the first registered), resolved when mail arrives | `codev:architect` |
 * | `architect` | one architect, by name; it follows the name | `codev:architect:local` |
 * | `architects` | every architect of the workspace | `--workspace codev` |
 * | `every-architect` | every architect of every workspace here, resolved when mail arrives | `--architects` |
 * | `all` | everything on this Tower: every architect and every builder | `--all` |
 * | `manager` | this Tower's Machine Manager, and nothing else (Issue #2105) | `manager` |
 *
 * A shell is never a recipient, under any grant. The Machine Manager is a recipient under a
 * `manager` grant alone: no other scope covers it, `all` included, so no grant made before it
 * existed widens to it.
 *
 * Three things live here, each a pure function of what it is handed:
 *
 * 1. **The matcher.** Given the grants considered for a request (check 3, the caller's) and the
 *    recipient an arriving message resolved to (contract section 5, step 13), the grants that
 *    admit it, or none (step 14); and whether a read is admitted.
 * 2. **What a grant request names.** The checks a grant makes when it is created: the
 *    workspace is registered, a named architect exists, and only an architect, a front door,
 *    a workspace's architects, every architect, the Machine Manager or everything can be named.
 *    And how a grant reads back in `afx peer grants`, including the state of one that matches
 *    nothing now.
 * 3. **The peer a tower-ref names**, from the cached peer listing. Phase 7 adds fetching
 *    that listing; until it has been fetched, no tower-ref resolves.
 */

import { PEER_COORDINATOR_ROLE, PEER_READ_CAPABILITY, PEER_READ_NAMES, type AgentAddress, type PeerReadName, type TowerRef } from '@cluesmith/codev-types';
import { parseAddress, parseTowerRef } from '@cluesmith/codev-sdk/address';
import type Database from 'better-sqlite3';
import {
  findRegisteredWorkspace,
  isSameWorkspace,
  workspaceAddressName,
  type RegisteredWorkspace,
} from '../utils/workspace-address.js';
import { coordinatorAccess } from './coordinator-access.js';
import { listGrants } from './store.js';
import type {
  CachedListing,
  PeerGrant,
  PeerGrantMode,
  PeerGrantScope,
  PeerGrantSubject,
  PeerReadCapability,
  PeerTowerName,
} from './store.js';

// ===========================================================================
// The world a grant is read against
// ===========================================================================

/** What grants are checked against: this Tower's workspaces and architects, as they are now. */
export interface GrantWorld {
  /** Every workspace Tower has registered, with its explicit address name. */
  registered: readonly RegisteredWorkspace[];
  /** The workspaces running now, for the names they answer to. */
  running: readonly string[];
  /** A workspace's registered architects in front-door order: `main`, then by registration. */
  architectsOf(workspacePath: string): readonly string[];
}

/** The architect a workspace's front door reaches now (Decision 4, rule 3), or null if it has none. */
export function frontDoorOf(world: Pick<GrantWorld, 'architectsOf'>, workspacePath: string): string | null {
  return world.architectsOf(workspacePath)[0] ?? null;
}

// ===========================================================================
// 1. The matcher
// ===========================================================================

/** A recipient in one of this Tower's workspaces, as an arriving message's address resolved to it. */
export interface WorkspaceGrantRecipient {
  workspacePath: string;
  kind: 'architect' | 'builder' | 'shell';
  /** The architect's name, or the builder's or the shell's id. */
  name: string;
}

/** This Tower's Machine Manager as a recipient (Issue #2105): it has no workspace and no name. */
export interface MachineManagerGrantRecipient {
  kind: 'machine-manager';
}

/** A recipient as an arriving message's address resolved to it on this Tower. */
export type GrantRecipient = WorkspaceGrantRecipient | MachineManagerGrantRecipient;

/** The Machine Manager as a recipient: there is one per Tower. */
export const MACHINE_MANAGER_RECIPIENT: MachineManagerGrantRecipient = { kind: 'machine-manager' };

/** Who a grant is for, as a person names it: a peer Tower, or the account's coordinator role. */
export type GrantSubject = { kind: 'tower'; towerId: string } | { kind: 'coordinator' };

/**
 * The grants considered for one request (Spec 2125 section 2, check 3): the sending Tower's, plus
 * the coordinator role's only when the request's verified statement says the sender holds the
 * role, and then the ones the rule gives it under the registration this Tower holds now (Spec
 * 2402, `coordinator-access.ts`). Which they are is the caller's decision; the matcher counts
 * nothing else.
 */
export interface GrantsConsidered {
  /** The sending Tower: its grants count. */
  towerId: string;
  /**
   * The registration this Tower holds now (`listingScope`), when the statement names the sender as
   * the account's coordinator: the role's grants under it, as the rule gives them, count too.
   * `null`: no role grant counts.
   */
  coordinatorUnder: string | null;
}

/**
 * Check 3 for one request, from the sending Tower's id, the roles vouched for it (a verified
 * statement's, or those a held row recorded at arrival), and the registration this Tower holds
 * now (`null`: none). The one place the rule is written, so mail, discovery and held mail agree.
 */
export function grantsConsideredFor(towerId: string, roles: readonly string[], registration: string | null): GrantsConsidered {
  return { towerId, coordinatorUnder: roles.includes(PEER_COORDINATOR_ROLE) ? registration : null };
}

/**
 * The grants considered for one request, read from `db`: the sending Tower's stored grants, and,
 * when the statement named the sender as the account's coordinator, what the rule gives the role
 * under the registration Tower holds now (`coordinatorAccess`): the role grants stored under it,
 * the yes bundle unstored, or none. The one read every admission path makes, so mail, discovery,
 * the reads and held mail agree.
 */
export function grantsFor(db: Database.Database, considered: GrantsConsidered): PeerGrant[] {
  const tower = listGrants(db, { towerId: considered.towerId, coordinator: false });
  if (considered.coordinatorUnder === null) return tower;
  return [...tower, ...coordinatorAccess(db, considered.coordinatorUnder).grants];
}

/** The grants that count for a request, of every capability: what "holds a grant here" means. */
export function countedGrants(grants: readonly PeerGrant[], considered: GrantsConsidered): PeerGrant[] {
  return grants.filter((g) =>
    g.subject === 'tower'
      ? g.peerTowerId === considered.towerId
      : considered.coordinatorUnder !== null && g.registration === considered.coordinatorUnder,
  );
}

/** The grants of one capability that count for a request: for a read, those that admit it. */
export function grantsCounted(
  grants: readonly PeerGrant[],
  considered: GrantsConsidered,
  capability: PeerGrant['capability'],
): PeerGrant[] {
  return countedGrants(grants, considered).filter((g) => g.capability === capability);
}

/**
 * Which subject admitted a request, from the grants that admitted it: the sending Tower's own when
 * one of them is, so `coordinator` says the role was needed; `null` when none did.
 */
export function admittingSubject(admitting: readonly PeerGrant[]): PeerGrantSubject | null {
  if (admitting.some((g) => g.subject === 'tower')) return 'tower';
  return admitting.length > 0 ? 'coordinator' : null;
}

/**
 * Does `grant` cover `recipient` now? Asked of the world at this moment: the front door is
 * whichever architect it reaches now, and a grant that names architects covers only one
 * registered in its workspace, so a grant for an architect stops matching when it is
 * removed and applies again when the name returns. `every-architect` covers an architect of any
 * workspace, registered there now. `all` covers whatever the address resolved to in a workspace,
 * a shell excepted. `manager` covers the Machine Manager, and only `manager` does (Issue #2105).
 * A read grant covers no recipient.
 */
export function grantCovers(
  grant: PeerGrant,
  recipient: GrantRecipient,
  world: Pick<GrantWorld, 'architectsOf'>,
): boolean {
  if (grant.capability !== 'mail' || grant.scope === null) return false;
  if (recipient.kind === 'machine-manager') return grant.scope === 'manager';
  if (grant.scope === 'manager') return false;
  if (recipient.kind === 'shell') return false;
  if (grant.scope === 'all') return true;
  if (recipient.kind !== 'architect') return false;
  if (grant.scope === 'every-architect') return world.architectsOf(recipient.workspacePath).includes(recipient.name);
  if (grant.workspacePath === null || !isSameWorkspace(grant.workspacePath, recipient.workspacePath)) return false;
  const architects = world.architectsOf(grant.workspacePath);
  if (!architects.includes(recipient.name)) return false;
  switch (grant.scope) {
    case 'architects':
      return true;
    case 'architect':
      return grant.architect === recipient.name;
    case 'front-door':
      return architects[0] === recipient.name;
  }
}

/** The grants that admit a message, and the mode it is given. */
export interface GrantMatch {
  mode: PeerGrantMode;
  grants: PeerGrant[];
}

/**
 * The mail grants among those `considered` that admit mail to `recipient`, or null: no grant, no
 * delivery. Where several match, whatever their subject, the mail is held for release if any of
 * them holds it, so one grant can keep mail out of a prompt that another would let in, and none
 * can let in what another holds.
 */
export function matchGrant(
  grants: readonly PeerGrant[],
  considered: GrantsConsidered,
  recipient: GrantRecipient,
  world: Pick<GrantWorld, 'architectsOf'>,
): GrantMatch | null {
  const covering = grantsCounted(grants, considered, 'mail').filter((g) => grantCovers(g, recipient, world));
  if (covering.length === 0) return null;
  return { mode: covering.some((g) => g.mode === 'hold') ? 'hold' : 'deliver', grants: covering };
}

/** Does a grant among those `considered` carry this read capability (Spec 2125 section 3)? */
export function grantsAllow(grants: readonly PeerGrant[], considered: GrantsConsidered, capability: PeerReadCapability): boolean {
  return grantsCounted(grants, considered, capability).length > 0;
}

/** The reads each read capability admits (Spec 2125 section 3), from the one table both Towers read. */
export const READS_OF_CAPABILITY: Readonly<Record<PeerReadCapability, readonly PeerReadName[]>> = {
  read: PEER_READ_NAMES.filter((name) => PEER_READ_CAPABILITY[name] === 'read'),
  'read-decisions': PEER_READ_NAMES.filter((name) => PEER_READ_CAPABILITY[name] === 'read-decisions'),
};

/** The reads the grants `considered` let the sender make, in the wire's order: discovery's `reads`. */
export function readsAllowed(grants: readonly PeerGrant[], considered: GrantsConsidered): PeerReadName[] {
  return (Object.keys(READS_OF_CAPABILITY) as PeerReadCapability[]).flatMap((capability) =>
    grantsAllow(grants, considered, capability) ? READS_OF_CAPABILITY[capability] : [],
  );
}

// ===========================================================================
// 2. What a grant request names, and how a grant reads back
// ===========================================================================

/** A mail grant's recipients, without its subject: what a request names. */
export interface GrantTarget {
  scope: PeerGrantScope;
  /** The workspace key; `null` exactly when the scope is `all`, `every-architect` or `manager`. */
  workspacePath: string | null;
  /** Set exactly when the scope is `architect`. */
  architect: string | null;
}

/** A refusal, with the code the route answers and words a person can act on. */
export interface GrantRefusal {
  ok: false;
  code: 'INVALID_PARAMS' | 'NOT_GRANTABLE' | 'NOT_FOUND' | 'AMBIGUOUS';
  message: string;
}

/** The recipients of a request as `afx peer grant` and `afx peer revoke` name them. */
export interface GrantRecipientsInput {
  addresses?: readonly string[];
  workspace?: string;
  /** `--architects`: every architect of every workspace on this Tower. */
  architects?: boolean;
  all?: boolean;
}

const GRANTABLE =
  'A grant names one architect (codev:architect:<name>), a workspace\'s front door (codev:architect), ' +
  'every architect in a workspace (--workspace codev), every architect on this Tower (--architects), ' +
  'this Tower\'s Machine Manager (manager), or everything on this Tower (--all)';

function refuse(code: GrantRefusal['code'], message: string): GrantRefusal {
  return { ok: false, code, message };
}

const MAX_SHOWN_LENGTH = 64;
/** C0 controls, DEL and C1 controls: the bytes a terminal acts on. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Text that failed to parse, made safe to quote in a refusal: printable ASCII only, and cut
 * short (the rule the shared address parser quotes by). A refusal travels in an HTTP body and
 * is printed on a terminal, and the text is whatever the request carried.
 */
function shown(text: string): string {
  const printable = text.replace(/[^\x20-\x7e]/g, '?');
  return printable.length > MAX_SHOWN_LENGTH ? `${printable.slice(0, MAX_SHOWN_LENGTH)}...` : printable;
}

/** The registered workspace a name refers to. A grant may name a workspace that is not running. */
function lookUpWorkspace(written: string, world: GrantWorld): { ok: true; workspacePath: string } | GrantRefusal {
  // Every registered workspace counts here, running or not: a grant is for a workspace Tower
  // has registered (Decision 4), and it applies whenever that workspace runs.
  const found = findRegisteredWorkspace(written, world.registered);
  if (!found.ok) return refuse(found.code, found.message);
  return { ok: true, workspacePath: found.workspacePath };
}

/** One address of a request, read as the grant it names. */
function targetOfAddress(
  text: string,
  world: GrantWorld,
  checkArchitect: boolean,
): { ok: true; target: GrantTarget } | GrantRefusal {
  const parsed = parseAddress(text);
  if (!parsed.ok) {
    return refuse('INVALID_PARAMS', `'${shown(text)}' is not an address: ${parsed.error.message}. ${GRANTABLE}.`);
  }
  const address: AgentAddress = parsed.address;
  if (address.tower !== undefined) {
    return refuse(
      'INVALID_PARAMS',
      `'${shown(text)}' leaves this Tower. A grant names recipients on this Tower, written as local addresses (codev:architect:<name>).`,
    );
  }
  // Issue #2105: `manager` is this Tower's Machine Manager, which a grant of its own covers.
  if (address.kind === 'machine-manager') {
    return { ok: true, target: { scope: 'manager', workspacePath: null, architect: null } };
  }
  if (address.workspace === undefined) {
    return refuse('INVALID_PARAMS', `'${shown(text)}' names no workspace. Write it with the workspace in front: <workspace>:${shown(text)}.`);
  }
  if (address.kind !== 'architect') {
    return refuse(
      'NOT_GRANTABLE',
      `'${shown(text)}' is not an architect. ${GRANTABLE}; builders are covered only by --all.`,
    );
  }
  const workspace = lookUpWorkspace(address.workspace, world);
  if (!workspace.ok) return workspace;
  if (address.name === undefined) {
    return { ok: true, target: { scope: 'front-door', workspacePath: workspace.workspacePath, architect: null } };
  }
  if (checkArchitect && !world.architectsOf(workspace.workspacePath).includes(address.name)) {
    const names = world.architectsOf(workspace.workspacePath);
    return refuse(
      'NOT_FOUND',
      `Architect '${address.name}' is not registered in workspace '${address.workspace}'. ` +
        (names.length === 0 ? 'It has no architect.' : `Architects there: ${names.join(', ')}.`),
    );
  }
  return { ok: true, target: { scope: 'architect', workspacePath: workspace.workspacePath, architect: address.name } };
}

/** Same key? */
function sameTarget(a: GrantTarget, b: GrantTarget): boolean {
  if (a.scope !== b.scope || a.architect !== b.architect) return false;
  if (a.workspacePath === null || b.workspacePath === null) return a.workspacePath === b.workspacePath;
  return isSameWorkspace(a.workspacePath, b.workspacePath);
}

/** Does a request name recipients at all, in any of its four ways? */
export function namesRecipients(input: GrantRecipientsInput): boolean {
  return (input.addresses ?? []).length > 0 || input.workspace !== undefined || input.architects === true || input.all === true;
}

/**
 * The mail grants a request names: exactly one of addresses, `--workspace`, `--architects` or
 * `--all`.
 *
 * - `grant`: every check a grant makes when it is created. The workspace must be registered
 *   and a named architect must exist (Decision 4); a builder, a shell or an address on
 *   another Tower is refused. The bare address `manager` names this Tower's Machine Manager
 *   (Issue #2105), beside any others. A request that names no recipients and no read is refused here;
 *   one that names only reads (Spec 2125) is the caller's to make without asking.
 * - `revoke`: the same reading, without the architect check, so a grant whose architect has
 *   gone can still be removed. With none of the four it returns `null`: every grant for the
 *   subject.
 */
export function resolveGrantTargets(
  input: GrantRecipientsInput,
  world: GrantWorld,
  purpose: 'grant' | 'revoke',
): { ok: true; targets: GrantTarget[] | null } | GrantRefusal {
  const addresses = input.addresses ?? [];
  const forms = [addresses.length > 0, input.workspace !== undefined, input.architects === true, input.all === true].filter(Boolean).length;
  if (forms > 1) {
    return refuse('INVALID_PARAMS', 'Name recipients one way: addresses, --workspace <name>, --architects, or --all.');
  }
  if (forms === 0) {
    if (purpose === 'revoke') return { ok: true, targets: null };
    return refuse(
      'INVALID_PARAMS',
      `Name what the Tower may message. ${GRANTABLE}. Or let it read this Tower: --read (machine, agents and quota shares), --read-decisions (decisions).`,
    );
  }
  if (input.all === true) return { ok: true, targets: [{ scope: 'all', workspacePath: null, architect: null }] };
  if (input.architects === true) return { ok: true, targets: [{ scope: 'every-architect', workspacePath: null, architect: null }] };
  // No workspace, architect or id has a control character in its name. Refusing one here
  // keeps every refusal below free of terminal bytes, whatever it quotes from the request.
  for (const text of input.workspace !== undefined ? [input.workspace] : addresses) {
    if (CONTROL_CHARACTER.test(text)) {
      return refuse('INVALID_PARAMS', `'${shown(text)}' contains a control character, which no recipient's name has.`);
    }
  }
  if (input.workspace !== undefined) {
    const workspace = lookUpWorkspace(input.workspace, world);
    if (!workspace.ok) return workspace;
    return { ok: true, targets: [{ scope: 'architects', workspacePath: workspace.workspacePath, architect: null }] };
  }
  const targets: GrantTarget[] = [];
  for (const text of addresses) {
    const read = targetOfAddress(text, world, purpose === 'grant');
    if (!read.ok) return read;
    if (!targets.some((t) => sameTarget(t, read.target))) targets.push(read.target);
  }
  return { ok: true, targets };
}

/** Is `grant` the mail grant to these recipients (its subject aside)? */
export function grantHasTarget(grant: PeerGrant, target: GrantTarget): boolean {
  return grant.capability === 'mail' && grant.scope !== null && sameTarget({ ...grant, scope: grant.scope }, target);
}

/** How a grant reads back: what it covers, for a person, and whether it covers anyone now. */
export interface GrantDescription {
  /** The name its workspace is addressed by now; null for a grant that names none, or when the workspace has none. */
  workspaceName: string | null;
  /**
   * What it covers: `codev:architect:local`, `codev:architect`, `every architect in codev`,
   * `every architect`, `everything`, `manager (the Machine Manager)` (each read as on this Tower);
   * for a read, what may be read.
   */
  recipient: string;
  /** For a front-door grant, the architect it reaches now. */
  reaches: string | null;
  /** Why it matches nothing now; null when it applies. */
  matchesNothing: string | null;
}

/** How a `manager` grant reads back, for a person: as it is written, and what it is. */
export const MANAGER_GRANT_WORDS = 'manager (the Machine Manager)';

/** What each read capability lets its subject read, for a person. */
export const READ_CAPABILITY_WORDS: Readonly<Record<PeerReadCapability, string>> = {
  read: 'machine, agents and quota shares',
  'read-decisions': 'decisions',
};

/**
 * Why a role grant matches nothing under the registration Tower holds now, or null when it was
 * made under that one (Spec 2125 section 2: a role grant is bound to its registration).
 */
function roleGrantStale(grant: PeerGrant, registration: string | null | undefined): string | null {
  if (grant.subject !== 'coordinator') return null;
  if (registration === undefined) throw new Error('describeGrant: a role grant is read against the registration Tower holds now');
  if (registration === null) return 'made under a registration this Tower no longer holds: it is not connected to Codev Cloud now';
  return grant.registration === registration ? null : 'made under an earlier registration of this Tower';
}

/**
 * Read a grant against this Tower as it is now (Decision 4, "When the recipient is not
 * there"): a grant whose workspace or architect has gone is kept, matches nothing, and says
 * why; it applies again when the same workspace or name returns. A role grant is also read
 * against `registration`, the one Tower holds now (`null`: none), which it needs.
 */
export function describeGrant(grant: PeerGrant, world: GrantWorld, registration?: string | null): GrantDescription {
  const stale = roleGrantStale(grant, registration);
  if (grant.capability !== 'mail') {
    return { workspaceName: null, recipient: READ_CAPABILITY_WORDS[grant.capability], reaches: null, matchesNothing: stale };
  }
  if (grant.scope === 'all') {
    return { workspaceName: null, recipient: 'everything', reaches: null, matchesNothing: stale };
  }
  if (grant.scope === 'every-architect') {
    return { workspaceName: null, recipient: 'every architect', reaches: null, matchesNothing: stale };
  }
  // What a grant allows is not what can be delivered now: a `manager` grant applies whether the
  // Machine Manager is running, stopped or off here. Only a stale role grant matches nothing.
  if (grant.scope === 'manager') {
    return { workspaceName: null, recipient: MANAGER_GRANT_WORDS, reaches: null, matchesNothing: stale };
  }
  const workspacePath = grant.workspacePath as string;
  // A workspace that is no longer registered has no name that reaches it: it is shown by path.
  const registered = world.registered.some((w) => isSameWorkspace(w.workspacePath, workspacePath));
  const workspaceName = registered ? workspaceAddressName(workspacePath, world.registered, world.running).name : null;
  const label = workspaceName ?? workspacePath;
  const recipient =
    grant.scope === 'front-door'
      ? `${label}:architect`
      : grant.scope === 'architect'
        ? `${label}:architect:${grant.architect as string}`
        : `every architect in ${label}`;

  if (stale !== null) return { workspaceName, recipient, reaches: null, matchesNothing: stale };
  if (!registered) {
    return { workspaceName, recipient, reaches: null, matchesNothing: `workspace ${label} is no longer registered on this Tower` };
  }
  const architects = world.architectsOf(workspacePath);
  if (grant.scope === 'architect' && !architects.includes(grant.architect as string)) {
    return {
      workspaceName,
      recipient,
      reaches: null,
      matchesNothing: `architect ${grant.architect as string} is not registered in ${label}`,
    };
  }
  if (architects.length === 0) {
    return { workspaceName, recipient, reaches: null, matchesNothing: `${label} has no architect` };
  }
  return { workspaceName, recipient, reaches: grant.scope === 'front-door' ? architects[0] : null, matchesNothing: null };
}

// ===========================================================================
// 3. The peer a tower-ref names
// ===========================================================================

/** This Tower's own identity with Codev Cloud, when it has one. */
export interface OwnTower {
  name: string | null;
  towerId: string | null;
}

/** A peer as a tower-ref resolved to it. */
export interface ResolvedPeer {
  ok: true;
  towerId: string;
  /** The name it is listed under now, or, for a Tower no longer listed, the last one it had. */
  name: string;
}

export interface PeerRefusal {
  ok: false;
  code: 'INVALID_PARAMS' | 'NOT_AVAILABLE' | 'NOT_A_PEER' | 'UNKNOWN_TOWER' | 'AMBIGUOUS';
  message: string;
}

function refusePeer(code: PeerRefusal['code'], message: string): PeerRefusal {
  return { ok: false, code, message };
}

/** When the cached listing was fetched, for a refusal that depends on it. */
export function listedWhen(listing: CachedListing): string {
  return listing.refreshedAt === null
    ? 'this Tower has not listed its peers yet'
    : `its peer list was last refreshed ${new Date(listing.refreshedAt).toISOString()}`;
}

/**
 * The name a Tower id is known by: its current slug if it is listed, else the slug it was
 * last seen under, else null.
 */
export function peerNameOf(towerId: string, listing: CachedListing, names: readonly PeerTowerName[]): string | null {
  const listed = listing.towers.find((t) => t.towerId === towerId);
  if (listed) return listed.slug;
  const seen = names.filter((n) => n.towerId === towerId).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  return seen[0]?.slug ?? null;
}

/**
 * The peer a tower-ref names, from the cached listing (Decision 2: grants hold the Tower's
 * id, so a rename changes nothing).
 *
 * - `grant`: the Tower's current name only. A former name is refused naming the current
 *   one, so a grant is never made to a Tower its owner did not mean.
 * - `existing`: a current name, or a name the Tower has had, so a grant to a Tower that has
 *   been renamed or is no longer listed can still be listed and removed.
 *
 * Another owner's Tower (`sam@studio`) is stage 3 and not available; this Tower's own name
 * is not a peer.
 */
export function resolvePeerTower(
  text: string,
  listing: CachedListing,
  names: readonly PeerTowerName[],
  own: OwnTower,
  purpose: 'grant' | 'existing',
): ResolvedPeer | PeerRefusal {
  const parsed = parseTowerRef(text);
  if (!parsed.ok) {
    return refusePeer('INVALID_PARAMS', `'${shown(text)}' is not a Tower name: ${parsed.error.message}. Expected ${parsed.error.expected}.`);
  }
  const ref: TowerRef = parsed.ref;
  if (ref.owner !== undefined) {
    return refusePeer(
      'NOT_AVAILABLE',
      `Towers of other owners (${ref.owner}@${ref.tower}) are not available yet. A grant is for one of your own Towers, named alone, as in '${ref.tower}'.`,
    );
  }
  if (own.name !== null && ref.tower === own.name) {
    return refusePeer('NOT_A_PEER', `'${ref.tower}' is this Tower. A grant lets another of your Towers message this one.`);
  }

  const current = listing.towers.find((t) => t.slug === ref.tower);
  if (current) {
    if (own.towerId !== null && current.towerId === own.towerId) {
      return refusePeer('NOT_A_PEER', `'${ref.tower}' is this Tower. A grant lets another of your Towers message this one.`);
    }
    return { ok: true, towerId: current.towerId, name: current.slug };
  }

  const formerIds = [...new Set(names.filter((n) => n.slug === ref.tower).map((n) => n.towerId))].filter(
    (id) => id !== own.towerId,
  );
  if (formerIds.length > 1) {
    return refusePeer('AMBIGUOUS', `'${ref.tower}' has been the name of ${formerIds.length} Towers; name the one you mean by its current name.`);
  }
  if (formerIds.length === 1) {
    const towerId = formerIds[0];
    const now = listing.towers.find((t) => t.towerId === towerId);
    if (purpose === 'existing') return { ok: true, towerId, name: now?.slug ?? ref.tower };
    return refusePeer(
      'UNKNOWN_TOWER',
      now
        ? `'${ref.tower}' is a former name of the Tower now called '${now.slug}'. Name it '${now.slug}'.`
        : `'${ref.tower}' was the name of a Tower that is no longer in this Tower's peer list.`,
    );
  }
  return refusePeer('UNKNOWN_TOWER', `No Tower named '${ref.tower}' is in this Tower's peer list (${listedWhen(listing)}).`);
}
