/**
 * The sending Tower's checks (Spec 1967, plan phase 8, layer A; contract section 4, G14):
 * the first that applies is the answer and no call is made; then the message is persisted
 * with its exact payload and queued. A stand-in outbox records what is queued and answers
 * with a scripted first answer, so what is checked here is the sender's own part:
 *
 * - each check alone, and the order for each adjacent pair of checks;
 * - this Tower's own name is a local address, to which no check applies;
 * - not registered: `deregistered_at` refuses with no call, and a cloud's `401` the same way;
 * - the cap on waiting mail, counted in the same step as the insert;
 * - checks 1 to 4 read again after the name resolves;
 * - the persisted row and its payload; the first answer as the sender is told it;
 * - the record of each refusal.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { PEER_MAX_BODY_BYTES, type AgentAddress, type PeerCloudRelay, type PeerListingTower, type PeerReadResult, type PeerWireSenderAddress } from '@cluesmith/codev-types';
import { isRemoteAddress, parseAddress } from '@cluesmith/codev-sdk/address';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { formatRemoteMessage, remoteReplyRoute } from '../utils/message-format.js';
import { classifyRelayAnswer, readPageJson, SENDER_CHECK_ORDER, type ClassifiedAnswer, type QueryExpectation } from '../peer/contract.js';
import type { RelayCall, RelayRequest } from '../peer/cloud-client.js';
import { openCursor, pageRead, projectAgents, projectDecisions, projectMachine, projectQuota, type ReadProjection } from '../peer/reads.js';
import {
  agentsReport,
  decisionsReport,
  largeAgentsReport,
  largeDecisionsReport,
  machineStatus as machineStatusFixture,
  quotaReadings,
  RLO,
  SENTINEL,
  SINCE,
} from './helpers/peer-read-fixtures.js';
import type { FirstAnswer } from '../peer/outbox.js';
import type { OwnRegistration, PeerNameResolution } from '../peer/peer-list.js';
import { READ_MAX_PAGES, Sender, type PeerReadAskResult, type PeerSendRequest, type PeerSendResult } from '../peer/sender.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';

const T0 = Date.UTC(2026, 10, 21, 3, 34, 47, 452);
const SELF = '01JMBP000000000000000000AA';
const DEVVM = '01JDEVVM0000000000000000AA';
const WS = '/work/codev';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const utf8 = (text: string) => new TextEncoder().encode(text);

function fromR(body: Record<string, unknown>): ClassifiedAnswer {
  return classifyRelayAnswer(
    { answered: true, status: 200, contentType: 'application/json', outcomeHeader: body.outcome as string, body: utf8(JSON.stringify({ v: 1, ...body })) },
    { kind: 'message', relayStated: true },
  );
}

function fromC(status: number, body: Record<string, unknown>): ClassifiedAnswer {
  return classifyRelayAnswer(
    { answered: true, status, contentType: 'application/json', outcomeHeader: body.outcome as string, body: utf8(JSON.stringify({ v: 1, ...body })) },
    { kind: 'message', relayStated: true },
  );
}

const devvm: PeerListingTower = { towerId: DEVVM, slug: 'devvm', online: true, protocols: [1], remoteMessaging: 'on' };

class Fixture {
  readonly db = new Database(':memory:');
  now = T0;
  registration: OwnRegistration | null = { serverUrl: 'https://cloud.example', towerId: SELF, towerName: 'mbp', deregistered: false };
  relay: PeerCloudRelay = { state: 'available', why: null };
  waitingPerPeer = 50;
  /** Run while the name resolves, as the state might change while the listing is fetched. */
  duringResolve: (() => void) | null = null;
  readonly resolved: string[] = [];
  readonly queued: store.PeerOutboxRow[] = [];
  /** What the outbox tells the next send; by default, delivered. */
  first: (row: store.PeerOutboxRow) => FirstAnswer = () => ({ kind: 'resolved', state: 'accepted', answer: fromR({ outcome: 'delivered' }) });
  readonly logs: string[] = [];
  readonly sender: Sender;

  constructor() {
    this.db.exec(GLOBAL_SCHEMA);
    setSwitch(this.db, 'on', T0 - 1000);
    this.sender = new Sender({
      db: () => this.db,
      now: () => this.now,
      registration: () => this.registration,
      list: {
        relay: () => this.relay,
        resolve: async (name): Promise<PeerNameResolution> => {
          this.resolved.push(name);
          await new Promise((resolve) => setImmediate(resolve));
          this.duringResolve?.();
          if (name === 'devvm') return { ok: true, tower: devvm, fresh: true };
          if (name === 'mbp-old') return { ok: false, reason: 'self' };
          if (name === 'devbox') return { ok: false, reason: 'unknown-tower', message: "No Tower named 'devbox': it is now named 'devvm'.", currentName: 'devvm' };
          return { ok: false, reason: 'unknown-tower', message: `No Tower named '${name}' is in this Tower's peer list.`, currentName: null };
        },
      },
      outbox: {
        enqueue: async (row) => {
          this.queued.push(row);
          return this.first(row);
        },
      },
      client: {
        relay: async () => {
          throw new Error('a send makes no relay call of its own: the outbox does');
        },
      },
      limits: () => ({ waitingPerPeer: this.waitingPerPeer }),
      log: (level, message) => this.logs.push(`${level} ${message}`),
    });
  }

  /** A held row for `peer`, as earlier sends would have left. */
  hold(peer = DEVVM): void {
    store.insertOutbox(
      this.db,
      {
        messageId: randomUUID(),
        peerTowerId: peer,
        toAddress: 'afx://devvm/codev:architect',
        fromAddress: null,
        payload: Buffer.from('{}'),
        sentAt: this.now,
        fromWorkspacePath: WS,
        fromAgent: null,
      },
      this.now,
    );
  }

  records(): store.PeerRecordRow[] {
    return store.listRecords(this.db).reverse();
  }
}

/** A send from the main architect of `codev` to devvm's local architect, with no option set. */
function request(change: Partial<PeerSendRequest> & { toChange?: Partial<AgentAddress> } = {}): PeerSendRequest {
  const { toChange, ...rest } = change;
  return {
    to: { tower: 'devvm', workspace: 'codev', kind: 'architect', name: 'local', ...toChange } as AgentAddress,
    body: 'Please review PR 42.',
    options: { raw: false, interrupt: false, noEnter: false, delay: false },
    from: { workspacePath: WS, agent: 'architect:main', address: { workspace: 'codev', kind: 'architect', name: 'main' }, isBuilder: false },
    ...rest,
  };
}

let f: Fixture;

beforeEach(() => {
  f = new Fixture();
});

afterEach(() => {
  f.db.close();
});

// ===========================================================================
// The checks, each alone and in order
// ===========================================================================

type Check = (typeof SENDER_CHECK_ORDER)[number];

