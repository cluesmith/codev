/**
 * Issue #2105, the sending Tower: writing to another Tower's Machine Manager, and the Machine
 * Manager writing to other Towers. The real {@link Sender} over the real {@link Outbox}, on an
 * in-memory global database, with the cloud scripted as the bytes and status it would send, so
 * the answer a send is told is the one the outbox resolved its row with:
 *
 * - an architect, the Machine Manager, and a sender with no agent identity reach the queue with
 *   the payload naming the Machine Manager as `{ kind: 'machine-manager' }`;
 * - the Machine Manager writes to architects and Machine Managers there, never to a builder
 *   (`address`); a builder never writes to a Machine Manager there (`builder-rule`);
 * - the receiving Tower's answers in words: `no-grant` and `no-such-agent` name the Machine
 *   Manager; a current Tower's held and refused answers are read as they are, never as too old;
 * - an answer only an older Tower gives (`not-addressable` to a Machine Manager `to`, `malformed`
 *   with one as `to` or `from`) refuses the send `peer-too-old`, by the peer, everywhere;
 * - the Machine Manager's mail waiting here is no workspace's;
 * - `afx peer show`: the Machine Manager in the answer, and an answer without it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import type { AgentAddress, PeerListingTower } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { classifyRelayAnswer, type ClassifiedAnswer } from '../peer/contract.js';
import type { RelayCall, RelayRequest } from '../peer/cloud-client.js';
import { Outbox, tooOldAnswer, type LateEnd } from '../peer/outbox.js';
import type { OwnRegistration, PeerNameResolution } from '../peer/peer-list.js';
import {
  builderToMachineManagerMessage,
  lateEndNotice,
  machineManagerToBuilderMessage,
  peerTooOldMessage,
  Sender,
  type PeerSender,
  type PeerSendRequest,
} from '../peer/sender.js';
import * as store from '../peer/store.js';
import { countWaitingForPeer, heldOutboxForMachineManager, heldOutboxForWorkspace } from '../peer/surfaces.js';
import { setSwitch } from '../peer/switch.js';
import { ManualClock } from './helpers/peer-cloud-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 18, 9, 0, 0, 0);
const SELF = '01JMBP000000000000000000AA';
const DEVVM = '01JDEVVM0000000000000000AA';
const WS = '/work/codev';
/** What the send route gives a sender in no workspace, the Machine Manager's included. */
const UNKNOWN = 'unknown';

const utf8 = (text: string) => new TextEncoder().encode(text);

/** An answer as the wire carries it: R's (200), or C's. */
function answer(status: number, body: Record<string, unknown>): ClassifiedAnswer {
  return classifyRelayAnswer(
    { answered: true, status, contentType: 'application/json', outcomeHeader: body.outcome as string, body: utf8(JSON.stringify({ v: 1, ...body })) },
    { kind: 'message', relayStated: true },
  );
}
const fromR = (body: Record<string, unknown>) => answer(200, body);

const devvm: PeerListingTower = { towerId: DEVVM, slug: 'devvm', online: true, protocols: [1], remoteMessaging: 'on' };

const ARCHITECT: PeerSender = {
  workspacePath: WS,
  agent: 'architect:main',
  address: { workspace: 'codev', kind: 'architect', name: 'main' },
  isBuilder: false,
};
const MACHINE_MANAGER: PeerSender = {
  workspacePath: UNKNOWN,
  agent: 'manager',
  address: { kind: 'machine-manager' },
  isBuilder: false,
  isMachineManager: true,
};
const BUILDER: PeerSender = {
  workspacePath: WS,
  agent: 'builder-spir-42',
  address: { workspace: 'codev', kind: 'id', name: 'builder-spir-42' },
  isBuilder: true,
};
/** A cron task, or a page relaying the owner: no agent identity. */
const NO_IDENTITY: PeerSender = { workspacePath: UNKNOWN, agent: null, address: null, isBuilder: false };

const TO_MANAGER: AgentAddress = { tower: 'devvm', kind: 'machine-manager' };
const TO_FRONT_DOOR: AgentAddress = { tower: 'devvm', workspace: 'codev', kind: 'architect' };
const TO_ARCHITECT: AgentAddress = { tower: 'devvm', workspace: 'codev', kind: 'architect', name: 'local' };
const TO_BUILDER: AgentAddress = { tower: 'devvm', workspace: 'codev', kind: 'id', name: 'builder-spir-7' };

