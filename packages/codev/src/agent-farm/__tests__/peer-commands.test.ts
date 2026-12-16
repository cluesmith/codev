/**
 * Spec 1967, phase 4: `afx peer on|off|grants|grant|revoke|limits`, end to end in-process.
 *
 * Each command runs against the real peer route handler, served over HTTP on a loopback port
 * by a throwaway server, with a temporary database and a hand-built world of workspaces and
 * architects. The client is the SDK's own `TowerClient`, so the request and response types
 * are exercised as they cross the wire. Nothing here touches the live Tower or the real cloud.
 *
 * What is proven: a fresh install is off with no grants; turning remote messaging on and
 * adding a grant need the human flag, refuse without it, and change nothing then; neither is
 * accepted from the tunnel; `off` and `revoke` need no flag; a grant's mode defaults to
 * deliver, `--hold` holds, both together are refused, and `afx peer grants` shows the mode;
 * grants for an unregistered workspace or a missing architect are refused when made; a grant
 * whose architect has gone matches nothing and says so; and `afx peer limits` shows this
 * Tower's limits, with a short record retention used as 30 days.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { TowerClient } from '@cluesmith/codev-sdk/tower-client';
import type { PeerCloudRelay, PeerListingTower, PeerListProblem, PeerQueuePause, PeerSwitchReport, PeerSwitchState } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as store from '../peer/store.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import {
  peerCoordinator,
  peerCoordinatorAllow,
  peerCoordinatorDeny,
  peerGrant,
  peerGrants,
  peerLimits,
  peerList,
  peerLog,
  peerOff,
  peerOn,
  peerRevoke,
  subjectFromWords,
  type PeerDeps,
} from '../commands/peer.js';
import { questionLines, type ConsentIO } from '../commands/coordinator-consent.js';
import * as mailbox from '../db/mailbox.js';
import * as receiver from '../peer/receiver.js';
import { observeCoordinator } from '../peer/coordinator.js';
import { setSwitch } from '../peer/switch.js';
import { renderTowerRemoteMessaging } from '../commands/peer-status.js';
import { logger } from '../utils/logger.js';
import { PEER_RUN_MARK_LENGTH } from '../peer/outbox.js';
import { encodeMessagePayload } from '../peer/contract.js';
import type { PeerCoordinatorVia, PeerLogResponse, PeerOutboxResponse, PeerStatusResponse } from '@cluesmith/codev-types';
import { resolvePeerSettings, type CodevConfig } from '../../lib/config.js';
import type { RegisteredWorkspace } from '../utils/workspace-address.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);
const CODEV = '/work/codev';
const OTHER = '/work/other';
const MBP = '01JMBP000000000000000000AA';
const DEVVM = '01JDEVVM0000000000000000AA';
/** The registration the harness's listings were fetched under (the cloud stub holds none to it). */
const FETCHED_FOR = 'https://cloud.example 01JSELF0000000000000000AAA';

/**
 * The cloud behind the routes, as a test sets it: what a refresh comes to (by default the
 * cached list, the cloud unreachable), the relay, the tunnel, and what a switch report does.
 * `peer-list.test.ts` runs the same routes against the stand-in relay.
 */
interface CloudStub {
  refreshProblem: PeerListProblem | null;
  retryAfterSec: number | null;
  /** Run before a refresh answers, as a fetched listing would be written. */
  onRefresh: (() => void) | null;
  refreshes: number;
  relay: PeerCloudRelay;
  tunnelUp: boolean;
  report: PeerSwitchReport | 'throws';
  reported: PeerSwitchState[];
  /** How many times the outbox was woken (Spec 1967, phase 9). */
  wakes: number;
  /** Why the outbox's queues are paused, and which message's call is in flight (phase 11). */
  paused: PeerQueuePause | null;
  inFlight: string | null;
  /** The registration this Tower holds, as a listing scope, or null when it holds none (Spec 2125). */
  registration: string | null;
}

