/**
 * Spec 2041 (plan phase 4): the Machine Manager's states and controls, in-process, with the
 * shellper and terminal managers as fakes, a real global.db schema and fake timers.
 *
 * - The state contract: every state carries exactly `MachineManagerState`'s fields.
 * - Readiness (test 4a's state half): *starting* until the ready prompt; *not ready* past the
 *   grace period on a readable screen, with one notification per launch; *running* with
 *   readiness not known, the classifier's reason and no notification on a screen it cannot read
 *   (the architect's ruling for #1858) or for a harness with no screen profile.
 * - Controls (test 4b): start, stop and restart are idempotent and serialised (concurrent
 *   starts make one Machine Manager); stop keeps the identity record; a person's start overrides
 *   `machineManager.enabled: false` for the session but never the test switch (test 4's
 *   start-when-off half); a start that fails says why.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { STUB_SCREENS } from './helpers/machine-manager-stub-screens.mjs';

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

const {
  initMachineManager,
  adoptMachineManagerSessions,
  shutdownMachineManager,
  startMachineManager,
  machineManagerAction,
  getMachineManagerStatus,
  getMachineManagerTerminalId,
  MACHINE_MANAGER_READY_GRACE_MS,
  NOT_READY_SAMPLE_MS,
  notReadyReason,
} = await import('../servers/machine-manager.js');
const { machineManagerAgentState } = await import('../servers/agent-state/machine-scope.js');

/** `MachineManagerState`'s fields, each named once: the compiler fails this if one is added or dropped. */
const STATE_FIELDS = Object.keys({
  state: true, harness: true, reason: true, firstRunScreen: true, signInNotChecked: true, readinessKnown: true, address: true, since: true, terminalId: true,
} satisfies Record<keyof MachineManagerState, true>).sort();

/** A fake terminal: the screen mirror the readiness watch reads, and the exit hook. */
interface FakePty {
  id: string;
  command: string;
  launchArgs: string[];
  cwd: string;
  restartOnExit: boolean;
  gateScreen: SessionScreen;
  /** When it last drew, as `PtySession.lastDataAt`. */
  lastDataAt: number;
  /** Its harness draws this screen. */
  draw: (screen: keyof typeof STUB_SCREENS) => void;
  attachShellper: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  exit: (code?: number) => void;
}

let root: string;
let savedEnv: Record<string, string | undefined>;
let ptys: FakePty[];
/** The shellper manager: its calls, and the relaunch events it emits. */
let shellper: EventEmitter & Record<string, ReturnType<typeof vi.fn>>;
let notify: ReturnType<typeof vi.fn>;
/** The command each new fake terminal reports, which decides its screen profile. */
let ptyCommand: string;
/** The screen each new fake terminal shows first. */
let bootScreen: keyof typeof STUB_SCREENS;
const log = vi.fn();

function newPty(id: string): FakePty {
  const exitHandlers: Array<(code?: number, signal?: string | null) => void> = [];
  const screen = new SessionScreen(80, 24);
  screen.feed(STUB_SCREENS[bootScreen]);
  const pty: FakePty = {
    id,
    command: ptyCommand,
    launchArgs: [],
    cwd: root,
    restartOnExit: false,
    gateScreen: screen,
    lastDataAt: Date.now(),
    draw: (name) => {
      screen.feed(STUB_SCREENS[name]);
      pty.lastDataAt = Date.now();
    },
    attachShellper: vi.fn(),
    on: vi.fn((event: string, handler: (code?: number, signal?: string | null) => void) => {
      if (event === 'exit') exitHandlers.push(handler);
    }),
    exit: (code = 1) => { for (const handler of exitHandlers) handler(code, null); },
  };
  return pty;
}

function current(): FakePty {
  const id = getMachineManagerTerminalId();
  const pty = ptys.find((p) => p.id === id);
  if (!pty) throw new Error('no live Machine Manager terminal');
  return pty;
}

function mmRows(): Array<{ id: string }> {
  return holder.db.prepare("SELECT id FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'machine-manager'").all() as Array<{ id: string }>;
}

