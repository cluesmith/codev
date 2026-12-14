/**
 * A message from one Tower to another, end to end (Spec 1967, plan phase 8, layer A): the
 * sending Tower S (its sender, outbox, cloud client and peer list, over its own database)
 * calls the stand-in cloud C over loopback, which forwards down the receiving Tower R's
 * tunnel (the real tunnel client and the phase 6 receiver, over R's database). One injected
 * clock is C's, S's and R's, so the limits' windows, the back-off and the lifetime are the
 * test's to move; the network, the tunnel and the answers are real.
 *
 * R's delivery port marks a message delivered as soon as its turn comes: the delivery path
 * itself (the gate, the locks, the frame) is plan phase 6's and tested there.
 *
 * - a backlog of 50 held drains in order, none refused, against C's per-pair limit and,
 *   with C's raised, against R's own;
 * - a fresh send refused for rate, by C or by R, ends refused; C's ceiling on every call
 *   is a 429 like any other;
 * - twenty sends at once go in acceptance order, never two in flight;
 * - an answer lost after R accepted, then the retry's `duplicate: true`;
 * - a kept-alive connection closed under a call: made again at once, once (#2188);
 * - a restart resumes the queue in order;
 * - a message the outbox could not take (it had stopped, or its attempt failed in S) is
 *   stored and held: the sender is told so in words that say not to send it again, and it
 *   is sent once, when the fault clears;
 * - not registered: deregistered refuses with no call; a key C rejects refuses the same way.
 */

import { describe, it, expect, afterEach, vi, onTestFailed } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { AgentAddress } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import { TunnelClient } from '../lib/tunnel-client.js';
import { CloudClient } from '../peer/cloud-client.js';
import { Outbox } from '../peer/outbox.js';
import { PeerList, type OwnRegistration } from '../peer/peer-list.js';
import { createReceiver, type RecipientLookup } from '../peer/receiver.js';
import { heldOnFaultMessage, PeerSendHeldOnFaultError, Sender, type PeerSendRequest, type PeerSendResult } from '../peer/sender.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import type { GrantWorld } from '../peer/grants.js';
import { ManualClock } from './helpers/peer-cloud-fixtures.js';
import { StandInRelay, type StandInLimits, type StandInTower } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** On a minute boundary, so C's and R's per-minute windows start with the test. */
const T0 = Date.UTC(2026, 10, 21, 3, 34, 0, 0);
const CODEV = '/work/codev';

/**
 * Windows only: on the Windows runner this file runs far slower than on macOS, and the time is
 * in SQLite commits: each message's transactions at S and R wait on a sync to disk. Under
 * SQLite's default rollback journal that was, per message, about 120 ms in R's writes, 70 ms
 * in S's outbox writes, 45 ms in the send and 5 ms in the stand-in's loopback HTTP (phase 13),
 * and inside the full unit suite a 50-message backlog once ran past 120 s (#2069). The test
 * databases are now journaled as production's global.db is (WAL): measured on windows-latest,
 * the file alone took 13 to 18 s against 39 to 76 s, and inside the full suite a 50-message
 * backlog case 3 to 27 s. Each test there gets 120 s; POSIX keeps 30 s.
 */
const TEST_TIMEOUT = process.platform === 'win32' ? 120_000 : 30_000;
if (process.platform === 'win32') vi.setConfig({ testTimeout: TEST_TIMEOUT });

/** The two Towers and the cloud between them. */
class Pipeline {
  readonly clock = new ManualClock(T0);
  readonly relay: StandInRelay;
  readonly dirs: string[] = [];
  readonly logs: string[] = [];
  s!: StandInTower;
  r!: StandInTower;

  // S
  dbS!: Database.Database;
  registration!: OwnRegistration;
  apiKey!: string;
  client!: CloudClient;
  list!: PeerList;
  outbox!: Outbox;
  sender!: Sender;

  // R
  dbR!: Database.Database;
  rLimits = { acceptedPerPeerPerMinute: 30, undeliveredPerPeer: 50 };
  /** While false, R's agent is busy: a message is held there, as no turn came in time. */
  rDelivers = true;
  tunnel!: TunnelClient;
  private local!: http.Server;
  readonly localRequests: string[] = [];

  constructor(limits: Partial<StandInLimits> = {}) {
    this.relay = new StandInRelay({ now: () => this.clock.now, limits });
  }

