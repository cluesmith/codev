/**
 * Spec 2402, the routes: the real peer route handler over HTTP, against a temporary database.
 *
 * - `POST /api/peer/coordinator`: `deny` from anyone, locally and through the tunnel, always
 *   recorded; `allow` a person's, refused through the tunnel, storing the bundle, clearing a no and
 *   leaving the switch alone; the media-type and `CROSS_SITE` checks before the body is read.
 * - The role's grant and revoke: the bundle stored first while the role has the default, a
 *   narrowing to nothing recorded as a no, a revoke after a no refused with nothing written, and
 *   every role write refused without a registration.
 * - `access` and `sentence` for every row of the rule and with the switch off, and `coordinator`
 *   on the status, list and grants responses.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import type { PeerListingTower } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { listingScope } from '../peer/peer-list.js';
import type { GrantWorld } from '../peer/grants.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import { resolvePeerSettings } from '../../lib/config.js';
import { COORDINATOR_NOT_CONNECTED, SELF_SENTENCE, SWITCH_OFF_NOTE } from '../peer/coordinator-words.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const T0 = Date.UTC(2026, 11, 16, 9, 0, 0, 0);
const SELF = '01JBETA00000000000000000AA';
const ALPHA = '01JALPHA0000000000000000AA';
const SERVER = 'https://cloud.example';
const REGISTRATION = listingScope({ serverUrl: SERVER, towerId: SELF });
const ANSWERED_UNDER = { serverUrl: SERVER, towerId: SELF };
const OLDER = listingScope({ serverUrl: SERVER, towerId: '01JBETAOLD00000000000000AA' });
const CODEV = '/work/codev';
const LIMITS = { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 };
const TUNNEL = { 'x-codev-tunnel-proxy': '1' };

const BUNDLE_MAY = 'may message every architect and the Machine Manager here and read this Tower';
const BUNDLE_ROWS = [
  ['mail', 'every-architect', 'deliver', REGISTRATION],
  ['mail', 'manager', 'deliver', REGISTRATION],
  ['read', null, null, REGISTRATION],
  ['read-decisions', null, null, REGISTRATION],
];

interface Raw {
  status: number;
  body: Record<string, unknown>;
}

let db: Database.Database;
let server: http.Server;
let port: number;
let now: number;
let registration: string | null;
const reports: string[] = [];
let wakes = 0;
let refreshes = 0;

const world: GrantWorld = {
  registered: [{ workspacePath: CODEV, explicitName: null }],
  running: [CODEV],
  architectsOf: (workspacePath) => (workspacePath === CODEV ? ['main', 'local'] : []),
};

function tower(towerId: string, slug: string, roles: string[] = []): PeerListingTower {
  return { towerId, slug, online: true, protocols: [1], remoteMessaging: 'on', roles };
}

/** Cache a listing under this registration naming `coordinator` (alpha, this Tower, or none). */
function listCoordinator(coordinator: 'alpha' | 'self' | null): void {
  store.writeListing(
    db,
    {
      relay: { protocols: [1] },
      limits: LIMITS,
      towers: [tower(ALPHA, 'alpha', coordinator === 'alpha' ? ['coordinator'] : [])],
      selfRoles: coordinator === 'self' ? ['coordinator'] : [],
      fetchedFor: REGISTRATION,
    },
    T0 - 1,
  );
}

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Raw> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/**
 * A request with exactly the headers and body given. A string body gets `text/plain` from fetch
 * when no type is named; a Blob with no type gets none at all.
 */
async function send(path: string, headers: Record<string, string>, body: string | Blob): Promise<Raw> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function roleRows(): Array<[string, string | null, string | null, string | null]> {
  return store.listGrants(db, { towerId: null, coordinator: true }).map((g) => [g.capability, g.scope, g.mode, g.registration]);
}

/** Everything a route here could write, to compare before and after a refusal. */
function snapshot(): unknown {
  return {
    grants: db.prepare('SELECT * FROM peer_grants ORDER BY rowid').all(),
    settings: db.prepare('SELECT * FROM peer_settings').all(),
  };
}

