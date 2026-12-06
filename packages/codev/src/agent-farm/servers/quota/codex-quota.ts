/**
 * Spec 2093 (R7c): Codex's quota, from the rollouts Codex has already written. No credential, no
 * call, no process: every `token_count` line Codex writes carries the account's `rate_limits` as of
 * that model call.
 *
 * A pass lists the rollout files under `<codex home>/sessions/YYYY/MM/DD/` modified in the last
 * 24 h, newest first. For each account not yet read it reads the file's first line
 * (`session_meta`) for its `creator_account_id`, then reads back from the file's end, in 64 KB
 * steps up to 1 MB, to the last `token_count` line carrying `rate_limits`. A file without one is
 * passed over. `auth.json`'s `tokens.account_id` marks the current sign-in; Codev reads nothing
 * else of that file.
 *
 * Off the request path: at most one pass a minute while the usage read asks, each with a 5 s
 * budget; the ask answers at once with the last pass's result.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { SiteHarnessQuota, SiteQuotaAccount, SiteQuotaWindow } from '@cluesmith/codev-types';

/** The least time between two passes. */
export const CODEX_QUOTA_FLOOR_MS = 60_000;
/** A pass's time budget. */
export const CODEX_QUOTA_BUDGET_MS = 5_000;
/** The window a rollout must have been written in. */
export const CODEX_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Read back from a file's end in steps of this. */
export const CODEX_READ_STEP_BYTES = 64 * 1024;
/** Read back no further than this from a file's end. */
export const CODEX_READ_CAP_BYTES = 1024 * 1024;
/** A first line longer than this is not read (`session_meta` carries the base instructions). */
const FIRST_LINE_CAP_BYTES = 1024 * 1024;

export const CODEX_NO_CALL_REASON = 'No Codex call in the last 24 h';

export interface CodexQuotaPorts {
  /** Epoch ms. */
  now(): number;
  /** Codex's home: `sessions/` and `auth.json`. */
  codexHome: string;
  log?(level: 'INFO' | 'WARN', message: string): void;
}

interface CodexReading {
  accountId: string;
  plan: string | null;
  asOf: number;
  windows: SiteQuotaWindow[];
}

type Status = Pick<SiteHarnessQuota, 'state' | 'reason' | 'nextTryAt'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function errorCode(err: unknown): string {
  return isRecord(err) && typeof err.code === 'string' ? err.code : 'unknown error';
}

/** "5-hour", "weekly", else "N-minute". */
export function codexWindowLabel(minutes: unknown): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes === 300) return '5-hour';
  if (minutes === 7 * 24 * 60) return 'weekly';
  return `${minutes}-minute`;
}

/** `resets_at`: epoch seconds (or ms), or a time string; null when unreadable. */
function resetTime(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

/** A `token_count` line's quota, or null when the line is not one carrying `rate_limits`. */
export function parseRateLimitsLine(line: string): { plan: string | null; at: number | null; windows: SiteQuotaWindow[] } | null {
  if (!line.includes('"rate_limits"')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.payload)) return null;
  const payload = parsed.payload;
  if (payload.type !== 'token_count' || !isRecord(payload.rate_limits)) return null;
  const limits = payload.rate_limits;
  const windows: SiteQuotaWindow[] = [];
  for (const key of ['primary', 'secondary'] as const) {
    const window = limits[key];
    if (!isRecord(window) || typeof window.used_percent !== 'number' || !Number.isFinite(window.used_percent)) continue;
    const label = codexWindowLabel(window.window_minutes);
    if (label === null) continue;
    windows.push({ label, usedPercent: window.used_percent, resetsAt: resetTime(window.resets_at) });
  }
  const at = typeof parsed.timestamp === 'string' ? Date.parse(parsed.timestamp) : NaN;
  return {
    plan: typeof limits.plan_type === 'string' && limits.plan_type !== '' ? limits.plan_type : null,
    at: Number.isNaN(at) ? null : at,
    windows,
  };
}

