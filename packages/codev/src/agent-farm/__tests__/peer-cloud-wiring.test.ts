/**
 * Spec 1967, plan phase 7: the cloud client and peer list as the running Tower wires them
 * (`peer/cloud-wiring.ts`), layer A.
 *
 * The registration is a mocked `cloud-config.json`, the database an in-memory one with the
 * real schema, and the network a stubbed `fetch`; each test loads the module afresh, so its
 * one-per-process state starts empty. What is proven:
 *
 * - a switch change is reported only while the tunnel is up and its session has a relay;
 * - each `auth_ok` notes the relay it stated and drops a pending report, and a change made
 *   after the `auth` was sent is reported then;
 * - a listing's `self.slug` becomes this Tower's name in its cloud config (G4), only for the
 *   registration the listing was for;
 * - (phase 9) the outbox: started with Tower, it resumes held mail from its rows; it is woken
 *   by an `auth_ok` and by the switch turning on, and stopped with Tower; its back-off base
 *   comes from `AF_TEST_PEER_BACKOFF_MS` only under `NODE_ENV=test`. The sender is wired to
 *   this Tower's registration and switch.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { PEER_MESSAGE_LIFETIME_MS } from '@cluesmith/codev-types';
import type { CloudConfig } from '../lib/cloud-config.js';
import type { TunnelPeerSession } from '../lib/tunnel-client.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { getOutbox, insertOutbox, writeRemoteMessaging } from '../peer/store.js';
import { encodeMessagePayload } from '../peer/contract.js';

const SELF = '01JMBP000000000000000000AA';
const DEVVM = '01JDEVVM0000000000000000AA';
/** The registration the test's tunnel session connected under: the one in its cloud config. */
const CONNECTED_AS = { serverUrl: 'http://127.0.0.1:9', towerId: SELF };

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  config: null as CloudConfig | null,
}));
vi.mock('../db/index.js', () => ({ getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: vi.fn() }));
vi.mock('../lib/cloud-config.js', () => ({
  readCloudConfig: () => (holder.config === null ? null : { ...holder.config }),
  updateCloudConfig: (apiKey: string, patch: Partial<CloudConfig>) => {
    if (holder.config === null || holder.config.api_key !== apiKey) return false;
    holder.config = { ...holder.config, ...patch };
    return true;
  },
}));

type Wiring = typeof import('../peer/cloud-wiring.js');
type Client = typeof import('../peer/cloud-client.js').CloudClient;

let wiring: Wiring;
let reportSwitch: ReturnType<typeof vi.spyOn>;
let cancelSwitchReport: ReturnType<typeof vi.spyOn>;
let logged: string[];

function session(relay: TunnelPeerSession['relay']): TunnelPeerSession {
  return { sessionId: 's1', towerId: SELF, slug: 'ana-s-mbp', relay, relayProtocols: relay === 'available' ? [1] : [] };
}

function setSwitch(state: 'on' | 'off'): void {
  writeRemoteMessaging(holder.db, state, Date.now());
}