class Fixture {
  readonly db = new Database(':memory:');
  readonly clock = new ManualClock(T0);
  readonly registration: OwnRegistration = { serverUrl: 'https://cloud.example', towerId: SELF, towerName: 'mbp', deregistered: false };
  readonly resolved: string[] = [];
  readonly calls: RelayRequest[] = [];
  /** The answers the next relay calls get, in order; with none left, delivered. */
  readonly script: ClassifiedAnswer[] = [];
  readonly endedLater: Array<{ row: store.PeerOutboxRow; end: LateEnd }> = [];
  /** What a query (`afx peer show`) is answered with. */
  query: () => RelayCall = () => {
    throw new Error('no query is expected');
  };
  readonly outbox: Outbox;
  readonly sender: Sender;

  constructor() {
    this.db.exec(GLOBAL_SCHEMA);
    setSwitch(this.db, 'on', T0 - DAY);
    this.outbox = new Outbox({
      db: () => this.db,
      now: () => this.clock.now,
      timers: this.clock.timers,
      client: { relay: async (request) => this.relay(request) },
      list: {
        relay: () => ({ state: 'available', why: null }),
        noteNoRelay: () => {},
        refresh: async () => ({ fresh: false, problem: 'recent', retryAfterSec: null, listing: { refreshedAt: null, relayProtocols: [1], limits: null, towers: [] } }),
      },
      registration: () => this.registration,
      onEndedLater: (row, end) => this.endedLater.push({ row, end }),
      log: () => {},
    });
    this.sender = new Sender({
      db: () => this.db,
      now: () => this.clock.now,
      registration: () => this.registration,
      list: {
        relay: () => ({ state: 'available', why: null }),
        resolve: async (name): Promise<PeerNameResolution> => {
          this.resolved.push(name);
          if (name === 'devvm') return { ok: true, tower: devvm, fresh: true };
          return { ok: false, reason: 'unknown-tower', message: `No Tower named '${name}' is in this Tower's peer list.`, currentName: null };
        },
      },
      outbox: this.outbox,
      // A send makes no relay call of its own (the outbox does); a query does.
      client: { relay: async () => this.query() },
      limits: () => ({ waitingPerPeer: 50 }),
      log: () => {},
    });
  }

  private relay(request: RelayRequest): RelayCall {
    this.calls.push(request);
    return { called: true, answer: this.script.shift() ?? fromR({ outcome: 'delivered' }) };
  }

  send(from: PeerSender, to: AgentAddress, body = 'How loaded is devvm?') {
    const request: PeerSendRequest = { to, body, options: { raw: false, interrupt: false, noEnter: false, delay: false }, from };
    return this.sender.send(request);
  }

  /** The payload of the only relay call, as R reads it. */
  payload(index = 0): Record<string, unknown> {
    return JSON.parse(Buffer.from(this.calls[index].payload).toString('utf8')) as Record<string, unknown>;
  }

  rows(): store.PeerOutboxRow[] {
    return (this.db.prepare('SELECT message_id FROM peer_outbox ORDER BY seq').all() as Array<{ message_id: string }>).map(
      (r) => store.getOutbox(this.db, r.message_id)!,
    );
  }

  records(): store.PeerRecordRow[] {
    return store.listRecords(this.db).reverse();
  }
}

let f: Fixture;
beforeEach(() => {
  f = new Fixture();
});
afterEach(async () => {
  await f.outbox.settled();
  f.outbox.stop();
  f.db.close();
});

// ===========================================================================
// Who may write to another Tower's Machine Manager, and the Machine Manager as sender
// ===========================================================================

