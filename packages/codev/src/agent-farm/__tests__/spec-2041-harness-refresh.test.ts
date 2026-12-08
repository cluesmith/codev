/**
 * Spec 2041 (plan phase 6): Tower's harness checks run off the request path. The refresher runs
 * them once when started and then every 10 minutes; a failing check keeps the last result with its
 * error; stopping clears the timer; reading never starts a check, so a slow check delays no read.
 * Tower's claude check reads its auth mode from the home directory, whatever Tower's cwd, and under
 * a test it never runs a real harness CLI. Spec 2093 (R8): Gemini is checked too, by Tower's own
 * check, which runs no agy command.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessName } from '@cluesmith/codev-types';
import type { HarnessCheckResult } from '../servers/quota/gemini-harness.js';
import {
  HARNESS_REFRESH_INTERVAL_MS,
  HarnessRefresher,
  createTowerHarnessRefresher,
  harnessSnapshot,
  startHarnessRefresher,
  stopHarnessRefresher,
  towerHarnessCheckEnv,
  TOWER_HARNESS_PATH_ENV,
} from '../servers/machine-status.js';
import { createStubClaude, type StubClaude } from '../../__tests__/helpers/stub-claude.js';
import { AGY_SIGN_IN_UNKNOWN_REASON } from '../servers/quota/agy-quota.js';
import { AGY_NOT_CHECKED_UNDER_TEST } from '../servers/quota/gemini-harness.js';
import { USAGE_HOME_ENV } from '../servers/quota/usage-home.js';
import { createStubAgy, type StubAgy } from './helpers/stub-agy.js';

const ok = (name: MachineHarnessName): HarnessCheckResult => ({ name, installed: true, signedIn: true, plan: null, reason: null });

/** Every harness Tower checks (Spec 2093 R8: Gemini joins the shared CLI checks). */
const ALL = ['claude', 'codex', 'opencode', 'gemini'];

