/**
 * Spec 2178 Phase 3 (R5, R6, R10): every Tower architect launch and relaunch runs from the
 * architect's launch record, never from current config.
 *
 * A record is written for an architect, then the workspace config is changed under it, and each
 * launch path is driven: the crash relaunch, the clean-exit rerun, the restart re-baked at a Tower
 * restart (startup reconcile) and at an on-the-fly reconnect, and `main` and a sibling started at
 * workspace start. Each must run the recorded command and harness. A custom harness's block is the
 * one thing read again; when it is gone, a start refuses and a relaunch stops, never running another
 * harness. `TOWER_ARCHITECT_CMD` stands in for a default's command and is never recorded. An older
 * row with no record starts on the default with one notice and is recorded; an unreadable record
 * refuses.
 *
 * global.db is a real SQLite file in a temporary directory; no agent program is run (the terminal
 * manager is a stub, and the recorded programs are stand-in files that are never executed).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { makeStandIn, removeStandIn } from './helpers/stand-in-program.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

const { architectLaunchFor, ArchitectLaunchRefusedError } = await import('../servers/architect-launch.js');
const {
  buildArchitectCrashRelaunch,
  buildArchitectFreshLaunch,
  buildArchitectReconnectRestartOptions,
  resolveArchitectLaunch,
} = await import('../servers/tower-utils.js');
const { initInstances, shutdownInstances, launchInstance, addArchitect } = await import('../servers/tower-instances.js');
const { getArchitectByName, setArchitectByName } = await import('../state.js');
const { LaunchHarnessGoneError } = await import('../utils/launch-profiles.js');
const { workspaceKey } = await import('../utils/workspace-path.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');
type LaunchRecord = import('../utils/launch-profiles.js').LaunchRecord;

/** The block that drives the stand-in `agy` (a custom harness: role by its arguments, no session). */
const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '--role-file "${ROLE_FILE}"' };

let root: string;
let workspace: string;
let home: string;
let AGY: string;
let CLAUDE: string;
let AGY_RECORD: LaunchRecord;
const savedEnv: Record<string, string | undefined> = {};

function writeConfig(config: Record<string, unknown>): void {
  fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify(config));
}

function recordArchitect(name: string, launch?: LaunchRecord, sessionId?: string): void {
  setArchitectByName(workspace, name, {
    name, cmd: 'recorded', startedAt: new Date().toISOString(), ...(sessionId ? { sessionId } : {}), ...(launch ? { launch } : {}),
  });
}

/** A Claude conversation file for `sessionId` under the test HOME, so the ownership check passes. */
function writeClaudeConversation(sessionId: string): void {
  const dir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(workspace));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `{"sessionId":"${sessionId}"}\n`);
}

const log = vi.fn();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-relaunch-'));
  home = path.join(root, 'home');
  fs.mkdirSync(home);
  const dir = path.join(root, 'ws');
  fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
  workspace = workspaceKey(fs.realpathSync(dir));
  AGY = makeStandIn(path.join(root, 'bin', 'agy'));
  CLAUDE = makeStandIn(path.join(root, 'bin', 'claude'));
  AGY_RECORD = { profile: 'agy', command: [AGY, '--model', 'm1'], harness: 'agy' };
  for (const key of ['HOME', 'USERPROFILE', 'TOWER_ARCHITECT_CMD', 'CODEV_SKIP_RESUME']) savedEnv[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir()'s on Windows
  delete process.env.TOWER_ARCHITECT_CMD;
  delete process.env.CODEV_SKIP_RESUME;
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  log.mockClear();
});

