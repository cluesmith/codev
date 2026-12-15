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
import type { WorkspaceTerminals } from '../../servers/tower-types.js';

export const fakes = {
  /** The scratch folder global.db lives in. */
  dir: '',
  db: null as Database.Database | null,
  manager: null as TerminalManager | null,
  /** Each agent's published liveness, by `<workspace>\0<agent id>`. */
  liveness: new Map<string, AgentLiveness>(),
  /** Statements prepared on the shared connection since a test cleared it. */
  prepared: [] as string[],
  /** Every workspace Tower lists. */
  workspaces: [] as Array<{ workspacePath: string; workspaceName: string; running: boolean }>,
  /** The workspaces whose terminals were read since a test cleared it. */
  terminalsRead: [] as string[],
};

/** The `db/index.js` module over one scratch database file, opened on first use. */
export async function dbModule(): Promise<Record<string, unknown>> {
  const { GLOBAL_SCHEMA } = await import('../../db/schema.js');
  const ensure = (): Database.Database => {
    if (fakes.db === null) {
      const db = new Database(dbPath());
      db.pragma('journal_mode = WAL');
      db.exec(GLOBAL_SCHEMA);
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

/**
 * The terminals module with the test's own manager. The workspace registry is the real one, and a read
 * of a workspace's terminals answers from it as it stands: there is no shellper to reconnect to.
 */
export async function terminalsModule(importActual: () => Promise<object>): Promise<Record<string, unknown>> {
  const actual = (await importActual()) as { getWorkspaceTerminals(): Map<string, WorkspaceTerminals> };
  const entryOf = (workspace: string): WorkspaceTerminals => {
    fakes.terminalsRead.push(workspace);
    return actual.getWorkspaceTerminals().get(workspace)!;
  };
  return {
    ...actual,
    getTerminalManager: () => fakes.manager,
    getRehydratedTerminalsEntry: async (workspace: string) => entryOf(workspace),
    getRehydratedWorkspace: async (workspace: string) => ({
      entry: entryOf(workspace),
      // What says that a workspace is running: that it has terminals.
      terminals: isRunning(workspace) ? [{ id: 'one' }] : [],
    }),
  };
}

/** The instances module listing the test's own workspaces. */
export async function instancesModule(importActual: () => Promise<object>): Promise<Record<string, unknown>> {
  return {
    ...(await importActual()),
    instancesReady: () => true,
    getInstances: async () => fakes.workspaces,
    getKnownWorkspacePaths: () => fakes.workspaces.map((w) => w.workspacePath),
    isWorkspaceRunning: async (workspace: string) => isRunning(workspace),
  };
}

function isRunning(workspace: string): boolean {
  return fakes.workspaces.some((w) => w.workspacePath === workspace && w.running);
}
