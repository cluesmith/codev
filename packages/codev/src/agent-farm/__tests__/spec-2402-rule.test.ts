/**
 * Spec 2402, the rule: what the account's coordinator may do on this Tower, and the switch, each
 * read in one place.
 *
 * - `coordinatorAccess`, row by row, and every shape of row a Spec 2125 build left ("Rows a person
 *   made under Spec 2125"), including a workspace removed under the role's only grant and a yes
 *   followed by removing every role grant: what is stored decides, never widened.
 * - Admission by the default through the real receiver: mail to every architect delivered (the
 *   real mailbox delivery path), discovery, the three reads; never a builder, a shell or the
 *   Machine Manager.
 * - Held mail from the coordinator: delivered under the default, withdrawn by a no and by a
 *   narrowing that no longer covers it; a released message stays released.
 * - The switch table; `setSwitch` on an untouched switch; `PUT /api/peer/switch` with `off` on it
 *   withdraws held remote mail and reports the change.
 * - Nothing written by reading: after the default admits the coordinator, answers discovery and a
 *   read, a role move is observed and a 4.0.0 database is opened, no role row, no answer, and the
 *   switch columns exactly as they were.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PEER_READ_NAMES, type PeerStatement, type PeerWireAddress } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { runGlobalMigrations } from '../db/migrations.js';
import * as mailbox from '../db/mailbox.js';
import type { DbMailbox, MailboxRemoteSender } from '../db/types.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { observeCoordinator } from '../peer/coordinator.js';
import { coordinatorAccess, COORDINATOR_BUNDLE, roleHasDefault } from '../peer/coordinator-access.js';
import { coordinatorView } from '../peer/consent.js';
import { listingScope } from '../peer/peer-list.js';
import { grantsFor, matchGrant, grantsConsideredFor, type GrantWorld } from '../peer/grants.js';
import { createReceiver, remoteMailAllowed, withdrawRemoteMail, type ReceiverDeps, type RecipientLookup } from '../peer/receiver.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import { resolvePeerSettings } from '../../lib/config.js';
import { deliverAgentMailSerializedWithin, type DeliveryPorts, type DeliverySession } from '../servers/mailbox-delivery.js';
import { submitMessagePaced } from '../servers/message-write.js';
import { resetSubmissionChains } from '../servers/session-submit.js';
import type { VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { createReleaseDb } from './helpers/release-global-db.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { agentsReport, attentionLogSource, decisionsReport, machineStatus, NO_READS, quotaReadings, stuckSource } from './helpers/peer-read-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 16, 9, 0, 0, 0);
const SELF = '01JBETA00000000000000000AA';
const ALPHA = '01JALPHA0000000000000000AA';
const GAMMA = '01JGAMMA0000000000000000AA';
const CODEV = '/work/codev';
const OTHER_WS = '/work/other';
const BUILDER = 'builder-spir-12';
const SERVER = 'https://cloud.example';
const REGISTRATION = listingScope({ serverUrl: SERVER, towerId: SELF });
const OLDER = listingScope({ serverUrl: SERVER, towerId: '01JBETAOLD00000000000000AA' });
const COORDINATOR_ROLE = ['coordinator'];

type RoleRow = Omit<store.PeerGrantInput, 'registration'>;
const ROLE = { subject: 'coordinator', peerTowerId: null, workspacePath: null, architect: null } as const;
const MAIL_EVERY: RoleRow = { ...ROLE, capability: 'mail', scope: 'every-architect', mode: 'deliver' };
const READ: RoleRow = { ...ROLE, capability: 'read', scope: null, mode: null };
const READ_DECISIONS: RoleRow = { ...ROLE, capability: 'read-decisions', scope: null, mode: null };
const BUNDLE: RoleRow[] = [MAIL_EVERY, READ, READ_DECISIONS];

/** A grant as the rule hands it on: its key, mode and registration, without its times. */
const shape = (g: store.PeerGrant) => ({
  subject: g.subject,
  capability: g.capability,
  scope: g.scope,
  workspacePath: g.workspacePath,
  architect: g.architect,
  mode: g.mode,
  registration: g.registration,
});
const BUNDLE_SHAPES = COORDINATOR_BUNDLE.map(({ key, mode }) => ({
  subject: key.subject,
  capability: key.capability,
  scope: key.scope,
  workspacePath: key.workspacePath,
  architect: key.architect,
  mode,
  registration: REGISTRATION,
}));

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'spec-2402-rule-'));
  dirs.push(dir);
  return dir;
}