function writeMachineConfig(config: unknown): void {
  fs.mkdirSync(path.join(root, 'home', '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, 'home', '.codev', 'config.json'), JSON.stringify(config));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-controls-'));
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  holder.rolePath = path.join(root, 'machine-manager.md');
  fs.writeFileSync(holder.rolePath, 'ROLE');
  ptys = [];
  ptyCommand = '/usr/local/bin/claude';
  bootScreen = 'ready';
  let nextId = 0;
  holder.manager = {
    createSessionRaw: vi.fn(() => {
      const pty = newPty(`mm-terminal-${++nextId}`);
      ptys.push(pty);
      return { id: pty.id };
    }),
    getSession: vi.fn((id: string) => ptys.find((p) => p.id === id)),
    killSession: vi.fn(() => true),
    listSessions: vi.fn(() => []),
  };
  let nextPid = 500_000;
  shellper = Object.assign(new EventEmitter(), {
    createSession: vi.fn(async () => ({ waitForReplay: async () => Buffer.alloc(0) })),
    getSessionInfo: vi.fn(() => ({ pid: ++nextPid, startTime: 1, socketPath: `/var/run/codev/mm-${nextPid}.sock`, shellperSessionId: 's', secret: 'k' })),
    killSession: vi.fn(async () => {}),
    reconnectSession: vi.fn(async () => null),
  });
  notify = vi.fn();
  savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEV_TOWER_MACHINE_MANAGER: process.env.CODEV_TOWER_MACHINE_MANAGER,
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND,
  };
  // Both: os.homedir(), where the machine config is read, takes USERPROFILE on Windows.
  process.env.HOME = path.join(root, 'home');
  process.env.USERPROFILE = path.join(root, 'home');
  delete process.env.CODEV_TOWER_MACHINE_MANAGER;
  // An absolute command that exists, so the PATH check passes; nothing is ever run.
  process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = process.execPath;
  log.mockClear();
  initMachineManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm'), notify });
});

afterEach(() => {
  shutdownMachineManager();
  vi.useRealTimers();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Spec 2041 — the state contract', () => {
  it('every state carries exactly the contract fields, address manager', async () => {
    expect(Object.keys(getMachineManagerStatus()).sort()).toEqual(STATE_FIELDS);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'stopped', terminalId: null, address: 'manager' });

    await startMachineManager();
    expect(Object.keys(getMachineManagerStatus()).sort()).toEqual(STATE_FIELDS);

    await machineManagerAction('stop');
    expect(Object.keys(getMachineManagerStatus()).sort()).toEqual(STATE_FIELDS);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'stopped', terminalId: null, harness: 'claude' });
  });
});

