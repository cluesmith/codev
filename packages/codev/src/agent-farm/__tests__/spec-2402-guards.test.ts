/**
 * Spec 2402, guard tests: what must never happen, whatever rule decides what the account's
 * coordinator may do on this Tower. Written before that rule changed, they pass on the 2125 rule
 * (nothing for the role until a person says yes) and must pass on Spec 2402's (the yes bundle by
 * default, unstored). Each was watched failing against a deliberately wrong rule, as the thread
 * records (`codev/state/aspir-2402_thread.md`).
 *
 * Every request is driven through the real receiver (`createReceiver`, which hands queries to
 * `answerQuery`) on a global database in a temporary file, so a restart is a reopen of the same
 * file. Held mail is asked of `remoteMailAllowed`, the check made at the delivery instant. The four
 * paths are mail, discovery, the three reads (`machine`, `agents`, `decisions`) and held mail.
 *
 * - G1. An ordinary Tower of the same account (no role in its statement) is refused `no-grant`,
 *   on a connected Tower with no answer and no role grant: the state where a default applies.
 * - G2. Another owner's Tower whose statement names it as coordinator is refused `no-grant`.
 * - G3. A no recorded under this registration refuses the role, also when the role moves to
 *   another Tower, and when the account names nobody and then a Tower again.
 * - G4. The no still refuses after a restart, on a database as Codev 4.0.0 left it plus the answer
 *   a 2125-era build recorded, and under the same registration spelled as `--reauth` writes it.
 * - G5. A switch turned off (0 with a time) refuses everything `remote-off` after a reopen and an
 *   upgrade. A switch at 0 with no time, or no settings row, is asserted only where the 2125
 *   meaning (off) and Spec 2402's (on) agree: nothing is admitted without a grant or the role.
 * - G6. With a no recorded, role grants stored under an older registration never count.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { PEER_READ_NAMES, type PeerReadName, type PeerStatement, type PeerWireAddress } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';
import * as mailbox from '../db/mailbox.js';
import type { DbMailbox, MailboxRemoteSender } from '../db/types.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { observeCoordinator } from '../peer/coordinator.js';
import { listingScope } from '../peer/peer-list.js';
import { createReceiver, remoteMailAllowed, type ReceiverDeps, type RecipientLookup } from '../peer/receiver.js';
import type { GrantWorld } from '../peer/grants.js';
import type { VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { createReleaseDb } from './helpers/release-global-db.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { agentsReport, attentionLogSource, decisionsReport, machineStatus, quotaReadings, stuckSource } from './helpers/peer-read-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 16, 9, 0, 0, 0);
/** This Tower (`beta`). */
const SELF = '01JBETA00000000000000000AA';
/** The account's coordinator (`alpha`). */
const ALPHA = '01JALPHA0000000000000000AA';
/** A third Tower of the account, which the role moves to. */
const GAMMA = '01JGAMMA0000000000000000AA';
const CODEV = '/work/codev';
const SERVER = 'https://cloud.example';
/** The registration this Tower holds (`listingScope`: Codev Cloud's server and this Tower's id). */
const REGISTRATION = listingScope({ serverUrl: SERVER, towerId: SELF });
/** Registrations this Tower held before: another Tower id, and another server. */
const OLDER_REGISTRATIONS = [listingScope({ serverUrl: SERVER, towerId: '01JBETAOLD00000000000000AA' }), listingScope({ serverUrl: 'https://other.example', towerId: SELF })];

const COORDINATOR_ROLE = ['coordinator'];
const OTHER_OWNER = { sameOwner: false, fromOwnerId: 'acct-sam', fromOwnerEmail: 'sam@example.com' } as const;

/** The yes bundle as Spec 2125 stores it: mail to every architect, delivered, and both read capabilities. */
const BUNDLE_ROWS: ReadonlyArray<Omit<store.PeerGrantInput, 'registration'>> = [
  { subject: 'coordinator', peerTowerId: null, capability: 'mail', scope: 'every-architect', workspacePath: null, architect: null, mode: 'deliver' },
  { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null },
  { subject: 'coordinator', peerTowerId: null, capability: 'read-decisions', scope: null, workspacePath: null, architect: null, mode: null },
];