  async start(): Promise<void> {
    await this.relay.start();
    const owner = this.relay.addAccount({ ownerId: 'usr_ana', ownerEmail: 'ana@example.com' });
    this.s = this.relay.addTower({ account: owner, slug: 'mbp' });
    this.r = this.relay.addTower({ account: owner, slug: 'devvm' });
    this.startS();
    await this.startR();
  }

  private tempDb(name: string): Database.Database {
    const dir = mkdtempSync(join(tmpdir(), `peer-pipeline-${name}-`));
    this.dirs.push(dir);
    const db = new Database(join(dir, 'global.db'));
    // Journaled as production opens global.db (`db/index.ts`): WAL, a sync on every commit.
    // Refused loudly, since the rollback journal is the slow path this file timed out on (#2069).
    const mode = db.pragma('journal_mode = WAL', { simple: true });
    if (mode !== 'wal') throw new Error(`peer-pipeline: the test database did not take WAL (journal_mode is ${String(mode)})`);
    db.pragma('synchronous = FULL');
    db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
    setSwitch(db, 'on', T0 - MINUTE);
    return db;
  }

  private startS(): void {
    this.dbS = this.tempDb('s');
    this.registration = { serverUrl: this.relay.url, towerId: this.s.towerId, towerName: 'mbp', deregistered: false };
    this.apiKey = this.s.apiKey;
    const log = (level: string, message: string) => this.logs.push(`S ${level} ${message}`);
    this.client = new CloudClient({
      registration: () => ({ serverUrl: this.registration.serverUrl, apiKey: this.apiKey }),
      relayStated: () => this.list.relayStated(),
      now: () => this.clock.now,
      timers: this.clock.timers,
      log,
    });
    this.list = new PeerList({
      db: () => this.dbS,
      now: () => this.clock.now,
      client: this.client,
      registration: () => this.registration,
      adoptOwnName: () => {},
      log,
    });
    this.restartOutbox();
  }

  /** A new outbox and sender over S's database: what a Tower restart leaves. */
  restartOutbox(): void {
    this.outbox?.stop();
    const log = (level: string, message: string) => this.logs.push(`S ${level} ${message}`);
    this.outbox = new Outbox({
      db: () => this.dbS,
      now: () => this.clock.now,
      timers: this.clock.timers,
      client: this.client,
      list: this.list,
      registration: () => this.registration,
      onEndedLater: () => {},
      log,
    });
    this.sender = new Sender({
      db: () => this.dbS,
      now: () => this.clock.now,
      registration: () => this.registration,
      list: this.list,
      outbox: this.outbox,
      client: this.client,
      limits: () => ({ waitingPerPeer: 50 }),
      log,
    });
  }

