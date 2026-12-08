/**
 * Spec 2104 (F2): runs `afx workspace import` or `afx workspace start` for spec-2104-trust.test.ts,
 * on the pseudo-terminal it opens or off a terminal, with the commands' real terminal check and
 * question. Tower's import route runs for real over the scratch database file and home the
 * config names; only the HTTP hop is left out. `start` gets a Tower client whose activation
 * answers as Tower's route does, from the same state functions over the same database.
 *
 * Usage: node --import tsx trust-offer-driver.ts <config.json>
 * config: { "mode": "import" | "start", "archive": path, "workspace": path, "home": path, "db": path }
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import type { ImportRecordsRequest } from '@cluesmith/codev-types';
import { workspaceImport } from '../../commands/workspace-import.js';
import { start } from '../../commands/start.js';
import { answerImportRecords } from '../../servers/workspace-import.js';
import { pendingTrustOffer, workspaceCopyOf } from '../../state.js';

interface DriverConfig {
  mode: 'import' | 'start';
  archive: string;
  workspace: string;
  home: string;
  db: string;
}

const configPath = process.argv[2];
if (!configPath) throw new Error('usage: trust-offer-driver.ts <config.json>');
const config = JSON.parse(readFileSync(configPath, 'utf8')) as DriverConfig;

const db = new Database(config.db);
const routeDeps = {
  db: () => db,
  homeDir: () => config.home,
  stateDir: () => '/srv/scratch-tower-state',
  activeWorkspaces: async () => [],
  now: () => Date.now(),
};
const route = async (request: ImportRecordsRequest | { workspacePath: string; answerTrust: { at: string } }) =>
  (await answerImportRecords(JSON.parse(JSON.stringify(request)), routeDeps)).body;

try {
  if (config.mode === 'import') {
    await workspaceImport({ archive: config.archive }, {
      cwd: dirname(config.archive),
      homeDir: config.home,
      stateDir: join(dirname(config.archive), 'target-state'),
      tower: route,
      towerRunning: async () => true,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
      checkHarness: async (name) => ({ name, installed: true, signedIn: true, plan: null, reason: null }),
      claudeVersion: () => '2.1.500',
      workspaceCommands: () => ({ architect: 'claude', builder: 'claude' }),
      answerTrust: route,
    });
  } else {
    process.chdir(config.workspace);
    await start({ noBrowser: true }, {
      client: {
        towerPort: { port: 4999, source: 'option' },
        probeHealth: async () => ({ state: 'running' }),
        activateWorkspace: async (workspacePath: string) => ({
          ok: true,
          copyOf: workspaceCopyOf(workspacePath, db),
          pendingTrustOffer: pendingTrustOffer(workspacePath, db),
        }),
        getWorkspaceUrl: () => 'http://localhost:4999/workspace/scratch/',
      },
      homeDir: config.home,
      answerTrust: route,
    });
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  db.close();
}
