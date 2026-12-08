/**
 * Spec 2104 (F2, owner's ruling T4): Claude Code's per-folder trust decision, the boolean
 * `projects["<path>"].hasTrustDialogAccepted` in `<home>/.claude.json`.
 *
 * Export records, per known path, only that boolean. This module reads no other key of the
 * file and returns nothing else from it: the file also holds the account, onboarding state
 * and MCP servers, none of which may leave the machine.
 *
 * Import re-applies those decisions only with the person's yes on a terminal
 * ({@link runTrustOffer}): it shows what trusting each folder lets run there, read from disk at
 * the time of asking, then writes that one key, atomically, and reads it back
 * ({@link writeTrustFlags}). Only the CLI makes the offer (`afx workspace import` and
 * `afx workspace start`); Tower and agents never do.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Claude Code's state file, relative to the home directory. */
export const CLAUDE_STATE_FILE = '.claude.json';

export interface TrustFlag {
  path: string;
  trusted: boolean;
}

export interface TrustFlagsRead {
  /** One flag per asked path whose entry holds the boolean, in the order asked. */
  flags: TrustFlag[];
  /** Asked paths with no entry, or an entry without the boolean: nothing is recorded for them. */
  noEntry: string[];
  /** Why the file gave no flags at all (missing, unreadable, malformed); null when it was read. */
  reason: string | null;
}

type ClaudeStateLoad =
  | {
    ok: true;
    file: string;
    raw: string;
    state: Record<string, unknown>;
    /** The `projects` object; undefined when the file has none yet. */
    projects: Record<string, unknown> | undefined;
  }
  | { ok: false; file: string; reason: string };

/**
 * `<home>/.claude.json`, parsed: the one reading of the file both the reader and the writer
 * use. A missing, unreadable or malformed file, or a `projects` that is not an object, gives a
 * reason that never quotes the file's content.
 */
function loadClaudeState(home: string): ClaudeStateLoad {
  const file = join(home, CLAUDE_STATE_FILE);
  const none = (reason: string): ClaudeStateLoad => ({ ok: false, file, reason });

  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // Worded for either machine: the reason travels in the manifest (`trustNotRead`).
    if (code === 'ENOENT') return none(`${file} does not exist (Claude Code had not run under that home)`);
    return none(`${file} could not be read (${code ?? 'unknown error'})`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return none(`${file} is not valid JSON`);
  }
  if (!isPlainObject(parsed)) return none(`${file} does not hold a JSON object`);

  const projects = parsed.projects;
  if (projects !== undefined && !isPlainObject(projects)) return none(`${file} has a "projects" value that is not an object`);
  return { ok: true, file, raw, state: parsed, projects };
}

/**
 * The trust booleans of `paths` in `<home>/.claude.json`. A missing, unreadable or
 * malformed file returns no flags and says why; it is never read as "nothing trusted".
 * The reason never quotes the file's content.
 */