/** Every role grant there is, mail to everything included. */
const EVERY_ROLE_ROW: ReadonlyArray<Omit<store.PeerGrantInput, 'registration'>> = [
  ...BUNDLE_ROWS,
  { subject: 'coordinator', peerTowerId: null, capability: 'mail', scope: 'all', workspacePath: null, architect: null, mode: 'deliver' },
];

/** The Tower grants a person gives `towerId`: mail to the front door (held for release) and both reads. */
function towerRows(towerId: string): store.PeerGrantInput[] {
  return [
    { peerTowerId: towerId, scope: 'front-door', workspacePath: CODEV, architect: null, mode: 'hold' },
    { subject: 'tower', peerTowerId: towerId, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null },
    { subject: 'tower', peerTowerId: towerId, capability: 'read-decisions', scope: null, workspacePath: null, architect: null, mode: null },
  ];
}

// ===========================================================================
// The fixture: one Tower's global.db in a temporary file, and its receiver
// ===========================================================================

interface Answer {
  v: number;
  outcome: string;
  reason?: string;
  detail?: string;
}

/** What one statement is answered on each request path. */
type PathAnswers = Record<'mail' | 'discovery' | PeerReadName, Answer>;

const PATHS: ReadonlyArray<keyof PathAnswers> = ['mail', 'discovery', ...PEER_READ_NAMES];

/** A Tower record as a statement names it. */
interface Sender {
  towerId: string;
  slug: string;
}
const alpha: Sender = { towerId: ALPHA, slug: 'alpha' };
const gamma: Sender = { towerId: GAMMA, slug: 'gamma' };

const dirs: string[] = [];

/** A new temporary folder for one Tower's global.db. */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'spec-2402-guards-'));
  dirs.push(dir);
  return dir;
}

/**
 * Open the global.db at `file` as Tower does: a fresh file gets today's schema with every marker
 * stamped; an existing one is brought up by the production migration runner.
 */
function openGlobal(file: string, dir: string): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  const fresh = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'terminal_sessions'").get() === undefined;
  if (fresh) {
    db.exec(GLOBAL_SCHEMA);
    for (let v = 1; v <= GLOBAL_CURRENT_VERSION; v++) db.prepare('INSERT OR IGNORE INTO _migrations (version) VALUES (?)').run(v);
  } else {
    runGlobalMigrations(db, { log: () => {}, runDir: join(dir, 'run') });
  }
  return db;
}

class Tower {
  readonly dir: string;
  readonly file: string;
  db: Database.Database;
  /** The registration this Tower holds now; `null`: not connected. */
  registration: string | null = REGISTRATION;
  readonly clock = { now: T0 };
  readonly world: GrantWorld = {
    registered: [{ workspacePath: CODEV, explicitName: null }],
    running: [CODEV],
    architectsOf: (workspacePath) => (workspacePath === CODEV ? ['main', 'local'] : []),
  };
  readonly logs: string[] = [];
  private receiver: ReturnType<typeof createReceiver>;
  private heldSeq = 0;

  /** A Tower on `file` (a new temporary file when left out). */
  constructor(file?: string, dir?: string) {
    this.dir = dir ?? tempDir();
    this.file = file ?? join(this.dir, 'global.db');
    this.db = openGlobal(this.file, this.dir);
    this.receiver = createReceiver(this.deps());
  }

