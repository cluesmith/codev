/**
 * Issue #2105, migration v38: the account's coordinator, where a stored role grant lets it message
 * every architect here, is given the Machine Manager here too, so a yes given before the bundle named
 * it covers it without asking again. Data only: no table's shape changes.
 *
 * Driven through the real production runner against a database at v37 (Spec 2462's step, the newest
 * before it), and through its body, `mirrorCoordinatorManagerGrant`, run twice.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION, mirrorCoordinatorManagerGrant, runGlobalMigrations } from '../db/migrations.js';
import * as store from '../peer/store.js';
import { coordinatorAccess } from '../peer/coordinator-access.js';
import { coordinatorView } from '../peer/consent.js';
import { MACHINE_MANAGER_RECIPIENT, matchGrant, type GrantWorld } from '../peer/grants.js';
import { listingScope } from '../peer/peer-list.js';

const STEP = 38;
const logOf = (n: number) => `[info] Gave the account's coordinator the Machine Manager beside every architect: ${n} grant(s) (Issue #2105)`;
const V39_LOG = '[info] Added the attention_item_ice table (Spec 2496)';

const T0 = Date.UTC(2026, 9, 1, 9, 0, 0, 0);
const MIN = 60 * 1000;
const SELF = '01JBETA00000000000000000AA';
const PEER = '01JALPHA0000000000000000AA';
const REG = listingScope({ serverUrl: 'https://cloud.example', towerId: SELF });
const OLDER = listingScope({ serverUrl: 'https://cloud.example', towerId: '01JBETAOLD00000000000000AA' });
const CODEV = '/work/codev';

const world: GrantWorld = {
  registered: [{ workspacePath: CODEV, explicitName: null }],
  running: [CODEV],
  architectsOf: (workspacePath) => (workspacePath === CODEV ? ['main'] : []),
};

let dir: string;
let db: Database.Database;
let logs: string[];

function migrate(): void {
  runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: join(dir, 'run') });
}

/** A database at v37: today's shape (v38 changes none), every marker up to 37. */
function buildV37(): void {
  db.exec(GLOBAL_SCHEMA);
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  for (let v = 1; v < STEP; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
}

type Row = {
  subject: string;
  peer_tower_id: string;
  capability: string;
  workspace_path: string;
  scope: string;
  architect: string;
  mode: string;
  registration: string;
  created_at: number;
  updated_at: number;
};

/** Store a row as a build of any version since v27 could have written it. */
function put(row: Partial<Row> & Pick<Row, 'scope'>): void {
  const subject = row.subject ?? 'coordinator';
  const full: Row = {
    subject,
    peer_tower_id: subject === 'tower' ? PEER : '',
    capability: 'mail',
    workspace_path: ['every-architect', 'all', 'manager', ''].includes(row.scope) ? '' : CODEV,
    architect: row.scope === 'architect' ? 'main' : '',
    mode: row.scope === '' ? '' : 'deliver',
    registration: subject === 'coordinator' ? REG : '',
    created_at: T0,
    updated_at: T0,
    ...row,
  };
  db.prepare(
    `INSERT INTO peer_grants (subject, peer_tower_id, capability, workspace_path, scope, architect, mode, registration, created_at, updated_at)
     VALUES (@subject, @peer_tower_id, @capability, @workspace_path, @scope, @architect, @mode, @registration, @created_at, @updated_at)`,
  ).run(full);
}

const rows = (): Row[] => db.prepare('SELECT * FROM peer_grants ORDER BY subject, capability, scope, registration').all() as Row[];
const managerRows = (): Row[] => rows().filter((r) => r.scope === 'manager');
const withoutManager = (list: Row[]): Row[] => list.filter((r) => !(r.subject === 'coordinator' && r.scope === 'manager'));

/** The role's `manager` twin as the migration writes it. */
const twin = (mode: string, registration: string, createdAt: number, updatedAt: number): Row => ({
  subject: 'coordinator',
  peer_tower_id: '',
  capability: 'mail',
  workspace_path: '',
  scope: 'manager',
  architect: '',
  mode,
  registration,
  created_at: createdAt,
  updated_at: updatedAt,
});

/** Everything but `peer_grants`, and the shape of every table, to show the step touched nothing else. */
function everythingElse(): unknown {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('peer_grants', '_migrations') ORDER BY name`).all() as Array<{ name: string }>).map((t) => t.name);
  return {
    shape: db.prepare(`SELECT type, name, sql FROM sqlite_master ORDER BY name`).all(),
    rows: Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}"`).all()])),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2105-v38-'));
  db = new Database(join(dir, 'global.db'));
  logs = [];
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('Issue #2105 — migration v38 (the coordinator reaches the Machine Manager)', () => {
  it('is the newest step', () => {
    expect(GLOBAL_CURRENT_VERSION).toBe(STEP + 1);
  });

  it('a role grant to every architect, delivered: one manager twin with its mode, registration and times', () => {
    buildV37();
    put({ scope: 'every-architect', created_at: T0, updated_at: T0 + MIN });
    const before = rows();
    const other = everythingElse();
    migrate();

    expect(logs).toEqual([logOf(1), V39_LOG]);
    expect(managerRows()).toEqual([twin('deliver', REG, T0, T0 + MIN)]);
    expect(withoutManager(rows())).toEqual(before);
    expect(everythingElse()).toEqual(other);
    expect(db.prepare('SELECT version FROM _migrations WHERE version = ?').get(STEP)).toEqual({ version: STEP });
  });

  it('a role grant to every architect, held: the twin is held', () => {
    buildV37();
    put({ scope: 'every-architect', mode: 'hold' });
    migrate();
    expect(managerRows()).toEqual([twin('hold', REG, T0, T0)]);
  });

  it('a role grant to everything alone: the twin, since everything covers every architect too', () => {
    buildV37();
    put({ scope: 'all', mode: 'hold', created_at: T0 + MIN, updated_at: T0 + 2 * MIN });
    migrate();
    expect(logs).toEqual([logOf(1), V39_LOG]);
    expect(managerRows()).toEqual([twin('hold', REG, T0 + MIN, T0 + 2 * MIN)]);
  });

  it('both under one registration in different modes: one twin, hold wins, its times span both', () => {
    buildV37();
    put({ scope: 'every-architect', mode: 'deliver', created_at: T0 + MIN, updated_at: T0 + 3 * MIN });
    put({ scope: 'all', mode: 'hold', created_at: T0, updated_at: T0 + 2 * MIN });
    const before = rows();
    migrate();
    expect(logs).toEqual([logOf(1), V39_LOG]);
    expect(managerRows()).toEqual([twin('hold', REG, T0, T0 + 3 * MIN)]);
    expect(withoutManager(rows())).toEqual(before);
  });

  it('both under two registrations: the twin goes under the more recently updated one, with its mode and times alone', () => {
    buildV37();
    put({ scope: 'every-architect', mode: 'deliver', registration: OLDER, created_at: T0 + MIN, updated_at: T0 + 5 * MIN });
    put({ scope: 'all', mode: 'hold', registration: REG, created_at: T0, updated_at: T0 + 2 * MIN });
    migrate();
    expect(managerRows()).toEqual([twin('deliver', OLDER, T0 + MIN, T0 + 5 * MIN)]);
  });

  it('a role manager grant already stored: nothing written, nothing changed', () => {
    buildV37();
    put({ scope: 'every-architect' });
    put({ scope: 'manager', mode: 'hold', created_at: T0 - MIN, updated_at: T0 - MIN });
    const before = rows();
    migrate();
    expect(logs).toEqual([logOf(0), V39_LOG]);
    expect(rows()).toEqual(before);
  });

  for (const [label, seed] of [
    ['a role grant to one architect', () => put({ scope: 'architect' })],
    ["a role grant to a workspace's architects", () => put({ scope: 'architects' })],
    ["a role grant to a workspace's front door", () => put({ scope: 'front-door' })],
    ['role reads alone', () => {
      put({ capability: 'read', scope: '' });
      put({ capability: 'read-decisions', scope: '' });
    }],
    ["a Tower's grants to every architect and to everything", () => {
      put({ subject: 'tower', scope: 'every-architect' });
      put({ subject: 'tower', scope: 'all', peer_tower_id: '01JGAMMA0000000000000000AA' });
    }],
    ['no grants at all', () => {}],
  ] as const) {
    it(`${label}: not a source, nothing written`, () => {
      buildV37();
      seed();
      const before = rows();
      const other = everythingElse();
      migrate();
      expect(logs).toEqual([logOf(0), V39_LOG]);
      expect(rows()).toEqual(before);
      expect(everythingElse()).toEqual(other);
    });
  }

  it('running it again writes nothing: no second log, and its body run again adds nothing', () => {
    buildV37();
    put({ scope: 'every-architect' });
    migrate();
    const after = rows();
    logs = [];
    migrate();
    expect(logs).toEqual([]);
    expect(mirrorCoordinatorManagerGrant(db)).toBe(0);
    expect(rows()).toEqual(after);
  });

  it('its body alone, run twice on the same rows: 1, then 0', () => {
    buildV37();
    put({ scope: 'every-architect' });
    expect(mirrorCoordinatorManagerGrant(db)).toBe(1);
    expect(mirrorCoordinatorManagerGrant(db)).toBe(0);
    expect(managerRows()).toHaveLength(1);
  });

  it('is one transaction with its marker: a failure leaves neither the row nor the marker', () => {
    buildV37();
    put({ scope: 'every-architect' });
    db.exec(`CREATE TRIGGER fail_v38 BEFORE INSERT ON _migrations WHEN NEW.version = ${STEP} BEGIN SELECT RAISE(ABORT, 'v38 marker refused'); END`);
    expect(() => migrate()).toThrow(/v38 marker refused/);
    expect(managerRows()).toEqual([]);
    expect(db.prepare('SELECT version FROM _migrations WHERE version = ?').get(STEP)).toBeUndefined();
  });

  it("a yes given before: the coordinator then reaches the Machine Manager, and the sentence keeps the yes's date", () => {
    buildV37();
    const yes = T0 + 7 * MIN;
    for (const [capability, scope] of [['mail', 'every-architect'], ['read', ''], ['read-decisions', '']] as const) {
      put({ capability, scope, created_at: yes, updated_at: yes });
    }
    store.writeCoordinatorAnswer(db, 'allow', REG, yes);
    const sentenceBefore = coordinatorView(db, world, REG, 'beta').access;
    migrate();

    const access = coordinatorAccess(db, REG);
    expect(access).toMatchObject({ why: 'this-machine', since: yes });
    expect(matchGrant(access.grants, { towerId: PEER, coordinatorUnder: REG }, MACHINE_MANAGER_RECIPIENT, world)?.mode).toBe('deliver');
    const view = coordinatorView(db, world, REG, 'beta');
    expect(view.access).toEqual(sentenceBefore);
    expect(view.maySentence).toBe('may message every architect and the Machine Manager here and read this Tower');
    expect(view.sentence).toContain('as set at this machine on 2026-10-01 09:07 UTC');
  });

  it('a grant stored with no answer recorded keeps its date too: the twin is never later than its sources', () => {
    buildV37();
    put({ scope: 'every-architect', created_at: T0, updated_at: T0 + MIN });
    put({ capability: 'read', scope: '', created_at: T0, updated_at: T0 + 4 * MIN });
    const before = coordinatorAccess(db, REG).since;
    migrate();
    expect(coordinatorAccess(db, REG).since).toBe(before);
  });
});
