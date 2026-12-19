/**
 * `afx workspace import <archive> [--dry-run]` (Spec 2104, I1–I7): put an exported workspace
 * on this machine at the same absolute path, with its agents' Claude Code conversations, and
 * have Tower write its records. The workspace arrives as a copy until the person declares the
 * cutover.
 *
 * Order, so that nothing is written unless everything can be:
 *
 * 1. Refuse on Windows, and when Tower is not running (it writes the records).
 * 2. Open the archive once and validate every entry, the manifest and the checksums (I2);
 *    validate the rows (I2a, C8 applied here, so Tower gets rows that agree with the
 *    conversations), the source, the trust list (F2) and the conversation folder names.
 * 3. Check this machine (I3, I3a, I4, I6): the workspace path not where sign-ins and machine state
 *    live (the home directory, a dot-folder of it, Tower's state directory, by real path); nothing
 *    at the workspace path or any conversation folder,
 *    the parents creatable, enough free space for the computed total; then ask Tower, with
 *    `dryRun`, about the rows and the address name. Every refusal is reported at once.
 *    `--dry-run` stops here.
 * 4. Write: create missing parents, claim the workspace path (non-recursive mkdir), extract the
 *    workspace (and disown its default builders' launch records), claim each conversation folder (exclusive mkdir), extract the conversations,
 *    and only then post the rows (I5: files before rows).
 * 5. Report what it wrote and the next steps (I7). The trust offer (F2) is made here, once the
 *    import has succeeded, only on a terminal; otherwise it is kept for `afx workspace start`.
 *
 * A failure after the first claim removes exactly the folders this import claimed, deepest
 * first, and names anything it could not remove (I6).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatCopyLabel,
  formatSourceTower,
  IMPORT_RECORDS_ROUTE,
  type ImportRecordsRequest,
  type ImportRecordsResponse,
  type ImportRefusal,
  type ImportWritten,
  type WorkspaceRows,
} from '@cluesmith/codev-types';
import { installedClaudeVersion } from '../../lib/claude-cli.js';
import { CHECKED_HARNESSES, checkHarness, signInCommand, type CheckedHarness, type HarnessCheck } from '../../lib/harness-checks.js';
import { formatBytes } from '../../lib/migration-backup-audit.js';
import { hostPlatform, isWindows } from '../../lib/platform.js';
import { printable } from '../lib/unprintable.js';
import { predictFirstRunScreens, type FirstRunPrediction } from '../lib/claude-first-run.js';
import { runTrustOffer } from '../lib/claude-trust.js';
import { askOnTerminal, isInteractiveTerminal } from '../lib/terminal-question.js';
import { AGENT_FARM_DIR, TowerClient } from '../lib/tower-client.js';
import { describeTowerPort, resolveTowerPort } from '../lib/tower-port.js';
import { ArchiveRefusal } from '../lib/workspace-archive/entries.js';
import { ArchiveReader, type ValidatedArchive, type ValidatedEntry } from '../lib/workspace-archive/reader.js';
import { attentionCounts } from '../lib/workspace-export/attention.js';
import { conversationFolderContentRefusal, conversationsRoot } from '../lib/workspace-export/conversations.js';
import { architectHarnessOf, carriedLaunchRecord, harnessFromCommand } from '../lib/workspace-export/rows.js';
import { disownDefaultBuilderRecords } from '../lib/workspace-import/builder-records.js';
import { resumeCommandFor } from '../lib/workspace-import/builder-notices.js';
import { notSupportedOnWindows } from '../lib/workspace-import/not-on-windows.js';
import { importPathRefusals } from '../lib/workspace-import/protected-paths.js';
import { towerAnswerTrustCall, trustAnswerRecorder, type AnswerTrustCall } from '../lib/workspace-import/trust-answer.js';
import {
  carriedWorkspaceSessions,
  conversationFolderNameRefusal,
  knownPathsInArchive,
  sourceRefusal,
  transcriptSessionId,
  validateRows,
  validateTrustList,
  workspacePathRefusal,
  type RowAdjustment,
} from '../lib/workspace-import/validate.js';
import { getResolvedCommands } from '../utils/config.js';

export interface WorkspaceImportOptions {
  /** The archive `afx workspace export` wrote. */
  archive: string;
  /** Report every refusal and every item it would write; write nothing. */
  dryRun?: boolean;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

/**
 * Tower did not answer. `mayHaveArrived` is false only when the connection was refused, so the
 * request provably never reached Tower.
 */
export class TowerNoAnswerError extends Error {
  constructor(message: string, readonly mayHaveArrived: boolean) {
    super(message);
    this.name = 'TowerNoAnswerError';
  }
}

