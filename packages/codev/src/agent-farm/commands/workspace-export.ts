/**
 * `afx workspace export [workspace] [--output <file>] [--include-env] [--exclude <pattern>]…`
 * (Spec 2104, X1–X8): write one archive holding a workspace folder, its Tower rows and its
 * agents' Claude Code conversations, for `afx workspace import` on another machine.
 *
 * Export changes nothing on the source (X6): `global.db` is opened read-only, git runs with
 * optional locks off, and the only file written is the archive (exclusive create, mode 0600).
 *
 * It refuses, writing nothing (X3), on Windows; when the workspace is, or holds, the home
 * directory, the Tower state directory or a harness home; when it is not the top of a git
 * repository; when it or a known worktree is reached through a symbolic link; when it is a copy
 * not yet cut over; and when a git config file that would travel carries a credential.
 *
 * It composes the selection functions (`lib/workspace-export/`) with the archive writer
 * (`lib/workspace-archive/`); this file decides only the order, the refusals and the output.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { formatCopyLabel, type WorkspaceRows, type WorkspaceRowsAttention } from '@cluesmith/codev-types';
import { installedClaudeVersion } from '../../lib/claude-cli.js';
import { expandHomePath } from '../../lib/host-paths.js';
import { formatBytes } from '../../lib/migration-backup-audit.js';
import { hostPlatform, isWindows } from '../../lib/platform.js';
import { openDatabase } from '../../lib/sqlite.js';
import { version as codevVersion } from '../../version.js';
import { getGlobalDbPath } from '../db/index.js';
import { readTrustFlags, type TrustFlagsRead } from '../lib/claude-trust.js';
import { readSourceIdentity } from '../lib/cloud-config.js';
import { AGENT_FARM_DIR } from '../lib/tower-client.js';
import { archivedJson, createArchiveWriter, type ArchiveWriter, type ArchiveWriterOptions } from '../lib/workspace-archive/writer.js';
import type { Manifest, ManifestAgent } from '../lib/workspace-archive/manifest.js';
import { ROWS_NAME } from '../lib/workspace-archive/entries.js';
import { MAX_JSON_BYTES } from '../lib/workspace-archive/reader.js';
import { attentionCounts } from '../lib/workspace-export/attention.js';
import {
  conversationsRoot, knownConversationPaths, selectConversations, type ConversationSelection, type UncarriedReason,
} from '../lib/workspace-export/conversations.js';
import {
  classifyExportRows, launchRecordRefusals, MIN_EXPORT_SCHEMA_VERSION, readRawExportRows, readRegisteredWorkspaces,
  type ExportRowsRead, type RawExportRows,
} from '../lib/workspace-export/rows.js';
import { walkWorkspace, type EnvLink, type WalkEntry, type WalkResult } from '../lib/workspace-export/walk.js';
import { notSupportedOnWindows } from '../lib/workspace-import/not-on-windows.js';
import { protectedMatches } from '../lib/workspace-import/protected-paths.js';
import { isWithin } from '../lib/workspace-removal-contract.js';
import { stripUserinfo } from '../utils/git-origin.js';
import { findRegisteredWorkspace, type RegisteredWorkspace } from '../utils/workspace-address.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { runGit, type GitRunner } from './workspace-remove.js';

export interface WorkspaceExportOptions {
  /** A path or an address name; omitted, the workspace holding the current directory. */
  workspace?: string;
  /** The archive to write; default `<name>-<YYYYMMDD-HHMMSS>.codev-workspace.tar.gz` here. */
  output?: string;
  includeEnv?: boolean;
  exclude?: readonly string[];
  /** False (`--no-attention-history`): the workspace's Attention history stays here (Spec 2303). */
  attentionHistory?: boolean;
}