/** What makes each check apply, to the fixture and to the request. */
const VIOLATE: Record<Check, (req: PeerSendRequest) => PeerSendRequest> = {
  address: (req) => ({ ...req, to: { ...req.to, owner: 'sam' } }),
  'remote-off': (req) => {
    setSwitch(f.db, 'off', f.now);
    return req;
  },
  'not-connected': (req) => {
    f.registration = null;
    return req;
  },
  'not-registered': (req) => {
    if (f.registration !== null) f.registration = { ...f.registration, deregistered: true };
    return req;
  },
  'no-relay': (req) => {
    f.relay = { state: 'none', why: 'stated-none' };
    return req;
  },
  'option-not-allowed': (req) => ({ ...req, options: { ...req.options, interrupt: true } }),
  'too-large': (req) => ({ ...req, body: 'a'.repeat(PEER_MAX_BODY_BYTES + 1) }),
  'unknown-tower': (req) => ({ ...req, to: { ...req.to, tower: 'nowhere' } }),
  'builder-rule': (req) => ({ ...req, from: { ...req.from, agent: 'spir-1967', address: { workspace: 'codev', kind: 'id', name: 'spir-1967' }, isBuilder: true } }),
  'rate-limited': (req) => {
    for (let i = 0; i < f.waitingPerPeer; i++) f.hold();
    return req;
  },
};

describe("the sending Tower's checks (section 4, G14)", () => {
  it('the contract names ten checks, address first and the cap last', () => {
    expect(SENDER_CHECK_ORDER).toEqual([
      'address', 'remote-off', 'not-connected', 'not-registered', 'no-relay',
      'option-not-allowed', 'too-large', 'unknown-tower', 'builder-rule', 'rate-limited',
    ]);
  });

  it('with none applying, the message is persisted and queued', async () => {
    const result = await f.sender.send(request());
    expect(result).toMatchObject({ outcome: 'delivered', peer: { towerId: DEVVM, name: 'devvm' } });
    expect(f.queued).toHaveLength(1);
  });

  for (const check of SENDER_CHECK_ORDER) {
    it(`${check} alone: refused by this Tower with that reason, nothing persisted, no call`, async () => {
      const result = await f.sender.send(VIOLATE[check](request()));
      expect(result).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: check, messageId: null });
      expect((result as { message: string }).message.length).toBeGreaterThan(0);
      expect(f.queued).toEqual([]);
      expect(store.listHeldOutbox(f.db).length).toBe(check === 'rate-limited' ? f.waitingPerPeer : 0);
    });
  }

  for (let i = 0; i + 1 < SENDER_CHECK_ORDER.length; i++) {
    const [first, second] = [SENDER_CHECK_ORDER[i], SENDER_CHECK_ORDER[i + 1]];
    it(`${first} before ${second}`, async () => {
      // Applied later-check first, so a pair that cannot both hold (no registration, and
      // one marked deregistered) is left as the earlier check makes it.
      const req = VIOLATE[first](VIOLATE[second](request()));
      expect(await f.sender.send(req)).toMatchObject({ outcome: 'refused', reason: first });
    });
  }

  it('every check before the name is answered without asking the peer list', async () => {
    for (const check of SENDER_CHECK_ORDER.slice(0, 7)) {
      const g = f;
      f = new Fixture();
      g.db.close();
      await f.sender.send(VIOLATE[check](request()));
      expect(f.resolved, check).toEqual([]);
    }
  });

  it('a body that is not valid text is refused at the place of the size check', async () => {
    const lone = request({ body: 'half a pair: \uD83D' });
    expect(await f.sender.send(lone)).toMatchObject({ outcome: 'refused', reason: 'malformed' });
    const alsoUnknown = request({ body: 'half a pair: \uD83D', toChange: { tower: 'nowhere' } });
    expect(await f.sender.send(alsoUnknown)).toMatchObject({ reason: 'malformed' });
    expect(f.resolved).toEqual([]);
  });

  it('a body of exactly 48 KiB is sent; the size is counted as UTF-8 once normalised', async () => {
    expect(await f.sender.send(request({ body: 'a'.repeat(PEER_MAX_BODY_BYTES) }))).toMatchObject({ outcome: 'delivered', bytes: PEER_MAX_BODY_BYTES });
    const crlf = 'a\r\n'.repeat(PEER_MAX_BODY_BYTES / 2);
    expect(await f.sender.send(request({ body: crlf }))).toMatchObject({ outcome: 'delivered', bytes: PEER_MAX_BODY_BYTES });
    expect(await f.sender.send(request({ body: 'é'.repeat(PEER_MAX_BODY_BYTES / 2 + 1) }))).toMatchObject({ reason: 'too-large' });
  });

  it('each option is refused by name', async () => {
    const all = request({ options: { raw: true, interrupt: true, noEnter: true, delay: true } });
    expect(await f.sender.send(all)).toMatchObject({
      reason: 'option-not-allowed',
      message: '--raw, --interrupt, --no-enter, --delay cannot be used for a recipient on another Tower.',
    });
  });

  it('an unknown Tower is refused in the peer list\'s own words, naming its current name', async () => {
    expect(await f.sender.send(request({ toChange: { tower: 'devbox' } }))).toMatchObject({
      reason: 'unknown-tower',
      message: "No Tower named 'devbox': it is now named 'devvm'.",
    });
  });

  it('the walkthrough\'s remote-off message names this Tower and the command', async () => {
    setSwitch(f.db, 'off', f.now);
    expect(await f.sender.send(request())).toMatchObject({
      message: 'Remote messaging is off on this Tower (mbp). A human turns it on with: afx peer on',
    });
  });

  it('no relay says why: a plain-HTTP cloud, or one with none', async () => {
    f.relay = { state: 'none', why: 'insecure' };
    expect(((await f.sender.send(request())) as { message: string }).message).toMatch(/plain HTTP/);
    f.relay = { state: 'unknown', why: null };
    expect(await f.sender.send(request())).toMatchObject({ outcome: 'delivered' });
  });
});

// ===========================================================================
// The address as text
// ===========================================================================

describe('the address as text (check 0)', () => {
  it("this Tower's own name is a local address: none of the checks applies", async () => {
    setSwitch(f.db, 'off', f.now);
    f.relay = { state: 'none', why: 'stated-none' };
    const result = await f.sender.send(request({ toChange: { tower: 'mbp' }, options: { raw: true, interrupt: false, noEnter: false, delay: false } }));
    expect(result).toEqual({ outcome: 'local', address: { workspace: 'codev', kind: 'architect', name: 'local' } });
    expect(f.resolved).toEqual([]);
    expect(f.records()).toEqual([]);
  });

  it('a name the peer list knows as this Tower is local too', async () => {
    expect(await f.sender.send(request({ toChange: { tower: 'mbp-old' } }))).toEqual({
      outcome: 'local',
      address: { workspace: 'codev', kind: 'architect', name: 'local' },
    });
    expect(f.queued).toEqual([]);
  });

  it("an owner's Tower is refused as stage 1 refuses it, before this Tower's state, and not recorded", async () => {
    setSwitch(f.db, 'off', f.now);
    const result = await f.sender.send(request({ toChange: { owner: 'sam' } }));
    expect(result).toMatchObject({ outcome: 'refused', reason: 'address', message: expect.stringMatching(/not available in this version/) });
    expect(f.records()).toEqual([]);
  });

  it('an address that names no Tower is not a send to another Tower', async () => {
    await expect(f.sender.send(request({ toChange: { tower: undefined } }))).rejects.toThrow(/names its Tower/);
  });
});

// ===========================================================================
// Not registered (C12)
// ===========================================================================