/** Tower's import route: its answer, refusals included. Throws `TowerNoAnswerError` when it gives none. */
export type ImportRecordsCall = (request: ImportRecordsRequest) => Promise<ImportRecordsResponse>;

/** The agent commands this machine's config gives the workspace, for the first-run prediction. */
export interface WorkspaceCommands {
  architect: string;
  builder: string;
}

/** Roots and seams; production passes nothing and gets the real ones. */
export interface WorkspaceImportDeps {
  cwd?: string;
  homeDir?: string;
  /** The Tower state directory (`AGENT_FARM_DIR`), where I3a forbids a workspace. */
  stateDir?: string;
  tower?: ImportRecordsCall;
  towerRunning?: () => Promise<boolean>;
  /** Free bytes on the filesystem holding `dir` (an existing folder). */
  freeBytes?: (dir: string) => number;
  checkHarness?: (name: CheckedHarness) => Promise<HarnessCheck>;
  /** The installed Claude Code's version, or null when it cannot be read. */
  claudeVersion?: () => string | null;
  /** The workspace's configured agent commands, read once its folder is in place. */
  workspaceCommands?: (workspacePath: string) => WorkspaceCommands;
  /** Whether a person can answer the trust offer: stdin and stdout are both terminals. */
  interactive?: boolean;
  /** Asks the trust offer's question and returns the answer as typed. */
  ask?: (question: string) => Promise<string>;
  /** Records the answer to the trust offer; Tower's import route by default. */
  answerTrust?: AnswerTrustCall;
  print?: (line: string) => void;
}

export type WorkspaceImportResult =
  | { outcome: 'dry-run'; workspacePath: string }
  | { outcome: 'imported'; workspacePath: string; conversationFolders: string[]; written: ImportWritten | null };

/**
 * Each line of `text` safe to print: entry names, manifest fields and paths come from the
 * archive, and printed raw an escape sequence could rewrite the terminal.
 */
function printableLines(text: string): string {
  return text.split('\n').map(printable).join('\n');
}

/** Import refused before anything was written; each reason names the item. */
export class ImportRefusedError extends Error {
  readonly refusals: readonly string[];

  constructor(readonly archive: string, refusals: readonly string[]) {
    const shown = refusals.map(printable);
    super(`Refused to import ${printable(archive)}; nothing was written:\n${shown.map((r) => `  - ${r}`).join('\n')}`);
    this.name = 'ImportRefusedError';
    this.refusals = shown;
  }
}

/** Import failed after it began writing; what it wrote was removed, except what `left` names. */
export class ImportFailedError extends Error {
  constructor(readonly reason: string, readonly removed: readonly string[], readonly left: readonly string[]) {
    const lines = [`Import failed: ${printableLines(reason)}`];
    if (removed.length > 0) lines.push(`Removed what this import wrote: ${removed.map(printable).join(', ')}`);
    if (left.length > 0) lines.push(...left.map((l) => `  Not removed: ${printable(l)}`));
    super(lines.join('\n'));
    this.name = 'ImportFailedError';
  }
}

const DRY_RUN_TIMEOUT_MS = 2 * 60_000;
/** Tower parses up to 72 MiB of rows and writes them in one transaction. */
const IMPORT_TIMEOUT_MS = 10 * 60_000;
const WHY_SAME_PATH = "it must be exactly this path, because the workspace's worktrees, its conversation folders and Tower's records all hold it";

// ============================================================================
// Tower
// ============================================================================

/** Tower's import route on `port` (absent: `CODEV_TOWER_PORT`, else 4100), as {@link ImportRecordsCall}. */
export function towerImportCall(port?: number): ImportRecordsCall {
  return async (request) => {
    const result = await new TowerClient({ port }).request<ImportRecordsResponse>(IMPORT_RECORDS_ROUTE, {
      method: 'POST',
      body: JSON.stringify(request),
    }, request.dryRun === true ? DRY_RUN_TIMEOUT_MS : IMPORT_TIMEOUT_MS);
    if (result.ok && result.data !== undefined) return result.data;
    const body = result.errorBody;
    if (body !== undefined && body.ok === false && Array.isArray(body.refusals)) return body as ImportRecordsResponse;
    if (result.status === 0) {
      throw new TowerNoAnswerError(`Tower did not answer (${result.error})`, result.connectionRefused !== true);
    }
    if (result.status === 404) {
      throw new Error('Tower has no import route: it runs an older Codev. Restart Tower with this Codev, then import again.');
    }
    throw new Error(`Tower could not answer (${result.status}: ${result.error})`);
  };
}

function defaultFreeBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}