/** Roots and seams; production passes nothing and gets the real ones. */
export interface WorkspaceExportDeps {
  cwd?: string;
  homeDir?: string;
  /** The Tower state directory (`AGENT_FARM_DIR`). */
  stateDir?: string;
  dbPath?: string;
  now?: () => Date;
  hostname?: () => string;
  /** The installed Claude Code's version, or null when it cannot be read. */
  claudeVersion?: () => string | null;
  git?: GitRunner;
  print?: (line: string) => void;
  writerOptions?: ArchiveWriterOptions;
}

export interface WorkspaceExportResult {
  path: string;
  manifest: Manifest;
  archiveBytes: number;
  /** Workspace entries that disappeared between the walk and the write (a running workspace). */
  vanished: string[];
}

/** Export refused before anything was written; each reason says how to fix it. */
export class ExportRefusedError extends Error {
  constructor(readonly workspace: string, readonly refusals: readonly string[]) {
    super(
      `Refused to export ${workspace}; nothing was written:\n${refusals.map((r) => `  - ${r}`).join('\n')}`,
    );
    this.name = 'ExportRefusedError';
  }
}

const LIST_COMMAND = 'afx workspace list';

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

function sameDirectory(a: string, b: string): boolean {
  return workspaceKey(path.resolve(a)) === workspaceKey(path.resolve(b));
}

/** The registered workspace at `p` (as written, or by its real path), in its stored spelling. */
function registeredAt(p: string, registered: readonly RegisteredWorkspace[]): string | null {
  const exact = registered.find((w) => sameDirectory(w.workspacePath, p));
  if (exact !== undefined) return exact.workspacePath;
  const real = realpathOr(p);
  return registered.find((w) => sameDirectory(w.workspacePath, real))?.workspacePath ?? null;
}

/**
 * The stored path of the workspace `written` names (X1): a path, a name as
 * `afx workspace list` prints it, or, omitted, the workspace holding `cwd`. A name that is
 * also, from `cwd`, the path of something else is refused as ambiguous, as
 * `afx workspace remove` refuses it.
 */
export function resolveExportWorkspace(
  written: string | undefined,
  cwd: string,
  homeDir: string,
  registered: readonly RegisteredWorkspace[],
): string {
  if (written === undefined) {
    const here = realpathOr(cwd);
    const holders = registered
      .filter((w) => isWithin(workspaceKey(w.workspacePath), workspaceKey(here)) || isWithin(workspaceKey(w.workspacePath), workspaceKey(cwd)))
      .sort((a, b) => b.workspacePath.length - a.workspacePath.length);
    if (holders.length === 0) {
      throw new Error(`${cwd} is not inside a workspace this Tower knows. Name one: afx workspace export <workspace>. See: ${LIST_COMMAND}`);
    }
    return holders[0].workspacePath;
  }

  const asPath = path.resolve(cwd, expandHomePath(written, homeDir));
  const unknown = () => new Error(`${written} is not a workspace this Tower knows. See: ${LIST_COMMAND}`);
  if (path.isAbsolute(written) || /[\\/]/.test(written) || written.startsWith('~')) {
    const stored = registeredAt(asPath, registered);
    if (stored === null) throw unknown();
    return stored;
  }

  const named = findRegisteredWorkspace(written, registered);
  if (named.ok) {
    if (!fs.existsSync(asPath) || sameDirectory(realpathOr(asPath), realpathOr(named.workspacePath))) return named.workspacePath;
    throw new Error(
      `"${written}" is ambiguous: it is the name of the workspace ${named.workspacePath} (see \`${LIST_COMMAND}\`), `
      + `and from this directory it is also the path ${asPath}. Pass the full path of the one you mean.`,
    );
  }
  if (named.code === 'AMBIGUOUS') throw new Error(`${named.message} Pass the full path of the one you mean.`);
  const stored = registeredAt(asPath, registered);
  if (stored === null) throw new Error(`${named.message} See: ${LIST_COMMAND}`);
  return stored;
}

// ============================================================================
// Refusals (X3)
// ============================================================================

