/**
 * Regression tests for the agy auth-state pre-flight cache (Issue #1077).
 *
 * The bug: an unauthenticated `agy` opens an OAuth browser tab *before* printing
 * the OAuth URL that the gemini lane detects, so post-spawn detection cannot stop
 * the tab. A CMAP burst is N separate consult processes, so N tabs landed
 * (12-15 observed in the wild).
 *
 * The lane's guarantee, pinned below: across a burst against an unauthenticated
 * agy, **agy is spawned once per TTL window**, and every other call decides from the
 * shared filesystem cache and never spawns. An agy that is slow to say it is signed
 * out costs one more spawn for each 3 s it stays silent, never the whole burst (#2309).
 *
 * These tests use a fake `agy` (via `CODEV_AGY_BIN`) that records every
 * invocation as a per-PID file — so "did we spawn?" is asserted against observed
 * process starts, not mocks. Because the cache and lock live entirely on disk,
 * concurrent in-process calls exercise exactly the same coordination path that
 * separate `consult` processes do.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  checkCachedAgyAuth,
  recordAgyAuthState,
  clearAgyAuthCache,
  preflightAgyAuth,
  agyAuthCacheDir,
} from '../agy-auth-cache.js';
import { _runAgyConsultation } from '../index.js';
import { removeFakeCliTempDir } from './fake-cli-temp-dir.js';
import { writeNodeScript } from '../../../__tests__/helpers/warm-executables.js';

/**
 * Skipped on native Windows by owner ruling until #1925 finds and fixes the cause:
 * under full-suite load its temp dir hit EPERM on cleanup in about half the runs,
 * held for minutes. Runs everywhere else.
 */
const describeOffWindows = describe.skipIf(process.platform === 'win32');

/** Env keys this suite manipulates; restored wholesale after each test. */
const ENV_KEYS = [
  'CODEV_AGY_BIN',
  'CODEV_AGY_AUTH_CACHE_DIR',
  'CODEV_AGY_AUTH_CACHE_DISABLE',
  'CODEV_AGY_AUTH_CACHE_TTL_UNAUTH_MS',
  'CODEV_AGY_AUTH_CACHE_TTL_AUTH_MS',
  'CODEV_AGY_AUTH_CACHE_WAIT_MS',
  'FAKE_AGY_SPAWN_DIR',
  'FAKE_AGY_MODE',
  'FAKE_AGY_BANNER_DELAY_MS',
] as const;

let dir: string;
let savedEnv: Record<string, string | undefined>;

/** Absolute path of the fake agy binary for the current test. */
let fakeAgy: string;
/**
 * One empty file per fake agy invocation, named by its PID. Never a shared append log:
 * concurrent appends from a burst of fakes clobbered one PID to `8` on Windows (#1922),
 * which left the survivor check blind to that process.
 */
let spawnDir: string;

/**
 * A stand-in for the `agy` CLI. `FAKE_AGY_MODE=unauth` reproduces the upstream
 * behaviour this issue is about: print the OAuth banner, then sit there waiting
 * for an interactive login that can never complete headlessly.
 */
const FAKE_AGY_SOURCE = `const fs = require('node:fs');
fs.writeFileSync(require('node:path').join(process.env.FAKE_AGY_SPAWN_DIR, String(process.pid)), '');
if (process.argv[2] === '--version') { console.log('1.0.10-fake'); process.exit(0); }
if (process.env.FAKE_AGY_MODE === 'unauth' || process.env.FAKE_AGY_MODE === 'unauth-slow') {
  // 'unauth-slow' emits the banner *after* the lane's marker-free grace period,
  // the case that used to leave a false 'auth' verdict cached.
  const delay = process.env.FAKE_AGY_MODE === 'unauth-slow' ? Number(process.env.FAKE_AGY_BANNER_DELAY_MS) : 0;
  setTimeout(() => {
    process.stderr.write('Please visit https://accounts.google.com/o/oauth2/auth?client_id=fake\\n');
  }, delay);
  setTimeout(() => process.exit(1), 30000);   // hang like real agy; the lane kills us
} else {
  process.stdout.write('---\\nVERDICT: APPROVE\\nSUMMARY: ok\\nCONFIDENCE: HIGH\\n---\\n');
  process.exit(0);
}
`;

