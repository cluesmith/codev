/**
 * Issue #2113: opt-in reporting of the owner's time to Codev Cloud, so that one figure per workspace
 * can be kept across a person's Towers and across weeks.
 *
 * Off unless `tower.reportTime` is true in `~/.codev/config.json`. While it is on and this Tower is
 * connected to the service, a pass after each 6-minute block boundary sends what is owed:
 * `POST {server}/api/towers/time` with the Tower's API key, sent as the peer calls send it, carrying
 * the rows of `owner_input_blocks` (`owner-time.ts`) that have input, belong to a block that has
 * closed and have no sent mark, at most 500 a call. Raw counts, never minutes: the service sums them
 * per (block, workspace) across the person's Towers and applies Spec 2093 R4's rule once.
 *
 * A row's workspace is sent by its address name (Spec 1940), null for input in no workspace. A
 * workspace listed in `tower.reportTimeExclude`, by its address name or its directory name, is never
 * sent: the list is read on every pass, so a block sent before its workspace was listed is not sent
 * again when its count changes. A listed workspace's rows are not kept for sending, but pruned at
 * 25 h like every row while reporting is off (`unsentKeeping`), so taking it off the list sends at
 * most the last 25 h, never the listed period. A workspace with no address name the service can take (two running
 * workspaces share a directory name; a name past 255 characters or with a control character) is owed
 * and waits until it has one.
 *
 * The answers, as agreed with the service (issue #2113, "Contract details"):
 * - 200 `{ accepted: n }`, n the call's rows: they are marked sent. The service upserts, so a resend
 *   is harmless.
 * - 400 `{ error: "bad-row", index, reason }`: nothing of the call was stored. `too-old`: the row is
 *   dropped (marked refused); `future`: it is kept for a later pass; `malformed`, `off-grid`: a
 *   defect here, so it is marked refused and logged. Any other reason (the service will add some,
 *   such as `too-many-workspaces`) is handled as `malformed` is, but logged only as a sanitized code
 *   and not as a defect here. The rest is sent again, never the same call.
 *   Refusals as `future` on several passes in a row say this Tower's clock runs ahead. Each refusal
 *   costs a call, so a call whose rows are all refused takes one call per row, once (a 429 then
 *   spaces them).
 * - 400 `{ error: "malformed" }` (or another 400 this Tower cannot read, a bad-row with no usable
 *   index among them): a defect here. Logged; nothing is sent until Tower starts again.
 * - 401: the key is refused. Nothing is sent until the connection to the service changes.
 * - 413: the call is split in halves until it fits; the next pass starts at 500 again.
 * - 429, 503: no call before its Retry-After (a block when it has none), whatever the body says and
 *   however long, hours or days; then what is owed is sent. The status says when the next try is,
 *   and for a 429 `{ error: "account-full" }` that the account's store is full.
 * - 404: the service does not take reports yet. Nothing is lost; no call for an hour. Logged once.
 *
 * Log lines carry errors, never a count, a workspace name or a path.
 */

import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { TimeReporting } from '@cluesmith/codev-types';
import { loadMachineConfig } from '../../lib/config.js';
import { getGlobalDb } from '../db/index.js';
import { readCloudConfig } from '../lib/cloud-config.js';
import type { InputBlockRow } from '../lib/owner-minutes.js';
import { USAGE_BLOCK_MS, blockStartOf } from '../lib/usage-window.js';
import { isSecureCloud } from '../peer/cloud-client.js';
import { getRegisteredWorkspaces } from '../state.js';
import { workspaceAddressName } from '../utils/workspace-address.js';
import { OWNER_INPUT_UNSENT_RETENTION_MS, type UnsentKeeping } from './owner-time.js';
import { runningWorkspacePaths } from './tower-messages.js';