describe('Spec 2041 — the harness refresher', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-02T10:00:00.000Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs once at start, then every 10 minutes', async () => {
    const check = vi.fn(async (name: MachineHarnessName) => ok(name));
    const refresher = new HarnessRefresher({ check });
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(check.mock.calls.map((c) => c[0])).toEqual(ALL);
    expect(refresher.snapshot().every((h) => h.checkedAt === '2026-12-02T10:00:00.000Z')).toBe(true);

    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS - 1);
    expect(check).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(12);
    expect(refresher.snapshot()[0].checkedAt).toBe('2026-12-02T10:20:00.000Z');
    refresher.stop();
  });

  it('a failing check keeps the last result, with its error beside it', async () => {
    let codexFails = false;
    const refresher = new HarnessRefresher({
      check: async (name) => {
        if (name === 'codex' && codexFails) throw new Error('codex hung');
        return ok(name);
      },
    });
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    codexFails = true;
    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS);

    const codex = refresher.snapshot().find((h) => h.name === 'codex')!;
    expect(codex).toEqual({
      name: 'codex', installed: true, signedIn: true, plan: null, reason: null,
      checkedAt: '2026-12-02T10:00:00.000Z', error: 'codex hung',
    });
    expect(refresher.snapshot().find((h) => h.name === 'claude')!.checkedAt).toBe('2026-12-02T10:10:00.000Z');

    codexFails = false;
    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS);
    expect(refresher.snapshot().find((h) => h.name === 'codex')).toMatchObject({ error: null, checkedAt: '2026-12-02T10:20:00.000Z' });
    refresher.stop();
  });

  it('a first check that fails is null with the failure as its reason', async () => {
    const refresher = new HarnessRefresher({ check: async () => { throw new Error('spawn EACCES'); } });
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(refresher.snapshot()[0]).toEqual({
      name: 'claude', installed: null, signedIn: null, plan: null, reason: 'the check failed: spawn EACCES', checkedAt: null, error: 'spawn EACCES',
    });
    refresher.stop();
  });

  it('stop clears the timer: no check runs after it', async () => {
    const check = vi.fn(async (name: MachineHarnessName) => ok(name));
    const refresher = new HarnessRefresher({ check });
    refresher.start();
    await vi.advanceTimersByTimeAsync(0);
    refresher.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * HARNESS_REFRESH_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(4);
  });

  it('reading never starts a check, and a check that takes 10 s delays no read', async () => {
    const check = vi.fn((name: MachineHarnessName) => new Promise<HarnessCheckResult>((resolve) => setTimeout(() => resolve(ok(name)), 10_000)));
    const refresher = new HarnessRefresher({ check });
    for (let i = 0; i < 5; i++) refresher.snapshot();
    expect(check).not.toHaveBeenCalled();

    refresher.start();
    expect(check).toHaveBeenCalledTimes(4);
    // The checks are under way: a read answers at once, with what is known.
    expect(refresher.snapshot().map((h) => h.installed)).toEqual([null, null, null, null]);
    expect(refresher.snapshot()[0].reason).toMatch(/^not checked yet/);
    expect(check).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresher.snapshot().map((h) => h.installed)).toEqual([true, true, true, true]);
    refresher.stop();
  });

  it('a refresh still running when the timer fires is not doubled', async () => {
    const check = vi.fn((name: MachineHarnessName) => new Promise<HarnessCheckResult>((resolve) => setTimeout(() => resolve(ok(name)), HARNESS_REFRESH_INTERVAL_MS + 5_000)));
    const refresher = new HarnessRefresher({ check });
    refresher.start();
    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS);
    expect(check).toHaveBeenCalledTimes(4);
    refresher.stop();
  });

  it('turned off, it never checks and says why', async () => {
    const check = vi.fn(async (name: MachineHarnessName) => ok(name));
    const refresher = new HarnessRefresher({ check, disabledReason: 'off for this test' });
    refresher.start();
    await vi.advanceTimersByTimeAsync(HARNESS_REFRESH_INTERVAL_MS);
    expect(check).not.toHaveBeenCalled();
    expect(refresher.snapshot().map((h) => h.reason)).toEqual(ALL.map(() => 'off for this test'));
  });
});

