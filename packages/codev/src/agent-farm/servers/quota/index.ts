/**
 * Spec 2093 (R7, R7f): the quota readers behind one facade. The usage read asks it on each request;
 * it answers at once with each reader's last result and starts any reader whose floor has passed.
 *
 * **The setting (R7f).** On each ask, before any reader starts, it reads `tower.quotaCalls` from the
 * machine config. Off (`false`): the Claude and Gemini entries are `off`, naming the setting, with no
 * accounts, and neither reader is started; an answer from a call already in flight is dropped. A
 * malformed value: `unreadable`, with the config's error, and nothing started. The Codex reader
 * reads rollout files already on the machine (no credential, no call, no process) and runs either way.
 */

import type { MachineHarnessName, MachineHarnessQuota } from '@cluesmith/codev-types';
import { readAgyAuthVerdict } from '../../../commands/consult/agy-auth-cache.js';
import { loadMachineConfig } from '../../../lib/config.js';
import { registerTestReset } from '../../../lib/test-env.js';
import { version as codevVersion } from '../../../version.js';
import { AGENT_FARM_DIR } from '../../lib/tower-client.js';
import { AgyQuotaReader, runAgyUsage, type AgyQuotaPorts } from './agy-quota.js';
import {
  ClaudeUsageReader,
  claudeCredentialReader,
  keychainCredentialReader,
  optionalFileReader,
  type UsageFetch,
} from './claude-usage.js';
import { CodexQuotaReader } from './codex-quota.js';
import { AGY_NOT_CHECKED_UNDER_TEST, pinnedAgyBin, resolveAgyBin } from './gemini-harness.js';
import { resolveUsageHome, type ClaudeKeychainItem, type UsagePaths } from './usage-home.js';

export const QUOTA_OFF_REASON = 'Quota reading is turned off (tower.quotaCalls in ~/.codev/config.json)';
export const OPENCODE_QUOTA_REASON = 'OpenCode is multi-provider; it has no quota of its own';

/** The readers the facade asks, and the setting it reads first. */
export interface QuotaReadersParts {
  /** `tower.quotaCalls`: true unless set false. Throws, naming the key, for a malformed value. */
  quotaCalls(): boolean;
  claude: Pick<ClaudeUsageReader, 'ask' | 'dropInFlight'>;
  codex: Pick<CodexQuotaReader, 'ask'>;
  agy: Pick<AgyQuotaReader, 'ask' | 'dropInFlight'>;
}

export class QuotaReaders {
  constructor(private readonly parts: QuotaReadersParts) {}

  private restriction(): { state: 'off' | 'unreadable'; reason: string } | null {
    let off: { state: 'off' | 'unreadable'; reason: string } | null;
    try {
      off = this.parts.quotaCalls() ? null : { state: 'off', reason: QUOTA_OFF_REASON };
    } catch (err) {
      off = { state: 'unreadable', reason: err instanceof Error ? err.message : String(err) };
    }
    if (off !== null) {
      this.parts.claude.dropInFlight();
      this.parts.agy.dropInFlight();
    }
    return off;
  }

  /** One entry per harness: Claude, Codex, Gemini, OpenCode. */
  ask(): MachineHarnessQuota[] {
    const off = this.restriction();
    const codex = this.parts.codex.ask();
    const opencode: MachineHarnessQuota = { harness: 'opencode', state: 'unavailable', reason: OPENCODE_QUOTA_REASON, nextTryAt: null, accounts: [] };
    if (off !== null) {
      const entry = (harness: MachineHarnessName): MachineHarnessQuota => ({ harness, ...off, nextTryAt: null, accounts: [] });
      return [entry('claude'), codex, entry('gemini'), opencode];
    }
    return [this.parts.claude.ask(), codex, this.parts.agy.ask(), opencode];
  }

  /** #2453: the same readers and holds, with a longer floor, only for running harnesses. */
  poll(running: ReadonlySet<MachineHarnessName>): void {
    const off = this.restriction();
    const minAge = 30 * 60_000 + 1;
    if (running.has('codex')) this.parts.codex.ask(minAge);
    if (off !== null) return;
    if (running.has('claude')) this.parts.claude.ask(minAge);
    if (running.has('gemini')) this.parts.agy.ask(minAge);
  }
}