  private async startR(): Promise<void> {
    this.dbR = this.tempDb('r');
    store.putGrant(this.dbR, { peerTowerId: this.s.towerId, scope: 'front-door', workspacePath: CODEV, architect: null, mode: 'deliver' }, T0);
    const world: GrantWorld = { registered: [{ workspacePath: CODEV, explicitName: null }], running: [CODEV], architectsOf: () => ['main'] };
    const receiver = createReceiver({
      db: () => this.dbR,
      now: () => this.clock.now,
      world: () => world,
      registration: () => null,
      limits: () => this.rLimits,
      resolveRecipient: (address): RecipientLookup =>
        address.workspace === 'codev' && address.kind === 'architect' && (address.name ?? 'main') === 'main'
          ? { found: true, recipient: { workspacePath: CODEV, kind: 'architect', name: 'main' }, workspaceRunning: true }
          : { found: false, reason: 'no-such-agent' },
      reads: NO_READS,
      discoverable: () => [{ workspacePath: CODEV, addressName: 'codev', seats: [{ kind: 'architect', name: 'main', live: true }] }],
      deliverWithin: async (workspacePath, toAgent) => {
        if (!this.rDelivers) return { started: false };
        for (const row of mailbox.findHeldForAgent(this.dbR, workspacePath, toAgent, this.clock.now)) {
          mailbox.markDelivered(this.dbR, row.id, this.clock.now);
        }
        return { started: true };
      },
      onHeldChanged: () => {},
      log: (level, message) => this.logs.push(`R ${level} ${message}`),
    });
    this.local = http.createServer((req, res) => {
      this.localRequests.push(String(req.url));
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => this.local.listen(0, '127.0.0.1', resolve));
    this.tunnel = new TunnelClient({
      serverUrl: this.relay.url,
      apiKey: this.r.apiKey,
      towerId: this.r.towerId,
      localPort: (this.local.address() as AddressInfo).port,
      peer: { remoteMessaging: () => 'on', onVerifiedRequest: receiver, onEntryEvent: () => {}, now: () => this.clock.now },
    });
    this.tunnel.connect();
    const up = await waitFor(async () => this.tunnel.getState() === 'connected' && this.relay.session(this.r.towerId) !== null, 10_000, 10);
    if (!up) throw new Error('the tunnel never came up');
  }

  async stop(): Promise<void> {
    this.outbox?.stop();
    this.tunnel?.disconnect();
    await this.relay.stop();
    if (this.local) {
      this.local.closeAllConnections();
      await new Promise<void>((resolve) => this.local.close(() => resolve()));
    }
    this.dbS?.close();
    this.dbR?.close();
    for (const dir of this.dirs) rmSync(dir, { recursive: true, force: true });
  }

  /** A send from S's main architect to R's front door. */
  send(body = 'CI is green on the tunnel branch'): Promise<PeerSendResult> {
    const request: PeerSendRequest = {
      to: { tower: 'devvm', workspace: 'codev', kind: 'architect' } as AgentAddress,
      body,
      options: { raw: false, interrupt: false, noEnter: false, delay: false },
      from: { workspacePath: CODEV, agent: 'main', address: { workspace: 'codev', kind: 'architect', name: 'main' }, isBuilder: false },
    };
    return this.sender.send(request);
  }

  /** Move the clock on, then let every relay call it sets off (and those after) finish. */
  async advance(ms: number): Promise<void> {
    this.clock.advance(ms);
    await this.outbox.settled();
  }

  /** Every message relay call S made, oldest first, by message id. */
  relayCalls(): string[] {
    return this.relay.calls.filter((c) => c.route === 'relay').map((c) => c.requestId as string);
  }

  /** Message ids in the order R forwarded and answered them, each once. */
  forwardedOrder(): string[] {
    const seen: string[] = [];
    for (const c of this.relay.calls) {
      if (c.route !== 'relay' || c.answer !== 'receiver' || c.requestId === undefined) continue;
      if (!seen.includes(c.requestId)) seen.push(c.requestId);
    }
    return seen;
  }

  outboxRows(): store.PeerOutboxRow[] {
    return (this.dbS.prepare('SELECT message_id FROM peer_outbox ORDER BY seq').all() as Array<{ message_id: string }>).map(
      (r) => store.getOutbox(this.dbS, r.message_id) as store.PeerOutboxRow,
    );
  }

  /** The mailbox rows R stored, oldest first. */
  rMail(): Array<{ id: string; status: string; message: string }> {
    return this.dbR.prepare('SELECT id, status, body AS message FROM mailbox ORDER BY rowid').all() as never;
  }
}

let p: Pipeline | null = null;

async function pipeline(limits: Partial<StandInLimits> = {}): Promise<Pipeline> {
  const made = new Pipeline(limits);
  p = made;
  // A failing case prints what S and R logged: a message held mid-drain names its reason there.
  onTestFailed(() => {
    console.log(`S and R logged, oldest first:\n${made.logs.join('\n')}`);
  });
  await made.start();
  return made;
}

afterEach(async () => {
  await p?.stop();
  p = null;
});

/** Queue `n` messages while R is offline: the first is held after its call, the rest behind it. */
async function backlog(t: Pipeline, n: number): Promise<string[]> {
  t.relay.setOffline(t.r.towerId, true);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const result = await t.send(`message ${i}`);
    expect(result).toMatchObject({ outcome: 'held', where: 'this-tower', reason: 'tower-offline', ahead: i });
    ids.push((result as { messageId: string }).messageId);
  }
  expect(t.relayCalls()).toHaveLength(1);
  t.relay.setOffline(t.r.towerId, false);
  return ids;
}

// ===========================================================================
// A backlog, against each limit
// ===========================================================================