interface Harness {
  cloud: CloudStub;
  logged: string[];
  db: Database.Database;
  architects: Map<string, string[]>;
  registered: RegisteredWorkspace[];
  config: { value: CodevConfig };
  printed: string[];
  deps: PeerDeps;
  client: TowerClient;
  port: number;
  /** Calls straight to the route, for what the CLI never sends. */
  raw(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
  clock: { now: number };
}

let harness: Harness;
let server: http.Server;
let dir: string;

function tower(towerId: string, slug: string): PeerListingTower {
  return { towerId, slug, online: true, protocols: [1], remoteMessaging: 'on' };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'peer-commands-'));
  // In memory: on Windows, creating the schema on disk for every test takes seconds (Issue #2298).
  const db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  // This Tower has listed its peers once (phase 7 fetches the listing; here it is seeded).
  store.writeListing(db, { relay: { protocols: [1] }, limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 }, towers: [tower(MBP, 'mbp'), tower(DEVVM, 'devvm')], fetchedFor: FETCHED_FOR }, T0);

  const architects = new Map<string, string[]>([
    [CODEV, ['main', 'local']],
    [OTHER, ['main']],
  ]);
  const registered: RegisteredWorkspace[] = [
    { workspacePath: CODEV, explicitName: null },
    { workspacePath: OTHER, explicitName: null },
  ];
  const config = { value: {} as CodevConfig };
  const clock = { now: T0 + 60_000 };
  const cloud: CloudStub = {
    refreshProblem: 'cloud-unreachable',
    retryAfterSec: null,
    onRefresh: null,
    refreshes: 0,
    relay: { state: 'available', why: null },
    tunnelUp: true,
    report: 'reporting',
    reported: [],
    wakes: 0,
    paused: null,
    inFlight: null,
    registration: FETCHED_FOR,
  };
  const logged: string[] = [];
  const deps: PeerRouteDeps = {
    db: () => db,
    now: () => clock.now,
    world: () => ({ registered, running: [CODEV, OTHER], architectsOf: (ws) => architects.get(ws) ?? [] }),
    reads: NO_READS,
    ownTower: () => ({ name: 'ana-s-mbp', towerId: '01JSELF0000000000000000AAA' }),
    settings: () => resolvePeerSettings(config.value),
    cloud: () => ({
      scopeToRegistration: () => {},
      refreshListing: async () => {
        cloud.refreshes++;
        cloud.onRefresh?.();
        const fresh = cloud.refreshProblem === null;
        return { fresh, problem: cloud.refreshProblem, retryAfterSec: cloud.retryAfterSec, listing: store.readListing(db) };
      },
      relay: () => cloud.relay,
      tunnelUp: () => cloud.tunnelUp,
      reportSwitch: (state) => {
        if (cloud.report === 'throws') throw new Error('cloud-config.json is not valid JSON');
        cloud.reported.push(state);
        return cloud.report;
      },
      wakeOutbox: () => {
        cloud.wakes++;
      },
      outbox: () => ({ inFlightFor: () => cloud.inFlight, pausedBecause: () => cloud.paused }),
      registration: () => cloud.registration,
      show: async () => {
        throw new Error('peer-discovery.test.ts drives afx peer show');
      },
      read: async () => {
        throw new Error('machine-commands.test.ts drives afx machine --tower');
      },
    }),
    log: (level, message) => logged.push(`${level} ${message}`),
  };
  const handler = createPeerRouteHandler(deps);
  server = http.createServer((req, res) => {
    void handler(req, res, new URL(req.url ?? '/', 'http://127.0.0.1'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const client = new TowerClient({ host: '127.0.0.1', port });
  const printed: string[] = [];
  harness = {
    cloud,
    logged,
    db,
    architects,
    registered,
    config,
    printed,
    client,
    port,
    clock,
    deps: {
      client,
      out: {
        success: (m) => printed.push(`[ok] ${m}`),
        info: (m) => printed.push(`[info] ${m}`),
        warn: (m) => printed.push(`[warn] ${m}`),
        line: (t) => printed.push(t),
      },
    },
    async raw(method, path, body, headers = {}) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
  };
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  harness.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const HUMAN = { humanApproved: true } as const;

/** Run a command and return what it printed, or the refusal it threw. */
async function run(command: (deps: PeerDeps) => Promise<void>): Promise<{ printed: string[]; error: string | null }> {
  harness.printed.length = 0;
  try {
    await command(harness.deps);
    return { printed: [...harness.printed], error: null };
  } catch (err) {
    return { printed: [...harness.printed], error: (err as Error).message };
  }
}

describe('a fresh install', () => {
  it('is off, holds no grant, and says how to change either', async () => {
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
    const shown = await run((d) => peerGrants({}, d));
    expect(shown).toEqual({
      error: null,
      printed: [
        'Remote messaging: off — no grant applies until a human turns it on with: afx peer on',
        'No grants: no Tower may message this Tower. Allow one with: afx peer grant <tower> <recipients>',
      ],
    });
  });
});

describe('afx peer on / off', () => {
  it('refuses to turn remote messaging on without the human flag, before asking Tower, and changes nothing', async () => {
    const refused = await run((d) => peerOn({}, d));
    expect(refused.error).toBe(
      "Turning remote messaging on is a human's decision. A human runs: afx peer on --a-human-explicitly-approved-this",
    );
    expect(store.readRemoteMessaging(harness.db)).toEqual({ state: 'off', changedAt: null });
  });

  it('is refused by Tower too when the request does not carry the approval', async () => {
    for (const body of [{ state: 'on' }, { state: 'on', humanApproved: false }]) {
      const answer = await harness.raw('PUT', '/api/peer/switch', body);
      expect(answer.status).toBe(403);
      expect(answer.body.error).toBe('HUMAN_APPROVAL_REQUIRED');
    }
    expect(store.readRemoteMessaging(harness.db)).toEqual({ state: 'off', changedAt: null });
  });

  it('turns it on with the flag, as walkthrough step 2 prints, and says so when it already was', async () => {
    const on = await run((d) => peerOn(HUMAN, d));
    expect(on).toEqual({
      error: null,
      printed: ['[ok] Remote messaging is on for ana-s-mbp. No Tower may message it yet. Allow one with: afx peer grant <tower> …'],
    });
    expect(store.readRemoteMessaging(harness.db)).toEqual({ state: 'on', changedAt: harness.clock.now });

    harness.clock.now += 5000;
    const again = await run((d) => peerOn(HUMAN, d));
    expect(again.printed[0]).toContain('Remote messaging was already on for ana-s-mbp.');
    expect(store.readRemoteMessaging(harness.db).changedAt).toBe(T0 + 60_000);
  });

  // Spec 1967, phase 9: mail held here while the switch was off paused, and may leave now.
  it('wakes the outbox when, and only when, the switch turns on', async () => {
    await run((d) => peerOn(HUMAN, d));
    expect(harness.cloud.wakes).toBe(1);
    await run((d) => peerOn(HUMAN, d));
    await run((d) => peerOff({}, d));
    await run((d) => peerOff({}, d));
    expect(harness.cloud.wakes).toBe(1);
    await run((d) => peerOn(HUMAN, d));
    expect(harness.cloud.wakes).toBe(2);
  });

  it('turns it off with no flag, and says how many grants apply when turned back on', async () => {
    await run((d) => peerOn(HUMAN, d));
    expect(await run((d) => peerOff({}, d))).toEqual({
      error: null,
      printed: ['[ok] Remote messaging is off for ana-s-mbp. It sends nothing to other Towers and accepts nothing from them.'],
    });
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
    expect((await run((d) => peerOff({}, d))).printed).toEqual(['[ok] Remote messaging was already off for ana-s-mbp.']);

    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local'], ...HUMAN }, d));
    expect((await run((d) => peerOn(HUMAN, d))).printed).toEqual([
      '[ok] Remote messaging is on for ana-s-mbp. One grant applies: afx peer grants',
    ]);
  });

  it('refuses turning it on through the tunnel, flag or no flag, and lets it be turned off that way', async () => {
    const tunnel = { 'x-codev-tunnel-proxy': '1' };
    const answer = await harness.raw('PUT', '/api/peer/switch', { state: 'on', humanApproved: true }, tunnel);
    expect(answer).toMatchObject({ status: 403, body: { error: 'NOT_OVER_TUNNEL' } });
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');

    await run((d) => peerOn(HUMAN, d));
    expect((await harness.raw('PUT', '/api/peer/switch', { state: 'off' }, tunnel)).status).toBe(200);
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
  });

  it('takes any value of the tunnel marker as the tunnel', async () => {
    const answer = await harness.raw('PUT', '/api/peer/switch', { state: 'on', humanApproved: true }, { 'x-codev-tunnel-proxy': 'yes' });
    expect(answer).toMatchObject({ status: 403, body: { error: 'NOT_OVER_TUNNEL' } });
  });

  it('refuses a malformed switch request', async () => {
    expect((await harness.raw('PUT', '/api/peer/switch', { state: 'maybe' })).body.error).toBe('INVALID_PARAMS');
    expect((await harness.raw('PUT', '/api/peer/switch', ['on'])).body.error).toBe('INVALID_PARAMS');
    expect((await harness.raw('POST', '/api/peer/switch', { state: 'off' })).status).toBe(405);
  });
});

describe('afx peer grant', () => {
  it('refuses without the human flag, before asking Tower, and stores nothing', async () => {
    const refused = await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local'] }, d));
    expect(refused.error).toBe(
      "Adding a grant is a human's decision. A human runs: afx peer grant mbp … --a-human-explicitly-approved-this",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('is refused by Tower too without the approval, and from the tunnel even with it', async () => {
    const request = { tower: 'mbp', addresses: ['codev:architect:local'] };
    expect(await harness.raw('POST', '/api/peer/grants', request)).toMatchObject({ status: 403, body: { error: 'HUMAN_APPROVAL_REQUIRED' } });
    expect(
      await harness.raw('POST', '/api/peer/grants', { ...request, humanApproved: true }, { 'x-codev-tunnel-proxy': '1' }),
    ).toMatchObject({ status: 403, body: { error: 'NOT_OVER_TUNNEL' } });
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('adds a deliver grant by default, as walkthrough step 4 prints, and afx peer grants shows its mode', async () => {
    await run((d) => peerOn(HUMAN, d));
    const granted = await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local'], ...HUMAN }, d));
    expect(granted).toEqual({
      error: null,
      printed: ['[ok] mbp (your Tower) may message codev:architect:local on this Tower. Messages are delivered directly.'],
    });
    expect(store.listGrants(harness.db)).toMatchObject([
      { peerTowerId: MBP, scope: 'architect', workspacePath: CODEV, architect: 'local', mode: 'deliver' },
    ]);
    expect((await run((d) => peerGrants({}, d))).printed).toEqual([
      'Remote messaging: on',
      'TOWER  MAY MESSAGE            MODE',
      'mbp    codev:architect:local  deliver',
    ]);
  });

  it('adds a hold-for-release grant with --hold, and shows it', async () => {
    const granted = await run((d) => peerGrant({ tower: 'devvm', workspace: 'codev', hold: true, ...HUMAN }, d));
    expect(granted.printed[0]).toBe('[ok] devvm (your Tower) may message every architect in codev on this Tower. Messages are held for release.');
    expect(granted.printed[1]).toBe(
      '[info] Remote messaging is off on this Tower: nothing arrives until a human turns it on with: afx peer on',
    );
    expect(store.listGrants(harness.db)).toMatchObject([{ peerTowerId: DEVVM, scope: 'architects', mode: 'hold' }]);
    expect((await run((d) => peerGrants({ tower: 'devvm' }, d))).printed).toContain(
      'devvm  every architect in codev  hold for release',
    );
  });

  it('accepts --deliver as the default spelled out, and refuses --deliver with --hold, changing nothing', async () => {
    await run((d) => peerGrant({ tower: 'mbp', all: true, deliver: true, ...HUMAN }, d));
    expect(store.listGrants(harness.db)).toMatchObject([{ scope: 'all', mode: 'deliver' }]);
    const both = await run((d) => peerGrant({ tower: 'mbp', all: true, deliver: true, hold: true, ...HUMAN }, d));
    expect(both.error).toBe('Choose one mode: --deliver (the default) or --hold, not both.');
    expect(store.listGrants(harness.db)).toMatchObject([{ scope: 'all', mode: 'deliver' }]);
  });

  it('changes the mode of a grant that exists, and says when nothing changed', async () => {
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect'], ...HUMAN }, d));
    harness.clock.now += 1000;
    const held = await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect'], hold: true, ...HUMAN }, d));
    expect(held.printed[0]).toBe('[ok] mbp (your Tower) may still message codev:architect on this Tower. Messages are now held for release.');
    const [stored] = store.listGrants(harness.db);
    expect(stored).toMatchObject({ scope: 'front-door', mode: 'hold', createdAt: T0 + 60_000, updatedAt: T0 + 61_000 });
    const same = await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect'], hold: true, ...HUMAN }, d));
    expect(same.printed[0]).toBe('[ok] mbp (your Tower) already may message codev:architect on this Tower. Messages are held for release.');
  });

  it('adds several grants in one request, all or nothing', async () => {
    const refused = await run((d) =>
      peerGrant({ tower: 'mbp', addresses: ['codev:architect:local', 'codev:architect:ghost'], ...HUMAN }, d),
    );
    expect(refused.error).toContain("Architect 'ghost' is not registered in workspace 'codev'");
    expect(store.listGrants(harness.db)).toEqual([]);
    const both = await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local', 'other:architect'], ...HUMAN }, d));
    expect(both.printed[0]).toBe(
      '[ok] mbp (your Tower) may message codev:architect:local, other:architect on this Tower. Messages are delivered directly.',
    );
    expect(store.listGrants(harness.db)).toHaveLength(2);
  });

  it('refuses a grant for a workspace that is not registered, or an architect that does not exist', async () => {
    for (const options of [
      { addresses: ['nosuch:architect:main'] },
      { workspace: 'nosuch' },
      { addresses: ['codev:architect:ghost'] },
    ]) {
      const refused = await run((d) => peerGrant({ tower: 'mbp', ...options, ...HUMAN }, d));
      expect(refused.error).toMatch(/not registered|No workspace/);
    }
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('refuses a builder, an unknown Tower, a former name, another owner\'s Tower and this Tower', async () => {
    const cases: Array<[Parameters<typeof peerGrant>[0], string]> = [
      [{ tower: 'mbp', addresses: ['codev:builder-spir-1'], ...HUMAN }, 'builders are covered only by --all'],
      [{ tower: 'nas', all: true, ...HUMAN }, "No Tower named 'nas' is in this Tower's peer list"],
      [{ tower: 'sam@studio', all: true, ...HUMAN }, 'Towers of other owners (sam@studio) are not available yet'],
      [{ tower: 'ana-s-mbp', all: true, ...HUMAN }, "'ana-s-mbp' is this Tower"],
      [{ tower: 'mbp', ...HUMAN }, 'Name what the Tower may message'],
    ];
    for (const [options, message] of cases) {
      expect((await run((d) => peerGrant(options, d))).error).toContain(message);
    }
    store.writeListing(harness.db, { relay: { protocols: [1] }, limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 }, towers: [tower(MBP, 'laptop')], fetchedFor: FETCHED_FOR }, T0 + 1);
    expect((await run((d) => peerGrant({ tower: 'mbp', all: true, ...HUMAN }, d))).error).toBe(
      "'mbp' is a former name of the Tower now called 'laptop'. Name it 'laptop'. (UNKNOWN_TOWER)",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });
});

describe('a refusal that quotes the request', () => {
  it('replaces control, format and separator characters, and keeps letters of any script', async () => {
    const rlo = String.fromCodePoint(0x202e);
    const zwj = String.fromCodePoint(0x200d);
    const lineSeparator = String.fromCodePoint(0x2028);
    const cases = [
      { addresses: [`codev:architect:${rlo}niam`] },
      { workspace: `caf\u00e9${zwj}${lineSeparator}` },
    ];
    for (const recipients of cases) {
      const answer = await harness.raw('POST', '/api/peer/grants', { tower: 'mbp', humanApproved: true, ...recipients });
      expect(answer).toMatchObject({ status: 404, body: { error: 'NOT_FOUND' } });
      const message = answer.body.message as string;
      for (const unsafe of [rlo, zwj, lineSeparator]) expect(message).not.toContain(unsafe);
      expect(message).toContain('?');
    }
    const accented = await harness.raw('POST', '/api/peer/grants', { tower: 'mbp', humanApproved: true, workspace: 'caf\u00e9' });
    expect(accented.body.message).toContain('caf\u00e9');
    expect(store.listGrants(harness.db)).toEqual([]);
  });
});

describe('afx peer grants', () => {
  it('shows a grant whose architect has gone as matching nothing, and as applying again when the name returns', async () => {
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local'], ...HUMAN }, d));
    harness.architects.set(CODEV, ['main']);
    const gone = await run((d) => peerGrants({}, d));
    expect(gone.printed).toContain('mbp    codev:architect:local  deliver  matches nothing: architect local is not registered in codev');
    harness.architects.set(CODEV, ['main', 'local']);
    expect((await run((d) => peerGrants({}, d))).printed).toContain('mbp    codev:architect:local  deliver');
  });

  it('shows where a front door leads now, and that overlapping grants hold if any holds', async () => {
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect'], ...HUMAN }, d));
    await run((d) => peerGrant({ tower: 'mbp', all: true, hold: true, ...HUMAN }, d));
    const shown = (await run((d) => peerGrants({ tower: 'mbp' }, d))).printed;
    expect(shown).toContain('mbp    codev:architect (now main)  deliver');
    expect(shown).toContain('Where grants for one Tower overlap, its messages are held for release if any of them holds them.');
  });

  it('lists one Tower by name, and says when it has none', async () => {
    await run((d) => peerGrant({ tower: 'devvm', all: true, ...HUMAN }, d));
    expect((await run((d) => peerGrants({ tower: 'mbp' }, d))).printed[1]).toBe(
      'No grants for mbp: it may not message this Tower. Allow it with: afx peer grant mbp <recipients>',
    );
  });
});

describe('afx peer revoke', () => {
  beforeEach(async () => {
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local', 'codev:architect'], ...HUMAN }, d));
    await run((d) => peerGrant({ tower: 'devvm', all: true, ...HUMAN }, d));
  });

  it('removes one grant with no flag', async () => {
    expect(await run((d) => peerRevoke({ tower: 'mbp', addresses: ['codev:architect:local'] }, d))).toEqual({
      error: null,
      printed: ['[ok] mbp may no longer message codev:architect:local on this Tower.'],
    });
    expect(store.listGrants(harness.db, MBP)).toMatchObject([{ scope: 'front-door' }]);
  });

  it('removes every grant for a Tower when none is named, and leaves other Towers alone', async () => {
    expect((await run((d) => peerRevoke({ tower: 'mbp' }, d))).printed).toEqual([
      '[ok] Removed all 2 grants for mbp: it may no longer message this Tower.',
    ]);
    expect(store.listGrants(harness.db, MBP)).toEqual([]);
    expect(store.listGrants(harness.db, DEVVM)).toHaveLength(1);
    expect((await run((d) => peerRevoke({ tower: 'devvm', all: true }, d))).printed).toEqual([
      '[ok] devvm may no longer message everything on this Tower.',
    ]);
  });

  it('removes a grant whose architect has gone', async () => {
    harness.architects.set(CODEV, ['main']);
    expect((await run((d) => peerRevoke({ tower: 'mbp', addresses: ['codev:architect:local'] }, d))).error).toBeNull();
    expect(store.listGrants(harness.db, MBP)).toMatchObject([{ scope: 'front-door' }]);
  });

  it('finds the grants of a renamed Tower by its former name', async () => {
    store.writeListing(harness.db, { relay: { protocols: [1] }, limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 }, towers: [tower(MBP, 'laptop'), tower(DEVVM, 'devvm')], fetchedFor: FETCHED_FOR }, T0 + 1);
    expect((await run((d) => peerRevoke({ tower: 'mbp' }, d))).printed).toEqual([
      '[ok] Removed all 2 grants for laptop: it may no longer message this Tower.',
    ]);
  });

  it('says so when there is no such grant, and exits non-zero', async () => {
    expect((await run((d) => peerRevoke({ tower: 'mbp', workspace: 'other' }, d))).error).toBe(
      'mbp has no such grant on this Tower. Its grants: afx peer grants mbp (NOT_FOUND)',
    );
    await run((d) => peerRevoke({ tower: 'mbp' }, d));
    expect((await run((d) => peerRevoke({ tower: 'mbp' }, d))).error).toBe('mbp has no grant on this Tower. (NOT_FOUND)');
  });
});

// ===========================================================================
// Spec 2125, phase 2: the grant model, from the person's side
// ===========================================================================

const LIMITS = { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 };
/** This Tower's registration after it registers again: a new Tower id under the same server. */
const REGISTERED_AGAIN = 'https://cloud.example 01JSELFAGAIN000000000000AA';

/** Cache a listing that names `coordinator` (a peer's id, 'self', or none) as the account's coordinator. */
function listCoordinator(coordinator: string | 'self' | null, at = T0 + 1): void {
  const roles = (id: string) => (coordinator === id ? { roles: ['coordinator'] } : {});
  store.writeListing(
    harness.db,
    {
      relay: { protocols: [1] },
      limits: LIMITS,
      towers: [{ ...tower(MBP, 'mbp'), ...roles(MBP) }, { ...tower(DEVVM, 'devvm'), ...roles(DEVVM) }],
      selfRoles: coordinator === 'self' ? ['coordinator'] : [],
      fetchedFor: FETCHED_FOR,
    },
    at,
  );
}

const ROLE = { coordinator: true } as const;

describe("afx peer grant --coordinator: the account's coordinator as a subject (Spec 2125)", () => {
  it('refuses when the latest listing names no coordinator, after fetching it once more, and stores nothing', async () => {
    listCoordinator(null);
    const refused = await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d));
    expect(refused.error).toBe(
      'Your account has no coordinator, as this Tower last learned it (its peer list from 2026-11-01T12:00:00.001Z): nothing was granted. (NO_COORDINATOR)',
    );
    expect(harness.cloud.refreshes).toBe(1);
    expect(store.listGrants(harness.db)).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
  });

  it('refuses when the listing names this Tower as the coordinator, after fetching it once more in case the role moved', async () => {
    listCoordinator('self');
    expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).error).toBe(
      "This Tower is your account's coordinator: there is no other coordinator to grant. (NO_COORDINATOR)",
    );
    expect(harness.cloud.refreshes).toBe(1);
    expect(store.listGrants(harness.db)).toEqual([]);
    // The role moved to mbp since the cached listing: the one fetch finds it, and the grant is made.
    harness.cloud.refreshProblem = null;
    harness.cloud.onRefresh = () => listCoordinator(MBP, T0 + 2);
    expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).error).toBeNull();
    expect(harness.cloud.refreshes).toBe(2);
  });

  it('fetches the listing again even when the cached one names another Tower, as a yes does (section 7)', async () => {
    // The fetch fails: the cached devvm is the latest this Tower knows, and the grant is made.
    listCoordinator(DEVVM);
    expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).error).toBeNull();
    expect(harness.cloud.refreshes).toBe(1);
    expect(roleGrantRows()).toHaveLength(1);
  });

  it('refuses when the cache names another Tower but the latest listing names none or this Tower', async () => {
    harness.cloud.refreshProblem = null;
    for (const [latest, refusal] of [
      [null, "Your account has no coordinator, as this Tower last learned it (its peer list from 2026-11-01T12:00:00.002Z): nothing was granted. (NO_COORDINATOR)"],
      ['self', "This Tower is your account's coordinator: there is no other coordinator to grant. (NO_COORDINATOR)"],
    ] as const) {
      listCoordinator(DEVVM);
      harness.cloud.onRefresh = () => listCoordinator(latest, T0 + 2);
      const before = harness.cloud.refreshes;
      expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).error, String(latest)).toBe(refusal);
      expect(harness.cloud.refreshes - before).toBe(1);
      expect(store.listGrants(harness.db)).toEqual([]);
      expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
    }
  });

  it('reads the words of the command line: with --coordinator, an address first, or a Tower beside it refused', async () => {
    expect(subjectFromWords('mbp', ['codev:architect'], false)).toEqual({ tower: 'mbp', addresses: ['codev:architect'] });
    expect(subjectFromWords('codev:architect:local', ['codev:architect'], true)).toEqual({
      coordinator: true,
      addresses: ['codev:architect:local', 'codev:architect'],
    });
    expect(subjectFromWords(undefined, [], true)).toEqual({ coordinator: true, addresses: [] });
    // `afx peer grant mbp --coordinator …`: both subjects, refused as such before Tower is asked.
    const both = subjectFromWords('mbp', [], true);
    expect(both).toEqual({ coordinator: true, tower: 'mbp', addresses: [] });
    listCoordinator(MBP);
    expect((await run((d) => peerGrant({ ...both, architects: true, ...HUMAN }, d))).error).toBe(
      "Name one subject: one of your Towers (afx peer grant <tower> …), or the account's coordinator (afx peer grant --coordinator …).",
    );
    expect((await run((d) => peerRevoke({ ...both }, d))).error).toBe(
      "Name one subject: one of your Towers (afx peer revoke <tower> …), or the account's coordinator (afx peer revoke --coordinator …).",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('refuses when this Tower holds no registration to bind the grant to', async () => {
    listCoordinator(MBP);
    harness.cloud.registration = null;
    expect((await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d))).error).toBe(
      "This Tower holds no Codev Cloud registration, which a grant to the account's coordinator is bound to. Connect it with: afx tower connect (NOT_CONNECTED)",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('finds a coordinator given since the cached listing, on the one fetch it makes', async () => {
    listCoordinator(null);
    harness.cloud.refreshProblem = null;
    harness.cloud.onRefresh = () => listCoordinator(DEVVM, T0 + 2);
    expect((await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d))).error).toBeNull();
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true })).toHaveLength(1);
  });

  it('refuses a grant when the registration changes while the listing is fetched again', async () => {
    listCoordinator(null);
    harness.cloud.onRefresh = () => {
      listCoordinator(MBP, T0 + 2);
      harness.cloud.registration = REGISTERED_AGAIN;
    };
    expect((await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d))).error).toBe(
      "This Tower's Codev Cloud registration changed while the grant was made. Grant again. (REGISTRATION_CHANGED)",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });

  it('binds mail and read grants to the registration it holds, and records the answer, in one request', async () => {
    listCoordinator(MBP);
    const added = await run((d) => peerGrant({ ...ROLE, architects: true, read: true, readDecisions: true, ...HUMAN }, d));
    expect(added).toEqual({
      error: null,
      printed: [
        "[ok] The account's coordinator may message every architect on this Tower. Messages are delivered directly.",
        "[ok] The account's coordinator may read machine and agents, decisions on this Tower.",
        '[info] Remote messaging is off on this Tower: nothing arrives until a human turns it on with: afx peer on',
      ],
    });
    expect(store.listGrants(harness.db).map((g) => [g.subject, g.peerTowerId, g.capability, g.scope, g.mode, g.registration])).toEqual([
      ['coordinator', null, 'mail', 'every-architect', 'deliver', FETCHED_FOR],
      ['coordinator', null, 'read', null, null, FETCHED_FOR],
      ['coordinator', null, 'read-decisions', null, null, FETCHED_FOR],
    ]);
    expect(store.readCoordinatorAnswer(harness.db)).toEqual({ answer: 'grant', answeredAt: harness.clock.now, registration: FETCHED_FOR, via: 'command' });
    expect(harness.logged).toContain("INFO Peer: grant added for the account's coordinator: every architect (deliver)");
    expect(harness.logged).toContain("INFO Peer: grant added for the account's coordinator: read decisions");
    // The same grant again: unchanged, and said so.
    expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).printed[0]).toBe(
      "[ok] The account's coordinator already may read machine and agents on this Tower.",
    );
  });

  it('takes the first word as an address with --coordinator, as the CLI passes it', async () => {
    listCoordinator(MBP);
    expect((await run((d) => peerGrant({ ...ROLE, addresses: ['codev:architect:local'], hold: true, ...HUMAN }, d))).printed[0]).toBe(
      "[ok] The account's coordinator may message codev:architect:local on this Tower. Messages are held for release.",
    );
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true })).toMatchObject([
      { scope: 'architect', workspacePath: CODEV, architect: 'local', mode: 'hold' },
    ]);
  });

  it('shows a role grant made under an earlier registration as matching nothing, and rebinds it under the current one', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, architects: true, readDecisions: true, ...HUMAN }, d));
    expect((await run((d) => peerGrants({}, d))).printed).toEqual(
      expect.arrayContaining([
        "the account's coordinator  every architect  deliver",
        "the account's coordinator  decisions",
      ]),
    );

    harness.cloud.registration = REGISTERED_AGAIN;
    expect((await run((d) => peerGrants({}, d))).printed).toEqual([
      'Remote messaging: off — no grant applies until a human turns it on with: afx peer on',
      'TOWER                      MAY MESSAGE      MODE',
      "the account's coordinator  every architect  deliver  matches nothing: made under an earlier registration of this Tower",
      'TOWER                      MAY READ',
      "the account's coordinator  decisions  matches nothing: made under an earlier registration of this Tower",
    ]);

    const rebound = await run((d) => peerGrant({ ...ROLE, architects: true, readDecisions: true, ...HUMAN }, d));
    expect(rebound.printed.slice(0, 2)).toEqual([
      "[ok] The account's coordinator may message every architect on this Tower again, under its current registration. Messages are delivered directly.",
      "[ok] The account's coordinator may read decisions on this Tower again, under its current registration.",
    ]);
    expect(store.listGrants(harness.db).map((g) => g.registration)).toEqual([REGISTERED_AGAIN, REGISTERED_AGAIN]);
    expect(store.readCoordinatorAnswer(harness.db)?.registration).toBe(REGISTERED_AGAIN);
    expect((await run((d) => peerGrants({}, d))).printed.join('\n')).not.toContain('matches nothing');

    // Not connected at all: every role grant says so, a Tower's grant does not.
    harness.cloud.registration = null;
    expect((await run((d) => peerGrants({}, d))).printed).toContain(
      "the account's coordinator  every architect  deliver  matches nothing: made under a registration this Tower no longer holds: it is not connected to Codev Cloud now",
    );
  });

  it('names the Tower last seen holding the role beside each role grant, by its name now (phase 3)', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d));
    expect((await run((d) => peerGrants({}, d))).printed).toContain("the account's coordinator  every architect  deliver");
    observeCoordinator(harness.db, { holder: { towerId: MBP, slug: 'old-mbp-name' }, at: T0 + 2, source: 'statement' }, FETCHED_FOR);
    expect((await run((d) => peerGrants({}, d))).printed).toContain("the account's coordinator, now mbp  every architect  deliver");
    // Under another registration, nothing is remembered.
    harness.cloud.registration = REGISTERED_AGAIN;
    expect((await run((d) => peerGrants({}, d))).printed.join('\n')).not.toContain(', now mbp');
  });

  it('says how much released mail from the coordinator still waits when the role grants are revoked', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d));
    const enqueue = (roles: string[]) => {
      const stored = mailbox.enqueueRemote(
        harness.db,
        {
          workspacePath: CODEV,
          toAgent: 'main',
          body: 'b',
          formattedMessage: 'b',
          reason: null,
          releaseHold: true,
          remote: {
            sender: { towerId: MBP, towerSlug: 'mbp', address: null, ...(roles.length > 0 ? { roles, registration: FETCHED_FOR } : {}) },
            messageId: randomUUID(),
            ownerEmail: null,
            payloadSha256: 'a'.repeat(64),
            sentAt: T0,
          },
        },
        T0,
      );
      if (!stored.accepted) throw new Error('not accepted');
      expect(mailbox.release(harness.db, stored.row.id, T0)).toBe(true);
    };
    enqueue(['coordinator']);
    enqueue([]);
    const revoked = await run((d) => peerRevoke({ ...ROLE }, d));
    expect(revoked.printed.join('\n')).toContain(
      "One message from the account's coordinator was released by a human and still waits to be delivered here",
    );
  });

  it('never lets a role grant under a new registration cover mail the role was vouched for under the old one', async () => {
    listCoordinator(MBP);
    setSwitch(harness.db, 'on', T0);
    await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d));
    const stored = mailbox.enqueueRemote(
      harness.db,
      {
        workspacePath: CODEV,
        toAgent: 'main',
        body: 'b',
        formattedMessage: 'b',
        reason: 'busy',
        releaseHold: false,
        remote: {
          sender: { towerId: MBP, towerSlug: 'mbp', address: null, roles: ['coordinator'], registration: FETCHED_FOR },
          messageId: randomUUID(),
          ownerEmail: null,
          payloadSha256: 'a'.repeat(64),
          sentAt: T0,
        },
      },
      T0,
    );
    if (!stored.accepted) throw new Error('not accepted');
    const world = { registered: harness.registered, running: [CODEV], architectsOf: (ws: string) => harness.architects.get(ws) ?? [] };
    expect(receiver.remoteMailAllowed(harness.db, world, FETCHED_FOR, stored.row)).toBe(true);

    // This Tower registers again (it may be another account), and a person rebinds the role grant.
    harness.cloud.registration = REGISTERED_AGAIN;
    expect(receiver.remoteMailAllowed(harness.db, world, REGISTERED_AGAIN, stored.row)).toBe(false);
    const rebound = await run((d) => peerGrant({ ...ROLE, architects: true, ...HUMAN }, d));
    expect(rebound.printed[0]).toContain('again, under its current registration');
    expect(store.listGrants(harness.db).map((g) => g.registration)).toEqual([REGISTERED_AGAIN]);
    // The rebind's withdrawal took it: held for release, for a human to decide.
    expect(mailbox.getById(harness.db, stored.row.id)).toMatchObject({ status: 'held', release_hold: 1 });
    expect(receiver.remoteMailAllowed(harness.db, world, REGISTERED_AGAIN, mailbox.getById(harness.db, stored.row.id)!)).toBe(false);
  });

  it('needs the human flag, and is refused from the tunnel, exactly as a Tower grant is', async () => {
    listCoordinator(MBP);
    expect((await run((d) => peerGrant({ ...ROLE, architects: true }, d))).error).toBe(
      "Adding a grant is a human's decision. A human runs: afx peer grant --coordinator … --a-human-explicitly-approved-this",
    );
    expect((await harness.raw('POST', '/api/peer/grants', { coordinator: true, architects: true })).body).toMatchObject({ error: 'HUMAN_APPROVAL_REQUIRED' });
    expect(
      await harness.raw('POST', '/api/peer/grants', { coordinator: true, architects: true, humanApproved: true }, { 'x-codev-tunnel-proxy': '1' }),
    ).toMatchObject({ status: 403, body: { error: 'NOT_OVER_TUNNEL' } });
    expect(store.listGrants(harness.db)).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
  });

  it('refuses a request naming both subjects or neither, and a mode with no recipients', async () => {
    listCoordinator(MBP);
    expect(await run((d) => peerGrant({ ...HUMAN, all: true }, d))).toMatchObject({
      error: "Name one subject: one of your Towers (afx peer grant <tower> …), or the account's coordinator (afx peer grant --coordinator …).",
    });
    for (const body of [
      { tower: 'mbp', coordinator: true, all: true, humanApproved: true },
      { all: true, humanApproved: true },
    ]) {
      expect(await harness.raw('POST', '/api/peer/grants', body)).toMatchObject({ status: 400, body: { error: 'INVALID_PARAMS' } });
    }
    expect((await run((d) => peerGrant({ ...ROLE, read: true, hold: true, ...HUMAN }, d))).error).toBe(
      "'mode' is for message grants: name recipients with it. (INVALID_PARAMS)",
    );
    expect(store.listGrants(harness.db)).toEqual([]);
  });
});