afterEach(() => {
  shutdownInstances();
  holder.db.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('a recorded architect keeps its command and harness after config changes', () => {
  beforeEach(() => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('design', AGY_RECORD);
    // The config moves on: another default command and harness for every architect.
    writeConfig({ harness: { agy: AGY_BLOCK }, shell: { architect: 'codex', architectHarness: 'codex' } });
  });

  it('a start runs the recorded words with the recorded harness, its role by the block', () => {
    const launch = architectLaunchFor(workspace, 'design', { mode: 'start', log });
    expect(launch.argv).toEqual([AGY, '--model', 'm1']);
    expect(launch.spec.record).toEqual(AGY_RECORD);
    expect(launch.store).toEqual(AGY_RECORD);
    expect(launch.notice).toBeUndefined();

    const resolved = resolveArchitectLaunch({ workspacePath: workspace, name: 'design', baseArgs: launch.argv.slice(1), launch: launch.spec });
    expect(resolved.args.slice(0, 4)).toEqual(['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')]);
    // Codex's role flag (the config's harness) is never handed to it; agy has no session.
    expect(resolved.args).not.toContain('-c');
    expect(resolved.sessionId).toBeNull();
  });

  it('the clean-exit rerun and the crash relaunch run the recorded harness', () => {
    const launch = architectLaunchFor(workspace, 'design', { mode: 'start', log });
    const fresh = buildArchitectFreshLaunch({ workspacePath: workspace, architectName: 'design', baseArgs: launch.argv.slice(1), baseEnv: {}, log, launch: launch.spec });
    const next = fresh.next();
    expect(next && 'args' in next ? next.args : next).toEqual(['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')]);
    // No session on agy: the crash relaunch keeps the args as they stand, under agy (never held as claude).
    const crash = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'design', baseArgs: launch.argv.slice(1), baseEnv: {}, log, launch: launch.spec });
    expect(crash.next()).toBeNull();
  });

  it('a Tower restart re-bakes the auto-restart from the record, on both reconnect paths', () => {
    for (const includeFreshLaunch of [true, false]) {
      const options = buildArchitectReconnectRestartOptions({
        workspacePath: workspace,
        architectName: 'design',
        launch: () => architectLaunchFor(workspace, 'design', { mode: 'relaunch' }),
        cleanEnv: { CODEV_ARCHITECT_NAME: 'design' },
        includeFreshLaunch,
        log,
      });
      expect(options?.command).toBe(AGY);
      expect(options?.args).toEqual(['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')]);
      expect(options?.env.CODEV_ARCHITECT_NAME).toBe('design');
      expect(Boolean(options?.freshLaunch)).toBe(includeFreshLaunch);
      expect(options?.crashRelaunch).toBeDefined();
    }
  });

  it('a claude record resumes its own conversation at a crash, though config now names codex', () => {
    const claudeRecord: LaunchRecord = { profile: 'opus', command: [CLAUDE, '--model', 'opus'], harness: 'claude' };
    recordArchitect('review', claudeRecord, 'conv-review');
    writeClaudeConversation('conv-review');
    const launch = architectLaunchFor(workspace, 'review', { mode: 'start', log });
    expect(launch.argv).toEqual([CLAUDE, '--model', 'opus']);
    const crash = buildArchitectCrashRelaunch({
      workspacePath: workspace, architectName: 'review', baseArgs: launch.argv.slice(1), baseEnv: {}, homeDir: home, log, launch: launch.spec,
    });
    const next = crash.next();
    expect(next && 'args' in next ? next.args.slice(0, 4) : next).toEqual(['--model', 'opus', '--resume', 'conv-review']);
  });
});

describe('a default record naming no harness (Decision 1)', () => {
  it('relaunches on the harness its recorded command resolves to, even after shell.architectHarness is set', () => {
    recordArchitect('main', { profile: 'default', command: './run-agent.sh --fast', harness: null });
    writeConfig({ shell: { architect: 'codex', architectHarness: 'codex' } });
    const launch = architectLaunchFor(workspace, 'main', { mode: 'start', log });
    expect(launch.argv).toEqual(['./run-agent.sh', '--fast']);
    // Resolved from the recorded command alone (#1062 left open, R10): Claude's harness, with a session.
    expect(launch.spec.record.harness).toBeNull();
    expect(launch.spec.provider.session).toBeDefined();
    const resolved = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: launch.argv.slice(1), launch: launch.spec });
    expect(resolved.args).toContain('--session-id');
    expect(resolved.args).not.toContain('-c');
  });
});

describe('R6: an older agy architect, its command only in its row (nothing in config)', () => {
  it('a Tower reconnect writes it no record, so it still shows unrecorded; a relaunch runs the workspace default, as before profiles', () => {
    writeConfig({ shell: { architect: 'claude' } });
    const cmd = 'agy --model m1 --dangerously-skip-permissions';
    setArchitectByName(workspace, 'older', { name: 'older', cmd, startedAt: new Date().toISOString() });

    const relaunch = architectLaunchFor(workspace, 'older', { mode: 'relaunch' });
    expect(relaunch.argv).toEqual(['claude']);
    const row = getArchitectByName(workspace, 'older')!;
    expect(row.cmd).toBe(cmd);
    expect(row.launch).toBeUndefined();
  });
});