export const TIME_REPORT_PATH = '/api/towers/time';
/** The most rows one call carries. */
export const TIME_REPORT_MAX_ROWS = 500;
/** After a 404, no call for this long. */
export const TIME_REPORT_ABSENT_WAIT_MS = 60 * 60 * 1000;
/** Each call's answer, body included, within this. */
export const TIME_REPORT_CALL_TIMEOUT_MS = 20_000;
/** A pass runs this long after each block boundary, when the record has saved the block that closed. */
export const TIME_REPORT_PASS_DELAY_MS = 30_000;
/** Passes in a row with a row refused as `future` before the status says the clock runs ahead. */
export const CLOCK_AHEAD_PASSES = 3;
/** The longest workspace name the service takes. */
export const MAX_WORKSPACE_NAME_LENGTH = 255;
/** A refused row's sent mark: never sent again. */
const REFUSED = 0;
/** The longest refusal reason code a log line carries. */
export const MAX_REASON_CODE_LENGTH = 40;

export const NOT_CONNECTED = 'this Tower is not connected to Codev Cloud';
export const INSECURE = "Codev Cloud's address is not https, so nothing is sent to it";
export const UNNAMED_WAITING =
  'a workspace with no address name waits for one before its blocks are sent (afx workspace name <name>)';
export const CLOCK_AHEAD = "Codev Cloud refuses blocks as in the future: this Tower's clock seems to run ahead";
export const ABSENT = 'Codev Cloud does not take time reports yet';
export const KEY_REFUSED = "Codev Cloud refused this Tower's key; nothing is sent until its connection to Codev Cloud changes";
export const DEFECT = 'Codev Cloud could not read what Tower sent, a defect in Tower; nothing is sent until Tower starts again';
export const ACCOUNT_FULL = "Codev Cloud says your account's store is full, so it takes no more time reports for now";
export const SEND_LESS = 'Codev Cloud asked Tower to send less often';
export const UNAVAILABLE = 'Codev Cloud is unavailable';

/** The bad-row reasons this Tower knows. Any other is handled as `malformed` is. */
const KNOWN_DEFECT_REASONS = new Set(['malformed', 'off-grid']);

/**
 * A refusal's reason as a log line may carry it: lowercase letters and hyphens, at most 40 of them;
 * anything else is `unrecognized`. Never the service's raw text.
 */
export function reasonCode(reason: unknown): string {
  return typeof reason === 'string' && /^[a-z-]+$/.test(reason) ? reason.slice(0, MAX_REASON_CODE_LENGTH) : 'unrecognized';
}

/** What the setting says, read on every pass. */
export interface TimeReportSettings {
  on: boolean;
  /** Lower-cased. */
  exclude: ReadonlySet<string>;
}

/** Where to send, the key, and the connection's identity: a refused key waits for it to change. */
export interface TimeReportConnection {
  serverUrl: string;
  apiKey: string;
  /** The tunnel session's id: a reconnect, like a new key or server, is a new connection. */
  sessionId: string;
}

/** A workspace's address name (null when it has none) and its directory name, lower-cased. */
export interface WorkspaceNames {
  addressName: string | null;
  directoryName: string;
}

/** A row of the record with its sent mark: null unsent, 0 refused for good, else when it was accepted. */
export interface MarkedRow extends InputBlockRow {
  sentAt: number | null;
}

export interface TimeReportStore {
  /**
   * The rows with input of every block in [since, before) that has an unsent one, sent rows
   * included: two workspaces with one address name are one row on the wire, so a resend must carry
   * the whole sum.
   */
  readOwed(since: number, before: number): MarkedRow[];
  /** Mark each row that still has the count sent: when it was accepted (epoch ms), or 0, refused for good. */
  mark(rows: readonly InputBlockRow[], sentAt: number): void;
  /** When the service last accepted a row the record still holds; null for none. */
  lastAccepted(): number | null;
}

interface StoredRow {
  block_start: number;
  workspace_path: string | null;
  inputs: number;
  sent_at: number | null;
}