const deny = (extra: Record<string, unknown> = {}) => ({ answer: 'deny', registration: ANSWERED_UNDER, ...extra });
const allow = (extra: Record<string, unknown> = {}) => ({ answer: 'allow', registration: ANSWERED_UNDER, humanApproved: true, ...extra });

beforeEach(async () => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  now = T0;
  registration = REGISTRATION;
  reports.length = 0;
  wakes = 0;
  refreshes = 0;
  listCoordinator('alpha');
  const deps: PeerRouteDeps = {
    db: () => db,
    now: () => now,
    world: () => world,
    reads: NO_READS,
    ownTower: () => ({ name: 'beta', towerId: SELF }),
    settings: () => resolvePeerSettings({}),
    cloud: () => ({
      scopeToRegistration: () => {},
      registration: () => registration,
      refreshListing: async () => {
        refreshes += 1;
        return { fresh: false, problem: 'not-connected', retryAfterSec: null, listing: store.readListing(db) };
      },
      relay: () => ({ state: 'available', why: null }),
      reportSwitch: (state) => {
        reports.push(state);
        return 'reporting';
      },
      tunnelUp: () => true,
      wakeOutbox: () => {
        wakes += 1;
      },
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
  db.close();
});

// ===========================================================================
// POST /api/peer/coordinator
// ===========================================================================

describe('POST /api/peer/coordinator: deny is anyone\'s, and always recorded', () => {
  for (const [label, extra, headers] of [
    ['locally, without humanApproved', {}, {}],
    ['locally, with humanApproved', { humanApproved: true }, {}],
    ['through the tunnel, without humanApproved', {}, TUNNEL],
    ['through the tunnel, with humanApproved', { humanApproved: true }, TUNNEL],
  ] as const) {
    it(label, async () => {
      store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: REGISTRATION }, T0 - 5);
      now = T0 + 10;
      const res = await raw('POST', '/api/peer/coordinator', deny(extra), headers);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['answer', 'changes', 'coordinator', 'releasedWaiting', 'removed']);
      expect(res.body).toMatchObject({ answer: 'deny', changes: [], releasedWaiting: 0 });
      expect((res.body.removed as unknown[]).length).toBe(1);
      expect(roleRows()).toEqual([]);
      expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'deny', answeredAt: T0 + 10, registration: REGISTRATION });
      expect(res.body.coordinator).toMatchObject({
        access: { why: 'denied', since: T0 + 10 },
        maySentence: 'may not message or read this Tower',
        sentence:
          `The account's coordinator (now alpha) may not message or read this Tower: turned off at this machine on 2026-12-16 09:00 UTC. ` +
          'A person at this machine turns it back on with: afx peer coordinator allow',
      });
      // A no leaves the switch as it was.
      expect(store.readRemoteMessaging(db)).toEqual({ state: 'on', changedAt: null });
      expect(reports).toEqual([]);
    });
  }

  it('on the default, with nothing stored: the no is recorded, so it does not undo itself', async () => {
    const res = await raw('POST', '/api/peer/coordinator', deny());
    expect(res.status).toBe(200);
    expect(res.body.removed).toEqual([]);
    expect((await raw('GET', '/api/peer/coordinator')).body.access).toEqual({ why: 'denied', since: T0 });
  });

  it('removes role grants made under any registration', async () => {
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: OLDER }, T0 - 5);
    expect((await raw('POST', '/api/peer/coordinator', deny())).status).toBe(200);
    expect(roleRows()).toEqual([]);
  });
});

