/**
 * Spec 2093 (R7b): Claude's quota, from Claude Code's undocumented usage endpoint.
 *
 * - **The read.** `GET <usage URL>` with Claude Code's stored OAuth access token and
 *   `anthropic-beta: oauth-2025-04-20`, 10 s timeout. Only `five_hour`, `seven_day` and the
 *   model-scoped `limits[]` entries are read; nothing else.
 * - **Pacing.** Never in the background: a call starts only when the usage read asks
 *   ({@link ClaudeUsageReader.ask}) and the last attempt is at least 10 minutes old, one at a time.
 *   The ask answers at once with the last result; the call runs beside it.
 * - **Refusals.** 401/403 stop calls until the stored credential changes (its `expiresAt` or
 *   `accountUuid`). 429 holds for an hour, or `Retry-After` + 15 minutes when longer, capped at
 *   two hours. An answer of another shape holds for an hour (`changed`). Another status, a timeout or
 *   a network error keeps the last reading with the reason, until the next 10-minute slot.
 * - **Stale.** A token whose `expiresAt` has passed makes no call (`stale`).
 * - **The credential.** Read fresh for each attempt and dropped after it: the token lives only in a
 *   local of the attempt. It is never refreshed, written, logged or put in an error; from it Tower
 *   keeps only `expiresAt`, `accountUuid` and the plan, named from `subscriptionType` and
 *   `rateLimitTier` as `claude auth status` names it (#2270). Errors carry the step and the HTTP
 *   status only.
 * - **Accounts.** The account signed in now is read live; each other account seen signed in since
 *   Tower started keeps its last reading, shown as another account.
 *
 * Every port (clock, fetch, credential and account-file readers) is injected.
 */

import { execFile as nodeExecFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MachineHarnessQuota, MachineQuotaAccount, MachineQuotaWindow } from '@cluesmith/codev-types';
import type { ClaudeKeychainItem, UsagePaths } from './usage-home.js';
import { claudePlanName, planTierFromRateLimitTier } from '../../../lib/claude-plan.js';
import { quotaAccountKey } from './account-key.js';

/** The least time between two attempts. */
export const CLAUDE_USAGE_FLOOR_MS = 10 * 60_000;
/** The call's timeout. */
export const CLAUDE_USAGE_TIMEOUT_MS = 10_000;
/** A 429's hold, at least. */
export const CLAUDE_RATE_LIMIT_HOLD_MS = 60 * 60_000;
/** Added to a 429's `Retry-After`: the budget clears only as the trailing hour ages out. */
export const CLAUDE_RATE_LIMIT_MARGIN_MS = 15 * 60_000;
/** A 429's hold, at most. */
export const CLAUDE_RATE_LIMIT_HOLD_CAP_MS = 2 * 60 * 60_000;
/** The hold after an answer of unrecognised shape. */
export const CLAUDE_CHANGED_HOLD_MS = 60 * 60_000;
/** The `security` read's timeout. */
export const KEYCHAIN_TIMEOUT_MS = 10_000;
export const CLAUDE_USAGE_BETA = 'oauth-2025-04-20';

export const CLAUDE_STALE_REASON = "stale: Claude Code's sign-in has lapsed; it renews when a Claude session next runs";
export const CLAUDE_CHANGED_REASON = "Claude's usage answer changed shape; Codev cannot read it";
/** The page adds "; next try at 15:42" from the entry's `nextTryAt` (R7b). */
export const CLAUDE_RATE_LIMITED_REASON = 'Claude is limiting usage reads';
export const CLAUDE_NO_SUBSCRIPTION_REASON = 'No Claude Code subscription sign-in was found: an API key has no account quota';
/** The label of a signed-in account whose email cannot be read. */
export const CLAUDE_UNNAMED_ACCOUNT = 'signed-in account';

/** What the fetch port answers: the parts of a `Response` the reader uses. */
export interface UsageResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export type UsageFetch = (url: string, init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal }) => Promise<UsageResponse>;

