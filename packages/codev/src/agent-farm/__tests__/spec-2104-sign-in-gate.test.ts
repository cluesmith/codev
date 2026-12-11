/**
 * Spec 2104 S1–S3 (#2102): Tower does not start an agent whose harness reports signed out.
 *
 * In-process, with fake timers and stub harness checks (the Tower-level path, with a stub `claude`
 * CLI on a scratch Tower, is `spec-2104-sign-in-tower.e2e.test.ts`):
 *
 * - the refresher re-checks one harness on demand, shared and never doubled;
 * - the gate: only signed out holds a start; a harness not checked yet is checked first; unknown
 *   starts and is logged; held starts are re-checked every 30 s and run within 60 s of the sign-in,
 *   and live agents on the sign-in screen are restarted (S2);
 * - a crashed architect's relaunch is held back and its terminal kept until the sign-in (S1);
 * - the Machine Manager: held at its start with `not signed in` and the command, started within 60 s
 *   of the sign-in, a stop cancels the held start, and after a simulated Tower restart it is checked
 *   again at boot (started signed in, held signed out);
 * - `afx spawn` refuses on a signed-out builder harness, naming the command (S3).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { MachineHarnessName } from '@cluesmith/codev-types';
import type { HarnessCheckResult } from '../servers/quota/gemini-harness.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { STUB_SCREENS } from './helpers/machine-manager-stub-screens.mjs';
import { createStubClaude, STUB_LOGGED_OUT_STATUS, type StubClaude } from '../../__tests__/helpers/stub-claude.js';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  rolePath: '',
  manager: null as unknown as Record<string, ReturnType<typeof import('vitest').vi.fn>>,
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

vi.mock('../utils/roles.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/roles.js')>();
  return { ...actual, findMachineManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return { ...actual, getTerminalManager: () => holder.manager };
});

const { SignInGate, SIGN_IN_RECHECK_MS, restartSignInScreens, initSignInGate, shutdownSignInGate, signInGate, architectKey, MACHINE_MANAGER_KEY } =
  await import('../servers/sign-in-gate.js');
const { signInScreenCandidates } = await import('../servers/sign-in-screens.js');
type BuilderHarnesses = import('../servers/sign-in-screens.js').BuilderHarnesses;
const { HarnessRefresher } = await import('../servers/machine-status.js');
const { SessionManager } = await import('../../terminal/session-manager.js');
const { PtySession } = await import('../../terminal/pty-session.js');
const { buildArchitectCrashRelaunch } = await import('../servers/tower-utils.js');
const { initMachineManager, shutdownMachineManager, startMachineManager, machineManagerAction, getMachineManagerStatus } = await import('../servers/machine-manager.js');
const { machineManagerHoldNote } = await import('../servers/machine-manager-presence.js');
const { describeMachineManagerState, renderMachineManagerUnderTower } = await import('../commands/manager.js');
const { notSignedInWords } = await import('../../lib/harness-checks.js');
const { builderSignIn, spawn } = await import('../commands/spawn.js');

type GateInstance = InstanceType<typeof SignInGate>;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIRST_RUN = path.join(HERE, 'fixtures', 'first-run');
const fixture = (name: string) => fs.readFileSync(path.join(FIRST_RUN, name), 'utf8');

const CLAUDE_WORDS = 'not signed in: run `claude auth login` on this machine, and Tower starts it within a minute';

/** A refresher whose claude check reports what `signedIn.claude` holds, and the others not installed. */
function stubRefresher(signedIn: Partial<Record<MachineHarnessName, boolean | null>>, check = vi.fn()) {
  check.mockImplementation(async (name: MachineHarnessName): Promise<HarnessCheckResult> => {
    const value = signedIn[name];
    if (value === undefined) return { name, installed: false, signedIn: null, plan: null, reason: `${name} is not installed` };
    return { name, installed: true, signedIn: value, plan: null, reason: value === null ? 'sign-in not checked: opencode is multi-provider' : null };
  });
  return { refresher: new HarnessRefresher({ check }), check };
}

/** A gate over a refresher, with its restart of sign-in screens and its log as spies. */
function gateOver(refresher: InstanceType<typeof HarnessRefresher>, restart = vi.fn(async () => 0)) {
  const log = vi.fn();
  const gate = new SignInGate({
    snapshot: () => refresher.snapshot(),
    refreshHarness: (name) => refresher.refreshHarness(name),
    restartSignInScreens: restart,
    log,
  });
  return { gate, log, restart };
}

const logged = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map((c) => String(c[1])).join('\n');

