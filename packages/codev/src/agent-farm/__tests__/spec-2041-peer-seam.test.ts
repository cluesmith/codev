/**
 * Spec 2041: the Machine Manager at the seams between Towers. `afx://<tower>/manager` is an
 * address (the parser and the reservation land in this project). Issue #2105 lets mail between
 * Towers reach it, one seam at a time:
 *
 * - outbound, the sender refuses another Tower's Machine Manager as text (check 0), before any
 *   state is read, any name is looked up or anything is stored, and hands this Tower's own
 *   back as the local address it is (lifted in Issue #2105's sender phase);
 * - inbound, a payload addressed to a Machine Manager is read as one, looked up at step 13 as the
 *   Machine Manager, and never read as a builder or shell id (Issue #2105; its delivery is
 *   `spec-2105-receiver.test.ts`'s);
 * - a grant names the Machine Manager by its own scope, `manager` (Issue #2105).
 */

import { describe, it, expect } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import type { AgentAddress, PeerStatement } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { readMessagePayload, isMachineManagerWireAddress } from '../peer/contract.js';
import { resolveGrantTargets } from '../peer/grants.js';
import { createReceiver, type ReceiverDeps } from '../peer/receiver.js';
import { Sender, machineManagerNotDeliverableMessage, type PeerSendRequest } from '../peer/sender.js';
import { setSwitch } from '../peer/switch.js';
import type { VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const T0 = Date.UTC(2026, 11, 2, 6, 0, 0, 0);
const SELF = '01JMBP000000000000000000AA';
const PEER = '01JDEVVM0000000000000000AA';

describe('outbound: the sender', () => {
  function sender() {
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    setSwitch(db, 'on', T0 - 1000);
    const calls = { resolved: [] as string[], queued: 0 };
    const s = new Sender({
      db: () => db,
      now: () => T0,
      registration: () => ({ serverUrl: 'https://cloud.example', towerId: SELF, towerName: 'mbp', deregistered: false }),
      list: {
        relay: () => ({ state: 'available', why: null }),
        resolve: async (name) => {
          calls.resolved.push(name);
          return { ok: true, tower: { towerId: PEER, slug: name, online: true, protocols: [1], remoteMessaging: 'on' }, fresh: true };
        },
      },
      outbox: {
        enqueue: async () => {
          calls.queued += 1;
          throw new Error('stand-in outbox: it takes nothing');
        },
      },
      client: {
        relay: async () => {
          throw new Error('no relay call');
        },
      },
      limits: () => ({ waitingPerPeer: 50 }),
      log: () => {},
    });
    const send = (to: AgentAddress) => {
      const request: PeerSendRequest = {
        to,
        body: 'how loaded is this machine?',
        options: { raw: false, interrupt: false, noEnter: false, delay: false },
        from: { workspacePath: '/work/codev', agent: 'architect:main', address: { workspace: 'codev', kind: 'architect', name: 'main' }, isBuilder: false },
      };
      return s.send(request);
    };
    return { db, calls, send };
  }

  it('refuses another Tower\'s Machine Manager as not yet deliverable, before any lookup, storing nothing', async () => {
    const { db, calls, send } = sender();
    const result = await send({ kind: 'machine-manager', tower: 'devvm' });
    expect(result).toEqual({
      outcome: 'refused',
      by: 'this-tower',
      reason: 'address',
      message: machineManagerNotDeliverableMessage('devvm'),
      detail: null,
      retryAfterSec: null,
      messageId: null,
      peer: null,
    });
    expect(machineManagerNotDeliverableMessage('devvm')).toBe(
      'The Machine Manager on devvm (afx://devvm/manager) cannot be reached from another Tower yet: ' +
        "messages between Towers reach architects and builders only. This Tower's own Machine Manager is `manager`.",
    );
    expect(calls).toEqual({ resolved: [], queued: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM peer_outbox').get()).toEqual({ n: 0 });
  });

  it('hands this Tower\'s own Machine Manager back as the local address it is', async () => {
    const { calls, send } = sender();
    expect(await send({ kind: 'machine-manager', tower: 'mbp' })).toEqual({ outcome: 'local', address: { kind: 'machine-manager' } });
    expect(calls.resolved).toEqual([]);
  });

  it('still sends to an id named manager in a workspace on another Tower, as an id', async () => {
    const { calls, send } = sender();
    await expect(send({ kind: 'id', tower: 'devvm', workspace: 'codev', name: 'manager' })).rejects.toThrow();
    // It reached the outbox: it was read as an id in `codev`, not refused as the Machine Manager.
    expect(calls).toEqual({ resolved: ['devvm'], queued: 1 });
  });
});

describe('inbound: the payload and the receiver', () => {
  it('a payload addressed to a Machine Manager is read as one (Issue #2105)', () => {
    const read = readMessagePayload(messagePayload({ sentAt: T0, to: { kind: 'machine-manager' }, body: 'hi' }), T0);
    expect(read).toEqual({ ok: true, payload: { sentAt: T0, to: { kind: 'machine-manager' }, from: null, body: 'hi' } });
  });

  it('the step-12 checks still come first: an expired or malformed one is refused as that', () => {
    const old = readMessagePayload(messagePayload({ sentAt: T0 - 31 * 24 * 60 * 60 * 1000, to: { kind: 'machine-manager' }, body: 'hi' }), T0);
    expect(old).toEqual({ ok: false, reason: 'expired' });
    const badFrom = readMessagePayload(
      messagePayload({ sentAt: T0, to: { kind: 'machine-manager' }, from: { kind: 'nobody' }, body: 'hi' }),
      T0,
    );
    expect(badFrom).toEqual({ ok: false, reason: 'malformed' });
  });

  it('only the bare Machine Manager address is one: with a workspace or a name it is malformed', () => {
    expect(isMachineManagerWireAddress({ kind: 'machine-manager' })).toBe(true);
    for (const to of [{ kind: 'machine-manager', workspace: 'codev' }, { kind: 'machine-manager', name: 'manager' }, { kind: 'id', name: 'manager' }]) {
      expect(isMachineManagerWireAddress(to), JSON.stringify(to)).toBe(false);
    }
    const withWorkspace = readMessagePayload(messagePayload({ sentAt: T0, to: { kind: 'machine-manager', workspace: 'codev' }, body: 'hi' }), T0);
    expect(withWorkspace).toEqual({ ok: false, reason: 'malformed' });
  });

  it('the receiver looks for the Machine Manager itself, never an id, and a Tower with none stores nothing', async () => {
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    setSwitch(db, 'on', T0 - 1000);
    const lookups: unknown[] = [];
    const deps: ReceiverDeps = {
      db: () => db,
      now: () => T0,
      world: () => ({ registered: [], running: [], architectsOf: () => [] }),
      registration: () => null,
      limits: () => ({ acceptedPerPeerPerMinute: 30, undeliveredPerPeer: 50 }),
      resolveRecipient: (address) => {
        lookups.push(address);
        return { found: false, reason: 'no-such-agent', detail: 'this Tower runs no Machine Manager' };
      },
      reads: NO_READS,
      discoverable: () => [],
      deliverWithin: async () => ({ started: false }),
      onHeldChanged: () => {},
      log: () => {},
    };
    const payload = messagePayload({ sentAt: T0, to: { kind: 'machine-manager' }, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: 'hi' });
    const statement: PeerStatement = {
      v: 1,
      kind: 'message',
      toTowerId: SELF,
      fromTowerId: PEER,
      fromTowerSlug: 'devvm',
      fromOwnerId: 'acct-ana',
      fromOwnerHandle: null,
      fromOwnerEmail: 'ana@example.com',
      sameOwner: true,
      requestId: randomUUID(),
      issuedAt: T0,
      statementId: randomBytes(16).toString('base64url'),
      payloadSha256: createHash('sha256').update(payload).digest('hex'),
    };
    const request: VerifiedPeerRequest = { sessionId: 'tunnel-session-1', receivedAt: T0, answerBy: T0 + 5_000, statement, payload };

    const encoded = await createReceiver(deps)(request);
    expect(encoded.status).toBe(200);
    expect(JSON.parse(Buffer.from(encoded.body).toString('utf8'))).toEqual({
      v: 1,
      outcome: 'refused',
      reason: 'no-such-agent',
      detail: 'this Tower runs no Machine Manager',
    });
    expect(lookups).toEqual([{ kind: 'machine-manager' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM mailbox').get()).toEqual({ n: 0 });
  });
});

describe('grants', () => {
  const world = { registered: [{ workspacePath: '/work/codev', explicitName: null }], running: ['/work/codev'], architectsOf: () => ['main'] };

  it("a grant naming the Machine Manager is a grant of its own scope (Issue #2105 lifts Spec 2041's refusal)", () => {
    for (const purpose of ['grant', 'revoke'] as const) {
      expect(resolveGrantTargets({ addresses: ['manager'] }, world, purpose)).toEqual({
        ok: true,
        targets: [{ scope: 'manager', workspacePath: null, architect: null }],
      });
    }
  });

  it('another Tower\'s Machine Manager is refused as leaving this Tower, as any remote address is', () => {
    expect(resolveGrantTargets({ addresses: ['afx://devvm/manager'] }, world, 'grant')).toMatchObject({
      ok: false,
      code: 'INVALID_PARAMS',
      message: expect.stringContaining('leaves this Tower'),
    });
  });
});