/** A composer that records what was submitted to it. */
function composer(id: string) {
  const submitted: string[] = [];
  const session: DeliverySession = {
    id,
    bytesWritten: 0,
    lastDataAt: 0,
    inputSeq: 0,
    lastInputAt: 0,
    info: { cols: 110, rows: 32 },
    command: 'claude',
    launchArgs: [],
    cwd: CODEV,
    writable: true,
    write(data: string): boolean {
      if (data === '\r') submitted.push('submit');
      return true;
    },
  };
  return { session, submitted };
}

interface Answer {
  v: number;
  outcome: string;
  reason?: string;
  detail?: string;
  addresses?: Array<{ address: { workspace: string; kind: string; name?: string } }>;
  reads?: string[];
}

/** One Tower: its global.db (in memory unless a file is given), the receiver, and the delivery path. */
class Tower {
  readonly db: Database.Database;
  registration: string | null = REGISTRATION;
  readonly clock = { now: T0 };
  readonly architects = new Map<string, string[]>([
    [CODEV, ['main', 'local']],
    [OTHER_WS, ['main']],
  ]);
  readonly world: GrantWorld = {
    registered: [
      { workspacePath: CODEV, explicitName: null },
      { workspacePath: OTHER_WS, explicitName: null },
    ],
    running: [CODEV, OTHER_WS],
    architectsOf: (workspacePath) => this.architects.get(workspacePath) ?? [],
  };
  readonly terminals = new Map(['main', 'local', BUILDER].map((agent) => [agent, composer(`term-${agent}`)]));
  readonly ports: DeliveryPorts = {
    getSessionForAgent: (_ws, agent) => this.terminals.get(agent)?.session ?? null,
    resolveProfile: () => ({ app: 'claude', markerPattern: /^❯/, regionEndPatterns: [], queuesInputMidTurn: true }),
    classify: () => Promise.resolve({ clean: true, detail: 'empty' }),
    composerFingerprint: () => 'composer',
    writeMessage: (session, msg, noEnter, precheck) => submitMessagePaced(session, msg, noEnter, precheck),
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: () => {},
    watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
    remoteDeliveryAllowed: (row) => remoteMailAllowed(this.db, this.world, this.registration, row),
    log: () => {},
    now: () => this.clock.now,
  };
  private readonly receiver: ReturnType<typeof createReceiver>;
  private seq = 0;

  constructor(db?: Database.Database) {
    if (db) {
      this.db = db;
    } else {
      this.db = new Database(':memory:');
      this.db.exec(GLOBAL_SCHEMA);
    }
    const deps: ReceiverDeps = {
      db: () => this.db,
      now: () => this.clock.now,
      world: () => this.world,
      registration: () => this.registration,
      limits: () => ({ acceptedPerPeerPerMinute: 1_000, undeliveredPerPeer: 1_000 }),
      // This Tower runs no Machine Manager (Issue #2105 lets a payload name one).
      resolveRecipient: (address): RecipientLookup => (address.kind === 'machine-manager' ? { found: false, reason: 'no-such-agent' } : this.lookup(address)),
      discoverable: () =>
        [...this.architects.entries()].map(([workspacePath, names]) => ({
          workspacePath,
          addressName: workspacePath === CODEV ? 'codev' : 'other',
          seats: [
            ...names.map((name) => ({ kind: 'architect' as const, name, live: true })),
            ...(workspacePath === CODEV ? [{ kind: 'builder' as const, name: BUILDER, live: true }] : []),
          ],
        })),
      reads: {
        machine: () => Promise.resolve(machineStatus()),
        agents: () => Promise.resolve(agentsReport()),
        stuck: stuckSource,
        decisions: () => Promise.resolve(decisionsReport()),
        quota: () => Promise.resolve({ generatedAt: '2026-12-09T09:00:00.000Z', quota: quotaReadings() }),
        attentionLog: attentionLogSource,
        workspaceNamed: () => null,
      },
      deliverWithin: async (workspacePath, toAgent, ms) => ({
        started: (await deliverAgentMailSerializedWithin(this.ports, this.db, workspacePath, toAgent, ms)).started,
      }),
      onHeldChanged: () => {},
      log: () => {},
    };
    this.receiver = createReceiver(deps);
  }