describe('POST /api/peer/coordinator: allow is a person\'s, at this machine', () => {
  it('refused without humanApproved, and through the tunnel even with it; nothing changes', async () => {
    const before = snapshot();
    for (const body of [allow({ humanApproved: undefined }), allow({ humanApproved: false })]) {
      expect(await raw('POST', '/api/peer/coordinator', body)).toEqual({
        status: 403,
        body: {
          error: 'HUMAN_APPROVAL_REQUIRED',
          message:
            "Turning the account's coordinator back on is a person's decision. A person runs it at a terminal: afx peer coordinator allow (off a terminal, with --a-human-explicitly-approved-this)",
        },
      });
    }
    expect(await raw('POST', '/api/peer/coordinator', allow(), TUNNEL)).toEqual({
      status: 403,
      body: { error: 'NOT_OVER_TUNNEL', message: "Turning the account's coordinator back on is done on this Tower's own machine, not through Codev Cloud." },
    });
    expect(snapshot()).toEqual(before);
  });

  it('stores the bundle, records the yes, and leaves an untouched switch untouched', async () => {
    const res = await raw('POST', '/api/peer/coordinator', allow());
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['answer', 'changes', 'coordinator', 'releasedWaiting', 'removed']);
    expect((res.body.changes as Array<{ change: string }>).map((c) => c.change)).toEqual(['added', 'added', 'added', 'added']);
    expect(roleRows()).toEqual(BUNDLE_ROWS);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'allow', answeredAt: T0, registration: REGISTRATION });
    expect(db.prepare('SELECT remote_messaging, remote_messaging_changed_at FROM peer_settings').get()).toEqual({
      remote_messaging: 0,
      remote_messaging_changed_at: null,
    });
    expect(store.readRemoteMessaging(db).state).toBe('on');
    expect(reports).toEqual([]);
    expect(wakes).toBe(0);
    expect(res.body.coordinator).toMatchObject({ access: { why: 'this-machine', since: T0 }, maySentence: BUNDLE_MAY });
  });

  it('does not turn on a switch a person turned off: off always wins', async () => {
    setSwitch(db, 'off', T0 - 100);
    const res = await raw('POST', '/api/peer/coordinator', allow());
    expect(res.status).toBe(200);
    expect(store.readRemoteMessaging(db)).toEqual({ state: 'off', changedAt: T0 - 100 });
    expect(reports).toEqual([]);
    expect(wakes).toBe(0);
    expect((res.body.coordinator as { sentence: string }).sentence.endsWith(`. ${SWITCH_OFF_NOTE}`)).toBe(true);
  });

  it('clears a no', async () => {
    await raw('POST', '/api/peer/coordinator', deny());
    now = T0 + 20;
    expect((await raw('POST', '/api/peer/coordinator', allow())).status).toBe(200);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'allow', answeredAt: T0 + 20, registration: REGISTRATION });
    expect(roleRows()).toEqual(BUNDLE_ROWS);
    expect((await raw('GET', '/api/peer/coordinator')).body.access).toEqual({ why: 'this-machine', since: T0 + 20 });
  });

  it('needs no coordinator named in the listing, and fetches no listing', async () => {
    for (const coordinator of [null, 'self'] as const) {
      listCoordinator(coordinator);
      expect((await raw('POST', '/api/peer/coordinator', allow())).status, String(coordinator)).toBe(200);
    }
    expect(refreshes).toBe(0);
  });
});

