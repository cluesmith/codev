/**
 * The hold (Spec 1448): a recorded "this worktree is in use", stored as a git worktree lock.
 *
 * The lock lives in git's administrative directory for the worktree, so nothing run inside the
 * worktree (`git clean`, `git stash -u`) can remove it, `git worktree list` shows it, and git
 * itself refuses `git worktree remove --force` on a locked worktree. Codev writes the lock's
 * reason as one line of JSON naming who set it, when, and why. A lock whose reason is not
 * exactly that shape is a **foreign** hold: set outside Codev, it blocks the same way.
 *
 * Every git call passes its arguments as an argv array; the reason reaches git as one element.
 * Holds are read with `git worktree list --porcelain`, which prints lock reasons from git 2.31.
 */

import { basename, dirname, join } from 'node:path';
import { parseWorktreeList, type WorktreeEntry } from '../../commands/check/roots.js';
import { UNPRINTABLE_CHAR } from './unprintable.js';
import { comparablePath } from './builder-scaffold.js';
import { gitArgv, gitComplaint } from './git-argv.js';

export interface HoldRecord {
  /** `architect:<name>`, or `human` when no agent identity resolves. */
  by: string;
  /** ISO-8601 UTC time the hold was set. */
  at: string;
  reason: string;
}

export type ParsedHold = { kind: 'codev'; record: HoldRecord } | { kind: 'foreign'; text: string };

export const HOLD_REASON_MAX = 200;

/** The record's keys, in the order they are written. */
const RECORD_KEYS = ['codevHold', 'by', 'at', 'reason'] as const;

/** A setter spelling that reads back from a record: `human`, or `architect:` and a printable name. */
export function isSetterSpelling(by: string): boolean {
  return /^(human|architect:\S+)$/.test(by) && !UNPRINTABLE_CHAR.test(by);
}

/** Why `text` cannot be a hold's reason, or null when it can. */
export function validateHoldReason(text: string): string | null {
  if (text.trim() === '') return 'a hold needs a reason (--reason "<why the worktree is in use>")';
  const length = [...text].length;
  if (length > HOLD_REASON_MAX) return `the reason is ${length} characters; at most ${HOLD_REASON_MAX} are allowed`;
  if (/[\r\n\u2028\u2029]/.test(text)) return 'the reason must be one line';
  if (UNPRINTABLE_CHAR.test(text)) return 'the reason contains a control character or a bidirectional override';
  return null;
}

/** The lock reason for a hold: one line of JSON. */
export function formatHoldReason(record: HoldRecord): string {
  return JSON.stringify({ codevHold: 1, by: record.by, at: record.at, reason: record.reason });
}

/** Now, as the record spells a time: ISO-8601 UTC to the second. */
export function holdTimestamp(now: Date = new Date()): string {
  return now.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Whether `at` is a time spelled exactly as `holdTimestamp` writes one, naming a real instant. */
function isHoldTimestamp(at: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(at)) return false;
  const ms = Date.parse(at);
  return !Number.isNaN(ms) && holdTimestamp(new Date(ms)) === at;
}

/** A lock's reason as a hold: Codev's record when it is exactly that shape, foreign otherwise. */
export function parseHold(lockText: string): ParsedHold {
  const foreign: ParsedHold = { kind: 'foreign', text: lockText };
  let value: unknown;
  try {
    value = JSON.parse(lockText);
  } catch {
    return foreign;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return foreign;
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object);
  if (keys.length !== RECORD_KEYS.length || !RECORD_KEYS.every((k) => keys.includes(k))) return foreign;
  const { codevHold, by, at, reason } = object;
  if (codevHold !== 1 || typeof by !== 'string' || typeof at !== 'string' || typeof reason !== 'string') return foreign;
  if (!isSetterSpelling(by) || !isHoldTimestamp(at) || validateHoldReason(reason) !== null) return foreign;
  return { kind: 'codev', record: { by, at, reason } };
}

/**
 * Text safe to print: control characters and bidirectional overrides are shown as `\uXXXX`
 * escapes. A foreign lock's reason is anyone's text, and printed raw an escape sequence could
 * rewrite the terminal.
 */
export function printable(text: string): string {
  return text.replace(new RegExp(UNPRINTABLE_CHAR.source, 'g'), (ch) => `\\u${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`);
}

