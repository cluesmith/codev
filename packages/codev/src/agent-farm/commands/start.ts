/**
 * Start command - activates a workspace via Tower
 *
 * Phase 3 (Spec 0090): Uses tower API for workspace activation.
 * Tower is the single daemon that manages all workspaces.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatCopyNotice, type HeldStart, type SignInNotChecked } from '@cluesmith/codev-types';
import type { StartOptions } from '../types.js';
import { getConfig } from '../utils/index.js';
import { logger, fatal } from '../utils/logger.js';
import { openBrowser } from '../utils/shell.js';
import { getTowerClient, type TowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { runTrustOffer } from '../lib/claude-trust.js';
import { askOnTerminal, isInteractiveTerminal } from '../lib/terminal-question.js';
import { towerStart } from './tower.js';
import { towerAnswerTrustCall, trustAnswerRecorder, type AnswerTrustCall } from '../lib/workspace-import/trust-answer.js';
import { printable } from '../lib/unprintable.js';
import { profileStartRefusal } from '../utils/architect-launch-flags.js';

/** What `start` uses of the Tower client. */
export type StartTowerClient = Pick<TowerClient, 'towerPort' | 'probeHealth' | 'activateWorkspace' | 'getWorkspaceUrl' | 'getLiveness'>;

/** Seams; production passes nothing and gets the real ones. */
export interface StartDeps {
  client?: StartTowerClient;
  /** The home directory holding Claude Code's `.claude.json`, for the trust offer (Spec 2104 F2). */
  homeDir?: string;
  /** Whether a person can answer the trust offer: stdin and stdout are both terminals. */
  interactive?: boolean;
  ask?: (question: string) => Promise<string>;
  /** Records the answer to the trust offer; Tower's import route by default. */
  answerTrust?: AnswerTrustCall;
}

/**
 * Spec 2104 (S1–S2, #2102): what `afx workspace start` says of the architects Tower held back
 * because their harness reports signed out: one line each, with the sign-in command, then that
 * Tower keeps them waiting only while it runs.
 */
export function heldStartLines(held: readonly HeldStart[]): string[] {
  if (held.length === 0) return [];
  return [
    ...held.map((h) => `Architect '${printable(h.agent)}' not started: ${h.words}.`),
    'Tower keeps them waiting while it runs; after a Tower restart, run `afx workspace start` again.',
  ];
}

/**
 * Spec 2104 S1: one line per architect started without a sign-in check, because its command names
 * no harness Codev knows; the words name the setting that tells Tower its harness.
 */
export function signInNotCheckedLines(notChecked: readonly SignInNotChecked[]): string[] {
  return notChecked.map((n) => `Architect '${printable(n.agent)}': ${n.words}.`);
}

/** A folder's top-level entries: when each last changed, and whether it is a directory. */
export type TopLevelEntries = Map<string, { mtimeMs: number; dir: boolean }>;

/** `dir`'s top-level entries, or null when it cannot be read. */
export function topLevelEntries(dir: string): TopLevelEntries | null {
  try {
    const entries: TopLevelEntries = new Map();
    for (const name of fs.readdirSync(dir)) {
      const stat = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
      if (stat) entries.set(name, { mtimeMs: stat.mtimeMs, dir: stat.isDirectory() });
    }
    return entries;
  } catch {
    return null;
  }
}

/**
 * Issue #2147: what `afx workspace start` says when Tower adopted a folder that was not a Codev
 * project. Adopt writes into the person's folder (`codev/`, `.codev/`, `CLAUDE.md`, `AGENTS.md`,
 * `.gitignore`…), so this names each top-level entry it added and each it changed, from the
 * folder as it was before activation and after, and how to undo it.
 */
export function adoptedLines(before: TopLevelEntries | null, after: TopLevelEntries | null): string[] {
  const lead = 'This folder was not a Codev project, so Tower adopted it';
  if (before === null || after === null) return [`${lead} (it wrote a codev/ directory into it).`];
  const shown = (name: string) => `${printable(name)}${after.get(name)?.dir ? '/' : ''}`;
  const added = [...after.keys()].filter((name) => !before.has(name)).sort().map(shown);
  const changed = [...after.keys()]
    .filter((name) => before.has(name) && before.get(name)?.mtimeMs !== after.get(name)?.mtimeMs)
    .sort()
    .map(shown);
  const lines = [`${lead} and wrote into it:`];
  if (added.length > 0) lines.push(`  added: ${added.join(', ')}`);
  if (changed.length > 0) lines.push(`  changed: ${changed.join(', ')}`);
  lines.push(
    'To undo: run `afx workspace stop` here, delete what was added and restore what was changed '
      + '(in a git repository, `git status` lists both).',
  );
  return lines;
}

