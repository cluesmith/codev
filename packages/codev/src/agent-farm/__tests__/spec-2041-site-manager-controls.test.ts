/**
 * Spec 2041 (plan phase 4): the Site Manager's states and controls, in-process, with the
 * shellper and terminal managers as fakes, a real global.db schema and fake timers.
 *
 * - The state contract: every state carries exactly `SiteManagerState`'s fields.
 * - Readiness (test 4a's state half): *starting* until the ready prompt; *not ready* past the
 *   grace period on a readable screen, with one notification per launch; *running* with
 *   readiness not known, the classifier's reason and no notification on a screen it cannot read
 *   (the architect's ruling for #1858) or for a harness with no screen profile.
 * - Controls (test 4b): start, stop and restart are idempotent and serialised (concurrent
 *   starts make one Site Manager); stop keeps the identity record; a person's start overrides
 *   `siteManager.enabled: false` for the session but never the test switch (test 4's
 *   start-when-off half); a start that fails says why.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { SiteManagerState } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { STUB_SCREENS } from './helpers/site-manager-stub-screens.mjs';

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
  return { ...actual, findSiteManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return { ...actual, getTerminalManager: () => holder.manager };
});

const {
  initSiteManager,
  shutdownSiteManager,
  startSiteManager,
  siteManagerAction,
  getSiteManagerStatus,
  getSiteManagerTerminalId,
  SITE_MANAGER_READY_GRACE_MS,
  NOT_READY_SAMPLE_MS,
  notReadyReason,
} = await import('../servers/site-manager.js');

/** `SiteManagerState`'s fields, each named once: the compiler fails this if one is added or dropped. */
const STATE_FIELDS = Object.keys({
  state: true, harness: true, reason: true, firstRunScreen: true, readinessKnown: true, address: true, since: true, terminalId: true,
} satisfies Record<keyof SiteManagerState, true>).sort();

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
  const id = getSiteManagerTerminalId();
  const pty = ptys.find((p) => p.id === id);
  if (!pty) throw new Error('no live Site Manager terminal');
  return pty;
}

function smRows(): Array<{ id: string }> {
  return holder.db.prepare('SELECT id FROM terminal_sessions WHERE workspace_path IS NULL').all() as Array<{ id: string }>;
}

function writeMachineConfig(config: unknown): void {
  fs.mkdirSync(path.join(root, 'home', '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, 'home', '.codev', 'config.json'), JSON.stringify(config));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-controls-'));
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(GLOBAL_SCHEMA);
  holder.rolePath = path.join(root, 'site-manager.md');
  fs.writeFileSync(holder.rolePath, 'ROLE');
  ptys = [];
  ptyCommand = '/usr/local/bin/claude';
  bootScreen = 'ready';
  let nextId = 0;
  holder.manager = {
    createSessionRaw: vi.fn(() => {
      const pty = newPty(`sm-terminal-${++nextId}`);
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
    getSessionInfo: vi.fn(() => ({ pid: ++nextPid, startTime: 1, socketPath: `/var/run/codev/sm-${nextPid}.sock`, shellperSessionId: 's', secret: 'k' })),
    killSession: vi.fn(async () => {}),
    reconnectSession: vi.fn(async () => null),
  });
  notify = vi.fn();
  savedEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEV_TOWER_SITE_MANAGER: process.env.CODEV_TOWER_SITE_MANAGER,
    CODEV_TOWER_SITE_MANAGER_COMMAND: process.env.CODEV_TOWER_SITE_MANAGER_COMMAND,
  };
  // Both: os.homedir(), where the machine config is read, takes USERPROFILE on Windows.
  process.env.HOME = path.join(root, 'home');
  process.env.USERPROFILE = path.join(root, 'home');
  delete process.env.CODEV_TOWER_SITE_MANAGER;
  // An absolute command that exists, so the PATH check passes; nothing is ever run.
  process.env.CODEV_TOWER_SITE_MANAGER_COMMAND = process.execPath;
  log.mockClear();
  initSiteManager({ log, shellperManager: shellper as never, agentFarmDir: path.join(root, 'agent-farm'), notify });
});

afterEach(() => {
  shutdownSiteManager();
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
    expect(Object.keys(getSiteManagerStatus()).sort()).toEqual(STATE_FIELDS);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'stopped', terminalId: null, address: 'manager' });

    await startSiteManager();
    expect(Object.keys(getSiteManagerStatus()).sort()).toEqual(STATE_FIELDS);

    await siteManagerAction('stop');
    expect(Object.keys(getSiteManagerStatus()).sort()).toEqual(STATE_FIELDS);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'stopped', terminalId: null, harness: 'claude' });
  });
});

