/**
 * Spec 2093 (R7d): Gemini's quota, from agy's own `agy usage --json`, which reads the signed-in
 * account's quota without a model call or a conversation.
 *
 * - **When it runs.** Only when the usage read asks, at least 10 minutes after the last attempt, one
 *   at a time, and only on a known signed-in verdict: agy opens a browser sign-in when it needs one,
 *   so Tower never runs it on a signed-out or unknown verdict. Known signed in: Tower's own last run
 *   answered, or else the consult lane's cached verdict says signed in, whatever its age.
 * - **How.** The installed agy (`resolveAgyBin`, or only the `CODEV_AGY_BIN` pin with a fixture home),
 *   no shell, stdin closed, Tower's state directory as its working directory, a 20 s timeout.
 * - **The answer.** `command.data.groups[]`: each group's `name`, and each bucket's `window`
 *   (`5h` → "5-hour", `weekly`), `1 − remaining_fraction` as the share used and `reset_time`. The
 *   answer names no account, so the row has no label. Exit 2 is an API-key sign-in, which has no
 *   account quota. An answer of another shape is `changed`; any other failure keeps the last
 *   reading with the first line of agy's error.
 */

import { execFile } from 'node:child_process';
import type { MachineHarnessQuota, MachineQuotaAccount, MachineQuotaWindow } from '@cluesmith/codev-types';
import type { AgyAuthVerdict } from '../../../commands/consult/agy-auth-cache.js';
import { spawnableOnHost } from '../../../lib/host-executable.js';

/** The least time between two attempts. */
export const AGY_QUOTA_FLOOR_MS = 10 * 60_000;
/** `agy usage`'s timeout. */
export const AGY_USAGE_TIMEOUT_MS = 20_000;
/** agy's exit status for an API-key sign-in. */
export const AGY_API_KEY_EXIT = 2;
/** The most of agy's error a reason carries. */
const ERROR_LINE_CAP = 200;

export const AGY_API_KEY_REASON = 'No account quota with an API key';
export const AGY_SIGNED_OUT_REASON = 'signed out';
export const AGY_SIGN_IN_UNKNOWN_REASON = 'sign-in not known: a Gemini consultation or `codev doctor` records it';
export const AGY_CHANGED_REASON = "agy's usage answer changed shape; Codev cannot read it";
export const AGY_NOT_INSTALLED_REASON = 'agy is not installed';

/** What one `agy usage --json` run left. */
export interface AgyRunResult {
  /** Its exit status; null when it did not exit on its own (killed, or never started). */
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** Why it could not be started (`ENOENT`); null when it started. */
  spawnError: string | null;
}

export interface AgyQuotaPorts {
  onReading?(reading: MachineHarnessQuota): void;
  /** Epoch ms. */
  now(): number;
  /** The agy to run; null when none is installed (or, with a fixture home, none is pinned). */
  agyBin(): string | null;
  /** Why there is none to run, when `agyBin()` is null; "agy is not installed" by default. */
  noBinReason?: string;
  /** The consult lane's recorded verdict for that agy, whatever its age; null when none. */
  cachedVerdict(agyBin: string): AgyAuthVerdict | null;
  /** Run `agy usage --json`. */
  runUsage(agyBin: string): Promise<AgyRunResult>;
  log?(level: 'INFO' | 'WARN', message: string): void;
}

/** Whether agy is signed in, as Tower knows it, and from where. */
export interface AgySignIn {
  signedIn: boolean | null;
  /** `usage`: Tower's own run; `cache`: the consult lane's verdict; null: not known. */
  source: 'usage' | 'cache' | null;
  /** When that was learnt (epoch ms); null when not known. */
  at: number | null;
}

type Status = Pick<MachineHarnessQuota, 'state' | 'reason' | 'nextTryAt'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function windowLabel(window: string): string {
  if (window === '5h') return '5-hour';
  return window;
}

function resetTime(value: unknown): string | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value > 1e12 ? value : value * 1000).toISOString();
  }
  return null;
}

/** The 5-hour window before the weekly one, whatever order agy lists them in. */
const WINDOW_ORDER = ['5-hour', 'weekly'];

