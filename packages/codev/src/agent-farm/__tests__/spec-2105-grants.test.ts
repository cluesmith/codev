/**
 * Issue #2105, phase 1: the Machine Manager as a grant's recipient, and the account's coordinator's
 * access to it.
 *
 * - **The matcher**: a `manager` grant covers the Machine Manager and nothing else; no other scope
 *   covers it (`all`, `every-architect`, `architects`, `front-door`, `architect`), so no grant made
 *   before it existed widens; hold wins across subjects.
 * - **What a request names**: `manager` alone and beside an address, for a grant and a revoke;
 *   another Tower's Machine Manager leaves this Tower; a builder is still `NOT_GRANTABLE`, and the
 *   words that list what a grant can name include the Machine Manager.
 * - **How it reads back**: `manager (the Machine Manager)`, matching something whatever the
 *   Machine Manager's state; only a stale role grant matches nothing.
 * - **The store**: a `manager` row round-trips with no workspace and no architect.
 * - **The coordinator**: the bundle's fourth grant, by default and stored by a yes; the may
 *   sentence by its composition rule, the spec's four examples word for word; a grant and a revoke
 *   of `manager` through the real routes, the bundle stored first while the role has the default.
 * - **The command line**: `afx peer grant --coordinator manager` reads `manager` as an address.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as store from '../peer/store.js';
import {
  describeGrant,
  grantCovers,
  MACHINE_MANAGER_RECIPIENT,
  matchGrant,
  resolveGrantTargets,
  type GrantRecipient,
  type GrantsConsidered,
  type GrantWorld,
} from '../peer/grants.js';
import { COORDINATOR_BUNDLE, coordinatorAccess } from '../peer/coordinator-access.js';
import { coordinatorMay } from '../peer/consent.js';
import { ALLOW_CONFIRMATION, maySentence } from '../peer/coordinator-words.js';
import { listingScope } from '../peer/peer-list.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import { resolvePeerSettings } from '../../lib/config.js';
import { subjectFromWords } from '../commands/peer.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const T0 = Date.UTC(2026, 11, 18, 9, 0, 0, 0);
const CODEV = '/work/codev';
const PEER_A = '01JMBP000000000000000000AA';
const PEER_B = '01JDEVVM0000000000000000AA';
const SELF = '01JBETA00000000000000000AA';
const SERVER = 'https://cloud.example';
const REGISTRATION = listingScope({ serverUrl: SERVER, towerId: SELF });
const OLDER = listingScope({ serverUrl: SERVER, towerId: '01JBETAOLD00000000000000AA' });

const world: GrantWorld = {
  registered: [{ workspacePath: CODEV, explicitName: null }],
  running: [CODEV],
  architectsOf: (workspacePath) => (workspacePath === CODEV ? ['main', 'local'] : []),
};

const TOWER_WIDE: ReadonlyArray<store.PeerGrantScope> = ['all', 'every-architect', 'manager'];

/** A Tower's mail grant, peer A's unless overridden. */
function grant(overrides: Partial<store.PeerGrant> & Pick<store.PeerGrant, 'scope'>): store.PeerGrant {
  return {
    subject: 'tower',
    peerTowerId: PEER_A,
    capability: 'mail',
    workspacePath: overrides.scope !== null && TOWER_WIDE.includes(overrides.scope) ? null : CODEV,
    architect: overrides.scope === 'architect' ? 'local' : null,
    mode: 'deliver',
    registration: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

/** A grant to the account's coordinator role, under `REGISTRATION` unless overridden. */
function role(overrides: Partial<store.PeerGrant> & Pick<store.PeerGrant, 'scope'>): store.PeerGrant {
  return grant({ subject: 'coordinator', peerTowerId: null, registration: REGISTRATION, ...overrides });
}

const fromTower = (towerId: string): GrantsConsidered => ({ towerId, coordinatorUnder: null });
const asCoordinator = (towerId: string): GrantsConsidered => ({ towerId, coordinatorUnder: REGISTRATION });

const architect: GrantRecipient = { workspacePath: CODEV, kind: 'architect', name: 'main' };
const builder: GrantRecipient = { workspacePath: CODEV, kind: 'builder', name: 'builder-spir-1' };
const shell: GrantRecipient = { workspacePath: CODEV, kind: 'shell', name: 'shell-1' };

// ===========================================================================
// The matcher
// ===========================================================================

describe('the matcher: only a manager grant covers the Machine Manager', () => {
  it('a manager grant covers the Machine Manager', () => {
    expect(grantCovers(grant({ scope: 'manager' }), MACHINE_MANAGER_RECIPIENT, world)).toBe(true);
  });

  for (const scope of ['all', 'every-architect', 'architects', 'front-door', 'architect'] as const) {
    it(`a ${scope} grant never covers it (never widened)`, () => {
      expect(grantCovers(grant({ scope }), MACHINE_MANAGER_RECIPIENT, world)).toBe(false);
      expect(matchGrant([grant({ scope })], fromTower(PEER_A), MACHINE_MANAGER_RECIPIENT, world)).toBeNull();
    });
  }

  it('a manager grant covers no architect, builder or shell', () => {
    for (const recipient of [architect, builder, shell]) {
      expect(grantCovers(grant({ scope: 'manager' }), recipient, world)).toBe(false);
    }
  });

  it('a read grant covers nothing, the Machine Manager included', () => {
    const read = grant({ capability: 'read', scope: null, workspacePath: null, mode: null });
    expect(grantCovers(read, MACHINE_MANAGER_RECIPIENT, world)).toBe(false);
  });

  it("counts only the sending Tower's grants, and the role's only when the statement names it", () => {
    const grants = [grant({ peerTowerId: PEER_B, scope: 'manager' }), role({ scope: 'manager' })];
    expect(matchGrant(grants, fromTower(PEER_A), MACHINE_MANAGER_RECIPIENT, world)).toBeNull();
    expect(matchGrant(grants, asCoordinator(PEER_A), MACHINE_MANAGER_RECIPIENT, world)?.grants).toEqual([grants[1]]);
    expect(matchGrant(grants, fromTower(PEER_B), MACHINE_MANAGER_RECIPIENT, world)?.grants).toEqual([grants[0]]);
  });

  it('holds the message when any covering grant holds it, whatever its subject', () => {
    const grants = [grant({ scope: 'manager' }), role({ scope: 'manager', mode: 'hold' })];
    expect(matchGrant(grants, asCoordinator(PEER_A), MACHINE_MANAGER_RECIPIENT, world)).toEqual({ mode: 'hold', grants });
    expect(matchGrant([grants[0]], asCoordinator(PEER_A), MACHINE_MANAGER_RECIPIENT, world)?.mode).toBe('deliver');
  });
});

// ===========================================================================
// What a request names
// ===========================================================================

describe('what a grant request names', () => {
  const MANAGER = { scope: 'manager', workspacePath: null, architect: null };

  it('reads manager as the Machine Manager, for a grant and for a revoke', () => {
    for (const purpose of ['grant', 'revoke'] as const) {
      expect(resolveGrantTargets({ addresses: ['manager'] }, world, purpose)).toEqual({ ok: true, targets: [MANAGER] });
    }
  });

  it('reads manager beside another address as two grants, and twice as one', () => {
    expect(resolveGrantTargets({ addresses: ['manager', 'codev:architect'] }, world, 'grant')).toEqual({
      ok: true,
      targets: [MANAGER, { scope: 'front-door', workspacePath: CODEV, architect: null }],
    });
    expect(resolveGrantTargets({ addresses: ['manager', 'manager'] }, world, 'grant')).toEqual({ ok: true, targets: [MANAGER] });
  });

  it("refuses another Tower's Machine Manager as leaving this Tower", () => {
    expect(resolveGrantTargets({ addresses: ['afx://devvm/manager'] }, world, 'grant')).toMatchObject({
      ok: false,
      code: 'INVALID_PARAMS',
      message: expect.stringContaining('leaves this Tower'),
    });
  });

  it('still refuses a builder NOT_GRANTABLE, and lists the Machine Manager among what a grant can name', () => {
    const refused = resolveGrantTargets({ addresses: ['codev:builder-spir-1'] }, world, 'grant');
    expect(refused).toMatchObject({ ok: false, code: 'NOT_GRANTABLE' });
    expect(!refused.ok && refused.message).toContain("this Tower's Machine Manager (manager)");
    const nothing = resolveGrantTargets({}, world, 'grant');
    expect(!nothing.ok && nothing.message).toContain("this Tower's Machine Manager (manager)");
  });

  it('is one way of naming recipients: it does not combine with --all, --architects or --workspace', () => {
    for (const other of [{ all: true }, { architects: true }, { workspace: 'codev' }]) {
      expect(resolveGrantTargets({ addresses: ['manager'], ...other }, world, 'grant')).toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    }
  });
});

// ===========================================================================
// How it reads back
// ===========================================================================

describe('how a manager grant reads back', () => {
  it("reads as manager (the Machine Manager), naming no workspace, and applies", () => {
    expect(describeGrant(grant({ scope: 'manager' }), world)).toEqual({
      workspaceName: null,
      recipient: 'manager (the Machine Manager)',
      reaches: null,
      matchesNothing: null,
    });
  });

  it("applies whatever this Tower's workspaces are: the world has no say in it", () => {
    const empty: GrantWorld = { registered: [], running: [], architectsOf: () => [] };
    expect(describeGrant(grant({ scope: 'manager' }), empty).matchesNothing).toBeNull();
    expect(describeGrant(role({ scope: 'manager' }), empty, REGISTRATION).matchesNothing).toBeNull();
  });

  it('a role grant matches nothing only when it is stale', () => {
    expect(describeGrant(role({ scope: 'manager', registration: OLDER }), world, REGISTRATION).matchesNothing).toBe(
      'made under an earlier registration of this Tower',
    );
    expect(describeGrant(role({ scope: 'manager' }), world, null).matchesNothing).toContain('not connected to Codev Cloud now');
  });
});

// ===========================================================================
// The store
// ===========================================================================

describe('the store', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
  });
  afterEach(() => db.close());

  const key = { peerTowerId: PEER_A, scope: 'manager' as const, workspacePath: null, architect: null };

  it('round-trips a manager grant with no workspace and no architect, in either mode', () => {
    store.putGrant(db, { ...key, mode: 'hold' }, T0);
    expect(store.listGrants(db, PEER_A)).toEqual([
      { subject: 'tower', capability: 'mail', ...key, mode: 'hold', registration: null, createdAt: T0, updatedAt: T0 },
    ]);
    expect(db.prepare('SELECT workspace_path, scope, architect FROM peer_grants').get()).toEqual({ workspace_path: '', scope: 'manager', architect: '' });
    expect(store.removeGrant(db, key)).toBe(true);
    expect(store.listGrants(db, PEER_A)).toEqual([]);
  });

  it('refuses a manager grant that names a workspace or an architect', () => {
    expect(() => store.putGrant(db, { ...key, workspacePath: CODEV, mode: 'deliver' }, T0)).toThrow(/'all', 'every-architect' or 'manager'/);
    expect(() => store.putGrant(db, { ...key, architect: 'main', mode: 'deliver' }, T0)).toThrow(/names an architect exactly when/);
  });
});