describe('afx peer grant --read, --read-decisions and --architects for a Tower (Spec 2125)', () => {
  it('adds a read grant that admits no mail, and lists it apart from the mail grants', async () => {
    const added = await run((d) => peerGrant({ tower: 'mbp', read: true, ...HUMAN }, d));
    expect(added.printed[0]).toBe('[ok] mbp (your Tower) may read machine and agents on this Tower.');
    expect(store.listGrants(harness.db, MBP)).toMatchObject([{ subject: 'tower', capability: 'read', scope: null, mode: null }]);
    // No mail grant came with it: mail from mbp is still refused.
    expect(
      receiver.remoteMailAllowed(harness.db, { registered: harness.registered, running: [CODEV], architectsOf: (ws) => harness.architects.get(ws) ?? [] }, null, {
        workspace_path: CODEV,
        to_agent: 'main',
        remote_tower_id: MBP,
        remote_sender: null,
        released_at: null,
      }),
    ).toBe(false);
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect'], ...HUMAN }, d));
    const shown = (await run((d) => peerGrants({}, d))).printed;
    expect(shown).toContain('mbp    codev:architect (now main)  deliver');
    expect(shown).toContain('TOWER  MAY READ');
    expect(shown).toContain('mbp    machine and agents');
    // The list's "may message" holds the mail grant only.
    const listed = await harness.client.getPeerTowers();
    if (!listed.ok) throw new Error(`GET /api/peer/towers failed: ${JSON.stringify(listed)}`);
    expect(listed.result.towers.find((t) => t.towerId === MBP)?.mayMessage).toMatchObject([
      { capability: 'mail', recipient: 'codev:architect' },
    ]);
  });

  it('adds every architect on this Tower with --architects, and refuses it beside another recipient form', async () => {
    expect((await run((d) => peerGrant({ tower: 'devvm', architects: true, hold: true, ...HUMAN }, d))).printed[0]).toBe(
      '[ok] devvm (your Tower) may message every architect on this Tower. Messages are held for release.',
    );
    expect((await run((d) => peerGrant({ tower: 'devvm', architects: true, all: true, ...HUMAN }, d))).error).toMatch(/INVALID_PARAMS/);
    expect(store.listGrants(harness.db, DEVVM)).toMatchObject([{ scope: 'every-architect', workspacePath: null, mode: 'hold' }]);
  });

  it('lets mail under --architects reach every architect, and never a builder or the Machine Manager', async () => {
    await run((d) => peerGrant({ tower: 'devvm', architects: true, ...HUMAN }, d));
    store.writeRemoteMessaging(harness.db, 'on', T0);
    const world = { registered: harness.registered, running: [CODEV, OTHER], architectsOf: (ws: string) => harness.architects.get(ws) ?? [] };
    const allowed = (workspacePath: string | null, toAgent: string) =>
      receiver.remoteMailAllowed(harness.db, world, null, { workspace_path: workspacePath, to_agent: toAgent, remote_tower_id: DEVVM, remote_sender: null, released_at: null });
    expect(allowed(CODEV, 'local')).toBe(true);
    expect(allowed(OTHER, 'main')).toBe(true);
    expect(allowed(CODEV, 'builder-spir-1')).toBe(false);
    expect(allowed(null, 'manager')).toBe(false);
    // An architect registered after the grant was made.
    harness.architects.set(OTHER, ['main', 'late']);
    expect(allowed(OTHER, 'late')).toBe(true);
  });

  it('says how to grant reads when a grant names nothing at all', async () => {
    const refused = await run((d) => peerGrant({ tower: 'mbp', ...HUMAN }, d));
    expect(refused.error).toContain('Name what the Tower may message.');
    expect(refused.error).toContain('--read (machine and agents), --read-decisions (decisions)');
  });
});