  private lookup(address: PeerWireAddress): RecipientLookup {
    const workspacePath = address.workspace === 'codev' ? CODEV : address.workspace === 'other' ? OTHER_WS : null;
    if (workspacePath === null) return { found: false, reason: 'no-such-agent' };
    const architects = this.world.architectsOf(workspacePath);
    if (address.kind === 'architect') {
      const name = address.name ?? architects[0];
      if (name === undefined || !architects.includes(name)) return { found: false, reason: 'no-such-agent' };
      return { found: true, recipient: { workspacePath, kind: 'architect', name }, workspaceRunning: true };
    }
    if (address.name === BUILDER && workspacePath === CODEV) {
      return { found: true, recipient: { workspacePath, kind: 'builder', name: BUILDER }, workspaceRunning: true };
    }
    if (address.name === 'shell-1') return { found: false, reason: 'not-addressable' };
    return { found: false, reason: 'no-such-agent' };
  }

  private request(kind: 'message' | 'query', payload: Buffer, statement: Partial<PeerStatement>): VerifiedPeerRequest {
    const full: PeerStatement = {
      v: 1,
      kind,
      toTowerId: SELF,
      fromTowerId: ALPHA,
      fromTowerSlug: 'alpha',
      fromOwnerId: 'acct-ana',
      fromOwnerHandle: null,
      fromOwnerEmail: 'ana@example.com',
      sameOwner: true,
      fromTowerRoles: COORDINATOR_ROLE,
      requestId: randomUUID(),
      issuedAt: this.clock.now,
      statementId: randomBytes(16).toString('base64url'),
      payloadSha256: createHash('sha256').update(payload).digest('hex'),
      ...statement,
    };
    return { sessionId: 'tunnel-session-1', receivedAt: this.clock.now, answerBy: this.clock.now + 5_000, statement: full, payload };
  }

  private async answer(request: VerifiedPeerRequest): Promise<Answer> {
    const encoded = await this.receiver(request);
    expect(encoded.status).toBe(200);
    return JSON.parse(Buffer.from(encoded.body).toString('utf8')) as Answer;
  }

  /** Mail to `to`, from the coordinator unless `statement` says otherwise. */
  mail(to: Record<string, string>, statement: Partial<PeerStatement> = {}): Promise<Answer> {
    const payload = messagePayload({ sentAt: this.clock.now, to, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: 'status?' });
    return this.answer(this.request('message', payload, statement));
  }

  query(what: string, statement: Partial<PeerStatement> = {}): Promise<Answer> {
    return this.answer(this.request('query', Buffer.from(JSON.stringify({ sentAt: this.clock.now, what }), 'utf8'), statement));
  }

  /** Mail from alpha held for `main` in `codev`, vouched for as the coordinator under `registration`. */
  held(registration: string | null = REGISTRATION, toAgent = 'main'): DbMailbox {
    const sender: MailboxRemoteSender = {
      towerId: ALPHA,
      towerSlug: 'alpha',
      address: null,
      ...(registration === null ? {} : { roles: COORDINATOR_ROLE, registration }),
    };
    const stored = mailbox.enqueueRemote(
      this.db,
      {
        workspacePath: CODEV,
        toAgent,
        body: 'status?',
        formattedMessage: 'status?',
        reason: null,
        releaseHold: false,
        remote: { sender, messageId: `held-${++this.seq}`, ownerEmail: 'ana@example.com', payloadSha256: 'a'.repeat(64), sentAt: this.clock.now },
      },
      this.clock.now,
    );
    if (!stored.accepted) throw new Error('rule fixture: a held row was not stored');
    return stored.row;
  }