function defaultWorkspaceCommands(workspacePath: string): WorkspaceCommands {
  const { architect, builder } = getResolvedCommands(workspacePath);
  return { architect, builder };
}

function errnoCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

// ============================================================================
// What the archive would write
// ============================================================================

interface Plan {
  archive: string;
  validated: ValidatedArchive;
  workspacePath: string;
  projectsRoot: string;
  /** Conversation folder names, in archive order. */
  folderNames: string[];
  /** Rows as Tower will write them (C8 applied); null when they failed validation. */
  rows: WorkspaceRows | null;
  adjustments: RowAdjustment[];
  knownPaths: string[];
  trustOffer: string[];
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return null;
    throw err;
  }
}

/** The nearest folder at or above `p` that exists; `p`'s missing ancestors are what import creates. */
function nearestExisting(p: string): string {
  let current = p;
  while (lstatOrNull(current) === null) {
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
  return current;
}

/** Why `target` cannot be created (with its missing parents), or null when it can. */
function creatableRefusal(target: string, what: string): string | null {
  const existing = nearestExisting(path.dirname(target));
  const st = fs.statSync(existing, { throwIfNoEntry: false });
  if (st === undefined || !st.isDirectory()) return `${what} ${target} cannot be created: ${existing} is not a folder`;
  try {
    fs.accessSync(existing, fs.constants.W_OK | fs.constants.X_OK);
  } catch (err) {
    return `${what} ${target} cannot be created: you may not create folders in ${existing} (${errnoCode(err) ?? 'no access'})`;
  }
  return null;
}

/** Each conversation folder an archive writes: the first segment of its conversation entries. */
function conversationFolderNames(entries: readonly ValidatedEntry[], refusals: string[]): string[] {
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.part !== 'conversations') continue;
    const segments = entry.relPath.split('/');
    if (segments.length === 1 && entry.type !== 'directory') {
      refusals.push(`Archive entry "${entry.name}" is not inside a conversation folder`);
      continue;
    }
    if (!names.includes(segments[0])) names.push(segments[0]);
  }
  return names;
}

function rowRefusalText(table: string, row: string | null, rule: string, message: string): string {
  return `rows.json: ${row === null ? table : `${table} row ${row}`}: ${message} (${rule})`;
}

/** Steps 2 and 3, short of Tower: every refusal the archive and this machine give. */
function planImport(
  archive: string, validated: ValidatedArchive, homeDir: string, stateDir: string, freeBytes: (dir: string) => number,
): { plan: Plan; refusals: string[] } {
  const { manifest, entries } = validated;
  const workspacePath = manifest.workspacePath;
  const projectsRoot = conversationsRoot(homeDir);
  const refusals: string[] = [];

  const pathWhy = workspacePathRefusal(workspacePath);
  if (pathWhy !== null) refusals.push(`manifest.json workspacePath: ${pathWhy}`);
  const sourceWhy = sourceRefusal(manifest.source, manifest.exportedAt);
  if (sourceWhy !== null) refusals.push(`manifest.json: ${sourceWhy}`);

  const carried = carriedWorkspaceSessions(workspacePath, entries);
  const validation = validateRows(validated.rows, workspacePath, { workspaceSessions: carried });
  let rows: WorkspaceRows | null = null;
  let adjustments: RowAdjustment[] = [];
  if (validation.ok) {
    ({ rows, adjustments } = validation);
  } else {
    for (const r of validation.refusals) refusals.push(rowRefusalText(r.table, r.row, r.rule, r.message));
  }

  const knownPaths = knownPathsInArchive(workspacePath, rows?.builders.map((b) => b.worktree) ?? [], entries);
  const trust = validateTrustList(manifest.trust, knownPaths);
  const trustOffer = trust.ok ? trust.offer : [];
  if (!trust.ok) refusals.push(...trust.refusals);

  const folderNames = conversationFolderNames(entries, refusals);
  for (const name of folderNames) {
    const why = conversationFolderNameRefusal(name, workspacePath, knownPaths);
    if (why !== null) refusals.push(`Archive conversation folder "${name}" ${why}`);
  }

  // This machine. A workspace path that cannot exist here is not looked at.
  if (pathWhy === null) {
    for (const why of importPathRefusals(workspacePath, homeDir, stateDir)) refusals.push(`manifest.json workspacePath: ${why}`);
    const atPath = lstatOrNull(workspacePath);
    if (atPath !== null) {
      const what = atPath.isSymbolicLink() ? 'a symbolic link' : atPath.isDirectory() ? 'a folder' : 'a file';
      refusals.push(`${workspacePath} already exists (${what}); import never writes over anything, an empty folder included`);
    } else {
      const why = creatableRefusal(workspacePath, 'The workspace folder');
      if (why !== null) refusals.push(`${why}; ${WHY_SAME_PATH}`);
    }
    for (const name of folderNames) {
      const folder = path.join(projectsRoot, name);
      if (lstatOrNull(folder) !== null) {
        refusals.push(`The conversation folder ${folder} already exists; a session already in it could be resumed in place of the imported one`);
      }
    }
    if (folderNames.length > 0 && lstatOrNull(projectsRoot) === null) {
      const why = creatableRefusal(projectsRoot, 'The conversation root');
      if (why !== null) refusals.push(why);
    } else if (folderNames.length > 0) {
      const why = creatableRefusal(path.join(projectsRoot, folderNames[0]), 'The conversation folder');
      if (why !== null) refusals.push(why);
    }

    const total = validated.uncompressedBytes;
    const roots = [nearestExisting(path.dirname(workspacePath))];
    if (folderNames.length > 0) roots.push(nearestExisting(projectsRoot));
    for (const root of new Set(roots)) {
      const free = freeBytes(root);
      if (free < total) {
        refusals.push(`Not enough free space at ${root}: the archive unpacks to ${formatBytes(total)}, and ${formatBytes(free)} is free`);
      }
    }
  }

  return {
    plan: { archive, validated, workspacePath, projectsRoot, folderNames, rows, adjustments, knownPaths, trustOffer },
    refusals,
  };
}