function listingResponse(selfSlug: string): Response {
  return new Response(
    JSON.stringify({
      v: 1,
      relay: { protocols: [1] },
      self: { towerId: SELF, slug: selfSlug },
      limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 },
      towers: [{ towerId: DEVVM, slug: 'devvm', online: true, protocols: [1], remoteMessaging: 'on' }],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

beforeEach(async () => {
  holder.db = new Database(':memory:');
  holder.db.exec(GLOBAL_SCHEMA);
  holder.config = { tower_id: SELF, tower_name: 'ana-s-mbp', api_key: 'ctk_mbp', server_url: 'http://127.0.0.1:9' };
  logged = [];
  vi.resetModules();
  wiring = await import('../peer/cloud-wiring.js');
  const { CloudClient } = (await import('../peer/cloud-client.js')) as { CloudClient: Client };
  reportSwitch = vi.spyOn(CloudClient.prototype, 'reportSwitch').mockImplementation(() => {});
  cancelSwitchReport = vi.spyOn(CloudClient.prototype, 'cancelSwitchReport');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => listingResponse('ana-s-mbp'));
});

afterEach(() => {
  vi.restoreAllMocks();
  holder.db.close();
});

describe('reporting a switch change', () => {
  it('reports only while the tunnel is up and its session has a relay', () => {
    expect(wiring.reportSwitchChange('on')).toBe('tunnel-down');
    wiring.setTunnelSessionSource(() => session('null'), (level, message) => logged.push(`${level} ${message}`));
    expect(wiring.reportSwitchChange('on')).toBe('no-relay');
    wiring.setTunnelSessionSource(() => session('absent'), () => {});
    expect(wiring.reportSwitchChange('on')).toBe('no-relay');
    expect(reportSwitch).not.toHaveBeenCalled();
    wiring.setTunnelSessionSource(() => session('available'), () => {});
    expect(wiring.reportSwitchChange('on')).toBe('reporting');
    expect(reportSwitch).toHaveBeenCalledWith('on');
  });

  it('has nothing to tell without a registration, or with one the cloud removed', () => {
    wiring.setTunnelSessionSource(() => session('available'), () => {});
    holder.config = null;
    expect(wiring.reportSwitchChange('off')).toBe('not-connected');
    holder.config = { tower_id: SELF, tower_name: 'ana-s-mbp', api_key: 'k', server_url: 'http://127.0.0.1:9', deregistered_at: '2026-11-20T00:00:00Z' };
    expect(wiring.reportSwitchChange('off')).toBe('not-connected');
    expect(reportSwitch).not.toHaveBeenCalled();
  });

  it('says whether the tunnel is up from the live session', () => {
    expect(wiring.peerCloudRouteDeps().tunnelUp()).toBe(false);
    wiring.setTunnelSessionSource(() => session('available'), () => {});
    expect(wiring.peerCloudRouteDeps().tunnelUp()).toBe(true);
  });
});

describe('each auth_ok', () => {
  it('notes the relay it stated, and drops a pending report', () => {
    expect(wiring.peerCloudRouteDeps().relay()).toEqual({ state: 'unknown', why: null });
    // Stated as Tower states a switch nobody touched (Spec 2402: on), so there is nothing to report.
    wiring.onTunnelAuthOk('available', 'on', CONNECTED_AS);
    expect(cancelSwitchReport).toHaveBeenCalledTimes(1);
    expect(wiring.peerCloudRouteDeps().relay()).toEqual({ state: 'available', why: null });
    wiring.onTunnelAuthOk('absent', 'on', CONNECTED_AS);
    expect(wiring.peerCloudRouteDeps().relay()).toEqual({ state: 'none', why: 'old-cloud' });
    expect(cancelSwitchReport).toHaveBeenCalledTimes(2);
    expect(reportSwitch).not.toHaveBeenCalled();
  });

  it('does nothing for an auth_ok from a connection made under a registration since replaced', () => {
    wiring.setTunnelSessionSource(() => null, (level, message) => logged.push(`${level} ${message}`));
    setSwitch('on');
    holder.config = { tower_id: '01JOTHER00000000000000000A', tower_name: 'other', api_key: 'ctk_other', server_url: 'https://cloud.example' };
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    expect(wiring.peerCloudRouteDeps().relay()).toEqual({ state: 'unknown', why: null });
    expect(cancelSwitchReport).not.toHaveBeenCalled();
    expect(reportSwitch).not.toHaveBeenCalled();
    expect(logged).toEqual(['INFO Peer: a connection made under a registration since replaced answered; its relay state is not taken in']);
  });

  /** Listing calls made through the stubbed fetch so far. */
  const listingCalls = () => vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith('/api/peer/towers')).length;
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('fetches the peer list once after an auth_ok that states a relay, within the call budget (Spec 2125)', async () => {
    wiring.setTunnelSessionSource(() => null, (level, message) => logged.push(`${level} ${message}`));
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    await settle();
    expect(listingCalls()).toBe(1);
    // The listing it fetched is the cached one now.
    expect(wiring.peerCloud().list.cached().towers.map((t) => t.slug)).toEqual(['devvm']);
    // A second auth_ok within the budget makes no second call, and logs nothing for it.
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    await settle();
    expect(listingCalls()).toBe(1);
    expect(logged).toEqual([]);
  });

  it('fetches nothing after an auth_ok without a relay, or one from a replaced registration', async () => {
    for (const relay of ['null', 'absent', 'unsupported', 'malformed', 'insecure', 'not-stated'] as const) {
      wiring.onTunnelAuthOk(relay, 'off', CONNECTED_AS);
    }
    holder.config = { tower_id: '01JOTHER00000000000000000A', tower_name: 'other', api_key: 'ctk_other', server_url: 'http://127.0.0.1:9' };
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    await settle();
    expect(listingCalls()).toBe(0);
  });

  it('logs a failed fetch after an auth_ok, and changes nothing else', async () => {
    wiring.setTunnelSessionSource(() => null, (level, message) => logged.push(`${level} ${message}`));
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      throw new TypeError('fetch failed');
    });
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    await vi.waitFor(() => expect(logged).toEqual([
      'INFO Peer: the peer list could not be fetched after connecting (cloud-unreachable); the cached list stands',
    ]));
    expect(wiring.peerCloudRouteDeps().relay()).toEqual({ state: 'available', why: null });
    expect(cancelSwitchReport).toHaveBeenCalledTimes(1);
  });

  it('reports a change made after the auth was sent, and only to a cloud with a relay', () => {
    setSwitch('on');
    wiring.onTunnelAuthOk('available', 'on', CONNECTED_AS);
    expect(reportSwitch).not.toHaveBeenCalled();
    wiring.onTunnelAuthOk('null', 'off', CONNECTED_AS);
    wiring.onTunnelAuthOk('available', null, CONNECTED_AS);
    expect(reportSwitch).not.toHaveBeenCalled();
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    expect(reportSwitch).toHaveBeenCalledExactlyOnceWith('on');
  });
});