describe('not registered (C12, #1871)', () => {
  it('a registration marked deregistered is refused with no call, telling the human how to register again', async () => {
    f.registration = { ...(f.registration as OwnRegistration), deregistered: true };
    const result = await f.sender.send(request());
    expect(result).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: 'not-registered' });
    expect((result as { message: string }).message).toMatch(/afx tower connect --reauth/);
    expect(f.queued).toEqual([]);
  });

  it("a key the cloud rejects with 401 refuses the same way, as the cloud's answer", async () => {
    f.first = () => ({ kind: 'resolved', state: 'refused', answer: fromC(401, { outcome: 'refused', reason: 'unauthenticated' }) });
    const result = await f.sender.send(request());
    expect(result).toMatchObject({ outcome: 'refused', by: 'cloud', reason: 'not-registered' });
    expect((result as { message: string }).message).toMatch(/afx tower connect --reauth/);
    expect((result as { messageId: string }).messageId).toMatch(UUID);
  });
});

// ===========================================================================
// The cap, and the state read again after the name
// ===========================================================================

describe('the cap on waiting mail, and the state after the name resolves', () => {
  it('one under the cap is queued; at the cap it is refused, and the refusal counted per minute', async () => {
    f.waitingPerPeer = 3;
    f.hold();
    f.hold();
    f.first = () => ({ kind: 'held', reason: 'tower-offline', answer: null, ahead: 2 });
    expect(await f.sender.send(request())).toMatchObject({ outcome: 'held', where: 'this-tower', ahead: 2 });
    expect(await f.sender.send(request())).toMatchObject({
      outcome: 'refused',
      reason: 'rate-limited',
      message: '3 messages already wait on this Tower for devvm, the most it holds for one Tower. See them with: afx inbox',
    });
    await f.sender.send(request());
    const counted = f.records().filter((r) => r.reason === 'rate-limited');
    expect(counted).toMatchObject([{ aggregate: true, count: 2, peerTowerId: DEVVM, direction: 'outbound', outcome: 'refused' }]);
  });

  it('the cap is per peer: mail waiting for another Tower does not count', async () => {
    f.waitingPerPeer = 1;
    f.hold('01JSTUDIO000000000000000AA');
    expect(await f.sender.send(request())).toMatchObject({ outcome: 'delivered' });
  });

  it('two sends at once for the last place: one is queued, the other refused', async () => {
    f.waitingPerPeer = 1;
    f.first = () => ({ kind: 'held', reason: 'tower-offline', answer: null, ahead: 0 });
    const results = await Promise.all([f.sender.send(request()), f.sender.send(request())]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['held', 'refused']);
    expect(store.countHeldOutbox(f.db, DEVVM)).toBe(1);
  });

  const changes: Array<[string, () => void, string]> = [
    ['the switch turned off', () => setSwitch(f.db, 'off', f.now), 'remote-off'],
    ['the registration removed', () => (f.registration = null), 'not-connected'],
    ['the registration marked deregistered', () => (f.registration = { ...(f.registration as OwnRegistration), deregistered: true }), 'not-registered'],
    ['the relay found missing', () => (f.relay = { state: 'none', why: 'old-cloud' }), 'no-relay'],
  ];
  for (const [name, change, reason] of changes) {
    it(`${name} while the name resolved: refused as ${reason}, nothing persisted`, async () => {
      f.duringResolve = change;
      expect(await f.sender.send(request())).toMatchObject({ outcome: 'refused', reason, peer: { towerId: DEVVM } });
      expect(store.listHeldOutbox(f.db)).toEqual([]);
    });
  }
});

// ===========================================================================
// The builder rule
// ===========================================================================

describe('the builder rule for remote addresses', () => {
  const builder = { workspacePath: WS, agent: 'spir-1967', address: { workspace: 'codev', kind: 'id' as const, name: 'spir-1967' }, isBuilder: true };

  it("a builder naming an architect on another Tower is refused, told that Tower's front door", async () => {
    const result = await f.sender.send(request({ from: builder }));
    expect(result).toMatchObject({
      outcome: 'refused',
      reason: 'builder-rule',
      message: 'builder spir-1967 may only address its own spawning architect; reach that workspace through its front door: afx send afx://devvm/codev:architect "…"',
    });
  });

  it("a builder reaches the front door, and another Tower's builders", async () => {
    expect(await f.sender.send(request({ from: builder, toChange: { name: undefined } }))).toMatchObject({ outcome: 'delivered' });
    expect(await f.sender.send(request({ from: builder, toChange: { kind: 'id', name: 'spir-12' } }))).toMatchObject({ outcome: 'delivered' });
  });

  // The round trip of Decision 7's footer for a builder messaged from another of my Towers:
  // the receiver's own framing writes the footer, and the command it prints, as printed, is
  // the builder's own send on this Tower.
  it("each footer row for a builder messaged from another Tower prints a command the builder's own send accepts", async () => {
    const rows: Array<{ from: PeerWireSenderAddress; command: string; goes: 'devvm' | 'its-own-architect' }> = [
      // Another builder: its address.
      { from: { workspace: 'codev', kind: 'id', name: 'spir-12' }, command: 'afx send afx://devvm/codev:spir-12', goes: 'devvm' },
      // The workspace's `main` architect, named or not: the front door, which reaches it.
      { from: { workspace: 'codev', kind: 'architect', name: 'main' }, command: 'afx send afx://devvm/codev:architect', goes: 'devvm' },
      { from: { workspace: 'codev', kind: 'architect' }, command: 'afx send afx://devvm/codev:architect', goes: 'devvm' },
      // A named architect that is not the builder's own: through the builder's own architect.
      { from: { workspace: 'codev', kind: 'architect', name: 'review' }, command: 'afx send architect', goes: 'its-own-architect' },
    ];
    for (const row of rows) {
      const where = `a message from afx://devvm/${row.from.workspace}:${row.from.kind === 'id' ? row.from.name : `architect${row.from.name ? `:${row.from.name}` : ''}`}`;

      // 1. The frame, as the receiver writes it for a builder recipient (receiver.ts, step 16).
      const origin = { towerSlug: 'devvm', sender: row.from };
      const frame = formatRemoteMessage(origin, 'spir-1967', remoteReplyRoute(origin, false), 'CI is green on the tunnel branch');

      // 2. The reply command, taken out of the footer as printed.
      const printed = /\(reply(?: through your architect)?: (afx send (\S+)) "…"\)$/.exec(frame.split('\n').at(-1) as string);
      expect(printed?.[1], where).toBe(row.command);
      const parsed = parseAddress((printed as RegExpExecArray)[2]);
      if (!parsed.ok) throw new Error(`${where}: the footer's address does not parse: ${parsed.error.message}`);

      if (row.goes === 'its-own-architect') {
        // The builder's own spawning architect: a send on this Tower, which a builder may
        // always make (stage 1). It names no Tower, so the remote sender never sees it.
        expect(parsed.address, where).toEqual({ kind: 'architect' });
        expect(isRemoteAddress(parsed.address), where).toBe(false);
        continue;
      }

      // 3, 4. Handed to this Tower's sender as that builder: it passes the builder rule and
      // every other check, and is stored for the peer.
      const before = f.queued.length;
      const result = await f.sender.send(request({ from: builder, to: parsed.address }));
      expect(result, where).toMatchObject({ outcome: 'delivered' });
      const stored = f.queued.slice(before);
      expect(stored, where).toHaveLength(1);
      expect(stored[0], where).toMatchObject({ peerTowerId: DEVVM, toAddress: printed?.[2], fromAgent: 'spir-1967' });
      expect(store.getOutbox(f.db, stored[0].messageId), where).not.toBeNull();
    }
    expect(f.records().filter((r) => r.outcome === 'refused')).toEqual([]);
  });

  it('an architect naming an architect on another Tower is not a builder', async () => {
    expect(await f.sender.send(request())).toMatchObject({ outcome: 'delivered' });
  });
});