/**
 * The groups of an `agy usage --json` answer, or null when its shape is not the one Codev reads
 * (`command.data.groups[]`, each with a name and buckets carrying a window and a remaining
 * fraction). A bucket Codev cannot read is left out; a group left with none is dropped.
 */
export function parseAgyUsage(stdout: string): MachineQuotaAccount['groups'] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const command = isRecord(parsed) ? parsed.command : undefined;
  const data = isRecord(command) ? command.data : undefined;
  const groups = isRecord(data) ? data.groups : undefined;
  if (!Array.isArray(groups)) return null;
  const result: MachineQuotaAccount['groups'] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    const windows: MachineQuotaWindow[] = [];
    for (const bucket of group.buckets) {
      if (!isRecord(bucket) || typeof bucket.window !== 'string' || bucket.window === '') continue;
      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;
      windows.push({
        label: windowLabel(bucket.window),
        usedPercent: Math.round((1 - remaining) * 1000) / 10,
        resetsAt: resetTime(bucket.reset_time),
      });
    }
    if (windows.length === 0) continue;
    const rank = (label: string) => {
      const at = WINDOW_ORDER.indexOf(label);
      return at < 0 ? WINDOW_ORDER.length : at;
    };
    windows.sort((a, b) => rank(a.label) - rank(b.label));
    result.push({ name: typeof group.name === 'string' && group.name !== '' ? group.name : null, windows });
  }
  return result.length === 0 ? null : result;
}

/** The first line of agy's error output, capped. */
function errorLine(result: AgyRunResult): string {
  const text = (result.stderr.trim() || result.stdout.trim()).split('\n')[0] ?? '';
  const line = text.length > ERROR_LINE_CAP ? `${text.slice(0, ERROR_LINE_CAP)}…` : text;
  return line === '' ? `agy usage failed (exit ${result.exitCode ?? 'unknown'})` : `agy usage failed: ${line}`;
}

export class AgyQuotaReader {
  private status: Status = { state: 'reading', reason: null, nextTryAt: null };
  private reading: { asOf: number; groups: MachineQuotaAccount['groups'] } | null = null;
  /** Tower's own last run that answered (succeeded, or exit 2): agy is signed in. */
  private ownSignIn: { at: number } | null = null;
  private lastAttemptAt: number | null = null;
  private inFlight: Promise<void> | null = null;
  private generation = 0;

  constructor(private readonly ports: AgyQuotaPorts) {}

  /** The last result at once; starts an attempt when the floor has passed. */
  ask(minAgeMs = 0): MachineHarnessQuota {
    const now = this.ports.now();
    if (this.inFlight === null && (this.lastAttemptAt === null || now - this.lastAttemptAt >= Math.max(minAgeMs, AGY_QUOTA_FLOOR_MS))) {
      this.lastAttemptAt = now;
      const generation = this.generation;
      this.inFlight = this.attempt(now, generation).finally(() => { this.inFlight = null; });
    }
    return this.snapshot();
  }

  /** Drop the answer of any run now going (the setting was turned off). */
  dropInFlight(): void {
    this.generation++;
  }

  /** Resolves when the attempt now running, if any, has ended. */
  settled(): Promise<void> {
    return this.inFlight ?? Promise.resolve();
  }

  /**
   * Whether agy is signed in (R8): Tower's own last `agy usage` that answered, else the consult
   * lane's cached verdict for `agyBin`, else not known.
   */
  signIn(agyBin: string | null): AgySignIn {
    if (this.ownSignIn !== null) return { signedIn: true, source: 'usage', at: this.ownSignIn.at };
    const cached = agyBin === null ? null : this.ports.cachedVerdict(agyBin);
    if (cached !== null) return { signedIn: cached.state === 'auth', source: 'cache', at: cached.checkedAt };
    return { signedIn: null, source: null, at: null };
  }