describe('Spec 2041 — readiness (test 4a, state half)', () => {
  it('starting until the ready prompt, then running with readiness known', async () => {
    await startMachineManager();
    // The first reading is taken at once: the stub's ready screen.
    await vi.advanceTimersByTimeAsync(0);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null, harness: 'claude' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a readable screen that is not a prompt: not ready past the grace period, one notification; ready once it shows its prompt', async () => {
    bootScreen = 'trust';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'starting', readinessKnown: true, reason: null });
    expect(getMachineManagerStatus().terminalId).toBe(getMachineManagerTerminalId());

    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS - 2_000);
    expect(getMachineManagerStatus().state).toBe('starting');
    expect(notify).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);
    const notReady = getMachineManagerStatus();
    expect(notReady).toMatchObject({ state: 'not-ready', readinessKnown: true });
    expect(notReady.reason).toContain('afx manager attach');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ type: 'machine-manager-not-ready', title: 'Machine Manager not ready', body: notReady.reason });

    // Still not ready a minute on: no second notification.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenCalledTimes(1);

    // The person answers the prompt.
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  // Spec 2104 (F1, #2047): a first-run screen the render gate names is not ready AT ONCE, its
  // reason the screen's words (the text `afx manager status`, `afx machine`, `GET /api/machine` and the
  // notification carry), and its state names the screen for the page.
  it('Spec 2104 F1: a named first-run screen is not ready at once, with its words and the screen; each change of screen is said; ready once answered', async () => {
    bootScreen = 'onboarding';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    const onboarding = getMachineManagerStatus();
    expect(onboarding).toMatchObject({ state: 'not-ready', readinessKnown: true, firstRunScreen: 'onboarding' });
    expect(onboarding.reason).toBe(
      "waiting for your answer in its terminal: Claude Code's first-run setup asks you to choose its theme. " +
      "Run `afx manager attach` to answer it, or answer it in its pane on Tower's page",
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ type: 'machine-manager-not-ready', title: 'Machine Manager not ready', body: onboarding.reason });

    // The person picks a theme; Claude Code asks them to sign in next.
    current().draw('sign-in');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    const signIn = getMachineManagerStatus();
    expect(signIn).toMatchObject({ state: 'not-ready', firstRunScreen: 'sign-in' });
    expect(signIn.reason).toMatch(/^waiting for you to sign in\. Run `afx manager attach`/);
    // One notification per launch.
    expect(notify).toHaveBeenCalledTimes(1);

    current().draw('folder-trust');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'not-ready', firstRunScreen: 'folder-trust' });
    expect(getMachineManagerStatus().reason).toMatch(/^waiting for your answer in its terminal: Claude Code asks whether to trust this folder\./);

    current().draw('ready');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null, firstRunScreen: null });
  });

  it("Spec 2104 F1: a screen the recognizer does not know keeps today's reason, and names no screen", async () => {
    bootScreen = 'trust';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 1_000);
    const notReady = getMachineManagerStatus();
    expect(notReady).toMatchObject({ state: 'not-ready', firstRunScreen: null });
    expect(notReady.reason).toBe(notReadyReason(MACHINE_MANAGER_READY_GRACE_MS));
    expect(notReady.reason).toContain('has not reached its ready prompt within 45 s');
  });

  it('a slow boot that reaches its prompt inside the grace period raises no notification', async () => {
    bootScreen = 'trust';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(30_000);
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a screen the classifier cannot read is unknown: running, readiness not known, the reason, no notification', async () => {
    bootScreen = 'unreadable';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 1_000);
    const mm = getMachineManagerStatus();
    expect(mm).toMatchObject({ state: 'running', readinessKnown: false, harness: 'claude' });
    expect(mm.reason).toContain('readiness cannot be read for this harness');
    expect(mm.reason).toContain('no-region-end');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(notify).not.toHaveBeenCalled();

    // Once it can be read and is a prompt, readiness is known again.
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
  });

  it('a harness with no screen profile is running at once, readiness not known, and is never read', async () => {
    ptyCommand = process.execPath;
    bootScreen = 'trust';
    await startMachineManager();
    const mm = getMachineManagerStatus();
    expect(mm).toMatchObject({ state: 'running', readinessKnown: false });
    expect(mm.reason).toContain('no screen profile');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getMachineManagerStatus().state).toBe('running');
    expect(notify).not.toHaveBeenCalled();
  });

  it('a stop while starting ends the watch: no notification later', async () => {
    bootScreen = 'trust';
    await startMachineManager();
    await machineManagerAction('stop');
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS * 3);
    expect(getMachineManagerStatus().state).toBe('stopped');
    expect(notify).not.toHaveBeenCalled();
  });

  it('each launch has its own notification: a restart that is again not ready notifies again', async () => {
    bootScreen = 'trust';
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 1_000);
    expect(notify).toHaveBeenCalledTimes(1);
    await machineManagerAction('restart');
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS + 1_000);
    expect(getMachineManagerStatus().state).toBe('not-ready');
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('Spec 2041 — readiness after the harness is relaunched', () => {
  /** The shellper key of the live Machine Manager's session. */
  function liveSessionKey(): string {
    const calls = shellper.createSession.mock.calls;
    return (calls[calls.length - 1][0] as { sessionId: string }).sessionId;
  }

  it('a relaunch that stops at a trust prompt is starting, then not ready past the grace, with its own notification', async () => {
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    expect(getMachineManagerStatus().state).toBe('running');

    // The harness exits and the shellper relaunches it; the new harness draws a trust prompt.
    shellper.emit('session-restart', liveSessionKey(), { restartCount: 1, delay: 2_000 });
    expect(getMachineManagerStatus()).toMatchObject({ state: 'starting', readinessKnown: true, reason: null });
    await vi.advanceTimersByTimeAsync(2_000);
    current().draw('trust');
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS);
    const notReady = getMachineManagerStatus();
    expect(notReady.state).toBe('not-ready');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: notReady.reason }));

    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
  });

  it('the exited harness\'s last screen is never read as the new launch\'s prompt', async () => {
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    // Its last screen was a ready prompt; the relaunched harness has drawn nothing yet.
    shellper.emit('session-fresh-restart', liveSessionKey(), { code: 0, signal: null });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getMachineManagerStatus().state).toBe('starting');
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('the terminal\'s own restart notice, drawn a millisecond on, is not the new launch\'s output', async () => {
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    shellper.emit('session-restart', liveSessionKey(), { restartCount: 1, delay: 2_000 });
    // In the same exit dispatch the terminal draws "[Process exited — restarting...]": its
    // last-output time moves, here across a millisecond boundary, while the screen still holds
    // the exited harness's ready prompt.
    vi.setSystemTime(Date.now() + 1);
    current().lastDataAt = Date.now();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getMachineManagerStatus().state).toBe('starting');
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
  });

  it('a relaunch of another session is not the Machine Manager\'s', async () => {
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    shellper.emit('session-restart', 'some-builder-session', { restartCount: 1, delay: 2_000 });
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS * 2);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a relaunch after a stop changes nothing', async () => {
    await startMachineManager();
    await vi.advanceTimersByTimeAsync(0);
    const key = liveSessionKey();
    await machineManagerAction('stop');
    shellper.emit('session-restart', key, { restartCount: 1, delay: 2_000 });
    await vi.advanceTimersByTimeAsync(MACHINE_MANAGER_READY_GRACE_MS * 2);
    expect(getMachineManagerStatus().state).toBe('stopped');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('Spec 2041 — start, stop and restart (test 4b)', () => {
  it('start on a live Machine Manager changes nothing and answers the current state', async () => {
    await startMachineManager();
    const before = getMachineManagerStatus();

    const result = await machineManagerAction('start');

    expect(result).toEqual({ action: 'start', changed: false, machineManager: before });
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
  });

  it('stop ends the shellper, the terminal and the row, keeps the identity record; a second stop changes nothing', async () => {
    await startMachineManager();
    const terminalId = getMachineManagerTerminalId()!;
    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    const identity = holder.db.prepare('SELECT session_id, harness FROM machine_manager').all();

    const stopped = await machineManagerAction('stop');

    expect(stopped.changed).toBe(true);
    expect(stopped.machineManager).toMatchObject({ state: 'stopped', terminalId: null, harness: 'claude' });
    expect(stopped.machineManager.reason).toContain('afx manager start');
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(holder.manager.killSession).toHaveBeenCalledWith(terminalId);
    expect(mmRows()).toEqual([]);
    expect(holder.db.prepare('SELECT session_id, harness FROM machine_manager').all()).toEqual(identity);

    // Its terminal's own exit, after the stop, does not turn it into a failure.
    ptys.find((p) => p.id === terminalId)!.exit(0);
    expect(getMachineManagerStatus().state).toBe('stopped');

    const again = await machineManagerAction('stop');
    expect(again).toMatchObject({ action: 'stop', changed: false, machineManager: { state: 'stopped' } });
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
  });

  it("concurrent starts (Tower's own and two people's) make exactly one Machine Manager", async () => {
    const results = await Promise.all([startMachineManager(), machineManagerAction('start'), machineManagerAction('start')]);

    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(mmRows()).toHaveLength(1);
    expect(results[1]).toMatchObject({ changed: false });
    expect(results[2]).toMatchObject({ changed: false });
  });

  it('a stop and a start sent together run in order and leave one Machine Manager', async () => {
    await startMachineManager();
    const [stop, start] = await Promise.all([machineManagerAction('stop'), machineManagerAction('start')]);

    expect(stop.changed).toBe(true);
    expect(start.changed).toBe(true);
    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(mmRows()).toHaveLength(1);
    expect(mmRows()[0].id).toBe(getMachineManagerTerminalId());
  });

  it('restart stops it and starts a new one', async () => {
    await startMachineManager();
    const first = getMachineManagerTerminalId();

    const result = await machineManagerAction('restart');

    expect(result.changed).toBe(true);
    expect(['starting', 'running']).toContain(result.machineManager.state);
    expect(result.machineManager.terminalId).not.toBe(first);
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(mmRows()).toEqual([{ id: result.machineManager.terminalId }]);
  });

  it('a terminal that ends on its own is failed, and a start makes a new one', async () => {
    await startMachineManager();
    current().exit(1);
    expect(getMachineManagerStatus()).toMatchObject({ state: 'failed', terminalId: null, harness: 'claude' });

    const result = await machineManagerAction('start');
    expect(result.changed).toBe(true);
    expect(result.machineManager.terminalId).not.toBeNull();
  });

  it("configured off: Tower's start leaves it off; a person's start starts it for the session, config unchanged", async () => {
    writeMachineConfig({ machineManager: { enabled: false } });

    await startMachineManager();
    expect(getMachineManagerStatus()).toMatchObject({ state: 'off', harness: null, terminalId: null });
    expect(getMachineManagerStatus().reason).toContain('machineManager.enabled: false');
    expect(shellper.createSession).not.toHaveBeenCalled();

    const started = await machineManagerAction('start');
    expect(started.changed).toBe(true);
    expect(started.machineManager.terminalId).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(root, 'home', '.codev', 'config.json'), 'utf8'))).toEqual({ machineManager: { enabled: false } });

    // A restart in the same session keeps it on.
    const restarted = await machineManagerAction('restart');
    expect(restarted.machineManager.terminalId).not.toBeNull();
  });

  it("the test switch is never overridden: a person's start leaves it off", async () => {
    process.env.CODEV_TOWER_MACHINE_MANAGER = 'off';

    const result = await machineManagerAction('start');

    expect(result).toMatchObject({ changed: false, machineManager: { state: 'off', terminalId: null } });
    expect(result.machineManager.reason).toContain('CODEV_TOWER_MACHINE_MANAGER=off');
    expect(shellper.createSession).not.toHaveBeenCalled();
  });

  it("Spec 2225: a start with machine shells' rows present neither adopts, ends nor deletes them", async () => {
    // One shell whose shellper is gone and one whose shellper is alive (this test's parent, never
    // signaled): before Spec 2225 the first row was deleted as a dead Machine Manager, and the
    // second made the start fail as one "alive but Tower could not reconnect".
    const insert = holder.db.prepare(
      `INSERT INTO terminal_sessions (id, workspace_path, type, pid, shellper_socket, shellper_pid, shellper_start_time, cwd, label)
       VALUES (?, NULL, 'shell', ?, ?, ?, 1, ?, ?)`,
    );
    insert.run('machine-shell-dead', 2_147_483_000, '/var/run/codev/machine-shell-dead.sock', 2_147_483_000, path.join(root, 'home'), 'Shell 1');
    insert.run('machine-shell-alive', process.ppid, '/var/run/codev/machine-shell-alive.sock', process.ppid, path.join(root, 'home'), 'Shell 2');
    const shellRows = () => holder.db.prepare("SELECT * FROM terminal_sessions WHERE type = 'shell' ORDER BY id").all();
    const before = shellRows();

    const result = await machineManagerAction('start');

    // A new Machine Manager, starting: not a failed start.
    expect(result).toMatchObject({ changed: true, machineManager: { state: 'starting' } });
    expect(result.machineManager.reason ?? '').not.toContain('could not reconnect');
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(mmRows()).toHaveLength(1);
    expect(shellRows()).toEqual(before);
    const touched = [...shellper.reconnectSession.mock.calls, ...shellper.killSession.mock.calls].map((call) => (call as unknown[])[0]);
    expect(touched).not.toContain('machine-shell-dead');
    expect(touched).not.toContain('machine-shell-alive');
    expect(holder.manager.createSessionRaw.mock.calls.map((call) => (call[0] as { id?: string } | undefined)?.id)).not.toContain('machine-shell-alive');
  });

  it('a start that cannot run its command fails, saying why', async () => {
    process.env.CODEV_TOWER_MACHINE_MANAGER_COMMAND = path.join(root, 'no-such-dir', 'claude');

    const result = await machineManagerAction('start');

    expect(result).toMatchObject({ changed: false, machineManager: { state: 'failed', terminalId: null, harness: 'claude' } });
    expect(result.machineManager.reason).toContain('was not found on PATH');
  });
});