  row(id: string): DbMailbox {
    return this.db.prepare('SELECT * FROM mailbox WHERE id = ?').get(id) as DbMailbox;
  }

  deliverable(row: DbMailbox): boolean {
    return remoteMailAllowed(this.db, this.world, this.registration, this.row(row.id));
  }

  store(rows: readonly RoleRow[], registration = REGISTRATION): void {
    for (const row of rows) store.putGrant(this.db, { ...row, registration }, this.clock.now);
  }

  answerWith(answer: store.PeerCoordinatorAnswer, registration = REGISTRATION, at = this.clock.now): void {
    store.writeCoordinatorAnswer(this.db, answer, registration, at);
  }

  access() {
    return coordinatorAccess(this.db, this.registration);
  }

  /** What the role may do here, as the displays compute it. */
  may() {
    return coordinatorView(this.db, this.world, this.registration, 'beta').may;
  }

  /** The role rows, the answer columns and the switch columns as stored. */
  stored() {
    const settings = this.db
      .prepare('SELECT remote_messaging, remote_messaging_changed_at, coordinator_answer, coordinator_answered_at, coordinator_answer_scope FROM peer_settings WHERE id = 1')
      .get() as Record<string, unknown> | undefined;
    return { roleRows: store.listGrants(this.db, { towerId: null, coordinator: true }), settings: settings ?? null };
  }
}

const towers: Tower[] = [];
function tower(db?: Database.Database): Tower {
  const t = new Tower(db);
  towers.push(t);
  return t;
}