  private async attempt(now: number, generation: number): Promise<void> {
    const apply = (status: Status, change?: () => void) => {
      if (generation !== this.generation) return;
      this.status = status;
      change?.();
    };

    const bin = this.ports.agyBin();
    if (bin === null) {
      apply({ state: 'unavailable', reason: this.ports.noBinReason ?? AGY_NOT_INSTALLED_REASON, nextTryAt: null });
      return;
    }
    if (this.ownSignIn === null) {
      const cached = this.ports.cachedVerdict(bin);
      if (cached === null) {
        apply({ state: 'unavailable', reason: AGY_SIGN_IN_UNKNOWN_REASON, nextTryAt: null });
        return;
      }
      if (cached.state !== 'auth') {
        apply({ state: 'signed-out', reason: AGY_SIGNED_OUT_REASON, nextTryAt: null });
        return;
      }
    }

    const result = await this.ports.runUsage(bin);
    const answeredAt = this.ports.now();
    if (result.spawnError !== null) {
      this.ports.log?.('WARN', `Gemini quota: could not run agy usage (${result.spawnError})`);
      apply({ state: 'unreadable', reason: `could not run agy (${result.spawnError})`, nextTryAt: null }, () => { this.ownSignIn = null; });
      return;
    }
    if (result.timedOut) {
      this.ports.log?.('WARN', 'Gemini quota: agy usage timed out');
      apply({ state: 'unreadable', reason: 'agy usage timed out', nextTryAt: null }, () => { this.ownSignIn = null; });
      return;
    }
    if (result.exitCode === AGY_API_KEY_EXIT) {
      apply({ state: 'unavailable', reason: AGY_API_KEY_REASON, nextTryAt: null }, () => {
        this.ownSignIn = { at: answeredAt };
        this.reading = null;
      });
      return;
    }
    if (result.exitCode !== 0) {
      this.ports.log?.('WARN', `Gemini quota: agy usage exited ${result.exitCode ?? 'without a status'}`);
      apply({ state: 'unreadable', reason: errorLine(result), nextTryAt: null }, () => { this.ownSignIn = null; });
      return;
    }
    const groups = parseAgyUsage(result.stdout);
    if (groups === null) {
      this.ports.log?.('WARN', 'Gemini quota: the answer is of a shape Codev does not read');
      apply(
        { state: 'changed', reason: AGY_CHANGED_REASON, nextTryAt: new Date(now + AGY_QUOTA_FLOOR_MS).toISOString() },
        () => { this.ownSignIn = { at: answeredAt }; },
      );
      return;
    }
    apply({ state: 'read', reason: null, nextTryAt: null }, () => {
      this.ownSignIn = { at: answeredAt };
      this.reading = { asOf: answeredAt, groups };
      this.ports.onReading?.(this.snapshot());
    });
  }

  private snapshot(): MachineHarnessQuota {
    const accounts: MachineQuotaAccount[] = this.reading === null
      ? []
      : [{
        label: null,
        current: true,
        // Issue #2452: agy's answer names no account.
        accountKey: null,
        plan: null,
        asOf: new Date(this.reading.asOf).toISOString(),
        groups: this.reading.groups.map((g) => ({ name: g.name, windows: g.windows.map((w) => ({ ...w })) })),
      }];
    const signedInAt = this.ownSignIn === null ? null : new Date(this.ownSignIn.at).toISOString();
    return { harness: 'gemini', ...this.status, accounts, signedInAt };
  }
}

/**
 * Run `agy usage --json` with no shell, stdin closed, `cwd` as its working directory and a 20 s
 * timeout. On Windows an npm `.cmd` shim is unwrapped as the consult lane does.
 */
export function runAgyUsage(cwd: string): (agyBin: string) => Promise<AgyRunResult> {
  return (agyBin) => new Promise((resolve) => {
    const launch = spawnableOnHost(agyBin, ['usage', '--json']);
    const child = execFile(
      launch.command,
      launch.args,
      {
        cwd,
        timeout: AGY_USAGE_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: launch.windowsVerbatimArguments,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, timedOut: false, stdout, stderr, spawnError: null });
          return;
        }
        const code = (error as { code?: unknown }).code;
        if (typeof code === 'string') {
          resolve({ exitCode: null, timedOut: false, stdout, stderr, spawnError: code });
          return;
        }
        const killed = Boolean((error as { killed?: boolean }).killed);
        resolve({ exitCode: typeof code === 'number' ? code : null, timedOut: killed, stdout, stderr, spawnError: null });
      },
    );
    child.stdin?.end();
  });
}
