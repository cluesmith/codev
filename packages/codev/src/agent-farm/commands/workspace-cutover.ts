/**
 * `afx workspace cutover [workspace] [--yes]` (Spec 2104 C6, owner's ruling L1): declare, on the
 * copy's machine, that an imported workspace is the live one.
 *
 * The original stays live while the copy rehearses. Cutover is the person's word that the copy
 * now takes over: Tower sets `cutover_at` (so the copy label clears and its cron tasks fire) and
 * queues a message to each of the workspace's architects. Codev never touches the original: no
 * request goes to any other Tower, and this command prints the command the person runs there.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CUTOVER_ROUTE,
  formatSourceTower,
  type AddressBookResponse,
  type AddressBookWorkspace,
  type CutoverRequest,
  type CutoverResponse,
  type CutoverStartup,
  type HeldStart,
  type SourceTower,
} from '@cluesmith/codev-types';
import { hostPlatform } from '../../lib/platform.js';
import { notSupportedOnWindows } from '../lib/workspace-import/not-on-windows.js';
import { expandHomePath } from '../../lib/host-paths.js';
import { TowerClient } from '../lib/tower-client.js';
import { askOnTerminal, isInteractiveTerminal } from '../lib/terminal-question.js';
import { printable } from '../lib/unprintable.js';
import { olderTowerError } from '../utils/older-tower.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { isWithin } from '../lib/workspace-removal-contract.js';

export interface WorkspaceCutoverOptions {
  /** A path or a name as `afx workspace list` prints it; default the workspace holding the working directory. */
  workspace?: string;
  /** Skip the question; required off a terminal. */
  yes?: boolean;
  /** The Tower to ask (default: `CODEV_TOWER_PORT`, else 4100). */
  port?: number;
}

export interface WorkspaceCutoverDeps {
  cwd?: string;
  homeDir?: string;
  /** Whether a person can answer the question: stdin and stdout are both terminals. */
  interactive?: boolean;
  /** Asks the question and returns the answer as typed. */
  ask?: (question: string) => Promise<string>;
  /** Tower's address book: every workspace it knows, with its path, name and copy state. */
  addressBook?: () => Promise<AddressBookResponse>;
  cutover?: (request: CutoverRequest) => Promise<CutoverResponse>;
  /** This side's architects Tower holds at the sign-in gate (Spec 2104 S1); null when it does not say. */
  heldForSignIn?: (workspacePath: string) => Promise<HeldStart[] | null>;
  print?: (line: string) => void;
}

export type WorkspaceCutoverResult =
  | { outcome: 'cut-over'; workspacePath: string; cutoverAt: string; messagesQueued: number; startup: CutoverStartup | null }
  | { outcome: 'declined'; workspacePath: string };

/**
 * When a cut-over workspace's scheduled cron tasks first run (architect's request, 2026-12-08):
 * Tower's scheduler checks every 60 seconds on a cycle that began when Tower started.
 */
export const SCHEDULE_TIMING_LINE =
  'Its scheduled cron tasks first run at their next matching minute: Tower checks once a minute, '
  + 'on a cycle counted from when Tower started, so the first check comes within a minute.';

/**
 * How many `@startup` cron tasks the cutover started (architect's ruling, 2026-12-08: each runs
 * once at cutover, as at a Tower start), or why none were. An answer without it is from a Tower
 * older than the ruling, and is said so, never read as none.
 */
export function startupLine(startup: CutoverStartup | undefined): string {
  if (startup === undefined) {
    return 'Tower did not say whether it started the @startup cron tasks (it is older than this command); they run when Tower next starts.';
  }
  if ('notStarted' in startup) return `Its @startup cron tasks were not started at cutover (${printable(startup.notStarted)}); they run when Tower next starts.`;
  const n = startup.started.length;
  if (n === 0) return '@startup cron tasks started at cutover: 0 (it has none).';
  return `@startup cron tasks started at cutover, once each, as at a Tower start: ${n} (${startup.started.map((name) => printable(name)).join(', ')}).`;
}

/** What the cutover queued for the workspace's architects: one message each (C6). */
export function architectMessagesLine(messagesQueued: number): string {
  if (messagesQueued === 0) return 'It has no architects to tell.';
  const who = messagesQueued === 1 ? 'Its architect has' : `Each of its ${messagesQueued} architects has`;
  return `${who} a message saying so, delivered at its next clear prompt.`;
}

