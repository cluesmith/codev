/**
 * Spec 2093 (R7d, R8, test scenario 8c): Gemini's quota from `agy usage --json`, against a stub agy
 * that records every run, and the consult lane's verdict read from a fixture cache. The real agy is
 * never run. POSIX only: the stub is a shell script.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessQuota } from '@cluesmith/codev-types';
import { readAgyAuthVerdict } from '../../commands/consult/agy-auth-cache.js';
import {
  AGY_API_KEY_REASON,
  AGY_CHANGED_REASON,
  AGY_QUOTA_FLOOR_MS,
  AGY_SIGN_IN_UNKNOWN_REASON,
  AGY_SIGNED_OUT_REASON,
  AgyQuotaReader,
  parseAgyUsage,
  runAgyUsage,
} from '../servers/quota/agy-quota.js';
import { AGY_NOT_CHECKED_UNDER_TEST, checkGeminiHarness } from '../servers/quota/gemini-harness.js';
import { createStubAgy, type StubAgy } from './helpers/stub-agy.js';

const NOW = Date.parse('2026-12-05T10:00:00.000Z');
const MINUTE = 60_000;

describe.skipIf(process.platform === 'win32')('Spec 2093 — Gemini quota from agy usage', () => {
  let root: string;
  let cacheDir: string;
  let cwd: string;
  let stub: StubAgy;
  let now: number;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-agy-')));
    cacheDir = path.join(root, 'cache');
    cwd = path.join(root, 'state');
    fs.mkdirSync(cacheDir);
    fs.mkdirSync(cwd);
    stub = createStubAgy(path.join(root, 'stub'));
    now = NOW;
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function verdict(state: 'auth' | 'unauth', agyBinPath = stub.bin): void {
    fs.writeFileSync(path.join(cacheDir, 'agy-auth.json'), JSON.stringify({ state, checkedAt: NOW - 3 * 60 * MINUTE, agyBinPath, agyAuthMtime: null }));
  }

  function reader(): AgyQuotaReader {
    return new AgyQuotaReader({
      now: () => now,
      agyBin: () => stub.bin,
      cachedVerdict: (bin) => readAgyAuthVerdict(cacheDir, bin),
      runUsage: runAgyUsage(cwd),
    });
  }

  async function read(r: AgyQuotaReader): Promise<MachineHarnessQuota> {
    r.ask();
    await r.settled();
    return r.ask();
  }

  it('reads the groups, and the share used from the remaining fraction', async () => {
    verdict('auth');
    const quota = await read(reader());
    expect(quota.state).toBe('read');
    expect(quota.accounts).toHaveLength(1);
    const [account] = quota.accounts;
    // Issue #2452: agy's answer names no account, so there is no key.
    expect(account).toMatchObject({ label: null, current: true, accountKey: null, plan: null, asOf: new Date(NOW).toISOString() });
    expect(account.groups.map((g) => ({ name: g.name, windows: g.windows.map((w) => [w.label, w.usedPercent]) }))).toEqual([
      { name: 'Gemini Models', windows: [['5-hour', 10], ['weekly', 35]] },
      { name: 'Claude and GPT models', windows: [['5-hour', 0], ['weekly', 12]] },
    ]);
    expect(account.groups[0].windows.every((w) => w.resetsAt !== null)).toBe(true);
    expect(stub.invocations()).toEqual([{ args: ['usage', '--json'], cwd }]);
  });

  it('exit 2 is an API-key sign-in: no account quota', async () => {
    verdict('auth');
    stub.answer({ stdout: '', stderr: 'Using GEMINI_API_KEY', exitCode: 2 });
    expect(await read(reader())).toMatchObject({ state: 'unavailable', reason: AGY_API_KEY_REASON, accounts: [] });
  });

  it('a malformed answer is `changed`', async () => {
    verdict('auth');
    stub.answer({ stdout: '{"command":{"data":{"quota":"elsewhere"}}}' });
    const quota = await read(reader());
    expect(quota).toMatchObject({ state: 'changed', reason: AGY_CHANGED_REASON, accounts: [] });
    expect(quota.nextTryAt).toBe(new Date(NOW + AGY_QUOTA_FLOOR_MS).toISOString());
    expect(parseAgyUsage('not json')).toBeNull();
    expect(parseAgyUsage(JSON.stringify({ command: { data: { groups: [{ name: 'x', buckets: [{ window: '5h' }] }] } } }))).toBeNull();
  });

  it('another failure keeps the last reading, with the first line of agy\'s error, capped', async () => {
    verdict('auth');
    const r = reader();
    await read(r);
    now += AGY_QUOTA_FLOOR_MS;
    stub.answer({ stdout: '', stderr: `${'e'.repeat(300)}\nsecond line`, exitCode: 1 });
    const quota = await read(r);
    expect(quota.state).toBe('unreadable');
    expect(quota.reason).toBe(`agy usage failed: ${'e'.repeat(200)}…`);
    expect(quota.accounts[0].asOf).toBe(new Date(NOW).toISOString());
  });

  it('with no verdict, agy is not run and the row says sign-in is not known', async () => {
    const quota = await read(reader());
    expect(quota).toMatchObject({ state: 'unavailable', reason: AGY_SIGN_IN_UNKNOWN_REASON });
    expect(stub.invocations()).toEqual([]);
  });

  it('with a signed-out verdict, agy is not run and the row says signed out', async () => {
    verdict('unauth');
    expect(await read(reader())).toMatchObject({ state: 'signed-out', reason: AGY_SIGNED_OUT_REASON });
    expect(stub.invocations()).toEqual([]);
  });

  it('a verdict recorded for another agy counts as none', async () => {
    verdict('auth', '/somewhere/else/agy');
    expect(await read(reader())).toMatchObject({ state: 'unavailable', reason: AGY_SIGN_IN_UNKNOWN_REASON });
    expect(stub.invocations()).toEqual([]);
  });

  it('with no agy to run: not installed, or, where only a pinned stub may run, the reason it gives', async () => {
    const none = (noBinReason?: string) => new AgyQuotaReader({
      now: () => now, agyBin: () => null, cachedVerdict: () => null, runUsage: runAgyUsage(cwd), ...(noBinReason ? { noBinReason } : {}),
    });
    expect(await read(none())).toMatchObject({ state: 'unavailable', reason: 'agy is not installed' });
    expect(await read(none(AGY_NOT_CHECKED_UNDER_TEST))).toMatchObject({ state: 'unavailable', reason: AGY_NOT_CHECKED_UNDER_TEST });
    expect(stub.invocations()).toEqual([]);
  });

  it('runs at most once per 10 minutes', async () => {
    verdict('auth');
    const r = reader();
    await read(r);
    now += AGY_QUOTA_FLOOR_MS - 1;
    await read(r);
    expect(stub.invocations()).toHaveLength(1);
    now += 1;
    await read(r);
    expect(stub.invocations()).toHaveLength(2);
  });

  it('signed in: Tower\'s own run once it has answered, the consult lane\'s verdict before', async () => {
    verdict('auth');
    const r = reader();
    expect(r.signIn(stub.bin)).toEqual({ signedIn: true, source: 'cache', at: NOW - 3 * 60 * MINUTE });
    await read(r);
    expect(r.signIn(stub.bin)).toEqual({ signedIn: true, source: 'usage', at: NOW });

    const fresh = reader();
    verdict('unauth');
    expect(fresh.signIn(stub.bin)).toMatchObject({ signedIn: false, source: 'cache' });
    fs.rmSync(path.join(cacheDir, 'agy-auth.json'));
    expect(fresh.signIn(stub.bin)).toEqual({ signedIn: null, source: null, at: null });
  });

  it('the entry says when Tower\'s own run last answered (R8): a reading, an API-key sign-in or another shape; not before, nor after a failure', async () => {
    verdict('auth');
    const r = reader();
    expect(r.ask().signedInAt).toBeNull();
    await r.settled();
    expect(r.ask()).toMatchObject({ state: 'read', signedInAt: new Date(NOW).toISOString() });

    now += AGY_QUOTA_FLOOR_MS;
    stub.answer({ stdout: '', stderr: 'Using GEMINI_API_KEY', exitCode: 2 });
    expect(await read(r)).toMatchObject({ state: 'unavailable', reason: AGY_API_KEY_REASON, signedInAt: new Date(now).toISOString() });

    now += AGY_QUOTA_FLOOR_MS;
    stub.answer({ stdout: '{"command":{"data":{"quota":"elsewhere"}}}' });
    expect(await read(r)).toMatchObject({ state: 'changed', signedInAt: new Date(now).toISOString() });

    now += AGY_QUOTA_FLOOR_MS;
    stub.answer({ stdout: '', stderr: 'boom', exitCode: 1 });
    expect(await read(r)).toMatchObject({ state: 'unreadable', signedInAt: null });
  });

  it('the harness check reports Gemini from the verdict, with its age, and runs nothing', async () => {
    verdict('auth');
    const r = reader();
    const ports = { notCheckedReason: null, now: () => now, agyBin: () => stub.bin, signIn: (bin: string | null) => r.signIn(bin) };
    expect(await checkGeminiHarness(ports)).toEqual({
      name: 'gemini', installed: true, signedIn: true, plan: null, reason: 'as the Gemini consult lane last recorded it, 3 h ago',
    });
    expect(await checkGeminiHarness({ ...ports, agyBin: () => null })).toMatchObject({ name: 'gemini', installed: false });
    expect(await checkGeminiHarness({ ...ports, notCheckedReason: 'not checked here' })).toMatchObject({ installed: null, reason: 'not checked here' });
    expect(stub.invocations()).toEqual([]);
  });
});