export function sqliteTimeReportStore(db: () => Database.Database): TimeReportStore {
  return {
    readOwed(since, before) {
      return (db()
        .prepare(
          `SELECT block_start, workspace_path, inputs, sent_at FROM owner_input_blocks
           WHERE inputs > 0 AND block_start >= ? AND block_start < ? AND block_start IN (
             SELECT block_start FROM owner_input_blocks WHERE sent_at IS NULL AND inputs > 0 AND block_start >= ? AND block_start < ?)`,
        )
        .all(since, before, since, before) as StoredRow[])
        .map((row) => ({ blockStart: row.block_start, workspacePath: row.workspace_path, inputs: row.inputs, sentAt: row.sent_at }));
    },
    mark(rows, sentAt) {
      const handle = db();
      const update = handle.prepare(
        'UPDATE owner_input_blocks SET sent_at = ? WHERE block_start = ? AND workspace_path IS ? AND inputs = ? AND sent_at IS NULL',
      );
      handle.transaction(() => {
        for (const row of rows) update.run(sentAt, row.blockStart, row.workspacePath, row.inputs);
      })();
    },
    lastAccepted() {
      const row = db().prepare('SELECT MAX(sent_at) AS at FROM owner_input_blocks WHERE sent_at > 0').get() as { at: number | null };
      return row.at;
    },
  };
}

/** One row of a call, and the rows of the record it stands for. */
export interface OwedRow {
  blockStart: number;
  workspace: string | null;
  inputs: number;
  rows: InputBlockRow[];
}

/** Can the service take this name: 1 to 255 characters, no control characters. */
function sendableName(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name.length >= 1 && name.length <= MAX_WORKSPACE_NAME_LENGTH && !/[\u0000-\u001f\u007f-\u009f]/.test(name);
}

/** Is a workspace listed in `tower.reportTimeExclude`, by its directory name or its address name. */
function isListed(names: WorkspaceNames, exclude: ReadonlySet<string>): boolean {
  return exclude.has(names.directoryName) || (names.addressName !== null && exclude.has(names.addressName));
}

/**
 * What is owed: per (block, address name), the sum of its rows, for each with an unsent row, with
 * the rows it stands for; leaving out listed workspaces and rows refused for good. And the blocks
 * whose unsent rows wait for an address name.
 */
export function owedRows(
  rows: readonly MarkedRow[],
  exclude: ReadonlySet<string>,
  namesOf: (workspacePath: string) => WorkspaceNames,
): { sendable: OwedRow[]; waiting: Set<number> } {
  const names = new Map<string, WorkspaceNames>();
  const byKey = new Map<string, OwedRow & { unsent: boolean }>();
  const waiting = new Set<number>();
  for (const row of rows) {
    if (row.sentAt === REFUSED) continue;
    let workspace: string | null = null;
    if (row.workspacePath !== null) {
      let own = names.get(row.workspacePath);
      if (own === undefined) names.set(row.workspacePath, (own = namesOf(row.workspacePath)));
      if (isListed(own, exclude)) continue;
      if (own.addressName === null || !sendableName(own.addressName)) {
        if (row.sentAt === null) waiting.add(row.blockStart);
        continue;
      }
      workspace = own.addressName;
    }
    const key = JSON.stringify([row.blockStart, workspace]);
    const owed = byKey.get(key) ?? { blockStart: row.blockStart, workspace, inputs: 0, rows: [], unsent: false };
    owed.inputs += row.inputs;
    owed.rows.push({ blockStart: row.blockStart, workspacePath: row.workspacePath, inputs: row.inputs });
    owed.unsent ||= row.sentAt === null;
    byKey.set(key, owed);
  }
  const sendable = [...byKey.values()]
    .filter((owed) => owed.unsent)
    .map(({ unsent: _unsent, ...owed }) => owed)
    .sort((a, b) => a.blockStart - b.blockStart);
  return { sendable, waiting };
}

/** The latest time a Date can hold (epoch ms). */
const MAX_DATE_MS = 8.64e15;

/**
 * Retry-After as seconds or an HTTP date, in ms from `now`; null when absent or unreadable, which
 * includes a wait past the latest time a Date can hold.
 */
