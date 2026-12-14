/**
 * `afx manager start|stop|restart|status [--json]|attach` (Spec 2041): a person's controls for
 * the Machine Manager, the machine-scope agent Tower runs. Every command asks Tower, which
 * serialises the controls and keeps them idempotent; each fails (non-zero exit, with the
 * reason) when Tower cannot be asked, and a start or restart fails when it does not leave a
 * Machine Manager live.
 */

import type { MachineManagerAction, MachineManagerState, MachineManagerStateName } from '@cluesmith/codev-types';
import { formatAge } from '@cluesmith/codev-sdk/builder-helpers';
import chalk from 'chalk';
import { getTowerClient } from '../lib/tower-client.js';
import { logger } from '../utils/logger.js';
import { getGlobalDb } from '../db/index.js';
import { attachTargetForSession, attachTerminal, attachViewerId, releaseThroughTower, resizeThroughTower, type AttachableSessionRow } from './attach.js';

export interface ManagerOptions {
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

export interface ManagerControlOptions extends ManagerOptions {
  /** Issue #2252: a start or restart in a new conversation (`--new-conversation`). */
  newConversation?: boolean;
}

/** The states in which the Machine Manager has a terminal. */
const LIVE_STATES: ReadonlySet<MachineManagerStateName> = new Set(['starting', 'running', 'not-ready']);

/** Whether the Machine Manager has a terminal in this state. */
export function isLiveState(state: MachineManagerStateName): boolean {
  return LIVE_STATES.has(state);
}

/**
 * One line for a person: the state, then its harness and, for a live harness whose screen
 * Tower cannot read, that its readiness is not known. `running (claude)`,
 * `running (opencode; readiness not known)`, `not ready (claude)`, `not signed in (claude)`, `off`.
 * A harness or a readiness that is absent (a `machine` read of another Tower carries neither, Spec
 * 2125) is not said.
 */
export function describeMachineManagerState(
  mm: Pick<MachineManagerState, 'state'> & Partial<Pick<MachineManagerState, 'harness' | 'readinessKnown'>>,
): string {
  const name = mm.state === 'not-ready' ? 'not ready' : mm.state === 'not-signed-in' ? 'not signed in' : mm.state;
  const notes: string[] = [];
  if (mm.harness) notes.push(mm.harness);
  if (isLiveState(mm.state) && mm.readinessKnown === false) notes.push('readiness not known');
  return notes.length > 0 ? `${name} (${notes.join('; ')})` : name;
}

/** The state, coloured for a terminal: green running, yellow while it needs a look, red failed. */
function colouredState(mm: MachineManagerState): string {
  const text = describeMachineManagerState(mm);
  if (mm.state === 'running') return chalk.green(text);
  if (mm.state === 'failed') return chalk.red(text);
  if (mm.state === 'not-ready' || mm.state === 'not-signed-in' || mm.state === 'starting') return chalk.yellow(text);
  return chalk.gray(text);
}

/**
 * The Machine Manager as `afx status` shows it, under the Tower: its state and, when it has one,
 * its reason (for *not ready*, the reason carries the remedy, `afx manager attach`).
 */
export function renderMachineManagerUnderTower(mm: MachineManagerState): void {
  logger.kv('  Machine Manager', colouredState(mm));
  if (mm.reason) logger.info(`    ${mm.reason}`);
  // Spec 2104 S1: started without a sign-in check, its command naming no harness Codev knows.
  if (mm.signInNotChecked) logger.info(`    ${mm.signInNotChecked}`);
}

/** Why Tower could not be asked, worded for a person. */
function towerFailure(result: { error: string; unknownRoute?: true; unanswered?: true }): Error {
  if (result.unknownRoute) {
    return new Error(
      'this Tower is older: its Codev has no /api/machine-manager (4.0.0 named it /api/site-manager; ' +
        'earlier versions have no Machine Manager). Update it, then restart Tower',
    );
  }
  if (result.unanswered) {
    return new Error(`Tower did not answer (${result.error}); is it running? Start it with \`afx tower start\``);
  }
  return new Error(`Tower refused: ${result.error}`);
}

async function readState(options: ManagerOptions): Promise<MachineManagerState> {
  const result = await getTowerClient(options.port).getMachineManager();
  if (!result.ok) throw towerFailure(result);
  return result.machineManager;
}

/** `afx manager status [--json]`. */
export async function managerStatus(options: ManagerOptions & { json?: boolean } = {}): Promise<void> {
  const mm = await readState(options);
  if (options.json) {
    console.log(JSON.stringify(mm, null, 2));
    return;
  }
  logger.kv('Machine Manager', colouredState(mm));
  logger.kv('  Address', mm.address);
  const age = formatAge(mm.since);
  logger.kv('  Since', age === null ? mm.since : `${mm.since} (${age === 'just now' ? age : `${age} ago`})`);
  if (mm.terminalId) logger.kv('  Terminal', mm.terminalId);
  if (mm.reason) logger.kv('  Reason', mm.reason);
  if (mm.signInNotChecked) logger.kv('  Sign-in', mm.signInNotChecked);
}

/**
 * `afx manager start|stop|restart`. Each succeeds with nothing to do (start on a live Machine
 * Manager, stop on one that is not), saying so. A start or restart that does not leave it live
 * fails with its state and reason.
 */
export async function managerControl(action: MachineManagerAction, options: ManagerControlOptions = {}): Promise<void> {
  const newConversation = options.newConversation === true && action !== 'stop';
  const result = await getTowerClient(options.port).machineManagerAction(action, newConversation ? { newConversation } : {});
  if (!result.ok) throw towerFailure(result);
  const { changed, machineManager: mm } = result.result;
  const live = isLiveState(mm.state);
  const described = describeMachineManagerState(mm);

  if (action === 'stop') {
    if (changed) logger.success(`Machine Manager stopped`);
    else logger.info(`Machine Manager was not running: ${described}${mm.reason ? `: ${mm.reason}` : ''}`);
    return;
  }
  if (!live) {
    const verb = action === 'restart' ? 'restart' : 'start';
    throw new Error(`Machine Manager did not ${verb}: ${described}${mm.reason ? `: ${mm.reason}` : ''}`);
  }
  if (!changed) {
    logger.info(`Machine Manager is already live: ${described}`);
    // A live one keeps its conversation: only a restart starts it in a new one.
    if (newConversation) logger.info('  It keeps its conversation; `afx manager restart --new-conversation` starts it in a new one');
    return;
  }
  logger.success(`Machine Manager ${action === 'restart' ? 'restarted' : 'started'}${newConversation ? ' in a new conversation' : ''}: ${described}`);
  // Why its readiness cannot be read, whatever the cause; when its mail will be held, this carries
  // the line that says so and names the setting (Issue #2083).
  if (!mm.readinessKnown && mm.reason) logger.warn(`  ${mm.reason}`);
  if (mm.state === 'starting') {
    logger.info(`  If it stops at a folder-trust or sign-in prompt, answer it with \`afx manager attach\``);
  }
}

/** The machine-scope row of the Machine Manager's terminal, as attach reads it. */
function machineManagerSessionRow(terminalId: string): AttachableSessionRow | undefined {
  return getGlobalDb().prepare(`
    SELECT shellper_socket, shellper_pid, shellper_session_id, shellper_secret FROM terminal_sessions
    WHERE id = ? AND workspace_path IS NULL AND type = 'machine-manager'
  `).get(terminalId) as AttachableSessionRow | undefined;
}

/**
 * The Machine Manager's recorded session, read without Tower: its shellper outlives Tower, as every
 * agent's does. More than one is a state only Tower can reconcile, so it is refused. Asked for by
 * type: a machine shell's row has no workspace either (Spec 2225).
 */
export function recordedMachineManagerSession(): { terminalId: string; row: AttachableSessionRow } {
  const rows = getGlobalDb().prepare(`
    SELECT id, shellper_socket, shellper_pid, shellper_session_id, shellper_secret FROM terminal_sessions
    WHERE workspace_path IS NULL AND type = 'machine-manager'
  `).all() as Array<AttachableSessionRow & { id: string }>;
  if (rows.length === 0) {
    throw new Error('Tower is not running and no Machine Manager session is recorded; start Tower with `afx tower start`');
  }
  if (rows.length > 1) {
    throw new Error(`Tower is not running and ${rows.length} Machine Manager sessions are recorded; start Tower with \`afx tower start\` to reconcile them`);
  }
  const [{ id, ...row }] = rows;
  return { terminalId: id, row };
}

/**
 * `afx manager attach`: this terminal becomes a client of the Machine Manager's terminal, as
 * `afx attach` is of a builder's. Detaching (Ctrl-\) leaves it running. Its resizes go through
 * Tower, so Tower's reading of the screen follows this terminal's size, and it holds that size
 * while attached (Spec 2202). With Tower not running it attaches to the recorded session
 * directly, as `afx attach` does, and says so.
 */
export async function managerAttach(options: ManagerOptions = {}): Promise<void> {
  const client = getTowerClient(options.port);
  const result = await client.getMachineManager();
  let terminalId: string;
  let row: AttachableSessionRow | undefined;
  if (result.ok) {
    const mm = result.machineManager;
    if (!mm.terminalId) {
      throw new Error(
        `the Machine Manager has no terminal: it is ${describeMachineManagerState(mm)}${mm.reason ? ` (${mm.reason})` : ''}; ` +
        'start it with `afx manager start`',
      );
    }
    terminalId = mm.terminalId;
    row = machineManagerSessionRow(terminalId);
  } else if (result.notRunning) {
    ({ terminalId, row } = recordedMachineManagerSession());
    logger.warn("Tower is not running, so this terminal attaches to the Machine Manager's recorded session directly");
  } else {
    throw towerFailure(result);
  }
  const target = attachTargetForSession(row);
  if (!target) {
    throw new Error(`no shellper endpoint is recorded for the Machine Manager's terminal ${terminalId}`);
  }
  // It holds the terminal's size while attached, and lets go of it when it detaches (Spec 2202).
  const viewer = attachViewerId();
  await attachTerminal(target.endpoint, target.auth, {
    resize: resizeThroughTower(client, terminalId, viewer),
    release: releaseThroughTower(client, terminalId, viewer),
  });
}