// ===========================================================================
// The coordinator: the bundle and the may sentence
// ===========================================================================

describe("the account's coordinator", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
  });
  afterEach(() => db.close());

  it('the bundle has a fourth grant: mail to the Machine Manager, delivered', () => {
    expect(COORDINATOR_BUNDLE.map(({ key, mode }) => [key.capability, key.scope, mode])).toEqual([
      ['mail', 'every-architect', 'deliver'],
      ['mail', 'manager', 'deliver'],
      ['read', null, null],
      ['read-decisions', null, null],
    ]);
  });

  it('at the default, the role reaches the Machine Manager with nothing stored', () => {
    const access = coordinatorAccess(db, REGISTRATION);
    expect(access.why).toBe('connecting');
    expect(matchGrant(access.grants, asCoordinator(PEER_A), MACHINE_MANAGER_RECIPIENT, world)?.mode).toBe('deliver');
    expect(db.prepare('SELECT COUNT(*) AS n FROM peer_grants').get()).toEqual({ n: 0 });
  });

  /** The may sentence for these role grants. */
  const may = (grants: store.PeerGrant[]) => maySentence(coordinatorMay(grants, world, REGISTRATION));
  const reads = [
    role({ capability: 'read', scope: null, workspacePath: null, mode: null }),
    role({ capability: 'read-decisions', scope: null, workspacePath: null, mode: null }),
  ];

  it('the bundle reads "every architect and the Machine Manager here"', () => {
    expect(may([role({ scope: 'every-architect' }), role({ scope: 'manager' }), ...reads])).toBe(
      'may message every architect and the Machine Manager here and read this Tower',
    );
  });

  it('all with manager reads "everything here and the Machine Manager here"', () => {
    expect(may([role({ scope: 'all' }), role({ scope: 'manager' }), ...reads])).toBe(
      'may message everything here and the Machine Manager here and read this Tower',
    );
  });

  it('one architect with manager reads "<architect> and the Machine Manager here"', () => {
    expect(may([role({ scope: 'architect', architect: 'local' }), role({ scope: 'manager' }), ...reads])).toBe(
      'may message codev:architect:local and the Machine Manager here and read this Tower',
    );
  });

  it('every architect delivered and the Machine Manager held reads them apart', () => {
    expect(may([role({ scope: 'every-architect' }), role({ scope: 'manager', mode: 'hold' }), ...reads])).toBe(
      'may message every architect here and the Machine Manager here (held for release) and read this Tower',
    );
  });

  it('both held merge, with the hold said once', () => {
    expect(may([role({ scope: 'every-architect', mode: 'hold' }), role({ scope: 'manager', mode: 'hold' })])).toBe(
      'may message every architect and the Machine Manager here (held for release); may not read it',
    );
  });

  it('the Machine Manager alone', () => {
    expect(may([role({ scope: 'manager' })])).toBe('may message the Machine Manager here; may not read it');
  });

  it('no manager grant reads as before', () => {
    expect(may([role({ scope: 'every-architect' }), ...reads])).toBe('may message every architect here and read this Tower');
    expect(may([role({ scope: 'every-architect' }), role({ scope: 'architect', architect: 'local', mode: 'hold' })])).toBe(
      'may message every architect here, codev:architect:local (held for release); may not read it',
    );
  });

  it('two other grants beside manager are not merged', () => {
    expect(may([role({ scope: 'every-architect' }), role({ scope: 'architect', architect: 'local' }), role({ scope: 'manager' })])).toBe(
      'may message every architect here, codev:architect:local and the Machine Manager here; may not read it',
    );
  });

  it("a stale manager grant is left out of the sentence, as every stale role grant is", () => {
    expect(may([role({ scope: 'every-architect' }), role({ scope: 'manager', registration: OLDER })])).toBe(
      'may message every architect here; may not read it',
    );
  });

  it("allow's confirmation says what a yes gives", () => {
    expect(ALLOW_CONFIRMATION).toContain('message every architect and the Machine Manager here and read this Tower');
  });
});