describe('afx peer revoke with a subject and capabilities (Spec 2125)', () => {
  beforeEach(async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, architects: true, read: true, readDecisions: true, ...HUMAN }, d));
    await run((d) => peerGrant({ tower: 'mbp', all: true, read: true, ...HUMAN }, d));
  });

  it('removes only the reads named with --coordinator --read, and keeps the mail grant', async () => {
    expect(await run((d) => peerRevoke({ ...ROLE, read: true }, d))).toEqual({
      error: null,
      printed: ["[ok] The account's coordinator may no longer read machine and agents on this Tower."],
    });
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true }).map((g) => g.capability)).toEqual(['mail', 'read-decisions']);
    expect(store.listGrants(harness.db, MBP)).toHaveLength(2);
  });

  it('removes every grant of the role when nothing is named, and leaves the Towers\' grants', async () => {
    expect((await run((d) => peerRevoke({ ...ROLE }, d))).printed).toEqual([
      "[ok] Removed all 3 grants for the account's coordinator: it may no longer message or read this Tower.",
    ]);
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true })).toEqual([]);
    expect(store.listGrants(harness.db, MBP)).toHaveLength(2);
    expect((await run((d) => peerRevoke({ ...ROLE }, d))).error).toBe("The account's coordinator has no grant on this Tower. (NOT_FOUND)");
  });

  it("removes a Tower's read without its mail, a recipient without its read, and the role's mail by recipient", async () => {
    expect((await run((d) => peerRevoke({ tower: 'mbp', read: true }, d))).printed).toEqual([
      '[ok] mbp may no longer read machine and agents on this Tower.',
    ]);
    expect(store.listGrants(harness.db, MBP)).toMatchObject([{ capability: 'mail', scope: 'all' }]);
    expect((await run((d) => peerRevoke({ ...ROLE, architects: true }, d))).printed).toEqual([
      "[ok] The account's coordinator may no longer message every architect on this Tower.",
    ]);
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true }).map((g) => g.capability)).toEqual(['read', 'read-decisions']);
    expect((await run((d) => peerRevoke({ ...ROLE, addresses: ['codev:architect:local'] }, d))).error).toBe(
      "The account's coordinator has no such grant on this Tower. Its grants: afx peer grants (NOT_FOUND)",
    );
  });

  it('needs no flag, and is allowed from the tunnel, as revoking a Tower grant is', async () => {
    expect(await harness.raw('POST', '/api/peer/grants/revoke', { coordinator: true }, { 'x-codev-tunnel-proxy': '1' })).toMatchObject({ status: 200 });
    expect(store.listGrants(harness.db, { towerId: null, coordinator: true })).toEqual([]);
  });
});

describe('afx peer limits', () => {
  it("shows this Tower's own limits, the defaults on a fresh install", async () => {
    expect((await run((d) => peerLimits({}, d))).printed).toEqual([
      "This Tower's limits (set under peer.limits in ~/.codev/config.json):",
      '  Messages accepted from one peer   30 a minute',
      '  Undelivered from one peer         50',
      '  Waiting here for one peer         50',
      '  Record of attempts kept for       30 days (peer.recordRetentionDays, at least 30)',
      `Codev Cloud's limits (approximate, the cloud's to change; from its peer list at ${new Date(T0).toISOString()}):`,
      '  Messages from this Tower          60 a minute',
      '  Messages to one Tower             30 a minute',
      '  Discovery queries to one Tower    10 a minute',
    ]);
  });

  it('shows configured limits, and a record retention below 30 days as 30', async () => {
    harness.config.value = { peer: { limits: { acceptedPerPeerPerMinute: 12 }, recordRetentionDays: 7 } };
    const shown = (await run((d) => peerLimits({}, d))).printed;
    expect(shown[1]).toBe('  Messages accepted from one peer   12 a minute');
    expect(shown[4]).toBe('  Record of attempts kept for       30 days (peer.recordRetentionDays, at least 30)');
  });

  it('reports a malformed setting, naming it', async () => {
    harness.config.value = { peer: { limits: { waitingPerPeer: 0 } } };
    expect((await run((d) => peerLimits({}, d))).error).toContain('peer.limits.waitingPerPeer must be a whole number of at least 1');
  });
});

describe('afx peer list', () => {
  const ISO_T0 = new Date(T0).toISOString();

  it('prints the switch, then one line per Tower: the name, the owner, the online hint and what it may message here', async () => {
    harness.cloud.refreshProblem = null;
    store.writeListing(
      harness.db,
      {
        relay: { protocols: [1] },
        limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 },
        towers: [tower(DEVVM, 'devvm'), { ...tower(MBP, 'mbp'), online: false }],
        fetchedFor: FETCHED_FOR,
      },
      harness.clock.now,
    );
    await run((d) => peerGrant({ tower: 'mbp', addresses: ['codev:architect:local'], ...HUMAN }, d));
    await run((d) => peerGrant({ tower: 'mbp', workspace: 'other', hold: true, ...HUMAN }, d));
    expect(await run((d) => peerList({}, d))).toEqual({
      error: null,
      printed: [
        'Remote messaging: off — a human turns it on with: afx peer on',
        'devvm  you  online   may message this Tower: nothing',
        'mbp    you  offline  may message this Tower: codev:architect:local (deliver), every architect in other (hold for release)',
      ],
    });
    await run((d) => peerOn(HUMAN, d));
    expect((await run((d) => peerList({}, d))).printed[0]).toBe('Remote messaging: on');
  });

  it('says when the list is a cached one, and why, with what to do', async () => {
    const notes = async () => (await run((d) => peerList({}, d))).printed.filter((line) => line.startsWith('[info]'));
    harness.cloud.refreshProblem = 'cloud-unreachable';
    expect(await notes()).toEqual([`[info] Codev Cloud is unreachable; this is the list from ${ISO_T0}.`]);
    harness.cloud.refreshProblem = 'rate-limited';
    harness.cloud.retryAfterSec = 20;
    expect(await notes()).toEqual([`[info] Codev Cloud is limiting this Tower's calls; this is the list from ${ISO_T0}. Try again in 20 s.`]);
    harness.cloud.refreshProblem = 'unauthenticated';
    expect(await notes()).toEqual([`[info] Codev Cloud refused this Tower's key; this is the list from ${ISO_T0}. Run: afx tower connect --reauth`]);
    harness.cloud.refreshProblem = 'not-connected';
    harness.cloud.tunnelUp = false;
    // Not connected says so once; the tunnel being down follows from it.
    expect(await notes()).toEqual([
      `[info] This Tower is not connected to Codev Cloud; the Towers above are from its last list, at ${ISO_T0}. Connect it with: afx tower connect`,
    ]);
    harness.cloud.refreshProblem = 'not-registered';
    expect(await notes()).toEqual([
      `[info] This Tower's registration was removed from Codev Cloud; the Towers above are from its last list, at ${ISO_T0}. Register it again with: afx tower connect --reauth`,
    ]);
    harness.cloud.refreshProblem = 'registration-changed';
    harness.cloud.tunnelUp = true;
    expect(await notes()).toEqual(["[info] This Tower's Codev Cloud registration changed while its peer list was fetched. List again: afx peer list"]);
    harness.cloud.refreshProblem = 'recent';
    harness.cloud.tunnelUp = true;
    expect(await notes()).toEqual([]);
  });

  it('says when the cloud has no relay, and when this Tower can send but not receive', async () => {
    harness.cloud.refreshProblem = null;
    harness.cloud.relay = { state: 'none', why: 'stated-none' };
    harness.cloud.tunnelUp = false;
    const printed = (await run((d) => peerList({}, d))).printed;
    expect(printed.filter((line) => line.startsWith('[info]'))).toEqual([
      '[info] This Codev Cloud has no relay: remote messaging is unavailable.',
      "[info] This Tower's own tunnel is down: it can send, but cannot receive; messages for it wait at their senders.",
    ]);
    harness.cloud.relay = { state: 'none', why: 'insecure' };
    harness.cloud.tunnelUp = true;
    expect((await run((d) => peerList({}, d))).printed.at(-1)).toContain('its server URL is plain http: on a host that is not this machine');
  });

  it('says so when the account has no other Tower, and when this Tower has never listed its peers', async () => {
    harness.cloud.refreshProblem = null;
    store.writeListing(harness.db, { relay: { protocols: [1] }, limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 }, towers: [], fetchedFor: FETCHED_FOR }, harness.clock.now);
    expect((await run((d) => peerList({}, d))).printed).toEqual([
      'Remote messaging: off — a human turns it on with: afx peer on',
      'No other Towers are on your Codev Cloud account.',
    ]);
  });
});

describe('reporting a switch change to Codev Cloud', () => {
  it('reports each change, and only a change, with nothing more printed while the report is under way', async () => {
    expect((await run((d) => peerOn(HUMAN, d))).printed).toHaveLength(1);
    await run((d) => peerOn(HUMAN, d));
    expect((await run((d) => peerOff({}, d))).printed).toHaveLength(1);
    await run((d) => peerOff({}, d));
    expect(harness.cloud.reported).toEqual(['on', 'off']);
    const answer = await harness.raw('GET', '/api/peer/switch');
    expect(answer.body.cloudReport).toBeNull();
  });

  it('says the cloud learns of it on reconnect when the tunnel is down', async () => {
    harness.cloud.report = 'tunnel-down';
    expect((await run((d) => peerOn(HUMAN, d))).printed).toEqual([
      '[ok] Remote messaging is on for ana-s-mbp. No Tower may message it yet. Allow one with: afx peer grant <tower> …',
      "[info] This Tower's tunnel is down: Codev Cloud learns of the change when it reconnects.",
    ]);
  });

  it('keeps the change when the report cannot even start, and says so', async () => {
    harness.cloud.report = 'throws';
    const on = await harness.raw('PUT', '/api/peer/switch', { state: 'on', humanApproved: true });
    expect(on).toMatchObject({ status: 200, body: { state: 'on', changed: true, cloudReport: 'failed' } });
    expect(store.readRemoteMessaging(harness.db).state).toBe('on');
    expect(harness.logged).toContain('ERROR Peer: the switch change could not be reported to Codev Cloud: cloud-config.json is not valid JSON');
    expect((await run((d) => peerOff({}, d))).printed.at(-1)).toBe(
      '[info] Codev Cloud could not be told of the change now (see the Tower log); it learns of it when the tunnel next connects.',
    );
  });
});

describe('a grant naming a Tower that is not in the cached list', () => {
  it('refreshes the list once and finds a Tower new to it', async () => {
    harness.cloud.onRefresh = () =>
      store.writeListing(
        harness.db,
        {
          relay: { protocols: [1] },
          limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 },
          towers: [tower(MBP, 'mbp'), tower(DEVVM, 'devvm'), tower('01JSTUDIO00000000000000AA', 'studio')],
          fetchedFor: FETCHED_FOR,
        },
        harness.clock.now,
      );
    const granted = await run((d) => peerGrant({ tower: 'studio', addresses: ['codev:architect:local'], ...HUMAN }, d));
    expect(granted.error).toBeNull();
    expect(harness.cloud.refreshes).toBe(1);
    expect(store.listGrants(harness.db).map((g) => g.peerTowerId)).toEqual(['01JSTUDIO00000000000000AA']);
  });

  it('refuses a name still unknown after the refresh, and does not refresh for a listed one', async () => {
    const refused = await run((d) => peerGrant({ tower: 'nowhere', all: true, ...HUMAN }, d));
    expect(refused.error).toBe(`No Tower named 'nowhere' is in this Tower's peer list (its peer list was last refreshed ${new Date(T0).toISOString()}). (UNKNOWN_TOWER)`);
    expect(harness.cloud.refreshes).toBe(1);
    await run((d) => peerGrant({ tower: 'devvm', all: true, ...HUMAN }, d));
    expect(harness.cloud.refreshes).toBe(1);
  });
});

describe('talking to a Tower that cannot answer', () => {
  it('says Tower is not running when nothing listens, and that it is older when it has no peer routes', async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const nothing = { ...harness.deps, client: new TowerClient({ host: '127.0.0.1', port }) };
    expect((await run(() => peerGrants({}, nothing))).error).toBe('Tower is not running. Start it with: afx tower start');

    const old = http.createServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });
    await new Promise<void>((resolve) => old.listen(0, '127.0.0.1', resolve));
    const olderTower = { ...harness.deps, client: new TowerClient({ host: '127.0.0.1', port: (old.address() as AddressInfo).port }) };
    try {
      expect((await run(() => peerOff({}, olderTower))).error).toContain('The running Tower is older than this CLI: it has no remote-messaging switch.');
    } finally {
      await new Promise<void>((resolve) => old.close(() => resolve()));
    }
  });
});

// ===========================================================================
// Phase 11: the record, the marks, the status and mail waiting for a peer
// ===========================================================================