export function retryAfterMs(value: string | null, now: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  let ms: number | null = null;
  if (/^\d+$/.test(trimmed)) ms = Number(trimmed) * 1000;
  else {
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) ms = Math.max(0, date - now);
  }
  return ms !== null && Number.isFinite(ms) && now + ms <= MAX_DATE_MS ? ms : null;
}

interface Timer {
  unref(): unknown;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface TimeReporterDeps {
  store: TimeReportStore;
  /** Throws, naming the key, for a malformed value. */
  settings(): TimeReportSettings;
  /** Null while this Tower is not connected to the service. */
  connection(): TimeReportConnection | null;
  /** A namer for one pass: the workspaces' names as they stand. */
  namer(): (workspacePath: string) => WorkspaceNames;
  now?: () => number;
  fetch?: FetchLike;
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

type Answer =
  | { answered: true; status: number; body: unknown; retryAfter: string | null }
  | { answered: false; reason: string };

/** Why a pass stopped, and until when nothing is sent. */
interface Stop {
  problem: string;
  /** A time (epoch ms), the next start, or a change of connection; null: the next pass. */
  until: number | 'restart' | 'connection' | null;
  log: boolean;
}

interface CallResult {
  stop: Stop | null;
  /** A row was refused as `future`. */
  future: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export class TimeReporter {
  private readonly now: () => number;
  private readonly fetch: FetchLike;
  private readonly log: NonNullable<TimeReporterDeps['log']>;
  private readonly setTimer: NonNullable<TimeReporterDeps['setTimer']>;
  private readonly clearTimer: NonNullable<TimeReporterDeps['clearTimer']>;
  private timer: Timer | null = null;
  private inFlight: Promise<void> | null = null;
  /** When the service last accepted rows in this run. */
  private lastAcceptedAt: number | null = null;
  /** No call before this (429, 503, 404). */
  private notBefore = 0;
  /** Nothing is sent until the next start, or until the connection is no longer this one. */
  private halt: { until: 'restart' } | { until: 'connection'; identity: string } | null = null;
  private futureStreak = 0;
  private problem: string | null = null;
  /** The problem last logged, so each is logged once while it lasts. */
  private logged: string | null = null;
  /** The refusal reasons logged in this pass, so each is logged once a pass. */
  private refusalsLogged = new Set<string>();

  constructor(private readonly deps: TimeReporterDeps) {
    this.now = deps.now ?? Date.now;
    this.fetch = deps.fetch ?? ((url, init) => fetch(url, init));
    this.log = deps.log ?? (() => {});
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  /** Run a pass after each block boundary. */
  start(): void {
    if (this.timer !== null) return;
    this.arm();
  }

  stop(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** One pass; a pass asked for while one runs is that one. */
  pass(): Promise<void> {
    if (this.inFlight === null) {
      this.inFlight = this.run().finally(() => {
        this.inFlight = null;
      });
    }
    return this.inFlight;
  }

  /** How reporting stands, while it is on; null while it is off. */
  status(): TimeReporting | null {
    const now = this.now();
    let settings: TimeReportSettings;
    try {
      settings = this.deps.settings();
    } catch (err) {
      return { lastSentAt: this.iso(this.lastAcceptedAt), owedBlocks: null, problem: (err as Error).message, nextTryAt: null };
    }
    if (!settings.on) return null;
    let problem = this.problem;
    let owedBlocks: number | null = null;
    let lastAccepted = this.lastAcceptedAt;
    try {
      const { sendable, waiting } = this.owed(settings, now);
      owedBlocks = new Set([...sendable.map((row) => row.blockStart), ...waiting]).size;
      const stored = this.deps.store.lastAccepted();
      if (stored !== null && (lastAccepted === null || stored > lastAccepted)) lastAccepted = stored;
    } catch (err) {
      problem = `the record of your input could not be read: ${(err as Error).message}`;
    }
    if (owedBlocks !== null && this.halt === null) {
      try {
        if (this.deps.connection() === null) problem = NOT_CONNECTED;
      } catch (err) {
        problem = `the connection to Codev Cloud could not be read: ${(err as Error).message}`;
      }
    }
    return { lastSentAt: this.iso(lastAccepted), owedBlocks, problem, nextTryAt: this.notBefore > now ? this.iso(this.notBefore) : null };
  }

  private iso(epochMs: number | null): string | null {
    return epochMs === null ? null : new Date(epochMs).toISOString();
  }

  private owed(settings: TimeReportSettings, now: number): { sendable: OwedRow[]; waiting: Set<number> } {
    const rows = this.deps.store.readOwed(now - OWNER_INPUT_UNSENT_RETENTION_MS, blockStartOf(now));
    return owedRows(rows, settings.exclude, this.deps.namer());
  }

  private async run(): Promise<void> {
    const now = this.now();
    this.refusalsLogged.clear();
    let settings: TimeReportSettings;
    try {
      settings = this.deps.settings();
    } catch (err) {
      this.note((err as Error).message, true);
      return;
    }
    if (!settings.on) {
      if (this.halt === null) this.note(null, false);
      return;
    }
    if (this.halt?.until === 'restart') return;
    let connection: TimeReportConnection | null;
    try {
      connection = this.deps.connection();
    } catch (err) {
      this.note(`the connection to Codev Cloud could not be read: ${(err as Error).message}`, true);
      return;
    }
    if (connection === null) {
      if (this.halt === null) this.note(NOT_CONNECTED, false);
      return;
    }
    if (this.halt?.until === 'connection') {
      if (this.halt.identity === identityOf(connection)) return;
      this.halt = null;
    }
    if (now < this.notBefore) return;
    let secure: boolean;
    try {
      secure = isSecureCloud(connection.serverUrl);
    } catch (err) {
      this.note((err as Error).message, true);
      return;
    }
    if (!secure) {
      this.note(INSECURE, true);
      return;
    }
    let owed: { sendable: OwedRow[]; waiting: Set<number> };
    try {
      owed = this.owed(settings, now);
    } catch (err) {
      this.note(`the record of your input could not be read: ${(err as Error).message}`, true);
      return;
    }

    let future = false;
    for (let i = 0; i < owed.sendable.length; i += TIME_REPORT_MAX_ROWS) {
      const result = await this.send(connection, owed.sendable.slice(i, i + TIME_REPORT_MAX_ROWS));
      future ||= result.future;
      if (result.stop !== null) {
        // Only passes in a row that each saw a row refused as `future` make the streak.
        this.futureStreak = future ? this.futureStreak + 1 : 0;
        this.stopped(result.stop, connection);
        return;
      }
    }
    this.futureStreak = future ? this.futureStreak + 1 : 0;
    if (this.futureStreak >= CLOCK_AHEAD_PASSES) this.note(CLOCK_AHEAD, true);
    else this.note(owed.waiting.size > 0 ? UNNAMED_WAITING : null, false);
  }

  private stopped(stop: Stop, connection: TimeReportConnection): void {
    if (stop.until === 'restart') this.halt = { until: 'restart' };
    else if (stop.until === 'connection') this.halt = { until: 'connection', identity: identityOf(connection) };
    else if (stop.until !== null) this.notBefore = stop.until;
    this.note(stop.problem, stop.log);
  }

  /**
   * Send these rows, by as many calls as the answers take: a refused row comes out and the rest
   * goes again; a call too large is halved.
   */
  private async send(connection: TimeReportConnection, rows: OwedRow[]): Promise<CallResult> {
    let pending = rows;
    let future = false;
    while (pending.length > 0) {
      const answer = await this.call(connection, pending);
      const now = this.now();
      if (!answer.answered) return { stop: { problem: `no answer from Codev Cloud: ${answer.reason}`, until: null, log: true }, future };
      const { status, body } = answer;
      if (status === 200) {
        if (!isObject(body) || body.accepted !== pending.length) {
          return { stop: { problem: 'Codev Cloud answered without accepting the rows sent', until: null, log: true }, future };
        }
        const marked = this.mark(pending, now);
        if (marked !== null) return { stop: marked, future };
        this.lastAcceptedAt = now;
        return { stop: null, future };
      }
      if (status === 400) {
        const index = isObject(body) && body.error === 'bad-row' && Number.isInteger(body.index) ? (body.index as number) : -1;
        if (index < 0 || index >= pending.length) return { stop: { problem: DEFECT, until: 'restart', log: true }, future };
        const reason = (body as Record<string, unknown>).reason;
        const refused = pending[index];
        pending = pending.filter((_, i) => i !== index);
        if (reason === 'future') {
          future = true;
          continue;
        }
        if (reason !== 'too-old') this.logRefusal(reason);
        const marked = this.mark([refused], REFUSED);
        if (marked !== null) return { stop: marked, future };
        continue;
      }
      if (status === 413 && pending.length > 1) {
        const half = Math.ceil(pending.length / 2);
        for (const part of [pending.slice(0, half), pending.slice(half)]) {
          const result = await this.send(connection, part);
          future ||= result.future;
          if (result.stop !== null) return { stop: result.stop, future };
        }
        return { stop: null, future };
      }
      if (status === 401) return { stop: { problem: KEY_REFUSED, until: 'connection', log: true }, future };
      if (status === 404) return { stop: { problem: ABSENT, until: now + TIME_REPORT_ABSENT_WAIT_MS, log: true }, future };
      if (status === 429 || status === 503) {
        // Obeyed whatever the body says; only the status's words come from it.
        const wait = retryAfterMs(answer.retryAfter, now) ?? USAGE_BLOCK_MS;
        const accountFull = status === 429 && isObject(body) && body.error === 'account-full';
        const problem = accountFull ? ACCOUNT_FULL : status === 429 ? SEND_LESS : UNAVAILABLE;
        return { stop: { problem, until: now + wait, log: true }, future };
      }
      return { stop: { problem: `Codev Cloud answered HTTP ${status}`, until: null, log: true }, future };
    }
    return { stop: null, future };
  }

  /** Log a refused row's reason, once a pass: a known defect here by name, any other by its code. */
  private logRefusal(reason: unknown): void {
    const known = typeof reason === 'string' && KNOWN_DEFECT_REASONS.has(reason);
    const code = known ? (reason as string) : reasonCode(reason);
    if (this.refusalsLogged.has(code)) return;
    this.refusalsLogged.add(code);
    this.log(
      'WARN',
      known
        ? `Time reporting: Codev Cloud refused a row as ${code}, a defect in Tower; it is not sent again`
        : `Time reporting: Codev Cloud refused a row (${code}); it is not sent again`,
    );
  }

  /** Mark the record's rows behind these; a stop when the mark could not be saved. */
  private mark(rows: readonly OwedRow[], sentAt: number): Stop | null {
    try {
      this.deps.store.mark(rows.flatMap((row) => row.rows), sentAt);
      return null;
    } catch (err) {
      return { problem: `the sent mark could not be saved: ${(err as Error).message}`, until: null, log: true };
    }
  }

  private async call(connection: TimeReportConnection, rows: readonly OwedRow[]): Promise<Answer> {
    const controller = new AbortController();
    const timer = this.setTimer(() => controller.abort(), TIME_REPORT_CALL_TIMEOUT_MS);
    timer.unref();
    try {
      const response = await this.fetch(`${connection.serverUrl.replace(/\/+$/, '')}${TIME_REPORT_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${connection.apiKey}` },
        body: JSON.stringify({ rows: rows.map(({ blockStart, workspace, inputs }) => ({ blockStart, workspace, inputs })) }),
        redirect: 'manual',
        signal: controller.signal,
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Not JSON: an answer whose body says nothing.
      }
      return { answered: true, status: response.status, body, retryAfter: response.headers.get('retry-after') };
    } catch (err) {
      return { answered: false, reason: controller.signal.aborted ? 'it did not answer in time' : (err as Error).message };
    } finally {
      this.clearTimer(timer);
    }
  }

  /** The pass's problem, shown in the status; logged once while it lasts, home directory as `~`. */
  private note(problem: string | null, log: boolean): void {
    if (problem === null && this.logged !== null) this.log('INFO', 'Time reporting: sending again');
    if (problem === null) this.logged = null;
    else if (log && problem !== this.logged) {
      this.log('WARN', `Time reporting: ${problem.split(os.homedir()).join('~')}`);
      this.logged = problem;
    }
    this.problem = problem;
  }

  /** Fire at the next pass time: a block boundary plus the delay. */
  private arm(): void {
    const now = this.now();
    const thisBlocks = blockStartOf(now) + TIME_REPORT_PASS_DELAY_MS;
    const at = now < thisBlocks ? thisBlocks : thisBlocks + USAGE_BLOCK_MS;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.pass().catch((err: unknown) => this.log('ERROR', `Time reporting: a pass failed: ${(err as Error).message}`));
      this.arm();
    }, at - now);
    this.timer.unref();
  }
}

function identityOf(connection: TimeReportConnection): string {
  return JSON.stringify([connection.serverUrl, connection.apiKey, connection.sessionId]);
}

/** `tower.reportTime` and `tower.reportTimeExclude` as the machine config says them. */
export function machineTimeReportSettings(): TimeReportSettings {
  const tower = loadMachineConfig().tower;
  return {
    on: tower?.reportTime === true,
    exclude: new Set((tower?.reportTimeExclude ?? []).map((name) => name.toLowerCase())),
  };
}

/**
 * What the record keeps for sending, asked at each flush: null while reporting is off (every row
 * goes at 25 h); while it is on, unsent rows with input but those of listed workspaces. A malformed
 * setting is reported where reporting is shown; meanwhile nothing is dropped early.
 */
export function unsentKeeping(
  settings: () => TimeReportSettings,
  namer: () => (workspacePath: string) => WorkspaceNames,
): UnsentKeeping | null {
  let current: TimeReportSettings;
  try {
    current = settings();
  } catch {
    return { listed: () => false };
  }
  if (!current.on) return null;
  if (current.exclude.size === 0) return { listed: () => false };
  const exclude = current.exclude;
  let namesOf: ((workspacePath: string) => WorkspaceNames) | null = null;
  return { listed: (workspacePath) => isListed((namesOf ??= namer())(workspacePath), exclude) };
}

/** The workspaces' names as they stand on this Tower: address name (Spec 1940) and directory name. */
function towerNamer(): (workspacePath: string) => WorkspaceNames {
  const registered = getRegisteredWorkspaces();
  const running = runningWorkspacePaths();
  return (workspacePath) => ({
    addressName: workspaceAddressName(workspacePath, registered, running).name,
    directoryName: path.basename(workspacePath).toLowerCase(),
  });
}

/** `unsentKeeping` by the machine config and this Tower's workspaces. */
export function machineUnsentKeeping(): UnsentKeeping | null {
  return unsentKeeping(machineTimeReportSettings, towerNamer);
}

let towerReporter: TimeReporter | null = null;

/**
 * Start Tower's reporter, after the record has started. `tunnelSessionId` is the connected tunnel
 * session's id, null while this Tower is not connected to the service.
 */
export function startTimeReporter(log: TimeReporterDeps['log'], tunnelSessionId: () => string | null): void {
  if (towerReporter !== null) return;
  towerReporter = new TimeReporter({
    store: sqliteTimeReportStore(getGlobalDb),
    settings: machineTimeReportSettings,
    connection: () => {
      const sessionId = tunnelSessionId();
      if (sessionId === null) return null;
      const config = readCloudConfig();
      if (config === null || config.deregistered_at) return null;
      return { serverUrl: config.server_url, apiKey: config.api_key, sessionId };
    },
    namer: towerNamer,
    log,
  });
  towerReporter.start();
}

export function stopTimeReporter(): void {
  towerReporter?.stop();
  towerReporter = null;
}

/** How Tower's reporting stands, for the usage read and `afx tower status`; null while it is off or not started. */
export function timeReportingStatus(): TimeReporting | null {
  return towerReporter === null ? null : towerReporter.status();
}
