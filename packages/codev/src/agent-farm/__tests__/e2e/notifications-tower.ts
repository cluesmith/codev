/**
 * Spec 2296: the scratch Tower of `playwright.notifications.config.ts`, and what its suite does to it beside
 * the page: the limit's count and the browsers are cleared between tests in the Tower's own database (ten
 * notifications in ten minutes would not do for a suite), and `machineManager.attentionChanges` is turned
 * on and off in its machine config, which Tower reads again when the file changes.
 *
 * Its Machine Manager is the stub the Machine Manager page suites use, never a real harness.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { writeAttentionChangesConfig } from '../helpers/attention-changes-config.js';
import { writeSignedInClaudeStub } from './machine-manager-usage-tower.js';
import { NOTIFICATIONS_RUN_ROOT } from './notifications-teardown.js';
import { peersDirs, type PeersDirs } from './peers-isolation.js';

const MANAGER_STUB = fileURLToPath(new URL('../helpers/machine-manager-stub.mjs', import.meta.url));
const ARCHITECT_STUB = fileURLToPath(new URL('../helpers/architect-stub.mjs', import.meta.url));

export interface NotificationsTower {
  port: number;
  dirs: PeersDirs;
  managerCommand: string;
  architectCommand: string;
  /** What Tower asks whether claude is signed in, before it starts the Machine Manager. */
  signedInClaude: string;
}

export function notificationsTower(dirs: PeersDirs, port: number): NotificationsTower {
  // Tower splits a command on whitespace.
  for (const part of [process.execPath, MANAGER_STUB, ARCHITECT_STUB]) {
    if (/\s/.test(part)) throw new Error(`A stub's command is split on whitespace, so no part may contain any: ${part}`);
  }
  return {
    port,
    dirs,
    managerCommand: `${process.execPath} ${MANAGER_STUB}`,
    architectCommand: `${process.execPath} ${ARCHITECT_STUB}`,
    signedInClaude: path.join(path.dirname(dirs.agentFarm), 'signed-in-claude', 'claude'),
  };
}

/** What the Tower needs on disk before it starts. */
export function prepareNotificationsTower(tower: NotificationsTower): void {
  writeAttentionChangesConfig(tower.dirs.home, true);
  writeSignedInClaudeStub(tower.signedInClaude);
}

/** The run's directories, as the config made them. */
function runDirs(): PeersDirs {
  return peersDirs(process.env, NOTIFICATIONS_RUN_ROOT).dirs;
}

/** Whether the Machine Manager is told of changes, from now on. */
export function tellManagerOfChanges(on: boolean): void {
  writeAttentionChangesConfig(runDirs().home, on);
}

/** No notification was ever sent, and no browser is on. */
export function forgetNotifications(): void {
  const file = path.join(runDirs().agentFarm, 'global.db');
  if (!fs.existsSync(file)) throw new Error(`The suite's Tower has no database at ${file}`);
  const db = new Database(file, { timeout: 5_000 });
  try {
    db.exec('DELETE FROM notification_shows; DELETE FROM notifications; DELETE FROM notification_targets;');
  } finally {
    db.close();
  }
}