const ISO = (ms: number) => new Date(ms).toISOString();
const BODY = 'a body the record never keeps: 7f1c9e';

/** A message persisted for a peer, as the sender writes it: real payload bytes, with a body. */
function forPeer(options: { peer?: string; workspace?: string; fromAgent?: string; sentAt?: number } = {}): store.PeerOutboxRow {
  const sentAt = options.sentAt ?? harness.clock.now;
  const encoded = encodeMessagePayload({ sentAt, to: { workspace: 'codev', kind: 'architect', name: 'local' }, from: { workspace: 'codev', kind: 'architect', name: 'main' }, body: BODY });
  if (!encoded.ok) throw new Error('the test payload did not encode');
  const peer = options.peer ?? DEVVM;
  return store.insertOutbox(
    harness.db,
    {
      messageId: randomUUID(),
      peerTowerId: peer,
      toAddress: `afx://${peer === DEVVM ? 'devvm' : 'mbp'}/codev:architect:local`,
      fromAddress: 'codev:architect:main',
      payload: encoded.bytes,
      sentAt,
      fromWorkspacePath: options.workspace ?? CODEV,
      fromAgent: options.fromAgent ?? 'architect:main',
    },
    harness.clock.now,
  );
}

/** One relay call's record, as the outbox writes it after an answer. */
function recordCall(row: store.PeerOutboxRow, outcome: 'delivered' | 'unavailable', reason: string | null, at = harness.clock.now): void {
  store.insertRecord(harness.db, {
    direction: 'outbound',
    at,
    kind: 'message',
    peerTowerId: row.peerTowerId,
    peerSlug: 'devvm',
    tunnelSession: null,
    messageId: row.messageId,
    fromAddress: row.fromAddress,
    toAddress: row.toAddress,
    payloadSize: row.payload.length,
    outcome,
    reason,
  });
}

/** Mail from a peer, held for release, as the receiver stores it. */
function heldForRelease(peer = DEVVM): string {
  const result = mailbox.enqueueRemote(
    harness.db,
    {
      workspacePath: CODEV,
      toAgent: 'architect:local',
      body: 'from devvm',
      formattedMessage: '[remote] from devvm',
      reason: null,
      releaseHold: true,
      remote: {
        sender: { towerId: peer, towerSlug: peer === DEVVM ? 'devvm' : 'mbp', address: { workspace: 'codev', kind: 'architect', name: 'main' } },
        messageId: randomUUID(),
        ownerEmail: 'ana@example.com',
        payloadSha256: 'c'.repeat(64),
        sentAt: harness.clock.now,
      },
    },
    harness.clock.now,
  );
  if (!result.accepted) throw new Error('expected a new remote row');
  return result.row.id;
}

describe('afx peer log', () => {
  it('shows a flood as one counted line, an ordinary attempt as its own, newest first, and never a body', async () => {
    const row = forPeer();
    recordCall(row, 'delivered', null, harness.clock.now - 30_000);
    const floodStart = harness.clock.now - 20_000;
    for (let i = 0; i < 40; i++) {
      store.countAggregate(harness.db, { direction: 'inbound', at: floodStart + i * 100, sender: { peerTowerId: MBP }, outcome: 'refused', reason: 'rate-limited' });
    }
    resolveAccepted(row);
    const shown = await run((d) => peerLog({}, d));
    expect(shown).toEqual({
      error: null,
      printed: [
        `${ISO(floodStart)}  in   request from mbp  refused (rate-limited)  ×40 until ${ISO(floodStart + 3900)}`,
        `${ISO(harness.clock.now - 30_000)}  out  message to devvm  codev:architect:main → afx://devvm/codev:architect:local  delivered  id ${row.messageId}  ${row.payload.length} B  message now: accepted`,
      ],
    });
    expect(shown.printed.join('\n')).not.toContain(BODY);
    const raw = await harness.raw('GET', '/api/peer/log');
    expect(JSON.stringify(raw.body)).not.toContain(BODY);
  });

  it("shows an answer this Tower did not use beside what the message did: its registration changed during the call", async () => {
    const row = forPeer();
    recordCall(row, 'delivered', null);
    store.recordOutboxAttempt(harness.db, row.messageId, { outcome: 'unavailable', reason: 'registration-changed', nextAttemptAt: harness.clock.now + 5_000 }, harness.clock.now);
    const [line] = (await run((d) => peerLog({}, d))).printed;
    expect(line).toContain('  delivered  id ');
    expect(line.endsWith('message now: held (registration-changed)')).toBe(true);
  });

  it("shows one peer's attempts with --peer, by its current or a former name, and refuses a Tower it does not know", async () => {
    recordCall(forPeer(), 'unavailable', 'tower-offline');
    store.countAggregate(harness.db, { direction: 'inbound', at: harness.clock.now, sender: { peerTowerId: MBP }, outcome: 'refused', reason: 'rate-limited' });
    const devvm = (await run((d) => peerLog({ tower: 'devvm' }, d))).printed;
    expect(devvm).toHaveLength(1);
    expect(devvm[0]).toContain('message to devvm');
    expect(devvm[0]).toContain('unavailable (tower-offline)');
    expect((await run((d) => peerLog({ tower: 'nowhere' }, d))).error).toContain("No Tower named 'nowhere'");
    expect((await run((d) => peerLog({ tower: 'mbp' }, d))).printed).toEqual([
      `${ISO(harness.clock.now)}  in   request from mbp  refused (rate-limited)  ×1 until ${ISO(harness.clock.now)}`,
    ]);
  });

  it('names a read and its answer size, and words a read refused busy apart from a message held busy (Spec 2125)', async () => {
    const inbound = (at: number, fields: Partial<store.PeerRecordInput>) =>
      store.insertRecord(harness.db, {
        direction: 'inbound', at, kind: 'query', peerTowerId: MBP, peerSlug: 'mbp', tunnelSession: null, messageId: null,
        fromAddress: null, toAddress: null, payloadSize: 40, outcome: 'answered', reason: null, ...fields,
      });
    const now = harness.clock.now;
    inbound(now - 5_000, { queryWhat: 'agents', answerSize: 1_234, admittedBy: 'tower' });
    inbound(now - 4_000, { queryWhat: 'decisions', outcome: 'refused', reason: 'busy', admittedBy: 'coordinator' });
    inbound(now - 3_000, {
      kind: 'message', messageId: 'm-1', fromAddress: 'codev:architect:main', toAddress: 'codev:architect:local', outcome: 'held', reason: 'busy',
    });
    inbound(now - 2_000, { queryWhat: 'addresses', answerSize: 90, admittedBy: 'tower' });
    store.countAggregate(harness.db, { direction: 'inbound', at: now - 1_000, sender: { peerTowerId: MBP }, outcome: 'refused', reason: 'rate-limited', queryWhat: 'machine', admittedBy: 'tower' });
    expect((await run((d) => peerLog({ tower: 'mbp' }, d))).printed).toEqual([
      `${ISO(now - 1_000)}  in   query machine from mbp  refused (rate-limited)  ×1 until ${ISO(now - 1_000)}`,
      `${ISO(now - 2_000)}  in   query from mbp  answered  40 B  answer 90 B`,
      `${ISO(now - 3_000)}  in   message from mbp  codev:architect:main → codev:architect:local  held (busy)  id m-1  40 B`,
      `${ISO(now - 4_000)}  in   query decisions from mbp  refused (too busy to answer a read), as the account's coordinator  40 B`,
      `${ISO(now - 5_000)}  in   query agents from mbp  answered  40 B  answer 1234 B`,
    ]);
    const raw = await harness.raw('GET', '/api/peer/log?peer=mbp');
    expect((raw.body as { entries: Array<{ read: unknown; answerSize: unknown }> }).entries.map((e) => [e.read, e.answerSize])).toEqual([
      ['machine', null],
      ['addresses', 90],
      [null, null],
      ['decisions', null],
      ['agents', 1_234],
    ]);
  });

  it('says when nothing is recorded, shows the newest rows up to the limit, and refuses a limit out of range', async () => {
    expect((await run((d) => peerLog({}, d))).printed).toEqual(['No cross-Tower attempts recorded.']);
    for (let i = 0; i < 3; i++) recordCall(forPeer(), 'unavailable', 'tower-offline', harness.clock.now + i);
    const limited = (await run((d) => peerLog({ limit: 2 }, d))).printed;
    expect(limited).toHaveLength(3);
    expect(limited[0].startsWith(ISO(harness.clock.now + 2))).toBe(true);
    expect(limited[2]).toBe('[info] Older attempts are not shown. Show more with: afx peer log --limit <count>');
    expect((await run((d) => peerLog({ limit: 0 }, d))).error).toBe("'--limit' must be a whole number from 1: got 0.");
    for (const limit of ['0', '1001', '-1', '2.5', 'x']) {
      expect((await harness.raw('GET', `/api/peer/log?limit=${limit}`)).status).toBe(400);
    }
  });

  it('shows the marks set now first, and drops them when they clear', async () => {
    for (let i = 0; i < PEER_RUN_MARK_LENGTH; i++) store.notePeerAnswer(harness.db, DEVVM, 'not-verified', T0 + i);
    store.notePeerAnswer(harness.db, MBP, 'clock-skew', T0 + 10);
    const marked = (await run((d) => peerLog({}, d))).printed;
    expect(marked).toEqual([
      `! devvm: not verifying: its last ${PEER_RUN_MARK_LENGTH} messages from here were not verified there, since ${ISO(T0)}. The two Towers may disagree about the contract; this Tower keeps retrying at the capped interval.`,
      `! mbp: clock out of range: it refused a message from here as clock-skew at ${ISO(T0 + 10)}. Its clock may be wrong (Codev Cloud's clock is the reference); this Tower keeps retrying.`,
      'No cross-Tower attempts recorded.',
    ]);
    expect((await run((d) => peerLog({ tower: 'mbp' }, d))).printed[0]).toMatch(/^! mbp: clock out of range/);
    store.notePeerAnswer(harness.db, DEVVM, null, T0 + 20);
    store.notePeerAnswer(harness.db, MBP, null, T0 + 20);
    expect((await run((d) => peerLog({}, d))).printed).toEqual(['No cross-Tower attempts recorded.']);
  });
});

/** Resolve an outbox row as the peer's acceptance would. */
function resolveAccepted(row: store.PeerOutboxRow): void {
  store.resolveOutbox(harness.db, row.messageId, { state: 'accepted', outcome: 'delivered', reason: null, attempted: true }, harness.clock.now);
}

describe('afx peer list: the marks (G10, G12, G15)', () => {
  beforeEach(() => {
    harness.cloud.refreshProblem = 'recent';
  });

  it('shows each mark under its Tower while it is set, and drops it when it clears', async () => {
    for (let i = 0; i < PEER_RUN_MARK_LENGTH; i++) store.notePeerAnswer(harness.db, DEVVM, 'cloud-error', T0 + i);
    expect((await run((d) => peerList({}, d))).printed).toEqual([
      'Remote messaging: off — a human turns it on with: afx peer on',
      'devvm  you  online  may message this Tower: nothing',
      `  ! cloud error: Codev Cloud failed the last ${PEER_RUN_MARK_LENGTH} messages to it, since ${ISO(T0)}, as it cannot build a valid statement for this pair. This Tower keeps retrying at the capped interval.`,
      'mbp    you  online  may message this Tower: nothing',
    ]);
    store.notePeerAnswer(harness.db, DEVVM, null, T0 + 10);
    expect((await run((d) => peerList({}, d))).printed).toHaveLength(3);
  });

  it('shows no mark for a run shorter than the mark needs', async () => {
    for (let i = 0; i < PEER_RUN_MARK_LENGTH - 1; i++) store.notePeerAnswer(harness.db, DEVVM, 'not-verified', T0 + i);
    expect((await run((d) => peerList({}, d))).printed.some((line) => line.includes('not verifying'))).toBe(false);
  });

  it("says this Tower's own clock may be out of range while a request was refused as clock-skew in the last 10 minutes", async () => {
    const at = harness.clock.now - 60_000;
    store.insertRecord(harness.db, {
      direction: 'inbound', at, kind: 'message', peerTowerId: MBP, peerSlug: 'mbp', tunnelSession: 's1', messageId: randomUUID(),
      fromAddress: null, toAddress: null, payloadSize: 100, outcome: 'refused', reason: 'clock-skew',
    });
    const note = `[info] This Tower's clock may be out of range: it refused a request from another Tower as clock-skew at ${ISO(at)}, and Codev Cloud's clock is the reference. Check this machine's clock.`;
    expect((await run((d) => peerList({}, d))).printed.at(-1)).toBe(note);
    expect((await run((d) => peerLog({}, d))).printed[0]).toBe(`! ${note.slice('[info] '.length)}`);
    harness.clock.now = at + 10 * 60_000 + 1;
    expect((await run((d) => peerList({}, d))).printed).not.toContain(note);
  });
});

describe('released mail still waiting, on afx peer off and afx peer revoke (the architect\'s ruling, 04:51Z)', () => {
  it('afx peer off says how many released messages from other Towers still wait, and how to stop one', async () => {
    await run((d) => peerOn(HUMAN, d));
    mailbox.release(harness.db, heldForRelease(DEVVM), harness.clock.now);
    mailbox.release(harness.db, heldForRelease(MBP), harness.clock.now);
    heldForRelease(DEVVM); // still held for release: not released, so not counted
    expect((await run((d) => peerOff({}, d))).printed).toEqual([
      '[ok] Remote messaging is off for ana-s-mbp. It sends nothing to other Towers and accepts nothing from them.',
      '[info] 2 messages from other Towers were released by a human and still wait to be delivered here: a release stands. Stop one with: afx inbox dismiss <id>',
    ]);
  });

  it("afx peer revoke counts the revoked Tower's released mail only, and says nothing when none waits", async () => {
    await run((d) => peerGrant({ tower: 'devvm', all: true, ...HUMAN }, d));
    await run((d) => peerGrant({ tower: 'mbp', all: true, ...HUMAN }, d));
    mailbox.release(harness.db, heldForRelease(DEVVM), harness.clock.now);
    expect((await run((d) => peerRevoke({ tower: 'devvm' }, d))).printed).toEqual([
      '[ok] Removed the grant for devvm: it may no longer message this Tower.',
      '[info] One message from devvm was released by a human and still waits to be delivered here: a release stands. Stop one with: afx inbox dismiss <id>',
    ]);
    expect((await run((d) => peerRevoke({ tower: 'mbp' }, d))).printed).toEqual(['[ok] Removed the grant for mbp: it may no longer message this Tower.']);
  });
});