/** What Tower's readers are built from; each defaults to the machine's own. */
export interface QuotaDeps {
  onReading?: (reading: MachineHarnessQuota) => void;
  now?: () => number;
  /** Reads `tower.quotaCalls`; default the machine config. */
  quotaCalls?: () => boolean;
  /** Builds the Keychain reader for an item; default `/usr/bin/security`. */
  keychain?: (item: ClaudeKeychainItem) => () => Promise<string | null>;
  fetch?: UsageFetch;
  /** Runs `agy usage --json`; default in Tower's state directory. */
  runAgyUsage?: AgyQuotaPorts['runUsage'];
  /** Finds agy when the home allows looking for it; default the consult lane's resolver. */
  resolveAgyBin?: () => string | null;
  log?: (level: 'INFO' | 'WARN', message: string) => void;
}

/** Tower's quota readers over `paths`, and the parts the harness check reads. */
export interface TowerQuota {
  readers: QuotaReaders;
  agy: AgyQuotaReader;
  agyBin(): string | null;
}

/** `tower.quotaCalls` as the machine config says it: true unless it says false. */
export function machineQuotaCalls(): boolean {
  return loadMachineConfig().tower?.quotaCalls !== false;
}

export function createQuotaReaders(paths: UsagePaths, deps: QuotaDeps = {}): TowerQuota {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log;
  const onReading = deps.onReading;
  const claude = new ClaudeUsageReader({
    now,
    onReading,
    readCredential: claudeCredentialReader(paths, deps.keychain ?? ((item) => keychainCredentialReader(item))),
    readAccountFile: optionalFileReader(paths.claudeAccountFile, "Claude Code's account file"),
    fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
    usageUrl: paths.claudeUsageUrl,
    userAgent: `codev-tower/${codevVersion}`,
    log,
  });
  const codex = new CodexQuotaReader({ now, codexHome: paths.codexHome, log, onReading });
  const agyBin = paths.agyBin === 'pinned-only' ? () => pinnedAgyBin() : (deps.resolveAgyBin ?? resolveAgyBin);
  const agy = new AgyQuotaReader({
    now,
    onReading,
    agyBin,
    // With a fixture home only a pinned stub runs: none pinned is "not checked", as the harness row says.
    ...(paths.agyBin === 'pinned-only' ? { noBinReason: AGY_NOT_CHECKED_UNDER_TEST } : {}),
    cachedVerdict: (bin) => readAgyAuthVerdict(paths.agyAuthCacheDir, bin),
    runUsage: deps.runAgyUsage ?? runAgyUsage(AGENT_FARM_DIR),
    log,
  });
  const readers = new QuotaReaders({ quotaCalls: deps.quotaCalls ?? machineQuotaCalls, claude, codex, agy });
  return { readers, agy, agyBin };
}

let towerQuota: { key: string; quota: TowerQuota } | null = null;
let towerObserver: QuotaDeps['onReading'];

export function observeTowerQuota(observer: QuotaDeps['onReading']): void {
  towerObserver = observer;
}
/** Tower's log, once a caller has given it: the readers write through this, whoever made them. */
let towerLog: QuotaDeps['log'] | undefined;
registerTestReset(() => {
  towerQuota = null;
  towerLog = undefined;
  towerObserver = undefined;
});

/**
 * Tower's readers over `paths`, made once and kept, so their floors and last readings hold across
 * requests. Made again only if the paths change (a test that moves its fixture home). The harness
 * check makes them at Tower's start without a log, so the log is adopted from the first caller
 * that has one (the usage read) rather than fixed when they are made.
 */
export function towerQuotaReaders(paths: UsagePaths, log?: QuotaDeps['log']): TowerQuota {
  if (log !== undefined) towerLog = log;
  const key = JSON.stringify(paths);
  if (towerQuota === null || towerQuota.key !== key) {
    towerQuota = { key, quota: createQuotaReaders(paths, {
      log: (level, message) => towerLog?.(level, message),
      onReading: (reading) => {
        try {
          towerObserver?.(reading);
        } catch (err) {
          towerLog?.('WARN', `Quota watch: could not observe a reading (${(err as Error).message})`);
        }
      },
    }) };
  }
  return towerQuota.quota;
}

/** The harnesses in the readers' order. */
const QUOTA_HARNESSES: readonly MachineHarnessName[] = ['claude', 'codex', 'gemini', 'opencode'];

/**
 * Issue #2452: Tower's readers asked now, as the usage read asks them: each one's last result at
 * once, and a reading started where one is due. With no usage home to read (under a test without a
 * fixture home), each harness is `unreadable` with why, and nothing is read, called or spawned.
 */
export function askTowerQuota(log?: QuotaDeps['log']): MachineHarnessQuota[] {
  const home = resolveUsageHome();
  if (home.kind === 'off') {
    return QUOTA_HARNESSES.map((harness) => ({ harness, state: 'unreadable', reason: home.reason, nextTryAt: null, accounts: [] }));
  }
  return towerQuotaReaders(home.paths, log).readers.ask();
}