describe('Spec 2041 — Tower\'s harness checks under a test', () => {
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env[TOWER_HARNESS_PATH_ENV];
  });

  afterEach(() => {
    stopHarnessRefresher();
    if (saved === undefined) delete process.env[TOWER_HARNESS_PATH_ENV];
    else process.env[TOWER_HARNESS_PATH_ENV] = saved;
  });

  it('run no CLI without stub CLIs named, and say so', () => {
    delete process.env[TOWER_HARNESS_PATH_ENV];
    const settings = towerHarnessCheckEnv();
    expect(settings).toEqual({ disabledReason: expect.stringContaining(TOWER_HARNESS_PATH_ENV) });
    startHarnessRefresher();
    expect(harnessSnapshot().every((h) => h.installed === null && h.reason!.includes(TOWER_HARNESS_PATH_ENV))).toBe(true);
  });

  it('look the CLIs up only on the stub PATH named', () => {
    process.env[TOWER_HARNESS_PATH_ENV] = '/stubs/bin';
    expect(towerHarnessCheckEnv({ PATH: '/usr/bin', [TOWER_HARNESS_PATH_ENV]: '/stubs/bin', OTHER: 'x' })).toEqual({
      env: { PATH: '/stubs/bin', [TOWER_HARNESS_PATH_ENV]: '/stubs/bin', OTHER: 'x' },
    });
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2093 — Gemini in Tower\'s harness checks', () => {
  const SAVED = [TOWER_HARNESS_PATH_ENV, 'CODEV_AGY_BIN', USAGE_HOME_ENV] as const;
  let savedEnv: Record<string, string | undefined>;
  let dir: string;
  let agy: StubAgy;

  beforeEach(() => {
    savedEnv = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-gemini-check-')));
    fs.mkdirSync(path.join(dir, 'stubs'));
    agy = createStubAgy(path.join(dir, 'agy'));
    process.env[TOWER_HARNESS_PATH_ENV] = path.join(dir, 'stubs');
    process.env.CODEV_AGY_BIN = agy.bin;
  });

  afterEach(() => {
    stopHarnessRefresher();
    for (const k of SAVED) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function gemini() {
    const refresher = createTowerHarnessRefresher();
    await refresher.refresh();
    return refresher.snapshot().find((h) => h.name === 'gemini');
  }

  it('Gemini is a row: installed from the pinned agy, signed in from the fixture home\'s verdict, and nothing runs', async () => {
    const cache = path.join(dir, 'home', '.cache', 'codev');
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(path.join(cache, 'agy-auth.json'), JSON.stringify({ state: 'auth', checkedAt: Date.now() - 5 * 60_000, agyBinPath: agy.bin, agyAuthMtime: null }));
    process.env[USAGE_HOME_ENV] = path.join(dir, 'home');

    expect(await gemini()).toMatchObject({
      name: 'gemini', installed: true, signedIn: true, plan: null, reason: 'as the Gemini consult lane last recorded it, 5 min ago',
    });
    expect(agy.invocations()).toEqual([]);
  });

  it('under a test without a fixture home, no verdict is read: sign-in is not known', async () => {
    delete process.env[USAGE_HOME_ENV];
    expect(await gemini()).toMatchObject({ name: 'gemini', installed: true, signedIn: null, reason: AGY_SIGN_IN_UNKNOWN_REASON });
    expect(agy.invocations()).toEqual([]);
  });

  it('under a test without a pinned agy, the row is not checked', async () => {
    delete process.env.CODEV_AGY_BIN;
    expect(await gemini()).toMatchObject({ name: 'gemini', installed: null, signedIn: null, reason: AGY_NOT_CHECKED_UNDER_TEST });
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2041 — Tower\'s claude check reads machine config only', () => {
  const SAVED = ['HOME', 'CODEV_CLAUDE_BIN', 'ANTHROPIC_API_KEY', TOWER_HARNESS_PATH_ENV] as const;
  let savedEnv: Record<string, string | undefined>;
  let originalCwd: string;
  let dir: string;
  let stub: StubClaude;

  beforeEach(() => {
    savedEnv = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
    originalCwd = process.cwd();
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-refresh-')));
    stub = createStubClaude({
      authStatus: { stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' }) },
    });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const k of SAVED) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    stub.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the auth mode comes from the home directory, whatever Tower\'s cwd', async () => {
    const home = path.join(dir, 'home');
    fs.mkdirSync(path.join(home, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codev', 'config.json'), JSON.stringify({ consult: { claudeAuth: 'api-key' } }));
    // Tower's cwd is a workspace that says the opposite: were it read, the key would be withheld.
    const cwd = path.join(dir, 'workspace');
    fs.mkdirSync(path.join(cwd, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.codev', 'config.json'), JSON.stringify({ consult: { claudeAuth: 'login' } }));
    fs.mkdirSync(path.join(dir, 'stubs'));

    process.env.HOME = home;
    process.chdir(cwd);
    process.env.CODEV_CLAUDE_BIN = stub.bin;
    process.env.ANTHROPIC_API_KEY = 'placeholder-api-key-value';
    process.env[TOWER_HARNESS_PATH_ENV] = path.join(dir, 'stubs');

    const refresher = createTowerHarnessRefresher();
    await refresher.refresh();
    expect(refresher.snapshot()[0]).toMatchObject({ name: 'claude', installed: true, signedIn: true });
    expect(stub.invocations('authStatus')).toHaveLength(1);
    expect(stub.invocations('authStatus')[0].env.ANTHROPIC_API_KEY).toBe('placeholder-api-key-value');
  });
});