function importRequest(plan: Plan, archiveSha256: string, dryRun: boolean): ImportRecordsRequest {
  const { manifest } = plan.validated;
  return {
    workspacePath: plan.workspacePath,
    // Rows that failed validation still go to the dry run, so Tower adds what only it knows.
    rows: plan.rows ?? (plan.validated.rows as WorkspaceRows),
    source: manifest.source,
    exportedAt: manifest.exportedAt,
    archiveSha256,
    conversationFolders: plan.folderNames.map((name) => path.join(plan.projectsRoot, name)),
    trustOffer: plan.trustOffer.length > 0 ? plan.trustOffer : null,
    ...(dryRun ? { dryRun: true } : {}),
  };
}

function refusalTexts(refusals: readonly ImportRefusal[]): string[] {
  return refusals.map((r) => `Tower: ${r.message}`);
}

// ============================================================================
// Removing what was claimed (I6)
// ============================================================================

/** Give every folder under `p` (not through links) its owner's write and search bits, so it can be removed. */
function makeRemovable(p: string): void {
  const st = lstatOrNull(p);
  if (st === null || !st.isDirectory()) return;
  fs.chmodSync(p, (st.mode & 0o777) | 0o700);
  for (const name of fs.readdirSync(p)) makeRemovable(path.join(p, name));
}

function removeClaimed(claimed: readonly string[]): { removed: string[]; left: string[] } {
  const removed: string[] = [];
  const left: string[] = [];
  for (const p of [...claimed].reverse()) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch {
      try {
        makeRemovable(p);
        fs.rmSync(p, { recursive: true, force: true });
      } catch (err) {
        left.push(`${p} (${(err as Error).message})`);
        continue;
      }
    }
    removed.push(p);
  }
  return { removed, left };
}

// ============================================================================
// Output (I7)
// ============================================================================

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function partCounts(entries: readonly ValidatedEntry[], part: 'workspace'): string {
  const of = entries.filter((e) => e.part === part);
  const files = of.filter((e) => e.type === 'file');
  const bytes = files.reduce((sum, e) => sum + e.size, 0);
  const links = of.filter((e) => e.type === 'symlink').length;
  const folders = of.filter((e) => e.type === 'directory').length;
  return `${plural(files.length, 'file')}, ${plural(folders, 'folder')}, ${plural(links, 'link')}; ${formatBytes(bytes)}`;
}

function sessionsIn(entries: readonly ValidatedEntry[], folder: string): number {
  return entries.filter((e) => e.part === 'conversations' && e.type === 'file'
    && e.relPath.startsWith(`${folder}/`) && transcriptSessionId(e.relPath.slice(folder.length + 1)) !== null).length;
}

function rowCounts(rows: WorkspaceRows | null): string {
  if (rows === null) return "Tower's records: not counted (the rows failed validation)";
  return `Tower's records: the workspace, ${plural(rows.architect.length, 'architect')}, ${plural(rows.builders.length, 'builder')}, `
    + `${plural(rows.cron_tasks.length, 'cron task')}, and ${plural(rows.architect.length, 'first message')} to the architects`
    + (rows.attention === undefined ? '' : `; ${attentionHistoryText(attentionCounts(rows.attention))}`);
}