export interface ClaudeUsagePorts {
  onReading?(reading: MachineHarnessQuota): void;
  /** Epoch ms. */
  now(): number;
  /** The credential's JSON text; null when there is none. Throws an `Error` naming the step, never the content. */
  readCredential(): Promise<string | null>;
  /** `.claude.json`'s text; null when it is absent. Throws an `Error` naming the step. */
  readAccountFile(): Promise<string | null>;
  fetch: UsageFetch;
  /** The endpoint, or why it may not be called. */
  usageUrl: { url: string } | { refused: string };
  /** `codev-tower/<version>`. */
  userAgent: string;
  log?(level: 'INFO' | 'WARN', message: string): void;
}

/** A reading of one account. */
interface AccountReading {
  key: string;
  label: string;
  plan: string | null;
  asOf: number;
  windows: MachineQuotaWindow[];
}

/** What Tower keeps of the credential: never the token. */
interface CredentialFacts {
  expiresAt: number | null;
  accountUuid: string | null;
  plan: string | null;
}

type Status = Pick<MachineHarnessQuota, 'state' | 'reason' | 'nextTryAt'>;

/** What one attempt found, applied only if no one dropped it meanwhile. */
interface Outcome {
  status: Status;
  /** The account signed in at the attempt, when the credential was read. */
  account: { key: string; label: string; plan: string | null; credentialKey: string } | null;
  /** A new reading of that account. */
  reading: AccountReading | null;
  /** Hold every attempt until then (epoch ms). */
  holdUntil: number | null;
  /** 401/403: hold until the credential changes from this one. */
  refusedCredential: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** A time from the answer as ISO 8601; null when it is absent or unreadable. */
function timeOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : iso(ms);
}

/**
 * The credential's facts and its token, or why there is none. `claudeAiOauth` carries the access
 * token, `expiresAt` (epoch ms), `accountUuid`, `subscriptionType` and `rateLimitTier`; it carries no
 * `planTier`, so the known `rateLimitTier`s stand for it.
 */
function parseCredential(text: string): { token: string; facts: CredentialFacts } | 'none' | 'malformed' {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'malformed';
  }
  if (!isRecord(parsed)) return 'malformed';
  const oauth = parsed.claudeAiOauth;
  if (!isRecord(oauth) || typeof oauth.accessToken !== 'string' || oauth.accessToken === '') return 'none';
  return {
    token: oauth.accessToken,
    facts: {
      expiresAt: typeof oauth.expiresAt === 'number' && Number.isFinite(oauth.expiresAt) ? oauth.expiresAt : null,
      accountUuid: typeof oauth.accountUuid === 'string' && oauth.accountUuid !== '' ? oauth.accountUuid : null,
      plan: claudePlanName({
        subscriptionType: typeof oauth.subscriptionType === 'string' ? oauth.subscriptionType : null,
        planTier: planTierFromRateLimitTier(typeof oauth.rateLimitTier === 'string' ? oauth.rateLimitTier : null),
      }),
    },
  };
}

/** The email `.claude.json` names for `accountUuid`; null when it names another account or none. */
function accountLabel(text: string | null, accountUuid: string | null): string | null {
  if (text === null || accountUuid === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed) || !isRecord(parsed.oauthAccount)) return null;
    const account = parsed.oauthAccount;
    return account.accountUuid === accountUuid && typeof account.emailAddress === 'string' && account.emailAddress !== ''
      ? account.emailAddress
      : null;
  } catch {
    return null;
  }
}

/** One of `five_hour` / `seven_day`: absent, null (no window open), a window, or of another shape. */
function windowOf(value: unknown, label: string): MachineQuotaWindow | 'absent' | 'bad' {
  if (value === undefined) return 'absent';
  if (value === null) return { label, usedPercent: null, resetsAt: null };
  if (!isRecord(value) || typeof value.utilization !== 'number' || !Number.isFinite(value.utilization)) return 'bad';
  return { label, usedPercent: value.utilization, resetsAt: timeOf(value.resets_at) };
}

/**
 * The windows of a usage answer, or null when its shape is not the one Codev reads: not an object,
 * `five_hour` and `seven_day` both missing, or either of another type. Only those two and the
 * model-scoped `limits[]` entries are read; unknown keys are ignored.
 */