describe('to another Tower\'s Machine Manager, and from this Tower\'s', () => {
  it('an architect reaches afx://devvm/manager: the payload names the Machine Manager, the row and the record write it in full', async () => {
    const result = await f.send(ARCHITECT, TO_MANAGER);
    expect(result).toMatchObject({ outcome: 'delivered', peer: { towerId: DEVVM, name: 'devvm' } });
    expect(f.calls).toHaveLength(1);
    expect(f.payload()).toEqual({ sentAt: T0, to: { kind: 'machine-manager' }, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: 'How loaded is devvm?' });
    expect(f.rows()).toEqual([
      expect.objectContaining({ toAddress: 'afx://devvm/manager', fromAddress: 'codev:architect:main', fromWorkspacePath: WS, fromAgent: 'architect:main', state: 'accepted' }),
    ]);
    expect(f.records()).toEqual([expect.objectContaining({ direction: 'outbound', toAddress: 'afx://devvm/manager', fromAddress: 'codev:architect:main', outcome: 'delivered' })]);
  });

  it.each([
    ['its Machine Manager', TO_MANAGER, { kind: 'machine-manager' }, 'afx://devvm/manager'],
    ['a front door', TO_FRONT_DOOR, { workspace: 'codev', kind: 'architect' }, 'afx://devvm/codev:architect'],
    ['a named architect', TO_ARCHITECT, { workspace: 'codev', kind: 'architect', name: 'local' }, 'afx://devvm/codev:architect:local'],
  ])('the Machine Manager writes to %s there as itself, and its row is told apart by its sender', async (_name, to, wireTo, toText) => {
    expect(await f.send(MACHINE_MANAGER, to)).toMatchObject({ outcome: 'delivered' });
    expect(f.payload()).toEqual({ sentAt: T0, to: wireTo, from: { kind: 'machine-manager' }, body: 'How loaded is devvm?' });
    const [row] = f.rows();
    expect(row).toMatchObject({ toAddress: toText, fromAddress: 'manager', fromAgent: 'manager', fromWorkspacePath: UNKNOWN });
    expect(store.isMachineManagerOutboxRow(row)).toBe(true);
  });

  it('the Machine Manager may not write to a builder there: refused `address` before any lookup, nothing stored or recorded', async () => {
    const result = await f.send(MACHINE_MANAGER, TO_BUILDER);
    expect(result).toEqual({
      outcome: 'refused',
      by: 'this-tower',
      reason: 'address',
      message: machineManagerToBuilderMessage('afx://devvm/codev:architect'),
      detail: null,
      retryAfterSec: null,
      messageId: null,
      peer: null,
    });
    expect(machineManagerToBuilderMessage('afx://devvm/codev:architect')).toBe(
      'The Machine Manager writes to architects and Machine Managers on other Towers, not to builders there. ' +
        'Write to that workspace\'s architect, who can pass it on: afx send afx://devvm/codev:architect "…"',
    );
    expect(f.resolved).toEqual([]);
    expect(f.rows()).toEqual([]);
    expect(f.records()).toEqual([]);
  });

  it('a builder is refused `builder-rule`, told to ask its architect: no row, no relay call, the refusal recorded', async () => {
    const result = await f.send(BUILDER, TO_MANAGER);
    expect(result).toEqual({
      outcome: 'refused',
      by: 'this-tower',
      reason: 'builder-rule',
      message: 'A builder cannot write to the Machine Manager on devvm. Ask your architect to send it: afx send architect "…"',
      detail: null,
      retryAfterSec: null,
      messageId: null,
      peer: { towerId: DEVVM, name: 'devvm' },
    });
    expect(builderToMachineManagerMessage('devvm')).toBe(result.outcome === 'refused' ? result.message : '');
    expect(f.rows()).toEqual([]);
    expect(f.calls).toEqual([]);
    expect(f.records()).toEqual([
      expect.objectContaining({ direction: 'outbound', toAddress: 'afx://devvm/manager', fromAddress: 'codev:builder-spir-42', outcome: 'refused', reason: 'builder-rule' }),
    ]);
  });

  it('a builder still writes to a front door and a builder there, as before', async () => {
    expect(await f.send(BUILDER, TO_FRONT_DOOR)).toMatchObject({ outcome: 'delivered' });
    expect(await f.send(BUILDER, TO_BUILDER)).toMatchObject({ outcome: 'delivered' });
  });

  it('a sender with no agent identity is let through, and its payload states no sender', async () => {
    expect(await f.send(NO_IDENTITY, TO_MANAGER)).toMatchObject({ outcome: 'delivered' });
    expect(f.payload()).toMatchObject({ to: { kind: 'machine-manager' }, from: null });
    const [row] = f.rows();
    expect(row).toMatchObject({ fromAddress: null, fromAgent: null });
    expect(store.isMachineManagerOutboxRow(row)).toBe(false);
  });
});

// ===========================================================================
// The receiving Tower's answers, as the sender is told them
// ===========================================================================