describe('a backlog of held mail', () => {
  it("drains in order against C's per-pair limit, none refused; this Tower's own cap holds it at 50", async () => {
    const t = await pipeline();
    const ids = await backlog(t, 50);
    expect(await t.send('one too many')).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: 'rate-limited' });

    // The first retry, 5 seconds on. C counts a pair's call whatever follows it (step 6), so
    // the call that found R offline took one of this minute's 30: 29 go, then a 429.
    await t.advance(5 * SECOND);
    let rows = t.outboxRows();
    expect(rows.filter((r) => r.state === 'accepted')).toHaveLength(29);
    expect(rows.filter((r) => r.state === 'held')[0]).toMatchObject({ lastReason: 'rate-limited', nextAttemptAt: T0 + MINUTE });
    expect(t.relay.calls.filter((c) => c.status === 429)).toHaveLength(1);

    // The next minute, after C's retryAfterSec: the rest.
    await t.advance(T0 + MINUTE - t.clock.now);
    rows = t.outboxRows();
    expect(rows.map((r) => r.state)).toEqual(Array.from({ length: 50 }, () => 'accepted'));
    expect(t.forwardedOrder()).toEqual(ids);
    expect(t.rMail().map((m) => m.message)).toEqual(ids.map((_, i) => `message ${i}`));
    expect(t.relay.inFlight(t.s.towerId, t.r.towerId).max).toBe(1);
  }, TEST_TIMEOUT);

  it("drains in order against R's own limit with C's raised, none refused", async () => {
    const t = await pipeline({ messagesPerPairPerMinute: 1000, messagesPerTowerPerMinute: 1000 });
    const ids = await backlog(t, 50);
    await t.advance(5 * SECOND);
    let rows = t.outboxRows();
    expect(rows.filter((r) => r.state === 'accepted')).toHaveLength(30);
    // C passes R's answer through as it came; its own log names no reason for it.
    const refusal = t.relay.calls.find(
      (c) => c.answer === 'receiver' && c.forward?.answer?.body.toString('utf8').includes('"rate-limited"') === true,
    );
    expect(refusal).toMatchObject({ status: 200, outcome: 'refused' });
    expect(JSON.parse(refusal!.forward!.answer!.body.toString('utf8'))).toMatchObject({ reason: 'rate-limited', retryAfterSec: 55 });
    expect(rows.find((r) => r.state === 'held')).toMatchObject({ lastReason: 'rate-limited', nextAttemptAt: T0 + MINUTE });
    await t.advance(T0 + MINUTE - t.clock.now);
    rows = t.outboxRows();
    expect(rows.every((r) => r.state === 'accepted')).toBe(true);
    expect(t.forwardedOrder()).toEqual(ids);
    expect(t.rMail()).toHaveLength(50);
  }, TEST_TIMEOUT);

  it("C's ceiling on every call from a Tower is a 429 like any other: held mail waits it out", async () => {
    // The listing and the first (offline) call count as well: two of six.
    const t = await pipeline({ peerRoutesPerTowerPerMinute: 6 });
    const ids = await backlog(t, 6);
    await t.advance(5 * SECOND);
    expect(t.outboxRows().map((r) => r.state)).toEqual(['accepted', 'accepted', 'accepted', 'accepted', 'held', 'held']);
    expect(t.outboxRows()[4]).toMatchObject({ lastReason: 'rate-limited' });
    await t.advance(T0 + MINUTE - t.clock.now);
    expect(t.outboxRows().every((r) => r.state === 'accepted')).toBe(true);
    expect(t.forwardedOrder()).toEqual(ids);
  }, TEST_TIMEOUT);
});

// ===========================================================================
// A fresh send refused for rate
// ===========================================================================

describe('a fresh send refused for rate', () => {
  it('by C: it ends refused, and the next minute sends again', async () => {
    const t = await pipeline({ messagesPerPairPerMinute: 3 });
    for (let i = 0; i < 3; i++) expect(await t.send()).toMatchObject({ outcome: 'delivered' });
    const refused = await t.send();
    expect(refused).toMatchObject({ outcome: 'refused', by: 'cloud', reason: 'rate-limited', retryAfterSec: 60 });
    expect(store.getOutbox(t.dbS, (refused as { messageId: string }).messageId)).toMatchObject({ state: 'refused', lastReason: 'rate-limited' });
    await t.advance(MINUTE);
    expect(await t.send()).toMatchObject({ outcome: 'delivered' });
    expect(t.rMail()).toHaveLength(4);
  });

  it('by R: it ends refused, with R\'s retryAfterSec', async () => {
    const t = await pipeline({ messagesPerPairPerMinute: 1000 });
    t.rLimits = { ...t.rLimits, acceptedPerPeerPerMinute: 3 };
    for (let i = 0; i < 3; i++) await t.send();
    await t.advance(20 * SECOND);
    expect(await t.send()).toMatchObject({ outcome: 'refused', by: 'peer', reason: 'rate-limited', retryAfterSec: 40 });
    expect(t.outboxRows().map((r) => r.state)).toEqual(['accepted', 'accepted', 'accepted', 'refused']);
  });

  it("by C's ceiling: refused too", async () => {
    const t = await pipeline({ peerRoutesPerTowerPerMinute: 3 });
    // The listing, then two sends; the third call is over the ceiling.
    expect(await t.send()).toMatchObject({ outcome: 'delivered' });
    expect(await t.send()).toMatchObject({ outcome: 'delivered' });
    expect(await t.send()).toMatchObject({ outcome: 'refused', by: 'cloud', reason: 'rate-limited' });
  });
});