export function parseClaudeUsage(body: unknown): MachineQuotaWindow[] | null {
  if (!isRecord(body)) return null;
  const fiveHour = windowOf(body.five_hour, '5-hour');
  const weekly = windowOf(body.seven_day, 'weekly');
  if (fiveHour === 'bad' || weekly === 'bad' || (fiveHour === 'absent' && weekly === 'absent')) return null;
  const windows: MachineQuotaWindow[] = [];
  if (fiveHour !== 'absent') windows.push(fiveHour);
  if (weekly !== 'absent') windows.push(weekly);
  if (Array.isArray(body.limits)) {
    for (const limit of body.limits) {
      if (!isRecord(limit) || typeof limit.percent !== 'number' || !Number.isFinite(limit.percent)) continue;
      const scope = limit.scope;
      const model = isRecord(scope) && isRecord(scope.model) ? scope.model : null;
      if (model === null || typeof model.display_name !== 'string' || model.display_name === '') continue;
      windows.push({ label: `weekly · ${model.display_name}`, usedPercent: limit.percent, resetsAt: timeOf(limit.resets_at) });
    }
  }
  return windows;
}

/** A 429's hold: an hour, or `Retry-After` + 15 minutes when that is longer, capped at two hours. */
export function rateLimitHoldMs(retryAfter: string | null, now: number): number {
  let retryMs = 0;
  if (retryAfter !== null) {
    const trimmed = retryAfter.trim();
    if (/^\d+$/.test(trimmed)) retryMs = Number(trimmed) * 1000;
    else {
      const at = Date.parse(trimmed);
      if (!Number.isNaN(at)) retryMs = Math.max(0, at - now);
    }
  }
  return Math.min(Math.max(CLAUDE_RATE_LIMIT_HOLD_MS, retryMs + CLAUDE_RATE_LIMIT_MARGIN_MS), CLAUDE_RATE_LIMIT_HOLD_CAP_MS);
}

/** Why a call failed without an answer: a timeout or a network error, never anything it carried. */
function callFailure(err: unknown): string {
  if (isRecord(err) && (err.name === 'TimeoutError' || err.name === 'AbortError')) return 'the usage read failed: it timed out';
  const cause = isRecord(err) && isRecord(err.cause) && typeof err.cause.code === 'string' ? ` (${err.cause.code})` : '';
  return `the usage read failed: a network error${cause}`;
}

export class ClaudeUsageReader {
  private status: Status = { state: 'reading', reason: null, nextTryAt: null };
  private current: { key: string; label: string; plan: string | null } | null = null;
  private readings = new Map<string, AccountReading>();
  private lastAttemptAt: number | null = null;
  private holdUntil: number | null = null;
  private refusedCredential: string | null = null;
  private inFlight: Promise<void> | null = null;
  private generation = 0;
  private staleSkips = 0;

  constructor(private readonly ports: ClaudeUsagePorts) {}

  /** The last result at once; starts an attempt when the floor and any hold have passed. */
  ask(minAgeMs = 0): MachineHarnessQuota {
    const now = this.ports.now();
    if (this.inFlight === null && this.due(now, minAgeMs)) this.start(now);
    return this.snapshot();
  }

  /** Drop the answer of any attempt now running (the setting was turned off). */
  dropInFlight(): void {
    this.generation++;
  }

  /** Resolves when the attempt now running, if any, has ended. */
  settled(): Promise<void> {
    return this.inFlight ?? Promise.resolve();
  }

  private due(now: number, minAgeMs: number): boolean {
    if (this.holdUntil !== null && now < this.holdUntil) return false;
    return this.lastAttemptAt === null || now - this.lastAttemptAt >= Math.max(minAgeMs, CLAUDE_USAGE_FLOOR_MS);
  }

  private start(now: number): void {
    this.lastAttemptAt = now;
    const generation = this.generation;
    this.inFlight = this.attempt(now)
      .then((outcome) => {
        if (generation === this.generation) this.apply(outcome);
      })
      .finally(() => { this.inFlight = null; });
  }