// ===========================================================================
// The row, and the answer
// ===========================================================================

describe('the persisted message and the answer the sender is told', () => {
  it('the row holds the exact payload: sentAt, the recipient as R writes it, the sender, the normalised body', async () => {
    await f.sender.send(request({ body: 'line one\r\nline two' }));
    const [row] = f.queued;
    expect(row).toMatchObject({
      peerTowerId: DEVVM,
      toAddress: 'afx://devvm/codev:architect:local',
      fromAddress: 'codev:architect:main',
      sentAt: T0,
      fromWorkspacePath: WS,
      fromAgent: 'architect:main',
      state: 'held',
      attempts: 0,
    });
    expect(row.messageId).toMatch(UUID);
    expect(JSON.parse(Buffer.from(row.payload).toString('utf8'))).toEqual({
      sentAt: T0,
      to: { workspace: 'codev', kind: 'architect', name: 'local' },
      from: { workspace: 'codev', kind: 'architect', name: 'main' },
      body: 'line one\nline two',
    });
    expect(store.getOutbox(f.db, row.messageId)?.payload.equals(row.payload)).toBe(true);
  });

  it('a sender with no agent identity, or a workspace with no address name, is stated as such', async () => {
    await f.sender.send(request({ from: { workspacePath: WS, agent: null, address: null, isBuilder: false } }));
    await f.sender.send(request({ from: { workspacePath: WS, agent: 'architect:main', address: { kind: 'architect', name: 'main' }, isBuilder: false } }));
    const payloads = f.queued.map((row) => JSON.parse(Buffer.from(row.payload).toString('utf8')) as { from: unknown });
    expect(payloads.map((p) => p.from)).toEqual([null, { kind: 'architect', name: 'main' }]);
    expect(f.queued.map((row) => row.fromAddress)).toEqual([null, 'architect:main']);
  });

  const told: Array<[string, () => FirstAnswer, Partial<PeerSendResult> & Record<string, unknown>]> = [
    ['delivered', () => ({ kind: 'resolved', state: 'accepted', answer: fromR({ outcome: 'delivered' }) }), { outcome: 'delivered', bytes: 20, detail: null, duplicate: false }],
    [
      'delivered as a duplicate',
      () => ({ kind: 'resolved', state: 'accepted', answer: fromR({ outcome: 'delivered', duplicate: true }) }),
      { outcome: 'delivered', duplicate: true },
    ],
    [
      'held at the recipient',
      () => ({ kind: 'resolved', state: 'accepted', answer: fromR({ outcome: 'held', reason: 'held-for-release', detail: 'waiting for a human' }) }),
      { outcome: 'held', where: 'recipient', reason: 'held-for-release', bytes: 20, detail: 'waiting for a human' },
    ],
    [
      'held on this Tower',
      () => ({ kind: 'held', reason: 'tower-offline', answer: null, ahead: 3 }),
      { outcome: 'held', where: 'this-tower', reason: 'tower-offline', bytes: 20, ahead: 3 },
    ],
    [
      'refused by the peer, in its own words made printable',
      () => ({ kind: 'resolved', state: 'refused', answer: fromR({ outcome: 'refused', reason: 'no-grant', detail: 'no grant\u001b[31m for mbp' }) }),
      {
        outcome: 'refused',
        by: 'peer',
        reason: 'no-grant',
        detail: 'no grant[31m for mbp',
        // The walkthrough's skipped step 4, in this Tower's words: R sends none of its own.
        message: 'Refused by devvm: mbp has no grant there for codev:architect:local. On devvm: afx peer grant mbp codev:architect:local',
      },
    ],
    [
      'refused by the cloud for rate, with when to try again',
      () => ({ kind: 'resolved', state: 'refused', answer: fromC(429, { outcome: 'refused', reason: 'rate-limited', retryAfterSec: 12 }) }),
      {
        outcome: 'refused',
        by: 'cloud',
        reason: 'rate-limited',
        retryAfterSec: 12,
        message: 'Refused by Codev Cloud: too many messages from this Tower; try again in 12 s.',
      },
    ],
    ['expired before its first attempt', () => ({ kind: 'ended', state: 'expired' }), { outcome: 'refused', by: 'this-tower', reason: 'expired' }],
    [
      'dismissed here before its first attempt (phase 11)',
      () => ({ kind: 'ended', state: 'dismissed' }),
      { outcome: 'refused', by: 'this-tower', reason: 'dismissed', message: 'The message was dismissed on this Tower (afx inbox dismiss) before it was sent.' },
    ],
  ];
  for (const [name, first, expected] of told) {
    it(`${name}`, async () => {
      f.first = first;
      const result = await f.sender.send(request());
      expect(result).toMatchObject({ ...expected, peer: { towerId: DEVVM, name: 'devvm' } });
      expect((result as { messageId: string }).messageId).toBe(f.queued[0].messageId);
    });
  }
});

// ===========================================================================
// The words of a refusal by another party (Spec 1967, phase 9)
// ===========================================================================