// ===========================================================================
// Order, and one in flight
// ===========================================================================

describe('one relay call in flight per peer', () => {
  it('twenty sends at once go in acceptance order, never two in flight', async () => {
    const t = await pipeline();
    // C holds each answer a little, so calls S let overlap would be seen together.
    t.relay.injectFault({ kind: 'answer-delay', ms: 15 });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => t.send(`at once ${i}`)));
    expect(results.every((r) => r.outcome === 'delivered')).toBe(true);
    const order = t.outboxRows().map((r) => r.messageId);
    expect(t.relayCalls()).toEqual(order);
    expect(t.relay.inFlight(t.s.towerId, t.r.towerId).max).toBe(1);
    expect(results.map((r) => (r as { messageId: string }).messageId).sort()).toEqual([...order].sort());
  }, TEST_TIMEOUT);
});

// ===========================================================================
// A lost answer
// ===========================================================================

describe('an answer lost after R accepted', () => {
  it('the message is held here; the retry is told duplicate: true and resolves it as delivered, stored once at R', async () => {
    const t = await pipeline();
    t.relay.injectFault({ kind: 'answer-late' }, 1);
    const first = await t.send();
    expect(first).toMatchObject({ outcome: 'held', where: 'this-tower', reason: 'no-answer' });
    const id = (first as { messageId: string }).messageId;
    expect(t.rMail()).toMatchObject([{ status: 'delivered' }]);

    await t.advance(5 * SECOND);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'accepted', lastOutcome: 'delivered', attempts: 2 });
    const retried = t.relay.calls.filter((c) => c.route === 'relay');
    expect(retried.map((c) => [c.requestId, c.status])).toEqual([
      [id, 504],
      [id, 200],
    ]);
    expect(JSON.parse(retried[1].forward!.answer!.body.toString('utf8'))).toMatchObject({ outcome: 'delivered', duplicate: true });
    expect(t.rMail()).toHaveLength(1);
  });

  it('a message held at R and then lost is the same: the duplicate reports it still held', async () => {
    const t = await pipeline();
    t.rDelivers = false;
    t.relay.injectFault({ kind: 'answer-late' }, 1);
    const first = await t.send();
    await t.advance(5 * SECOND);
    expect(store.getOutbox(t.dbS, (first as { messageId: string }).messageId)).toMatchObject({ state: 'accepted', lastOutcome: 'held' });
    expect(t.rMail()).toMatchObject([{ status: 'held' }]);
  });
});

// ===========================================================================
// A kept-alive connection closed under a call (#2188)
// ===========================================================================

