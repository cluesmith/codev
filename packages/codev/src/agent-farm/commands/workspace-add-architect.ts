/**
 * `afx workspace add-architect [--name <name>]` (Spec 755)
 *
 * Registers an additional named architect terminal in an active workspace.
 *
 * Without `--name`, Tower auto-assigns the next available `architect-<N>`
 * (smallest unused integer ≥ 2). With `--name <name>`, the name is validated
 * client-side first (cheap roundtrip avoidance) and then the request is
 * dispatched to Tower, which re-validates and rejects collisions.
 *
 * Spec 2178: `--profile <name>`, or a one-off `--cmd` with `--harness`, chooses what it runs. The
 * CLI first confirms the running Tower supports profiles (R11); Tower checks the choice (R3, R4)
 * before anything is created, and records it with the architect.
 *
 * Existing `afx architect` (local Claude session, no Tower) is intentionally
 * unchanged — its no-Tower contract is preserved.
 */

import { getConfig } from '../utils/index.js';
import { logger } from '../utils/logger.js';
import { getTowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { validateArchitectName } from '../utils/architect-name.js';
import { profileStartRefusal } from '../utils/architect-launch-flags.js';
import type { LaunchChoiceRequest } from '@cluesmith/codev-types';

export interface WorkspaceAddArchitectOptions {
  name?: string;
  /** Spec 2178 (R2): what to start it on (`--profile`, or `--cmd` with `--harness`). */
  launch?: LaunchChoiceRequest;
}

export async function workspaceAddArchitect(
  options: WorkspaceAddArchitectOptions = {},
): Promise<void> {
  const config = getConfig();
  const workspacePath = config.workspaceRoot;

  // Client-side validation. Tower re-validates, but failing fast here
  // gives a tighter error path when the user typos a name.
  //
  // Note: we distinguish "no --name supplied" (undefined) from "--name with
  // empty/whitespace value" (rejected explicitly). The former auto-numbers;
  // the latter is a user error and must not silently auto-number.
  if (options.name !== undefined) {
    const trimmed = options.name.trim();
    if (trimmed === '') {
      logger.error('Architect name cannot be empty. Omit --name to auto-number, or supply a valid name.');
      process.exit(1);
    }
    const err = validateArchitectName(trimmed);
    if (err) {
      logger.error(err);
      process.exit(1);
    }
    // Pass the trimmed value through to the Tower client.
    options.name = trimmed;
  }

  const client = getTowerClient();
  const tower = await checkTower(client, { startCommand: 'afx workspace start' });
  if (tower.state !== 'running') {
    logger.error(tower.message);
    process.exit(1);
  }

  // Spec 2178 (R11): a Tower from before profiles would ignore the choice and start the default.
  if (options.launch) {
    const refusal = await profileStartRefusal(client);
    if (refusal) {
      logger.error(refusal);
      process.exit(1);
    }
  }

  const result = await client.addArchitect(workspacePath, options.name, options.launch);

  if (!result.ok) {
    logger.error(result.error ?? 'Failed to add architect.');
    process.exit(1);
  }

  // Spec 2104 (S1): not started because its harness reports signed out; Tower starts it later.
  if (result.held) {
    logger.warn(`Architect '${result.name}' not started: ${result.held.words}.`);
    // Spec 2178: a chosen launch is on record, so a workspace start finds it; without one, nothing is.
    logger.info(`Tower keeps it waiting while it runs; after a Tower restart, ${options.launch ? 'run `afx workspace start`' : 'add it again'}.`);
    if (result.launchNotice) logger.info(result.launchNotice);
    return;
  }
  logger.success(`Started architect '${result.name}' (terminal ${result.terminalId}).`);
  // Spec 2178: no record before (R6), or on another harness than it last ran, so a fresh conversation (R5).
  if (result.launchNotice) logger.info(result.launchNotice);
  // Issue #2083: Tower cannot identify this architect's app, so its mail will be held.
  if (result.mailNotice) logger.warn(result.mailNotice);
  // Spec 2104 (S1): started without a sign-in check, its command naming no harness Codev knows.
  if (result.signInNotChecked) logger.info(`Architect '${result.name}': ${result.signInNotChecked.words}.`);
}