describe('Spec 2104 S2 — the refresher re-checks one harness on demand', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-08T10:00:00.000Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  it('runs only that harness\'s check, and a second call while it runs shares it', async () => {
    const pending: Array<() => void> = [];
    const check = vi.fn((name: MachineHarnessName) => new Promise<HarnessCheckResult>((resolve) => {
      pending.push(() => resolve({ name, installed: true, signedIn: true, plan: null, reason: null }));
    }));
    const finishAll = () => { for (const finish of pending.splice(0)) finish(); };
    const refresher = new HarnessRefresher({ check });
    const first = refresher.refreshHarness('claude');
    const second = refresher.refreshHarness('claude');
    expect(check).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledWith('claude');
    finishAll();
    await Promise.all([first, second]);
    expect(refresher.snapshot().find((h) => h.name === 'claude')).toMatchObject({ signedIn: true, checkedAt: '2026-12-08T10:00:00.000Z' });
    // The full refresh shares a check of the same harness already running.
    const single = refresher.refreshHarness('codex');
    const full = refresher.refresh();
    expect(check.mock.calls.map((c) => c[0])).toEqual(['claude', 'codex', 'claude', 'opencode', 'gemini']);
    finishAll();
    await Promise.all([single, full]);
  });

  it('runs nothing when the checks are turned off, and the harness stays not checked', async () => {
    const check = vi.fn();
    const refresher = new HarnessRefresher({ check, disabledReason: 'not checked: under a test' });
    await refresher.refreshHarness('claude');
    expect(check).not.toHaveBeenCalled();
    expect(refresher.snapshot().find((h) => h.name === 'claude')).toMatchObject({ signedIn: null, checkedAt: null, reason: 'not checked: under a test' });
  });
});

describe('Spec 2104 S1 — the gate answers from the harness check', () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date('2026-12-08T10:00:00.000Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  it('checks a harness not checked yet before it answers, then answers from the last reading', async () => {
    const { refresher, check } = stubRefresher({ claude: false });
    const { gate } = gateOver(refresher);
    expect(await gate.mayStart('claude', 'the Machine Manager')).toBe('no');
    expect(check).toHaveBeenCalledWith('claude');
    // Checked now: the next answer reads the snapshot without a check.
    expect(await gate.mayStart('claude', 'an architect')).toBe('no');
    expect(check).toHaveBeenCalledTimes(1);
    expect(gate.mayStartNow('claude', 'a crash relaunch')).toBe('no');
  });

  it('only signed out holds: signed in is yes; OpenCode, a harness Codev does not check and a failed check are unknown, logged with why', async () => {
    const { refresher } = stubRefresher({ claude: true, opencode: null });
    const { gate, log } = gateOver(refresher);
    expect(await gate.mayStart('claude', 'main')).toBe('yes');
    expect(await gate.mayStart('opencode', 'main')).toBe('unknown');
    expect(await gate.mayStart('my-harness', 'main')).toBe('unknown');
    expect(logged(log)).toContain('Starting main: whether opencode is signed in is not known (sign-in not checked: opencode is multi-provider)');
    expect(logged(log)).toContain('Starting main: whether my-harness is signed in is not known (Codev does not check whether my-harness is signed in)');

    // A check that throws keeps the last reading, with the error: the gate reads that as unknown.
    const failing = new HarnessRefresher({
      check: vi.fn()
        .mockResolvedValueOnce({ name: 'claude', installed: true, signedIn: false, plan: null, reason: 'not logged in' })
        .mockRejectedValue(new Error('claude auth status hung')),
    });
    const second = gateOver(failing);
    expect(await second.gate.mayStart('claude', 'main')).toBe('no');
    await failing.refreshHarness('claude');
    expect(second.gate.reading('claude')).toEqual({ answer: 'unknown', reason: 'its last check failed: claude auth status hung' });
  });

  it('with the checks turned off (a test Tower without stubs) every answer is unknown: starts go ahead as before', async () => {
    const refresher = new HarnessRefresher({ check: vi.fn(), disabledReason: 'not checked: under a test' });
    const { gate } = gateOver(refresher);
    expect(await gate.mayStart('claude', 'main')).toBe('unknown');
  });

  it('the words name `not signed in` and the sign-in command of claude and codex', () => {
    expect(notSignedInWords('claude')).toBe(CLAUDE_WORDS);
    expect(notSignedInWords('codex')).toBe('not signed in: run `codex login` on this machine, and Tower starts it within a minute');
  });
});