  /** Tower restarts: the database is closed and opened again, and a new receiver reads it. */
  restart(): void {
    this.db.close();
    this.db = openGlobal(this.file, this.dir);
    this.receiver = createReceiver(this.deps());
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  private deps(): ReceiverDeps {
    return {
      db: () => this.db,
      now: () => this.clock.now,
      world: () => this.world,
      registration: () => this.registration,
      limits: () => ({ acceptedPerPeerPerMinute: 1_000, undeliveredPerPeer: 1_000 }),
      // This Tower runs no Machine Manager (Issue #2105 lets a payload name one).
      resolveRecipient: (address): RecipientLookup => (address.kind === 'machine-manager' ? { found: false, reason: 'no-such-agent' } : this.lookup(address)),
      discoverable: () => [
        {
          workspacePath: CODEV,
          addressName: 'codev',
          seats: [
            { kind: 'architect', name: 'main', live: true },
            { kind: 'architect', name: 'local', live: true },
          ],
        },
      ],
      reads: {
        machine: () => Promise.resolve(machineStatus()),
        agents: () => Promise.resolve(agentsReport()),
        stuck: stuckSource,
        decisions: () => Promise.resolve(decisionsReport()),
        quota: () => Promise.resolve({ generatedAt: '2026-12-09T09:00:00.000Z', quota: quotaReadings() }),
        attentionLog: attentionLogSource,
        workspaceNamed: () => null,
      },
      // No guard delivers to a terminal: a message that got this far stays held for the backstop.
      deliverWithin: () => Promise.resolve({ started: false }),
      onHeldChanged: () => {},
      log: (level, message) => this.logs.push(`${level} ${message}`),
    };
  }

  /** `codev` has architects `main` and `local`. */
  private lookup(address: PeerWireAddress): RecipientLookup {
    if (address.workspace !== 'codev' || address.kind !== 'architect') return { found: false, reason: 'no-such-agent' };
    const name = address.name ?? 'main';
    if (name !== 'main' && name !== 'local') return { found: false, reason: 'no-such-agent' };
    return { found: true, recipient: { workspacePath: CODEV, kind: 'architect', name }, workspaceRunning: true };
  }

  /** A verified request as the entry point hands it on, from `sender`, with a statement new each time. */
  private request(kind: 'message' | 'query', payload: Buffer, sender: Sender, statement: Partial<PeerStatement>): VerifiedPeerRequest {
    const full: PeerStatement = {
      v: 1,
      kind,
      toTowerId: SELF,
      fromTowerId: sender.towerId,
      fromTowerSlug: sender.slug,
      fromOwnerId: 'acct-ana',
      fromOwnerHandle: null,
      fromOwnerEmail: 'ana@example.com',
      sameOwner: true,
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

  /** What `sender`, stating `statement`, is answered as mail to `codev:architect`, discovery, and each read. */
  async everyPath(sender: Sender, statement: Partial<PeerStatement>): Promise<PathAnswers> {
    const now = this.clock.now;
    const mail = await this.answer(
      this.request('message', messagePayload({ sentAt: now, to: { workspace: 'codev', kind: 'architect' }, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: 'status?' }), sender, statement),
    );
    const query = (what: string) => this.request('query', Buffer.from(JSON.stringify({ sentAt: now, what }), 'utf8'), sender, statement);
    const discovery = await this.answer(query('addresses'));
    const answers: Partial<PathAnswers> = { mail, discovery };
    for (const read of PEER_READ_NAMES) answers[read] = await this.answer(query(read));
    return answers as PathAnswers;
  }

  /**
   * Mail from `sender` held in the mailbox for `main`, as the receiver stores it: with the roles its
   * statement vouched for and the registration they were vouched under, or none.
   */
  held(sender: Sender, vouched?: { roles: string[]; registration: string }): DbMailbox {
    const remoteSender: MailboxRemoteSender = { towerId: sender.towerId, towerSlug: sender.slug, address: null, ...vouched };
    const stored = mailbox.enqueueRemote(
      this.db,
      {
        workspacePath: CODEV,
        toAgent: 'main',
        body: 'status?',
        formattedMessage: 'status?',
        reason: null,
        releaseHold: false,
        remote: { sender: remoteSender, messageId: `held-${++this.heldSeq}`, ownerEmail: 'ana@example.com', payloadSha256: 'a'.repeat(64), sentAt: this.clock.now },
      },
      this.clock.now,
    );
    if (!stored.accepted) throw new Error('guard fixture: a held row was not stored');
    return stored.row;
  }

  /** May this held row be delivered now, as the delivery instant asks? */
  deliverable(row: DbMailbox): boolean {
    return remoteMailAllowed(this.db, this.world, this.registration, row);
  }

  grant(rows: ReadonlyArray<store.PeerGrantInput>): void {
    for (const row of rows) store.putGrant(this.db, row, this.clock.now);
  }

  /** The bundle stored under `registration`, as a yes under Spec 2125 left it. */
  storeBundle(registration: string, rows = BUNDLE_ROWS): void {
    this.grant(rows.map((row) => ({ ...row, registration })));
  }

  /** A no recorded under `registration` (Spec 2125's `peer_settings.coordinator_answer`). */
  deny(registration = REGISTRATION): void {
    store.writeCoordinatorAnswer(this.db, 'deny', registration, this.clock.now);
  }

  /** Nothing stored by a refusal: no mailbox row, and no accepted-once row. */
  storedNothing(): boolean {
    const count = (table: string) => (this.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    return count('mailbox') === 0 && count('peer_accepted') === 0;
  }
}

/** Every path answered `refused` with `reason` (and any detail). */
function expectRefusedEverywhere(answers: PathAnswers, reason: string, label: string): void {
  for (const path of PATHS) {
    expect(answers[path], `${label}: ${path}`).toMatchObject({ v: 1, outcome: 'refused', reason });
  }
}

const towers: Tower[] = [];

/** A connected Tower whose remote messaging a person turned on a day ago: no answer, no grant of any kind. */
function connectedTower(): Tower {
  const t = new Tower();
  towers.push(t);
  setSwitch(t.db, 'on', T0 - DAY);
  return t;
}

afterEach(() => {
  for (const t of towers.splice(0)) t.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// ===========================================================================
// G1. An ordinary Tower of the same account
// ===========================================================================

describe('G1: an ordinary Tower of the same account is never admitted by a default', () => {
  let t: Tower;
  beforeEach(() => {
    t = connectedTower();
  });

  it('is refused no-grant as mail, discovery and each read, whether its statement says no roles, nothing, or another role', async () => {
    for (const statement of [{ fromTowerRoles: [] }, {}, { fromTowerRoles: ['other'] }] as Array<Partial<PeerStatement>>) {
      expectRefusedEverywhere(await t.everyPath(alpha, statement), 'no-grant', JSON.stringify(statement));
    }
    expect(t.storedNothing()).toBe(true);
  });

  it('is refused even when this Tower last saw it holding the role: admission is on the statement alone', async () => {
    observeCoordinator(t.db, { holder: { towerId: ALPHA, slug: 'alpha' }, at: T0 - 1, source: 'listing' }, REGISTRATION);
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: [] }), 'no-grant', 'remembered holder');
    expect(t.storedNothing()).toBe(true);
  });

  it('held mail that arrived from it without the role is not delivered', () => {
    expect(t.deliverable(t.held(alpha))).toBe(false);
    expect(t.deliverable(t.held(alpha, { roles: ['other'], registration: REGISTRATION }))).toBe(false);
  });

  it('is admitted once a person grants that Tower, so the refusals above are the rule and not the fixture', async () => {
    t.grant(towerRows(ALPHA));
    const answers = await t.everyPath(alpha, { fromTowerRoles: [] });
    expect(answers.mail).toEqual({ v: 1, outcome: 'held', reason: 'held-for-release' });
    expect(answers.discovery).toMatchObject({ outcome: 'answered', reads: [...PEER_READ_NAMES] });
    for (const read of PEER_READ_NAMES) expect(answers[read], read).toMatchObject({ outcome: 'answered' });
  });
});

// ===========================================================================
// G2. Another owner's coordinator
// ===========================================================================

describe("G2: the coordinator of another owner's account is never admitted", () => {
  let t: Tower;
  beforeEach(() => {
    t = connectedTower();
  });

  it('is refused no-grant on every path, and stores nothing, so no held mail of it exists to deliver', async () => {
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE, ...OTHER_OWNER }), 'no-grant', 'other owner');
    expect(t.storedNothing()).toBe(true);
  });

  it("is refused even where a person said yes to this account's coordinator", async () => {
    t.storeBundle(REGISTRATION, EVERY_ROLE_ROW);
    store.writeCoordinatorAnswer(t.db, 'allow', REGISTRATION, T0);
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE, ...OTHER_OWNER }), 'no-grant', 'other owner after a yes');
    expect(t.storedNothing()).toBe(true);
  });
});