/** Spec 2303: the Attention history an import carries. */
function attentionHistoryText({ items, requests, followups }: { items: number; requests: number; followups?: number }): string {
  return `its Attention history, ${plural(items, 'item')} and ${plural(requests, 'request')}${followups ? `, plus ${plural(followups, 'follow-up')}` : ''}`;
}

function planLines(plan: Plan, verb: string): string[] {
  const { entries } = plan.validated;
  const lines = [`${verb} the workspace folder ${plan.workspacePath} (${partCounts(entries, 'workspace')})`];
  for (const name of plan.folderNames) {
    lines.push(`${verb} the conversation folder ${path.join(plan.projectsRoot, name)} (${plural(sessionsIn(entries, name), 'session')})`);
  }
  lines.push(`${verb} ${rowCounts(plan.rows)}`);
  for (const a of plan.adjustments) lines.push(`  ${a.table === 'architect' ? 'architect' : 'builder'} ${a.row}: ${a.reason}`);
  return lines;
}

function notCarriedLines(plan: Plan): string[] {
  const { manifest } = plan.validated;
  const lines: string[] = [];
  for (const agent of manifest.agents) {
    if (!agent.carried) lines.push(`  ${agent.kind} ${agent.id}: conversation not carried (${agent.reason ?? 'no reason recorded'})`);
  }
  const { credentialFiles, envFiles, folders, special } = manifest.excluded;
  if (credentialFiles.length > 0) lines.push(`  ${plural(credentialFiles.length, 'credential file')} left on the source: ${credentialFiles.join(', ')}`);
  if (envFiles.length > 0) lines.push(`  ${plural(envFiles.length, '.env file')} left on the source: ${envFiles.join(', ')}`);
  if (folders.length > 0) {
    lines.push(`  ${plural(folders.length, 'folder')} left on the source (rebuild or reinstall them here): ${folders.map((f) => f.path).join(', ')}`);
  }
  if (special.length > 0) lines.push(`  ${plural(special.length, 'socket or other special file')} not carried: ${special.join(', ')}`);
  return lines.length > 0 ? ['Not carried:', ...lines] : [];
}

/** Why no trust decision travelled (B2), for an archive with no trust offer. */
function noTrustLines(plan: Plan): string[] {
  const notRead = plan.validated.manifest.trustNotRead;
  if (notRead !== null) {
    return [`Trust: no trust decision travelled: the source's Claude Code state was not read at export (${notRead}). `
      + 'Claude Code will ask about each folder here.'];
  }
  return ["Trust: no trust decision travelled: the source's Claude Code state was read, and it had trusted none of these paths."];
}

function screenLines(prediction: FirstRunPrediction): string[] {
  const lines: string[] = [];
  for (const screen of prediction.screens) {
    if (screen.kind === 'onboarding') lines.push('  onboarding and theme (Claude Code has not been set up on this machine)');
    else if (screen.kind === 'trust') lines.push(`  the folder-trust question for ${screen.path}`);
    else lines.push('  the bypass-permissions warning (the agent command passes --dangerously-skip-permissions)');
  }
  for (const u of prediction.unknown) lines.push(`  could not tell: ${u}`);
  if (lines.length === 0) return ['First-run screens: none expected; Claude Code is set up and trusts these paths here.'];
  return ['First-run screens the agents will still show here; answer each in the agent\'s terminal:', ...lines];
}

async function signInLines(harnesses: readonly CheckedHarness[], check: (name: CheckedHarness) => Promise<HarnessCheck>): Promise<string[]> {
  const lines: string[] = [];
  for (const name of harnesses) {
    let result: HarnessCheck;
    try {
      result = await check(name);
    } catch (err) {
      lines.push(`Sign-in: could not check ${name} (${(err as Error).message})`);
      continue;
    }
    if (!result.installed) lines.push(`Sign-in: ${name} is not installed on this machine (${result.reason ?? 'not found'})`);
    else if (result.signedIn === false) {
      const command = signInCommand(name);
      lines.push(`Sign-in: ${name} is signed out on this machine. Sign in before starting the workspace: ${command ?? `sign ${name} in`}`);
    } else if (result.signedIn === null) lines.push(`Sign-in: could not tell whether ${name} is signed in (${result.reason ?? 'unknown'})`);
  }
  return lines;
}

/**
 * The harnesses the workspace's agents run on, as far as Codev checks sign-in for them. An
 * architect's carried launch record names its harness (Spec 2178); otherwise its command does.
 */