describe('GET /api/peer/outbox and GET /api/peer/status', () => {
  it("lists one workspace's mail waiting for a peer, oldest first, under any spelling of its path", async () => {
    const real = join(dir, 'real-ws');
    const link = join(dir, 'link-ws');
    mkdirSync(real);
    symlinkSync(real, link);
    const first = forPeer({ workspace: link });
    const second = forPeer({ workspace: real, peer: MBP });
    forPeer({ workspace: OTHER });
    harness.cloud.inFlight = first.messageId;
    for (const spelling of [real, link]) {
      const answer = (await harness.raw('GET', `/api/peer/outbox?workspace=${encodeURIComponent(spelling)}`)).body as unknown as PeerOutboxResponse;
      expect(answer.paused).toBeNull();
      expect(answer.messages.map((m) => m.id)).toEqual([first.messageId, second.messageId]);
      expect(answer.messages[0]).toMatchObject({ peerName: 'devvm', state: 'held', reason: 'queued', inFlight: true, fromAgent: 'architect:main' });
      expect(answer.messages[1]).toMatchObject({ peerName: 'mbp', inFlight: false });
      expect(JSON.stringify(answer)).not.toContain(BODY);
    }
    harness.cloud.paused = 'remote-off';
    expect(((await harness.raw('GET', `/api/peer/outbox?workspace=${encodeURIComponent(real)}`)).body as unknown as PeerOutboxResponse).paused).toBe('remote-off');
    expect((await harness.raw('GET', '/api/peer/outbox')).status).toBe(400);
  });

  it('gives the next try for the head of each queue only', async () => {
    const head = forPeer();
    const behind = forPeer();
    store.recordOutboxAttempt(harness.db, head.messageId, { outcome: 'unavailable', reason: 'tower-offline', nextAttemptAt: harness.clock.now + 5_000 }, harness.clock.now);
    const answer = (await harness.raw('GET', `/api/peer/outbox?workspace=${encodeURIComponent(CODEV)}`)).body as unknown as PeerOutboxResponse;
    expect(answer.messages.map((m) => [m.id, m.reason, m.nextAttemptAt])).toEqual([
      [head.messageId, 'tower-offline', harness.clock.now + 5_000],
      [behind.messageId, 'queued', null],
    ]);
  });

  it('answers the status from what this Tower knows: the switch, its name, the tunnel and the cached list', async () => {
    const before = harness.cloud.refreshes;
    const status = (await harness.raw('GET', '/api/peer/status')).body as unknown as PeerStatusResponse;
    expect(status).toEqual({ remoteMessaging: 'off', towerName: 'ana-s-mbp', tunnel: 'up', peers: { listed: 2, online: 2, listedAt: T0 }, coordinatorReminder: null });
    expect(harness.cloud.refreshes).toBe(before);
    await run((d) => peerOn(HUMAN, d));
    harness.cloud.tunnelUp = false;
    expect((await harness.raw('GET', '/api/peer/status')).body).toMatchObject({ remoteMessaging: 'on', tunnel: 'down' });
  });

  it('carries the marks on GET /api/peer/towers, and the log route answers in its shape', async () => {
    store.notePeerAnswer(harness.db, MBP, 'clock-skew', T0 + 5);
    const towers = (await harness.raw('GET', '/api/peer/towers')).body as { towers: Array<{ name: string; marks: unknown[] }>; clockSkewSince: number | null };
    expect(towers.towers.find((t) => t.name === 'mbp')?.marks).toEqual([{ mark: 'clock-out-of-range', run: 1, since: T0 + 5, lastAt: T0 + 5 }]);
    expect(towers.towers.find((t) => t.name === 'devvm')?.marks).toEqual([]);
    expect(towers.clockSkewSince).toBeNull();
    const log = (await harness.raw('GET', '/api/peer/log')).body as unknown as PeerLogResponse;
    expect(log).toEqual({
      entries: [],
      coordinatorChanges: [],
      coordinatorAnswers: [],
      truncated: false,
      marks: [{ mark: 'clock-out-of-range', run: 1, since: T0 + 5, lastAt: T0 + 5, peerTowerId: MBP, peer: 'mbp' }],
      clockSkewSince: null,
    });
  });
});

describe('afx tower status: remote messaging', () => {
  it("shows this Tower's name, the switch and the peers online, from what this Tower knows", async () => {
    const lines: string[] = [];
    vi.spyOn(logger, 'header').mockImplementation((t: string) => void lines.push(`# ${t}`));
    vi.spyOn(logger, 'kv').mockImplementation((k: string, v: unknown) => void lines.push(`${k}: ${String(v)}`));
    vi.spyOn(logger, 'blank').mockImplementation(() => {});
    try {
      await renderTowerRemoteMessaging(harness.client);
      await run((d) => peerOn(HUMAN, d));
      await renderTowerRemoteMessaging(harness.client);
    } finally {
      vi.restoreAllMocks();
    }
    expect(lines).toEqual([
      '# Remote Messaging',
      'Name: ana-s-mbp',
      'Remote messaging: off (a human turns it on with: afx peer on)',
      'Peers: 2 of 2 peers online',
      '# Remote Messaging',
      'Name: ana-s-mbp',
      'Remote messaging: on',
      'Peers: 2 of 2 peers online',
    ]);
  });
});

// ===========================================================================
// Spec 2125, phase 4: afx peer coordinator [allow | deny], the reminder, and the answer route
// ===========================================================================

/** The registration the harness holds, as an answer names it. */
const ANSWERED_UNDER = { serverUrl: 'https://cloud.example', towerId: '01JSELF0000000000000000AAA' };

/** A terminal with `typed` waiting at it (`null`: end of input), or no terminal at all. */
function terminal(typed: string | null): ConsentIO {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  if (typed === null) input.end();
  else input.write(typed);
  return { input, output, isInteractive: () => true };
}
function offTerminal(): ConsentIO {
  return { input: new PassThrough(), output: new PassThrough(), isInteractive: () => false };
}

/** The role's grants, as rows a test reads at a glance. */
function roleGrantRows(): Array<[string, string | null, string | null, string | null]> {
  return store.listGrants(harness.db, { towerId: null, coordinator: true }).map((g) => [g.capability, g.scope, g.mode, g.registration]);
}

const BUNDLE_ROWS = [
  ['mail', 'every-architect', 'deliver', FETCHED_FOR],
  ['read', null, null, FETCHED_FOR],
  ['read-decisions', null, null, FETCHED_FOR],
];

const REMINDER_LINES = [
  "The account's coordinator (mbp) may not message or read this Tower.",
  "A person allows it on the Attention tab of this Tower's page, or with: afx peer coordinator allow",
];

describe("afx peer coordinator: who the account's coordinator is, and what it may do here (Spec 2125)", () => {
  it('a named coordinator nobody has answered for: what it may do, and the reminder', async () => {
    listCoordinator(MBP);
    expect((await run((d) => peerCoordinator({}, d))).printed).toEqual([
      "The account's coordinator: mbp (from this Tower's peer list at 2026-11-01T12:00:00.001Z).",
      "The account's coordinator (now mbp) may not message or read this Tower.",
      "No person has answered for the account's coordinator under this registration.",
      ...REMINDER_LINES,
    ]);
  });

  it('this Tower as the coordinator, no coordinator, a cloud that does not say, and not connected', async () => {
    listCoordinator('self');
    expect((await run((d) => peerCoordinator({}, d))).printed).toEqual([
      "This Tower is your account's coordinator.",
      "No person has answered for the account's coordinator under this registration.",
    ]);
    listCoordinator(null);
    expect((await run((d) => peerCoordinator({}, d))).printed[0]).toBe(
      "Your account has no coordinator (from this Tower's peer list at 2026-11-01T12:00:00.001Z).",
    );
    // The harness's first listing carries no roles at all: a cloud from before coordinators.
    store.writeListing(harness.db, { relay: { protocols: [1] }, limits: LIMITS, towers: [tower(MBP, 'mbp')], fetchedFor: FETCHED_FOR }, T0 + 3);
    expect((await run((d) => peerCoordinator({}, d))).printed[0]).toBe(
      "Codev Cloud does not say whether your account has a coordinator (from this Tower's peer list at 2026-11-01T12:00:00.003Z): it is older than coordinators.",
    );
    harness.cloud.registration = null;
    expect((await run((d) => peerCoordinator({}, d))).printed).toEqual([
      "This Tower is not connected to Codev Cloud, so no grant to the account's coordinator applies here. Connect it with: afx tower connect",
    ]);
  });

  it('the reminder in afx tower status, GET /api/peer/status and afx peer list, and the coordinator row', async () => {
    listCoordinator(MBP);
    expect((await harness.raw('GET', '/api/peer/status')).body.coordinatorReminder).toBe(REMINDER_LINES.join('\n'));
    const towers = (await harness.raw('GET', '/api/peer/towers')).body as { towers: Array<Record<string, unknown>>; coordinatorReminder: string };
    expect(towers.coordinatorReminder).toBe(REMINDER_LINES.join('\n'));
    expect(towers.towers.map((t) => [t.name, t.coordinator, t.asCoordinator])).toEqual([
      ['devvm', false, null],
      ['mbp', true, 'may not message or read this Tower'],
    ]);

    const listed = await run((d) => peerList({}, d));
    expect(listed.printed).toEqual(expect.arrayContaining(["  * the account's coordinator: may not message or read this Tower"]));
    expect(listed.printed.filter((l) => l.startsWith('[warn]'))).toEqual(REMINDER_LINES.map((l) => `[warn] ${l}`));

    const warned: string[] = [];
    vi.spyOn(logger, 'header').mockImplementation(() => {});
    vi.spyOn(logger, 'kv').mockImplementation(() => {});
    vi.spyOn(logger, 'blank').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation((m: string) => void warned.push(m));
    try {
      await renderTowerRemoteMessaging(harness.client);
    } finally {
      vi.restoreAllMocks();
    }
    expect(warned).toEqual(REMINDER_LINES);
  });

  it('no reminder while this Tower is not connected, or the listing names no other coordinator', async () => {
    for (const coordinator of [null, 'self'] as const) {
      listCoordinator(coordinator);
      expect((await harness.raw('GET', '/api/peer/status')).body.coordinatorReminder, String(coordinator)).toBeNull();
    }
    listCoordinator(MBP);
    harness.cloud.registration = null;
    expect((await harness.raw('GET', '/api/peer/status')).body.coordinatorReminder).toBeNull();
  });
});