describe('TOWER_ARCHITECT_CMD, the test and CI stub', () => {
  it('stands in for a default (or unrecorded) architect at every launch and is never recorded', () => {
    writeConfig({ shell: { architect: 'claude --dangerously-skip-permissions' } });
    process.env.TOWER_ARCHITECT_CMD = 'bash -l';
    const fresh = architectLaunchFor(workspace, 'main', { mode: 'start', log });
    expect(fresh.argv).toEqual(['bash', '-l']);
    expect(fresh.store).toEqual({ profile: 'default', command: 'claude --dangerously-skip-permissions', harness: 'claude' });

    recordArchitect('main', fresh.store!);
    const relaunch = architectLaunchFor(workspace, 'main', { mode: 'relaunch' });
    expect(relaunch.argv).toEqual(['bash', '-l']);
    expect(relaunch.store).toEqual(fresh.store);
  });

  it('does not apply to an architect on a profile', () => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    process.env.TOWER_ARCHITECT_CMD = 'bash';
    recordArchitect('design', AGY_RECORD);
    expect(architectLaunchFor(workspace, 'design', { mode: 'start', log }).argv).toEqual([AGY, '--model', 'm1']);
  });
});

describe('a removed harness block stops every path, never falling back to Claude', () => {
  it('a start refuses naming the harness; the clean-exit rerun stops; the crash relaunch stops; the reconnect configures no auto-restart', () => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('design', AGY_RECORD);
    const launch = architectLaunchFor(workspace, 'design', { mode: 'start', log });
    const fresh = buildArchitectFreshLaunch({ workspacePath: workspace, architectName: 'design', baseArgs: launch.argv.slice(1), baseEnv: {}, log, launch: launch.spec });
    const crash = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'design', baseArgs: launch.argv.slice(1), baseEnv: {}, log, launch: launch.spec });

    writeConfig({});

    expect(() => architectLaunchFor(workspace, 'design', { mode: 'start', log })).toThrow(LaunchHarnessGoneError);
    expect(() => architectLaunchFor(workspace, 'design', { mode: 'start', log })).toThrow(/harness "agy", which config no longer defines/);
    expect(() => architectLaunchFor(workspace, 'design', { mode: 'start', log })).toThrow(/afx workspace add-architect --name design --profile/);

    const rerun = fresh.next();
    expect(rerun).toMatchObject({ stop: true });
    expect(rerun && 'reason' in rerun ? rerun.reason : '').toMatch(/harness "agy"/);

    const relaunch = crash.next();
    expect(relaunch).toMatchObject({ stop: true });
    expect(relaunch && 'reason' in relaunch ? relaunch.reason : '').toMatch(/^Not relaunched: .*harness "agy"/);

    const warn = vi.fn();
    const options = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'design', cleanEnv: {}, includeFreshLaunch: true, log: warn,
      launch: () => architectLaunchFor(workspace, 'design', { mode: 'relaunch' }),
    });
    expect(options).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('WARN', expect.stringContaining('auto-restart not configured'));
  });
});

describe('an unreadable record and an unreadable row', () => {
  it('an unreadable record refuses a start, naming how to choose again, and configures no re-bake', () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' });
    holder.db.prepare("UPDATE architect SET profile = 'agy', command = 'not json' WHERE id = 'main'").run();
    expect(() => architectLaunchFor(workspace, 'main', { mode: 'start', log })).toThrow(ArchitectLaunchRefusedError);
    expect(() => architectLaunchFor(workspace, 'main', { mode: 'start', log })).toThrow(/cannot be read.*afx workspace start --profile/s);
    const options = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cleanEnv: {}, includeFreshLaunch: true, log,
      launch: () => architectLaunchFor(workspace, 'main', { mode: 'relaunch' }),
    });
    expect(options).toBeUndefined();
  });

  it('a row read that throws: a start goes ahead on the default without writing a record; a re-bake refuses', () => {
    const real = holder.db;
    const throwing = { prepare: () => { throw new Error('database is locked'); } };
    holder.db = throwing as never;
    try {
      const start = architectLaunchFor(workspace, 'main', { mode: 'start', log });
      expect(start.argv).toEqual(['claude']);
      expect(start.store).toBeNull();
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('could not be read'));
      expect(() => architectLaunchFor(workspace, 'main', { mode: 'relaunch' })).toThrow(ArchitectLaunchRefusedError);
    } finally {
      holder.db = real;
    }
  });
});

