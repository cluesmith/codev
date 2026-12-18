/**
 * Spec 2296: the scratch Tower of `playwright.notifications.config.ts`, and what its suite does to it beside
 * the page: the limit's count and the browsers are cleared between tests in the Tower's own database (ten
 * notifications in ten minutes would not do for a suite), and `machineManager.attentionChanges` is turned
 * on and off in its machine config, which Tower reads again when the file changes.
 *
 * Its Machine Manager is the stub the Machine Manager page suites use, never a real harness. It runs under a
 * command named `claude` and draws claude's ready prompt, so the inbox's gate reads its screen and delivers
 * the messages of changes to it, as to a real one; told to, it runs the built `afx` in its terminal
 * (`machine-manager-stub.mjs`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { writeShScript } from '../../../__tests__/helpers/warm-executables.js';
import { NOTIFICATION_RULES_FILE } from '../../servers/attention/rules.js';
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
  const managerCommand = path.join(path.dirname(dirs.agentFarm), 'machine-manager-bin', 'claude');
  // Tower splits a command on whitespace.
  for (const part of [process.execPath, ARCHITECT_STUB, managerCommand]) {
    if (/\s/.test(part)) throw new Error(`A stub's command is split on whitespace, so no part may contain any: ${part}`);
  }
  return {
    port,
    dirs,
    managerCommand,
    architectCommand: `${process.execPath} ${ARCHITECT_STUB}`,
    signedInClaude: path.join(path.dirname(dirs.agentFarm), 'signed-in-claude', 'claude'),
  };
}

/** What the Tower needs on disk before it starts. */
export function prepareNotificationsTower(tower: NotificationsTower): void {
  writeAttentionChangesConfig(tower.dirs.home, true);
  writeSignedInClaudeStub(tower.signedInClaude);
  fs.mkdirSync(path.dirname(tower.managerCommand), { recursive: true });
  writeShScript(tower.managerCommand, `#!/bin/sh\nexec "${process.execPath}" "${MANAGER_STUB}" "$@"\n`);
  // It draws claude's ready prompt from its first run, so it is running and the gate can deliver to it.
  const home = managerHome(tower.dirs);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'stub-screen'), 'ready');
}

/** The Machine Manager's directory, where it runs and keeps the person's rules. */
function managerHome(dirs: PeersDirs): string {
  return path.join(dirs.agentFarm, 'site-manager');
}

/** The run's directories, as the config made them. */
function runDirs(): PeersDirs {
  return peersDirs(process.env, NOTIFICATIONS_RUN_ROOT).dirs;
}

/** Whether the Machine Manager is told of changes, from now on. */
export function tellManagerOfChanges(on: boolean): void {
  writeAttentionChangesConfig(runDirs().home, on);
}

function openDatabase(): Database.Database {
  const file = path.join(runDirs().agentFarm, 'global.db');
  if (!fs.existsSync(file)) throw new Error(`The suite's Tower has no database at ${file}`);
  return new Database(file, { timeout: 5_000 });
}

/** No notification was ever sent, and no browser is on. */
export function forgetNotifications(): void {
  const db = openDatabase();
  try {
    db.exec('DELETE FROM notification_shows; DELETE FROM notifications; DELETE FROM notification_targets;');
  } finally {
    db.close();
  }
}

/** The person's notification rules, as the Machine Manager writes them in its directory; null removes them. */
export function writeRules(rules: string | null): void {
  const file = path.join(managerHome(runDirs()), NOTIFICATION_RULES_FILE);
  if (rules === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, rules);
}

/** Whether Tower has compared `workspacePath`'s Attention list once, so what changes from now on is told as it happens. */
export function comparedOnce(workspacePath: string): boolean {
  const db = openDatabase();
  try {
    return db.prepare("SELECT 1 FROM attention_seen WHERE workspace_path = ? AND kind = 'workspace'").get(workspacePath) !== undefined;
  } finally {
    db.close();
  }
}

/** When Tower found this change, from its own comparison clock (rather than the browser's observation). */
export function attentionChangeAt(workspacePath: string, itemId: string, what: 'appeared' | 'cleared'): number | undefined {
  const db = openDatabase();
  try {
    return db
      .prepare<[string, string, string], { at: number }>(
        'SELECT at FROM attention_changes WHERE workspace_path = ? AND item_id = ? AND what = ? ORDER BY id DESC LIMIT 1',
      )
      .get(workspacePath, itemId, what)?.at;
  } finally {
    db.close();
  }
}