export function readTrustFlags(home: string, paths: readonly string[]): TrustFlagsRead {
  const loaded = loadClaudeState(home);
  if (!loaded.ok) return { flags: [], noEntry: [], reason: loaded.reason };
  const { projects } = loaded;
  if (projects === undefined) return { flags: [], noEntry: [...paths], reason: null };

  const flags: TrustFlag[] = [];
  const noEntry: string[] = [];
  for (const path of paths) {
    const entry = Object.hasOwn(projects, path) ? projects[path] : undefined;
    const value = isPlainObject(entry) ? entry.hasTrustDialogAccepted : undefined;
    if (typeof value === 'boolean') flags.push({ path, trusted: value });
    else noEntry.push(path);
  }
  return { flags, noEntry, reason: null };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ============================================================================
// The write (F2: on yes only)
// ============================================================================

export type TrustWrite =
  /** Nothing was written. */
  | { ok: false; reason: string }
  | {
    ok: true;
    /** Paths whose entry was absent or false and is now written true. */
    changed: string[];
    /** Paths the file already trusted; left as they were. */
    alreadyTrusted: string[];
    /** Paths not trusted when the file was read back (a running Claude Code can rewrite it). */
    notHeld: string[];
    /** Why the file could not be read back; null when it was. Every path is then in `notHeld`. */
    readBackFailed: string | null;
  };

/** Test seams. */
export interface TrustWriteSeams {
  /** Runs after the file is read and before it is replaced, once per attempt: a test changes the file here. */
  beforeReplace?: (attempt: number) => void;
  /** Runs after the rename and before the read-back: a test rewrites the file here, as Claude Code might. */
  afterRename?: () => void;
}

/** How often the write starts over when the file changes between its read and the rename. */
const WRITE_ATTEMPTS = 3;

/** The indent the file is written with, so a rewrite keeps its layout: none for a one-line file. */
function indentOf(raw: string): string | undefined {
  const match = /^\{[ \t]*\r?\n([ \t]+)\S/.exec(raw);
  return match === null ? undefined : match[1];
}

/**
 * Set `hasTrustDialogAccepted` to true for each of `paths` in `<home>/.claude.json` where the
 * entry is absent or false, changing no other key. Refuses, writing nothing, a file that is
 * missing, unreadable, not valid JSON, or whose `projects` (or a path's entry) is not an object.
 *
 * The write is atomic: a temporary file in the same folder as the file (the link's target, when
 * it is a link), with the file's mode, renamed over it. A file that changed since it was read is
 * not overwritten; the write starts over from its new content. The file is then read back, and
 * every path whose value did not hold is returned. When every path is already trusted, nothing
 * is written and the file stays byte-identical.
 */
export function writeTrustFlags(home: string, paths: readonly string[], seams: TrustWriteSeams = {}): TrustWrite {
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
    const loaded = loadClaudeState(home);
    if (!loaded.ok) return { ok: false, reason: loaded.reason };
    const { file, raw, state } = loaded;
    const projects = loaded.projects ?? {};

    const changed: string[] = [];
    const alreadyTrusted: string[] = [];
    for (const path of paths) {
      const entry = Object.hasOwn(projects, path) ? projects[path] : undefined;
      if (entry === undefined) {
        projects[path] = { hasTrustDialogAccepted: true };
        changed.push(path);
      } else if (!isPlainObject(entry)) {
        return { ok: false, reason: `${file} has an entry for ${path} that is not an object` };
      } else if (entry.hasTrustDialogAccepted === true) {
        alreadyTrusted.push(path);
      } else {
        entry.hasTrustDialogAccepted = true;
        changed.push(path);
      }
    }
    if (changed.length === 0) return { ok: true, changed, alreadyTrusted, notHeld: [], readBackFailed: null };
    if (loaded.projects === undefined) state.projects = projects;

    const text = JSON.stringify(state, null, indentOf(raw)) + (raw.endsWith('\n') ? '\n' : '');
    seams.beforeReplace?.(attempt);
    let replaced: boolean;
    try {
      replaced = replaceIfUnchanged(file, raw, text);
    } catch (err) {
      return { ok: false, reason: `${file} could not be written (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})` };
    }
    if (!replaced) continue;

    seams.afterRename?.();
    const back = readTrustFlags(home, paths);
    if (back.reason !== null) return { ok: true, changed, alreadyTrusted, notHeld: [...paths], readBackFailed: back.reason };
    const held = new Set(back.flags.filter((f) => f.trusted).map((f) => f.path));
    return { ok: true, changed, alreadyTrusted, notHeld: paths.filter((p) => !held.has(p)), readBackFailed: null };
  }
  return { ok: false, reason: `${join(home, CLAUDE_STATE_FILE)} kept changing while it was being written (a running Claude Code may be rewriting it); nothing was written` };
}

/**
 * Write `text` to a temporary file beside `file`'s target, with its mode, and rename it over the
 * target, unless the target no longer holds `expected`: then remove the temporary file and
 * return false. Throws when the folder cannot be written.
 */
function replaceIfUnchanged(file: string, expected: string, text: string): boolean {
  const target = realpathSync(file);
  const mode = statSync(target).mode & 0o7777;
  const temp = join(dirname(target), `.${basename(target)}.codev-trust-${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(temp, text, { mode, flag: 'wx' });
  try {
    chmodSync(temp, mode); // the umask may have narrowed it
    if (readFileSync(target, 'utf-8') !== expected) {
      unlinkSync(temp);
      return false;
    }
    renameSync(temp, target);
    return true;
  } catch (err) {
    try {
      unlinkSync(temp);
    } catch {
      // Already renamed or removed.
    }
    throw err;
  }
}

// ============================================================================
// What trusting a folder lets run there (F2), read when the offer is made
// ============================================================================

/** A folder's own MCP server file, relative to it. */
export const PROJECT_MCP_FILE = '.mcp.json';
/** A folder's own Claude Code settings files, relative to it, which can hold hooks. */
export const PROJECT_SETTINGS_FILES: readonly string[] = [join('.claude', 'settings.json'), join('.claude', 'settings.local.json')];

export type ConfigRead<T> =
  | { state: 'absent' }
  | { state: 'read'; items: T[] }
  /** Present, but not read in full: never shown as "none". */
  | { state: 'unreadable'; reason: string };

export interface HookCommand {
  event: string;
  /** The hook group's matcher; null when it has none. */
  matcher: string | null;
  /** The command it runs; for a hook that is not a command, its type in parentheses. */
  command: string;
}

export interface TrustOfferEntry {
  path: string;
  /** False when nothing is at the path on this machine. */
  exists: boolean;
  /** The MCP server names in the folder's `.mcp.json`. */
  mcpServers: ConfigRead<string>;
  /** The hooks in each of the folder's settings files, in {@link PROJECT_SETTINGS_FILES} order. */
  hooks: { file: string; read: ConfigRead<HookCommand> }[];
}

type JsonFileRead = { state: 'absent' } | { state: 'read'; value: Record<string, unknown> } | { state: 'unreadable'; reason: string };

function readJsonFile(file: string): JsonFileRead {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { state: 'absent' };
    return { state: 'unreadable', reason: `it could not be read (${code ?? 'unknown error'})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: 'unreadable', reason: 'it is not valid JSON' };
  }
  if (!isPlainObject(parsed)) return { state: 'unreadable', reason: 'it does not hold a JSON object' };
  return { state: 'read', value: parsed };
}