// Issue #2199: Tower adopting a Machine Manager that outlived it attaches it as an adoption, so
// its #2164 repaint nudge is armed like a workspace agent's: the caller says so, with the full
// replay as the mirror seed.
describe('Issue #2199 — the Machine Manager adoption arms the repaint nudge', () => {
  it('attaches the reconnected session as an adoption, with the full replay as the mirror seed', async () => {
    const replay = Buffer.from('the Machine Manager screen, replayed');
    shellper.reconnectSession.mockResolvedValue({ waitForReplay: async () => replay });
    holder.manager.createSessionRaw.mockImplementation((opts: { id?: string }) => {
      const pty = newPty(opts.id ?? 'mm-unnamed');
      ptys.push(pty);
      return { id: pty.id };
    });

    await adoptMachineManagerSessions([{
      id: 'mm-adopted-2199', workspace_path: null, type: 'machine-manager', role_id: null, pid: 1, label: 'Machine Manager',
      shellper_socket: '/var/run/codev/mm-2199.sock', shellper_pid: 424_242, shellper_start_time: 1,
      shellper_session_id: 's', shellper_secret: 'k', cwd: null, command: '/usr/local/bin/claude',
      created_at: '2026-12-10T00:00:00.000Z',
    } as never]);

    const pty = ptys.find((p) => p.id === 'mm-adopted-2199');
    expect(pty).toBeDefined();
    expect(pty!.attachShellper).toHaveBeenCalledTimes(1);
    expect(pty!.attachShellper.mock.calls[0][4]).toEqual({ mirrorSeed: replay, adopted: true });
  });
});