describe('POST /api/peer/coordinator: the checks before the body is read', () => {
  const json = { 'Content-Type': 'application/json' };

  it('415 for a body not declared application/json, with the database unchanged', async () => {
    const before = snapshot();
    const declared: Array<Record<string, string>> = [
      { 'Content-Type': 'application/x-www-form-urlencoded' },
      { 'Content-Type': 'text/plain' },
      { 'Content-Type': 'application/jsonx' },
    ];
    for (const headers of declared) {
      const res = await send('/api/peer/coordinator', headers, 'answer=deny&registration=x');
      expect(res.status, JSON.stringify(headers)).toBe(415);
      expect(res.body.error).toBe('UNSUPPORTED_MEDIA_TYPE');
    }
    // No media type declared at all, the body JSON that would otherwise be taken.
    const undeclared = await send('/api/peer/coordinator', {}, new Blob([JSON.stringify(deny())]));
    expect(undeclared).toMatchObject({ status: 415, body: { error: 'UNSUPPORTED_MEDIA_TYPE' } });
    expect(snapshot()).toEqual(before);
  });

  it('403 CROSS_SITE for cross-site, same-site and none, with the database unchanged', async () => {
    const before = snapshot();
    for (const site of ['cross-site', 'same-site', 'none']) {
      const res = await send('/api/peer/coordinator', { ...json, 'Sec-Fetch-Site': site }, JSON.stringify(deny()));
      expect(res.status, site).toBe(403);
      expect(res.body.error).toBe('CROSS_SITE');
    }
    expect(snapshot()).toEqual(before);
    expect(store.readCoordinatorAnswer(db)).toBeNull();
  });

  it('accepts application/json with parameters and in any case, from the same origin or with no Sec-Fetch-Site', async () => {
    for (const headers of [
      { 'Content-Type': 'application/json; charset=utf-8' },
      { 'Content-Type': 'Application/JSON' },
      { ...json, 'Sec-Fetch-Site': 'same-origin' },
      json,
    ]) {
      const res = await send('/api/peer/coordinator', headers, JSON.stringify(deny()));
      expect(res.status, JSON.stringify(headers)).toBe(200);
    }
  });

  it('guards only POST /api/peer/coordinator: a revoke is answered as before', async () => {
    const res = await send('/api/peer/grants/revoke', { ...json, 'Sec-Fetch-Site': 'cross-site' }, JSON.stringify({ coordinator: true, read: true }));
    expect(res.status).toBe(200);
  });
});

// ===========================================================================
// The role's grant and revoke
// ===========================================================================

describe('grant --coordinator', () => {
  it('on the default: the bundle stored first, then what is named, and grant recorded', async () => {
    const res = await raw('POST', '/api/peer/grants', { coordinator: true, all: true, humanApproved: true });
    expect(res.status).toBe(200);
    expect(roleRows()).toEqual(expect.arrayContaining([...BUNDLE_ROWS, ['mail', 'all', 'deliver', REGISTRATION]]));
    expect(roleRows()).toHaveLength(5);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'grant', answeredAt: T0, registration: REGISTRATION });
    // What the grant itself did: the bundle it stored first is no change to what the role may do.
    expect((res.body.changes as Array<{ change: string; grant: { scope: string } }>).map((c) => [c.grant.scope, c.change])).toEqual([['all', 'added']]);
  });

  it('a grant the bundle holds already is unchanged, and the bundle is stored', async () => {
    const res = await raw('POST', '/api/peer/grants', { coordinator: true, read: true, humanApproved: true });
    expect((res.body.changes as Array<{ change: string }>).map((c) => c.change)).toEqual(['unchanged']);
    expect(roleRows()).toEqual(BUNDLE_ROWS);
  });

  it('after a choice at this machine: only what is named is added, never the bundle', async () => {
    await raw('POST', '/api/peer/grants/revoke', { coordinator: true, architects: true, readDecisions: true });
    expect(roleRows()).toEqual([
      ['mail', 'manager', 'deliver', REGISTRATION],
      ['read', null, null, REGISTRATION],
    ]);
    await raw('POST', '/api/peer/grants', { coordinator: true, readDecisions: true, humanApproved: true });
    expect(roleRows()).toEqual([
      ['mail', 'manager', 'deliver', REGISTRATION],
      ['read', null, null, REGISTRATION],
      ['read-decisions', null, null, REGISTRATION],
    ]);
  });

  it('clears a no', async () => {
    await raw('POST', '/api/peer/coordinator', deny());
    await raw('POST', '/api/peer/grants', { coordinator: true, read: true, humanApproved: true });
    expect(store.readCoordinatorAnswer(db)?.answer).toBe('grant');
    expect(roleRows()).toEqual([['read', null, null, REGISTRATION]]);
  });

  it('needs no coordinator named in the listing, and fetches no listing', async () => {
    for (const coordinator of [null, 'self'] as const) {
      listCoordinator(coordinator);
      expect((await raw('POST', '/api/peer/grants', { coordinator: true, read: true, humanApproved: true })).status, String(coordinator)).toBe(200);
    }
    expect(refreshes).toBe(0);
  });
});