describe('a kept-alive connection closed under a call (#2188)', () => {
  /**
   * One message delivered, then a few turns of the event loop: fetch puts its connection back in
   * its pool, and S's next call goes out on it. Each test checks the stand-in saw that call come on
   * a reused connection, so a slip here fails loudly rather than testing nothing.
   */
  async function keptAlive(t: Pipeline): Promise<void> {
    expect(await t.send('warm-up')).toMatchObject({ outcome: 'delivered' });
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  }

  /** The relay calls C saw for one request id: how each ended, and on what connection. */
  function callsFor(t: Pipeline, requestId: string): Array<{ answer: string; status: number; reused: boolean }> {
    return t.relay.calls
      .filter((c) => c.route === 'relay' && c.requestId === requestId)
      .map((c) => ({ answer: c.answer, status: c.status, reused: c.reusedConnection }));
  }

  const madeAgain = (t: Pipeline) => t.logs.filter((line) => line.includes('made again at once'));

  /** S's record of the relay calls for one id, oldest first: each call's outcome, reason, and whether it was counted. */
  function recordedFor(t: Pipeline, id: string): Array<[string, string | null, number]> {
    return store
      .listRecords(t.dbS)
      .reverse()
      .filter((r) => r.messageId === id || (r.aggregate && r.reason === 'rate-limited'))
      .map((r) => [r.outcome, r.reason, r.count]);
  }

  it.each(['reset', 'close'] as const)('closed (%s) just as the call arrives: made again at once and delivered, never held', async (how) => {
    const t = await pipeline();
    await keptAlive(t);
    t.relay.injectFault({ kind: 'drop-connection', how }, 1);
    const result = await t.send('after the idle close');
    expect(result).toMatchObject({ outcome: 'delivered' });
    const id = (result as { messageId: string }).messageId;
    expect(callsFor(t, id)).toEqual([
      { answer: 'dropped', status: 0, reused: true },
      { answer: 'receiver', status: 200, reused: expect.any(Boolean) },
    ]);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'accepted', lastOutcome: 'delivered', attempts: 1 });
    expect(t.rMail().map((m) => m.message)).toEqual(['warm-up', 'after the idle close']);
    expect(madeAgain(t)).toEqual([
      expect.stringMatching(
        /^S INFO Peer: POST \/api\/peer\/relay: a kept-alive connection was dropped under the call before any answer \((ECONNRESET|UND_ERR_SOCKET)\); made again at once on (a new|another kept-alive) connection, which answered HTTP 200$/,
      ),
    ]);
    expect(t.logs.filter((line) => line.includes('is held here'))).toEqual([]);
    expect(recordedFor(t, id)).toEqual([
      ['unavailable', 'connection-dropped', 1],
      ['delivered', null, 1],
    ]);
  });

  it('closed again under the repeat: one repeat only, then the normal hold; the back-off sends it with the same id', async () => {
    const t = await pipeline();
    await keptAlive(t);
    t.relay.injectFault({ kind: 'drop-connection', on: 'any' }, 2);
    const result = await t.send('dropped twice');
    expect(result).toMatchObject({ outcome: 'held', where: 'this-tower', reason: 'cloud-unreachable' });
    const id = (result as { messageId: string }).messageId;
    expect(callsFor(t, id)).toEqual([
      { answer: 'dropped', status: 0, reused: true },
      { answer: 'dropped', status: 0, reused: expect.any(Boolean) },
    ]);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'held', lastReason: 'cloud-unreachable', nextAttemptAt: t.clock.now + 5 * SECOND });
    expect(madeAgain(t)).toEqual([expect.stringMatching(/, which failed too \((ECONNRESET|UND_ERR_SOCKET)\)$/)]);

    await t.advance(5 * SECOND);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'accepted', lastOutcome: 'delivered' });
    expect(callsFor(t, id).map((c) => c.answer)).toEqual(['dropped', 'dropped', 'receiver']);
    expect(t.rMail().map((m) => m.message)).toEqual(['warm-up', 'dropped twice']);
    expect(recordedFor(t, id)).toEqual([
      ['unavailable', 'connection-dropped', 1],
      ['unavailable', 'cloud-unreachable', 1],
      ['delivered', null, 1],
    ]);
  });

  it('R took the first call before its connection closed: the repeat is told duplicate: true, and the message is delivered once, not held', async () => {
    const t = await pipeline();
    await keptAlive(t);
    t.relay.injectFault({ kind: 'drop-connection', taken: true }, 1);
    const result = await t.send('taken before the close');
    expect(result).toMatchObject({ outcome: 'delivered' });
    const id = (result as { messageId: string }).messageId;
    expect(callsFor(t, id)).toEqual([
      { answer: 'dropped', status: 0, reused: true },
      { answer: 'receiver', status: 200, reused: expect.any(Boolean) },
    ]);
    const [first, repeat] = t.relay.calls.filter((c) => c.route === 'relay' && c.requestId === id);
    expect(JSON.parse(first.forward!.answer!.body.toString('utf8'))).toEqual({ v: 1, outcome: 'delivered' });
    expect(JSON.parse(repeat.forward!.answer!.body.toString('utf8'))).toMatchObject({ outcome: 'delivered', duplicate: true });
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'accepted', lastOutcome: 'delivered' });
    expect(t.rMail().map((m) => m.message)).toEqual(['warm-up', 'taken before the close']);
    expect(recordedFor(t, id)).toEqual([
      ['unavailable', 'connection-dropped', 1],
      ['delivered', null, 1],
    ]);
  });

  it("the repeat is C's 429, as C counted the first call too: held, not refused, and sent after retryAfterSec with the same id", async () => {
    // The warm-up and the first call are this minute's two; the repeat is over C's per-pair limit.
    const t = await pipeline({ messagesPerPairPerMinute: 2 });
    await keptAlive(t);
    t.relay.injectFault({ kind: 'drop-connection', taken: true }, 1);
    const result = await t.send('counted twice');
    expect(result).toMatchObject({ outcome: 'held', where: 'this-tower', reason: 'rate-limited' });
    const id = (result as { messageId: string }).messageId;
    expect(callsFor(t, id).map((c) => [c.answer, c.status])).toEqual([
      ['dropped', 0],
      ['cloud', 429],
    ]);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'held', lastReason: 'rate-limited', nextAttemptAt: T0 + MINUTE });
    expect(t.rMail().map((m) => m.message)).toEqual(['warm-up', 'counted twice']);
    expect(madeAgain(t)).toHaveLength(1);

    await t.advance(T0 + MINUTE - t.clock.now);
    expect(store.getOutbox(t.dbS, id)).toMatchObject({ state: 'accepted', lastOutcome: 'delivered' });
    const calls = t.relay.calls.filter((c) => c.route === 'relay' && c.requestId === id);
    expect(calls.map((c) => c.answer)).toEqual(['dropped', 'cloud', 'receiver']);
    expect(JSON.parse(calls[2].forward!.answer!.body.toString('utf8'))).toMatchObject({ outcome: 'delivered', duplicate: true });
    expect(t.rMail()).toHaveLength(2);
    expect(madeAgain(t)).toHaveLength(1);
    // The dropped call its own row; the repeat's 429 counted against the peer, not a row of its own.
    expect(recordedFor(t, id)).toEqual([
      ['unavailable', 'connection-dropped', 1],
      ['refused', 'rate-limited', 1],
      ['delivered', null, 1],
    ]);
  });

  it('a query R answered before its connection closed: R answers the repeat too and stores nothing; S records two calls and acts on one answer', async () => {
    const t = await pipeline();
    await keptAlive(t);
    t.relay.injectFault({ kind: 'drop-connection', taken: true }, 1);
    expect(await t.sender.show('devvm')).toMatchObject({ outcome: 'answered', addresses: [{ address: 'afx://devvm/codev:architect:main' }] });
    const queries = t.relay.calls.filter((c) => c.route === 'relay' && c.kind === 'query');
    expect(queries.map((c) => c.answer)).toEqual(['dropped', 'receiver']);
    expect(queries[1].requestId).toBe(queries[0].requestId);
    expect(queries.map((c) => JSON.parse(c.forward!.answer!.body.toString('utf8')).outcome)).toEqual(['answered', 'answered']);
    const recorded = store.listRecords(t.dbS).reverse().filter((r) => r.kind === 'query');
    expect(recorded.map((r) => [r.outcome, r.reason, r.messageId, r.queryWhat, r.answerSize])).toEqual([
      ['unavailable', 'connection-dropped', queries[0].requestId, 'addresses', null],
      ['answered', null, queries[0].requestId, 'addresses', expect.any(Number)],
    ]);
    expect(t.rMail().map((m) => m.message)).toEqual(['warm-up']);
  });
});