describe('the words a refusal by the cloud or the receiving Tower is told in', () => {
  const refusedBy = async (
    answer: ClassifiedAnswer,
    change: Partial<PeerSendRequest> & { toChange?: Partial<AgentAddress> } = {},
  ): Promise<string> => {
    f.first = () => ({ kind: 'resolved', state: 'refused', answer });
    const result = await f.sender.send(request(change));
    if (result.outcome !== 'refused') throw new Error(`expected a refusal, got ${result.outcome}`);
    return result.message;
  };

  it.each([
    ['remote-off', 'Refused by devvm: remote messaging is off there.'],
    ['no-such-agent', 'Refused by devvm: it has no agent codev:architect:local.'],
    ['not-addressable', 'Refused by devvm: codev:architect:local cannot be messaged from another Tower (a shell never can).'],
    ['too-large', 'Refused by devvm: the message is too large.'],
    ['expired', 'Refused by devvm: the message was sent more than 30 days ago.'],
    ['clock-skew', "Refused by devvm: the clocks differ by more than 5 minutes (devvm's, this Tower's or Codev Cloud's). Check the time on both machines."],
    ['unsupported-version', "Refused by devvm: it does not speak this Tower's version of remote messaging."],
    ['mismatch', 'Refused by devvm: it holds a different message under the same id.'],
    ['dismissed', 'Refused by devvm: the message was dismissed there.'],
    ['malformed', 'Refused by devvm: it could not read the message.'],
  ])('the receiving Tower refusing %s', async (reason, words) => {
    const supported = reason === 'unsupported-version' ? { supported: [2] } : {};
    expect(await refusedBy(fromR({ outcome: 'refused', reason, ...supported }))).toBe(words);
  });

  it('a rate refusal by the receiving Tower says when to try again, or that mail waits there undelivered', async () => {
    expect(await refusedBy(fromR({ outcome: 'refused', reason: 'rate-limited', retryAfterSec: 40 }))).toBe(
      'Refused by devvm: mbp has sent it too many messages this minute; try again in 40 s.',
    );
    expect(await refusedBy(fromR({ outcome: 'refused', reason: 'rate-limited' }))).toBe(
      'Refused by devvm: too many messages from mbp wait there undelivered.',
    );
  });

  it('a missing grant names the grant to make: the front door as written, and --all for a builder, which no narrower grant covers', async () => {
    expect(await refusedBy(fromR({ outcome: 'refused', reason: 'no-grant' }), { toChange: { name: undefined } })).toBe(
      'Refused by devvm: mbp has no grant there for codev:architect. On devvm: afx peer grant mbp codev:architect',
    );
    expect(await refusedBy(fromR({ outcome: 'refused', reason: 'no-grant' }), { toChange: { kind: 'id', name: 'builder-spir-7' } })).toBe(
      'Refused by devvm: mbp has no grant there for codev:builder-spir-7. On devvm: afx peer grant mbp --all',
    );
  });

  it('names this Tower as "this Tower" while it has no name of its own yet', async () => {
    f.registration = { ...f.registration!, towerName: null };
    expect(await refusedBy(fromR({ outcome: 'refused', reason: 'no-grant' }))).toBe(
      'Refused by devvm: this Tower has no grant there for codev:architect:local. On devvm: afx peer grant this Tower codev:architect:local',
    );
  });

  it.each([
    [404, 'unknown-tower', 'Refused by Codev Cloud: devvm is not one of your Towers there.'],
    [409, 'peer-unsupported', 'Refused by Codev Cloud: devvm does not speak remote messaging. Upgrade Codev on devvm.'],
    [413, 'too-large', 'Refused by Codev Cloud: the message is too large.'],
    [400, 'malformed', "Refused by Codev Cloud: it could not read this Tower's call."],
    [400, 'unsupported-version', "Refused by Codev Cloud: it does not relay this Tower's version of remote messaging."],
  ])('Codev Cloud refusing with %i %s', async (status, reason, words) => {
    const supported = reason === 'unsupported-version' ? { supported: [2] } : {};
    expect(await refusedBy(fromC(status, { outcome: 'refused', reason, ...supported }))).toBe(words);
  });
});

// ===========================================================================
// The record
// ===========================================================================

describe('the record of each refusal before a call', () => {
  it('names the peer as written, the addresses, and no message id or size; the peer id once it resolved', async () => {
    setSwitch(f.db, 'off', f.now);
    await f.sender.send(request());
    setSwitch(f.db, 'on', f.now);
    await f.sender.send(request({ from: { ...request().from, isBuilder: true, agent: 'spir-1967' } }));
    expect(f.records()).toMatchObject([
      {
        direction: 'outbound',
        kind: 'message',
        peerTowerId: null,
        peerSlug: 'devvm',
        messageId: null,
        fromAddress: 'codev:architect:main',
        toAddress: 'afx://devvm/codev:architect:local',
        payloadSize: null,
        outcome: 'refused',
        reason: 'remote-off',
        aggregate: false,
      },
      { peerTowerId: DEVVM, reason: 'builder-rule' },
    ]);
  });

  it('no body is ever recorded or logged', async () => {
    const body = 'the secret plan is 7c1e52aa';
    setSwitch(f.db, 'off', f.now);
    await f.sender.send(request({ body }));
    expect(JSON.stringify(f.records())).not.toContain('secret plan');
    expect(f.logs.join('\n')).not.toContain('secret plan');
  });
});

// ===========================================================================
// Spec 2125 section 7: a read of another Tower, at the asking Tower
// ===========================================================================

/** R's answer to a query that expects `expect`, as the cloud client would classify it. */
function readAnswer(status: number, body: Record<string, unknown>, expectBack: QueryExpectation = 'agents'): ClassifiedAnswer {
  return classifyRelayAnswer(
    { answered: true, status, contentType: 'application/json', outcomeHeader: body.outcome as string, body: utf8(JSON.stringify({ v: 1, ...body })) },
    { kind: 'query', expect: expectBack, relayStated: true },
  );
}

/** A page of a read, from the projection a real receiving Tower answers with. */
function pageOf(result: PeerReadResult, next: string | null = null): Record<string, unknown> {
  return JSON.parse(readPageJson({ v: 1, outcome: 'answered', next, ...result })) as Record<string, unknown>;
}

const LISTING_LIMITS = { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 };

class Reading {
  readonly db = new Database(':memory:');
  now = T0;
  registration: OwnRegistration | null = { serverUrl: 'https://cloud.example', towerId: SELF, towerName: 'mbp', deregistered: false };
  relay: PeerCloudRelay = { state: 'available', why: null };
  readonly resolved: string[] = [];
  readonly calls: RelayRequest[] = [];
  duringCall: (() => void) | null = null;
  /** What the next relay call comes to; by default, devvm's agents read from the fixtures. */
  next: () => RelayCall = () => ({ called: true, answer: readAnswer(200, pageOf(projectAgents(agentsReport()))) });
  readonly logs: string[] = [];
  readonly sender: Sender;

  constructor() {
    this.db.exec(GLOBAL_SCHEMA);
    setSwitch(this.db, 'on', T0 - 1000);
    this.sender = new Sender({
      db: () => this.db,
      now: () => this.now,
      registration: () => this.registration,
      list: {
        relay: () => this.relay,
        resolve: async (name): Promise<PeerNameResolution> => {
          this.resolved.push(name);
          if (name === 'devvm') return { ok: true, tower: devvm, fresh: true };
          if (name === 'mbp-old') return { ok: false, reason: 'self' };
          return { ok: false, reason: 'unknown-tower', message: `No Tower named '${name}' is in this Tower's peer list.`, currentName: null };
        },
      },
      outbox: {
        enqueue: async () => {
          throw new Error('a read is not queued');
        },
      },
      client: {
        relay: async (request) => {
          this.calls.push(request);
          this.duringCall?.();
          return this.next();
        },
      },
      limits: () => ({ waitingPerPeer: 50 }),
      log: (level, message) => this.logs.push(`${level} ${message}`),
    });
  }

  /**
   * devvm answers each query with the page its payload's cursor names, made from `projectionAt(the
   * page's index)` by the receiving Tower's own paging and signed with its key; `refuse`, when it
   * gives an answer for a page's index, answers that instead. The clock moves `step` ms a page.
   */
  servePages(projectionAt: (index: number) => ReadProjection, refuse: (index: number) => ClassifiedAnswer | null = () => null, step = 0): void {
    const key = randomBytes(32);
    let index = 0;
    this.next = () => {
      const page = index++;
      this.now += page === 0 ? 0 : step;
      const refused = refuse(page);
      if (refused !== null) return { called: true, answer: refused };
      const projection = projectionAt(page);
      const read = projection.result.read;
      const payload = JSON.parse(Buffer.from(this.calls.at(-1)!.payload).toString('utf8')) as { workspace?: string; page?: string };
      const workspace = payload.workspace ?? null;
      let position = null;
      if (payload.page !== undefined) {
        const opened = openCursor(payload.page, { read, workspace, key, now: this.now, asker: SELF });
        if (!opened.ok) return { called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'malformed', detail: opened.detail }, read) };
        position = opened.position;
      }
      const { json } = pageRead(projection, { workspace, position, key, now: this.now, asker: SELF });
      return { called: true, answer: readAnswer(200, JSON.parse(json) as Record<string, unknown>, read) };
    };
  }

  /** The cursor each query carried, in order; null for a first page. */
  cursors(): Array<string | null> {
    return this.calls.map((call) => (JSON.parse(Buffer.from(call.payload).toString('utf8')) as { page?: string }).page ?? null);
  }

  /** This Tower's latest listing names it as the account's coordinator. */
  holdCoordinator(): void {
    store.writeListing(this.db, { relay: { protocols: [1] }, limits: LISTING_LIMITS, towers: [devvm], selfRoles: ['coordinator'], fetchedFor: 'https://cloud.example 01JMBP' }, T0);
  }

  records(): store.PeerRecordRow[] {
    return store.listRecords(this.db).reverse();
  }
}