describe('the receiving Tower\'s answers to mail for its Machine Manager', () => {
  it('no-grant names the grant that lets it in', async () => {
    f.script.push(fromR({ outcome: 'refused', reason: 'no-grant' }));
    expect(await f.send(ARCHITECT, TO_MANAGER)).toMatchObject({
      outcome: 'refused',
      by: 'peer',
      reason: 'no-grant',
      message: 'Refused by devvm: mbp has no grant there for its Machine Manager. On devvm: afx peer grant mbp manager',
    });
  });

  it('no-such-agent says it runs none or it is off, with the receiving Tower\'s own words beside it', async () => {
    f.script.push(fromR({ outcome: 'refused', reason: 'no-such-agent', detail: 'this Tower runs no Machine Manager' }));
    expect(await f.send(ARCHITECT, TO_MANAGER)).toMatchObject({
      outcome: 'refused',
      by: 'peer',
      reason: 'no-such-agent',
      message: 'Refused by devvm: its Machine Manager cannot take mail: it runs none, or it is off there.',
      detail: 'this Tower runs no Machine Manager',
    });
  });

  // Scenario 17, the sender's half: what a Tower of this version answers whatever state its
  // Machine Manager is in (spec-2105-receiver.test.ts pins those answers) is read as it is.
  it.each([
    ['stopped', fromR({ outcome: 'held', reason: 'no-live-pty', detail: 'The Machine Manager is stopped.' }), { outcome: 'held', where: 'recipient', reason: 'no-live-pty', detail: 'The Machine Manager is stopped.' }],
    ['starting', fromR({ outcome: 'held', reason: 'no-live-pty', detail: 'The Machine Manager is starting.' }), { outcome: 'held', where: 'recipient', reason: 'no-live-pty' }],
    ['busy', fromR({ outcome: 'held', reason: 'busy' }), { outcome: 'held', where: 'recipient', reason: 'busy', detail: null }],
    ['not signed in', fromR({ outcome: 'held', reason: 'no-profile', detail: 'not signed in' }), { outcome: 'held', where: 'recipient', reason: 'no-profile' }],
    ['held for release', fromR({ outcome: 'held', reason: 'held-for-release' }), { outcome: 'held', where: 'recipient', reason: 'held-for-release' }],
    ['off', fromR({ outcome: 'refused', reason: 'no-such-agent', detail: 'is off on this Tower' }), { outcome: 'refused', by: 'peer', reason: 'no-such-agent' }],
    ['absent', fromR({ outcome: 'refused', reason: 'no-such-agent', detail: 'this Tower runs no Machine Manager' }), { outcome: 'refused', by: 'peer', reason: 'no-such-agent' }],
  ])('a current Tower whose Machine Manager is %s: read as that answer, never as too old', async (_state, given, told) => {
    f.script.push(given);
    expect(await f.send(MACHINE_MANAGER, TO_MANAGER)).toMatchObject(told);
    const [row] = f.rows();
    expect(row.lastReason).toBe(told.reason);
    expect(f.records()[0].reason).toBe(told.reason);
  });
});

// ===========================================================================
// peer-too-old
// ===========================================================================

