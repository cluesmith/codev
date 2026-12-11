/**
 * Spec 2178 (R5): the sign-in gate checks each architect on its own recorded harness.
 *
 * `main` is recorded on claude and a sibling on codex, with the workspace config naming neither.
 * At workspace start `main` is checked on its record's harness: signed out, `main` and its siblings
 * are held together (a sibling cannot start before `main`). Once `main` runs, the sibling is checked
 * on its own record's harness as it is recreated, and only it is held, under its own key. A crash
 * relaunch is checked on the agent's own harness too.
 *
 * The harness checks are stubs; global.db is a real SQLite file in a temporary directory; the
 * terminal manager is a stub, so no agent program is run.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { MachineHarnessName } from '@cluesmith/codev-types';
import type { HarnessCheckResult } from '../servers/quota/gemini-harness.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { makeStandIn } from './helpers/stand-in-program.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

const { initSignInGate, shutdownSignInGate, signInGate, architectKey, workspaceArchitectsKey } = await import('../servers/sign-in-gate.js');
const { HarnessRefresher } = await import('../servers/machine-status.js');
const { initInstances, shutdownInstances, launchInstance } = await import('../servers/tower-instances.js');
const { architectLaunchFor } = await import('../servers/architect-launch.js');
const { buildArchitectCrashRelaunch } = await import('../servers/tower-utils.js');
const { setArchitectByName } = await import('../state.js');
const { workspaceKey } = await import('../utils/workspace-path.js');
type LaunchRecord = import('../utils/launch-profiles.js').LaunchRecord;

const MAIN_ON_CLAUDE: LaunchRecord = { profile: 'default', command: 'claude', harness: 'claude' };

let root: string;
let CODEX: string;
let REVIEW_ON_CODEX: LaunchRecord;
let workspace: string;
const savedEnv: Record<string, string | undefined> = {};
const log = vi.fn();

/** The gate over stub checks reporting `signedIn` per harness (the others not installed). */
async function gateWith(signedIn: Partial<Record<MachineHarnessName, boolean>>): Promise<void> {
  const check = vi.fn(async (name: MachineHarnessName): Promise<HarnessCheckResult> => {
    const value = signedIn[name];
    if (value === undefined) return { name, installed: false, signedIn: null, plan: null, reason: `${name} is not installed` };
    return { name, installed: true, signedIn: value, plan: null, reason: null };
  });
  const refresher = new HarnessRefresher({ check });
  initSignInGate({ snapshot: () => refresher.snapshot(), refreshHarness: (n) => refresher.refreshHarness(n), restartSignInScreens: async () => 0, log: vi.fn() });
}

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
    const opts = (c as unknown as [{ command: string; env: Record<string, string> }])[0];
    return { name: opts.env.CODEV_ARCHITECT_NAME, command: opts.command };
  });
  return { started };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-sign-in-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const dir = path.join(root, 'ws');
  fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
  workspace = workspaceKey(fs.realpathSync(dir));
  // A stand-in the start finds by its path; nothing here runs it.
  CODEX = makeStandIn(path.join(root, 'codex'));
  REVIEW_ON_CODEX = { profile: 'codex', command: [CODEX], harness: 'codex' };
  for (const key of ['HOME', 'USERPROFILE', 'TOWER_ARCHITECT_CMD']) savedEnv[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir()'s on Windows
  delete process.env.TOWER_ARCHITECT_CMD;
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(GLOBAL_SCHEMA);
  // The config names neither harness: each agent is checked on its record alone.
  fs.mkdirSync(path.join(dir, '.codev'));
  fs.writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({ shell: { architect: './wrapper.sh' } }));
  for (const [name, launch] of [['main', MAIN_ON_CLAUDE], ['review', REVIEW_ON_CODEX]] as const) {
    setArchitectByName(workspace, name, { name, cmd: 'recorded', startedAt: new Date().toISOString(), launch });
  }
  log.mockClear();
});

afterEach(() => {
  shutdownInstances();
  shutdownSignInGate();
  holder.db.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Spec 2178 R5 — each architect is checked on its own recorded harness', () => {
  it('codex signed out holds only the codex sibling, under its own key; main starts on claude', async () => {
    await gateWith({ claude: true, codex: false });
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started()).toEqual([{ name: 'main', command: 'claude' }]);
    expect(result.held).toEqual([expect.objectContaining({ agent: 'review', harness: 'codex' })]);
    expect(signInGate()!.isHeld(architectKey(workspace, 'review'))).toBe(true);
    expect(signInGate()!.isHeld(workspaceArchitectsKey(workspace))).toBe(false);
  });

  it('claude signed out holds main and its siblings together, on main\'s harness; nothing starts', async () => {
    await gateWith({ claude: false, codex: true });
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(started()).toEqual([]);
    expect(result.held?.map((h) => [h.agent, h.harness])).toEqual([['main', 'claude'], ['review', 'claude']]);
    expect(signInGate()!.isHeld(workspaceArchitectsKey(workspace))).toBe(true);
  });

  it('both signed in: both start, each on its own command', async () => {
    await gateWith({ claude: true, codex: true });
    const { started } = startTower();
    const result = await launchInstance(workspace);
    expect(result.held).toBeUndefined();
    expect(started()).toEqual([{ name: 'main', command: 'claude' }, { name: 'review', command: CODEX }]);
  });

  it('a crash relaunch is checked on the agent\'s own harness, not the workspace\'s', async () => {
    await gateWith({ claude: false, codex: true });
    await signInGate()!.mayStart('claude', 'test');
    await signInGate()!.mayStart('codex', 'test');
    const review = architectLaunchFor(workspace, 'review', { mode: 'relaunch' });
    const main = architectLaunchFor(workspace, 'main', { mode: 'relaunch' });
    const reviewRelaunch = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'review', baseArgs: [], baseEnv: {}, log, launch: review.spec });
    const mainRelaunch = buildArchitectCrashRelaunch({ workspacePath: workspace, architectName: 'main', baseArgs: [], baseEnv: {}, log, launch: main.spec });
    // codex is signed in: the codex sibling relaunches though claude is signed out.
    expect(reviewRelaunch.holdBack!()).toBeNull();
    // claude is signed out: main's relaunch is held under its own key.
    const held = mainRelaunch.holdBack!();
    expect(held?.reason).toMatch(/^Not relaunched: not signed in/);
    held!.hold(() => {});
    expect(signInGate()!.isHeld(architectKey(workspace, 'main'))).toBe(true);
    expect(signInGate()!.isHeld(architectKey(workspace, 'review'))).toBe(false);
  });
});