describe('revoke --coordinator', () => {
  it('--read-decisions on the default: the bundle stored less read-decisions, grant recorded', async () => {
    const res = await raw('POST', '/api/peer/grants/revoke', { coordinator: true, readDecisions: true });
    expect(res.status).toBe(200);
    expect(roleRows()).toEqual(BUNDLE_ROWS.slice(0, 3));
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'grant', answeredAt: T0, registration: REGISTRATION });
    expect((res.body.removed as Array<{ capability: string }>).map((g) => g.capability)).toEqual(['read-decisions']);
    expect((await raw('GET', '/api/peer/coordinator')).body).toMatchObject({
      access: { why: 'this-machine', since: T0 },
      maySentence: 'may message every architect and the Machine Manager here and read this Tower; may not read decisions',
    });
  });

  it('revoking the rest records a no, and removes what is stored', async () => {
    await raw('POST', '/api/peer/grants/revoke', { coordinator: true, readDecisions: true });
    // Issue #2105: the Machine Manager is a grant of its own, named apart from --architects.
    await raw('POST', '/api/peer/grants/revoke', { coordinator: true, addresses: ['manager'] });
    expect(store.readCoordinatorAnswer(db)?.answer).toBe('grant');
    now = T0 + 5;
    const res = await raw('POST', '/api/peer/grants/revoke', { coordinator: true, architects: true, read: true });
    expect(res.status).toBe(200);
    expect(roleRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'deny', answeredAt: T0 + 5, registration: REGISTRATION });
    expect((await raw('GET', '/api/peer/coordinator')).body.access).toEqual({ why: 'denied', since: T0 + 5 });
  });

  it('nothing named on the default records a no; a grant under an older registration goes with it', async () => {
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: OLDER }, T0 - 5);
    const res = await raw('POST', '/api/peer/grants/revoke', { coordinator: true });
    expect(res.status).toBe(200);
    expect(roleRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(db)?.answer).toBe('deny');
  });

  it('nothing left under this registration records a no, though a grant under an older one is stored', async () => {
    await raw('POST', '/api/peer/grants', { coordinator: true, read: true, humanApproved: true });
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read-decisions', scope: null, workspacePath: null, architect: null, mode: null, registration: OLDER }, T0 - 5);
    db.prepare("DELETE FROM peer_grants WHERE subject = 'coordinator' AND registration = ? AND capability != 'read'").run(REGISTRATION);
    expect((await raw('POST', '/api/peer/grants/revoke', { coordinator: true, read: true })).status).toBe(200);
    expect(roleRows()).toEqual([]);
    expect(store.readCoordinatorAnswer(db)?.answer).toBe('deny');
  });

  it('after a no: refused NOT_FOUND with the denied sentence, and nothing written', async () => {
    await raw('POST', '/api/peer/coordinator', deny());
    const before = snapshot();
    now = T0 + 50;
    for (const body of [{ coordinator: true }, { coordinator: true, read: true }]) {
      expect(await raw('POST', '/api/peer/grants/revoke', body)).toEqual({
        status: 404,
        body: {
          error: 'NOT_FOUND',
          message:
            `The account's coordinator (now alpha) may not message or read this Tower: turned off at this machine on 2026-12-16 09:00 UTC. ` +
            'A person at this machine turns it back on with: afx peer coordinator allow',
        },
      });
    }
    expect(snapshot()).toEqual(before);
  });

  it('a recipient the role does not have, on the default: refused, nothing stored', async () => {
    const before = snapshot();
    const res = await raw('POST', '/api/peer/grants/revoke', { coordinator: true, addresses: ['codev:architect:local'] });
    expect(res).toMatchObject({ status: 404, body: { error: 'NOT_FOUND' } });
    expect(snapshot()).toEqual(before);
  });

  it('on the default, naming only a grant stored under an older registration: it goes, and the bundle is stored as a choice made here', async () => {
    // A decision, by the spec's words: a revoke on the default stores the bundle first and records
    // `grant` while anything is left. What the role may do is unchanged; why becomes this machine.
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'mail', scope: 'architect', workspacePath: CODEV, architect: 'local', mode: 'deliver', registration: OLDER }, T0 - 5);
    const res = await raw('POST', '/api/peer/grants/revoke', { coordinator: true, addresses: ['codev:architect:local'] });
    expect(res.status).toBe(200);
    expect((res.body.removed as Array<{ scope: string }>).map((g) => g.scope)).toEqual(['architect']);
    expect(roleRows()).toEqual(BUNDLE_ROWS);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'grant', answeredAt: T0, registration: REGISTRATION });
    expect((await raw('GET', '/api/peer/coordinator')).body).toMatchObject({
      access: { why: 'this-machine', since: T0 },
      maySentence: BUNDLE_MAY,
    });
  });

  it('is accepted through the tunnel: it only takes access away', async () => {
    expect((await raw('POST', '/api/peer/grants/revoke', { coordinator: true, readDecisions: true }, TUNNEL)).status).toBe(200);
    expect(roleRows()).toEqual(BUNDLE_ROWS.slice(0, 3));
  });

  it('is one transaction: a failure recording the answer leaves the bundle unstored', async () => {
    db.exec(`
      CREATE TRIGGER fail_grant_answer BEFORE UPDATE ON peer_settings
      WHEN NEW.coordinator_answer = 'grant'
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    `);
    db.exec(`
      CREATE TRIGGER fail_grant_answer_insert BEFORE INSERT ON peer_settings
      WHEN NEW.coordinator_answer = 'grant'
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;
    `);
    const before = snapshot();
    expect((await raw('POST', '/api/peer/grants/revoke', { coordinator: true, readDecisions: true })).status).toBe(500);
    expect(snapshot()).toEqual(before);
    expect(roleRows()).toEqual([]);
  });
});