describe('Spec 2125: a read of another Tower (Sender.read)', () => {
  let r: Reading;
  beforeEach(() => {
    r = new Reading();
  });
  afterEach(() => {
    r.db.close();
  });

  it("answers with the page's read, checked, the same object the local projection gives, from one query call", async () => {
    const read = await r.sender.read('devvm', 'agents');
    expect(read).toEqual({ outcome: 'answered', peer: { towerId: DEVVM, name: 'devvm' }, result: projectAgents(agentsReport()), pageTimes: [T0], incomplete: null });
    expect(r.calls).toHaveLength(1);
    const [call] = r.calls;
    expect(call).toMatchObject({ kind: 'query', expect: 'agents', toTowerId: DEVVM });
    expect(call.requestId).toMatch(UUID);
    expect(JSON.parse(Buffer.from(call.payload).toString('utf8'))).toEqual({ sentAt: T0, what: 'agents' });
    const answerSize = Buffer.byteLength(JSON.stringify({ v: 1, ...pageOf(projectAgents(agentsReport())) }));
    expect(r.records()).toEqual([
      expect.objectContaining({
        direction: 'outbound',
        kind: 'query',
        peerSlug: 'devvm',
        messageId: call.requestId,
        payloadSize: call.payload.length,
        outcome: 'answered',
        reason: null,
        queryWhat: 'agents',
        answerSize,
      }),
    ]);
  });

  it('carries --workspace in the query, and each read its own name', async () => {
    r.next = () => ({ called: true, answer: readAnswer(200, pageOf(projectDecisions(decisionsReport(), '/w/b')), 'decisions') });
    expect(await r.sender.read('devvm', 'decisions', 'b')).toMatchObject({ outcome: 'answered', result: projectDecisions(decisionsReport(), '/w/b') });
    expect(JSON.parse(Buffer.from(r.calls[0].payload).toString('utf8'))).toEqual({ sentAt: T0, what: 'decisions', workspace: 'b' });
    r.next = () => ({ called: true, answer: readAnswer(200, pageOf(projectMachine(machineStatusFixture())), 'machine') });
    expect(await r.sender.read('devvm', 'machine')).toMatchObject({ outcome: 'answered', result: projectMachine(machineStatusFixture()) });
    expect(r.records().map((row) => row.queryWhat)).toEqual(['decisions', 'machine']);
  });

  describe('pages (Spec 2125 section 6)', () => {
    const large = (): ReadProjection => ({ result: projectAgents(largeAgentsReport(60, 3, true)), fileVersions: new Map() });
    const answered = (read: PeerReadAskResult) => read as Extract<PeerReadAskResult, { outcome: 'answered' }>;

    it('follows next, one query a page carrying the cursor before it, each recorded, and joins the pages', async () => {
      r.servePages(large, () => null, 1_000);
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(read.incomplete).toBeNull();
      expect(read.result).toEqual(large().result);
      const pages = r.calls.length;
      expect(pages).toBeGreaterThan(1);
      expect(read.pageTimes).toEqual(Array.from({ length: pages }, (_, i) => T0 + i * 1_000));
      // Each query carries the cursor of the page before it, and every one is recorded.
      const cursors = r.cursors();
      expect(cursors[0]).toBeNull();
      expect(cursors.slice(1).every((cursor) => typeof cursor === 'string' && cursor.length > 0)).toBe(true);
      expect(new Set(r.calls.map((call) => call.requestId)).size).toBe(pages);
      expect(r.records().map((row) => [row.outcome, row.queryWhat])).toEqual(Array.from({ length: pages }, () => ['answered', 'agents']));
    });

    it('carries --workspace on every page, and joins a restarted workspace as the new file', async () => {
      const decisions = (version: string, items: number): ReadProjection => ({
        result: projectDecisions(largeDecisionsReport(items, version), '/w/b'),
        fileVersions: new Map([['/w/b', `sha-${version}`]]),
      });
      r.servePages((index) => (index === 0 ? decisions('v1', 120) : decisions('v2', 50)));
      const read = answered(await r.sender.read('devvm', 'decisions', 'b'));
      expect(read.result).toEqual(decisions('v2', 50).result);
      expect(r.calls.map((call) => (JSON.parse(Buffer.from(call.payload).toString('utf8')) as { workspace?: string }).workspace)).toEqual(
        r.calls.map(() => 'b'),
      );
    });

    it('a later page refused (rate limited) returns what arrived, incomplete with the reason', async () => {
      r.servePages(large, (index) => (index === 1 ? readAnswer(200, { outcome: 'refused', reason: 'rate-limited', retryAfterSec: 40 }) : null));
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(read.pageTimes).toHaveLength(1);
      expect(read.incomplete).toEqual({ reason: 'rate-limited', message: 'Refused by devvm: mbp has asked it too often this minute; try again in 40 s.' });
      // What arrived is the first page, joined: its workspaces, whole or as far as they went.
      const first = (read.result as Extract<PeerReadResult, { read: 'agents' }>).agents.workspaces;
      expect(first.length).toBeGreaterThan(0);
      expect(JSON.stringify(read.result)).not.toContain('continued');
      expect(r.records().map((row) => row.reason)).toEqual([null, 'rate-limited']);
    });

    it("a later page's cursor refused says so, in the other Tower's own words, not as a Tower older than reads", async () => {
      r.servePages(large);
      const forged = r.next;
      let first = true;
      r.next = () => {
        const call = r.calls.at(-1)!;
        if (!first) {
          // The cursor is changed in flight: devvm did not make this one.
          const payload = JSON.parse(Buffer.from(call.payload).toString('utf8')) as { page: string };
          const bytes = Buffer.from(payload.page, 'base64url');
          bytes[3] ^= 1;
          call.payload = utf8(JSON.stringify({ ...payload, page: bytes.toString('base64url') }));
        }
        first = false;
        return forged();
      };
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(read.incomplete).toEqual({
        reason: 'malformed',
        message: 'devvm did not take the cursor of page 2 (The page cursor is not one this Tower made: ask for the read again). Ask for the read again.',
      });
    });

    it('a later page that does not fit its rules stops the read as incomplete, keeping the pages before it', async () => {
      r.servePages(large);
      const real = r.next;
      let page = 0;
      r.next = () => {
        const call = real();
        if (page++ === 0 || !call.called || call.answer.page === undefined) return call;
        const object = call.answer.page.object as { workspaces: Array<{ running: unknown }> };
        object.workspaces[0].running = 'yes';
        return call;
      };
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(read.pageTimes).toHaveLength(1);
      expect(read.incomplete).toMatchObject({ reason: 'invalid-answer' });
      expect(read.incomplete?.message).toContain('did not fit its rules at agents.workspaces[0].running');
    });

    it("this Tower taking the other's name between pages stops the read as incomplete, keeping the first page", async () => {
      r.servePages(large);
      const real = r.next;
      r.next = () => {
        const call = real();
        // Once the first page is answered, this Tower's registration is renamed to the Tower being read.
        r.registration = { ...r.registration!, towerName: 'devvm' };
        return call;
      };
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(r.calls).toHaveLength(1);
      expect(read.pageTimes).toHaveLength(1);
      expect(read.incomplete).toEqual({
        reason: 'registration-changed',
        message: "This Tower's name changed while devvm was read. Ask again: afx machine agents --tower devvm",
      });
      expect((read.result as Extract<PeerReadResult, { read: 'agents' }>).agents.workspaces.length).toBeGreaterThan(0);
    });

    it(`stops after ${READ_MAX_PAGES} pages, the most one read follows, incomplete`, async () => {
      let index = 0;
      r.next = () => ({ called: true, answer: readAnswer(200, pageOf(projectAgents(agentsReport()), `cursor-${index++}`)) });
      const read = answered(await r.sender.read('devvm', 'agents'));
      expect(r.calls).toHaveLength(READ_MAX_PAGES);
      expect(read.pageTimes).toHaveLength(READ_MAX_PAGES);
      expect(read.incomplete).toEqual({
        reason: 'too-many-pages',
        message: `devvm's agents read is longer than ${READ_MAX_PAGES} pages, the most one read follows. Ask for one workspace: afx machine agents --tower devvm --workspace <name>`,
      });
      // The same page each time: joined, each workspace once.
      expect(read.result).toEqual(projectAgents(agentsReport()));
    });
  });

  describe('a page that does not fit is refused whole, naming the field and never its value', () => {
    const good = () => pageOf(projectAgents(agentsReport())) as { agents: { workspaces: Array<Record<string, unknown> & { builders: Array<Record<string, unknown>> }> } };
    const cases: Array<[string, (page: ReturnType<typeof good>) => void, string]> = [
      ['a listed field missing', (p) => delete p.agents.workspaces[1].builders[0].phase, 'agents.workspaces[1].builders[0].phase'],
      ['a field of the wrong type', (p) => (p.agents.workspaces[0].running = 'yes'), 'agents.workspaces[0].running'],
      ['a value out of its bound', (p) => (p.agents.workspaces[1].builders[0].progress = 101), 'agents.workspaces[1].builders[0].progress'],
      ['an excluded code point', (p) => (p.agents.workspaces[1].name = `b${RLO}SECRET`), 'agents.workspaces[1].name'],
      ['a time that does not exist', (p) => (p.agents.workspaces[1].builders[0].blockedSince = '2026-02-30T00:00:00.000Z'), 'agents.workspaces[1].builders[0].blockedSince'],
    ];
    for (const [name, spoil, field] of cases) {
      it(name, async () => {
        const page = good();
        spoil(page);
        r.next = () => ({ called: true, answer: readAnswer(200, page) });
        const read = await r.sender.read('devvm', 'agents');
        expect(read).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: 'invalid-answer', peer: { name: 'devvm' }, detail: null });
        if (read.outcome !== 'refused') return;
        expect(read.message).toContain(`at ${field}, so none of it is shown`);
        expect(read.message).not.toMatch(/SECRET|yes|101|2026-02-30/);
        expect(r.logs).toEqual([expect.stringContaining(`does not fit at ${field}; refused whole`)]);
        // What happened on the wire is in the record: devvm answered.
        expect(r.records()[0]).toMatchObject({ outcome: 'answered', queryWhat: 'agents' });
      });
    }

    it('an unknown field is dropped, at any depth', async () => {
      const page = good() as unknown as Record<string, Record<string, unknown> & { workspaces: Array<Record<string, unknown>> }>;
      page.agents.newField = 'x';
      page.agents.workspaces[0].secret = { deep: SENTINEL };
      r.next = () => ({ called: true, answer: readAnswer(200, page) });
      const read = await r.sender.read('devvm', 'agents');
      expect(read).toMatchObject({ outcome: 'answered', result: projectAgents(agentsReport()) });
      expect(JSON.stringify(read)).not.toContain(SENTINEL);
    });

    it('an envelope that does not fit is the answer not arriving in the expected form', async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, { ...pageOf(projectAgents(agentsReport())), read: 'machine' }) });
      expect(await r.sender.read('devvm', 'agents')).toMatchObject({
        outcome: 'refused',
        by: 'this-tower',
        reason: 'tower-error',
        message: "devvm's answer did not arrive in the expected form. A query is never held: ask again.",
      });
    });
  });

  describe("every answer but answered refuses, in afx peer show's words or a read's own", () => {
    const cases: Array<[string, () => ClassifiedAnswer, Partial<Extract<PeerReadAskResult, { outcome: 'refused' }>>, string]> = [
      [
        'a Tower grant missing (read)',
        () => readAnswer(200, { outcome: 'refused', reason: 'no-grant', detail: 'No grant here lets mbp make the agents read: it needs the read capability' }),
        { by: 'peer', reason: 'no-grant', detail: 'No grant here lets mbp make the agents read: it needs the read capability' },
        'Refused by devvm: mbp may not make the agents read there (it needs the read capability). On devvm: afx peer grant mbp --read',
      ],
      [
        'a receiving Tower older than reads',
        () => readAnswer(200, { outcome: 'refused', reason: 'malformed' }),
        { by: 'peer', reason: 'malformed' },
        'devvm could not read this request: its Codev is probably older than remote reads. Upgrade Codev on devvm.',
      ],
      [
        'too busy',
        () => readAnswer(200, { outcome: 'refused', reason: 'busy', retryAfterSec: 10 }),
        { by: 'peer', reason: 'busy', retryAfterSec: 10 },
        'devvm is too busy to answer this read now (busy); ask again in 10 seconds.',
      ],
      [
        "the peer's limit",
        () => readAnswer(200, { outcome: 'refused', reason: 'rate-limited', retryAfterSec: 40 }),
        { by: 'peer', reason: 'rate-limited', retryAfterSec: 40 },
        'Refused by devvm: mbp has asked it too often this minute; try again in 40 s.',
      ],
      [
        'the peer switched off',
        () => readAnswer(200, { outcome: 'refused', reason: 'remote-off' }),
        { by: 'peer', reason: 'remote-off' },
        'Refused by devvm: remote messaging is off there.',
      ],
      [
        'an offline peer',
        () => readAnswer(503, { outcome: 'unavailable', reason: 'tower-offline' }),
        { by: 'cloud', reason: 'tower-offline' },
        'devvm is offline: it has no connection to Codev Cloud now. A query is never held: ask again when it is online.',
      ],
      [
        'an unreachable cloud',
        () => classifyRelayAnswer({ answered: false }, { kind: 'query', expect: 'agents', relayStated: true }),
        { by: 'this-tower', reason: 'cloud-unreachable' },
        'Codev Cloud is unreachable, so devvm was not asked. A query is never held: ask again later.',
      ],
      [
        "the cloud's limit",
        () => readAnswer(429, { outcome: 'refused', reason: 'rate-limited', retryAfterSec: 20 }),
        { by: 'cloud', reason: 'rate-limited', retryAfterSec: 20 },
        'Refused by Codev Cloud: too many queries from this Tower to devvm; try again in 20 s.',
      ],
    ];
    for (const [name, answer, expected, words] of cases) {
      it(name, async () => {
        r.next = () => ({ called: true, answer: answer() });
        const read = await r.sender.read('devvm', 'agents');
        expect(read).toMatchObject({ outcome: 'refused', peer: { towerId: DEVVM, name: 'devvm' }, ...expected });
        if (read.outcome === 'refused') expect(read.message).toBe(words);
        // A rate-limited one is counted, kept apart by the read it was for.
        const recorded = expected.reason === 'rate-limited' ? { aggregate: true, queryWhat: 'agents' } : { kind: 'query', queryWhat: 'agents' };
        expect(r.records()[0]).toMatchObject(recorded);
      });
    }

    it('the decisions read names its own capability', async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'no-grant' }, 'decisions') });
      expect(await r.sender.read('devvm', 'decisions')).toMatchObject({
        message: 'Refused by devvm: mbp may not make the decisions read there (it needs the read-decisions capability). On devvm: afx peer grant mbp --read-decisions',
        detail: null,
      });
    });

    it('Issue #2452: the quota read needs read, and a Tower older than it says so in words a person can act on', async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'no-grant' }, 'quota') });
      expect(await r.sender.read('devvm', 'quota')).toMatchObject({
        message: 'Refused by devvm: mbp may not make the quota read there (it needs the read capability). On devvm: afx peer grant mbp --read',
      });
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'malformed' }, 'quota') });
      expect(await r.sender.read('devvm', 'quota')).toMatchObject({
        by: 'peer',
        reason: 'malformed',
        message:
          "devvm does not know the quota read: its Codev is older than this Tower's. " +
          'Upgrade Codev on devvm and restart its Tower, then ask again: afx machine quota --tower devvm',
      });
      expect(JSON.parse(Buffer.from(r.calls[0].payload).toString('utf8'))).toEqual({ sentAt: T0, what: 'quota' });
    });

    it('Issue #2452: the quota read answered is one page, checked, the projection a receiving Tower makes', async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, pageOf(projectQuota(SINCE, quotaReadings())), 'quota') });
      expect(await r.sender.read('devvm', 'quota')).toEqual({
        outcome: 'answered',
        peer: { towerId: DEVVM, name: 'devvm' },
        result: projectQuota(SINCE, quotaReadings()),
        pageTimes: [T0],
        incomplete: null,
      });
      expect(r.calls).toHaveLength(1);
    });

    it("names afx peer coordinator, which shows why, when this Tower holds the role in its own latest listing (Spec 2402)", async () => {
      r.holdCoordinator();
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'no-grant' }) });
      expect(await r.sender.read('devvm', 'agents')).toMatchObject({
        message: 'Refused by devvm: mbp may not make the agents read there (it needs the read capability). On devvm: afx peer coordinator',
      });
    });

    it('a workspace nothing answers to there', async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'no-such-agent', detail: 'No workspace here answers to nowhere' }) });
      expect(await r.sender.read('devvm', 'agents', 'nowhere')).toMatchObject({
        reason: 'no-such-agent',
        message: 'Refused by devvm: no workspace there answers to nowhere.',
        detail: 'No workspace here answers to nowhere',
      });
    });

    it("makes the other Tower's detail safe to print", async () => {
      r.next = () => ({ called: true, answer: readAnswer(200, { outcome: 'refused', reason: 'no-grant', detail: `ok${RLO}${String.fromCodePoint(0x1b)}[2J` }) });
      expect(await r.sender.read('devvm', 'agents')).toMatchObject({ detail: 'ok[2J' });
    });
  });

  describe("this Tower's own refusals: no call", () => {
    it('another owner is stage 3, named with the read command; a name that is not a Tower; a workspace a query cannot carry', async () => {
      const cases: Array<[string, string | undefined, RegExp]> = [
        ['sam@studio', undefined, /^Another owner's Tower \(sam@studio\) is not available in this version\. .*as in: afx machine agents --tower studio$/],
        ['devvm/codev', undefined, /^Cannot ask that Tower: /],
        ['devvm', 'a/b', /^Cannot ask for that workspace: 'a\/b' is not a workspace name/],
      ];
      for (const [tower, workspace, words] of cases) {
        const read = await r.sender.read(tower, 'agents', workspace);
        expect(read, tower).toMatchObject({ outcome: 'refused', by: 'this-tower', reason: 'address', peer: null });
        if (read.outcome === 'refused') expect(read.message).toMatch(words);
      }
      expect(r.resolved).toEqual([]);
      expect(r.calls).toEqual([]);
      expect(r.records()).toEqual([]);
    });

    it("this Tower's own name, or a name the list knows as this Tower, reads locally", async () => {
      expect(await r.sender.read('mbp', 'agents')).toEqual({ outcome: 'self' });
      expect(await r.sender.read('mbp-old', 'machine')).toEqual({ outcome: 'self' });
      expect(r.calls).toEqual([]);
      expect(r.records()).toEqual([]);
    });

    it('remote messaging off, and an unknown Tower, are recorded with the read they were for', async () => {
      setSwitch(r.db, 'off', T0);
      expect(await r.sender.read('devvm', 'decisions')).toMatchObject({ outcome: 'refused', reason: 'remote-off' });
      setSwitch(r.db, 'on', T0);
      expect(await r.sender.read('devbox', 'machine')).toMatchObject({ outcome: 'refused', reason: 'unknown-tower' });
      expect(r.calls).toEqual([]);
      expect(r.records()).toEqual([
        expect.objectContaining({ kind: 'query', outcome: 'refused', reason: 'remote-off', queryWhat: 'decisions', payloadSize: null, answerSize: null }),
        expect.objectContaining({ kind: 'query', outcome: 'refused', reason: 'unknown-tower', queryWhat: 'machine', peerSlug: 'devbox' }),
      ]);
    });

    it('an answer under a registration since replaced is refused, naming the read to ask again', async () => {
      r.duringCall = () => (r.registration = { ...r.registration!, towerId: '01JNEW0000000000000000000A' });
      expect(await r.sender.read('devvm', 'decisions')).toMatchObject({
        outcome: 'refused',
        reason: 'registration-changed',
        message: "This Tower's Codev Cloud registration changed while devvm was asked. Ask again: afx machine decisions --tower devvm",
      });
    });
  });

  it('afx peer show records its query as addresses, with the answer size', async () => {
    const discovery = { outcome: 'answered', truncated: false, addresses: [], reads: ['agents'] };
    r.next = () => ({ called: true, answer: readAnswer(200, discovery, 'addresses') });
    expect(await r.sender.show('devvm')).toMatchObject({ outcome: 'answered', reads: ['agents'] });
    expect(r.calls[0]).toMatchObject({ kind: 'query', expect: 'addresses' });
    expect(r.records()[0]).toMatchObject({ queryWhat: 'addresses', answerSize: Buffer.byteLength(JSON.stringify({ v: 1, ...discovery })) });
  });
});