/** The workspace is, or holds, a directory of credentials and machine state (one list, shared with import's I3a). */
function protectedRefusals(workspacePath: string, homeDir: string, stateDir: string): string[] {
  const fix = 'Export a repository folder that holds no home or state directory.';
  try {
    // X3 is "is or holds"; a workspace inside one of these folders is import's concern (I3a).
    return protectedMatches(workspacePath, homeDir, stateDir).filter((m) => m.relation !== 'inside').map((m) => (m.relation === 'is'
      ? `${workspacePath} is ${m.what}. ${fix}`
      : `${workspacePath} holds ${m.what} (${m.dir}). ${fix}`));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? String(err);
    return [`${workspacePath} could not be checked against the home and state directories (${code}). Export refuses a folder it cannot check.`];
  }
}

/**
 * A known path reached through a symbolic link: resume on this machine reads the real path's
 * conversation folder, so a copy at the stored path could not reproduce it. `null` when the
 * path is its own real path, or does not exist (resume then uses the path as stored).
 */
function symlinkRefusal(p: string, what: string): string | null {
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    return `${what} ${p} could not be checked for symbolic links (${code ?? String(err)}).`;
  }
  if (real === p) return null;
  return `${what} ${p} is reached through a symbolic link (its real path is ${real}). `
    + 'Agents resume from the real path\'s conversation folder, which a copy at this path could not reproduce. '
    + 'Register and export the workspace at its real path.';
}

async function repositoryTopRefusal(workspacePath: string, git: GitRunner): Promise<string | null> {
  const top = await git(workspacePath, ['rev-parse', '--show-toplevel']);
  const why = 'Export carries a whole repository, with its worktrees, from the top of it.';
  if (!top.ok) return `${workspacePath} is not the top of a git repository (${top.error}). ${why}`;
  const toplevel = top.stdout.trim();
  if (!sameDirectory(realpathOr(toplevel), realpathOr(workspacePath))) {
    return `${workspacePath} is not the top of a git repository: its repository's top is ${toplevel}. ${why}`;
  }
  return null;
}

function copyRefusal(raw: RawExportRows): string | null {
  if (raw.copyOf === null) return null;
  return `${raw.known.workspace_path} is a ${formatCopyLabel(raw.copyOf)}. A copy cannot be exported until it is cut over `
    + '(afx workspace cutover, run in it); or export the original on its own machine.';
}

/**
 * The git config files the archive would carry: `config` and `config.worktree` of every `.git`
 * folder, the `config.worktree` of each of its worktrees, and the `config` of each submodule's
 * git folder under `modules/` (a folder holding both `HEAD` and `config`).
 */
export function gitConfigFiles(entries: readonly WalkEntry[]): WalkEntry[] {
  const files = new Map(entries.filter((e) => e.type === 'file').map((e) => [e.relPath, e]));
  const dirs = entries.filter((e) => e.type === 'directory').map((e) => e.relPath);
  const found: WalkEntry[] = [];
  const add = (relPath: string) => {
    const entry = files.get(relPath);
    if (entry !== undefined && !found.includes(entry)) found.push(entry);
  };
  for (const gitDir of dirs.filter((d) => path.posix.basename(d) === '.git')) {
    add(`${gitDir}/config`);
    add(`${gitDir}/config.worktree`);
    for (const dir of dirs) {
      if (path.posix.dirname(dir) === `${gitDir}/worktrees`) add(`${dir}/config.worktree`);
      if (dir.startsWith(`${gitDir}/modules/`) && files.has(`${dir}/HEAD`)) add(`${dir}/config`);
    }
  }
  return found;
}

const SSH_SCHEMES = new Set(['ssh', 'git+ssh', 'ssh+git']);
const TOKEN_PREFIX = /^(gh[pousr]_|github_pat_|glpat-|xox[abpr]-)/;

/**
 * Whether `text` holds a URL whose userinfo carries a password or a token: `user:secret@`, or
 * over http(s) a user part shaped like a token. An ssh user (`git@`) is a name, not a secret.
 */