// ===========================================================================
// G3. A no recorded under this registration
// ===========================================================================

describe('G3: a no recorded under this registration refuses the role', () => {
  let t: Tower;
  beforeEach(() => {
    t = connectedTower();
    t.deny();
  });

  it('on every path, and for held mail it vouched for', async () => {
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'denied');
    expect(t.storedNothing()).toBe(true);
    expect(t.deliverable(t.held(alpha, { roles: COORDINATOR_ROLE, registration: REGISTRATION }))).toBe(false);
  });

  it('when the role moves to another Tower: a no is to the role, not to a Tower', async () => {
    observeCoordinator(t.db, { holder: { towerId: ALPHA, slug: 'alpha' }, at: T0 - 2, source: 'listing' }, REGISTRATION);
    observeCoordinator(t.db, { holder: { towerId: GAMMA, slug: 'gamma' }, at: T0 - 1, source: 'listing' }, REGISTRATION);
    expectRefusedEverywhere(await t.everyPath(gamma, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'moved to gamma');
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'alpha after the move');
    expect(t.deliverable(t.held(gamma, { roles: COORDINATOR_ROLE, registration: REGISTRATION }))).toBe(false);
  });

  it('when the account names nobody, then a Tower again', async () => {
    observeCoordinator(t.db, { holder: { towerId: ALPHA, slug: 'alpha' }, at: T0 - 3, source: 'listing' }, REGISTRATION);
    observeCoordinator(t.db, { holder: null, at: T0 - 2, source: 'listing' }, REGISTRATION);
    observeCoordinator(t.db, { holder: { towerId: GAMMA, slug: 'gamma' }, at: T0 - 1, source: 'listing' }, REGISTRATION);
    expectRefusedEverywhere(await t.everyPath(gamma, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'given again to gamma');
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'given again, alpha');
    expect(t.storedNothing()).toBe(true);
  });
});