/**
 * Install the fake agy the way the host installs a CLI and return the path to pin in
 * `CODEV_AGY_BIN`. POSIX: a script that execs node on it, so the PID stays the same. It is not a
 * new executable file: on a busy Mac the first run of one took longer than the 3 s after which the
 * lane takes a silent agy for signed in, and the whole burst was let through (#2277). Native Windows
 * cannot start an extensionless script, so there the script sits beside an npm-style `.cmd` shim,
 * which the lane resolves to `node <entry>` exactly as it does for an npm-installed CLI.
 */
function installFakeAgy(installDir: string): string {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(installDir, 'agy.cjs'), FAKE_AGY_SOURCE);
    const shim = path.join(installDir, 'agy.cmd');
    fs.writeFileSync(shim, '@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\agy.cjs" %*\r\n');
    return shim;
  }
  const bin = path.join(installDir, 'agy');
  writeNodeScript(bin, FAKE_AGY_SOURCE);
  return bin;
}

/**
 * Run the fake agy once before a test that times it, and forget that run: macOS scans a new
 * executable on its first run, which takes seconds on a busy machine.
 */
function runFakeAgyOnceUntimed(): void {
  execFileSync(fakeAgy, ['--version']);
  for (const pid of spawnedPids()) fs.unlinkSync(path.join(spawnDir, String(pid)));
}

/** Invocations of the fake agy so far — i.e. how many browser tabs would exist. */
function spawnCount(): number {
  return spawnedPids().length;
}

/** Every PID a fake agy recorded for itself in this test. */
function spawnedPids(): number[] {
  if (!fs.existsSync(spawnDir)) return [];
  return fs.readdirSync(spawnDir).map(Number);
}

function setMode(mode: 'auth' | 'unauth' | 'unauth-slow'): void {
  process.env.FAKE_AGY_MODE = mode;
}

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-auth-cache-test-'));
  fakeAgy = installFakeAgy(dir);
  spawnDir = path.join(dir, 'spawns');
  fs.mkdirSync(spawnDir);

  process.env.CODEV_AGY_BIN = fakeAgy;
  process.env.CODEV_AGY_AUTH_CACHE_DIR = path.join(dir, 'cache');
  process.env.FAKE_AGY_SPAWN_DIR = spawnDir;
  delete process.env.CODEV_AGY_AUTH_CACHE_DISABLE;
  processWrapBaseline = processWrapCount();
});

/** Child-process handles open in this worker. */
function processWrapCount(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'ProcessWrap').length;
}

/** Child-process handles already open before this test (another suite's, in a shared worker). */
let processWrapBaseline = 0;

/** True while `pid` is a live process. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every fake agy a lane started must be gone once the lane settles: the lane
 * kills an unauthenticated agy, and one left running would hold the temp dir
 * (its cwd) on Windows. A survivor is killed and reported, never waited out.
 */