/**
 * Start via tower API (Phase 3 - Spec 0090)
 *
 * This is the way to start workspaces:
 * 1. Ensure tower is running
 * 2. Call tower's activate API
 * 3. Open browser to tower URL
 */
export async function start(options: StartOptions = {}, deps: StartDeps = {}): Promise<void> {
  const config = getConfig();
  const workspacePath = config.workspaceRoot;

  logger.header('Starting Agent Farm');
  logger.kv('Workspace', workspacePath);

  // Create tower client
  const client = deps.client ?? getTowerClient();

  // Check if tower is running. Only a refused connection means "start one": a Tower that
  // accepted the connection but did not answer is left alone, never replaced (#1901).
  const tower = await checkTower(client);
  if (tower.state === 'unresponsive') {
    fatal(tower.message);
  }
  const towerRunning = tower.state === 'running';

  if (!towerRunning) {
    logger.info('Starting tower daemon...');
    // Spec 2041: the Tower this command asked for, which is this terminal's own when
    // CODEV_TOWER_PORT is set, never the default in its place.
    await towerStart({ port: client.towerPort.port, wait: true });

    // Give tower a moment to fully initialize
    await new Promise((r) => setTimeout(r, 500));
  }

  // Spec 2178 (R11): a Tower from before profiles would ignore the choice and start the default.
  if (options.mainLaunch) {
    const refusal = await profileStartRefusal(client);
    if (refusal) fatal(refusal);
  }

  // Activate workspace via tower API. Tower adopts a folder with no codev/ (Issue #2147): note
  // what is there first, so what adopt wrote can be named.
  const beforeAdopt = fs.existsSync(path.join(workspacePath, 'codev')) ? null : topLevelEntries(workspacePath);
  logger.info('Activating workspace...');
  const result = options.mainLaunch
    ? await client.activateWorkspace(workspacePath, { mainLaunch: options.mainLaunch })
    : await client.activateWorkspace(workspacePath);

  if (!result.ok) {
    fatal(`Failed to activate workspace: ${result.error}`);
  }

  if (result.adopted) {
    for (const line of adoptedLines(beforeAdopt, topLevelEntries(workspacePath))) logger.warn(line);
  }
  // Spec 2178: an architect started before profiles is now recorded on the default (R6); one moved to
  // another harness starts a fresh conversation, and main not on the current default says so (R5).
  for (const notice of result.launchNotices ?? []) logger.info(notice);
  // Issue #2083: an architect Tower cannot identify will have its mail held.
  for (const notice of result.mailNotices ?? []) logger.warn(notice);
  // Spec 2104 (C1): a copy says so; its cron tasks are held until cutover (C2).
  if (result.copyOf) {
    logger.warn(`This workspace is a ${printable(formatCopyNotice(result.copyOf))}. `
      + 'Its cron tasks are held. When it should be the live one, run `afx workspace cutover` here.');
  }
  // Spec 2104 (S1): architects not started because their harness reports signed out.
  const held = result.held ?? [];
  for (const line of heldStartLines(held)) logger.warn(line);
  // Spec 2104 (S1): architects started without a sign-in check (their command names no known harness).
  for (const line of signInNotCheckedLines(result.signInNotChecked ?? [])) logger.info(line);
  // Spec 2104 (F2): the deferred trust offer. Made only here, by this command in the person's
  // terminal: Tower's own activations (reconcile, the dashboard) never reach this code.
  if (result.pendingTrustOffer && result.pendingTrustOffer.length > 0) {
    await runTrustOffer({
      home: deps.homeDir ?? os.homedir(),
      paths: result.pendingTrustOffer,
      io: {
        interactive: deps.interactive ?? isInteractiveTerminal(),
        ask: deps.ask ?? askOnTerminal,
        print: (line) => console.log(printable(line)),
      },
      record: trustAnswerRecorder(deps.answerTrust ?? towerAnswerTrustCall(client.towerPort.port), workspacePath),
    });
  }

  // Get workspace URL from tower
  const workspaceUrl = client.getWorkspaceUrl(workspacePath);

  logger.blank();
  logger.success(held.length > 0 ? 'Workspace activated; its architects start once signed in.' : 'Agent Farm started!');
  logger.kv('Overview', workspaceUrl);

  // Open browser only if Tower wasn't already running (user already has it open)
  if (!options.noBrowser && !towerRunning) {
    await openBrowser(workspaceUrl);
  } else if (towerRunning) {
    logger.info('Tower already running — workspace visible in your browser.');
  }
}