describe('afx peer coordinator allow (Spec 2125)', () => {
  it('off a terminal without the flag: refused before Tower is asked, and nothing changes', async () => {
    listCoordinator(MBP);
    harness.deps.io = offTerminal();
    const refused = await run((d) => peerCoordinatorAllow({}, d));
    expect(refused.error).toBe(
      "Allowing the account's coordinator is a human's decision. At a terminal a person runs: afx peer coordinator allow. " +
        'Elsewhere a human runs: afx peer coordinator allow --a-human-explicitly-approved-this',
    );
    expect(roleGrantRows()).toEqual([]);
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
  });

  it('with the flag: the question printed, the bundle bound to this registration, the switch on and reported, the answer recorded', async () => {
    listCoordinator(MBP);
    harness.deps.io = offTerminal();
    const allowed = await run((d) => peerCoordinatorAllow(HUMAN, d));
    expect(allowed.error).toBeNull();
    expect(allowed.printed).toEqual([
      ...questionLines('mbp'),
      "[ok] Remote messaging is on. The account's coordinator (now mbp) may message every architect here and read this Tower.",
    ]);
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
    expect(store.readRemoteMessaging(harness.db).state).toBe('on');
    expect(harness.cloud.reported).toEqual(['on']);
    expect(harness.cloud.wakes).toBe(1);
    expect(store.readCoordinatorAnswer(harness.db)).toEqual({ answer: 'allow', answeredAt: harness.clock.now, registration: FETCHED_FOR, via: 'command' });
    expect(harness.logged).toContain("INFO Peer: a person allowed the account's coordinator (at this machine, with the command)");
    expect((await harness.raw('GET', '/api/peer/status')).body.coordinatorReminder).toBeNull();

    // Asked again: nothing to add, and no request made.
    const again = await run((d) => peerCoordinatorAllow(HUMAN, d));
    expect(again.printed).toEqual(["[ok] The account's coordinator (now mbp) may message every architect here and read this Tower. Nothing to add."]);
    expect(harness.cloud.reported).toEqual(['on']);
  });

  it('at a terminal: y allows; Enter, no and end of input change nothing, and say how a no is recorded', async () => {
    for (const typed of ['\n', 'no\n', null]) {
      listCoordinator(MBP);
      harness.deps.io = terminal(typed);
      const declined = await run((d) => peerCoordinatorAllow({}, d));
      expect(declined.printed.slice(0, questionLines('mbp').length), JSON.stringify(typed)).toEqual(questionLines('mbp'));
      expect(declined.printed.at(-1)).toBe('[info] Nothing was changed. A person who means no records it with: afx peer coordinator deny');
      expect(roleGrantRows()).toEqual([]);
      expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
    }
    harness.deps.io = terminal('y\n');
    expect((await run((d) => peerCoordinatorAllow({}, d))).error).toBeNull();
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
  });

  it('adds only what is missing, says what was already here, and leaves other role grants as they are', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d));
    await run((d) => peerGrant({ ...ROLE, addresses: ['codev:architect:local'], hold: true, ...HUMAN }, d));
    harness.deps.io = offTerminal();
    const allowed = await run((d) => peerCoordinatorAllow(HUMAN, d));
    expect(allowed.printed[0]).toBe(
      "[info] The account's coordinator (now mbp) may message codev:architect:local (held for release) and read this Tower; may not read decisions.",
    );
    expect(roleGrantRows()).toEqual(
      expect.arrayContaining([...BUNDLE_ROWS, ['mail', 'architect', 'hold', FETCHED_FOR]]),
    );
    expect(roleGrantRows()).toHaveLength(4);
  });

  it('turns the switch on when the bundle is whole but the switch is off', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, architects: true, read: true, readDecisions: true, ...HUMAN }, d));
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
    harness.deps.io = offTerminal();
    expect((await run((d) => peerCoordinatorAllow(HUMAN, d))).printed.at(-1)).toBe(
      "[ok] Remote messaging is on. The account's coordinator (now mbp) may message every architect here and read this Tower.",
    );
    expect(store.readRemoteMessaging(harness.db).state).toBe('on');
  });

  it('refuses when the listing names no other coordinator, after fetching it once more', async () => {
    harness.deps.io = offTerminal();
    listCoordinator(null);
    expect((await run((d) => peerCoordinatorAllow(HUMAN, d))).error).toBe(
      "Your account has no coordinator (from this Tower's peer list at 2026-11-01T12:00:00.001Z): nothing was granted.",
    );
    expect(harness.cloud.refreshes).toBeGreaterThanOrEqual(1);
    listCoordinator('self');
    expect((await run((d) => peerCoordinatorAllow(HUMAN, d))).error).toBe(
      "This Tower is your account's coordinator: there is no other coordinator to allow.",
    );
    // Given since the cached listing: found on the fetch, and allowed.
    listCoordinator(null);
    harness.cloud.refreshProblem = null;
    harness.cloud.onRefresh = () => listCoordinator(MBP, T0 + 2);
    expect((await run((d) => peerCoordinatorAllow(HUMAN, d))).error).toBeNull();
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
    expect(roleGrantRows()).toHaveLength(3);
    expect(store.listGrants(harness.db, { towerId: MBP, coordinator: false })).toEqual([]);
  });

  it('fetches the listing again even when the cache names a coordinator, and refuses when the latest names none or this Tower', async () => {
    harness.deps.io = offTerminal();
    harness.cloud.refreshProblem = null;
    for (const [latest, refusal] of [
      [null, "Your account has no coordinator (from this Tower's peer list at 2026-11-01T12:00:00.002Z): nothing was granted."],
      ['self', "This Tower is your account's coordinator: there is no other coordinator to allow."],
    ] as const) {
      listCoordinator(MBP);
      harness.cloud.onRefresh = () => listCoordinator(latest, T0 + 2);
      const before = harness.cloud.refreshes;
      expect((await run((d) => peerCoordinatorAllow(HUMAN, d))).error, String(latest)).toBe(refusal);
      expect(harness.cloud.refreshes - before).toBeGreaterThanOrEqual(1);
      expect(roleGrantRows()).toEqual([]);
      expect(store.readRemoteMessaging(harness.db).state).toBe('off');
      expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
    }

    // The route itself fetches again before a yes, whatever the CLI did: a cached mbp that the
    // latest listing no longer names is not allowed.
    listCoordinator(MBP);
    harness.cloud.onRefresh = () => listCoordinator(null, T0 + 3);
    const posted = await harness.raw('POST', '/api/peer/coordinator', { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true });
    expect(posted.status).toBe(409);
    expect(roleGrantRows()).toEqual([]);
    expect(harness.cloud.reported).toEqual([]);
  });

  it('the question names the coordinator the latest listing names, not the cached one', async () => {
    listCoordinator(MBP);
    harness.cloud.refreshProblem = null;
    harness.cloud.onRefresh = () => listCoordinator(DEVVM, T0 + 2);
    harness.deps.io = offTerminal();
    const allowed = await run((d) => peerCoordinatorAllow(HUMAN, d));
    expect(allowed.error).toBeNull();
    expect(allowed.printed.slice(0, questionLines('devvm').length)).toEqual(questionLines('devvm'));
    expect(store.listGrants(harness.db, { towerId: DEVVM, coordinator: false })).toEqual([]);
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
  });
});

describe('afx peer coordinator deny (Spec 2125)', () => {
  async function allowFirst(): Promise<void> {
    listCoordinator(MBP);
    harness.deps.io = offTerminal();
    await run((d) => peerCoordinatorAllow(HUMAN, d));
    expect(roleGrantRows()).toHaveLength(3);
  }

  it('at a terminal, confirmed: every grant of the role removed, and the no recorded', async () => {
    await allowFirst();
    harness.deps.io = terminal('y\n');
    expect((await run((d) => peerCoordinatorDeny({}, d))).printed).toEqual([
      "[ok] Nothing is granted to the account's coordinator, and your no is recorded. Its 3 grants here were removed.",
    ]);
    expect(roleGrantRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toMatchObject({ answer: 'deny', registration: FETCHED_FOR });
    // A no leaves the switch as it was: other Towers' grants may need it.
    expect(store.readRemoteMessaging(harness.db).state).toBe('on');
    expect((await harness.raw('GET', '/api/peer/status')).body.coordinatorReminder).toBeNull();
  });

  it('at a terminal, Enter or end of input: nothing changes', async () => {
    await allowFirst();
    for (const typed of ['\n', null]) {
      harness.deps.io = terminal(typed);
      expect((await run((d) => peerCoordinatorDeny({}, d))).printed).toEqual(['[info] Nothing was changed.']);
      expect(roleGrantRows()).toHaveLength(3);
    }
  });

  it('off a terminal without the flag: access removed, no answer recorded, so the reminder stays', async () => {
    await allowFirst();
    harness.deps.io = offTerminal();
    expect((await run((d) => peerCoordinatorDeny({}, d))).printed).toEqual([
      "[ok] The account's coordinator may not message or read this Tower. Its 3 grants here were removed.",
      '[info] No answer was recorded, so the reminder stays until a person answers: at a terminal, afx peer coordinator deny; elsewhere, afx peer coordinator deny --a-human-explicitly-approved-this',
    ]);
    expect(roleGrantRows()).toEqual([]);
    // The yes recorded before stands, so the reminder does not show; a fresh registration would show it.
    expect(store.readCoordinatorAnswer(harness.db)?.answer).toBe('allow');
  });

  it('off a terminal with the flag: removed and recorded', async () => {
    await allowFirst();
    harness.deps.io = offTerminal();
    expect((await run((d) => peerCoordinatorDeny(HUMAN, d))).printed[0]).toBe(
      "[ok] Nothing is granted to the account's coordinator, and your no is recorded. Its 3 grants here were removed.",
    );
    expect(store.readCoordinatorAnswer(harness.db)?.answer).toBe('deny');
  });

  it('removes role grants made under any registration', async () => {
    listCoordinator(MBP);
    await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d));
    harness.cloud.registration = REGISTERED_AGAIN;
    harness.deps.io = offTerminal();
    expect((await run((d) => peerCoordinatorDeny(HUMAN, d))).printed[0]).toBe(
      "[ok] Nothing is granted to the account's coordinator, and your no is recorded. Its one grant here was removed.",
    );
    expect(roleGrantRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toMatchObject({ answer: 'deny', registration: REGISTERED_AGAIN });
  });
});