describe('workspace start (launchInstance, addArchitect)', () => {
  /** Tower's instance layer over a stub terminal manager; nothing is launched. */
  function startTower() {
    const entry = { architects: new Map<string, string>(), builders: new Map(), shells: new Map() };
    let next = 0;
    const createSession = vi.fn(async () => ({ id: `term-${++next}`, pid: 1000 + next }));
    initInstances({
      log,
      workspaceTerminals: new Map([[workspace, entry]]) as never,
      getTerminalManager: () => ({ getSession: vi.fn(), killSession: vi.fn(), createSession, createSessionRaw: vi.fn(), listSessions: () => [] }) as never,
      shellperManager: null,
      getWorkspaceTerminalsEntry: () => entry as never,
      saveTerminalSession: vi.fn(),
      deleteTerminalSession: vi.fn(),
      deleteWorkspaceTerminalSessions: vi.fn(),
      deleteFileTabsForWorkspace: vi.fn(),
      getTerminalsForWorkspace: vi.fn(async () => ({ terminals: [] })),
    });
    const started = () => createSession.mock.calls.map((c) => {
      const opts = (c as unknown as [{ command: string; args: string[]; env: Record<string, string> }])[0];
      return { name: opts.env.CODEV_ARCHITECT_NAME, command: opts.command, args: opts.args };
    });
    return { entry, createSession, started };
  }

  it('a first start runs the default and records it, with no notice', async () => {
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(result.launchNotices).toBeUndefined();
    expect(started()[0].command).toBe('claude');
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual({ profile: 'default', command: 'claude', harness: 'claude' });
  });

  it('an older row with no record starts on the default, says so once, and has a default record after', async () => {
    recordArchitect('main');
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started()[0].command).toBe('claude');
    expect(result.launchNotices).toHaveLength(1);
    expect(result.launchNotices![0]).toMatch(/Architect 'main' had no launch record.*default · claude \(claude\)/);
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual({ profile: 'default', command: 'claude', harness: 'claude' });
  });

  it('main and a custom-harness sibling come back as recorded; the session-less sibling is kept, not pruned', async () => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('main', { profile: 'opus', command: [CLAUDE, '--model', 'opus'], harness: 'claude' });
    // No conversation id and no terminal row: under the workspace's harness (claude, which has
    // sessions) this row would be pruned as dead (#1150). Under its own (agy, no session) it is live.
    recordArchitect('design', AGY_RECORD);
    writeConfig({ harness: { agy: AGY_BLOCK }, shell: { architect: 'claude --model sonnet', architectHarness: 'claude' } });

    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    const byName = Object.fromEntries(started().map((s) => [s.name, s]));
    expect(byName.main.command).toBe(CLAUDE);
    expect(byName.main.args.slice(0, 2)).toEqual(['--model', 'opus']);
    expect(byName.main.args).toContain('--session-id');
    expect(byName.design.command).toBe(AGY);
    expect(byName.design.args).toEqual(['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')]);
    expect(getArchitectByName(workspace, 'design')?.launch).toEqual(AGY_RECORD);
  });

  it('a sibling whose harness block is gone is kept and refused with the reason; main still starts', async () => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('design', AGY_RECORD);
    writeConfig({});
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started().map((s) => s.name)).toEqual(['main']);
    expect(getArchitectByName(workspace, 'design')?.launch).toEqual(AGY_RECORD);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringMatching(/re-spawn persisted sibling architect 'design'.*harness "agy"/));
    // The person who started the workspace is told, not only Tower's log.
    expect(result.launchNotices).toEqual([expect.stringMatching(/^Architect 'design' was not started: .*harness "agy", which config no longer defines/)]);

    const added = await addArchitect(workspace, 'design');
    expect(added.success).toBe(false);
    expect(added.error).toMatch(/harness "agy", which config no longer defines/);
  });

  it('R4, R11: a recorded program that is not on this machine refuses the start; the row keeps its record', async () => {
    const gone: LaunchRecord = { profile: 'opus', command: [path.join(root, 'elsewhere', 'claude'), '--model', 'opus'], harness: 'claude' };
    recordArchitect('main', gone);
    const { createSession } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(
      /^Architect 'main' cannot start as it was started before\. Profile "opus" runs "claude", which is not installed here \(no executable file at that path\)\. Install it, or choose again: stop the workspace, then `afx workspace start --profile <name>`\.$/,
    );
    expect(createSession).not.toHaveBeenCalled();
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual(gone);
  });

  it('a sibling whose program is gone is kept and not started, and the workspace start says so; main starts', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' });
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('design', AGY_RECORD);
    removeStandIn(AGY);
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started().map((s) => s.name)).toEqual(['main']);
    expect(getArchitectByName(workspace, 'design')?.launch).toEqual(AGY_RECORD);
    expect(result.launchNotices).toEqual([expect.stringMatching(
      /^Architect 'design' was not started: .*runs "agy", which is not installed here.*afx workspace remove-architect design/,
    )]);
  });

  it('a default is never refused for its program, as before profiles; nor is a relaunch of one already running', () => {
    recordArchitect('main', { profile: 'default', command: '/nowhere/claude --x', harness: 'claude' });
    expect(architectLaunchFor(workspace, 'main', { mode: 'start', log }).argv).toEqual(['/nowhere/claude', '--x']);
    writeConfig({ harness: { agy: AGY_BLOCK } });
    recordArchitect('design', AGY_RECORD);
    removeStandIn(AGY);
    expect(architectLaunchFor(workspace, 'design', { mode: 'relaunch' }).argv[0]).toBe(AGY);
  });

  it('a program given as a relative path is looked for in the workspace, where the architect runs, at the choice and from the record', () => {
    writeConfig({ profiles: { tool: { command: './tools/claude --x', harness: 'claude' } } });
    const choice = { choice: { kind: 'profile' as const, name: 'tool' }, approved: false };
    expect(() => architectLaunchFor(workspace, 'design', { mode: 'start', log, choice })).toThrow(/no executable file at that path/);
    makeStandIn(path.join(workspace, 'tools', 'claude'));
    const chosen = architectLaunchFor(workspace, 'design', { mode: 'start', log, choice });
    expect(chosen.argv).toEqual(['./tools/claude', '--x']);
    recordArchitect('design', chosen.store!);
    expect(architectLaunchFor(workspace, 'design', { mode: 'start', log }).argv).toEqual(['./tools/claude', '--x']);
  });

  it('main with an unreadable record refuses the start, naming how to choose again; nothing is started', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' });
    holder.db.prepare("UPDATE architect SET command = '[1]' WHERE id = 'main'").run();
    const { createSession } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/launch record that cannot be read.*afx workspace start --profile/s);
    expect(createSession).not.toHaveBeenCalled();
  });

  it('under TOWER_ARCHITECT_CMD a default architect launches the stub, and the record keeps the default', async () => {
    writeConfig({ shell: { architect: 'claude --dangerously-skip-permissions' } });
    process.env.TOWER_ARCHITECT_CMD = 'bash';
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started()[0].command).toBe('bash');
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual({
      profile: 'default', command: 'claude --dangerously-skip-permissions', harness: 'claude',
    });
  });
});