function mcpServersIn(folder: string): ConfigRead<string> {
  const read = readJsonFile(join(folder, PROJECT_MCP_FILE));
  if (read.state !== 'read') return read;
  const servers = read.value.mcpServers;
  if (servers === undefined) return { state: 'read', items: [] };
  if (!isPlainObject(servers)) return { state: 'unreadable', reason: 'its "mcpServers" is not an object' };
  return { state: 'read', items: Object.keys(servers) };
}

/** Claude Code's hooks shape: `{ <event>: [ { matcher?, hooks: [ { type, command } ] } ] }`. */
function hooksIn(file: string): ConfigRead<HookCommand> {
  const read = readJsonFile(file);
  if (read.state !== 'read') return read;
  const hooks = read.value.hooks;
  if (hooks === undefined) return { state: 'read', items: [] };
  const unexpected = (where: string): ConfigRead<HookCommand> => ({ state: 'unreadable', reason: `${where} is not in the shape Codev reads` });
  if (!isPlainObject(hooks)) return unexpected('"hooks"');

  const items: HookCommand[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) return unexpected(`hooks.${event}`);
    for (const group of groups) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) return unexpected(`a hooks.${event} entry`);
      const matcher = typeof group.matcher === 'string' && group.matcher !== '' ? group.matcher : null;
      for (const hook of group.hooks) {
        if (!isPlainObject(hook) || typeof hook.type !== 'string') return unexpected(`a hooks.${event} hook`);
        if (hook.type === 'command') {
          if (typeof hook.command !== 'string') return unexpected(`a hooks.${event} command hook`);
          items.push({ event, matcher, command: hook.command });
        } else {
          items.push({ event, matcher, command: `(a ${hook.type} hook)` });
        }
      }
    }
  }
  return { state: 'read', items };
}