/**
 * Who is live until the original is stopped (Issue #2147): both sides' architects, except those
 * Tower holds here until their harness is signed in. `held` null: Tower did not say (an older
 * Tower, which has no sign-in gate, or no answer), so the line is as before.
 */
export function liveArchitectsLines(held: readonly HeldStart[] | null): string[] {
  if (held === null || held.length === 0) return ["Until then, both sides' architects are live."];
  return [
    "Until then, the original's architects are live. Here, Tower holds these until their harness is signed in:",
    ...held.map((h) => `  Architect '${printable(h.agent)}': ${h.words}.`),
  ];
}

const LIST_COMMAND = 'afx workspace list';

// ============================================================================
// Tower
// ============================================================================

function towerAddressBook(port?: number): () => Promise<AddressBookResponse> {
  return async () => {
    const answer = await new TowerClient({ port }).getAddressBook();
    if (answer.ok) return answer.result;
    if (answer.unknownRoute) throw new Error(olderTowerError('has no address book'));
    if (answer.unanswered) throw new Error(`Tower did not answer (${answer.error}). Start it with \`afx workspace start\`, then cut over again.`);
    throw new Error(`Tower could not list its workspaces: ${answer.error}`);
  };
}

function towerHeldForSignIn(port?: number): (workspacePath: string) => Promise<HeldStart[] | null> {
  return async (workspacePath) => {
    try {
      return (await new TowerClient({ port }).getWorkspaceStatus(workspacePath))?.heldForSignIn ?? null;
    } catch {
      return null;
    }
  };
}

function towerCutover(port?: number): (request: CutoverRequest) => Promise<CutoverResponse> {
  return async (request) => {
    const result = await new TowerClient({ port }).request<CutoverResponse>(CUTOVER_ROUTE, {
      method: 'POST',
      body: JSON.stringify(request),
    });
    if (result.ok && result.data !== undefined) return result.data;
    const body = result.errorBody as CutoverResponse | undefined;
    if (body !== undefined && body.ok === false && typeof body.message === 'string') return body;
    if (result.status === 404) {
      throw new Error('Tower has no cutover route: it runs an older Codev. Restart Tower with this Codev, then cut over again.');
    }
    // No answer may still mean the cutover was recorded, so the person is told to look.
    throw new Error(`Tower did not answer the cutover (${result.error ?? result.status}). Run \`${LIST_COMMAND}\` to see whether it is still labelled a copy.`);
  };
}

// ============================================================================
// Which workspace
// ============================================================================

function realpathOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function samePath(a: string, b: string): boolean {
  return workspaceKey(path.resolve(a)) === workspaceKey(path.resolve(b));
}

/** The workspace Tower lists at `p`, as written or by its real path. */
function listedAt(p: string, workspaces: readonly AddressBookWorkspace[]): AddressBookWorkspace | null {
  return workspaces.find((w) => samePath(w.path, p))
    ?? workspaces.find((w) => samePath(w.path, realpathOr(p)))
    ?? null;
}

/**
 * The workspace `written` names: a path, a name as `afx workspace list` prints it, or, omitted,
 * the innermost workspace holding `cwd`. A name that is also, from `cwd`, the path of another
 * directory is refused as ambiguous, as export and removal refuse it.
 */