/** One line naming a hold, as cleanup's reasons and the hold commands print it. */
export function describeHold(hold: ParsedHold): string {
  if (hold.kind === 'codev') return `hold set by ${hold.record.by} at ${hold.record.at}: ${hold.record.reason}`;
  return `locked outside Codev: ${hold.text === '' ? '(no reason given)' : printable(hold.text)}`;
}

// ---------------------------------------------------------------------------
// Reading git's worktree list
// ---------------------------------------------------------------------------

export type WorktreeListRead =
  | { ok: true; mainRoot: string; entries: WorktreeEntry[] }
  | { ok: false; reason: string };

/**
 * `git worktree list --porcelain`, run in `cwd`. Git lists the main worktree first, so its path
 * is the main checkout wherever the command runs. A failed read says so; it is never an empty
 * list.
 */
export async function readWorktreeList(cwd: string): Promise<WorktreeListRead> {
  const result = await gitArgv(['worktree', 'list', '--porcelain'], cwd);
  if (result.exitCode !== 0) return { ok: false, reason: `git worktree list failed: ${gitComplaint(result)}` };
  const entries = parseWorktreeList(result.stdout);
  const main = entries[0];
  if (!main) return { ok: false, reason: 'git worktree list returned no worktrees' };
  if (main.bare) return { ok: false, reason: `the main worktree ${main.path} is a bare repository` };
  return { ok: true, mainRoot: main.path, entries };
}

/** The listed worktrees whose directory is (or was) directly under `<mainRoot>/.builders/`. */
export function builderWorktrees(list: { mainRoot: string; entries: WorktreeEntry[] }): WorktreeEntry[] {
  const buildersDir = comparablePath(join(list.mainRoot, '.builders'));
  return list.entries.slice(1).filter((e) => comparablePath(dirname(e.path)) === buildersDir);
}

export interface HeldWorktree {
  /** The worktree's path, as git lists it. */
  path: string;
  /** Its directory name under `.builders/`. */
  key: string;
  hold: ParsedHold;
}

export type HoldsRead = { ok: true; mainRoot: string; holds: HeldWorktree[] } | { ok: false; reason: string };

/**
 * Every locked worktree under `.builders/`, with its hold, ordered by directory name (git lists
 * worktrees in its directory-read order, which differs by file system). One git call; local,
 * no network.
 */
export async function readHolds(cwd: string): Promise<HoldsRead> {
  const list = await readWorktreeList(cwd);
  if (!list.ok) return list;
  const holds = builderWorktrees(list)
    .filter((e) => e.locked !== undefined)
    .map((e) => ({ path: e.path, key: basename(e.path), hold: parseHold(e.locked!) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { ok: true, mainRoot: list.mainRoot, holds };
}

// ---------------------------------------------------------------------------
// Setting and lifting
// ---------------------------------------------------------------------------

export type HoldWrite = { ok: true } | { ok: false; reason: string };

/** `git worktree lock --reason <record> -- <path>`. Git refuses a worktree that is already locked. */
export async function setHold(mainRoot: string, worktreePath: string, record: HoldRecord): Promise<HoldWrite> {
  const result = await gitArgv(['worktree', 'lock', '--reason', formatHoldReason(record), '--', worktreePath], mainRoot);
  return result.exitCode === 0 ? { ok: true } : { ok: false, reason: gitComplaint(result) };
}

/** `git worktree unlock -- <path>`. */
export async function liftHold(mainRoot: string, worktreePath: string): Promise<HoldWrite> {
  const result = await gitArgv(['worktree', 'unlock', '--', worktreePath], mainRoot);
  return result.exitCode === 0 ? { ok: true } : { ok: false, reason: gitComplaint(result) };
}

/** The lock git now reports for `worktreePath` (null when unlocked), read back after a change. */
export async function currentLock(mainRoot: string, worktreePath: string): Promise<{ ok: true; locked: string | null } | { ok: false; reason: string }> {
  const list = await readWorktreeList(mainRoot);
  if (!list.ok) return list;
  const wanted = comparablePath(worktreePath);
  const entry = list.entries.find((e) => comparablePath(e.path) === wanted);
  if (!entry) return { ok: false, reason: `git no longer lists ${worktreePath}` };
  return { ok: true, locked: entry.locked ?? null };
}
