/**
 * Issue #2451: `afx machine --all-towers`, `afx machine agents --all-towers` and
 * `afx machine attention --all-towers` (and its alias `decisions`).
 *
 * Driven through a real local HTTP server running the real `createPeerRouteHandler`, real
 * `TowerClient`, real `runAgentFarm` CLI, and real renderers, with stand-in remote Towers
 * (`stand.read`) and real SQLite-backed peer listings (`GET /api/peer/towers`).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import {
  ALL_TOWERS_LOCAL_CODES,
  ALL_TOWERS_READ_OUTCOMES,
  type AllTowersReadJson,
  type MachineDecisionsReport,
  type PeerListingTower,
  type PeerListProblem,
  type PeerReadName,
} from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { classifyRelayAnswer } from '../peer/contract.js';
import { buildRead, type PeerReadSources } from '../peer/reads.js';
import { Sender, type PeerReadAskResult } from '../peer/sender.js';
import { readListing, writeListing } from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { createPeerRouteHandler, type PeerRouteDeps } from '../servers/peer-routes.js';
import { resolvePeerSettings } from '../../lib/config.js';
import {
  agentsReport,
  attentionLogSource,
  decisionsReport,
  machineStatus as machineStatusFixture,
  quotaReadings,
  stuckSource,
} from './helpers/peer-read-fixtures.js';

const port = vi.hoisted(() => ({ value: 0 }));

vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const { TowerClient: Client } = await import('@cluesmith/codev-sdk/tower-client');
  return {
    ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
    getTowerClient: (p?: number) => new Client({ host: '127.0.0.1', port: p ?? port.value }),
  };
});

vi.mock('../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(), header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn() },
  fatal: vi.fn((message: string) => {
    throw new Error(`FATAL: ${message}`);
  }),
}));

import { ALL_TOWERS_CONCURRENCY, machineAgents, machineDecisions, machineQuota, machineStatus } from '../commands/machine.js';
import { runAgentFarm } from '../cli.js';
import { logger } from '../utils/logger.js';

const READ_AT = Date.UTC(2026, 11, 18, 12, 0, 0);
const GENERATED_AT = '2026-12-18T12:00:00.000Z';
const OWN_TOWER_ID = '01JMBP000000000000000000AA';
const REG_SCOPE = `https://cloud.example ${OWN_TOWER_ID}`;

const sources: PeerReadSources = {
  machine: async () => machineStatusFixture(),
  agents: async () => agentsReport(),
  stuck: stuckSource,
  decisions: async () => decisionsReport(),
  quota: async () => ({ generatedAt: GENERATED_AT, quota: quotaReadings() }),
  attentionLog: attentionLogSource,
  workspaceNamed: (name) => (name === 'a' ? '/w/a' : name === 'b' ? '/w/b' : null),
};

function ownDecisions(): MachineDecisionsReport {
  const report = decisionsReport();
  return { ...report, workspaces: report.workspaces.map((w) => ({ ...w, requests: { to: 'main', workspaceName: w.name, open: [] } })) };
}

function peerTower(slug: string, online = true, idSuffix = slug.toUpperCase().padEnd(8, '0').slice(0, 8)): PeerListingTower {
  return {
    towerId: `01JPEER00000000000${idSuffix}`,
    slug,
    online,
    protocols: [1],
    remoteMessaging: 'on',
  };
}

interface Stand {
  read: (tower: string, read: PeerReadName, workspace?: string) => Promise<PeerReadAskResult>;
  listing: {
    fresh: boolean;
    problem: PeerListProblem | null;
    retryAfterSec: number | null;
    towers: PeerListingTower[];
    refreshedAt: number | null;
  };
  olderNoTowersRoute: boolean;
  failLocalMachine: boolean;
  asked: Array<{ tower: string; read: PeerReadName; workspace: string | undefined }>;
}

let stand: Stand;
let server: http.Server;
let db: Database.Database;
let printed: string[];
let stdoutChunks: string[];
let stderrChunks: string[];

function seedListing(towers: PeerListingTower[], refreshedAt: number | null = READ_AT): void {
  stand.listing.towers = towers;
  stand.listing.refreshedAt = refreshedAt;
  if (refreshedAt !== null) {
    writeListing(
      db,
      {
        relay: { protocols: [1] },
        limits: { messagesPerTowerPerMinute: 60, messagesPerPairPerMinute: 30, queriesPerPairPerMinute: 10 },
        towers,
        fetchedFor: REG_SCOPE,
      },
      refreshedAt,
    );
  }
}

async function answeredFrom(tower: string, read: PeerReadName, workspace?: string): Promise<PeerReadAskResult> {
  const path = workspace === undefined ? null : sources.workspaceNamed(workspace);
  return {
    outcome: 'answered',
    peer: { towerId: `01JPEER_${tower.toUpperCase()}`, name: tower },
    result: await buildRead(sources, read, path),
    pageTimes: [READ_AT],
    incomplete: null,
  };
}

beforeEach(async () => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  stand = {
    read: answeredFrom,
    listing: { fresh: true, problem: null, retryAfterSec: null, towers: [], refreshedAt: READ_AT },
    olderNoTowersRoute: false,
    failLocalMachine: false,
    asked: [],
  };
  seedListing([]);

  const deps: PeerRouteDeps = {
    db: () => db,
    now: () => READ_AT,
    world: () => ({ registered: [], running: [], architectsOf: () => [] }),
    ownTower: () => ({ name: 'mbp', towerId: OWN_TOWER_ID }),
    settings: () => resolvePeerSettings({}),
    reads: sources,
    cloud: () => ({
      scopeToRegistration: () => {},
      registration: () => (stand.listing.problem === 'not-connected' ? null : REG_SCOPE),
      refreshListing: async () => ({
        fresh: stand.listing.fresh,
        problem: stand.listing.problem,
        retryAfterSec: stand.listing.retryAfterSec,
        listing:
          stand.listing.refreshedAt === null
            ? { refreshedAt: null, relayProtocols: null, limits: null, towers: [], selfRoles: null, fetchedFor: null }
            : readListing(db),
      }),
      relay: () => ({ state: 'available', why: null }),
      reportSwitch: () => 'reporting',
      tunnelUp: () => true,
      wakeOutbox: () => {},
      show: async () => {
        throw new Error('no show in this test');
      },
      read: async (tower, read, workspace) => {
        stand.asked.push({ tower, read, workspace });
        return stand.read(tower, read, workspace);
      },
      outbox: () => ({ inFlightFor: () => null, pausedBecause: () => null }),
    }),
    log: () => {},
  };

  const handler = createPeerRouteHandler(deps);
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/machine') {
      if (stand.failLocalMachine) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'INTERNAL_ERROR', message: 'machine status exploded' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(machineStatusFixture()));
      return;
    }
    if (url.pathname === '/api/machine/decisions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ownDecisions()));
      return;
    }
    if (stand.olderNoTowersRoute && url.pathname === '/api/peer/towers') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    void handler(req, res, url);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port.value = (server.address() as AddressInfo).port;

  printed = [];
  stdoutChunks = [];
  stderrChunks = [];
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line));
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    stderrChunks.push(`${String(line)}\n`);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdoutChunks.push(String(chunk));
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
  vi.mocked(logger.error).mockClear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  db.close();
  process.exitCode = undefined;
});

async function runJson(fn: () => Promise<number>): Promise<AllTowersReadJson> {
  printed.length = 0;
  expect(await fn()).toBe(0);
  expect(printed).toHaveLength(1);
  return JSON.parse(printed[0]) as AllTowersReadJson;
}

async function singleJson(fn: () => Promise<number>): Promise<Record<string, unknown>> {
  printed.length = 0;
  expect(await fn()).toBe(0);
  expect(printed).toHaveLength(1);
  return JSON.parse(printed[0]) as Record<string, unknown>;
}

describe('JSON contract (Issue #2451)', () => {
  it('exports the four outcomes and local codes in @cluesmith/codev-types', () => {
    expect(ALL_TOWERS_READ_OUTCOMES).toEqual(['read', 'not-connected', 'refused', 'failed']);
    expect(ALL_TOWERS_LOCAL_CODES).toEqual(['incomplete', 'older-tower', 'tower-down']);
  });

  it('produces exact single-Tower JSON for self and remote across machine, agents, attention, and quota', async () => {
    seedListing([peerTower('devvm', true)]);

    for (const [label, run] of [
      ['machine', machineStatus],
      ['agents', machineAgents],
      ['attention', machineDecisions],
      ['quota', machineQuota],
    ] as const) {
      const singleLocal = await singleJson(() => run({ json: true }));
      const singleRemote = await singleJson(() => run({ json: true, tower: 'devvm' }));

      const all = await runJson(() => run({ allTowers: true, json: true }));
      expect(Object.keys(all), label).toEqual(['generatedAt', 'towers']);
      expect(Number.isNaN(Date.parse(all.generatedAt)), label).toBe(false);
      expect(all.towers, label).toHaveLength(2);

      for (const entry of all.towers) {
        expect(Object.keys(entry), label).toEqual(['tower', 'self', 'outcome', 'code', 'reason', 'remedy', 'read']);
      }
      expect(all.towers[0], label).toEqual({
        tower: 'mbp',
        self: true,
        outcome: 'read',
        code: null,
        reason: null,
        remedy: null,
        read: singleLocal,
      });
      expect(all.towers[1], label).toEqual({
        tower: 'devvm',
        self: false,
        outcome: 'read',
        code: null,
        reason: null,
        remedy: null,
        read: singleRemote,
      });
    }
  });

  it('returns just this Tower when the account has no other Towers and exits 0', async () => {
    seedListing([]);
    const out = await runJson(() => machineAgents({ allTowers: true, json: true }));
    expect(out.towers).toHaveLength(1);
    expect(out.towers[0]).toMatchObject({ tower: 'mbp', self: true, outcome: 'read', code: null, reason: null, remedy: null });
    expect(out.towers[0].read).not.toBeNull();
  });
});

describe('mixed outcomes, ordering, remedies, and text output', () => {
  it('orders self first then peers by name, reports mixed outcomes, and carries refusal remedies', async () => {
    // Seed unsorted to verify sorting by name.
    seedListing([
      peerTower('zeta', true, 'ZETA0001'),
      peerTower('delta', true, 'DELT0001'),
      peerTower('alpha', false, 'ALPH0001'),
      peerTower('gamma', true, 'GAMM0001'),
      peerTower('beta', true, 'BETA0001'),
    ]);

    stand.read = async (tower, read, workspace) => {
      if (tower === 'beta') {
        return {
          outcome: 'refused',
          by: 'peer',
          reason: 'no-grant',
          message: 'Refused by beta: mbp may not make the agents read there (it needs the read capability). On beta: afx peer grant mbp --read',
          retryAfterSec: null,
          peer: { towerId: '01JPEER00000000000BETA0001', name: 'beta' },
          detail: "Codev Cloud does not name mbp as the account's coordinator",
        };
      }
      if (tower === 'gamma') {
        return {
          outcome: 'refused',
          by: 'peer',
          reason: 'no-grant',
          message: 'Refused by gamma: mbp may not make the agents read there (it needs the read capability). On gamma: afx peer coordinator',
          retryAfterSec: null,
          peer: { towerId: '01JPEER00000000000GAMM0001', name: 'gamma' },
          detail: null,
        };
      }
      if (tower === 'delta') {
        return {
          outcome: 'refused',
          by: 'cloud',
          reason: 'no-answer',
          message: 'delta did not answer in time. A query is never held: ask again.',
          retryAfterSec: null,
          peer: { towerId: '01JPEER00000000000DELT0001', name: 'delta' },
          detail: null,
        };
      }
      return answeredFrom(tower, read, workspace);
    };

    const json = await runJson(() => machineAgents({ allTowers: true, json: true }));
    expect(json.towers.map((t) => [t.tower, t.self, t.outcome, t.code])).toEqual([
      ['mbp', true, 'read', null],
      ['alpha', false, 'not-connected', 'tower-offline'],
      ['beta', false, 'refused', 'no-grant'],
      ['delta', false, 'failed', 'no-answer'],
      ['gamma', false, 'refused', 'no-grant'],
      ['zeta', false, 'read', null],
    ]);

    // Offline tower was never queried over the relay.
    expect(stand.asked.map((a) => a.tower).sort()).toEqual(['beta', 'delta', 'gamma', 'zeta']);

    // `read` is null for every non-`read` outcome.
    for (const entry of json.towers) {
      if (entry.outcome === 'read') expect(entry.read).not.toBeNull();
      else expect(entry.read).toBeNull();
    }

    // Refusals carry reason (with peer detail when present) and exact remedy command.
    const beta = json.towers.find((t) => t.tower === 'beta')!;
    expect(beta.reason).toContain('mbp may not make the agents read there (it needs the read capability)');
    expect(beta.reason).toContain("beta said: Codev Cloud does not name mbp as the account's coordinator");
    expect(beta.remedy).toBe('On beta: afx peer grant mbp --read');

    const gamma = json.towers.find((t) => t.tower === 'gamma')!;
    expect(gamma.remedy).toBe('On gamma: afx peer coordinator');

    const delta = json.towers.find((t) => t.tower === 'delta')!;
    expect(delta.reason).toBe('delta did not answer in time');
    expect(delta.remedy).toBe('Ask again');

    // Text output: one block per Tower, self first then by name; non-read Towers in one line with remedy.
    printed.length = 0;
    expect(await machineAgents({ allTowers: true })).toBe(0);
    expect(printed[0]).toBe('=== mbp (this Tower) ===');
    expect(printed).toContain('alpha: not-connected — offline: no connection to Codev Cloud');
    expect(
      printed.some(
        (line) =>
          line.startsWith('beta: refused — ') &&
          line.includes('On beta: afx peer grant mbp --read') &&
          !line.includes('\n'),
      ),
    ).toBe(true);
    expect(printed).toContain('delta: failed — delta did not answer in time. Ask again');
    expect(
      printed.some(
        (line) =>
          line.startsWith('gamma: refused — ') &&
          line.includes('On gamma: afx peer coordinator') &&
          !line.includes('\n'),
      ),
    ).toBe(true);
    expect(printed).toContain('=== zeta ===');
    // Ordering in text matches self first, then alpha, beta, delta, gamma, zeta.
    const positions = [
      printed.findIndex((l) => l === '=== mbp (this Tower) ==='),
      printed.findIndex((l) => l.startsWith('alpha: not-connected')),
      printed.findIndex((l) => l.startsWith('beta: refused')),
      printed.findIndex((l) => l.startsWith('delta: failed')),
      printed.findIndex((l) => l.startsWith('gamma: refused')),
      printed.findIndex((l) => l === '=== zeta ==='),
    ];
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it('classifies every error path cleanly: tower-offline, remote-off, rate-limited, busy, older peer, incomplete, local failure', async () => {
    seedListing([
      peerTower('a-offline', true, 'OFFL0001'),
      peerTower('b-remote-off', true, 'ROFF0001'),
      peerTower('c-rate', true, 'RATE0001'),
      peerTower('d-busy', true, 'BUSY0001'),
      peerTower('e-old', true, 'OLDP0001'),
      peerTower('f-incomplete', true, 'INCP0001'),
      peerTower('g-ok', true, 'OK000001'),
    ]);
    stand.failLocalMachine = true;

    stand.read = async (tower, read, workspace) => {
      switch (tower) {
        case 'a-offline':
          return {
            outcome: 'refused',
            by: 'cloud',
            reason: 'tower-offline',
            message: 'a-offline is offline: it has no connection to Codev Cloud now. A query is never held: ask again when it is online.',
            retryAfterSec: null,
            peer: { towerId: '01JPEER00000000000OFFL0001', name: tower },
            detail: null,
          };
        case 'b-remote-off':
          return {
            outcome: 'refused',
            by: 'peer',
            reason: 'remote-off',
            message: 'Refused by b-remote-off: remote messaging is off there.',
            retryAfterSec: null,
            peer: { towerId: '01JPEER00000000000ROFF0001', name: tower },
            detail: null,
          };
        case 'c-rate':
          return {
            outcome: 'refused',
            by: 'peer',
            reason: 'rate-limited',
            message: 'Refused by c-rate: mbp has asked it too often this minute; try again in 40 s.',
            retryAfterSec: 40,
            peer: { towerId: '01JPEER00000000000RATE0001', name: tower },
            detail: null,
          };
        case 'd-busy':
          return {
            outcome: 'refused',
            by: 'peer',
            reason: 'busy',
            message: 'd-busy is too busy to answer this read now (busy); ask again in 10 seconds.',
            retryAfterSec: 10,
            peer: { towerId: '01JPEER00000000000BUSY0001', name: tower },
            detail: null,
          };
        case 'e-old':
          return {
            outcome: 'refused',
            by: 'peer',
            reason: 'malformed',
            message: 'e-old could not read this request: its Codev is probably older than remote reads. Upgrade Codev on e-old.',
            retryAfterSec: null,
            peer: { towerId: '01JPEER00000000000OLDP0001', name: tower },
            detail: null,
          };
        case 'f-incomplete': {
          const answered = (await answeredFrom(tower, read, workspace)) as Extract<PeerReadAskResult, { outcome: 'answered' }>;
          return {
            ...answered,
            pageTimes: [READ_AT, READ_AT + 1000],
            incomplete: {
              reason: 'too-many-pages',
              message: "f-incomplete's machine read is longer than 10 pages, the most one read follows. Ask for one workspace: afx machine --tower f-incomplete --workspace <name>",
            },
          };
        }
        default:
          return answeredFrom(tower, read, workspace);
      }
    };

    const out = await runJson(() => machineStatus({ allTowers: true, json: true }));
    const byName = new Map(out.towers.map((t) => [t.tower, t]));

    expect(byName.get('mbp')).toMatchObject({ self: true, outcome: 'failed', code: null, read: null });
    expect(byName.get('a-offline')).toEqual({
      tower: 'a-offline',
      self: false,
      outcome: 'not-connected',
      code: 'tower-offline',
      reason: 'offline: no connection to Codev Cloud',
      remedy: null,
      read: null,
    });
    expect(byName.get('b-remote-off')).toEqual({
      tower: 'b-remote-off',
      self: false,
      outcome: 'refused',
      code: 'remote-off',
      reason: 'remote messaging is off there',
      remedy: 'On b-remote-off: afx peer on',
      read: null,
    });
    expect(byName.get('c-rate')).toEqual({
      tower: 'c-rate',
      self: false,
      outcome: 'refused',
      code: 'rate-limited',
      reason: 'mbp has asked it too often this minute',
      remedy: 'Try again in 40 s',
      read: null,
    });
    expect(byName.get('d-busy')).toEqual({
      tower: 'd-busy',
      self: false,
      outcome: 'failed',
      code: 'busy',
      reason: 'd-busy is too busy to answer this read now (busy)',
      remedy: 'Ask again in 10 seconds',
      read: null,
    });
    expect(byName.get('e-old')).toEqual({
      tower: 'e-old',
      self: false,
      outcome: 'refused',
      code: 'malformed',
      reason: 'e-old could not read this request: its Codev is probably older than remote reads',
      remedy: 'Upgrade Codev on e-old',
      read: null,
    });
    expect(byName.get('f-incomplete')).toEqual({
      tower: 'f-incomplete',
      self: false,
      outcome: 'failed',
      code: 'incomplete',
      reason: "incomplete (2 pages arrived): f-incomplete's machine read is longer than 10 pages, the most one read follows",
      remedy: 'afx machine --tower f-incomplete --workspace <name>',
      read: null,
    });
    expect(byName.get('g-ok')).toMatchObject({ self: false, outcome: 'read', code: null, reason: null, remedy: null });
    expect(byName.get('g-ok')?.read).not.toBeNull();
  });

  it('handles this-tower remote-off, cloud-unreachable, and recent cached listing cleanly', async () => {
    seedListing([peerTower('devvm', true, 'DEVV0002'), peerTower('studio', true, 'STUD0002')]);
    stand.listing.fresh = false;
    stand.listing.problem = 'recent';

    stand.read = async (tower) => {
      if (tower === 'devvm') {
        return {
          outcome: 'refused',
          by: 'this-tower',
          reason: 'remote-off',
          message: 'Remote messaging is off on this Tower (mbp). A human turns it on with: afx peer on',
          retryAfterSec: null,
          peer: null,
          detail: null,
        };
      }
      return {
        outcome: 'refused',
        by: 'cloud',
        reason: 'cloud-unreachable',
        message: 'Codev Cloud is unreachable, so studio was not asked. A query is never held: ask again later.',
        retryAfterSec: null,
        peer: { towerId: '01JPEER00000000000STUD0002', name: 'studio' },
        detail: null,
      };
    };

    const out = await runJson(() => machineAgents({ allTowers: true, json: true }));
    expect(out.towers[0]).toMatchObject({ tower: 'mbp', self: true, outcome: 'read', code: null });
    expect(out.towers[1]).toEqual({
      tower: 'devvm',
      self: false,
      outcome: 'refused',
      code: 'remote-off',
      reason: 'Remote messaging is off on this Tower (mbp)',
      remedy: 'afx peer on',
      read: null,
    });
    expect(out.towers[2]).toEqual({
      tower: 'studio',
      self: false,
      outcome: 'failed',
      code: 'cloud-unreachable',
      reason: 'Codev Cloud is unreachable',
      remedy: 'Ask again later',
      read: null,
    });
  });
});

describe('offline fast-path and bounded concurrency', () => {
  it('marks an offline Tower not-connected immediately without waiting on any timeout for the others', async () => {
    seedListing([peerTower('offline-box', false, 'OFF00001'), peerTower('fast-box', true, 'FAST0001')]);
    // If offline-box were ever called, it would hang forever.
    stand.read = async (tower, read, workspace) => {
      if (tower === 'offline-box') return new Promise<PeerReadAskResult>(() => {});
      return answeredFrom(tower, read, workspace);
    };

    const start = Date.now();
    const out = await runJson(() => machineStatus({ allTowers: true, json: true }));
    expect(Date.now() - start).toBeLessThan(2000);
    expect(stand.asked.map((a) => a.tower)).toEqual(['fast-box']);
    expect(out.towers.map((t) => [t.tower, t.outcome])).toEqual([
      ['mbp', 'read'],
      ['fast-box', 'read'],
      ['offline-box', 'not-connected'],
    ]);
  });

  it('reads peers a few at a time with bounded concurrency', async () => {
    const names = ['t1', 't2', 't3', 't4', 't5', 't6'];
    seedListing(names.map((n, i) => peerTower(n, true, `CONC000${i}`)));

    let inFlight = 0;
    let maxInFlight = 0;
    stand.read = async (tower, read, workspace) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 25));
      inFlight--;
      return answeredFrom(tower, read, workspace);
    };

    const out = await runJson(() => machineAgents({ allTowers: true, json: true }));
    expect(out.towers).toHaveLength(7);
    expect(out.towers.every((t) => t.outcome === 'read')).toBe(true);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(ALL_TOWERS_CONCURRENCY);
  });
});

describe('--workspace with --all-towers', () => {
  it('applies --workspace to this Tower and every remote Tower, isolating a missing workspace on one Tower', async () => {
    seedListing([peerTower('devvm', true, 'DEVV0001')]);

    // When workspace 'a' exists on both Towers, local machine uses the narrowed machine read (matching single-Tower --workspace).
    const singleLocalNarrowed = await singleJson(() => machineStatus({ workspace: 'a', json: true }));
    const allNarrowed = await runJson(() => machineStatus({ allTowers: true, workspace: 'a', json: true }));
    expect(allNarrowed.towers[0]).toMatchObject({ tower: 'mbp', self: true, outcome: 'read', read: singleLocalNarrowed });
    expect(stand.asked).toEqual([{ tower: 'devvm', read: 'machine', workspace: 'a' }]);

    // When workspace 'only-remote' does not exist locally (NO_SUCH_AGENT), self is refused while devvm still succeeds.
    stand.asked.length = 0;
    stand.read = async (tower, read) => answeredFrom(tower, read, 'b');
    const partial = await runJson(() => machineAgents({ allTowers: true, workspace: 'only-remote', json: true }));
    expect(partial.towers[0]).toEqual({
      tower: 'mbp',
      self: true,
      outcome: 'refused',
      code: 'no-such-agent',
      reason: 'No workspace here answers to only-remote',
      remedy: null,
      read: null,
    });
    expect(partial.towers[1]).toMatchObject({ tower: 'devvm', self: false, outcome: 'read' });
    expect(partial.towers[1].read).not.toBeNull();
    expect(stand.asked).toEqual([{ tower: 'devvm', read: 'agents', workspace: 'only-remote' }]);
  });
});

describe('exit codes, --json errors, and CLI flags', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exit = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('__exit__');
    }) as never);
  });

  it('exits 1 with {"error": ...} under --json when not connected to Codev Cloud', async () => {
    stand.listing = { fresh: false, problem: 'not-connected', retryAfterSec: null, towers: [], refreshedAt: null };
    await runAgentFarm(['machine', '--all-towers', '--json']);
    expect(process.exitCode).toBe(1);
    expect(exit).not.toHaveBeenCalled();
    const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
    expect(errObj.error).toContain('not connected to Codev Cloud');
    expect(errObj.error).toContain('afx tower connect');
  });

  it('exits 1 with {"error": ...} under --json when Tower is down', async () => {
    // Grab an unused port by closing a temporary server.
    const dead = http.createServer();
    await new Promise<void>((resolve) => dead.listen(0, '127.0.0.1', resolve));
    const deadPort = (dead.address() as AddressInfo).port;
    await new Promise<void>((resolve) => dead.close(() => resolve()));

    await runAgentFarm(['machine', 'agents', '--all-towers', '--json', '-p', String(deadPort)]);
    expect(process.exitCode).toBe(1);
    expect(exit).not.toHaveBeenCalled();
    const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
    expect(errObj.error).toContain('Tower did not answer');
  });

  it('exits 1 with {"error": ...} when registration was removed from Codev Cloud', async () => {
    stand.listing = { fresh: false, problem: 'not-registered', retryAfterSec: null, towers: [], refreshedAt: READ_AT };
    await runAgentFarm(['machine', '--all-towers', '--json']);
    expect(process.exitCode).toBe(1);
    expect(exit).not.toHaveBeenCalled();
    const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
    expect(errObj.error).toContain('registration was removed from Codev Cloud');
    expect(errObj.error).toContain('afx tower connect --reauth');
  });

  it('exits 1 with {"error": ...} when Cloud is unreachable and no listing was ever cached', async () => {
    stand.listing = { fresh: false, problem: 'cloud-unreachable', retryAfterSec: null, towers: [], refreshedAt: null };
    await runAgentFarm(['machine', 'attention', '--all-towers', '--json']);
    expect(process.exitCode).toBe(1);
    const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
    expect(errObj.error).toContain('Codev Cloud is unreachable');
  });

  it('exits 1 when Tower is older and lacks /api/peer/towers', async () => {
    stand.olderNoTowersRoute = true;
    await expect(runAgentFarm(['machine', '--all-towers'])).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('/api/peer/towers'));
  });

  it('refuses combining --all-towers with --tower on all four reads', async () => {
    for (const argv of [
      ['machine', '--all-towers', '--tower', 'devvm', '--json'],
      ['machine', 'agents', '--all-towers', '--tower', 'devvm', '--json'],
      ['machine', 'attention', '--all-towers', '--tower', 'devvm', '--json'],
      ['machine', 'quota', '--all-towers', '--tower', 'devvm', '--json'],
    ]) {
      stdoutChunks.length = 0;
      process.exitCode = undefined;
      await runAgentFarm(argv);
      expect(process.exitCode, argv.join(' ')).toBe(1);
      const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
      expect(errObj.error, argv.join(' ')).toContain('Cannot combine --all-towers with --tower');
    }
  });

  it('refuses --workspace with quota --all-towers, and carries the older-Tower remedy on quota', async () => {
    await runAgentFarm(['machine', '--workspace', 'a', 'quota', '--all-towers', '--json']);
    expect(process.exitCode).toBe(1);
    const errObj = JSON.parse(stdoutChunks.join('').trim()) as { error: string };
    expect(errObj.error).toContain("afx machine quota is the machine's: it takes no --workspace");

    seedListing([peerTower('old-box', true, 'OLDQ0001')]);
    stand.read = async () => ({
      outcome: 'refused',
      by: 'peer',
      reason: 'malformed',
      message:
        "old-box does not know the quota read: its Codev is older than this Tower's. " +
        'Upgrade Codev on old-box and restart its Tower, then ask again: afx machine quota --tower old-box',
      retryAfterSec: null,
      peer: { towerId: '01JPEER00000000000OLDQ0001', name: 'old-box' },
      detail: null,
    });
    const out = await runJson(() => machineQuota({ allTowers: true, json: true }));
    expect(out.towers[0]).toMatchObject({ tower: 'mbp', self: true, outcome: 'read', code: null });
    expect(out.towers[1]).toEqual({
      tower: 'old-box',
      self: false,
      outcome: 'refused',
      code: 'malformed',
      reason: "old-box does not know the quota read: its Codev is older than this Tower's",
      remedy: 'Upgrade Codev on old-box and restart its Tower, then ask again: afx machine quota --tower old-box',
      read: null,
    });
  });

  it('accepts --all-towers before or after subcommands (agents, attention, decisions, quota) and exits 0', async () => {
    seedListing([peerTower('devvm', true)]);
    for (const argv of [
      ['machine', '--all-towers', '--json'],
      ['machine', 'agents', '--all-towers', '--json'],
      ['machine', '--all-towers', 'agents', '--json'],
      ['machine', 'attention', '--all-towers', '--json'],
      ['machine', 'decisions', '--all-towers', '--json'],
      ['machine', 'quota', '--all-towers', '--json'],
      ['machine', '--all-towers', 'quota', '--json'],
    ]) {
      printed.length = 0;
      process.exitCode = undefined;
      await runAgentFarm(argv);
      expect(process.exitCode, argv.join(' ')).toBeUndefined();
      const parsed = JSON.parse(printed[0]) as AllTowersReadJson;
      expect(parsed.towers.map((t) => t.tower), argv.join(' ')).toEqual(['mbp', 'devvm']);
    }
  });
});

describe('real Sender.read() refusal formatting (guards against template drift)', () => {
  it('extracts exact outcomes and remedies from real Sender.read() answers', async () => {
    setSwitch(db, 'on', READ_AT);
    const peers = [
      peerTower('p-nogrant', true, 'NOGR0001'),
      peerTower('p-remoteoff', true, 'ROFF0002'),
      peerTower('p-ratelim', true, 'RLIM0001'),
      peerTower('p-busy', true, 'BUSY0002'),
      peerTower('p-clock', true, 'CLCK0001'),
      peerTower('p-oldread', true, 'OLDR0001'),
      peerTower('p-offline', true, 'OFFL0002'),
      peerTower('p-noans', true, 'NOAN0001'),
      peerTower('p-unsup', true, 'UNSP0001'),
    ];
    seedListing(peers);
    const byId = new Map(peers.map((p) => [p.towerId, p]));

    const wireAnswers: Record<string, { status: number; body: Record<string, unknown> }> = {
      'p-nogrant': { status: 200, body: { v: 1, outcome: 'refused', reason: 'no-grant', detail: 'no coordinator role' } },
      'p-remoteoff': { status: 200, body: { v: 1, outcome: 'refused', reason: 'remote-off' } },
      'p-ratelim': { status: 200, body: { v: 1, outcome: 'refused', reason: 'rate-limited', retryAfterSec: 40 } },
      'p-busy': { status: 200, body: { v: 1, outcome: 'refused', reason: 'busy', retryAfterSec: 12 } },
      'p-clock': { status: 200, body: { v: 1, outcome: 'refused', reason: 'clock-skew' } },
      'p-oldread': { status: 200, body: { v: 1, outcome: 'refused', reason: 'malformed' } },
      'p-offline': { status: 503, body: { v: 1, outcome: 'unavailable', reason: 'tower-offline' } },
      'p-noans': { status: 504, body: { v: 1, outcome: 'unavailable', reason: 'no-answer' } },
      'p-unsup': { status: 409, body: { v: 1, outcome: 'refused', reason: 'peer-unsupported' } },
    };

    const sender = new Sender({
      db: () => db,
      now: () => READ_AT,
      registration: () => ({ serverUrl: 'https://cloud.example', towerId: OWN_TOWER_ID, towerName: 'mbp', deregistered: false }),
      list: {
        relay: () => ({ state: 'available', why: null }),
        resolve: async (name) => {
          const found = peers.find((p) => p.slug === name);
          return found ? { ok: true, tower: found, fresh: true } : { ok: false, reason: 'unknown-tower', message: `No Tower named '${name}'.`, currentName: null };
        },
      },
      outbox: { enqueue: async () => { throw new Error('unused'); } },
      client: {
        relay: async (req) => {
          const peer = byId.get(req.toTowerId)!;
          const wire = wireAnswers[peer.slug];
          const text = JSON.stringify(wire.body);
          return {
            called: true,
            answer: classifyRelayAnswer(
              {
                answered: true,
                status: wire.status,
                contentType: 'application/json',
                outcomeHeader: wire.body.outcome as string,
                body: Buffer.from(text, 'utf8'),
              },
              { kind: 'query', expect: req.expect, relayStated: true },
            ),
          };
        },
      },
      limits: () => ({ waitingPerPeer: 50 }),
      log: () => {},
    });

    stand.read = (tower, read, workspace) => sender.read(tower, read, workspace);

    const out = await runJson(() => machineAgents({ allTowers: true, json: true }));
    const byName = new Map(out.towers.map((t) => [t.tower, t]));

    expect(byName.get('p-nogrant')).toMatchObject({
      outcome: 'refused',
      code: 'no-grant',
      remedy: 'On p-nogrant: afx peer grant mbp --read',
      read: null,
    });
    expect(byName.get('p-nogrant')?.reason).toContain('p-nogrant said: no coordinator role');
    expect(byName.get('p-remoteoff')).toMatchObject({ outcome: 'refused', code: 'remote-off', remedy: 'On p-remoteoff: afx peer on', read: null });
    expect(byName.get('p-ratelim')).toMatchObject({ outcome: 'refused', code: 'rate-limited', remedy: 'Try again in 40 s', read: null });
    expect(byName.get('p-busy')).toMatchObject({ outcome: 'failed', code: 'busy', remedy: 'Ask again in 12 seconds', read: null });
    expect(byName.get('p-clock')).toMatchObject({ outcome: 'refused', code: 'clock-skew', remedy: 'Check the time on both machines', read: null });
    expect(byName.get('p-oldread')).toMatchObject({ outcome: 'refused', code: 'malformed', remedy: 'Upgrade Codev on p-oldread', read: null });
    expect(byName.get('p-offline')).toMatchObject({ outcome: 'not-connected', code: 'tower-offline', remedy: null, read: null });
    expect(byName.get('p-noans')).toMatchObject({ outcome: 'failed', code: 'no-answer', remedy: 'Ask again', read: null });
    expect(byName.get('p-unsup')).toMatchObject({ outcome: 'refused', code: 'peer-unsupported', remedy: 'Upgrade Codev on p-unsup', read: null });

    // Also verify real Sender.read() for quota on an older peer.
    const quotaOut = await runJson(() => machineQuota({ allTowers: true, json: true }));
    const oldQuota = quotaOut.towers.find((t) => t.tower === 'p-oldread')!;
    expect(oldQuota).toMatchObject({
      outcome: 'refused',
      code: 'malformed',
      remedy: 'Upgrade Codev on p-oldread and restart its Tower, then ask again: afx machine quota --tower p-oldread',
      read: null,
    });
  });
});