describe('an answer only a Tower too old to carry the Machine Manager\'s address gives: peer-too-old', () => {
  it.each([
    ['not-addressable to its Machine Manager (a Tower since Spec 2041)', ARCHITECT, TO_MANAGER, 'not-addressable'],
    ['malformed to its Machine Manager (older still)', ARCHITECT, TO_MANAGER, 'malformed'],
    ['malformed from this Tower\'s Machine Manager to an architect', MACHINE_MANAGER, TO_ARCHITECT, 'malformed'],
  ])('%s: refused by the peer, naming the Tower to update; nothing delivered or rerouted', async (_name, from, to, reason) => {
    f.script.push(fromR({ outcome: 'refused', reason, detail: 'its own words' }));
    const result = await f.send(from, to);
    expect(result).toMatchObject({ outcome: 'refused', by: 'peer', reason: 'peer-too-old', message: peerTooOldMessage('devvm') });
    expect(peerTooOldMessage('devvm')).toBe("devvm runs a Codev too old to carry the Machine Manager's address. Update Codev on devvm; nothing was delivered.");
    // One call, to the Tower named: nothing sent again or anywhere else.
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].toTowerId).toBe(DEVVM);
    expect(f.rows()).toEqual([expect.objectContaining({ state: 'refused', lastOutcome: 'refused', lastReason: 'peer-too-old' })]);
    expect(f.records()).toEqual([expect.objectContaining({ outcome: 'refused', reason: 'peer-too-old' })]);
  });

  it('a late refusal of mail held here says the same, in the notice its sender is told', async () => {
    // Held here earlier (its sender was told so and has gone), refused when it is sent.
    f.script.push(fromR({ outcome: 'refused', reason: 'not-addressable' }));
    store.insertOutbox(
      f.db,
      { messageId: '9b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c09', peerTowerId: DEVVM, toAddress: 'afx://devvm/manager', fromAddress: 'manager', payload: Buffer.from('{}'), sentAt: f.clock.now, fromWorkspacePath: UNKNOWN, fromAgent: 'manager' },
      f.clock.now,
    );
    f.outbox.wake();
    await f.outbox.settled();
    expect(f.endedLater).toHaveLength(1);
    const [{ row, end }] = f.endedLater;
    expect(end).toMatchObject({ state: 'refused', answer: { reason: 'peer-too-old', decidedBy: 'receiver' } });
    const notice = lateEndNotice(row, end, { own: 'mbp', peer: 'devvm' });
    expect(notice.split('\n')).toEqual([
      `Not delivered: the message from manager to afx://devvm/manager (id 9b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c09, sent ${new Date(row.sentAt).toISOString()}).`,
      peerTooOldMessage('devvm'),
      'It was held on this Tower until now, and is not sent again. Its text: afx inbox show 9b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c09',
    ]);
  });
});

describe('tooOldAnswer: which answers are read as a Tower too old', () => {
  const row = (toAddress: string, fromAddress: string | null) => ({ toAddress, fromAddress });
  const refusedByR = (reason: string) => fromR({ outcome: 'refused', reason });
  const MM_TO = row('afx://devvm/manager', 'codev:architect:main');
  const MM_FROM = row('afx://devvm/codev:architect', 'manager');
  const MM_BOTH = row('afx://devvm/manager', 'manager');
  const NONE = row('afx://devvm/codev:architect', 'codev:architect:main');

  it.each([
    ['Machine Manager to, not-addressable', MM_TO, refusedByR('not-addressable'), 'peer-too-old'],
    ['Machine Manager to, malformed', MM_TO, refusedByR('malformed'), 'peer-too-old'],
    ['Machine Manager from, malformed', MM_FROM, refusedByR('malformed'), 'peer-too-old'],
    ['both, not-addressable', MM_BOTH, refusedByR('not-addressable'), 'peer-too-old'],
    ['Machine Manager from, not-addressable to a workspace address: as it came', MM_FROM, refusedByR('not-addressable'), 'not-addressable'],
    ['no Machine Manager, malformed: as it came', NONE, refusedByR('malformed'), 'malformed'],
    ['no Machine Manager, not-addressable: as it came', NONE, refusedByR('not-addressable'), 'not-addressable'],
    ['Machine Manager to, no-such-agent', MM_TO, refusedByR('no-such-agent'), 'no-such-agent'],
    ['Machine Manager to, no-grant', MM_TO, refusedByR('no-grant'), 'no-grant'],
    ['Machine Manager to, held no-live-pty', MM_TO, fromR({ outcome: 'held', reason: 'no-live-pty' }), 'no-live-pty'],
    ['Machine Manager to, the cloud refusing malformed: the cloud\'s', MM_TO, answer(400, { outcome: 'refused', reason: 'malformed' }), 'malformed'],
  ])('%s', (_name, given, classified, reason) => {
    const read = tooOldAnswer(given, classified);
    expect(read.reason).toBe(reason);
    expect(read.decidedBy).toBe(classified.decidedBy);
    expect(read.outcome).toBe(classified.outcome);
    if (reason === classified.reason) expect(read).toBe(classified);
  });
});

// ===========================================================================
// The Machine Manager's mail waiting on this Tower
// ===========================================================================