async function fakeAgySurvivors(): Promise<number[]> {
  const pids = spawnedPids();
  const deadline = Date.now() + 3000;
  while (pids.some(isAlive) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const survivors = pids.filter(isAlive);
  for (const pid of survivors) {
    try { process.kill(pid); } catch { /* exited meanwhile */ }
  }
  return survivors;
}

/**
 * The lane resolves right after it kills agy, before the child's `close` (#1922), so
 * its process and pipe handles can still be open here. Yield the event loop until
 * libuv has reaped them (bounded), rather than removing the dir underneath them. Only
 * handles opened during this test count: one leaked earlier in the worker must not
 * cost every afterEach the full bound.
 */
async function laneChildrenClosed(): Promise<void> {
  const deadline = Date.now() + 3000;
  while (processWrapCount() > processWrapBaseline && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

afterEach(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  const survivors = await fakeAgySurvivors();
  await laneChildrenClosed();
  vi.restoreAllMocks();
  // A failed cleanup must not hide a survivor (#1922): a fake agy still running in
  // `dir` is a candidate holder, so the survivor check is reported first.
  let cleanupError: unknown;
  try {
    await removeFakeCliTempDir(dir);
  } catch (err) {
    cleanupError = err;
  }
  expect(survivors, `fake agy outlived its lane (recorded: ${spawnedPids().join(', ')})`).toEqual([]);
  if (cleanupError) throw cleanupError;
});

describeOffWindows('agy auth-state cache', () => {
  it('reports nothing on a cold cache', () => {
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('round-trips both states', () => {
    recordAgyAuthState('unauth', fakeAgy);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
    recordAgyAuthState('auth', fakeAgy);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('auth');
  });

  // POSIX-only assertion: checks the 0600 / 0700 mode bits, which NTFS does not carry.
  it.skipIf(process.platform === 'win32')('writes the cache file 0600 in a 0700 directory', () => {
    recordAgyAuthState('unauth', fakeAgy);
    const cacheFile = path.join(agyAuthCacheDir(), 'agy-auth.json');
    expect(fs.statSync(cacheFile).mode & 0o777).toBe(0o600);
    expect(fs.statSync(agyAuthCacheDir()).mode & 0o777).toBe(0o700);
  });

  it('expires an unauth verdict once its TTL lapses', async () => {
    process.env.CODEV_AGY_AUTH_CACHE_TTL_UNAUTH_MS = '20';
    recordAgyAuthState('unauth', fakeAgy);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
    await new Promise((r) => setTimeout(r, 40));
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('applies the auth and unauth TTLs independently', async () => {
    process.env.CODEV_AGY_AUTH_CACHE_TTL_UNAUTH_MS = '20';
    process.env.CODEV_AGY_AUTH_CACHE_TTL_AUTH_MS = '60000';
    recordAgyAuthState('auth', fakeAgy);
    await new Promise((r) => setTimeout(r, 40));
    // Past the *unauth* TTL but well inside the auth one.
    expect(checkCachedAgyAuth(fakeAgy)).toBe('auth');
  });

  it('ignores a verdict recorded for a different agy binary', () => {
    recordAgyAuthState('unauth', '/some/other/agy');
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('ignores a verdict whose credential-mtime hint no longer matches', () => {
    // Simulates the user completing OAuth: agy rewrites its credentials, so the
    // recorded hint goes stale and the verdict must not be trusted.
    fs.mkdirSync(agyAuthCacheDir(), { recursive: true });
    fs.writeFileSync(
      path.join(agyAuthCacheDir(), 'agy-auth.json'),
      JSON.stringify({ state: 'unauth', checkedAt: Date.now(), agyBinPath: fakeAgy, agyAuthMtime: 12345 }),
    );
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('treats a corrupt cache file as cold rather than throwing', () => {
    fs.mkdirSync(agyAuthCacheDir(), { recursive: true });
    fs.writeFileSync(path.join(agyAuthCacheDir(), 'agy-auth.json'), '{not json');
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('rejects an entry with an unrecognised state', () => {
    fs.mkdirSync(agyAuthCacheDir(), { recursive: true });
    fs.writeFileSync(
      path.join(agyAuthCacheDir(), 'agy-auth.json'),
      JSON.stringify({ state: 'maybe', checkedAt: Date.now(), agyBinPath: fakeAgy, agyAuthMtime: null }),
    );
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

  it('goes inert when disabled, neither reading nor writing', () => {
    recordAgyAuthState('unauth', fakeAgy);
    process.env.CODEV_AGY_AUTH_CACHE_DISABLE = '1';
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
    recordAgyAuthState('auth', fakeAgy);      // must not overwrite
    delete process.env.CODEV_AGY_AUTH_CACHE_DISABLE;
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
  });

  it('clears the cache on request', () => {
    recordAgyAuthState('unauth', fakeAgy);
    clearAgyAuthCache();
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
  });

});

describeOffWindows('agy auth pre-flight', () => {
  it('elects exactly one prober among concurrent callers', async () => {
    // Nothing publishes a verdict here, so the losers ride out the fail-open
    // wait — shorten it so the test does not sit through the real one.
    process.env.CODEV_AGY_AUTH_CACHE_WAIT_MS = '150';
    const results = await Promise.all([
      preflightAgyAuth(fakeAgy),
      preflightAgyAuth(fakeAgy),
      preflightAgyAuth(fakeAgy),
    ]);
    // Losers fall through to the (short) wait, then fail open — so they all say
    // "proceed", but only one of them is on the hook to publish a verdict.
    expect(results.filter((r) => r.isProber)).toHaveLength(1);
    results.forEach((r) => r.release());
  });

  it('skips without probing when a fresh unauth verdict exists', async () => {
    recordAgyAuthState('unauth', fakeAgy);
    const pre = await preflightAgyAuth(fakeAgy);
    expect(pre.action).toBe('skip');
    expect(pre.reason).toMatch(/cached/);
    expect(pre.isProber).toBe(false);
  });

  it('proceeds without probing when a fresh auth verdict exists', async () => {
    recordAgyAuthState('auth', fakeAgy);
    const pre = await preflightAgyAuth(fakeAgy);
    expect(pre.action).toBe('proceed');
    expect(pre.isProber).toBe(false);
  });

  it('releases the lock so the next caller can probe', async () => {
    const first = await preflightAgyAuth(fakeAgy);
    expect(first.isProber).toBe(true);
    first.release();
    const second = await preflightAgyAuth(fakeAgy);
    expect(second.isProber).toBe(true);
    second.release();
  });

  it('stops waiting and proceeds when the lock holder never answers', async () => {
    process.env.CODEV_AGY_AUTH_CACHE_WAIT_MS = '150';
    const holder = await preflightAgyAuth(fakeAgy);
    const started = Date.now();
    const waiter = await preflightAgyAuth(fakeAgy);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(waiter.action).toBe('proceed');
    expect(waiter.isProber).toBe(false);
    holder.release();
  });

  it('skips as soon as another process publishes a signed-out verdict', async () => {
    const holder = await preflightAgyAuth(fakeAgy);
    const waiting = preflightAgyAuth(fakeAgy);
    setTimeout(() => holder.publish('unauth'), 50);
    expect((await waiting).action).toBe('skip');
  });

  it('gives waiters the lock one at a time, however long the line (#2309)', async () => {
    // The wait limit is per holder. Counted over the whole wait, the last in this line would run
    // out of it (4 x 600 ms > 2000 ms) and start beside another.
    process.env.CODEV_AGY_AUTH_CACHE_WAIT_MS = '2000';
    let holding = 0;
    let mostAtOnce = 0;
    const turns = await Promise.all(Array.from({ length: 5 }, async () => {
      const pre = await preflightAgyAuth(fakeAgy);
      mostAtOnce = Math.max(mostAtOnce, ++holding);
      await new Promise((r) => setTimeout(r, 600));
      holding--;
      pre.release();   // nothing learnt: the next in line finds out for itself
      return pre;
    }));
    expect(turns.map((t) => t.isProber)).toEqual([true, true, true, true, true]);
    expect(mostAtOnce).toBe(1);
  }, 30_000);

  it('records what a run reveals after it has let go of the lock (#2309)', async () => {
    const pre = await preflightAgyAuth(fakeAgy);
    pre.release();
    expect(checkCachedAgyAuth(fakeAgy)).toBeNull();
    pre.publish('auth');
    expect(checkCachedAgyAuth(fakeAgy)).toBe('auth');
  });

  it('reclaims a lock abandoned by a crashed prober', async () => {
    const lock = path.join(agyAuthCacheDir(), 'agy-auth.lock');
    fs.mkdirSync(agyAuthCacheDir(), { recursive: true });
    fs.writeFileSync(lock, '99999 0\n');
    // Backdate past the staleness threshold (60s).
    const old = new Date(Date.now() - 5 * 60 * 1000);
    fs.utimesSync(lock, old, old);

    const pre = await preflightAgyAuth(fakeAgy);
    expect(pre.isProber).toBe(true);
    pre.release();
  });

  it('is inert when the cache is disabled', async () => {
    process.env.CODEV_AGY_AUTH_CACHE_DISABLE = '1';
    recordAgyAuthState('unauth', fakeAgy);   // no-op while disabled
    const pre = await preflightAgyAuth(fakeAgy);
    expect(pre.action).toBe('proceed');
    expect(pre.isProber).toBe(false);
  });
});

describeOffWindows('gemini lane burst behaviour (#1077 regression)', () => {
  /** Silence the lane's review/skip output so test logs stay readable. */
  function muteStdout() {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  }

  async function runLane(n: number): Promise<void> {
    await Promise.all(
      Array.from({ length: n }, (_, i) =>
        _runAgyConsultation('review this', 'be terse', dir, path.join(dir, `review-${i}.txt`)),
      ),
    );
  }

  it('spawns agy at most once across a 5-wide burst when unauthenticated', async () => {
    setMode('unauth');
    muteStdout();

    await runLane(5);

    // The heart of #1077: one spawn means one browser tab, not five.
    expect(spawnCount()).toBe(1);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
  }, 30_000);

  it('still emits a non-blocking COMMENT skip for every call it short-circuits', async () => {
    setMode('unauth');
    muteStdout();

    await runLane(5);

    // A skipped lane must never silently produce nothing — porch aggregates these.
    for (let i = 0; i < 5; i++) {
      const review = fs.readFileSync(path.join(dir, `review-${i}.txt`), 'utf-8');
      expect(review).toContain('VERDICT: COMMENT');
      expect(review).toMatch(/Gemini lane skipped/);
    }
  }, 30_000);

  it('does not spawn at all once the unauth verdict is cached', async () => {
    setMode('unauth');
    muteStdout();
    recordAgyAuthState('unauth', fakeAgy);

    await runLane(3);

    expect(spawnCount()).toBe(0);
  }, 30_000);

  it('re-probes after the unauth TTL lapses, recovering once the user signs in', async () => {
    setMode('unauth');
    muteStdout();

    await runLane(1);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');

    // Shortened only now: on a busy machine 50 ms passed before the check above (#1596).
    process.env.CODEV_AGY_AUTH_CACHE_TTL_UNAUTH_MS = '50';
    // User completes OAuth in another window; the stale verdict times out.
    setMode('auth');
    await new Promise((r) => setTimeout(r, 80));

    await runLane(1);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('auth');
    const review = fs.readFileSync(path.join(dir, 'review-0.txt'), 'utf-8');
    expect(review).toContain('VERDICT: APPROVE');
  }, 30_000);

  it('runs every lane in a burst when authenticated (no reviewer dropped)', async () => {
    setMode('auth');
    muteStdout();

    await runLane(5);

    // Each call is real work and must reach agy; the cache must not suppress any.
    expect(spawnCount()).toBe(5);
    for (let i = 0; i < 5; i++) {
      expect(fs.readFileSync(path.join(dir, `review-${i}.txt`), 'utf-8')).toContain('VERDICT: APPROVE');
    }
  }, 30_000);

  it('starts agy at most twice across a 5-wide burst when the banner is slow (#2309)', async () => {
    // The banner comes after the 3 s the lane waits for one, so the first caller has let the
    // next one start by then. Only that one: the others were all let through at once, a tab each.
    setMode('unauth-slow');
    process.env.FAKE_AGY_BANNER_DELAY_MS = '3400';
    runFakeAgyOnceUntimed();
    muteStdout();

    await runLane(5);

    expect(spawnCount()).toBeLessThanOrEqual(2);
    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
  }, 30_000);

  it('records a late OAuth banner', async () => {
    // agy can be slow to print its banner. A lane that has stopped waiting for one must still
    // record it, or the next consult opens another tab.
    setMode('unauth-slow');
    process.env.FAKE_AGY_BANNER_DELAY_MS = '3400';   // > the lane's 3s grace
    muteStdout();

    await runLane(1);

    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
  }, 30_000);

  it('records the verdict even when the run that sees the banner is not the prober', async () => {
    // A caller that fails open (another process holds the lock) still spawns, so
    // it can be the one to observe the banner. Dropping that evidence would leave
    // a misfired guess uncorrected until the TTL lapsed.
    fs.mkdirSync(agyAuthCacheDir(), { recursive: true });
    fs.writeFileSync(path.join(agyAuthCacheDir(), 'agy-auth.lock'), '99999 0\n');
    process.env.CODEV_AGY_AUTH_CACHE_WAIT_MS = '200';   // fail open promptly
    setMode('unauth');
    muteStdout();

    await runLane(1);

    expect(checkCachedAgyAuth(fakeAgy)).toBe('unauth');
  }, 30_000);

  it('lets go of the lock when agy cannot be started at all', async () => {
    muteStdout();

    // A NUL in an argument makes spawn throw instead of emitting an error.
    await expect(_runAgyConsultation('bad\0prompt', 'be terse', dir, path.join(dir, 'review.txt')))
      .rejects.toThrow(/null bytes/);

    const next = await preflightAgyAuth(fakeAgy);
    expect(next.isProber).toBe(true);
    next.release();
  });

  it('keeps spawning per call when the cache is disabled (pre-#1077 behaviour)', async () => {
    process.env.CODEV_AGY_AUTH_CACHE_DISABLE = '1';
    setMode('unauth');
    muteStdout();

    await runLane(3);

    // The escape hatch genuinely restores the old always-spawn path — this is
    // also the assertion that proves the burst test above measures the cache.
    expect(spawnCount()).toBe(3);
  }, 30_000);
});