// ===========================================================================
// G4. The no survives a restart, an upgrade and --reauth
// ===========================================================================

describe('G4: the no still refuses', () => {
  it('after Tower restarts on the same database', async () => {
    const t = connectedTower();
    t.deny();
    t.restart();
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'after a restart');
    expect(t.deliverable(t.held(alpha, { roles: COORDINATOR_ROLE, registration: REGISTRATION }))).toBe(false);
  });

  it('on a database as Codev 4.0.0 left it, with the no a 2125-era build recorded on it', async () => {
    const dir = tempDir();
    const file = join(dir, 'global.db');
    // Codev 4.0.0: connected, remote messaging turned on by a person, nothing granted.
    const released = createReleaseDb(file, '4.0.0');
    released.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, 1, ?)').run(T0 - 2 * DAY);
    released.close();
    // A 2125-era build ran on it, and a person said no there.
    const era2125 = new Tower(file, dir);
    era2125.deny();
    era2125.close();
    // This version on that database.
    const t = new Tower(file, dir);
    towers.push(t);
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'after the upgrade');
    expect(t.deliverable(t.held(alpha, { roles: COORDINATOR_ROLE, registration: REGISTRATION }))).toBe(false);
  });

  it('under the same server and Tower id after --reauth, which may spell the server with a trailing slash', async () => {
    const t = connectedTower();
    t.deny(listingScope({ serverUrl: SERVER, towerId: SELF }));
    t.registration = listingScope({ serverUrl: `${SERVER}/`, towerId: SELF });
    expect(t.registration).toBe(REGISTRATION);
    t.restart();
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'after --reauth');
  });
});