describe("this Tower's own name from its peer list (G4)", () => {
  it("writes the listing's self.slug into the cloud config, and logs the change", async () => {
    wiring.setTunnelSessionSource(() => null, (level, message) => logged.push(`${level} ${message}`));
    vi.mocked(globalThis.fetch).mockImplementation(async () => listingResponse('ana-laptop'));
    expect(await wiring.peerCloudRouteDeps().refreshListing()).toMatchObject({ fresh: true, problem: null });
    expect(holder.config?.tower_name).toBe('ana-laptop');
    expect(logged).toEqual(['INFO Codev Cloud identity changed: slug "ana-s-mbp" → "ana-laptop" (from its peer list)']);
  });

  it('leaves alone a registration for another Tower written while the call was out', async () => {
    wiring.setTunnelSessionSource(() => null, (level, message) => logged.push(`${level} ${message}`));
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      holder.config = { tower_id: '01JOTHER00000000000000000A', tower_name: 'other', api_key: 'ctk_other', server_url: 'http://127.0.0.1:9' };
      return listingResponse('ana-laptop');
    });
    expect(await wiring.peerCloudRouteDeps().refreshListing()).toMatchObject({ fresh: false, problem: 'registration-changed' });
    expect(holder.config?.tower_name).toBe('other');
    expect(logged).toEqual(["INFO Peer: this Tower's Codev Cloud registration changed while its peer list was fetched; that answer is not used"]);
  });
});