/** The rollout files modified since `since`, newest first. A sessions directory that is absent has none. */
async function listRollouts(sessions: string, since: number): Promise<Array<{ file: string; mtimeMs: number }>> {
  const found: Array<{ file: string; mtimeMs: number }> = [];
  const children = async (dir: string, pattern: RegExp): Promise<string[]> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => pattern.test(e.name)).map((e) => path.join(dir, e.name));
  };
  let years: string[];
  try {
    years = await children(sessions, /^\d{4}$/);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return [];
    throw err;
  }
  for (const year of years) {
    for (const month of await children(year, /^\d{2}$/)) {
      for (const day of await children(month, /^\d{2}$/)) {
        for (const file of await children(day, /^rollout-.*\.jsonl$/)) {
          try {
            const stat = await fs.stat(file);
            if (stat.isFile() && stat.mtimeMs >= since) found.push({ file, mtimeMs: stat.mtimeMs });
          } catch {
            // Gone since it was listed.
          }
        }
      }
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The file's first line, or null when it has none within the cap. */
async function firstLine(handle: fs.FileHandle): Promise<string | null> {
  const chunks: Buffer[] = [];
  let read = 0;
  while (read < FIRST_LINE_CAP_BYTES) {
    const buffer = Buffer.alloc(CODEX_READ_STEP_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, read);
    if (bytesRead === 0) break;
    const chunk = buffer.subarray(0, bytesRead);
    const newline = chunk.indexOf(0x0a);
    if (newline >= 0) {
      chunks.push(chunk.subarray(0, newline));
      return Buffer.concat(chunks).toString('utf-8');
    }
    chunks.push(chunk);
    read += bytesRead;
  }
  return null;
}

/** `session_meta`'s `creator_account_id`; null when the first line is not one carrying it. */
function accountOf(line: string | null): string | null {
  if (line === null) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    if (!isRecord(parsed) || parsed.type !== 'session_meta' || !isRecord(parsed.payload)) return null;
    const id = parsed.payload.creator_account_id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}

/**
 * The last `token_count` line carrying `rate_limits`, read back from the file's end in 64 KB steps,
 * no further than 1 MB. A line cut off mid-write does not parse and is passed over.
 */
export async function lastRateLimits(handle: fs.FileHandle, size: number): Promise<ReturnType<typeof parseRateLimitsLine>> {
  let end = size;
  let carry: Buffer = Buffer.alloc(0);
  let read = 0;
  while (end > 0 && read < CODEX_READ_CAP_BYTES) {
    const step = Math.min(CODEX_READ_STEP_BYTES, end, CODEX_READ_CAP_BYTES - read);
    const start = end - step;
    const buffer = Buffer.alloc(step);
    const { bytesRead } = await handle.read(buffer, 0, step, start);
    read += step;
    const data = Buffer.concat([buffer.subarray(0, bytesRead), carry]);
    end = start;
    // Up to the first newline may be the end of a line that began before this step: keep its bytes
    // for the next step, and read only the lines after it.
    let lines = data;
    if (start > 0) {
      const newline = data.indexOf(0x0a);
      if (newline < 0) {
        carry = data;
        continue;
      }
      carry = data.subarray(0, newline);
      lines = data.subarray(newline + 1);
    } else {
      carry = Buffer.alloc(0);
    }
    const complete = lines.toString('utf-8').split('\n');
    for (let i = complete.length - 1; i >= 0; i--) {
      const found = parseRateLimitsLine(complete[i]);
      if (found !== null) return found;
    }
  }
  return null;
}

/** `auth.json`'s `tokens.account_id`: the current sign-in. Null when it cannot be read. */
async function currentAccount(codexHome: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(path.join(codexHome, 'auth.json'), 'utf-8'));
    if (!isRecord(parsed) || !isRecord(parsed.tokens)) return null;
    const id = parsed.tokens.account_id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}

/** "…a1b2": the last four characters of an account id Codev has no name for. */
export function codexAccountLabel(accountId: string): string {
  return `…${accountId.slice(-4)}`;
}

export class CodexQuotaReader {
  private status: Status = { state: 'reading', reason: null, nextTryAt: null };
  private readings: CodexReading[] = [];
  private current: string | null = null;
  private lastPassAt: number | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(private readonly ports: CodexQuotaPorts) {}

  /** The last pass's result at once; starts a pass when the last one is a minute old. */
  ask(): SiteHarnessQuota {
    const now = this.ports.now();
    if (this.inFlight === null && (this.lastPassAt === null || now - this.lastPassAt >= CODEX_QUOTA_FLOOR_MS)) {
      this.lastPassAt = now;
      this.inFlight = this.pass(now).finally(() => { this.inFlight = null; });
    }
    return this.snapshot();
  }

  /** Resolves when the pass now running, if any, has ended. */
  settled(): Promise<void> {
    return this.inFlight ?? Promise.resolve();
  }

  private async pass(now: number): Promise<void> {
    const deadline = now + CODEX_QUOTA_BUDGET_MS;
    let rollouts: Array<{ file: string; mtimeMs: number }>;
    try {
      rollouts = await listRollouts(path.join(this.ports.codexHome, 'sessions'), now - CODEX_QUOTA_WINDOW_MS);
    } catch (err) {
      this.status = { state: 'unreadable', reason: `could not list Codex's session records (${errorCode(err)})`, nextTryAt: null };
      this.ports.log?.('WARN', `Codex quota: ${this.status.reason}`);
      return;
    }
    const byAccount = new Map<string, CodexReading>();
    let unreadable = 0;
    let outOfTime = false;
    for (const { file, mtimeMs } of rollouts) {
      if (this.ports.now() > deadline) {
        outOfTime = true;
        break;
      }
      let handle: fs.FileHandle | null = null;
      try {
        handle = await fs.open(file, 'r');
        const account = accountOf(await firstLine(handle));
        if (account === null || byAccount.has(account)) continue;
        const found = await lastRateLimits(handle, (await handle.stat()).size);
        if (found === null) continue;
        byAccount.set(account, { accountId: account, plan: found.plan, asOf: found.at ?? mtimeMs, windows: found.windows });
      } catch {
        unreadable++;
      } finally {
        await handle?.close();
      }
    }
    if (outOfTime) this.ports.log?.('INFO', `Codex quota: the pass stopped at its ${CODEX_QUOTA_BUDGET_MS} ms budget`);
    if (unreadable > 0) this.ports.log?.('WARN', `Codex quota: ${unreadable} rollout file(s) could not be read`);

    this.current = await currentAccount(this.ports.codexHome);
    this.readings = [...byAccount.values()];
    this.status = this.readings.length === 0
      ? { state: 'unavailable', reason: CODEX_NO_CALL_REASON, nextTryAt: null }
      : { state: 'read', reason: null, nextTryAt: null };
  }

  private snapshot(): SiteHarnessQuota {
    const account = (reading: CodexReading): SiteQuotaAccount => {
      const current = reading.accountId === this.current;
      return {
        label: current ? null : codexAccountLabel(reading.accountId),
        current,
        plan: reading.plan,
        asOf: new Date(reading.asOf).toISOString(),
        groups: [{ name: null, windows: reading.windows.map((w) => ({ ...w })) }],
      };
    };
    const accounts = this.readings
      .map(account)
      .sort((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.asOf) - Date.parse(a.asOf));
    return { harness: 'codex', ...this.status, accounts };
  }
}