beforeEach(() => resetSubmissionChains());
afterEach(() => {
  for (const t of towers.splice(0)) if (t.db.open) t.db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// ===========================================================================
// The rule, row by row
// ===========================================================================

describe('coordinatorAccess: the rule, first row that applies', () => {
  it('no registration: nothing, not connected, whatever is stored or answered', () => {
    const t = tower();
    t.store(BUNDLE);
    t.answerWith('allow');
    t.registration = null;
    expect(t.access()).toEqual({ grants: [], why: 'not-connected', since: null });
  });

  it('a no under this registration: nothing, denied, since when it was recorded; stored grants do not count beside it', () => {
    const t = tower();
    t.store(BUNDLE);
    t.answerWith('deny', REGISTRATION, T0 - 5);
    expect(t.access()).toEqual({ grants: [], why: 'denied', since: T0 - 5 });
  });

  it('allow or grant recorded under this registration: exactly what is stored, since the answer', () => {
    for (const answer of ['allow', 'grant'] as const) {
      const t = tower();
      t.store([READ]);
      t.answerWith(answer, REGISTRATION, T0 - 7);
      const access = t.access();
      expect(access.why).toBe('this-machine');
      expect(access.since).toBe(T0 - 7);
      expect(access.grants.map(shape)).toEqual([shape(store.listGrants(t.db, { towerId: null, coordinator: true })[0])]);
    }
  });

  it('stored role grants with no answer: exactly those, since the latest one was written', () => {
    const t = tower();
    t.clock.now = T0 - 20;
    t.store([READ]);
    t.clock.now = T0 - 10;
    t.store([MAIL_EVERY]);
    const access = t.access();
    expect(access).toMatchObject({ why: 'this-machine', since: T0 - 10 });
    expect(access.grants.map((g) => g.capability).sort()).toEqual(['mail', 'read']);
  });

  it('otherwise: the yes bundle, bound to this registration, not stored', () => {
    const t = tower();
    const access = t.access();
    expect(access.why).toBe('connecting');
    expect(access.since).toBeNull();
    expect(access.grants.map(shape)).toEqual(BUNDLE_SHAPES);
    expect(roleHasDefault(t.db, REGISTRATION)).toBe(true);
    expect(t.stored().roleRows).toEqual([]);
  });

  it('a no or stored grants under another registration leave this one with the default: a new registration is a new connect', () => {
    const t = tower();
    t.store(BUNDLE.slice(0, 1), OLDER);
    t.answerWith('deny', OLDER);
    expect(t.access()).toMatchObject({ why: 'connecting', since: null });
    expect(t.access().grants.map(shape)).toEqual(BUNDLE_SHAPES);
  });

  it('roleHasDefault is false once anything is answered or stored under this registration', () => {
    const answered = tower();
    answered.answerWith('allow');
    expect(roleHasDefault(answered.db, REGISTRATION)).toBe(false);
    const stored = tower();
    stored.store([READ]);
    expect(roleHasDefault(stored.db, REGISTRATION)).toBe(false);
  });
});

// ===========================================================================
// Rows a person made under Spec 2125
// ===========================================================================

describe('rows a person made under Spec 2125 keep their meaning: what is stored decides, never widened', () => {
  it('a yes with the bundle stored: the bundle, as set at this machine', () => {
    const t = tower();
    t.store(BUNDLE);
    t.answerWith('allow');
    expect(t.access().why).toBe('this-machine');
    expect(t.may()).toEqual({ message: 'every architect here', read: true, readDecisions: true });
  });

  it('a yes, then part revoked: exactly what is left', () => {
    const t = tower();
    t.store([MAIL_EVERY, READ]);
    t.answerWith('allow');
    expect(t.may()).toEqual({ message: 'every architect here', read: true, readDecisions: false });
  });

  it('part given with grant --coordinator: exactly that', () => {
    const t = tower();
    t.store([READ]);
    t.answerWith('grant');
    expect(t.may()).toEqual({ message: null, read: true, readDecisions: false });
  });

  it('a no, nothing stored: nothing', () => {
    const t = tower();
    t.answerWith('deny');
    expect(t.access().why).toBe('denied');
    expect(t.may()).toEqual({ message: null, read: false, readDecisions: false });
  });

  it('a yes, then everything revoked: nothing, as set at this machine', () => {
    const t = tower();
    t.store(BUNDLE);
    t.answerWith('allow');
    for (const row of BUNDLE) store.removeGrant(t.db, row);
    expect(t.access()).toMatchObject({ grants: [], why: 'this-machine' });
    expect(t.may()).toEqual({ message: null, read: false, readDecisions: false });
  });

  it("one workspace's architects only, that workspace removed since: nothing, and the bundle does not come back", async () => {
    const t = tower();
    t.store([{ ...ROLE, capability: 'mail', scope: 'architects', workspacePath: CODEV, mode: 'deliver' }]);
    t.answerWith('grant');
    expect((await t.mail({ workspace: 'codev', kind: 'architect' })).outcome).toBe('delivered');
    expect(await t.mail({ workspace: 'other', kind: 'architect' })).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
    expect(store.removeGrantsForWorkspace(t.db, CODEV)).toBe(1);
    expect(t.access()).toMatchObject({ grants: [], why: 'this-machine' });
    expect(await t.mail({ workspace: 'other', kind: 'architect' })).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
  });

  it('nobody answered, the switch never touched: the bundle by connecting, and the switch reads on', () => {
    const t = tower();
    expect(t.access().why).toBe('connecting');
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'on', changedAt: null });
    expect(t.may()).toEqual({ message: 'every architect and the Machine Manager here', read: true, readDecisions: true });
  });

  it('the switch turned off: off', () => {
    const t = tower();
    setSwitch(t.db, 'off', T0 - 1);
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'off', changedAt: T0 - 1 });
  });

  it('role grants under an earlier registration only: they match nothing, and the role has the bundle by connecting', () => {
    const t = tower();
    t.store([{ ...ROLE, capability: 'mail', scope: 'all', mode: 'deliver' }], OLDER);
    t.answerWith('grant', OLDER);
    const access = t.access();
    expect(access.why).toBe('connecting');
    expect(access.grants.map(shape)).toEqual(BUNDLE_SHAPES);
  });
});