describe('Spec 2104 S2 — held starts run within 60 s of the sign-in', () => {
  let signedIn: Partial<Record<MachineHarnessName, boolean | null>>;
  let refresher: InstanceType<typeof HarnessRefresher>;
  let check: ReturnType<typeof vi.fn>;
  let gate: GateInstance;
  let restart: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-12-08T10:00:00.000Z') });
    signedIn = { claude: false, codex: false };
    ({ refresher, check } = stubRefresher(signedIn));
    ({ gate, restart } = gateOver(refresher));
    await gate.mayStart('claude', 'x');
  });
  afterEach(() => {
    gate.stop();
    vi.useRealTimers();
  });

  it('re-checks the held harness every 30 s, and starts every held agent at the first check that reports signed in', async () => {
    const starts: string[] = [];
    gate.holdBack({ key: 'a', harness: 'claude', agents: ['main', 'second'], workspacePath: '/ws/one', start: () => { starts.push('one'); } });
    gate.holdBack({ key: 'b', harness: 'claude', agents: ['main'], workspacePath: '/ws/two', start: async () => { starts.push('two'); } });
    expect(gate.heldStarts('/ws/one')).toEqual([
      { agent: 'main', harness: 'claude', signInCommand: 'claude auth login', words: CLAUDE_WORDS },
      { agent: 'second', harness: 'claude', signInCommand: 'claude auth login', words: CLAUDE_WORDS },
    ]);
    check.mockClear();

    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS);
    expect(check.mock.calls.map((c) => c[0])).toEqual(['claude']);
    expect(starts).toEqual([]);

    signedIn.claude = true;
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS);
    expect(starts).toEqual(['one', 'two']);
    expect(gate.heldStarts()).toEqual([]);
    expect(restart).toHaveBeenCalledWith('claude');

    // Nothing held: the timer is gone, and no check runs again.
    check.mockClear();
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS * 4);
    expect(check).not.toHaveBeenCalled();
  });

  it('within 60 s of the sign-in, wherever in the 30 s cycle it lands', async () => {
    const start = vi.fn();
    gate.holdBack({ key: 'a', harness: 'claude', agents: ['main'], workspacePath: '/ws', start });
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS - 1);
    signedIn.claude = true;   // the sign-in lands just before a check
    await vi.advanceTimersByTimeAsync(1);
    expect(start).toHaveBeenCalledTimes(1);

    const late = vi.fn();
    signedIn.claude = false;
    gate.holdBack({ key: 'b', harness: 'claude', agents: ['main'], workspacePath: '/ws', start: late });
    await vi.advanceTimersByTimeAsync(1);
    signedIn.claude = true;   // just after a check: the next one is at most 30 s away
    await vi.advanceTimersByTimeAsync(60_000);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('each harness is released on its own sign-in; an unknown reading keeps the start held', async () => {
    const claudeStart = vi.fn();
    const codexStart = vi.fn();
    gate.holdBack({ key: 'a', harness: 'claude', agents: ['main'], workspacePath: '/ws', start: claudeStart });
    gate.holdBack({ key: 'b', harness: 'codex', agents: ['main'], workspacePath: '/other', start: codexStart });
    signedIn.codex = true;
    signedIn.claude = null;
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS);
    expect(codexStart).toHaveBeenCalledTimes(1);
    expect(claudeStart).not.toHaveBeenCalled();
    expect(gate.heldStarts().map((h) => h.harness)).toEqual(['claude']);
  });

  it('a start that fails is logged, and the others still run', async () => {
    const { gate: logging, log } = gateOver(refresher);
    const ok = vi.fn();
    logging.holdBack({ key: 'a', harness: 'claude', agents: ['main'], workspacePath: '/ws', start: () => { throw new Error('spawn failed'); } });
    logging.holdBack({ key: 'b', harness: 'claude', agents: ['main'], workspacePath: '/other', start: ok });
    signedIn.claude = true;
    await logging.recheck();
    expect(ok).toHaveBeenCalledTimes(1);
    expect(logged(log)).toContain('Starting main after claude signed in failed: spawn failed');
    logging.stop();
  });

  it('a released start never runs: by key, and every start of a stopped workspace', async () => {
    const released = vi.fn();
    const stopped = vi.fn();
    gate.holdBack({ key: 'a', harness: 'claude', agents: ['added'], workspacePath: '/ws', start: released });
    gate.holdBack({ key: 'b', harness: 'claude', agents: ['main'], workspacePath: '/stopped', start: stopped });
    expect(gate.release('a')).toBe(true);
    expect(gate.releaseWorkspace('/stopped')).toBe(1);
    signedIn.claude = true;
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS * 2);
    expect(released).not.toHaveBeenCalled();
    expect(stopped).not.toHaveBeenCalled();
  });
});