  private async attempt(now: number): Promise<Outcome> {
    const outcome = (status: Status, extra: Partial<Outcome> = {}): Outcome => ({
      status, account: null, reading: null, holdUntil: null, refusedCredential: null, ...extra,
    });

    let text: string | null;
    try {
      text = await this.ports.readCredential();
    } catch (err) {
      return outcome({ state: 'unreadable', reason: err instanceof Error ? err.message : 'could not read Claude Code\'s credential', nextTryAt: null });
    }
    if (text === null) return outcome({ state: 'unavailable', reason: CLAUDE_NO_SUBSCRIPTION_REASON, nextTryAt: null });
    const credential = parseCredential(text);
    text = null;
    if (credential === 'malformed') {
      return outcome({ state: 'unreadable', reason: "Claude Code's credential is not in the form Codev reads", nextTryAt: null });
    }
    if (credential === 'none') return outcome({ state: 'unavailable', reason: CLAUDE_NO_SUBSCRIPTION_REASON, nextTryAt: null });
    const { facts } = credential;
    const credentialKey = `${facts.expiresAt ?? ''}|${facts.accountUuid ?? ''}`;

    let accountText: string | null = null;
    try {
      accountText = await this.ports.readAccountFile();
    } catch (err) {
      this.ports.log?.('WARN', `Claude usage: ${err instanceof Error ? err.message : 'could not read the account file'}`);
    }
    const account = {
      key: facts.accountUuid ?? '',
      label: accountLabel(accountText, facts.accountUuid) ?? CLAUDE_UNNAMED_ACCOUNT,
      plan: facts.plan,
      credentialKey,
    };

    if (this.refusedCredential !== null && this.refusedCredential === credentialKey) {
      return outcome(this.status, { account, refusedCredential: credentialKey });
    }
    if (facts.expiresAt !== null && facts.expiresAt <= now) {
      this.staleSkips++;
      this.ports.log?.('INFO', `Claude usage read skipped: the sign-in has lapsed (${this.staleSkips} skipped since Tower started)`);
      return outcome({ state: 'stale', reason: CLAUDE_STALE_REASON, nextTryAt: null }, { account });
    }
    if ('refused' in this.ports.usageUrl) {
      return outcome({ state: 'unreadable', reason: this.ports.usageUrl.refused, nextTryAt: null }, { account });
    }

    let response: UsageResponse;
    let body: string;
    try {
      response = await this.ports.fetch(this.ports.usageUrl.url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${credential.token}`,
          'anthropic-beta': CLAUDE_USAGE_BETA,
          'User-Agent': this.ports.userAgent,
        },
        signal: AbortSignal.timeout(CLAUDE_USAGE_TIMEOUT_MS),
      });
      body = response.status === 200 ? await response.text() : '';
    } catch (err) {
      const reason = callFailure(err);
      this.ports.log?.('WARN', `Claude usage: ${reason}`);
      return outcome({ state: 'unreadable', reason, nextTryAt: null }, { account });
    }

    const answeredAt = this.ports.now();
    if (response.status === 401 || response.status === 403) {
      this.ports.log?.('WARN', `Claude usage: refused (HTTP ${response.status}); no call until the credential changes`);
      return outcome(
        { state: 'refused', reason: `Claude refused the usage read (HTTP ${response.status})`, nextTryAt: null },
        { account, refusedCredential: credentialKey },
      );
    }
    if (response.status === 429) {
      const holdUntil = answeredAt + rateLimitHoldMs(response.headers.get('retry-after'), answeredAt);
      this.ports.log?.('WARN', `Claude usage: limited (HTTP 429); next try at ${iso(holdUntil)}`);
      return outcome({ state: 'refused', reason: CLAUDE_RATE_LIMITED_REASON, nextTryAt: iso(holdUntil) }, { account, holdUntil });
    }
    if (response.status !== 200) {
      this.ports.log?.('WARN', `Claude usage: HTTP ${response.status}`);
      return outcome({ state: 'unreadable', reason: `the usage read failed (HTTP ${response.status})`, nextTryAt: null }, { account });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
    const windows = parseClaudeUsage(parsed);
    if (windows === null) {
      const holdUntil = answeredAt + CLAUDE_CHANGED_HOLD_MS;
      this.ports.log?.('WARN', 'Claude usage: the answer is of a shape Codev does not read');
      return outcome({ state: 'changed', reason: CLAUDE_CHANGED_REASON, nextTryAt: iso(holdUntil) }, { account, holdUntil });
    }
    return outcome(
      { state: 'read', reason: null, nextTryAt: null },
      { account, reading: { key: account.key, label: account.label, plan: account.plan, asOf: answeredAt, windows } },
    );
  }

  private apply(outcome: Outcome): void {
    this.status = outcome.status;
    this.holdUntil = outcome.holdUntil;
    if (outcome.account !== null) {
      const { key, label, plan, credentialKey } = outcome.account;
      this.current = { key, label, plan };
      // A refusal holds only while the credential is the one refused.
      if (this.refusedCredential !== null && this.refusedCredential !== credentialKey) this.refusedCredential = null;
    }
    if (outcome.refusedCredential !== null) this.refusedCredential = outcome.refusedCredential;
    if (outcome.reading !== null) {
      this.readings.set(outcome.reading.key, outcome.reading);
      this.ports.onReading?.(this.snapshot());
    }
  }

  private snapshot(): MachineHarnessQuota {
    const account = (reading: AccountReading, current: boolean): MachineQuotaAccount => ({
      label: reading.label,
      current,
      // Issue #2452: from the credential's `accountUuid`, the key its readings are kept by ('' when it had none).
      accountKey: quotaAccountKey('claude', reading.key),
      plan: reading.plan,
      asOf: iso(reading.asOf),
      groups: [{ name: null, windows: reading.windows.map((w) => ({ ...w })) }],
    });
    const currentKey = this.current?.key ?? null;
    const accounts: MachineQuotaAccount[] = [];
    const mine = currentKey === null ? undefined : this.readings.get(currentKey);
    if (mine !== undefined) accounts.push(account(mine, true));
    const others = [...this.readings.values()].filter((r) => r.key !== currentKey).sort((a, b) => b.asOf - a.asOf);
    for (const other of others) accounts.push(account(other, false));
    return { harness: 'claude', ...this.status, accounts };
  }
}

// ---------------------------------------------------------------------------
// Production ports
// ---------------------------------------------------------------------------

export type ExecFile = (
  file: string,
  args: string[],
  options: { timeout: number; encoding: 'utf8'; maxBuffer: number; windowsHide: boolean },
  callback: (error: (Error & { code?: number | string; signal?: string | null; killed?: boolean }) | null, stdout: string, stderr: string) => void,
) => unknown;

/** `security`'s exit status when the item is not in the Keychain. */
const KEYCHAIN_ITEM_NOT_FOUND = 44;

/**
 * Read Claude Code's credential from the macOS Keychain with `/usr/bin/security`, no shell, a 10 s
 * timeout. A missing item is null. A failure throws naming the step and the exit status only:
 * `execFile`'s error carries the command's output, and a failed read can still print a credential,
 * so nothing it carried goes into the message.
 */
export function keychainCredentialReader(
  item: ClaudeKeychainItem,
  // windows-console: it passes windowsHide below, and the Keychain is read on macOS only.
  execFile: ExecFile = nodeExecFile as unknown as ExecFile,
  securityBin = '/usr/bin/security',
): () => Promise<string | null> {
  return () => new Promise((resolve, reject) => {
    execFile(
      securityBin,
      ['find-generic-password', '-a', item.account, '-w', '-s', item.service],
      { timeout: KEYCHAIN_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error === null) {
          resolve(stdout.trim());
          return;
        }
        if (error.code === KEYCHAIN_ITEM_NOT_FOUND) {
          resolve(null);
          return;
        }
        const why = error.killed || error.signal
          ? 'it timed out'
          : typeof error.code === 'number' ? `exit ${error.code}` : typeof error.code === 'string' ? error.code : 'it failed';
        reject(new Error(`could not read Claude Code's credential from the Keychain (${why})`));
      },
    );
  });
}

/** Read a file's text; null when it is absent. A failure throws naming `what` and the error code. */
export function optionalFileReader(file: string, what: string): () => Promise<string | null> {
  return async () => {
    try {
      return await fs.readFile(file, 'utf-8');
    } catch (err) {
      const code = isRecord(err) && typeof err.code === 'string' ? err.code : 'unknown error';
      if (code === 'ENOENT') return null;
      throw new Error(`could not read ${what} (${code})`);
    }
  };
}

/** Claude Code's credential: the Keychain item on a real macOS Tower, else `.credentials.json`. */
export function claudeCredentialReader(
  paths: Pick<UsagePaths, 'claudeConfigDir' | 'claudeKeychain'>,
  keychain: (item: ClaudeKeychainItem) => () => Promise<string | null> = (item) => keychainCredentialReader(item),
): () => Promise<string | null> {
  if (paths.claudeKeychain !== null) return keychain(paths.claudeKeychain);
  return optionalFileReader(path.join(paths.claudeConfigDir, '.credentials.json'), "Claude Code's credential file");
}