describe('Spec 2245 — a reconnect begins a run of the Machine Manager in the machine-scope store', () => {
  it('a report from the reconnected Machine Manager is applied; one stamped before the reconnect is not', async () => {
    shellper.reconnectSession.mockResolvedValue({ waitForReplay: async () => Buffer.alloc(0) });
    holder.manager.createSessionRaw.mockImplementation((opts: { id?: string }) => {
      const pty = newPty(opts.id ?? 'mm-unnamed');
      ptys.push(pty);
      return { id: pty.id };
    });
    const machine = machineManagerAgentState();
    expect(machine.runStart).toBeNull();
    const before = Date.now();
    vi.setSystemTime(before + 1000);

    await adoptMachineManagerSessions([{
      id: 'mm-adopted-2245', workspace_path: null, type: 'shell', role_id: null, pid: 1, label: 'Machine Manager',
      shellper_socket: '/var/run/codev/mm-2245.sock', shellper_pid: 424_243, shellper_start_time: 1,
      shellper_session_id: 's', shellper_secret: 'k', cwd: null, command: '/usr/local/bin/claude',
      created_at: '2026-12-12T00:00:00.000Z',
    } as never]);

    expect(getMachineManagerTerminalId()).toBe('mm-adopted-2245');
    expect(machine.runStart).toBe(before + 1000);
    const report = (at: number) => ({ agent: { kind: 'machine-manager' as const }, sessionId: 'mm-1', event: 'turn-started' as const, at });
    expect(machine.apply(report(before))).toBe('previous-run');
    expect(machine.apply(report(before + 1000))).toBe('changed');
  });
});