// ===========================================================================
// A restart
// ===========================================================================

describe('a restart', () => {
  it("resumes S's queue from its rows, in order, one at a time", async () => {
    const t = await pipeline();
    const ids = await backlog(t, 4);
    // S's Tower stops before the first retry, and starts again over the same database.
    t.restartOutbox();
    t.outbox.start();
    await t.advance(5 * SECOND);
    expect(t.outboxRows().map((r) => r.state)).toEqual(['accepted', 'accepted', 'accepted', 'accepted']);
    expect(t.forwardedOrder()).toEqual(ids);
    expect(t.relay.inFlight(t.s.towerId, t.r.towerId).max).toBe(1);
  });
});

// ===========================================================================
// Stored and held, but not taken by the outbox
// ===========================================================================

describe('a message the outbox could not take', () => {
  /** The send's error, which must be the held-on-fault one. */
  async function heldOnFault(t: Pipeline): Promise<PeerSendHeldOnFaultError> {
    const err = await t.send().then(
      (result) => {
        throw new Error(`the send answered ${JSON.stringify(result)}`);
      },
      (error: unknown) => error,
    );
    expect(err).toBeInstanceOf(PeerSendHeldOnFaultError);
    return err as PeerSendHeldOnFaultError;
  }

  it('the outbox has stopped: the sender is told it is stored and held, not to send it again; it goes once the outbox runs', async () => {
    const t = await pipeline();
    t.outbox.stop();
    const err = await heldOnFault(t);
    const [row] = t.outboxRows();
    expect(err.messageId).toBe(row.messageId);
    expect(err.message).toBe(
      `Message stored and held on this Tower — message id ${row.messageId} — but not sent to devvm now: this Tower is stopping. ` +
        'It is sent when that clears. Do not send it again. See or dismiss it with: afx inbox',
    );
    expect(err.message).toBe(heldOnFaultMessage(row.messageId, 'devvm', true));
    expect(row.state).toBe('held');
    expect(t.logs).toContain(`S ERROR Peer: message ${row.messageId} for devvm is stored and held; the outbox could not take it (stopped)`);

    t.restartOutbox();
    t.outbox.start();
    await t.advance(0);
    expect(t.outboxRows().map((r) => r.state)).toEqual(['accepted']);
    expect(t.rMail()).toHaveLength(1);
  });

  it("its attempt failed in this Tower: the same words, the fault left to Tower's log; it goes once, on the next look", async () => {
    const t = await pipeline();
    vi.spyOn(t.client, 'relay').mockRejectedValueOnce(new TypeError('the cloud client could not be built'));
    const err = await heldOnFault(t);
    const [row] = t.outboxRows();
    expect(err.message).toBe(heldOnFaultMessage(row.messageId, 'devvm', false));
    expect(err.message).toContain("but not sent to devvm now: a fault in this Tower, named in Tower's log.");
    expect(row.state).toBe('held');
    expect(t.logs).toContain(`S ERROR Peer: message ${row.messageId} for devvm is stored and held; the outbox could not take it (TypeError)`);
    expect(t.relayCalls()).toEqual([]);

    // The queue looks again at the cap (2 minutes).
    await t.advance(2 * 60 * SECOND);
    expect(t.outboxRows().map((r) => r.state)).toEqual(['accepted']);
    expect(t.relayCalls()).toEqual([row.messageId]);
    expect(t.rMail()).toHaveLength(1);
  });
});

