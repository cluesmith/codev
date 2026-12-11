/**
 * Spec 2178 (R5, R6): a builder's launch record, `.builder-launch.json` in its worktree.
 *
 * A builder's row does not survive `afx workspace stop` (finding 3), so its record lives with its
 * worktree: `{ "version": 1, "profile", "command", "harness" }`, the record every start keeps.
 * `afx spawn` writes it before the launch script, and `--resume` (so `afx workspace recover`),
 * `afx refresh` and the mailbox read it, never current config. The `.builder-` prefix makes it spawn
 * scaffold, as `.builder-prompt.txt` is.
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellWord } from '../../lib/shell-quote.js';
import { expandEnvVars } from './config.js';
import type { HarnessProvider } from './harness.js';
import type { AgentLaunchFields } from '@cluesmith/codev-types';
import { checkedLaunchRecord, commandText, launchFieldsOf, type LaunchRecord } from './launch-profiles.js';

/** The record's file, at the worktree's root. */
export const BUILDER_LAUNCH_FILE = '.builder-launch.json';

/** The record format this version of Codev writes and reads. */
const RECORD_VERSION = 1;

/**
 * A worktree's record: read, absent (an older worktree, R6, or one disowned by import), or present but
 * not one Codev wrote.
 */
export type BuilderLaunchRead =
  | { record: LaunchRecord }
  | { missing: true }
  | { unreadable: string; file: string };

/** What a builder runs at a spawn: its record, the provider that drives it, and the launch script's command. */
export interface BuilderLaunch {
  record: LaunchRecord;
  provider: HarnessProvider;
  /** The command as the launch script runs it ({@link scriptCommandFor}). */
  scriptCommand: string;
}

/** The record file of `worktree`. */
export function builderLaunchPath(worktree: string): string {
  return join(worktree, BUILDER_LAUNCH_FILE);
}

/**
 * A record file's text, read back: the record, or why it is not one Codev writes (not JSON,
 * another version, or a record `checkedLaunchRecord` refuses). `file` names it in the reason. One
 * disowned by import ({@link disownDefaultRecord}) is no record here.
 */
export function parseBuilderLaunchRecord(text: string, file: string): BuilderLaunchRead {
  try {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`${file}: not JSON`);
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${file}: not a JSON object`);
    const obj = value as Record<string, unknown>;
    if (obj.version !== RECORD_VERSION) {
      throw new Error(`${file}: "version" is ${JSON.stringify(obj.version) ?? 'missing'}, not ${RECORD_VERSION}`);
    }
    if (obj.disowned === true) return { missing: true };
    return { record: checkedLaunchRecord({ profile: obj.profile, command: obj.command, harness: obj.harness }, file) };
  } catch (err) {
    return { unreadable: (err as Error).message, file };
  }
}

/**
 * Read `worktree`'s record. Missing only when the file does not exist: a file that exists but cannot
 * be read is unreadable, never taken for an older worktree (which would resume on the default).
 */
export function readBuilderLaunchRecord(worktree: string): BuilderLaunchRead {
  const file = builderLaunchPath(worktree);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { missing: true };
    return { unreadable: `${file}: ${(err as Error).message}`, file };
  }
  return parseBuilderLaunchRecord(text, file);
}

/**
 * `worktree`'s builder as Tower serves it and `afx status` prints it (R7): one read of its record
 * file. No file is unrecorded; a file that cannot be read says why, never unrecorded.
 */
export function builderLaunchFields(worktree: string): Required<AgentLaunchFields> {
  const read = readBuilderLaunchRecord(worktree);
  if ('record' in read) return launchFieldsOf(read.record);
  if ('missing' in read) return launchFieldsOf(undefined);
  return launchFieldsOf({ unreadable: read.unreadable });
}

/**
 * Write `record` as `worktree`'s record: to a temporary file beside it, then renamed over it, so a
 * reader sees the old record or the new one, never part of one.
 */
export function writeBuilderLaunchRecord(worktree: string, record: LaunchRecord): void {
  writeRecordFile(worktree, { version: RECORD_VERSION, profile: record.profile, command: record.command, harness: record.harness });
}

/**
 * Disown `worktree`'s record if it is a default's: `afx workspace import` does, as it came from
 * another machine, whose `shell.builder` it names. The worktree reads as having no record until a
 * start here writes one. The file stays, so git status reads as it did at the source (Spec 2104).
 */
export function disownDefaultRecord(worktree: string): void {
  const read = readBuilderLaunchRecord(worktree);
  if (!('record' in read) || read.record.profile !== 'default') return;
  writeRecordFile(worktree, { version: RECORD_VERSION, ...read.record, disowned: true });
}

function writeRecordFile(worktree: string, content: Record<string, unknown>): void {
  const file = builderLaunchPath(worktree);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(content, null, 2)}\n`);
  renameSync(temporary, file);
}

/**
 * The command a builder's launch script runs for `record`. A `default` record's text is a shell line,
 * expanded and run as the default always has been (`$VAR` still expands). A profile's or one-off's
 * words are argv: each is written as `shellWord` writes it (bare when only `[A-Za-z0-9_@%+=:,./-]`
 * make it up, else single-quoted), so the builder's process receives the same argv an architect's
 * does (R1).
 */
export function scriptCommandFor(record: LaunchRecord): string {
  if (!Array.isArray(record.command)) return expandEnvVars(commandText(record.command));
  return record.command.map(shellWord).join(' ');
}

/** The launch for `record`, driven by `provider`. */
export function builderLaunchOf(record: LaunchRecord, provider: HarnessProvider): BuilderLaunch {
  return { record, provider, scriptCommand: scriptCommandFor(record) };
}