describe('Spec 2104 S2 — agents on the sign-in screen are restarted once signed in', () => {
  /** The size a recording was made at: `-<cols>x<rows>` in its name, else 110x32. */
  const recordedSize = (name: string): [number, number] => {
    const size = /-(\d+)x(\d+)\./.exec(name);
    return size ? [Number(size[1]), Number(size[2])] : [110, 32];
  };

  /** A live terminal as Tower's terminal manager holds it: its screen mirror fed `raw`. */
  function terminal(id: string, raw: string, size: [number, number] = [110, 32], extra: Record<string, unknown> = {}) {
    const gateScreen = new SessionScreen(size[0], size[1]);
    gateScreen.feed(raw);
    return {
      id, label: `Architect ${id}`, command: '/usr/local/bin/claude', launchArgs: [], cwd: os.tmpdir(), identitySource: 'config',
      status: 'running', awaitingRestart: false, restartOnExit: true, shellperBacked: true, shellperSessionId: `shellper-${id}`,
      gateScreen, ...extra,
    };
  }
  const recording = (id: string, name: string, extra: Record<string, unknown> = {}) => terminal(id, fixture(name), recordedSize(name), extra);

  /** Tower's candidates over these terminals, with each shellper session's signal as a spy. */
  function candidatesOf(terminals: Array<ReturnType<typeof terminal>>, signalled = new Set<string>(), builders: BuilderHarnesses | null = null) {
    const clients = new Map(terminals.map((t) => [t.shellperSessionId, { signal: vi.fn() }]));
    for (const key of signalled) clients.delete(key);
    const candidates = signInScreenCandidates(
      { listSessions: () => terminals.map((t) => ({ id: t.id })), getSession: (id) => terminals.find((t) => t.id === id) as never },
      { listSessions: () => clients as never },
      builders,
    );
    return { candidates, signal: (id: string) => clients.get(`shellper-${id}`)?.signal };
  }

  it('restarts each relaunched claude agent the render gate reads on the recorded sign-in screen, with SIGKILL, and no other', async () => {
    const terminals = [
      recording('a', 'claude-sign-in.txt'),
      recording('b', 'claude-sign-in-80x24.txt'),
      recording('c', 'claude-folder-trust.txt'),
      recording('d', 'claude-signed-out-composer.negative.txt'),
      terminal('e', STUB_SCREENS.ready),
      // A builder: its own launch script relaunches it, not Tower.
      recording('f', 'claude-sign-in.txt', { restartOnExit: false }),
      // Exited, its relaunch held or pending: no harness to end.
      recording('g', 'claude-sign-in.txt', { awaitingRestart: true }),
      // A codex terminal is not restarted for claude's sign-in.
      recording('h', 'claude-sign-in.txt', { command: '/usr/local/bin/codex' }),
    ];
    const { candidates, signal } = candidatesOf(terminals);
    const log = vi.fn();
    expect(await restartSignInScreens('claude', candidates, log)).toBe(2);
    expect(signal('a')).toHaveBeenCalledWith(9);
    expect(signal('b')).toHaveBeenCalledWith(9);
    for (const id of ['c', 'd', 'e', 'f', 'g', 'h']) expect(signal(id) ?? vi.fn()).not.toHaveBeenCalled();
    expect(logged(log)).toContain("Restarting terminal a (Architect a): it was on claude's sign-in screen, and claude is now signed in");
  });

  it("Spec 2225: a machine shell showing claude's sign-in screen (a person ran claude in it) is never restarted", async () => {
    // Its program is the shell and its directory holds no launch script: no screen profile.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2225-home-'));
    try {
      const shell = recording('m', 'claude-sign-in.txt', { command: '/bin/zsh', label: 'Shell 1', cwd: home, restartOnExit: false });
      const { candidates, signal } = candidatesOf([shell]);
      expect(candidates.map((c) => [c.app, c.relaunches])).toEqual([[null, false]]);
      expect(await restartSignInScreens('claude', candidates, vi.fn())).toBe(0);
      expect(signal('m')).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('a terminal that cannot be signalled is not counted, and says so', async () => {
    const { candidates } = candidatesOf([recording('a', 'claude-sign-in.txt')], new Set(['shellper-a']));
    const log = vi.fn();
    expect(await restartSignInScreens('claude', candidates, log)).toBe(0);
    expect(logged(log)).toContain('Could not restart terminal a (Architect a)');
  });

  // #2153: a builder's harness is relaunched by its own launch script, which resumes the
  // conversation when the harness exits other than cleanly. The gate ends the harness; it never
  // starts one, so the builder is started again once, by its script.
  describe('builders (#2153)', () => {
    /** Builders f (shellper 900 → launch script 901 → harness 902) and k (910 → 911 → 912). */
    function builders(table: Array<{ pid: number; ppid: number; cmdline: string }>, ids = ['f', 'k']) {
      const killed: Array<[number, string]> = [];
      const harnesses: BuilderHarnesses = {
        isBuilderTerminal: (id) => ids.includes(id),
        census: async () => table,
        kill: (pid, signal) => killed.push([pid, signal]),
      };
      return { harnesses, killed };
    }
    const SHELLPER = 'node /opt/codev/dist/terminal/shellper-main.js {}';
    const SCRIPT = (id: string) => `/bin/bash /w/.builders/${id}/.builder-start.sh`;
    const TABLE = [
      { pid: 900, ppid: 1, cmdline: SHELLPER }, { pid: 901, ppid: 900, cmdline: SCRIPT('f') }, { pid: 902, ppid: 901, cmdline: 'claude' },
      { pid: 910, ppid: 1, cmdline: SHELLPER }, { pid: 911, ppid: 910, cmdline: SCRIPT('k') }, { pid: 912, ppid: 911, cmdline: 'claude' },
    ];

    it("ends the harness of a builder on the sign-in screen (its launch script's one child), with the architect; a builder on its composer is not touched", async () => {
      const terminals = [
        recording('a', 'claude-sign-in.txt'),
        recording('f', 'claude-sign-in.txt', { restartOnExit: false, pid: 900, label: 'Builder f' }),
        terminal('k', STUB_SCREENS.ready, [110, 32], { restartOnExit: false, pid: 910, label: 'Builder k' }),
      ];
      const { harnesses, killed } = builders(TABLE);
      const { candidates, signal } = candidatesOf(terminals, new Set(), harnesses);
      const log = vi.fn();
      expect(await restartSignInScreens('claude', candidates, log)).toBe(2);
      expect(signal('a')).toHaveBeenCalledWith(9);
      expect(killed).toEqual([[902, 'SIGKILL']]);
      // Neither the launch script nor the shellper is signalled: the script must live to relaunch.
      expect(signal('f')).not.toHaveBeenCalled();
      expect(logged(log)).toContain("Restarting terminal f (Builder f): it was on claude's sign-in screen, and claude is now signed in");
    });

    it('a builder whose harness cannot be told apart is not signalled, and says so', async () => {
      const twoChildren = [...TABLE, { pid: 903, ppid: 901, cmdline: 'claude' }];
      const { harnesses, killed } = builders(twoChildren);
      const { candidates } = candidatesOf([recording('f', 'claude-sign-in.txt', { restartOnExit: false, pid: 900, label: 'Builder f' })], new Set(), harnesses);
      const log = vi.fn();
      expect(await restartSignInScreens('claude', candidates, log)).toBe(0);
      expect(killed).toEqual([]);
      expect(logged(log)).toContain('Could not restart terminal f (Builder f)');
    });

    // CMAP review: with no launch script between the shellper and the harness, the harness would
    // be taken for the script, and its one child (a tool call) for the harness.
    it('a builder whose harness runs with no launch script above it is not signalled', async () => {
      const noScript = [{ pid: 900, ppid: 1, cmdline: SHELLPER }, { pid: 901, ppid: 900, cmdline: 'claude' }, { pid: 902, ppid: 901, cmdline: 'npm test' }];
      const { harnesses, killed } = builders(noScript);
      const { candidates } = candidatesOf([recording('f', 'claude-sign-in.txt', { restartOnExit: false, pid: 900, label: 'Builder f' })], new Set(), harnesses);
      expect(await restartSignInScreens('claude', candidates, vi.fn())).toBe(0);
      expect(killed).toEqual([]);
    });

    it("a terminal neither Tower nor a builder's launch script relaunches (a shell) is never restarted", async () => {
      const { harnesses, killed } = builders(TABLE, []);
      const { candidates } = candidatesOf([recording('f', 'claude-sign-in.txt', { restartOnExit: false, pid: 900 })], new Set(), harnesses);
      expect(await restartSignInScreens('claude', candidates, vi.fn())).toBe(0);
      expect(killed).toEqual([]);
    });
  });
});

describe('Spec 2104 S1 — a crash relaunch is held back while signed out', () => {
  const tmp: string[] = [];
  afterEach(() => {
    shutdownSignInGate();
    vi.useRealTimers();
    for (const dir of tmp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function fakeManagedSession(socketDir: string, crashRelaunch: unknown) {
    const client = new EventEmitter() as EventEmitter & { spawn: ReturnType<typeof vi.fn> };
    client.spawn = vi.fn();
    return {
      client,
      socketPath: path.join(socketDir, 'held.sock'),
      pid: 424245,
      startTime: 0,
      options: {
        sessionId: 'held-1', command: 'claude', args: ['--resume', 'conv-1'], cwd: os.tmpdir(), env: {},
        restartOnExit: true, restartDelay: 1, maxRestarts: 50, crashRelaunch,
      },
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [] as number[],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      lastSpawnAt: Date.now(),
      fastCleanExits: 0,
    };
  }

  it('the session manager schedules nothing, says why, and relaunches when the holder runs it', async () => {
    const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-held-'));
    tmp.push(socketDir);
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath, logger: () => {} });
    let relaunch: (() => void) | null = null;
    const session = fakeManagedSession(socketDir, {
      next: () => null,
      holdBack: () => ({ reason: 'Not relaunched: not signed in.', hold: (run: () => void) => { relaunch = run; } }),
    });
    (manager as never as { sessions: Map<string, unknown> }).sessions.set('held-1', session);
    (manager as never as { setupAutoRestart: (s: unknown, id: string) => void }).setupAutoRestart(session, 'held-1');
    const held = vi.fn();
    const restarted = vi.fn();
    manager.on('session-relaunch-held', held);
    manager.on('session-restart', restarted);

    session.client.emit('exit', { code: 1, signal: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(session.client.spawn).not.toHaveBeenCalled();
    expect(held).toHaveBeenCalledWith('held-1', 'Not relaunched: not signed in.');
    expect(restarted).not.toHaveBeenCalled();
    expect(session.restartCount).toBe(0);

    relaunch!();
    await new Promise((r) => setTimeout(r, 30));
    expect(session.client.spawn).toHaveBeenCalledTimes(1);
    expect(session.client.spawn.mock.calls[0][0].args).toEqual(['--resume', 'conv-1']);
    expect(session.restartCount).toBe(1);
    expect(restarted).toHaveBeenCalledTimes(1);
  });

  it('a hold check that throws relaunches as usual', async () => {
    const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-held-'));
    tmp.push(socketDir);
    const logs: string[] = [];
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath, logger: (m) => logs.push(m) });
    const session = fakeManagedSession(socketDir, { next: () => null, holdBack: () => { throw new Error('config unreadable'); } });
    (manager as never as { sessions: Map<string, unknown> }).sessions.set('held-1', session);
    (manager as never as { setupAutoRestart: (s: unknown, id: string) => void }).setupAutoRestart(session, 'held-1');
    session.client.emit('exit', { code: 1, signal: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(session.client.spawn).toHaveBeenCalledTimes(1);
    expect(logs.some((m) => m.includes('relaunch hold check failed: config unreadable'))).toBe(true);
  });

  it('the terminal is kept past the 10 s restart wait while held, whichever exit listener runs first', () => {
    vi.useFakeTimers();
    for (const order of ['hold-first', 'exit-first'] as const) {
      const client = Object.assign(new EventEmitter(), { write: () => true, resize: () => true, signal: vi.fn() });
      Object.defineProperty(client, 'lastDataAt', { get: () => Date.now() });
      Object.defineProperty(client, 'connected', { get: () => true });
      const session = new PtySession({ id: `pty-${order}`, command: '', args: [], cols: 80, rows: 24, cwd: os.tmpdir(), env: {}, label: 'Architect', logDir: os.tmpdir(), diskLogEnabled: false });
      session.attachShellper(client as never, Buffer.alloc(0), 9999);
      session.restartOnExit = true;
      const exit = vi.fn();
      session.on('exit', exit);

      if (order === 'hold-first') {
        // The session manager's exit listener (registered first) holds before this terminal's own runs.
        client.prependListener('exit', () => session.holdRelaunch('Not relaunched: not signed in.'));
        client.emit('exit', { code: 1, signal: null });
      } else {
        client.emit('exit', { code: 1, signal: null });
        session.holdRelaunch('Not relaunched: not signed in.');
      }
      vi.advanceTimersByTime(10 * 60_000);
      expect(exit).not.toHaveBeenCalled();
      expect(session.awaitingRestart).toBe(true);
      expect(session.ringBuffer.getAll().join('')).toContain('Not relaunched: not signed in.');

      // The relaunched harness draws: the terminal is running again.
      client.emit('data', Buffer.from('claude is back\r\n'));
      expect(session.awaitingRestart).toBe(false);
      expect(session.status).toBe('running');
    }
  });

  it("the architect's crash relaunch holds while its harness reports signed out, and relaunches otherwise", async () => {
    vi.useFakeTimers({ now: new Date('2026-12-08T10:00:00.000Z') });
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-arch-'));
    tmp.push(workspace);
    const signedIn: Partial<Record<MachineHarnessName, boolean | null>> = { claude: false };
    const { refresher } = stubRefresher(signedIn);
    await refresher.refreshHarness('claude');
    initSignInGate({ snapshot: () => refresher.snapshot(), refreshHarness: (n) => refresher.refreshHarness(n), restartSignInScreens: async () => 0, log: vi.fn() });

    const relaunch = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'main', baseArgs: [], baseEnv: {}, log: vi.fn() });
    const held = relaunch.holdBack!();
    expect(held?.reason).toBe(`Not relaunched: ${CLAUDE_WORDS}.`);
    const run = vi.fn();
    held!.hold(run);
    expect(signInGate()!.isHeld(architectKey(workspace, 'main'))).toBe(true);
    expect(signInGate()!.heldStarts(workspace)).toEqual([{ agent: 'main', harness: 'claude', signInCommand: 'claude auth login', words: CLAUDE_WORDS }]);

    signedIn.claude = true;
    await vi.advanceTimersByTimeAsync(SIGN_IN_RECHECK_MS);
    expect(run).toHaveBeenCalledTimes(1);
    expect(relaunch.holdBack!()).toBeNull();

    // A codex architect is checked as codex: its unknown reading relaunches.
    fs.mkdirSync(path.join(workspace, '.codev'));
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: 'codex' } }));
    expect(relaunch.holdBack!()).toBeNull();
  });

  it('a crash relaunch of an architect whose command names no known harness is never held, though claude is signed out', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-arch-'));
    tmp.push(workspace);
    const { refresher } = stubRefresher({ claude: false });
    await refresher.refreshHarness('claude');
    initSignInGate({ snapshot: () => refresher.snapshot(), refreshHarness: (n) => refresher.refreshHarness(n), restartSignInScreens: async () => 0, log: vi.fn() });
    fs.mkdirSync(path.join(workspace, '.codev'));
    const config = (shell: Record<string, string>) => fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell }));
    const relaunch = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'main', baseArgs: [], baseEnv: {}, log: vi.fn() });

    config({ architect: 'bash' });
    expect(relaunch.holdBack!()).toBeNull();
    config({ architect: './run-my-agent.sh --model x' });
    expect(relaunch.holdBack!()).toBeNull();
    expect(signInGate()!.heldStarts()).toEqual([]);

    // Named in its settings, the same wrapper is checked, and held while signed out.
    config({ architect: './run-my-agent.sh --model x', architectHarness: 'claude' });
    expect(relaunch.holdBack!()?.reason).toBe(`Not relaunched: ${CLAUDE_WORDS}.`);
  });
});

