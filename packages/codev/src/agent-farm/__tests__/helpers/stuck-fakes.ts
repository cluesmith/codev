/**
 * What the Stuck tests (Spec 2294) put in place of Tower's own singletons: a scratch global.db, a
 * terminal manager of the test's own, and each agent's liveness. It imports no Tower module, so a
 * `vi.mock` factory may load it before any of them:
 *
 *   vi.mock('../db/index.js', async () => (await import('./helpers/stuck-fakes.js')).dbModule());
 */

import path from 'node:path';
import Database from 'better-sqlite3';
import type { TerminalManager } from '../../../terminal/pty-manager.js';
import type { AgentLiveness } from '../../servers/agent-state/liveness.js';

export const fakes = {
  /** The scratch folder global.db lives in. */
  dir: '',
  db: null as Database.Database | null,
  manager: null as TerminalManager | null,
  /** Each agent's published liveness, by `<workspace>\0<agent id>`. */
  liveness: new Map<string, AgentLiveness>(),
  /** Statements prepared on the shared connection since a test cleared it. */
  prepared: [] as string[],
};

async function open(): Promise<(db: Database.Database) => void> {
  const { GLOBAL_SCHEMA } = await import('../../db/schema.js');
  return (db) => void db.exec(GLOBAL_SCHEMA);
}

/** The `db/index.js` module over one scratch database file, opened on first use. */
export async function dbModule(): Promise<Record<string, unknown>> {
  const applySchema = await open();
  const ensure = (): Database.Database => {
    if (fakes.db === null) {
      const db = new Database(dbPath());
      db.pragma('journal_mode = WAL');
      applySchema(db);
      const prepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        fakes.prepared.push(sql);
        return prepare(sql);
      }) as typeof db.prepare;
      fakes.db = db;
    }
    return fakes.db;
  };
  const dbPath = (): string => path.join(fakes.dir, 'global.db');
  const close = (): void => {
    fakes.db?.close();
    fakes.db = null;
  };
  return { getDb: ensure, getGlobalDb: ensure, getDbPath: dbPath, getGlobalDbPath: dbPath, closeDb: close, closeGlobalDb: close };
}

/** The liveness module with the test's own facts in place of Tower's process sweep. */
export async function livenessModule(importActual: () => Promise<object>): Promise<Record<string, unknown>> {
  return {
    ...(await importActual()),
    getAgentLiveness: (workspace: string, agent: string) => fakes.liveness.get(`${workspace}\0${agent}`),
  };
}

/** The terminals module with the test's own manager; the workspace registry is the real one. */
export async function terminalsModule(importActual: () => Promise<object>): Promise<Record<string, unknown>> {
  return { ...(await importActual()), getTerminalManager: () => fakes.manager };
}