/** Any delivered mail can occupy the stand-in's prompt, including a direct Track notice. */
export function lastManagerDelivery(): string | undefined {
  const db = openDatabase();
  try {
    return db.prepare<[string], { id: string }>(
      "SELECT id FROM mailbox WHERE workspace_path IS NULL AND to_agent = ? AND status = 'delivered' ORDER BY resolved_at DESC, rowid DESC LIMIT 1",
    ).get(MACHINE_MANAGER_ADDRESS)?.id;
  } finally {
    db.close();
  }
}

/** A message of changes for the Machine Manager, in whatever state: its text, when it was made, and when settled. */
export interface ChangeMessage {
  text: string;
  status: string;
  createdAt: number;
  resolvedAt: number | null;
}

/** Every message of changes for the Machine Manager, held, delivered or replaced, oldest first. */
export function changeMessages(): ChangeMessage[] {
  const db = openDatabase();
  try {
    return db
      .prepare<[], ChangeMessage>("SELECT formatted_message AS text, status, created_at AS createdAt, resolved_at AS resolvedAt FROM mailbox WHERE from_agent = 'af-attention' ORDER BY rowid")
      .all();
  } finally {
    db.close();
  }
}

/** `tell.ts`'s ATTENTION_MESSAGE_SPACING_MS: with none held, Tower writes a message of changes no sooner after the last delivered. */
const MESSAGE_SPACING_MS = 60_000;

/**
 * When Tower could first write the message, written at `writtenAt`, about a change made at `madeAt`: at the change,
 * or a minute after the last message of changes delivered before this one was written, if that is later. Such a
 * delivery may come before the change or after it, while Tower waits to gather; either spaces the message.
 */
export function mayWriteFrom(madeAt: number, writtenAt: number): { from: number; spacedBy: number | null } {
  const deliveries = changeMessages().flatMap((m) => (m.status === 'delivered' && m.resolvedAt !== null && m.resolvedAt <= writtenAt ? [m.resolvedAt] : []));
  const last = deliveries.length > 0 ? Math.max(...deliveries) : null;
  return last !== null && last + MESSAGE_SPACING_MS > madeAt ? { from: last + MESSAGE_SPACING_MS, spacedBy: last } : { from: madeAt, spacedBy: null };
}

/**
 * What a test that waited in vain for a message to the Machine Manager needs to say why: its terminal, every
 * message of changes with its state and the gate's reason, the changes untold, and the stand-in's runs.
 */
export function managerMailReport(): string {
  const db = openDatabase();
  try {
    const mail = db.prepare<[], Record<string, unknown>>(
      "SELECT id, terminal_id, status, reason, detail, created_at, updated_at, substr(body, 1, 400) AS body FROM mailbox WHERE from_agent = 'af-attention' ORDER BY rowid",
    ).all();
    const untold = db.prepare<[], Record<string, unknown>>(
      'SELECT id, at, workspace_path, kind, item_id, what, detail, message_id FROM attention_changes WHERE told_at IS NULL ORDER BY id',
    ).all();
    const terminals = db.prepare<[], Record<string, unknown>>("SELECT * FROM terminal_sessions WHERE type = 'machine-manager'").all();
    const runs = path.join(managerHome(runDirs()), 'stub-runs.jsonl');
    return JSON.stringify({
      now: Date.now(),
      terminals,
      mail,
      untold,
      runs: fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n').slice(-5) : 'none',
      command: fs.existsSync(path.join(managerHome(runDirs()), 'stub-command')) ? 'not taken' : 'taken',
    }, null, 1);
  } finally {
    db.close();
  }
}

/** Ask the stand-in Machine Manager to draw its ready prompt again, so the gate sees it clear for the next message. */
export async function clearManagerPrompt(): Promise<void> {
  await commandManager('screen:ready');
}

/** What the built `afx` printed, run with `args` in the Machine Manager's terminal. */
export interface ManagerAfxRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run the built `afx` with `args` in the Machine Manager's terminal, as it would, and wait for what it printed. */
export async function afxInManager(args: string[], timeoutMs = 30_000): Promise<ManagerAfxRun> {
  const result = path.join(managerHome(runDirs()), 'stub-afx.json');
  fs.rmSync(result, { force: true });
  await commandManager(`afx:${JSON.stringify(args)}`);
  await until(() => fs.existsSync(result), timeoutMs, `afx ${args.join(' ')} to finish in the Machine Manager's terminal`);
  return JSON.parse(fs.readFileSync(result, 'utf8')) as ManagerAfxRun;
}

/** Give the stand-in one command, once it has taken the one before: it reads its file every 100 ms. */
async function commandManager(command: string): Promise<void> {
  const file = path.join(managerHome(runDirs()), 'stub-command');
  await until(() => !fs.existsSync(file), 5_000, 'the Machine Manager to take its last command');
  fs.writeFileSync(file, command);
}

async function until(done: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > end) throw new Error(`Waited ${timeoutMs} ms for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
