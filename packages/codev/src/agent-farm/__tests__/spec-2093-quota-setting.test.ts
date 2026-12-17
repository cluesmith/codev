/**
 * Spec 2093 (R7f, test scenario 8d): `tower.quotaCalls` turns the Claude and Gemini quota reads off.
 * Through the `QuotaReaders` facade, with every port a spy: the Claude credential and account-file
 * readers, the fetch, and a stub agy that logs each run. Codex reads fixture rollouts either way.
 * POSIX only: the stub agy is a shell script.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessQuota } from '@cluesmith/codev-types';
import { readAgyAuthVerdict } from '../../commands/consult/agy-auth-cache.js';
import { AgyQuotaReader, runAgyUsage } from '../servers/quota/agy-quota.js';
import { ClaudeUsageReader, type UsageFetch } from '../servers/quota/claude-usage.js';
import { CodexQuotaReader } from '../servers/quota/codex-quota.js';
import { QUOTA_OFF_REASON, QuotaReaders } from '../servers/quota/index.js';
import { createStubAgy, type StubAgy } from './helpers/stub-agy.js';

const START = Date.now();
const MINUTE = 60_000;
const MALFORMED = 'tower.quotaCalls in ~/.codev/config.json must be true or false, got "no"';

const CREDENTIAL = JSON.stringify({
  claudeAiOauth: { accessToken: 'made-up-token', expiresAt: START + 24 * 60 * MINUTE, subscriptionType: 'max', accountUuid: 'acct-1' },
});
const USAGE = JSON.stringify({ five_hour: { utilization: 31, resets_at: null }, seven_day: { utilization: 58, resets_at: null } });

describe.skipIf(process.platform === 'win32')('Spec 2093 — tower.quotaCalls', () => {
  let root: string;
  let stub: StubAgy;
  let now: number;
  let setting: () => boolean;
  let respond: () => Promise<Response>;
  let readCredential: ReturnType<typeof vi.fn<() => Promise<string | null>>>;
  let readAccountFile: ReturnType<typeof vi.fn<() => Promise<string | null>>>;
  let fetchSpy: ReturnType<typeof vi.fn<UsageFetch>>;
  let quotaCalls: ReturnType<typeof vi.fn<() => boolean>>;
  let claude: ClaudeUsageReader;
  let agy: AgyQuotaReader;
  let codex: CodexQuotaReader;
  let readers: QuotaReaders;
  /** agy runs started and not yet ended. */
  let agyRunsGoing: number;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-setting-')));
    now = START;
    setting = () => true;
    respond = () => Promise.resolve(new Response(USAGE, { status: 200 }));

    stub = createStubAgy(path.join(root, 'stub'));
    const cacheDir = path.join(root, 'home', '.cache', 'codev');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'agy-auth.json'), JSON.stringify({ state: 'auth', checkedAt: START, agyBinPath: stub.bin, agyAuthMtime: null }));

    const day = path.join(root, 'home', '.codex', 'sessions', '2026', '12', '05');
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { creator_account_id: 'acct-codex-0001' } }),
      JSON.stringify({
        timestamp: new Date(START - MINUTE).toISOString(),
        type: 'event_msg',
        payload: { type: 'token_count', rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: null }, plan_type: 'pro' } },
      }),
      '',
    ].join('\n'));

    readCredential = vi.fn(async () => CREDENTIAL);
    readAccountFile = vi.fn(async () => null);
    fetchSpy = vi.fn<UsageFetch>(() => respond());
    quotaCalls = vi.fn(() => setting());
    claude = new ClaudeUsageReader({
      now: () => now, readCredential, readAccountFile, fetch: fetchSpy, usageUrl: { url: 'http://127.0.0.1:9/usage' }, userAgent: 'codev-tower/test',
    });
    agyRunsGoing = 0;
    const runUsage = runAgyUsage(root);
    agy = new AgyQuotaReader({
      now: () => now,
      agyBin: () => stub.bin,
      cachedVerdict: (bin) => readAgyAuthVerdict(cacheDir, bin),
      runUsage: (bin) => {
        agyRunsGoing++;
        return runUsage(bin).finally(() => { agyRunsGoing--; });
      },
    });
    codex = new CodexQuotaReader({ now: () => now, codexHome: path.join(root, 'home', '.codex') });
    readers = new QuotaReaders({ quotaCalls, claude, codex, agy });
  });

  afterEach(async () => {
    // An agy run still going writes the stub's log under `root` while it is removed: ENOTEMPTY
    // (#2407). Each test waits for what it started; this names one that did not, after waiting for
    // it so the removal is safe. Not Claude: its fetch is a spy a failed test may never answer, and
    // it writes nothing here.
    const outlived = agyRunsGoing;
    await Promise.all([agy.settled(), codex.settled()]);
    fs.rmSync(root, { recursive: true, force: true });
    expect(outlived, 'an agy run the test started was still going when it ended').toBe(0);
  });

  /** Every reader's attempt now going, ended. */
  const settle = () => Promise.all([claude.settled(), agy.settled(), codex.settled()]);

  async function ask(): Promise<MachineHarnessQuota[]> {
    readers.ask();
    await settle();
    return readers.ask();
  }

  const entry = (quota: MachineHarnessQuota[], harness: string) => quota.find((q) => q.harness === harness)!;

  it('off: nothing is read, called or run, across asks past the floor; Codex still shows', async () => {
    setting = () => false;
    let quota: MachineHarnessQuota[] = [];
    for (let i = 0; i < 4; i++) {
      quota = await ask();
      now += 11 * MINUTE;
    }
    expect(quotaCalls).toHaveBeenCalled();
    expect(readCredential).not.toHaveBeenCalled();
    expect(readAccountFile).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(stub.invocations()).toEqual([]);

    for (const harness of ['claude', 'gemini']) {
      expect(entry(quota, harness)).toEqual({ harness, state: 'off', reason: QUOTA_OFF_REASON, nextTryAt: null, accounts: [] });
    }
    expect(QUOTA_OFF_REASON).toContain('tower.quotaCalls');
    expect(entry(quota, 'codex')).toMatchObject({ state: 'read', accounts: [expect.objectContaining({ plan: 'pro' })] });
  });

  it('set back to true, the next ask starts the readers', async () => {
    setting = () => false;
    await ask();
    now += 11 * MINUTE;
    setting = () => true;
    const quota = await ask();
    expect(readCredential).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(stub.invocations()).toHaveLength(1);
    expect(entry(quota, 'claude').state).toBe('read');
    expect(entry(quota, 'gemini').state).toBe('read');
  });

  it('a malformed value reads `unreadable` with the config\'s error, and calls nothing', async () => {
    setting = () => { throw new Error(MALFORMED); };
    const quota = await ask();
    for (const harness of ['claude', 'gemini']) {
      expect(entry(quota, harness)).toEqual({ harness, state: 'unreadable', reason: MALFORMED, nextTryAt: null, accounts: [] });
    }
    expect(readCredential).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(stub.invocations()).toEqual([]);
    expect(entry(quota, 'codex').state).toBe('read');
  });

  it('a call in flight when it turns off: its answer is dropped', async () => {
    // A stub slow to start, as on a loaded machine: the run the first ask starts outlives its
    // Claude call, and the test must still wait for it (#2407).
    stub.answer({ holdMs: 300 });
    let release: ((response: Response) => void) | null = null;
    respond = () => new Promise((resolve) => { release = resolve; });
    readers.ask();
    await vi.waitFor(() => expect(release).not.toBeNull());

    setting = () => false;
    expect(entry(readers.ask(), 'claude').state).toBe('off');
    release!(new Response(USAGE, { status: 200 }));
    await settle(); // the first ask started all three readers, the agy run and the Codex pass too

    // On again within the floor: no new call or run, and the dropped answers were never kept.
    setting = () => true;
    const quota = readers.ask();
    expect(entry(quota, 'claude')).toMatchObject({ state: 'reading', accounts: [] });
    expect(entry(quota, 'gemini')).toMatchObject({ state: 'reading', accounts: [] });
    await settle();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(stub.invocations()).toHaveLength(1);
  });
});
