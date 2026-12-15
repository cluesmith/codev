/**
 * How Tower hands a new shellper its launch (#1697): two channels, one contract, both ends here.
 *
 * - Standard input carries what the shellper acts on (`ShellperLaunch`): the command, its whole
 *   argument list, its cwd, its whole environment and the terminal size. Tower spawns with a pipe,
 *   writes one JSON document and closes it (`writeShellperLaunch`); the shellper reads it to the
 *   end before anything else (`readShellperLaunch`). Nothing is written to disk.
 * - The command line (`node shellper-main.js <json>`) carries only what identifies the process to
 *   the readers of a process table (`shellper-cmdline.ts` and the sweeps, cleanup and session-holder
 *   checks built on it): `shellperCommandLineConfig`, from the allowlist below and nothing else.
 *   The argument list and environment can hold secrets, and on Windows they made the line too
 *   long to start.
 *
 * The shellper never takes command, args or env from its command line: the copies there are for
 * readers only, so the two channels can never disagree in effect. A shellper started before this
 * change carries the whole config on its command line; readers find the same fields in both.
 */

import { MACHINE_MANAGER_ENV, RETIRED_MACHINE_MANAGER_ENV } from '../agent-farm/utils/machine-manager-identity.js';

/** What the shellper acts on, from standard input alone. */
export interface ShellperLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  replayBufferLines?: number;
  /** Byte ceiling on the replay buffer (#1205). */
  replayBufferBytes?: number;
}

/** What identifies the shellper process; the fields it acts on that are not in `ShellperLaunch`. */
export interface ShellperIdentity {
  socketPath: string;
  /** Windows (Spec 1658): the Tower-instance scope marker, as a pipe name does not contain it. */
  socketDir?: string;
  /** Windows (Spec 1658): the session id reported in WELCOME, and the session job's name. */
  sessionId?: string;
  /** Windows (Spec 1658 Phase 3b): hold the first PTY spawn until Tower's HELLO. */
  deferPty?: boolean;
}

/**
 * The allowlist: environment variables kept on the command line, under `env`, when set. Readers
 * identify an architect's or the Machine Manager's shellper by them (`architect-session-holder.ts`).
 */
const COMMAND_LINE_ENV: readonly string[] = ['CODEV_ARCHITECT_NAME', MACHINE_MANAGER_ENV, RETIRED_MACHINE_MANAGER_ENV];

/**
 * The allowlist: agent session flags kept on the command line, under `args`, each with the argument
 * after it (or joined, `--resume=<id>`). Readers find the holder of a session by them
 * (`sessionIdNeedles`), a shellper whose agent child is dead included.
 */
const COMMAND_LINE_SESSION_FLAGS: readonly string[] = ['--session-id', '--resume'];

/** The session flags in `args`, each with its id, in order; nothing else of the argument list. */
function sessionFlagArgs(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (COMMAND_LINE_SESSION_FLAGS.includes(arg) && i + 1 < args.length) {
      kept.push(arg, args[++i]);
    } else if (COMMAND_LINE_SESSION_FLAGS.some((flag) => arg.startsWith(`${flag}=`))) {
      kept.push(arg);
    }
  }
  return kept;
}

/**
 * The shellper's command-line argument: its identity, `cwd`, and from `launch` only what the
 * allowlist names. The one place that decides what of a launch reaches the command line.
 */
export function shellperCommandLineConfig(identity: ShellperIdentity, launch: Pick<ShellperLaunch, 'cwd' | 'args' | 'env'>): string {
  const config: Record<string, unknown> = { cwd: launch.cwd };
  const env: Record<string, string> = {};
  for (const name of COMMAND_LINE_ENV) {
    const value = launch.env[name];
    if (value !== undefined && value !== '') env[name] = value;
  }
  if (Object.keys(env).length > 0) config.env = env;
  const args = sessionFlagArgs(launch.args);
  if (args.length > 0) config.args = args;
  return JSON.stringify({ ...config, ...identity });
}

/**
 * Tower's end: write the launch document to the shellper's standard input and close it. A write
 * that fails (the shellper ended before reading), or a spawn that gave no standard input at all
 * (Node's spawn failing before it wires stdio), is passed to `onError`: the shellper's own exit, or
 * the spawn's error, is what fails the session.
 */
export function writeShellperLaunch(stdin: NodeJS.WritableStream | null, launch: ShellperLaunch, onError: (err: Error) => void): void {
  if (stdin === null) {
    onError(new Error('the shellper has no standard input'));
    return;
  }
  stdin.on('error', onError);
  stdin.end(JSON.stringify(launch));
}

/**
 * How long a shellper waits for its launch document, or for the next part of one, before it
 * refuses to start. Tower writes it as it spawns, so it is waiting in the pipe; well inside Tower's
 * own wait for the shellper's info, so Tower reports the shellper's reason rather than its own
 * timeout. A document larger than the pipe arrives in parts as Tower's event loop drains it: each
 * part restarts the wait, so a Tower busy for a moment mid-delivery is not taken for none.
 */
export const SHELLPER_LAUNCH_DEADLINE_MS = 5_000;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.values(value).every((item) => typeof item === 'string');
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** The launch document's text, checked field by field. Throws, naming what is wrong. */
export function parseShellperLaunch(text: string): ShellperLaunch {
  if (text.trim() === '') throw new Error('no launch document on standard input');
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`the launch document on standard input is not JSON (${(err as Error).message})`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new Error('the launch document is not a JSON object');
  const d = doc as Record<string, unknown>;
  const wrong: string[] = [];
  if (typeof d.command !== 'string' || d.command === '') wrong.push('command');
  if (!isStringArray(d.args)) wrong.push('args');
  if (typeof d.cwd !== 'string' || d.cwd === '') wrong.push('cwd');
  if (!isStringRecord(d.env)) wrong.push('env');
  if (!isPositiveInteger(d.cols)) wrong.push('cols');
  if (!isPositiveInteger(d.rows)) wrong.push('rows');
  if (d.replayBufferLines !== undefined && !isPositiveInteger(d.replayBufferLines)) wrong.push('replayBufferLines');
  if (d.replayBufferBytes !== undefined && !isPositiveInteger(d.replayBufferBytes)) wrong.push('replayBufferBytes');
  if (wrong.length > 0) throw new Error(`the launch document has no valid ${wrong.join(', ')}`);
  return d as unknown as ShellperLaunch;
}

/**
 * The shellper's end: read standard input to its end and parse the launch document. Rejects, saying
 * why, when the input cannot be read, holds no valid document, or brings nothing for `deadlineMs`
 * before its end.
 */
export function readShellperLaunch(input: NodeJS.ReadableStream, deadlineMs: number = SHELLPER_LAUNCH_DEADLINE_MS): Promise<ShellperLaunch> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const settle = (outcome: () => ShellperLaunch) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        resolve(outcome());
      } catch (err) {
        reject(err as Error);
      }
    };
    const expire = () => settle(() => {
      throw new Error(chunks.length === 0
        ? `no launch document on standard input within ${deadlineMs} ms`
        : `the launch document on standard input stopped arriving (nothing for ${deadlineMs} ms before its end)`);
    });
    let timer = setTimeout(expire, deadlineMs);
    input.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.from(chunk));
      clearTimeout(timer);
      timer = setTimeout(expire, deadlineMs);
    });
    input.on('end', () => settle(() => parseShellperLaunch(Buffer.concat(chunks).toString('utf8'))));
    input.on('error', (err: Error) => settle(() => {
      throw new Error(`standard input could not be read (${err.message})`);
    }));
  });
}