export function urlCredential(text: string): 'password' | 'token' | null {
  const match = /([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#\s]*)/.exec(text);
  if (match === null) return null;
  const scheme = match[1].toLowerCase().split('::').at(-1)!;
  const authority = match[2];
  const at = authority.lastIndexOf('@');
  if (at === -1) return null;
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(':');
  if (colon !== -1) return colon < userinfo.length - 1 ? 'password' : null;
  if (SSH_SCHEMES.has(scheme)) return null;
  const user = decodeURIComponentSafe(userinfo);
  const tokenShaped = TOKEN_PREFIX.test(user) || (user.length >= 20 && /[A-Za-z]/.test(user) && /\d/.test(user));
  return tokenShaped ? 'token' : null;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** One `key\nvalue` item of `git config --null --list`; a key with no value has no newline. */
function parseConfigList(stdout: string): Array<{ key: string; value: string | null }> {
  return stdout.split('\0').filter((s) => s.length > 0).map((item) => {
    const newline = item.indexOf('\n');
    return newline === -1 ? { key: item, value: null } : { key: item.slice(0, newline), value: item.slice(newline + 1) };
  });
}

/**
 * Refusals for credentials in the git config files the archive would carry (X3): a URL with a
 * password or token in its userinfo, in any key or subsection, or an `Authorization`
 * `http.extraheader`. Export refuses rather than strip them; a file git cannot read is a
 * refusal too, since it could not be checked. Never quotes a secret.
 */
export async function gitCredentialRefusals(workspacePath: string, entries: readonly WalkEntry[], git: GitRunner): Promise<string[]> {
  const refusals: string[] = [];
  for (const file of gitConfigFiles(entries)) {
    const listed = await git(workspacePath, ['config', '--file', file.absPath, '--includes', '--null', '--list']);
    if (!listed.ok) {
      refusals.push(`${file.relPath} could not be read by git (${listed.error}), so it could not be checked for credentials.`);
      continue;
    }
    const repository = path.dirname(path.dirname(file.absPath));
    for (const { key, value } of parseConfigList(listed.stdout)) {
      const lower = key.toLowerCase();
      if (/^http\.(.+\.)?extraheader$/.test(lower) && value !== null && /^\s*authorization\s*:/i.test(value)) {
        refusals.push(
          `${file.relPath} sets an Authorization header in ${key}. Remove it (git config --file ${file.absPath} --unset-all ${key}) `
          + 'and keep the credential in a credential helper; export refuses rather than strip it.',
        );
        continue;
      }
      const kind = urlCredential(key) ?? (value === null ? null : urlCredential(value));
      if (kind === null) continue;
      const remote = /^remote\.(.+)\.(url|pushurl)$/i.exec(key);
      const fix = remote !== null && value !== null
        ? `git -C ${repository} remote set-url ${remote[2].toLowerCase() === 'pushurl' ? '--push ' : ''}${remote[1]} ${stripUserinfo(value)}`
        : `remove the credential from ${key} in ${file.absPath}`;
      refusals.push(
        `${file.relPath}: ${key} carries a ${kind} in its URL. Fix: ${fix}, and keep the credential in a credential helper; `
        + 'export refuses rather than strip it.',
      );
    }
  }
  return refusals;
}

// ============================================================================
// The database, read-only
// ============================================================================

function openStateReadOnly(dbPath: string): Database.Database {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`There is no Tower state at ${dbPath}, so this machine's Tower knows no workspace. See: ${LIST_COMMAND}`);
  }
  const db = openDatabase(dbPath, { readonly: true });
  try {
    const row = db.prepare('SELECT MAX(version) AS version FROM _migrations').get() as { version: number | null };
    const at = row.version ?? 0;
    // Read as it is, never migrated: export writes nothing to the source's database (X6).
    if (at < MIN_EXPORT_SCHEMA_VERSION) {
      throw new Error(
        `${dbPath} is at schema version ${at}; export reads version ${MIN_EXPORT_SCHEMA_VERSION} (Codev 3.3.0) and later. `
        + 'Start Tower with this Codev once (it migrates the database), then export again.',
      );
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

// ============================================================================
// Output
// ============================================================================

/** One `.env*` link: it travels as a link; whether its target does, and if not, that it will dangle. */
function envLinkLine(link: EnvLink, envFiles: WalkResult['envFiles']): string {
  const head = `.env link: ${link.path} (to ${link.linkTarget}) travels as a link`;
  const dangles = 'so on the new machine it dangles until the target is put in place';
  switch (link.target) {
    case 'carried':
      return `${head}; its target ${link.targetPath === '' ? 'is the workspace folder, which travels' : `${link.targetPath} travels too`}`;
    case 'left-out': {
      const envFile = envFiles.some((e) => e.path === link.targetPath && !e.included);
      return `${head}; its target ${link.targetPath} does not travel${envFile ? ' (--include-env carries it)' : ''}, ${dangles}`;
    }
    case 'outside':
      return `${head}; its target lies outside the workspace and never travels, ${dangles}`;
    case 'missing':
      return `${head}; its target does not exist on this machine either`;
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** The default archive name: `<workspace name>-<YYYYMMDD-HHMMSS>.codev-workspace.tar.gz`. */
export function defaultArchiveName(workspaceName: string, now: Date): string {
  const safe = workspaceName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '') || 'workspace';
  return `${safe}-${timestamp(now)}.codev-workspace.tar.gz`;
}

/** How many transcripts travel and how many stay, with the reasons for those that stay. */
function transcriptsLine(selection: ConversationSelection): string {
  const travel = selection.folders.reduce((n, f) => n + f.carried.reduce((m, c) => m + c.sessions, 0), 0);
  const stay = selection.uncarried.length;
  if (stay === 0) return `Transcripts: ${travel} travel, none stay.`;
  const byReason = new Map<UncarriedReason, number>();
  for (const u of selection.uncarried) byReason.set(u.reason, (byReason.get(u.reason) ?? 0) + 1);
  const parts = [...byReason].map(([reason, n]) => `${n} ${UNCARRIED_WORDS[reason]}`);
  return `Transcripts: ${travel} travel, ${stay} stay (${parts.join('; ')}).`;
}

function agentBytes(agent: ManifestAgent, rows: ExportRowsRead, workspacePath: string, selection: ConversationSelection): number {
  if (agent.kind === 'architect') {
    const sessionId = rows.rows.architect.find((a) => a.id === agent.id)?.session_id;
    return sessionId ? (selection.sessionsByCwd.get(workspacePath)?.get(sessionId) ?? 0) : 0;
  }
  const worktree = rows.rows.builders.find((b) => b.id === agent.id)?.worktree;
  const sessions = worktree === undefined ? undefined : selection.sessionsByCwd.get(worktree);
  return sessions === undefined ? 0 : [...sessions.values()].reduce((a, b) => a + b, 0);
}

const UNCARRIED_WORDS: Record<UncarriedReason, string> = {
  'no-cwd': 'record no working directory',
  malformed: 'are malformed',
  outside: "name a working directory outside this workspace's paths",
  unreadable: 'could not be read',
};

interface Report {
  workspacePath: string;
  rows: ExportRowsRead;
  walk: WalkResult;
  selection: ConversationSelection;
  trust: TrustFlagsRead;
  includeEnv: boolean;
  /** Spec 2303: the workspace's Attention history, carried or left out; null when nothing is logged. */
  history: WorkspaceRowsAttention | null;
}

/** Spec 2303: what travels of the Attention history, or why none does. */
function attentionLine({ rows, history }: Pick<Report, 'rows' | 'history'>): string {
  const beforeItems = rows.keepsItems ? '' : " Its items are not among them: this Tower has not yet run on a Codev that keeps them.";
  if (history === null) return `Attention history: none.${rows.keepsItems ? '' : ' This Tower has not yet run on a Codev that keeps one.'}`;
  const { items, requests, followups } = attentionCounts(history);
  const size = `${plural(items, 'item')} and ${plural(requests, 'request')}${followups ? `, plus ${plural(followups, 'follow-up')}` : ''}`;
  if (rows.rows.attention === undefined) return `Attention history: ${size} left out, and kept on this machine (--no-attention-history).`;
  const needs = followups ? 'follow-up support' : 'Attention history';
  return `Attention history: ${size}.${beforeItems} Importing this archive needs a Codev with ${needs}; --no-attention-history makes one an older Codev takes.`;
}

/**
 * Why these rows cannot travel, or null: the archive reader takes a `rows.json` of so many bytes, and
 * the Attention history is the one part with no limit of its own (Spec 2303).
 */
export function rowsSizeRefusal(rows: WorkspaceRows, limit: number = MAX_JSON_BYTES): string | null {
  if (rows.attention === undefined) return null;
  const bytes = archivedJson(rows).length;
  if (bytes <= limit) return null;
  return `Its records are ${formatBytes(bytes)} with its Attention history, and an archive holds at most ${formatBytes(limit)} of them. `
    + 'Export without it: --no-attention-history. It stays on this machine; afx attention history --json writes it to a file you can take along.';
}

function formatReport(r: Report): string[] {
  const lines: string[] = [];
  lines.push('Agents:');
  for (const agent of r.rows.agents) {
    const outcome = agent.carried
      ? `carried (${plural(agent.sessions, 'session')}, ${formatBytes(agentBytes(agent, r.rows, r.workspacePath, r.selection))})`
      : `not carried: ${agent.reason}`;
    lines.push(`  ${agent.kind} ${agent.id}: ${outcome}`);
  }
  for (const { builder, architect } of r.rows.reassigned) {
    lines.push(`  builder ${builder} was spawned by architect ${architect}, which does not travel; on the copy it reports to main.`);
  }
  for (const { builder, worktree } of r.rows.outsideWorktrees) {
    lines.push(`  Warning: builder ${builder}'s worktree ${worktree} does not lie under the workspace, so import will refuse this row, and with it the whole archive.`);
  }
  if (r.rows.rows.builders.length === 0) {
    lines.push(
      '  No builder rows: a stopped workspace has none (afx workspace stop removes them). Its worktrees still travel; '
      + 'revive one on the new machine with afx spawn <id> --resume, or all with afx workspace recover.',
    );
  }

  for (const folder of r.selection.folders) {
    for (const c of folder.carried) lines.push(`Conversations: ${plural(c.sessions, 'session')} of ${c.cwd} (folder ${folder.folder})`);
    if (folder.otherContent === 'left') {
      lines.push(`Left behind in ${folder.folder}: ${folder.otherItems.join(', ')} (the folder is not unambiguously this workspace's)`);
    }
  }
  lines.push(transcriptsLine(r.selection));
  for (const s of r.selection.skipped) lines.push(`Skipped in conversations: ${s.path} (${s.kind})`);

  for (const c of r.walk.credentialFiles) {
    // A tracked one travels (its content is in the archive's .git anyway): named, so a key
    // committed by mistake is seen.
    lines.push(c.tracked
      ? `Included credential file: ${c.path} (${c.rule}): it travels because git tracks it, so the archive's .git holds it anyway`
      : `Excluded credential file: ${c.path} (${c.rule})`);
  }
  for (const e of r.walk.envFiles) {
    if (e.tracked) lines.push(`Included .env file: ${e.path} (git tracks it, so it travels without --include-env)`);
    else lines.push(e.included ? `Included .env file: ${e.path}` : `Excluded .env file: ${e.path} (--include-env carries it)`);
  }
  for (const link of r.walk.envLinks) lines.push(envLinkLine(link, r.walk.envFiles));
  for (const f of r.walk.folders) {
    lines.push(`Excluded folder: ${f.path} (${f.partial ? 'at least ' : ''}${formatBytes(f.bytes)})`);
  }
  for (const p of r.walk.patternExcluded) lines.push(`Excluded by --exclude ${p.pattern}: ${p.path}`);
  for (const s of r.walk.special) lines.push(`Skipped ${s.kind}: ${s.path}`);

  if (r.trust.reason !== null) lines.push(`Trust: nothing recorded, because ${r.trust.reason}`);
  for (const f of r.trust.flags) lines.push(`Trust: ${f.path} was ${f.trusted ? 'trusted' : 'not trusted'} by Claude Code (recorded)`);
  for (const p of r.trust.noEntry) lines.push(`Trust: ${p} has no trust decision in Claude Code's state; nothing recorded`);

  lines.push(attentionLine(r));
  lines.push(`Held messages: ${plural(r.rows.heldMail, 'held message')} stay${r.rows.heldMail === 1 ? 's' : ''} on this machine (messages are not carried).`);
  return lines;
}

// ============================================================================
// The command
// ============================================================================

function existsNoFollow(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

/** Write the workspace part; an entry that vanished since the walk is skipped and returned. */
async function writeWorkspace(writer: ArchiveWriter, entries: readonly WalkEntry[]): Promise<string[]> {
  const vanished: string[] = [];
  for (const entry of entries) {
    try {
      if (entry.type === 'directory') await writer.addDir('workspace', entry.relPath, entry.absPath);
      else if (entry.type === 'symlink') await writer.addSymlink('workspace', entry.relPath, entry.absPath);
      else await writer.addFile('workspace', entry.relPath, entry.absPath);
    } catch (err) {
      if (existsNoFollow(entry.absPath)) throw err;
      vanished.push(entry.relPath);
    }
  }
  return vanished;
}

async function writeConversations(writer: ArchiveWriter, selection: ConversationSelection): Promise<void> {
  for (const entry of selection.entries) {
    if (entry.type === 'directory') {
      await writer.addDir('conversations', entry.relPath, entry.absPath);
    } else {
      await writer.addFile('conversations', entry.relPath, entry.absPath, {
        jsonlTruncate: entry.jsonl,
        maxBytes: entry.checkedBytes,
      });
    }
  }
}

/** `afx workspace export`. Throws, with the reason, on any refusal or failure; writes nothing then. */
export async function workspaceExport(options: WorkspaceExportOptions, deps: WorkspaceExportDeps = {}): Promise<WorkspaceExportResult> {
  if (isWindows()) throw new Error(notSupportedOnWindows('afx workspace export'));
  const platform = hostPlatform();
  if (platform !== 'darwin' && platform !== 'linux') {
    throw new Error(`afx workspace export is not supported on ${platform}: it runs on macOS and Linux.`);
  }

  const cwd = deps.cwd ?? process.cwd();
  const homeDir = deps.homeDir ?? os.homedir();
  const stateDir = deps.stateDir ?? AGENT_FARM_DIR;
  const git = deps.git ?? runGit;
  const print = deps.print ?? ((line: string) => console.log(line));
  const now = (deps.now ?? (() => new Date()))();
  const includeEnv = options.includeEnv === true;

  const db = openStateReadOnly(deps.dbPath ?? getGlobalDbPath());
  let raw: RawExportRows;
  try {
    const workspacePath = resolveExportWorkspace(options.workspace, cwd, homeDir, readRegisteredWorkspaces(db));
    raw = readRawExportRows(db, workspacePath);
  } finally {
    db.close();
  }
  const workspacePath = raw.known.workspace_path;

  // Refusals, cheapest first; nothing under a protected directory is ever walked.
  const refusals = protectedRefusals(workspacePath, homeDir, stateDir);
  const copy = copyRefusal(raw);
  if (copy !== null) refusals.push(copy);
  refusals.push(...launchRecordRefusals(raw));
  let knownPaths: string[] = [];
  if (refusals.length === 0) {
    const wsLink = symlinkRefusal(workspacePath, 'The workspace');
    if (wsLink !== null) refusals.push(wsLink);
    else if (!fs.existsSync(workspacePath)) refusals.push(`The workspace folder ${workspacePath} does not exist.`);
    else {
      const top = await repositoryTopRefusal(workspacePath, git);
      if (top !== null) refusals.push(top);
      knownPaths = knownConversationPaths(workspacePath, raw.builders.map((b) => b.worktree));
      for (const p of knownPaths.slice(1)) {
        const link = symlinkRefusal(p, 'The worktree');
        if (link !== null) refusals.push(link);
      }
    }
  }
  if (refusals.length > 0) throw new ExportRefusedError(workspacePath, refusals);

  const outputPath = path.resolve(cwd, options.output ?? defaultArchiveName(raw.known.name, now));
  const walk = walkWorkspace(workspacePath, { includeEnv, exclude: options.exclude ?? [], outputPath });
  const credentialRefusals = await gitCredentialRefusals(workspacePath, walk.entries, git);
  if (credentialRefusals.length > 0) throw new ExportRefusedError(workspacePath, credentialRefusals);

  const selection = selectConversations(conversationsRoot(homeDir), workspacePath, knownPaths);
  const history = raw.attention;
  const rows = classifyExportRows(
    options.attentionHistory === false ? { ...raw, attention: null } : raw,
    { carriedSessions: selection.sessionsByCwd },
  );
  const tooLarge = rowsSizeRefusal(rows.rows);
  if (tooLarge !== null) throw new ExportRefusedError(workspacePath, [tooLarge]);
  const trust = readTrustFlags(homeDir, knownPaths);
  const identity = readSourceIdentity(stateDir);
  const hostname = (deps.hostname ?? os.hostname)();
  const claudeVersion = (deps.claudeVersion ?? installedClaudeVersion)();

  let writer: ArchiveWriter;
  try {
    writer = createArchiveWriter(outputPath, deps.writerOptions);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`${outputPath} already exists, and export never overwrites a file. Pass another --output, or move that file.`);
    }
    throw err;
  }
  print(`Exporting ${workspacePath} to ${outputPath}`);
  let vanished: string[];
  let finished;
  try {
    vanished = await writeWorkspace(writer, walk.entries);
    await writeConversations(writer, selection);
    await writer.addJson(ROWS_NAME, rows.rows);
    finished = await writer.finish({
      codevVersion,
      exportedAt: now.toISOString(),
      platform,
      workspacePath,
      workspaceName: raw.known.name,
      source: { towerId: identity?.towerId ?? null, towerSlug: identity?.towerSlug ?? null, hostname },
      harnessVersions: { claude: claudeVersion },
      includesEnv: includeEnv,
      trust: trust.flags.map((f) => ({ harness: 'claude' as const, path: f.path, trusted: f.trusted })),
      trustNotRead: trust.reason,
      excluded: {
        credentialFiles: walk.credentialFiles.filter((c) => !c.tracked).map((c) => c.path),
        envFiles: walk.envFiles.filter((e) => !e.included).map((e) => e.path),
        folders: walk.folders.map((f) => ({ path: f.path, bytes: f.bytes })),
        special: walk.special.map((s) => s.path),
      },
      conversations: selection.folders.flatMap((f) => f.carried.map((c) => ({
        harness: 'claude' as const, folder: f.folder, cwd: c.cwd, sessions: c.sessions,
      }))),
      agents: rows.agents,
    });
  } catch (err) {
    await writer.abort();
    throw err;
  }

  for (const line of formatReport({ workspacePath, rows, walk, selection, trust, includeEnv, history })) print(line);
  for (const relPath of vanished) print(`Vanished during export (not carried): ${relPath}`);
  print(`Source: ${identity?.towerSlug ?? `${hostname} (not connected to Codev Cloud)`}; Claude Code ${claudeVersion ?? 'version unknown (claude --version failed)'}.`);
  print(
    `Wrote ${finished.path} (${formatBytes(finished.archiveBytes)}; ${formatBytes(finished.manifest.uncompressedBytes)} uncompressed), mode 0600.`,
  );
  print(
    "The archive holds the agents' conversations, which may contain secrets that appeared in a session. "
    + 'Treat it as sensitive: move it over a channel you trust, and delete it once imported.',
  );
  return { path: finished.path, manifest: finished.manifest, archiveBytes: finished.archiveBytes, vanished };
}