function agentHarnesses(rows: WorkspaceRows | null, commands: WorkspaceCommands | null): CheckedHarness[] {
  const names = new Set([
    ...(rows?.architect.map((a) => architectHarnessOf({ cmd: a.cmd, launch: carriedLaunchRecord(a) }, harnessFromCommand).name) ?? []),
    ...(commands ? [commands.architect, commands.builder] : []).map((c) => harnessFromCommand(c).name),
  ]);
  return CHECKED_HARNESSES.filter((h) => names.has(h));
}

// ============================================================================
// The command
// ============================================================================

/** `afx workspace import`. Throws, with the reason, on any refusal or failure. */
export async function workspaceImport(options: WorkspaceImportOptions, deps: WorkspaceImportDeps = {}): Promise<WorkspaceImportResult> {
  if (isWindows()) throw new Error(notSupportedOnWindows('afx workspace import'));
  const platform = hostPlatform();
  if (platform !== 'darwin' && platform !== 'linux') {
    throw new Error(`afx workspace import is not supported on ${platform}: it runs on macOS and Linux.`);
  }
  const cwd = deps.cwd ?? process.cwd();
  const homeDir = deps.homeDir ?? os.homedir();
  const stateDir = deps.stateDir ?? AGENT_FARM_DIR;
  const rawPrint = deps.print ?? ((line: string) => console.log(line));
  const print = (line: string): void => rawPrint(printable(line));
  const tower = deps.tower ?? towerImportCall(options.port);
  const towerRunning = deps.towerRunning ?? (() => new TowerClient({ port: options.port }).isRunning());

  if (!(await towerRunning())) {
    throw new Error("Tower is not running, and import needs it: Tower writes the workspace's records. Start it with `afx tower start`, then import again.");
  }

  const archive = path.resolve(cwd, options.archive);
  let reader: ArchiveReader;
  try {
    reader = ArchiveReader.open(archive);
  } catch (err) {
    throw new Error(`Cannot open ${archive}: ${(err as Error).message}`);
  }
  try {
    let validated: ValidatedArchive;
    try {
      validated = await reader.validate();
    } catch (err) {
      if (err instanceof ArchiveRefusal) throw new ImportRefusedError(archive, [err.message]);
      throw err;
    }

    const { plan, refusals } = planImport(archive, validated, homeDir, stateDir, deps.freeBytes ?? defaultFreeBytes);
    // The Tower that answers the dry run is the one the records go to: named before anything is
    // written, so a person who left --port off sees which Tower it is.
    let towerLine: string | null = null;
    if (workspacePathRefusal(plan.workspacePath) === null && sourceRefusal(validated.manifest.source, validated.manifest.exportedAt) === null) {
      const answer = await tower(importRequest(plan, validated.archiveSha256, true));
      if (!answer.ok) {
        // Rows that failed here fail the same way there (one validator): name them once.
        refusals.push(...refusalTexts(answer.refusals.filter((r) => plan.rows !== null || r.code !== 'INVALID_ROW')));
      }
      const answered = 'tower' in answer ? answer.tower : undefined;
      if (answered !== undefined) {
        towerLine = `Tower: ${describeTowerPort(resolveTowerPort(options.port))}; its state directory is ${answered.stateDir}`;
      } else if (answer.ok) {
        // A refusal of the request itself carries no Tower; a dry run Tower accepted always does.
        throw new Error("Tower's dry-run answer does not name its state directory: it runs another Codev. Restart Tower with this Codev, then import again.");
      }
    }

    if (options.dryRun === true) {
      print(`Dry run of importing ${archive}; nothing is written.`);
      if (towerLine !== null) print(towerLine);
      for (const line of planLines(plan, 'Would create')) print(line);
      if (refusals.length > 0) throw new ImportRefusedError(archive, refusals);
      print('Nothing refuses this import.');
      return { outcome: 'dry-run', workspacePath: plan.workspacePath };
    }
    if (towerLine !== null) print(towerLine);
    if (refusals.length > 0) throw new ImportRefusedError(archive, refusals);

    const { written, conversationFolders } = await writeImport(plan, reader, tower);
    await report(plan, written, conversationFolders, homeDir, deps, deps.answerTrust ?? towerAnswerTrustCall(options.port), print);
    return { outcome: 'imported', workspacePath: plan.workspacePath, conversationFolders, written };
  } finally {
    reader.close();
  }
}

/**
 * Step 4: the writes, files before rows. Any failure after the first claim removes exactly what
 * was claimed. `written` is null only when Tower's answer was lost but its records show the import.
 */