function folderExists(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * For each of `paths`, what trusting that folder lets Claude Code run there: the MCP server names
 * in its `.mcp.json`, and the hook events with their commands in its `.claude/settings.json` and
 * `.claude/settings.local.json`. Read from disk now, at the time of asking.
 */
export function trustOfferListing(paths: readonly string[]): TrustOfferEntry[] {
  return paths.map((path) => {
    if (!folderExists(path)) {
      return { path, exists: false, mcpServers: { state: 'absent' }, hooks: [] };
    }
    return {
      path,
      exists: true,
      mcpServers: mcpServersIn(path),
      hooks: PROJECT_SETTINGS_FILES.map((file) => ({ file, read: hooksIn(join(path, file)) })),
    };
  });
}

const LOOK_BEFORE_ANSWERING = 'look at the file before you answer';

/** The listing as the person reads it, above the question. */
export function formatTrustOffer(entries: readonly TrustOfferEntry[]): string[] {
  const lines = [
    "The source's Claude Code had trusted these folders. Trusting a folder lets what its own files configure run there; "
    + 'read from this machine now:',
  ];
  for (const entry of entries) {
    lines.push(`  ${entry.path}`);
    if (!entry.exists) {
      lines.push('    nothing is at this path on this machine');
      continue;
    }
    const mcp = entry.mcpServers;
    if (mcp.state === 'absent') lines.push(`    MCP servers (${PROJECT_MCP_FILE}): none (no such file)`);
    else if (mcp.state === 'unreadable') lines.push(`    MCP servers (${PROJECT_MCP_FILE}): not read, ${mcp.reason}; ${LOOK_BEFORE_ANSWERING}`);
    else lines.push(`    MCP servers (${PROJECT_MCP_FILE}): ${mcp.items.length === 0 ? 'none' : mcp.items.join(', ')}`);
    for (const { file, read } of entry.hooks) {
      if (read.state === 'absent') lines.push(`    Hooks (${file}): none (no such file)`);
      else if (read.state === 'unreadable') lines.push(`    Hooks (${file}): not read, ${read.reason}; ${LOOK_BEFORE_ANSWERING}`);
      else if (read.items.length === 0) lines.push(`    Hooks (${file}): none`);
      else {
        lines.push(`    Hooks (${file}):`);
        for (const h of read.items) lines.push(`      ${h.event}${h.matcher === null ? '' : ` [${h.matcher}]`}: ${h.command}`);
      }
    }
  }
  return lines;
}

// ============================================================================
// The offer
// ============================================================================

/** The question, as the spec words it, defaulting to No. */
export const TRUST_QUESTION = 'Re-apply these Claude Code trust decisions on this machine? [y/N] ';

export interface TrustOfferIo {
  /** Whether a person can answer: stdin and stdout are both terminals. */
  interactive: boolean;
  /** Asks the question and returns the answer as typed. */
  ask: (question: string) => Promise<string>;
  print: (line: string) => void;
}

/** Why the answer was not recorded, or null when it was. */
type Recorded = string | null;

export type TrustOfferOutcome =
  /** Not asked; the offer stays pending. */
  | { kind: 'pending'; reason: string }
  | { kind: 'declined'; recordFailed: Recorded }
  | { kind: 'applied'; write: Extract<TrustWrite, { ok: true }>; recordFailed: Recorded }
  /** Yes, but the file could not be written; nothing was. */
  | { kind: 'not-written'; reason: string; recordFailed: Recorded };

export interface TrustOfferInput {
  home: string;
  /** The paths the source had trusted, from the import record. */
  paths: readonly string[];
  io: TrustOfferIo;
  /** Records the answer, yes or no, at `at` (ISO 8601); throws when it was not recorded. */
  record: (at: string) => Promise<void>;
  now?: () => Date;
  seams?: TrustWriteSeams;
}

/** Why the offer cannot be made now, or null when it can: a terminal, and a state file a yes can write. */
function offerBlocker(home: string, interactive: boolean): string | null {
  if (!interactive) return 'it is made only in your terminal, and stdin and stdout here are not both one';
  const loaded = loadClaudeState(home);
  return loaded.ok ? null : loaded.reason;
}

/**
 * The offer (F2), made once: only on a terminal, and only when this machine's
 * `<home>/.claude.json` can take the write (Claude Code has run here and the file reads as its
 * state). Otherwise it is not asked, stays pending, and says why. It lists, per path, what
 * trusting lets run there, read now; asks {@link TRUST_QUESTION}, default No; on yes writes the
 * flags; and records the answer, yes or no, after any write.
 */
export async function runTrustOffer(input: TrustOfferInput): Promise<TrustOfferOutcome> {
  const { home, paths, io } = input;
  if (paths.length === 0) throw new Error('runTrustOffer needs at least one path');
  const print = io.print;
  const shown = paths.join(', ');

  const blocker = offerBlocker(home, io.interactive);
  if (blocker !== null) {
    print(`Trust: the offer to re-apply the source's Claude Code trust decisions for ${shown} is kept for the next `
      + `\`afx workspace start\` of this workspace, run in your terminal (${blocker}).`);
    return { kind: 'pending', reason: blocker };
  }

  for (const line of formatTrustOffer(trustOfferListing(paths))) print(line);
  const answer = await io.ask(TRUST_QUESTION);
  const yes = /^y(es)?$/i.test(answer.trim());

  let outcome: TrustOfferOutcome;
  if (!yes) {
    print("Trust: not re-applied. Claude Code will ask about each folder in the agent's terminal.");
    outcome = { kind: 'declined', recordFailed: null };
  } else {
    const write = writeTrustFlags(home, paths, input.seams);
    if (!write.ok) {
      print(`Trust: not re-applied: ${write.reason}. Nothing was written; Claude Code will ask about each folder in the agent's terminal.`);
      outcome = { kind: 'not-written', reason: write.reason, recordFailed: null };
    } else {
      const file = join(home, CLAUDE_STATE_FILE);
      if (write.changed.length > 0) print(`Trust: re-applied in ${file} for ${write.changed.join(', ')}.`);
      if (write.alreadyTrusted.length > 0) print(`Trust: already trusted here, left as it was: ${write.alreadyTrusted.join(', ')}.`);
      if (write.readBackFailed !== null) {
        print(`Trust: ${file} could not be read back (${write.readBackFailed}), so whether the decisions held is unknown; `
          + "if Claude Code asks about a folder, answer it in the agent's terminal.");
      } else if (write.notHeld.length > 0) {
        print(`Trust: did not hold when ${file} was read back, so Claude Code will ask about it: ${write.notHeld.join(', ')} `
          + '(a running Claude Code may have rewritten the file).');
      }
      outcome = { kind: 'applied', write, recordFailed: null };
    }
  }

  try {
    await input.record((input.now ?? (() => new Date()))().toISOString());
  } catch (err) {
    const reason = (err as Error).message;
    print(`Trust: the answer could not be recorded (${reason}); the offer will be made again at the next \`afx workspace start\`.`);
    return { ...outcome, recordFailed: reason };
  }
  return outcome;
}