// ===========================================================================
// Not registered
// ===========================================================================

describe('not registered (C12)', () => {
  it('a registration marked deregistered: refused here, and no call is made', async () => {
    const t = await pipeline();
    t.registration = { ...t.registration, deregistered: true };
    expect(await t.send()).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: 'not-registered' });
    expect(t.relay.calls.filter((c) => c.route === 'relay' || c.route === 'listing')).toEqual([]);
  });

  it("a key C rejects with 401: refused the same way, as C's answer", async () => {
    const t = await pipeline();
    expect(await t.send()).toMatchObject({ outcome: 'delivered' });
    t.relay.rotateKey(t.s.towerId);
    const result = await t.send();
    expect(result).toMatchObject({ outcome: 'refused', by: 'cloud', reason: 'not-registered' });
    expect((result as { message: string }).message).toMatch(/afx tower connect --reauth/);
    expect(store.getOutbox(t.dbS, (result as { messageId: string }).messageId)).toMatchObject({ state: 'refused', lastReason: 'unauthenticated' });
  });
});

// ===========================================================================
// What stays on each side
// ===========================================================================

describe('what each side records', () => {
  it("S records each relay call, R records what it accepted; neither holds the body in its record, and nothing reaches R's local listener", async () => {
    const t = await pipeline();
    t.relay.injectFault({ kind: 'answer-late' }, 1);
    await t.send('the body stays in the mailbox only');
    await t.advance(5 * SECOND);
    const sent = store.listRecords(t.dbS).reverse();
    expect(sent.map((r) => [r.direction, r.outcome, r.reason])).toEqual([
      ['outbound', 'unavailable', 'no-answer'],
      ['outbound', 'delivered', null],
    ]);
    expect(sent[0]).toMatchObject({ peerSlug: 'devvm', toAddress: 'afx://devvm/codev:architect', fromAddress: 'codev:architect:main' });
    const received = store.listRecords(t.dbR);
    expect(received.length).toBeGreaterThan(0);
    expect(JSON.stringify([sent, received])).not.toContain('the body stays');
    expect(t.localRequests).toEqual([]);
  });
});