// ===========================================================================
// Admission by the default, through the real receiver
// ===========================================================================

describe('the default admits the coordinator, and only the coordinator, on every path', () => {
  it('mail to every architect is delivered through the mailbox, admitted by the role', async () => {
    const t = tower();
    expect(await t.mail({ workspace: 'codev', kind: 'architect' })).toEqual({ v: 1, outcome: 'delivered' });
    expect(await t.mail({ workspace: 'codev', kind: 'architect', name: 'local' })).toEqual({ v: 1, outcome: 'delivered' });
    expect(await t.mail({ workspace: 'other', kind: 'architect', name: 'main' })).toEqual({ v: 1, outcome: 'delivered' });
    expect(t.terminals.get('main')!.submitted.length).toBeGreaterThan(0);
    expect(t.terminals.get('local')!.submitted.length).toBeGreaterThan(0);
    const records = store.listRecords(t.db).filter((r) => r.kind === 'message');
    expect(records.map((r) => [r.outcome, r.admittedBy])).toEqual([
      ['delivered', 'coordinator'],
      ['delivered', 'coordinator'],
      ['delivered', 'coordinator'],
    ]);
  });

  it('discovery lists every architect and every read; each read is answered', async () => {
    const t = tower();
    const discovery = await t.query('addresses');
    expect(discovery.outcome).toBe('answered');
    expect(discovery.reads).toEqual([...PEER_READ_NAMES]);
    expect((discovery.addresses ?? []).map(({ address: a }) => `${a.workspace}:${a.kind}:${a.name}`).sort()).toEqual(['codev:architect:local', 'codev:architect:main', 'other:architect:main']);
    for (const read of PEER_READ_NAMES) expect(await t.query(read), read).toMatchObject({ outcome: 'answered' });
  });

  it("never a builder or a shell; the Machine Manager's held mail under the bundle's manager grant (Issue #2105)", async () => {
    const t = tower();
    expect(await t.mail({ workspace: 'codev', kind: 'id', name: BUILDER })).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
    expect(await t.mail({ workspace: 'codev', kind: 'id', name: 'shell-1' })).toMatchObject({ outcome: 'refused', reason: 'not-addressable' });
    // The bundle covers no shell even where an address resolved to one.
    const considered = grantsConsideredFor(ALPHA, COORDINATOR_ROLE, REGISTRATION);
    expect(matchGrant(grantsFor(t.db, considered), considered, { workspacePath: CODEV, kind: 'shell', name: 'shell-1' }, t.world)).toBeNull();
    // Machine scope is the Machine Manager's (Spec 2041): the bundle's fourth grant, `manager`,
    // covers it (Issue #2105).
    const row = t.held();
    expect(remoteMailAllowed(t.db, t.world, REGISTRATION, { ...t.row(row.id), workspace_path: null, to_agent: 'manager' })).toBe(true);
  });

  it("the sender's own Tower grants still count beside the role's, and hold wins", async () => {
    const t = tower();
    store.putGrant(t.db, { peerTowerId: ALPHA, scope: 'front-door', workspacePath: CODEV, architect: null, mode: 'hold' }, T0);
    expect(await t.mail({ workspace: 'codev', kind: 'architect' })).toEqual({ v: 1, outcome: 'held', reason: 'held-for-release' });
  });

  it("the refusal of the remembered holder without the role says the cloud does not name it, now that the rule gives the role something", async () => {
    const t = tower();
    observeCoordinator(t.db, { holder: { towerId: ALPHA, slug: 'alpha' }, at: T0 - 1, source: 'listing' }, REGISTRATION);
    expect(await t.mail({ workspace: 'codev', kind: 'architect' }, { fromTowerRoles: [] })).toEqual({
      v: 1,
      outcome: 'refused',
      reason: 'no-grant',
      detail: "Codev Cloud does not name alpha as the account's coordinator",
    });
    t.answerWith('deny');
    expect(await t.mail({ workspace: 'codev', kind: 'architect' }, { fromTowerRoles: [] })).toEqual({ v: 1, outcome: 'refused', reason: 'no-grant' });
  });

  it('a narrowing holds: with only the read stored, mail and the decisions read are refused', async () => {
    const t = tower();
    t.store([READ]);
    t.answerWith('grant');
    expect(await t.mail({ workspace: 'codev', kind: 'architect' })).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
    expect(await t.query('decisions')).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
    expect(await t.query('machine')).toMatchObject({ outcome: 'answered' });
  });
});