export function resolveCutoverWorkspace(
  written: string | undefined,
  cwd: string,
  homeDir: string,
  workspaces: readonly AddressBookWorkspace[],
): AddressBookWorkspace {
  if (written === undefined) {
    const here = realpathOr(cwd);
    const holders = workspaces
      .filter((w) => isWithin(workspaceKey(w.path), workspaceKey(cwd)) || isWithin(workspaceKey(w.path), workspaceKey(here)))
      .sort((a, b) => b.path.length - a.path.length);
    if (holders.length === 0) {
      throw new Error(`${cwd} is not inside a workspace this Tower knows. Name one: afx workspace cutover <workspace>. See: ${LIST_COMMAND}`);
    }
    return holders[0];
  }

  const asPath = path.resolve(cwd, expandHomePath(written, homeDir));
  const unknown = new Error(`${written} is not a workspace this Tower knows. See: ${LIST_COMMAND}`);
  if (path.isAbsolute(written) || /[\\/]/.test(written) || written.startsWith('~')) {
    const listed = listedAt(asPath, workspaces);
    if (listed === null) throw unknown;
    return listed;
  }

  const named = workspaces.filter((w) => w.addressName === written);
  if (named.length > 1) {
    throw new Error(`"${written}" names ${named.length} workspaces: ${named.map((w) => w.path).join(', ')}. Pass the full path of the one you mean.`);
  }
  if (named.length === 1) {
    if (!fs.existsSync(asPath) || samePath(realpathOr(asPath), realpathOr(named[0].path))) return named[0];
    throw new Error(
      `"${written}" is ambiguous: it is the name of the workspace ${named[0].path} (see \`${LIST_COMMAND}\`), `
      + `and from this directory it is also the path ${asPath}. Pass the full path of the one you mean.`,
    );
  }
  const listed = listedAt(asPath, workspaces);
  if (listed === null) throw unknown;
  return listed;
}

// ============================================================================
// The command
// ============================================================================

/** The question asked on a terminal (C6), defaulting to No. */
export function cutoverQuestion(workspacePath: string, source: SourceTower): string {
  return `This makes ${workspacePath} on this Tower the live one. Codev does not stop the original on ${formatSourceTower(source)}; `
    + 'stop it there yourself. Continue? [y/N] ';
}

/** `afx workspace cutover`. Throws, naming the reason, on every refusal; nothing changes then. */
export async function workspaceCutover(
  options: WorkspaceCutoverOptions,
  deps: WorkspaceCutoverDeps = {},
): Promise<WorkspaceCutoverResult> {
  const print = deps.print ?? ((line: string) => console.log(line));
  if (hostPlatform() === 'win32') throw new Error(notSupportedOnWindows('afx workspace cutover'));

  const book = await (deps.addressBook ?? towerAddressBook(options.port))();
  const workspace = resolveCutoverWorkspace(options.workspace, deps.cwd ?? process.cwd(), deps.homeDir ?? os.homedir(), book.workspaces);
  const shown = printable(workspace.path);
  if (workspace.copyOf === undefined) {
    throw new Error(`Tower did not say whether ${shown} is a copy: it runs an older Codev. Restart Tower with this Codev, then cut over again.`);
  }
  if (workspace.copyOf === null) {
    throw new Error(`${shown} is not a copy on this Tower: it did not come by afx workspace import, or it was already cut over. There is nothing to cut over.`);
  }
  const source = workspace.copyOf;

  if (options.yes !== true) {
    const interactive = deps.interactive ?? isInteractiveTerminal();
    if (!interactive) {
      throw new Error(
        `Cutover makes ${shown} the live workspace, and Codev does not stop the original on ${printable(formatSourceTower(source))}. `
        + 'Off a terminal it needs --yes: afx workspace cutover --yes. Nothing changed.',
      );
    }
    const answer = await (deps.ask ?? askOnTerminal)(printable(cutoverQuestion(workspace.path, source)));
    if (!/^y(es)?$/i.test(answer.trim())) {
      print('Not cut over: nothing changed. It stays a copy, and its cron tasks stay held.');
      return { outcome: 'declined', workspacePath: workspace.path };
    }
  }

  const answer = await (deps.cutover ?? towerCutover(options.port))({ workspacePath: workspace.path });
  if (!answer.ok) throw new Error(`Tower refused the cutover: ${printable(answer.message)}`);

  const tower = printable(formatSourceTower(answer.source));
  print(`${shown} is now the live workspace on this Tower (cut over at ${answer.cutoverAt}). It is no longer labelled a copy.`);
  print(startupLine(answer.startup));
  print(SCHEDULE_TIMING_LINE);
  print(architectMessagesLine(answer.messagesQueued));
  print(`Codev did not stop the original on ${tower}. On that machine, stop it: run \`afx workspace stop\` from ${shown}.`);
  for (const line of liveArchitectsLines(await (deps.heldForSignIn ?? towerHeldForSignIn(options.port))(answer.workspacePath))) print(line);
  return {
    outcome: 'cut-over', workspacePath: answer.workspacePath, cutoverAt: answer.cutoverAt, messagesQueued: answer.messagesQueued,
    startup: answer.startup ?? null,
  };
}