describe('Spec 2041 — readiness (test 4a, state half)', () => {
  it('starting until the ready prompt, then running with readiness known', async () => {
    await startSiteManager();
    // The first reading is taken at once: the stub's ready screen.
    await vi.advanceTimersByTimeAsync(0);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null, harness: 'claude' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a readable screen that is not a prompt: not ready past the grace period, one notification; ready once it shows its prompt', async () => {
    bootScreen = 'trust';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'starting', readinessKnown: true, reason: null });
    expect(getSiteManagerStatus().terminalId).toBe(getSiteManagerTerminalId());

    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS - 2_000);
    expect(getSiteManagerStatus().state).toBe('starting');
    expect(notify).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);
    const notReady = getSiteManagerStatus();
    expect(notReady).toMatchObject({ state: 'not-ready', readinessKnown: true });
    expect(notReady.reason).toContain('afx manager attach');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ type: 'site-manager-not-ready', title: 'Site Manager not ready', body: notReady.reason });

    // Still not ready a minute on: no second notification.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenCalledTimes(1);

    // The person answers the prompt.
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  // Spec 2104 (F1, #2047): a first-run screen the render gate names is not ready AT ONCE, its
  // reason the screen's words (the text `afx manager status`, `afx site`, `GET /api/site` and the
  // notification carry), and its state names the screen for the page.
  it('Spec 2104 F1: a named first-run screen is not ready at once, with its words and the screen; each change of screen is said; ready once answered', async () => {
    bootScreen = 'onboarding';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    const onboarding = getSiteManagerStatus();
    expect(onboarding).toMatchObject({ state: 'not-ready', readinessKnown: true, firstRunScreen: 'onboarding' });
    expect(onboarding.reason).toBe(
      "waiting for your answer in its terminal: Claude Code's first-run setup asks you to choose its theme. " +
      "Run `afx manager attach` to answer it, or answer it in its pane on Tower's page",
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ type: 'site-manager-not-ready', title: 'Site Manager not ready', body: onboarding.reason });

    // The person picks a theme; Claude Code asks them to sign in next.
    current().draw('sign-in');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    const signIn = getSiteManagerStatus();
    expect(signIn).toMatchObject({ state: 'not-ready', firstRunScreen: 'sign-in' });
    expect(signIn.reason).toMatch(/^waiting for you to sign in\. Run `afx manager attach`/);
    // One notification per launch.
    expect(notify).toHaveBeenCalledTimes(1);

    current().draw('folder-trust');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'not-ready', firstRunScreen: 'folder-trust' });
    expect(getSiteManagerStatus().reason).toMatch(/^waiting for your answer in its terminal: Claude Code asks whether to trust this folder\./);

    current().draw('ready');
    await vi.advanceTimersByTimeAsync(NOT_READY_SAMPLE_MS);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null, firstRunScreen: null });
  });

  it("Spec 2104 F1: a screen the recognizer does not know keeps today's reason, and names no screen", async () => {
    bootScreen = 'trust';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS + 1_000);
    const notReady = getSiteManagerStatus();
    expect(notReady).toMatchObject({ state: 'not-ready', firstRunScreen: null });
    expect(notReady.reason).toBe(notReadyReason(SITE_MANAGER_READY_GRACE_MS));
    expect(notReady.reason).toContain('has not reached its ready prompt within 45 s');
  });

  it('a slow boot that reaches its prompt inside the grace period raises no notification', async () => {
    bootScreen = 'trust';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(30_000);
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a screen the classifier cannot read is unknown: running, readiness not known, the reason, no notification', async () => {
    bootScreen = 'unreadable';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS + 1_000);
    const sm = getSiteManagerStatus();
    expect(sm).toMatchObject({ state: 'running', readinessKnown: false, harness: 'claude' });
    expect(sm.reason).toContain('readiness cannot be read for this harness');
    expect(sm.reason).toContain('no-region-end');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(notify).not.toHaveBeenCalled();

    // Once it can be read and is a prompt, readiness is known again.
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
  });

  it('a harness with no screen profile is running at once, readiness not known, and is never read', async () => {
    ptyCommand = process.execPath;
    bootScreen = 'trust';
    await startSiteManager();
    const sm = getSiteManagerStatus();
    expect(sm).toMatchObject({ state: 'running', readinessKnown: false });
    expect(sm.reason).toContain('no screen profile');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getSiteManagerStatus().state).toBe('running');
    expect(notify).not.toHaveBeenCalled();
  });

  it('a stop while starting ends the watch: no notification later', async () => {
    bootScreen = 'trust';
    await startSiteManager();
    await siteManagerAction('stop');
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS * 3);
    expect(getSiteManagerStatus().state).toBe('stopped');
    expect(notify).not.toHaveBeenCalled();
  });

  it('each launch has its own notification: a restart that is again not ready notifies again', async () => {
    bootScreen = 'trust';
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS + 1_000);
    expect(notify).toHaveBeenCalledTimes(1);
    await siteManagerAction('restart');
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS + 1_000);
    expect(getSiteManagerStatus().state).toBe('not-ready');
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe('Spec 2041 — readiness after the harness is relaunched', () => {
  /** The shellper key of the live Site Manager's session. */
  function liveSessionKey(): string {
    const calls = shellper.createSession.mock.calls;
    return (calls[calls.length - 1][0] as { sessionId: string }).sessionId;
  }

  it('a relaunch that stops at a trust prompt is starting, then not ready past the grace, with its own notification', async () => {
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    expect(getSiteManagerStatus().state).toBe('running');

    // The harness exits and the shellper relaunches it; the new harness draws a trust prompt.
    shellper.emit('session-restart', liveSessionKey(), { restartCount: 1, delay: 2_000 });
    expect(getSiteManagerStatus()).toMatchObject({ state: 'starting', readinessKnown: true, reason: null });
    await vi.advanceTimersByTimeAsync(2_000);
    current().draw('trust');
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS);
    const notReady = getSiteManagerStatus();
    expect(notReady.state).toBe('not-ready');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: notReady.reason }));

    current().draw('ready');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true, reason: null });
  });

  it('the exited harness\'s last screen is never read as the new launch\'s prompt', async () => {
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    // Its last screen was a ready prompt; the relaunched harness has drawn nothing yet.
    shellper.emit('session-fresh-restart', liveSessionKey(), { code: 0, signal: null });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getSiteManagerStatus().state).toBe('starting');
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('the terminal\'s own restart notice, drawn a millisecond on, is not the new launch\'s output', async () => {
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    shellper.emit('session-restart', liveSessionKey(), { restartCount: 1, delay: 2_000 });
    // In the same exit dispatch the terminal draws "[Process exited — restarting...]": its
    // last-output time moves, here across a millisecond boundary, while the screen still holds
    // the exited harness's ready prompt.
    vi.setSystemTime(Date.now() + 1);
    current().lastDataAt = Date.now();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getSiteManagerStatus().state).toBe('starting');
    current().draw('ready');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
  });

  it('a relaunch of another session is not the Site Manager\'s', async () => {
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    shellper.emit('session-restart', 'some-builder-session', { restartCount: 1, delay: 2_000 });
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS * 2);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'running', readinessKnown: true });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a relaunch after a stop changes nothing', async () => {
    await startSiteManager();
    await vi.advanceTimersByTimeAsync(0);
    const key = liveSessionKey();
    await siteManagerAction('stop');
    shellper.emit('session-restart', key, { restartCount: 1, delay: 2_000 });
    await vi.advanceTimersByTimeAsync(SITE_MANAGER_READY_GRACE_MS * 2);
    expect(getSiteManagerStatus().state).toBe('stopped');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('Spec 2041 — start, stop and restart (test 4b)', () => {
  it('start on a live Site Manager changes nothing and answers the current state', async () => {
    await startSiteManager();
    const before = getSiteManagerStatus();

    const result = await siteManagerAction('start');

    expect(result).toEqual({ action: 'start', changed: false, siteManager: before });
    expect(shellper.createSession).toHaveBeenCalledTimes(1);
  });

  it('stop ends the shellper, the terminal and the row, keeps the identity record; a second stop changes nothing', async () => {
    await startSiteManager();
    const terminalId = getSiteManagerTerminalId()!;
    const sessionKey = (shellper.createSession.mock.calls[0][0] as { sessionId: string }).sessionId;
    const identity = holder.db.prepare('SELECT session_id, harness FROM site_manager').all();

    const stopped = await siteManagerAction('stop');

    expect(stopped.changed).toBe(true);
    expect(stopped.siteManager).toMatchObject({ state: 'stopped', terminalId: null, harness: 'claude' });
    expect(stopped.siteManager.reason).toContain('afx manager start');
    expect(shellper.killSession).toHaveBeenCalledWith(sessionKey);
    expect(holder.manager.killSession).toHaveBeenCalledWith(terminalId);
    expect(smRows()).toEqual([]);
    expect(holder.db.prepare('SELECT session_id, harness FROM site_manager').all()).toEqual(identity);

    // Its terminal's own exit, after the stop, does not turn it into a failure.
    ptys.find((p) => p.id === terminalId)!.exit(0);
    expect(getSiteManagerStatus().state).toBe('stopped');

    const again = await siteManagerAction('stop');
    expect(again).toMatchObject({ action: 'stop', changed: false, siteManager: { state: 'stopped' } });
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
  });

  it("concurrent starts (Tower's own and two people's) make exactly one Site Manager", async () => {
    const results = await Promise.all([startSiteManager(), siteManagerAction('start'), siteManagerAction('start')]);

    expect(shellper.createSession).toHaveBeenCalledTimes(1);
    expect(smRows()).toHaveLength(1);
    expect(results[1]).toMatchObject({ changed: false });
    expect(results[2]).toMatchObject({ changed: false });
  });

  it('a stop and a start sent together run in order and leave one Site Manager', async () => {
    await startSiteManager();
    const [stop, start] = await Promise.all([siteManagerAction('stop'), siteManagerAction('start')]);

    expect(stop.changed).toBe(true);
    expect(start.changed).toBe(true);
    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(smRows()).toHaveLength(1);
    expect(smRows()[0].id).toBe(getSiteManagerTerminalId());
  });

  it('restart stops it and starts a new one', async () => {
    await startSiteManager();
    const first = getSiteManagerTerminalId();

    const result = await siteManagerAction('restart');

    expect(result.changed).toBe(true);
    expect(['starting', 'running']).toContain(result.siteManager.state);
    expect(result.siteManager.terminalId).not.toBe(first);
    expect(shellper.killSession).toHaveBeenCalledTimes(1);
    expect(shellper.createSession).toHaveBeenCalledTimes(2);
    expect(smRows()).toEqual([{ id: result.siteManager.terminalId }]);
  });

  it('a terminal that ends on its own is failed, and a start makes a new one', async () => {
    await startSiteManager();
    current().exit(1);
    expect(getSiteManagerStatus()).toMatchObject({ state: 'failed', terminalId: null, harness: 'claude' });

    const result = await siteManagerAction('start');
    expect(result.changed).toBe(true);
    expect(result.siteManager.terminalId).not.toBeNull();
  });

  it("configured off: Tower's start leaves it off; a person's start starts it for the session, config unchanged", async () => {
    writeMachineConfig({ siteManager: { enabled: false } });

    await startSiteManager();
    expect(getSiteManagerStatus()).toMatchObject({ state: 'off', harness: null, terminalId: null });
    expect(getSiteManagerStatus().reason).toContain('siteManager.enabled: false');
    expect(shellper.createSession).not.toHaveBeenCalled();

    const started = await siteManagerAction('start');
    expect(started.changed).toBe(true);
    expect(started.siteManager.terminalId).not.toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(root, 'home', '.codev', 'config.json'), 'utf8'))).toEqual({ siteManager: { enabled: false } });

    // A restart in the same session keeps it on.
    const restarted = await siteManagerAction('restart');
    expect(restarted.siteManager.terminalId).not.toBeNull();
  });

  it("the test switch is never overridden: a person's start leaves it off", async () => {
    process.env.CODEV_TOWER_SITE_MANAGER = 'off';

    const result = await siteManagerAction('start');

    expect(result).toMatchObject({ changed: false, siteManager: { state: 'off', terminalId: null } });
    expect(result.siteManager.reason).toContain('CODEV_TOWER_SITE_MANAGER=off');
    expect(shellper.createSession).not.toHaveBeenCalled();
  });

  it('a start that cannot run its command fails, saying why', async () => {
    process.env.CODEV_TOWER_SITE_MANAGER_COMMAND = path.join(root, 'no-such-dir', 'claude');

    const result = await siteManagerAction('start');

    expect(result).toMatchObject({ changed: false, siteManager: { state: 'failed', terminalId: null, harness: 'claude' } });
    expect(result.siteManager.reason).toContain('was not found on PATH');
  });
});