describe('the session manager ends a session whose relaunch says stop', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

  /** A session as the session manager holds it, over a fake shellper client (nothing is spawned). */
  async function managedSession(options: Record<string, unknown>) {
    const { EventEmitter } = await import('node:events');
    const { SessionManager } = await import('../../terminal/session-manager.js');
    const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-stop-'));
    dirs.push(socketDir);
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath, logger: () => {} });
    const client = Object.assign(new EventEmitter(), { spawn: vi.fn() });
    const session = {
      client,
      socketPath: path.join(socketDir, 'stop.sock'),
      pid: 424246,
      startTime: 0,
      options: {
        sessionId: 'stop-1', command: AGY, args: ['--model', 'm1'], cwd: os.tmpdir(), env: {},
        restartOnExit: true, restartDelay: 1, maxRestarts: 50, ...options,
      },
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [] as number[],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      // Long past the fast-clean-exit window, so a clean exit reads as the person's.
      lastSpawnAt: Date.now() - 60_000,
      fastCleanExits: 0,
    };
    (manager as never as { sessions: Map<string, unknown> }).sessions.set('stop-1', session);
    (manager as never as { setupAutoRestart: (s: unknown, id: string) => void }).setupAutoRestart(session, 'stop-1');
    const gaveUp = vi.fn();
    manager.on('session-gave-up', gaveUp);
    const listed = () => (manager as never as { sessions: Map<string, unknown> }).sessions.has('stop-1');
    return { client, gaveUp, listed };
  }

  it('a crash relaunch that says stop: nothing is respawned, and the pane is told why', async () => {
    const { client, gaveUp, listed } = await managedSession({
      crashRelaunch: { next: () => ({ stop: true, reason: 'Not relaunched: harness "agy" is gone' }) },
    });
    client.emit('exit', { code: 1, signal: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(client.spawn).not.toHaveBeenCalled();
    expect(gaveUp).toHaveBeenCalledWith('stop-1', 'Not relaunched: harness "agy" is gone');
    expect(listed()).toBe(false);
  });

  it('a clean-exit stop with a reason shows that reason, not the retired-harness words', async () => {
    const { client, gaveUp, listed } = await managedSession({
      freshLaunch: { next: () => ({ stop: true, reason: 'harness "agy" is gone' }) },
    });
    client.emit('exit', { code: 0, signal: null });
    await new Promise((r) => setTimeout(r, 30));
    expect(client.spawn).not.toHaveBeenCalled();
    expect(gaveUp).toHaveBeenCalledWith('stop-1', 'harness "agy" is gone');
    expect(listed()).toBe(false);
  });
});