async function writeImport(plan: Plan, reader: ArchiveReader, tower: ImportRecordsCall): Promise<{ written: ImportWritten | null; conversationFolders: string[] }> {
  const { workspacePath, projectsRoot } = plan;
  const claimed: string[] = [];
  const createdParents: string[] = [];
  const fail = (reason: string): never => {
    const { removed, left } = removeClaimed(claimed);
    const parents = createdParents.length > 0 ? ` Parent folders it created are left in place: ${createdParents.join(', ')}.` : '';
    throw new ImportFailedError(`${reason}${parents}`, removed, left);
  };
  const claim = (folder: string, mode?: number): void => {
    try {
      fs.mkdirSync(folder, mode);
    } catch (err) {
      if (errnoCode(err) === 'EEXIST') fail(`${folder} appeared after the check; import never writes over anything`);
      fail(`could not create ${folder} (${(err as Error).message})`);
    }
    claimed.push(folder);
  };
  const makeParents = (folder: string, why: string): void => {
    try {
      const first = fs.mkdirSync(folder, { recursive: true });
      if (first !== undefined) createdParents.push(first);
    } catch (err) {
      fail(`could not create ${folder} (${errnoCode(err) ?? (err as Error).message}); ${why}`);
    }
  };

  makeParents(path.dirname(workspacePath), WHY_SAME_PATH);
  if (plan.folderNames.length > 0) makeParents(projectsRoot, 'Claude Code keeps conversations there');

  let archiveSha256: string;
  const conversationFolders = plan.folderNames.map((name) => path.join(projectsRoot, name));
  try {
    claim(workspacePath);
    archiveSha256 = (await reader.extractPart('workspace', workspacePath)).archiveSha256;
    disownDefaultBuilderRecords(workspacePath, plan.validated.entries);
    for (const folder of conversationFolders) claim(folder, 0o700);
    if (conversationFolders.length > 0) {
      archiveSha256 = (await reader.extractPart('conversations', projectsRoot, { claimed: plan.folderNames })).archiveSha256;
    }
  } catch (err) {
    if (err instanceof ImportFailedError) throw err;
    return fail((err as Error).message);
  }
  // What the conversation folders hold must be what export carries, before any row points at them.
  for (const folder of conversationFolders) {
    let why: string | null;
    try {
      why = conversationFolderContentRefusal(folder, workspacePath, plan.knownPaths);
    } catch (err) {
      why = `could not be checked (${(err as Error).message})`;
    }
    if (why !== null) return fail(`the conversation folder ${printable(folder)} ${why}, so it is not what export writes`);
  }

  const request = importRequest(plan, archiveSha256, false);
  let answer: ImportRecordsResponse;
  try {
    answer = await tower(request);
  } catch (err) {
    if (!(err instanceof TowerNoAnswerError) || !err.mayHaveArrived) return fail(`Tower did not write the records: ${(err as Error).message}`);
    return lostAnswer(plan, request, err, claimed, conversationFolders, tower, fail);
  }
  if (!answer.ok) return fail(`Tower refused the records:\n${refusalTexts(answer.refusals).map((t) => `  - ${t}`).join('\n')}`);
  if (!('written' in answer)) return fail('Tower answered the import with something other than what it wrote');
  return { written: answer.written, conversationFolders };
}

/**
 * Tower's answer to the import was lost, so it may or may not have written the records. Ask it
 * again with a dry run. An import record carrying this import's archive hash means the write
 * landed (rows and record are one transaction), and the files stay. No rows for the path means
 * nothing was written, and the files go. Rows without that record were written by something
 * else meanwhile, so the import is not complete, and nothing is removed: the files may be in use.
 * Without an answer either way, nothing is removed.
 */
async function lostAnswer(
  plan: Plan,
  request: ImportRecordsRequest,
  lost: Error,
  claimed: readonly string[],
  conversationFolders: string[],
  tower: ImportRecordsCall,
  fail: (reason: string) => never,
): Promise<{ written: ImportWritten | null; conversationFolders: string[] }> {
  let probe: ImportRecordsResponse;
  try {
    probe = await tower({ ...request, dryRun: true });
  } catch (err) {
    throw new ImportFailedError(
      `${lost.message} after the files were in place, and did not answer again (${(err as Error).message}), so whether it wrote the records is unknown. `
      + `Nothing was removed. If \`afx workspace list\` shows ${plan.workspacePath}, the import is complete; if not, remove what this import wrote.`,
      [],
      [...claimed],
    );
  }
  const imported = 'imported' in probe ? probe.imported : undefined;
  if (imported != null && imported.archiveSha256 === request.archiveSha256) return { written: null, conversationFolders };
  if (probe.ok || !probe.refusals.some((r) => r.code === 'ROW_EXISTS')) {
    return fail(`${lost.message}, and its records do not hold the workspace, so nothing was written there`);
  }
  throw new ImportFailedError(
    `${lost.message} after the files were in place. Tower now holds records for ${plan.workspacePath}, but no record of this import `
    + '(none with this archive\'s checksum), so they were written by something else meanwhile and this import is not complete. '
    + `Nothing was removed, since those records may point at these files. Look at \`afx workspace list\`; if ${plan.workspacePath} `
    + 'should not be there, remove it with `afx workspace remove`.',
    [],
    [...claimed],
  );
}