describe("the Machine Manager's mail waiting here for a peer is no workspace's", () => {
  function held(messageId: string, fromWorkspacePath: string, fromAddress: string | null, fromAgent: string | null): void {
    store.insertOutbox(
      f.db,
      { messageId, peerTowerId: DEVVM, toAddress: 'afx://devvm/manager', fromAddress, payload: Buffer.from('{}'), sentAt: T0, fromWorkspacePath, fromAgent },
      T0,
    );
  }

  beforeEach(() => {
    held('a0000000-0000-4000-8000-000000000001', UNKNOWN, 'manager', 'manager');
    held('a0000000-0000-4000-8000-000000000002', UNKNOWN, null, null);
    held('a0000000-0000-4000-8000-000000000003', WS, 'codev:architect:main', 'architect:main');
    held('a0000000-0000-4000-8000-000000000004', UNKNOWN, 'manager', 'manager');
  });

  it('is listed apart, oldest first, and left out of every workspace\'s list and count', () => {
    expect(heldOutboxForMachineManager(f.db).map((r) => r.messageId)).toEqual(['a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000004']);
    expect(heldOutboxForWorkspace(f.db, UNKNOWN).map((r) => r.messageId)).toEqual(['a0000000-0000-4000-8000-000000000002']);
    expect(heldOutboxForWorkspace(f.db, WS).map((r) => r.messageId)).toEqual(['a0000000-0000-4000-8000-000000000003']);
    expect(countWaitingForPeer(f.db, UNKNOWN)).toBe(1);
    expect(countWaitingForPeer(f.db, WS)).toBe(1);
  });

  it('the count in SQL and the predicate agree, row for row', () => {
    const byPredicate = new Map<string, number>();
    for (const row of store.listHeldOutbox(f.db)) {
      if (store.isMachineManagerOutboxRow(row)) continue;
      byPredicate.set(row.fromWorkspacePath, (byPredicate.get(row.fromWorkspacePath) ?? 0) + 1);
    }
    const bySql = new Map(store.countHeldOutboxBySender(f.db).map(({ fromWorkspacePath, count }) => [fromWorkspacePath, count]));
    expect(bySql).toEqual(byPredicate);
  });
});

// ===========================================================================
// afx peer show: the Machine Manager in the answer
// ===========================================================================

describe('afx peer show reads the Machine Manager from the answer', () => {
  function answering(body: Record<string, unknown>): void {
    f.query = () => ({
      called: true,
      answer: classifyRelayAnswer(
        { answered: true, status: 200, contentType: 'application/json', outcomeHeader: 'answered', body: utf8(JSON.stringify({ v: 1, outcome: 'answered', ...body })) },
        { kind: 'query', expect: 'addresses', relayStated: true },
      ),
    });
  }
  const ARCH = { address: { workspace: 'codev', kind: 'architect', name: 'local' }, live: true };

  it('yes: its address is the last, with whether it is live', async () => {
    answering({ truncated: false, addresses: [ARCH], reads: [], manager: { reach: 'yes', live: false } });
    expect(await f.sender.show('devvm')).toEqual({
      outcome: 'answered',
      peer: { towerId: DEVVM, name: 'devvm' },
      addresses: [
        { address: 'afx://devvm/codev:architect:local', live: true },
        { address: 'afx://devvm/manager', live: false },
      ],
      truncated: false,
      reads: [],
      manager: { reach: 'yes', live: false },
    });
  });

  it('yes when the list was trimmed: still the last', async () => {
    answering({ truncated: true, addresses: [], reads: [], manager: { reach: 'yes', live: true } });
    expect(await f.sender.show('devvm')).toMatchObject({ addresses: [{ address: 'afx://devvm/manager', live: true }], truncated: true });
  });

  it.each([['no-grant'], ['no-such-agent']])('no, %s: not listed, the reason as the peer gave it', async (reason) => {
    answering({ truncated: false, addresses: [ARCH], reads: [], manager: { reach: 'no', reason } });
    expect(await f.sender.show('devvm')).toMatchObject({ addresses: [{ address: 'afx://devvm/codev:architect:local', live: true }], manager: { reach: 'no', reason } });
  });

  it('an answer without it is from a Tower too old to carry its address: peer-too-old, the rest unchanged', async () => {
    answering({ truncated: false, addresses: [ARCH], reads: ['machine'] });
    expect(await f.sender.show('devvm')).toEqual({
      outcome: 'answered',
      peer: { towerId: DEVVM, name: 'devvm' },
      addresses: [{ address: 'afx://devvm/codev:architect:local', live: true }],
      truncated: false,
      reads: ['machine'],
      manager: { reach: 'no', reason: 'peer-too-old' },
    });
  });
});