describe('Spec 2104 S1/S2 — the Machine Manager waits for the sign-in', () => {
  let root: string;
  let savedEnv: Record<string, string | undefined>;
  let shellper: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
  let signedIn: Partial<Record<MachineHarnessName, boolean | null>>;
  let refresher: InstanceType<typeof HarnessRefresher>;
  const log = vi.fn();

  function newTower(): void {
    ({ refresher } = stubRefresher(signedIn));
    initMachineManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm') });
    initSignInGate({ snapshot: () => refresher.snapshot(), refreshHarness: (n) => refresher.refreshHarness(n), restartSignInScreens: async () => 0, log });
  }

  /** A Tower restart, as far as memory goes: its module state and its gate are gone. */
  function restartTower(): void {
    shutdownSignInGate();
    shutdownMachineManager();
    newTower();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-sm-'));
    holder.db = new Database(path.join(root, 'global.db'));
    holder.db.exec(GLOBAL_SCHEMA);
    holder.rolePath = path.join(root, 'machine-manager.md');
    fs.writeFileSync(holder.rolePath, 'ROLE');
    let nextId = 0;
    const ptys: Array<Record<string, unknown>> = [];
    holder.manager = {
      createSessionRaw: vi.fn(() => {
        const screen = new SessionScreen(80, 24);
        screen.feed(STUB_SCREENS.ready);
        const pty = { id: `sm-${++nextId}`, command: '/usr/local/bin/claude', launchArgs: [], cwd: root, restartOnExit: false, gateScreen: screen, lastDataAt: Date.now(), attachShellper: vi.fn(), on: vi.fn() };
        ptys.push(pty);
        return { id: pty.id };
      }),
      getSession: vi.fn((id: string) => ptys.find((p) => p.id === id)),
      killSession: vi.fn(() => true),
      listSessions: vi.fn(() => []),
    };
    let nextPid = 600_000;
    shellper = Object.assign(new EventEmitter(), {
      createSession: vi.fn(async () => ({ waitForReplay: async () => Buffer.alloc(0) })),
      getSessionInfo: vi.fn(() => ({ pid: ++nextPid, startTime: 1, socketPath: `/var/run/codev/sm-${nextPid}.sock`, shellperSessionId: 's', secret: 'k' })),
      killSession: vi.fn(async () => {}),
      reconnectSession: vi.fn(async () => null),
    });
    savedEnv = {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      CODEV_TOWER_MACHINE_MANAGER: process.env.CODEV_TOWER_MACHINE_MANAGER,
      CODEV_TOWER_MACHINE_MANAGER_COMMAND: process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND,
    };
    process.env.HOME = path.join(root, 'home');
    process.env.USERPROFILE = path.join(root, 'home');
    delete process.env.CODEV_TOWER_MACHINE_MANAGER;
    // An absolute command that exists (so the PATH check passes), from which no harness is detected,
    // named claude in the machine config so the gate checks it. Nothing is ever run.
    process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = process.execPath;
    fs.mkdirSync(path.join(root, 'home', '.codev'), { recursive: true });
    fs.writeFileSync(path.join(root, 'home', '.codev', 'config.json'), JSON.stringify({ shell: { machineManagerHarness: 'claude' } }));
    log.mockClear();
    signedIn = { claude: false };
    newTower();
  });

  afterEach(() => {
    shutdownSignInGate();
    shutdownMachineManager();
    vi.useRealTimers();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    holder.db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('signed out: not started, `not signed in` with `claude auth login` in its state, its CLI line and its mail note', async () => {
    await startMachineManager();
    expect(shellper.createSession).not.toHaveBeenCalled();
    const sm = getMachineManagerStatus();
    expect(sm).toMatchObject({ state: 'not-signed-in', harness: 'claude', reason: CLAUDE_WORDS, terminalId: null });
    expect(describeMachineManagerState(sm)).toBe('not signed in (claude)');
    expect(machineManagerHoldNote(sm)).toContain('`claude auth login`');
    expect(signInGate()!.heldStarts(null)).toEqual([{ agent: 'manager', harness: 'claude', signInCommand: 'claude auth login', words: CLAUDE_WORDS }]);
  });

  it('started within 60 s of the sign-in', async () => {
    await startMachineManager();
    signedIn.claude = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    // Started: it draws its ready prompt in this fake terminal, so it may be running already.
    expect(['starting', 'running']).toContain(getMachineManagerStatus().state);
    expect(signInGate()!.heldStarts()).toEqual([]);
  });

  it('a person\'s stop cancels the held start', async () => {
    await startMachineManager();
    const stopped = await machineManagerAction('stop');
    expect(stopped.changed).toBe(true);
    expect(stopped.machineManager.state).toBe('stopped');
    signedIn.claude = true;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(shellper.createSession).not.toHaveBeenCalled();
  });

  it('after a Tower restart it is checked again at boot: started when signed in', async () => {
    await startMachineManager();
    signedIn.claude = true;
    restartTower();
    await startMachineManager();
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(getMachineManagerStatus().state).toBe('starting');
  });

  it('after a Tower restart it is checked again at boot: held when signed out', async () => {
    await startMachineManager();
    restartTower();
    await startMachineManager();
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerStatus().state).toBe('not-signed-in');
    expect(signInGate()!.isHeld(MACHINE_MANAGER_KEY)).toBe(true);
  });

  it('an unknown sign-in starts it as before', async () => {
    signedIn = { claude: null };
    restartTower();
    await startMachineManager();
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(logged(log)).toContain('Starting the Machine Manager: whether claude is signed in is not known');
  });

  it('a command that names no known harness is not held: it starts though claude is signed out, and says its sign-in was not checked', async () => {
    fs.writeFileSync(path.join(root, 'home', '.codev', 'config.json'), JSON.stringify({}));
    restartTower();
    await startMachineManager();
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(signInGate()!.heldStarts()).toEqual([]);
    const words = `sign-in not checked: its command \`${process.execPath}\` names no harness Codev knows, so Tower cannot tell `
      + 'which sign-in it needs; set `shell.machineManagerHarness` in ~/.codev/config.json to name its harness';
    expect(getMachineManagerStatus()).toMatchObject({ harness: 'claude', signInNotChecked: words });
    expect(signInGate()!.notCheckedStarts(null)).toEqual([{ agent: 'manager', words }]);
    expect(logged(log)).toContain(`Starting the Machine Manager: ${words}`);
    // Its status lines say so.
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    renderMachineManagerUnderTower(getMachineManagerStatus());
    vi.mocked(console.log).mockRestore();
    expect(lines.join('\n')).toContain('set `shell.machineManagerHarness` in ~/.codev/config.json');

    // A stop ends that launch's note.
    await machineManagerAction('stop');
    expect(getMachineManagerStatus().signInNotChecked).toBeNull();
    expect(signInGate()!.notCheckedStarts()).toEqual([]);
  });

  it('with no setting, a command detected as claude is still checked, and held while signed out', async () => {
    fs.writeFileSync(path.join(root, 'home', '.codev', 'config.json'), JSON.stringify({}));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    // Windows finds a command on PATH only with one of its PATHEXT extensions.
    const claude = path.join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude');
    fs.symlinkSync(process.execPath, claude);
    process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = claude;
    restartTower();
    await startMachineManager();
    expect(shellper.createSession).not.toHaveBeenCalled();
    expect(getMachineManagerStatus()).toMatchObject({ state: 'not-signed-in', signInNotChecked: null });
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2104 S3 — afx spawn refuses on a signed-out builder harness', () => {
  let ws: string;
  let stub: StubClaude;
  let saved: Record<string, string | undefined>;
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    saved = { HOME: process.env.HOME, CODEV_CLAUDE_BIN: process.env.CODEV_CLAUDE_BIN };
    ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-spawn-')));
    const git = (c: string) => execSync(c, { cwd: ws, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    git('git init -q');
    git('git config user.email test@test.local');
    git('git config user.name Test');
    git('git config commit.gpgsign false');
    fs.mkdirSync(path.join(ws, 'codev'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'codev', '.keep'), '');
    git('git add codev/.keep');
    git('git commit -q -m init');
    process.env.HOME = ws;
    stub = createStubClaude({ authStatus: { stdout: `${JSON.stringify(STUB_LOGGED_OUT_STATUS)}\n`, exitCode: 1 } });
    process.env.CODEV_CLAUDE_BIN = stub.bin;
    process.chdir(ws);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    stub.cleanup();
    vi.restoreAllMocks();
    fs.rmSync(ws, { recursive: true, force: true });
  });

  it('refuses with `claude auth login` before any worktree or row exists', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')); });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);

    await expect(spawn({ protocol: 'maintain', force: true })).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain('The builder harness claude is signed out on this machine');
    expect(errors.join('\n')).toContain('Run `claude auth login`, then spawn again.');
    expect(stub.invocations('authStatus')).toHaveLength(1);
    expect(fs.existsSync(path.join(ws, '.builders'))).toBe(false);
  });

  it('signed in, unknown, or a harness Codev does not check: no refusal', async () => {
    const answer = (signedIn: boolean | null) => vi.fn(async () => ({ name: 'claude' as const, installed: true, signedIn, plan: null, reason: null }));
    expect(await builderSignIn(ws, answer(true))).toBeNull();
    expect(await builderSignIn(ws, answer(null))).toBeNull();
    expect(await builderSignIn(ws, vi.fn(async () => { throw new Error('hung'); }))).toBeNull();
    fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: 'opencode' } }));
    const opencode = vi.fn(async () => ({ name: 'opencode' as const, installed: true, signedIn: null, plan: null, reason: 'multi-provider' }));
    expect(await builderSignIn(ws, opencode)).toBeNull();
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: 'codex' } }));
    const codex = vi.fn(async () => ({ name: 'codex' as const, installed: true, signedIn: false, plan: null, reason: 'auth error' }));
    expect(await builderSignIn(ws, codex)).toEqual({ refuse: expect.stringContaining('Run `codex login`, then spawn again.') });
    expect(codex).toHaveBeenCalledWith('codex', expect.objectContaining({ root: ws }));
  });

  it('a builder command that names no known harness is not refused: no check runs, and the note names `shell.builderHarness`', async () => {
    fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: 'my-agent --flag' } }));
    const check = vi.fn(async () => ({ name: 'claude' as const, installed: true, signedIn: false, plan: null, reason: null }));
    expect(await builderSignIn(ws, check)).toEqual({
      note: 'Builder sign-in not checked: its command `my-agent` names no harness Codev knows, so Tower cannot tell which '
        + "sign-in it needs; set `shell.builderHarness` in the workspace's .codev/config.json to name its harness.",
    });
    expect(check).not.toHaveBeenCalled();

    // Named in its settings, the same wrapper is checked, and refused while signed out.
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { builder: 'my-agent --flag', builderHarness: 'claude' } }));
    expect(await builderSignIn(ws, check)).toEqual({ refuse: expect.stringContaining('`claude auth login`') });
  });
});