describe('POST /api/peer/coordinator (Spec 2125)', () => {
  it('refuses a yes without the approval, and a malformed request', async () => {
    listCoordinator(MBP);
    for (const body of [{ answer: 'allow', registration: ANSWERED_UNDER }, { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: false }]) {
      expect(await harness.raw('POST', '/api/peer/coordinator', body)).toMatchObject({ status: 403, body: { error: 'HUMAN_APPROVAL_REQUIRED' } });
    }
    for (const body of [
      { answer: 'maybe', registration: ANSWERED_UNDER },
      { answer: 'deny' },
      { answer: 'deny', registration: { serverUrl: 'https://cloud.example', towerId: 'two words' } },
      { answer: 'deny', registration: 'https://cloud.example 01JSELF0000000000000000AAA' },
    ]) {
      expect((await harness.raw('POST', '/api/peer/coordinator', body)).body.error, JSON.stringify(body)).toBe('INVALID_PARAMS');
    }
    expect(roleGrantRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
  });

  it('refuses an answer given under a registration this Tower does not hold, or with none held', async () => {
    listCoordinator(MBP);
    const other = { serverUrl: 'https://cloud.example', towerId: '01JSELFAGAIN000000000000AA' };
    for (const answer of ['allow', 'deny']) {
      expect(await harness.raw('POST', '/api/peer/coordinator', { answer, registration: other, humanApproved: true })).toMatchObject({
        status: 409,
        body: { error: 'REGISTRATION_CHANGED' },
      });
    }
    harness.cloud.registration = null;
    expect(await harness.raw('POST', '/api/peer/coordinator', { answer: 'deny', registration: ANSWERED_UNDER, humanApproved: true })).toMatchObject({
      status: 409,
      body: { error: 'NOT_CONNECTED' },
    });
    expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
  });

  it('a yes is one transaction: a failure part way leaves no part of the bundle, the switch off, and no answer', async () => {
    listCoordinator(MBP);
    harness.db.exec(`
      CREATE TRIGGER fail_read_decisions BEFORE INSERT ON peer_grants
      WHEN NEW.capability = 'read-decisions'
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    `);
    const failed = await harness.raw('POST', '/api/peer/coordinator', { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true });
    expect(failed.status).toBe(500);
    expect(roleGrantRows()).toEqual([]);
    expect(store.readRemoteMessaging(harness.db).state).toBe('off');
    expect(store.readCoordinatorAnswer(harness.db)).toBeNull();
    expect(harness.cloud.reported).toEqual([]);
    expect(harness.cloud.wakes).toBe(0);
  });

  it('the answer names what changed, and the coordinator as it is after', async () => {
    listCoordinator(MBP);
    const allowed = await harness.raw('POST', '/api/peer/coordinator', { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({
      answer: 'allow',
      recorded: true,
      removed: [],
      switchChanged: true,
      releasedWaiting: 0,
      coordinator: { bundleWhole: true, reminder: null, remoteMessaging: 'on', registration: ANSWERED_UNDER },
    });
    expect((allowed.body.changes as unknown[]).length).toBe(3);
    const denied = await harness.raw('POST', '/api/peer/coordinator', { answer: 'deny', registration: ANSWERED_UNDER });
    expect(denied.body).toMatchObject({ answer: 'deny', recorded: false, switchChanged: false, coordinator: { bundleWhole: false } });
    expect((denied.body.removed as unknown[]).length).toBe(3);
    expect(harness.logged).toContain("INFO Peer: the account's coordinator's 3 grant(s) removed; no answer recorded");
  });
});

describe("POST /api/peer/coordinator through Codev Cloud's address (Spec 2388)", () => {
  const tunnel = { 'x-codev-tunnel-proxy': '1' };
  const allow = { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true } as const;
  const deny = { answer: 'deny', registration: ANSWERED_UNDER, humanApproved: true } as const;
  const post = (body: Record<string, unknown>, headers: Record<string, string> = {}) => harness.raw('POST', '/api/peer/coordinator', body, headers);
  const answerLines = () => store.listCoordinatorAnswers(harness.db, { limit: 100 }).map((a) => [a.answer, a.via]);

  /** Nothing an answer writes: no role grant, the switch off, no answer, no line of the answers' history. */
  function expectNothingWritten(why: string): void {
    expect(roleGrantRows(), why).toEqual([]);
    expect(store.readRemoteMessaging(harness.db).state, why).toBe('off');
    expect(store.readCoordinatorAnswer(harness.db), why).toBeNull();
    expect(answerLines(), why).toEqual([]);
  }

  it('a yes through the tunnel: the switch on, the bundle bound to the registration, the answer recorded as through Codev Cloud', async () => {
    listCoordinator(MBP);
    const allowed = await post(allow, tunnel);
    expect(allowed).toMatchObject({
      status: 200,
      body: { answer: 'allow', recorded: true, switchChanged: true, coordinator: { reminder: null, answer: { answer: 'allow', via: 'cloud' } } },
    });
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
    expect(store.readRemoteMessaging(harness.db).state).toBe('on');
    expect(store.readCoordinatorAnswer(harness.db)).toEqual({ answer: 'allow', answeredAt: harness.clock.now, registration: FETCHED_FOR, via: 'cloud' });
    expect(store.listCoordinatorAnswers(harness.db, { limit: 100 })).toMatchObject([
      { answer: 'allow', via: 'cloud', registration: FETCHED_FOR, at: harness.clock.now },
    ]);
    expect(harness.logged).toContain("INFO Peer: a person allowed the account's coordinator (through Codev Cloud's address)");
    expect(harness.cloud.reported).toEqual(['on']);
  });

  it('a yes through the tunnel is one transaction: its history line failing leaves no grant, the switch off and no answer', async () => {
    listCoordinator(MBP);
    harness.db.exec(`
      CREATE TRIGGER fail_answer_line BEFORE INSERT ON peer_coordinator_answers
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    `);
    expect((await post(allow, tunnel)).status).toBe(500);
    expectNothingWritten('failed part way');
    expect(harness.cloud.reported).toEqual([]);
  });

  it('a no through the tunnel: every grant of the role removed, and the no recorded as through Codev Cloud', async () => {
    listCoordinator(MBP);
    expect((await post(allow)).status).toBe(200);
    harness.clock.now += 1_000;
    const denied = await post(deny, tunnel);
    expect(denied).toMatchObject({
      status: 200,
      body: { answer: 'deny', recorded: true, coordinator: { reminder: null, answer: { answer: 'deny', via: 'cloud' } } },
    });
    expect((denied.body.removed as unknown[]).length).toBe(3);
    expect(roleGrantRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(harness.db)).toEqual({ answer: 'deny', answeredAt: harness.clock.now, registration: FETCHED_FOR, via: 'cloud' });
    expect(answerLines()).toEqual([
      ['deny', 'cloud'],
      ['allow', 'command'],
    ]);
    expect(harness.logged).toContain("INFO Peer: a person said no to the account's coordinator (through Codev Cloud's address); 3 grant(s) removed");
  });

  it('each refusal through the tunnel answers exactly as it does locally, and writes nothing', async () => {
    const other = { serverUrl: 'https://cloud.example', towerId: '01JSELFAGAIN000000000000AA' };
    const unregistered = () => {
      listCoordinator(MBP);
      harness.cloud.registration = null;
    };
    const cases: Array<[string, () => void, Record<string, unknown>]> = [
      ['no registration, a yes', unregistered, allow],
      ['no registration, a no', unregistered, deny],
      ['no coordinator named', () => listCoordinator(null), allow],
      ['this Tower named', () => listCoordinator('self'), allow],
      ['another registration named, a yes', () => listCoordinator(MBP), { ...allow, registration: other }],
      ['another registration named, a no', () => listCoordinator(MBP), { ...deny, registration: other }],
      [
        'the registration changed during the fetch',
        () => {
          listCoordinator(MBP);
          harness.cloud.onRefresh = () => {
            harness.cloud.registration = REGISTERED_AGAIN;
          };
        },
        allow,
      ],
    ];
    const expected = ['NOT_CONNECTED', 'NOT_CONNECTED', 'NO_COORDINATOR', 'NO_COORDINATOR', 'REGISTRATION_CHANGED', 'REGISTRATION_CHANGED', 'REGISTRATION_CHANGED'];
    for (const [i, [name, arrange, body]] of cases.entries()) {
      const answers: Array<{ status: number; body: Record<string, unknown> }> = [];
      for (const headers of [{}, tunnel]) {
        harness.cloud.registration = FETCHED_FOR;
        harness.cloud.onRefresh = null;
        arrange();
        answers.push(await post(body, headers));
        expectNothingWritten(name);
      }
      expect(answers[1], name).toEqual(answers[0]);
      expect(answers[1], name).toMatchObject({ status: 409, body: { error: expected[i] } });
    }
    expect(harness.cloud.reported).toEqual([]);
  });

  it('without the human marker, locally and through the tunnel: a yes is refused, and a no removes grants but records nothing, so the reminder stays', async () => {
    listCoordinator(MBP);
    for (const headers of [{}, tunnel]) {
      for (const marker of [{}, { humanApproved: false }]) {
        const refused = await post({ answer: 'allow', registration: ANSWERED_UNDER, via: 'page', ...marker }, headers);
        expect(refused).toMatchObject({ status: 403, body: { error: 'HUMAN_APPROVAL_REQUIRED' } });
        expectNothingWritten(JSON.stringify([headers, marker]));
      }
      store.putGrant(
        harness.db,
        { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: FETCHED_FOR },
        harness.clock.now,
      );
      const denied = await post({ answer: 'deny', registration: ANSWERED_UNDER, via: 'page' }, headers);
      expect(denied).toMatchObject({ status: 200, body: { answer: 'deny', recorded: false } });
      expect((denied.body.removed as unknown[]).length).toBe(1);
      expectNothingWritten(JSON.stringify(headers));
      expect((await harness.raw('GET', '/api/peer/coordinator')).body.reminder).toBe(REMINDER_LINES.join('\n'));
    }
  });

  it('takes only a body declared JSON, refused before the body is read; JSON with parameters, in any case, is admitted', async () => {
    listCoordinator(MBP);
    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx']) {
      for (const headers of [{}, tunnel]) {
        expect(await post(allow, { ...headers, 'Content-Type': type }), type).toMatchObject({ status: 415, body: { error: 'UNSUPPORTED_MEDIA_TYPE' } });
      }
    }
    // Refused before the body is read: a body that is not JSON at all is still a 415, not a 400.
    const garbled = await fetch(`http://127.0.0.1:${harness.port}/api/peer/coordinator`, {
      method: 'POST',
      headers: { ...tunnel, 'Content-Type': 'text/plain' },
      body: 'answer=allow&humanApproved=true',
    });
    expect(garbled.status).toBe(415);
    // No Content-Type at all.
    const untyped = await fetch(`http://127.0.0.1:${harness.port}/api/peer/coordinator`, {
      method: 'POST',
      headers: tunnel,
      body: new TextEncoder().encode(JSON.stringify(allow)),
    });
    expect(untyped.status).toBe(415);
    expectNothingWritten('not JSON');

    expect(await post(allow, { ...tunnel, 'Content-Type': 'application/json; charset=utf-8' })).toMatchObject({ status: 200, body: { recorded: true } });
    expect(await post(deny, { ...tunnel, 'Content-Type': 'Application/JSON' })).toMatchObject({ status: 200, body: { recorded: true } });
  });

  it('refuses a request the browser marks as from another site, same-site included; admits same-origin and a request without the header', async () => {
    listCoordinator(MBP);
    for (const site of ['cross-site', 'same-site', 'none']) {
      for (const headers of [{}, tunnel]) {
        for (const body of [allow, deny]) {
          expect(await post(body, { ...headers, 'Sec-Fetch-Site': site }), site).toMatchObject({ status: 403, body: { error: 'CROSS_SITE' } });
        }
      }
    }
    expectNothingWritten('cross-site');
    expect((await post(allow, { ...tunnel, 'Sec-Fetch-Site': 'same-site' })).body.message).toBe(
      "The answer is taken only from this Tower's own page: the browser marked this request as from elsewhere (Sec-Fetch-Site: same-site).",
    );
    expect(await post(allow, { ...tunnel, 'Sec-Fetch-Site': 'same-origin' })).toMatchObject({ status: 200, body: { recorded: true } });
    // The CLI sends no such header: its answer is taken as before.
    harness.deps.io = offTerminal();
    expect((await run((d) => peerCoordinatorDeny(HUMAN, d))).error).toBeNull();
    expect(answerLines()).toEqual([
      ['deny', 'command'],
      ['allow', 'cloud'],
    ]);
  });

  it('records which way each answer came: the tunnel mark whatever the body says, then the page, then the command; a role grant is the command', async () => {
    listCoordinator(MBP);
    const ways: Array<[Record<string, unknown>, Record<string, string>, PeerCoordinatorVia]> = [
      [{ ...allow, via: 'page' }, tunnel, 'cloud'],
      [allow, tunnel, 'cloud'],
      [{ ...allow, via: 'page' }, {}, 'page'],
      [allow, {}, 'command'],
      [{ ...deny, via: 'page' }, tunnel, 'cloud'],
      [{ ...deny, via: 'page' }, {}, 'page'],
      [deny, {}, 'command'],
    ];
    for (const [body, headers, via] of ways) {
      harness.clock.now += 1_000;
      const label = JSON.stringify([body, headers]);
      expect((await post(body, headers)).status, label).toBe(200);
      expect(store.readCoordinatorAnswer(harness.db)?.via, label).toBe(via);
      expect((await harness.raw('GET', '/api/peer/coordinator')).body.answer, label).toEqual({ answer: body.answer, answeredAt: harness.clock.now, via });
    }
    expect(answerLines()).toHaveLength(ways.length);

    // Any other way is refused, and nothing more is recorded.
    for (const via of ['cloud', 'command', 'PAGE', '', 1, true, null]) {
      for (const headers of [{}, tunnel]) {
        expect(await post({ ...allow, via }, headers), JSON.stringify(via)).toMatchObject({ status: 400, body: { error: 'INVALID_PARAMS' } });
      }
    }
    expect(answerLines()).toHaveLength(ways.length);

    harness.clock.now += 1_000;
    expect((await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d))).error).toBeNull();
    expect(store.readCoordinatorAnswer(harness.db)).toEqual({ answer: 'grant', answeredAt: harness.clock.now, registration: FETCHED_FOR, via: 'command' });
  });

  it('binds the answer to the registration it was given under: under a new registration the reminder is back', async () => {
    listCoordinator(MBP);
    expect((await post(allow, tunnel)).status).toBe(200);
    expect(store.readCoordinatorAnswer(harness.db)?.registration).toBe(FETCHED_FOR);
    expect((await harness.raw('GET', '/api/peer/coordinator')).body).toMatchObject({ answer: { answer: 'allow', via: 'cloud' }, reminder: null });
    harness.cloud.registration = REGISTERED_AGAIN;
    const after = (await harness.raw('GET', '/api/peer/coordinator')).body;
    expect(after.answer).toBeNull();
    expect(after.reminder).not.toBeNull();
  });

  it('two yeses at once through the tunnel: each answered in turn, the bundle made once, two lines of history, and no reminder after (scenario 20)', async () => {
    listCoordinator(MBP);
    const [first, second] = await Promise.all([post(allow, tunnel), post(allow, tunnel)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.body.switchChanged, second.body.switchChanged].sort()).toEqual([false, true]);
    expect(roleGrantRows()).toEqual(BUNDLE_ROWS);
    expect(answerLines()).toEqual([
      ['allow', 'cloud'],
      ['allow', 'cloud'],
    ]);
    expect(harness.cloud.reported).toEqual(['on']);
    expect((await harness.raw('GET', '/api/peer/coordinator')).body.reminder).toBeNull();
  });
});

describe('afx peer coordinator and afx peer log: which way an answer came (Spec 2388)', () => {
  const tunnel = { 'x-codev-tunnel-proxy': '1' };
  const allow = { answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true } as const;
  const deny = { answer: 'deny', registration: ANSWERED_UNDER, humanApproved: true } as const;
  const answerLineOf = async () => (await run((d) => peerCoordinator({}, d))).printed.find((l) => l.startsWith('A person'));

  it('afx peer coordinator ends the answer with its way, and says none for an answer recorded before Tower kept it', async () => {
    listCoordinator(MBP);
    await harness.raw('POST', '/api/peer/coordinator', allow, tunnel);
    expect(await answerLineOf()).toBe(`A person allowed it at ${ISO(harness.clock.now)}, through Codev Cloud's address.`);
    harness.db.prepare('UPDATE peer_settings SET coordinator_answer_via = NULL').run();
    expect(await answerLineOf()).toBe(`A person allowed it at ${ISO(harness.clock.now)}.`);

    harness.clock.now += 1_000;
    await harness.raw('POST', '/api/peer/coordinator', { ...deny, via: 'page' });
    expect(await answerLineOf()).toBe(`A person said no at ${ISO(harness.clock.now)}, on this Tower's page at its own address.`);
    harness.clock.now += 1_000;
    await harness.raw('POST', '/api/peer/coordinator', deny);
    expect(await answerLineOf()).toBe(`A person said no at ${ISO(harness.clock.now)}, at this machine, with the command.`);
    harness.clock.now += 1_000;
    await run((d) => peerGrant({ ...ROLE, read: true, ...HUMAN }, d));
    expect(await answerLineOf()).toBe(`A person chose what it may do (afx peer grant --coordinator) at ${ISO(harness.clock.now)}, at this machine.`);
  });

  it('GET /api/peer/log carries the answers in the window its rows cover, and none with ?tower=', async () => {
    listCoordinator(MBP);
    const r0 = harness.clock.now;
    recordCall(forPeer(), 'unavailable', 'tower-offline', r0);
    const allowedAt = (harness.clock.now += 1_000);
    await harness.raw('POST', '/api/peer/coordinator', allow, tunnel);
    const r1 = (harness.clock.now += 1_000);
    recordCall(forPeer(), 'unavailable', 'tower-offline', r1);
    const deniedAt = (harness.clock.now += 1_000);
    await harness.raw('POST', '/api/peer/coordinator', { ...deny, via: 'page' });
    const r2 = (harness.clock.now += 1_000);
    recordCall(forPeer(), 'unavailable', 'tower-offline', r2);

    const all = (await harness.raw('GET', '/api/peer/log')).body as unknown as PeerLogResponse;
    expect(all.coordinatorAnswers).toEqual([
      { at: deniedAt, answer: 'deny', via: 'page' },
      { at: allowedAt, answer: 'allow', via: 'cloud' },
    ]);
    // Two rows shown of three: the window starts at the older of them, after the yes.
    const two = (await harness.raw('GET', '/api/peer/log?limit=2')).body as unknown as PeerLogResponse;
    expect(two.truncated).toBe(true);
    expect(two.coordinatorAnswers).toEqual([{ at: deniedAt, answer: 'deny', via: 'page' }]);
    const devvm = (await harness.raw('GET', '/api/peer/log?tower=devvm')).body as unknown as PeerLogResponse;
    expect(devvm.entries).toHaveLength(3);
    expect(devvm.coordinatorAnswers).toEqual([]);
  });

  it('afx peer log interleaves the answers with the changes and the entries, newest first, and leaves them out with --tower', async () => {
    listCoordinator(MBP);
    const changedAt = harness.clock.now;
    observeCoordinator(harness.db, { holder: { towerId: MBP, slug: 'mbp' }, at: changedAt, source: 'listing' }, FETCHED_FOR);
    const allowedAt = (harness.clock.now += 1_000);
    await harness.raw('POST', '/api/peer/coordinator', allow, tunnel);
    const recordedAt = (harness.clock.now += 1_000);
    recordCall(forPeer(), 'unavailable', 'tower-offline', recordedAt);
    const grantedAt = (harness.clock.now += 1_000);
    await run((d) => peerGrant({ ...ROLE, readDecisions: true, ...HUMAN }, d));

    const printed = (await run((d) => peerLog({}, d))).printed;
    expect(printed).toEqual([
      `${ISO(grantedAt)}  *    a person chose what the account's coordinator may do (afx peer grant --coordinator), at this machine`,
      expect.stringMatching(new RegExp(`^${ISO(recordedAt)}  out  message to devvm`)),
      `${ISO(allowedAt)}  *    a person allowed the account's coordinator, through Codev Cloud's address`,
      `${ISO(changedAt)}  *    the account's coordinator is now mbp`,
    ]);
    const devvm = (await run((d) => peerLog({ tower: 'devvm' }, d))).printed;
    expect(devvm).toHaveLength(1);
    expect(devvm[0]).toContain('message to devvm');
  });

  it("an answer alone is something to show: the log does not say nothing is recorded", async () => {
    listCoordinator(MBP);
    await harness.raw('POST', '/api/peer/coordinator', allow, tunnel);
    expect((await run((d) => peerLog({}, d))).printed).toEqual([
      `${ISO(harness.clock.now)}  *    a person allowed the account's coordinator, through Codev Cloud's address`,
    ]);
  });
});