describe('the outbox and the sender, as Tower runs them (phase 9)', () => {
  type OutboxClass = typeof import('../peer/outbox.js').Outbox;
  let outboxClass: OutboxClass;

  beforeEach(async () => {
    ({ Outbox: outboxClass } = (await import('../peer/outbox.js')) as { Outbox: OutboxClass });
  });

  function heldRow(messageId: string, sentAt = Date.now()): void {
    const payload = encodeMessagePayload({
      sentAt,
      to: { workspace: 'codev', kind: 'architect', name: 'local' },
      from: { workspace: 'codev', kind: 'architect', name: 'main' },
      body: 'CI is green',
    });
    if (!payload.ok) throw new Error(payload.reason);
    insertOutbox(
      holder.db,
      {
        messageId,
        peerTowerId: DEVVM,
        toAddress: 'afx://devvm/codev:architect:local',
        fromAddress: 'codev:architect:main',
        payload: payload.bytes,
        sentAt,
        fromWorkspacePath: '/work/codev',
        fromAgent: 'architect:main',
      },
      Date.now(),
    );
  }

  it('resumes held mail from its rows when Tower starts it, and tells what shows held mail', async () => {
    setSwitch('on');
    heldRow('5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c01');
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        new Response(JSON.stringify({ v: 1, outcome: 'delivered' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-codev-peer-outcome': 'delivered' },
        }),
    );
    const onChanged = vi.fn();
    wiring.startPeerOutbox(onChanged, () => {});
    await vi.waitFor(() => expect(getOutbox(holder.db, '5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c01')?.state).toBe('accepted'));
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit];
    expect(String(url)).toBe('http://127.0.0.1:9/api/peer/relay');
    expect((init.headers as Record<string, string>)['x-codev-peer-to']).toBe(DEVVM);
    expect(onChanged).toHaveBeenCalled();
    wiring.shutdownPeerCloud();
  });

  it('a held message refused on a retry is told to the agent that sent it, in the words a send would have had', async () => {
    setSwitch('on');
    heldRow('5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c03');
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        new Response(JSON.stringify({ v: 1, outcome: 'refused', reason: 'no-such-agent', detail: 'words of the peer' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-codev-peer-outcome': 'refused' },
        }),
    );
    const notify = vi.fn();
    wiring.startPeerOutbox(() => {}, notify);
    await vi.waitFor(() => expect(getOutbox(holder.db, '5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c03')?.state).toBe('refused'));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ workspacePath: '/work/codev', agent: 'architect:main' }, expect.any(String));
    const sentAt = new Date(getOutbox(holder.db, '5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c03')!.sentAt).toISOString();
    expect(notify.mock.calls[0][1]).toBe(
      [
        `Not delivered: the message from architect:main to afx://devvm/codev:architect:local (id 5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c03, sent ${sentAt}).`,
        'Refused by devvm: it has no agent codev:architect:local.',
        'It was held on this Tower until now, and is not sent again. Its text: afx inbox show 5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c03',
      ].join('\n'),
    );
    wiring.shutdownPeerCloud();
  });

  it("Issue #2105: the Machine Manager's held message refused by a Tower too old for it is told to it, in machine scope", async () => {
    setSwitch('on');
    const id = '5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c05';
    const sentAt = Date.now();
    const payload = encodeMessagePayload({ sentAt, to: { kind: 'machine-manager' }, from: { kind: 'machine-manager' }, body: 'how loaded is devvm?' });
    if (!payload.ok) throw new Error(payload.reason);
    insertOutbox(
      holder.db,
      { messageId: id, peerTowerId: DEVVM, toAddress: 'afx://devvm/manager', fromAddress: 'manager', payload: payload.bytes, sentAt, fromWorkspacePath: 'unknown', fromAgent: 'manager' },
      sentAt,
    );
    // A Tower since Spec 2041 and before Issue #2105 refuses a Machine Manager recipient so.
    vi.mocked(globalThis.fetch).mockImplementation(
      async () =>
        new Response(JSON.stringify({ v: 1, outcome: 'refused', reason: 'not-addressable' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-codev-peer-outcome': 'refused' },
        }),
    );
    const notify = vi.fn();
    wiring.startPeerOutbox(() => {}, notify);
    await vi.waitFor(() => expect(getOutbox(holder.db, id)?.state).toBe('refused'));
    expect(getOutbox(holder.db, id)?.lastReason).toBe('peer-too-old');
    expect(notify.mock.calls).toEqual([
      [
        { workspacePath: null, agent: 'manager' },
        [
          `Not delivered: the message from manager to afx://devvm/manager (id ${id}, sent ${new Date(sentAt).toISOString()}).`,
          "devvm runs a Codev too old to carry the Machine Manager's address. Update Codev on devvm; nothing was delivered.",
          `It was held on this Tower until now, and is not sent again. Its text: afx inbox show ${id}`,
        ].join('\n'),
      ],
    ]);
    wiring.shutdownPeerCloud();
  });

  it('a held message that expires is told the same way, in the words a send that expired would have had', () => {
    setSwitch('on');
    const id = '5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c04';
    const sentAt = Date.now() - PEER_MESSAGE_LIFETIME_MS;
    heldRow(id, sentAt);
    const notify = vi.fn();
    wiring.startPeerOutbox(() => {}, notify);
    expect(getOutbox(holder.db, id)?.state).toBe('expired');
    expect(notify.mock.calls).toEqual([
      [
        { workspacePath: '/work/codev', agent: 'architect:main' },
        [
          `Not delivered: the message from architect:main to afx://devvm/codev:architect:local (id ${id}, sent ${new Date(sentAt).toISOString()}).`,
          'The message expired on this Tower before it could be sent.',
          `It was held on this Tower until now, and is not sent again. Its text: afx inbox show ${id}`,
        ].join('\n'),
      ],
    ]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    wiring.shutdownPeerCloud();
  });

  it('is woken by an auth_ok it takes in and by the switch turning on; neither before Tower starts it', () => {
    const wake = vi.spyOn(outboxClass.prototype, 'wake');
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    wiring.peerCloudRouteDeps().wakeOutbox();
    expect(wake).not.toHaveBeenCalled();

    wiring.startPeerOutbox(() => {}, () => {});
    const atStart = wake.mock.calls.length;
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    wiring.peerCloudRouteDeps().wakeOutbox();
    expect(wake.mock.calls.length - atStart).toBe(2);

    // An auth_ok from a connection under a registration since replaced wakes nothing.
    holder.config = { tower_id: '01JOTHER00000000000000000A', tower_name: 'other', api_key: 'ctk_other', server_url: 'http://127.0.0.1:9' };
    wiring.onTunnelAuthOk('available', 'off', CONNECTED_AS);
    expect(wake.mock.calls.length - atStart).toBe(2);
    wiring.shutdownPeerCloud();
  });

  it('is stopped with Tower: nothing more is sent', async () => {
    const stop = vi.spyOn(outboxClass.prototype, 'stop');
    wiring.startPeerOutbox(() => {}, () => {});
    wiring.shutdownPeerCloud();
    expect(stop).toHaveBeenCalledTimes(1);
    setSwitch('on');
    heldRow('5b0e7a44-6a0b-4b8e-9c55-2f1e0b9d7c02');
    wiring.peerCloudRouteDeps().wakeOutbox();
    await new Promise((resolve) => setImmediate(resolve));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('gives the sender this Tower\'s registration and switch', async () => {
    setSwitch('off');
    const result = await wiring.peerSender().send({
      to: { tower: 'devvm', workspace: 'codev', kind: 'architect', name: 'local' },
      body: 'hello',
      options: { raw: false, interrupt: false, noEnter: false, delay: false },
      from: { workspacePath: '/work/codev', agent: 'architect:main', address: { workspace: 'codev', kind: 'architect', name: 'main' }, isBuilder: false },
    });
    expect(result).toMatchObject({
      outcome: 'refused',
      reason: 'remote-off',
      message: 'Remote messaging is off on this Tower (ana-s-mbp). A human turns it on with: afx peer on',
    });
    const own = await wiring.peerSender().send({
      to: { tower: 'ana-s-mbp', workspace: 'codev', kind: 'architect' },
      body: 'hello',
      options: { raw: false, interrupt: false, noEnter: false, delay: false },
      from: { workspacePath: '/work/codev', agent: null, address: null, isBuilder: false },
    });
    expect(own).toEqual({ outcome: 'local', address: { workspace: 'codev', kind: 'architect' } });
  });

  describe('the back-off base', () => {
    it('is the protocol\'s unless a test Tower sets AF_TEST_PEER_BACKOFF_MS', () => {
      expect(wiring.outboxBackoffBaseMs({ NODE_ENV: 'test' })).toBeUndefined();
      expect(wiring.outboxBackoffBaseMs({ NODE_ENV: 'production', AF_TEST_PEER_BACKOFF_MS: '50' })).toBeUndefined();
      expect(wiring.outboxBackoffBaseMs({ AF_TEST_PEER_BACKOFF_MS: '50' })).toBeUndefined();
      expect(wiring.outboxBackoffBaseMs({ NODE_ENV: 'test', AF_TEST_PEER_BACKOFF_MS: '50' })).toBe(50);
    });

    it.each(['0', '-5', 'abc', '1.5', '', '05'])('fails loudly on %j', (value) => {
      expect(() => wiring.outboxBackoffBaseMs({ NODE_ENV: 'test', AF_TEST_PEER_BACKOFF_MS: value })).toThrow(
        /AF_TEST_PEER_BACKOFF_MS must be a positive whole number of milliseconds/,
      );
    });
  });

  describe('the tunnel\'s stable window (Issue #2180)', () => {
    it('is the client\'s own unless a test Tower sets AF_TEST_TUNNEL_STABLE_MS', () => {
      expect(wiring.tunnelStableMs({ NODE_ENV: 'test' })).toBeUndefined();
      expect(wiring.tunnelStableMs({ NODE_ENV: 'production', AF_TEST_TUNNEL_STABLE_MS: '1' })).toBeUndefined();
      expect(wiring.tunnelStableMs({ AF_TEST_TUNNEL_STABLE_MS: '1' })).toBeUndefined();
      expect(wiring.tunnelStableMs({ NODE_ENV: 'test', AF_TEST_TUNNEL_STABLE_MS: '1' })).toBe(1);
    });

    it('fails loudly on a value that is not a positive whole number', () => {
      expect(() => wiring.tunnelStableMs({ NODE_ENV: 'test', AF_TEST_TUNNEL_STABLE_MS: '0' })).toThrow(
        /AF_TEST_TUNNEL_STABLE_MS must be a positive whole number of milliseconds/,
      );
    });
  });
});