// ===========================================================================
// The command line
// ===========================================================================

describe('afx peer grant --coordinator manager', () => {
  it('reads manager as an address beside --coordinator, not as a Tower', () => {
    expect(subjectFromWords('manager', [], true)).toEqual({ coordinator: true, addresses: ['manager'] });
    expect(subjectFromWords('manager', ['codev:architect'], true)).toEqual({ coordinator: true, addresses: ['manager', 'codev:architect'] });
  });

  it('without --coordinator, the first word is still the Tower', () => {
    expect(subjectFromWords('devvm', ['manager'], false)).toEqual({ tower: 'devvm', addresses: ['manager'] });
  });
});

// ===========================================================================
// Through the real routes
// ===========================================================================

describe('grant and revoke of manager through the routes', () => {
  let db: Database.Database;
  let server: http.Server;
  let port: number;
  let now: number;

  async function post(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function get(path: string): Promise<Record<string, unknown>> {
    return (await (await fetch(`http://127.0.0.1:${port}${path}`)).json()) as Record<string, unknown>;
  }

  const roleRows = () => store.listGrants(db, { towerId: null, coordinator: true }).map((g) => [g.capability, g.scope, g.mode]);
  const towerRows = () => store.listGrants(db, PEER_A).map((g) => [g.capability, g.scope, g.mode]);

  beforeEach(async () => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    now = T0;
    store.writeListing(
      db,
      {
        relay: { protocols: [1] },
        limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 },
        towers: [{ towerId: PEER_A, slug: 'alpha', online: true, protocols: [1], remoteMessaging: 'on', roles: ['coordinator'] }],
        selfRoles: [],
        fetchedFor: REGISTRATION,
      },
      T0 - 1,
    );
    const deps: PeerRouteDeps = {
      db: () => db,
      now: () => now,
      world: () => world,
      reads: NO_READS,
      ownTower: () => ({ name: 'beta', towerId: SELF }),
      settings: () => resolvePeerSettings({}),
      cloud: () => ({
        scopeToRegistration: () => {},
        registration: () => REGISTRATION,
        refreshListing: async () => ({ fresh: false, problem: 'not-connected', retryAfterSec: null, listing: store.readListing(db) }),
        relay: () => ({ state: 'available', why: null }),
        reportSwitch: () => 'reporting',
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
    db.close();
  });

  it("grants a Tower manager in hold mode, beside an architect, and lists it among what it may message", async () => {
    const res = await post('/api/peer/grants', { tower: 'alpha', addresses: ['manager', 'codev:architect'], mode: 'hold', humanApproved: true });
    expect(res.status).toBe(200);
    expect((res.body.changes as Array<{ change: string; grant: { scope: string; recipient: string } }>).map((c) => [c.grant.scope, c.grant.recipient, c.change])).toEqual([
      ['manager', 'manager (the Machine Manager)', 'added'],
      ['front-door', 'codev:architect', 'added'],
    ]);
    expect(towerRows()).toEqual(expect.arrayContaining([['mail', 'manager', 'hold'], ['mail', 'front-door', 'hold']]));
    const grants = (await get('/api/peer/grants')).grants as Array<{ scope: string; recipient: string; matchesNothing: string | null }>;
    expect(grants.find((g) => g.scope === 'manager')).toMatchObject({ recipient: 'manager (the Machine Manager)', matchesNothing: null });
  });

  it('a grant is refused without a person', async () => {
    const res = await post('/api/peer/grants', { tower: 'alpha', addresses: ['manager'] });
    expect(res.status).toBe(403);
    expect(towerRows()).toEqual([]);
  });

  it("revokes a Tower's manager grant alone; its other grants remain", async () => {
    await post('/api/peer/grants', { tower: 'alpha', addresses: ['manager'], humanApproved: true });
    await post('/api/peer/grants', { tower: 'alpha', architects: true, humanApproved: true });
    const res = await post('/api/peer/grants/revoke', { tower: 'alpha', addresses: ['manager'] });
    expect(res.status).toBe(200);
    expect((res.body.removed as Array<{ scope: string }>).map((g) => g.scope)).toEqual(['manager']);
    expect(towerRows()).toEqual([['mail', 'every-architect', 'deliver']]);
  });

  it('a revoke with no recipients removes the manager grant with the rest', async () => {
    await post('/api/peer/grants', { tower: 'alpha', addresses: ['manager'], humanApproved: true });
    await post('/api/peer/grants', { tower: 'alpha', all: true, humanApproved: true });
    expect((await post('/api/peer/grants/revoke', { tower: 'alpha' })).status).toBe(200);
    expect(towerRows()).toEqual([]);
  });

  it('revoke --coordinator manager at the default stores the bundle first, then removes manager alone', async () => {
    const res = await post('/api/peer/grants/revoke', { coordinator: true, addresses: ['manager'] });
    expect(res.status).toBe(200);
    expect((res.body.removed as Array<{ scope: string }>).map((g) => g.scope)).toEqual(['manager']);
    expect(roleRows()).toEqual([
      ['mail', 'every-architect', 'deliver'],
      ['read', null, null],
      ['read-decisions', null, null],
    ]);
    expect(store.readCoordinatorAnswer(db)).toEqual({ answer: 'grant', answeredAt: T0, registration: REGISTRATION });
    expect(await get('/api/peer/coordinator')).toMatchObject({
      access: { why: 'this-machine', since: T0 },
      maySentence: 'may message every architect here and read this Tower',
    });
  });

  it('grant --coordinator manager --hold at the default stores the bundle, then holds the Machine Manager', async () => {
    const res = await post('/api/peer/grants', { coordinator: true, addresses: ['manager'], mode: 'hold', humanApproved: true });
    expect(res.status).toBe(200);
    expect((res.body.changes as Array<{ change: string; grant: { scope: string } }>).map((c) => [c.grant.scope, c.change])).toEqual([
      ['manager', 'mode-changed'],
    ]);
    expect(roleRows()).toEqual([
      ['mail', 'every-architect', 'deliver'],
      ['mail', 'manager', 'hold'],
      ['read', null, null],
      ['read-decisions', null, null],
    ]);
    expect((await get('/api/peer/coordinator')).maySentence).toBe(
      'may message every architect here and the Machine Manager here (held for release) and read this Tower',
    );
  });

  it('allow stores the four grants of the bundle', async () => {
    const res = await post('/api/peer/coordinator', { answer: 'allow', registration: { serverUrl: SERVER, towerId: SELF }, humanApproved: true });
    expect(res.status).toBe(200);
    expect(roleRows()).toEqual([
      ['mail', 'every-architect', 'deliver'],
      ['mail', 'manager', 'deliver'],
      ['read', null, null],
      ['read-decisions', null, null],
    ]);
  });

  it('deny removes the manager grant with the rest', async () => {
    await post('/api/peer/grants', { coordinator: true, addresses: ['manager'], humanApproved: true });
    expect((await post('/api/peer/coordinator', { answer: 'deny', registration: { serverUrl: SERVER, towerId: SELF } })).status).toBe(200);
    expect(roleRows()).toEqual([]);
  });

  it('the coordinator sentence at the default names the Machine Manager', async () => {
    expect(await get('/api/peer/coordinator')).toMatchObject({
      access: { why: 'connecting' },
      sentence:
        "The account's coordinator (now alpha) may message every architect and the Machine Manager here and read this Tower: " +
        'by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny',
    });
  });
});