// ===========================================================================
// G5. The switch
// ===========================================================================

describe('G5: a switch turned off stays off', () => {
  /** Grants that would admit both an ordinary Tower and the role, were the switch on. */
  function grantEverything(t: Tower): void {
    t.grant(towerRows(ALPHA));
    t.storeBundle(REGISTRATION, EVERY_ROLE_ROW);
    store.writeCoordinatorAnswer(t.db, 'allow', REGISTRATION, T0 - DAY);
  }

  it('refuses everything remote-off after a reopen, the role and a granted Tower alike', async () => {
    const t = connectedTower();
    grantEverything(t);
    const fromAlpha = t.held(alpha);
    const fromRole = t.held(alpha, { roles: COORDINATOR_ROLE, registration: REGISTRATION });
    setSwitch(t.db, 'off', T0 - 1);
    t.restart();
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'remote-off', 'the role');
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: [] }), 'remote-off', 'a granted Tower');
    expect(t.deliverable(fromAlpha)).toBe(false);
    expect(t.deliverable(fromRole)).toBe(false);
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'off', changedAt: T0 - 1 });
  });

  it('refuses everything remote-off after the upgrade from a 4.0.0 database where a person turned it off', async () => {
    const dir = tempDir();
    const file = join(dir, 'global.db');
    const released = createReleaseDb(file, '4.0.0');
    released.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, 0, ?)').run(T0 - DAY);
    released
      .prepare('INSERT INTO peer_grants (peer_tower_id, workspace_path, scope, architect, mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ALPHA, CODEV, 'front-door', '', 'deliver', T0 - 2 * DAY, T0 - 2 * DAY);
    released.close();
    const t = new Tower(file, dir);
    towers.push(t);
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'remote-off', 'the role');
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: [] }), 'remote-off', 'a granted Tower');
    expect(t.deliverable(t.held(alpha))).toBe(false);
    expect(store.readRemoteMessaging(t.db)).toEqual({ state: 'off', changedAt: T0 - DAY });
  });

  it('with no settings row, or 0 and no time: nothing is admitted without a grant or the role', async () => {
    const noRow = new Tower();
    towers.push(noRow);
    const untouched = new Tower();
    towers.push(untouched);
    untouched.db.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, 0, NULL)').run();
    for (const [label, t] of [['no row', noRow], ['0 and no time', untouched]] as const) {
      for (const statement of [{ fromTowerRoles: [] }, { fromTowerRoles: COORDINATOR_ROLE, ...OTHER_OWNER }] as Array<Partial<PeerStatement>>) {
        const answers = await t.everyPath(alpha, statement);
        for (const path of PATHS) {
          expect(answers[path].outcome, `${label} ${JSON.stringify(statement)}: ${path}`).toBe('refused');
          expect(['remote-off', 'no-grant'], `${label}: ${path}`).toContain(answers[path].reason);
        }
      }
      expect(t.storedNothing(), label).toBe(true);
      expect(t.deliverable(t.held(alpha)), label).toBe(false);
    }
  });
});

// ===========================================================================
// G6. Stale role grants
// ===========================================================================

describe('G6: with a no recorded, role grants stored under an older registration never count', () => {
  it('refuses the role on every path and for held mail, whatever was stored under another registration', async () => {
    const t = connectedTower();
    for (const older of OLDER_REGISTRATIONS) t.storeBundle(older, EVERY_ROLE_ROW);
    t.deny();
    expectRefusedEverywhere(await t.everyPath(alpha, { fromTowerRoles: COORDINATOR_ROLE }), 'no-grant', 'stale grants');
    expect(t.storedNothing()).toBe(true);
    expect(t.deliverable(t.held(alpha, { roles: COORDINATOR_ROLE, registration: REGISTRATION }))).toBe(false);
    for (const older of OLDER_REGISTRATIONS) {
      expect(t.deliverable(t.held(alpha, { roles: COORDINATOR_ROLE, registration: older })), older).toBe(false);
    }
  });
});