async function report(
  plan: Plan,
  written: ImportWritten | null,
  conversationFolders: readonly string[],
  homeDir: string,
  deps: WorkspaceImportDeps,
  answerTrust: AnswerTrustCall,
  print: (line: string) => void,
): Promise<void> {
  const { manifest, entries } = plan.validated;
  const tower = formatSourceTower(manifest.source);
  const copyOf = { ...manifest.source, exportedAt: manifest.exportedAt };
  print(`Imported ${plan.workspacePath} from ${tower} (exported ${manifest.exportedAt}): ${formatCopyLabel(copyOf)}.`);
  print(`Wrote the workspace folder ${plan.workspacePath} (${partCounts(entries, 'workspace')})`);
  for (const folder of conversationFolders) {
    print(`Wrote the conversation folder ${folder} (${plural(sessionsIn(entries, path.basename(folder)), 'session')})`);
  }
  if (written === null) {
    print("Tower's answer was lost, but its records now hold the workspace; see them with: afx workspace list");
  } else {
    print(`Tower wrote its records: the workspace, ${plural(written.architects, 'architect')}, ${plural(written.builders, 'builder')}, `
      + `${plural(written.cronTasks, 'cron task')}; ${plural(written.firstMessages, 'first message')} queued for the architects.`);
    if (written.attention !== undefined) print(`Tower also wrote ${attentionHistoryText(written.attention)}.`);
  }
  for (const a of plan.adjustments) print(`  ${a.table === 'architect' ? 'architect' : 'builder'} ${a.row}: ${a.reason}`);
  for (const line of notCarriedLines(plan)) print(line);

  const claudeHere = (deps.claudeVersion ?? installedClaudeVersion)();
  print(`Source: ${tower}. Claude Code ${manifest.harnessVersions.claude ?? 'version unknown'} there, ${claudeHere ?? 'not found or version unknown'} here.`);
  if (plan.rows !== null && plan.rows.architect.some((a) => a.session_id !== null)) {
    print('Scheduled tasks: a carried conversation may hold the original session\'s scheduled tasks, and they fire on this machine too. '
      + 'Each architect\'s first message asks it to list them (in Claude Code, CronList) and cancel any that must not run here.');
  }

  let commands: WorkspaceCommands | null = null;
  try {
    commands = (deps.workspaceCommands ?? defaultWorkspaceCommands)(plan.workspacePath);
  } catch (err) {
    print(`Could not read the workspace's agent commands (${(err as Error).message}); sign-in and first-run screens are predicted from the imported architect rows alone.`);
  }
  const check = deps.checkHarness ?? ((name: CheckedHarness) => checkHarness(name, { root: homeDir, env: process.env }));
  for (const line of await signInLines(agentHarnesses(plan.rows, commands), check)) print(line);

  // F2: the trust offer, once the import has succeeded, and before the first-run screens are
  // predicted, so a yes is reflected in them.
  if (plan.trustOffer.length > 0) {
    await runTrustOffer({
      home: homeDir,
      paths: plan.trustOffer,
      io: { interactive: deps.interactive ?? isInteractiveTerminal(), ask: deps.ask ?? askOnTerminal, print },
      record: trustAnswerRecorder(answerTrust, plan.workspacePath),
    });
  } else {
    for (const line of noTrustLines(plan)) print(line);
  }

  const agentCommands = [...(plan.rows?.architect.map((a) => a.cmd) ?? []), ...(commands ? [commands.architect, commands.builder] : [])];
  for (const line of screenLines(predictFirstRunScreens(homeDir, plan.knownPaths, agentCommands))) print(line);

  print(`Next: start its architects with \`afx workspace start\`, run in ${plan.workspacePath}.`);
  if (plan.rows !== null && plan.rows.builders.length > 0) {
    const resumes = plan.rows.builders.map((b) => `\`${resumeCommandFor(b.id, b.issue_number)}\` (${b.id})`);
    print(`Builders are registered and stopped; resume each with its command: ${resumes.join(', ')}.`);
  }
  print(`Cutover: this workspace is a copy, and the original on ${tower} may still be live. `
    + 'When this copy should be the live one, run `afx workspace cutover` here, then stop the original there '
    + `(\`afx workspace stop\`, run in ${plan.workspacePath} on that machine). Codev never touches the original.`);
}