// ===========================================================================
// Held mail from the coordinator
// ===========================================================================

describe('held mail from the coordinator, re-checked by the same rule', () => {
  it('is delivered under the default, and withdrawn when a no is written', () => {
    const t = tower();
    const row = t.held();
    expect(t.deliverable(row)).toBe(true);
    expect(withdrawRemoteMail(t.db, t.world, REGISTRATION, T0)).toBe(0);
    t.answerWith('deny');
    expect(t.deliverable(row)).toBe(false);
    expect(withdrawRemoteMail(t.db, t.world, REGISTRATION, T0)).toBe(1);
    expect(t.row(row.id)).toMatchObject({ status: 'held', release_hold: 1 });
  });

  it('is withdrawn by a narrowing that no longer covers it', () => {
    const t = tower();
    const row = t.held();
    t.store([READ, READ_DECISIONS]);
    t.answerWith('grant');
    expect(withdrawRemoteMail(t.db, t.world, REGISTRATION, T0)).toBe(1);
    expect(t.row(row.id)).toMatchObject({ release_hold: 1 });
  });

  it('a message a person released stays released', () => {
    const t = tower();
    const row = t.held();
    t.answerWith('deny');
    withdrawRemoteMail(t.db, t.world, REGISTRATION, T0);
    expect(mailbox.release(t.db, row.id, T0 + 1)).toBe(true);
    expect(t.deliverable(row)).toBe(true);
    expect(withdrawRemoteMail(t.db, t.world, REGISTRATION, T0 + 2)).toBe(0);
  });

  it('vouched under another registration, it is not covered by the default under this one', () => {
    const t = tower();
    expect(t.deliverable(t.held(OLDER))).toBe(false);
    expect(t.deliverable(t.held(null))).toBe(false);
  });
});

// ===========================================================================
// The switch
// ===========================================================================