describe('every role write needs a registration', () => {
  it('refused NOT_CONNECTED, with nothing written', async () => {
    registration = null;
    const before = snapshot();
    const refusal = { status: 409, body: { error: 'NOT_CONNECTED', message: COORDINATOR_NOT_CONNECTED } };
    expect(await raw('POST', '/api/peer/grants', { coordinator: true, read: true, humanApproved: true })).toEqual(refusal);
    expect(await raw('POST', '/api/peer/grants/revoke', { coordinator: true, read: true })).toEqual(refusal);
    expect(await raw('POST', '/api/peer/coordinator', allow())).toEqual(refusal);
    expect(await raw('POST', '/api/peer/coordinator', deny())).toEqual(refusal);
    expect(snapshot()).toEqual(before);
  });
});

// ===========================================================================
// access and sentence
// ===========================================================================

describe('access and sentence, row by row', () => {
  const get = async () => (await raw('GET', '/api/peer/coordinator')).body;

  it('not connected: no sentence', async () => {
    registration = null;
    expect(await get()).toMatchObject({ registration: null, access: { why: 'not-connected', since: null }, sentence: null });
  });

  it('the default: by connecting to Codev Cloud, with the turn-off command', async () => {
    const body = await get();
    expect(Object.keys(body)).not.toContain('reminder');
    expect(Object.keys(body)).not.toContain('bundleWhole');
    expect(Object.keys(body)).not.toContain('answer');
    expect(body).toMatchObject({
      access: { why: 'connecting', since: null },
      maySentence: BUNDLE_MAY,
      sentence: `The account's coordinator (now alpha) ${BUNDLE_MAY}: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny`,
    });
  });

  it('a no: turned off at this machine, with the undo command', async () => {
    store.writeCoordinatorAnswer(db, 'deny', REGISTRATION, T0 - 30);
    expect(await get()).toMatchObject({
      access: { why: 'denied', since: T0 - 30 },
      sentence:
        `The account's coordinator (now alpha) may not message or read this Tower: turned off at this machine on 2026-12-16 08:59 UTC. ` +
        'A person at this machine turns it back on with: afx peer coordinator allow',
    });
  });

  it('an answer recorded: as set at this machine, since the answer', async () => {
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: REGISTRATION }, T0 - 90);
    store.writeCoordinatorAnswer(db, 'grant', REGISTRATION, T0 - 40);
    expect(await get()).toMatchObject({
      access: { why: 'this-machine', since: T0 - 40 },
      sentence: `The account's coordinator (now alpha) may read this Tower; may not message it or read decisions: as set at this machine on 2026-12-16 08:59 UTC. To turn it off for this machine: afx peer coordinator deny`,
    });
  });

  it('grants stored with no answer: as set at this machine, since the latest written', async () => {
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read', scope: null, workspacePath: null, architect: null, mode: null, registration: REGISTRATION }, T0 - 90);
    store.putGrant(db, { subject: 'coordinator', peerTowerId: null, capability: 'read-decisions', scope: null, workspacePath: null, architect: null, mode: null, registration: REGISTRATION }, T0 - 60);
    expect((await get()).access).toEqual({ why: 'this-machine', since: T0 - 60 });
  });

  it('an answer made everything gone: may not message or read, as set at this machine', async () => {
    store.writeCoordinatorAnswer(db, 'allow', REGISTRATION, T0 - 40);
    expect(await get()).toMatchObject({
      access: { why: 'this-machine', since: T0 - 40 },
      sentence: `The account's coordinator (now alpha) may not message or read this Tower: as set at this machine on 2026-12-16 08:59 UTC. To turn it off for this machine: afx peer coordinator deny`,
    });
  });

  it('with the switch turned off by a person, the switch note follows', async () => {
    setSwitch(db, 'off', T0 - 10);
    expect(await get()).toMatchObject({
      remoteMessaging: 'off',
      access: { why: 'connecting', since: null },
      sentence: `The account's coordinator (now alpha) ${BUNDLE_MAY}: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny. ${SWITCH_OFF_NOTE}`,
    });
    store.writeCoordinatorAnswer(db, 'deny', REGISTRATION, T0 - 5);
    expect((await get()).sentence).toBe(
      `The account's coordinator (now alpha) may not message or read this Tower: turned off at this machine on 2026-12-16 08:59 UTC. ` +
        `A person at this machine turns it back on with: afx peer coordinator allow. ${SWITCH_OFF_NOTE}`,
    );
  });

  it('no coordinator named yet, or a listing that does not speak of roles: one named later', async () => {
    listCoordinator(null);
    expect((await get()).sentence).toBe(
      `Your account has no coordinator yet. One named later ${BUNDLE_MAY}: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny`,
    );
    store.writeListing(db, { relay: { protocols: [1] }, limits: LIMITS, towers: [{ towerId: ALPHA, slug: 'alpha', online: true, protocols: [1], remoteMessaging: 'on' }], fetchedFor: REGISTRATION }, T0 - 1);
    expect((await get()).coordinator).toEqual({ state: 'not-said' });
    expect((await get()).sentence).toMatch(/^Your account has no coordinator yet\. One named later /);
  });

  it('this Tower holding the role: the self sentence alone', async () => {
    listCoordinator('self');
    expect((await get()).sentence).toBe(SELF_SENTENCE);
  });

  it('a revoke on the Tower holding the role, after a no, still names the role in its refusal', async () => {
    listCoordinator('self');
    store.writeCoordinatorAnswer(db, 'deny', REGISTRATION, T0 - 5);
    expect((await raw('POST', '/api/peer/grants/revoke', { coordinator: true })).body.message).toBe(
      `The account's coordinator may not message or read this Tower: turned off at this machine on 2026-12-16 08:59 UTC. ` +
        'A person at this machine turns it back on with: afx peer coordinator allow',
    );
  });

  it('the status, list and grants responses carry the same coordinator, and no reminder', async () => {
    const coordinator = await get();
    for (const path of ['/api/peer/status', '/api/peer/towers', '/api/peer/panel', '/api/peer/grants']) {
      const body = (await raw('GET', path)).body;
      expect(body.coordinator, path).toEqual(coordinator);
      expect(Object.keys(body), path).not.toContain('coordinatorReminder');
    }
  });
});