describe('the switch', () => {
  it('reads by the table: 1 on; 0 with a time off; 0 with no time, or no row, on', () => {
    const t = tower();
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'on', changedAt: null });
    t.db.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, 0, NULL)').run();
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'on', changedAt: null });
    t.db.prepare('UPDATE peer_settings SET remote_messaging_changed_at = ? WHERE id = 1').run(T0 - 3);
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'off', changedAt: T0 - 3 });
    t.db.prepare('UPDATE peer_settings SET remote_messaging = 1 WHERE id = 1').run();
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'on', changedAt: T0 - 3 });
  });

  it('a row made for the cursor key leaves the switch untouched', () => {
    const t = tower();
    store.readCursorKey(t.db);
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'on', changedAt: null });
  });

  it('setSwitch: on over an untouched switch writes nothing; off over it writes 0 with the time and is a change', () => {
    const t = tower();
    expect(setSwitch(t.db, 'on', T0)).toEqual({ state: 'on', changed: false, changedAt: null });
    expect(t.stored().settings).toBeNull();
    expect(setSwitch(t.db, 'off', T0 + 1)).toEqual({ state: 'off', changed: true, changedAt: T0 + 1 });
    expect(t.stored().settings).toMatchObject({ remote_messaging: 0, remote_messaging_changed_at: T0 + 1 });
    expect(setSwitch(t.db, 'on', T0 + 2)).toEqual({ state: 'on', changed: true, changedAt: T0 + 2 });
  });

  describe('PUT /api/peer/switch off on a switch nobody touched', () => {
    let server: http.Server;
    let port: number;
    let t: Tower;
    const reports: string[] = [];

    beforeEach(async () => {
      t = tower();
      reports.length = 0;
      const deps: PeerRouteDeps = {
        db: () => t.db,
        now: () => t.clock.now,
        world: () => t.world,
        reads: NO_READS,
        ownTower: () => ({ name: 'beta', towerId: SELF }),
        settings: () => resolvePeerSettings({}),
        cloud: () => ({
          scopeToRegistration: () => {},
          registration: () => REGISTRATION,
          refreshListing: async () => ({ fresh: false, problem: 'not-connected', retryAfterSec: null, listing: store.readListing(t.db) }),
          relay: () => ({ state: 'unknown', why: null }),
          reportSwitch: (state) => {
            reports.push(state);
            return 'reporting';
          },
          tunnelUp: () => true,
          wakeOutbox: () => {},
          outbox: () => ({ inFlightFor: () => null, pausedBecause: () => null }),
          show: async () => {
            throw new Error('these routes ask no peer');
          },
          read: async () => {
            throw new Error('these routes ask no peer');
          },
        }),
        log: () => {},
      };
      const handler = createPeerRouteHandler(deps);
      server = http.createServer((req, res) => void handler(req, res, new URL(req.url ?? '/', 'http://127.0.0.1')));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('records off with the time, withdraws held remote mail, and reports off to Codev Cloud as a change', async () => {
      const row = t.held();
      expect(t.deliverable(row)).toBe(true);
      const res = await fetch(`http://127.0.0.1:${port}/api/peer/switch`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'off' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ state: 'off', changed: true, changedAt: T0, cloudReport: 'reporting' });
      expect(reports).toEqual(['off']);
      expect(t.row(row.id)).toMatchObject({ status: 'held', release_hold: 1 });
      expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'off', changedAt: T0 });
    });
  });
});

// ===========================================================================
// Nothing written by reading
// ===========================================================================

describe('nothing is written by reading the rule', () => {
  it('admitting by default, discovery, a read and a role move write no role row, no answer, and leave the switch as it was', async () => {
    const t = tower();
    const before = t.stored();
    expect(before).toEqual({ roleRows: [], settings: null });
    await t.mail({ workspace: 'codev', kind: 'architect' });
    await t.query('addresses');
    await t.query('agents');
    observeCoordinator(t.db, { holder: { towerId: GAMMA, slug: 'gamma' }, at: T0 + 1, source: 'listing' }, REGISTRATION);
    coordinatorView(t.db, t.world, REGISTRATION, 'beta');
    const after = t.stored();
    expect(after.roleRows).toEqual([]);
    // The settings row may now exist (the coordinator memory, the cursor key), but holds no answer
    // and an untouched switch.
    expect(after.settings).toMatchObject({
      remote_messaging: 0,
      remote_messaging_changed_at: null,
      coordinator_answer: null,
      coordinator_answered_at: null,
      coordinator_answer_scope: null,
    });
  });

  it('opening a 4.0.0 database writes none either, with the switch untouched or turned on by a person', () => {
    for (const switchRow of [null, { on: 1, at: T0 - DAY }] as const) {
      const dir = tempDir();
      const file = join(dir, 'global.db');
      const released = createReleaseDb(file, '4.0.0');
      if (switchRow !== null) {
        released.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, ?, ?)').run(switchRow.on, switchRow.at);
      }
      released.close();
      const db = new Database(file);
      runGlobalMigrations(db, { log: () => {}, runDir: join(dir, 'run') });
      const t = tower(db);
      expect(t.access().why).toBe('connecting');
      expect(store.readRemoteMessaging(t.db).state).toBe('on');
      const after = t.stored();
      expect(after.roleRows).toEqual([]);
      if (switchRow === null) {
        expect(after.settings).toBeNull();
      } else {
        expect(after.settings).toEqual({
          remote_messaging: 1,
          remote_messaging_changed_at: T0 - DAY,
          coordinator_answer: null,
          coordinator_answered_at: null,
          coordinator_answer_scope: null,
        });
      }
    }
  });
});
