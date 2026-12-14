/**
 * Spec 2178 Phase 4 (R2–R5): starting an architect on a profile or a one-off, at Tower.
 *
 * `addArchitect` (`afx workspace add-architect --profile`/`--cmd`) and `launchInstance`
 * (`afx workspace start --profile`/`--cmd`) take the choice, check it by R3 and R4 before any
 * terminal, row or hold, and record it with the row. A start held for sign-in records it as it is
 * held, so a release, an ordinary start and a Tower restart all start that; a
 * choice on another harness than the row last ran starts a fresh conversation and says so; a choice
 * for a running `main` is refused; `main` started from a record that is not the current default
 * says how to switch it.
 *
 * global.db is a real SQLite file in a temporary directory. The programs profiles name are stand-in
 * files (`exit 1`) found by absolute path; the terminal manager is a stub, so none is ever run.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { MachineHarnessName } from '@cluesmith/codev-types';
import type { HarnessCheckResult } from '../servers/quota/gemini-harness.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { makeStandIn, removeStandIn } from './helpers/stand-in-program.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

const { initSignInGate, shutdownSignInGate, signInGate } = await import('../servers/sign-in-gate.js');
const { HarnessRefresher } = await import('../servers/machine-status.js');
const { initInstances, shutdownInstances, launchInstance, addArchitect, removeArchitect } = await import('../servers/tower-instances.js');
const { architectsNotStarted } = await import('../servers/architects-not-started.js');
const { getArchitectByName, setArchitectByName } = await import('../state.js');
const { workspaceKey } = await import('../utils/workspace-path.js');
const { encodeClaudeProjectDir } = await import('../utils/claude-session-discovery.js');
type LaunchRecord = import('../utils/launch-profiles.js').LaunchRecord;
type ChosenLaunch = import('../utils/launch-profiles.js').ChosenLaunch;

const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '--role-file "${ROLE_FILE}"' };

let root: string;
let workspace: string;
let home: string;
let bin: string;
const savedEnv: Record<string, string | undefined> = {};
const log = vi.fn();

/** A stand-in program: a file that would only exit 1, found by its absolute path. Never run here. */
function standIn(name: string): string {
  return makeStandIn(path.join(bin, name));
}

let CLAUDE: string;
let CODEX: string;
let AGY: string;

function writeConfig(config: Record<string, unknown>): void {
  fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify(config));
}

/** The workspace's profiles, one for each of R4's refusals besides the ones that start. */
function profilesConfig(): Record<string, unknown> {
  return {
    harness: { agy: AGY_BLOCK, mytool: AGY_BLOCK },
    profiles: {
      opus: { command: [CLAUDE, '--model', 'opus'], harness: 'claude', for: ['architect'] },
      codex: { command: [CODEX], harness: 'codex' },
      agy: { command: [AGY, '--model', 'm1'], harness: 'agy', for: ['architect'] },
      'plan-only': { command: [CLAUDE, '--permission-mode', 'plan'], harness: 'claude', choose: 'person' },
      'builders-only': { command: [CODEX], harness: 'codex', for: ['builder'] },
      'no-such-harness': { command: [CODEX], harness: 'nosuch' },
      retired: { command: [CODEX], harness: 'gemini' },
      open: { command: [standIn('opencode')], harness: 'opencode' },
      mine: { command: [standIn('mytool')], harness: 'mytool' },
      mismatch: { command: [AGY], harness: 'claude' },
      missing: { command: [path.join(root, 'nowhere', 'codex')], harness: 'codex' },
    },
  };
}

const profile = (name: string, approved = false): ChosenLaunch => ({ choice: { kind: 'profile', name }, approved });
const oneOff = (command: string[], harness: string, approved: boolean): ChosenLaunch => ({ choice: { kind: 'one-off', command, harness }, approved });

/** The sign-in gate over stub checks reading `signedIn` as they are asked (so a test can sign in). */
function gateWith(signedIn: Partial<Record<MachineHarnessName, boolean>>): void {
  const check = vi.fn(async (name: MachineHarnessName): Promise<HarnessCheckResult> => {
    const value = signedIn[name];
    if (value === undefined) return { name, installed: false, signedIn: null, plan: null, reason: `${name} is not installed` };
    return { name, installed: true, signedIn: value, plan: null, reason: null };
  });
  const refresher = new HarnessRefresher({ check });
  initSignInGate({ snapshot: () => refresher.snapshot(), refreshHarness: (n) => refresher.refreshHarness(n), restartSignInScreens: async () => 0, log: vi.fn() });
}

/** Tower's instance layer over a stub terminal manager; `mainRunning` puts `main` in it first. */
function startTower(opts: { mainRunning?: boolean } = {}) {
  const entry = { architects: new Map<string, string>(), builders: new Map(), shells: new Map() };
  if (opts.mainRunning) entry.architects.set('main', 'term-main');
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
    const o = (c as unknown as [{ command: string; args: string[]; env: Record<string, string> }])[0];
    return { name: o.env.CODEV_ARCHITECT_NAME, command: o.command, args: o.args };
  });
  return { entry, createSession, started };
}

/**
 * A directory Tower has never started, with the workspace's profiles but no `codev/`. `npx`, which
 * the start adopts it with, is a stand-in that only makes the directory: the real one is never run.
 */
function newDirectory(): { fresh: string; adopted: () => boolean; registered: () => boolean } {
  writeShScript(path.join(bin, 'npx'), '#!/bin/sh\nmkdir codev\n');
  process.env.PATH = `${bin}${path.delimiter}${savedEnv.PATH}`;
  const dir = path.join(root, 'new');
  fs.mkdirSync(path.join(dir, '.codev'), { recursive: true });
  fs.copyFileSync(path.join(workspace, '.codev', 'config.json'), path.join(dir, '.codev', 'config.json'));
  const fresh = workspaceKey(fs.realpathSync(dir));
  return {
    fresh,
    adopted: () => fs.existsSync(path.join(dir, 'codev')),
    registered: () => holder.db.prepare('SELECT 1 FROM known_workspaces WHERE workspace_path = ?').get(fresh) !== undefined,
  };
}

function writeClaudeConversation(sessionId: string): void {
  const dir = path.join(home, '.claude', 'projects', encodeClaudeProjectDir(workspace));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), `{"sessionId":"${sessionId}"}\n`);
}

function recordArchitect(name: string, launch: LaunchRecord, sessionId?: string): void {
  setArchitectByName(workspace, name, {
    name, cmd: 'recorded', startedAt: new Date().toISOString(), launch, ...(sessionId ? { sessionId } : {}),
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2178-choice-'));
  home = path.join(root, 'home');
  bin = path.join(root, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  const dir = path.join(root, 'ws');
  fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
  workspace = workspaceKey(fs.realpathSync(dir));
  CLAUDE = standIn('claude');
  CODEX = standIn('codex');
  AGY = standIn('agy');
  for (const key of ['HOME', 'USERPROFILE', 'PATH', 'TOWER_ARCHITECT_CMD', 'CODEV_SKIP_RESUME']) savedEnv[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home; // os.homedir()'s on Windows
  delete process.env.TOWER_ARCHITECT_CMD;
  delete process.env.CODEV_SKIP_RESUME;
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  writeConfig(profilesConfig());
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

describe('a start on a profile or one-off runs it and records it', () => {
  it('add-architect --profile p starts on p and records it', async () => {
    const { started } = startTower({ mainRunning: true });
    const result = await addArchitect(workspace, 'design', profile('agy'));
    expect(result.success).toBe(true);
    expect(started()).toEqual([{ name: 'design', command: AGY, args: ['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')] }]);
    expect(getArchitectByName(workspace, 'design')?.launch).toEqual({ profile: 'agy', command: [AGY, '--model', 'm1'], harness: 'agy' });
  });

  it('--cmd with --harness records a one-off; --profile default records the default', async () => {
    const { started } = startTower({ mainRunning: true });
    expect((await addArchitect(workspace, 'design', oneOff([CODEX, '-m', 'x'], 'codex', true))).success).toBe(true);
    expect(getArchitectByName(workspace, 'design')?.launch).toEqual({ profile: 'one-off', command: [CODEX, '-m', 'x'], harness: 'codex' });
    expect((await addArchitect(workspace, 'review', { choice: { kind: 'default' }, approved: false })).success).toBe(true);
    expect(getArchitectByName(workspace, 'review')?.launch).toEqual({ profile: 'default', command: 'claude', harness: 'claude' });
    expect(started().map((s) => s.command)).toEqual([CODEX, 'claude']);
  });

  it('workspace start --profile p starts main on p and records it', async () => {
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect(result.success).toBe(true);
    expect(started()[0]).toMatchObject({ name: 'main', command: CODEX });
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual({ profile: 'codex', command: [CODEX], harness: 'codex' });
  });
});

describe("R4: each refusal at Tower leaves no architect row, terminal or hold", () => {
  const CASES: Array<[string, () => ChosenLaunch, RegExp]> = [
    ['a. not defined', () => profile('nope'), /No profile named "nope"\. Defined profiles: opus, codex, .*Config files read: .*config\.json/],
    ['b. not for architects', () => profile('builders-only'), /Profile "builders-only" is for builders only, not architects/],
    ['c. choose: person without the flag', () => profile('plan-only'), /"choose": "person".*--a-human-explicitly-approved-this/],
    ['c. a one-off without the flag', () => oneOff([CODEX], 'codex', false), /A one-off command \(--cmd\) needs --a-human-explicitly-approved-this/],
    ['d. an unknown harness', () => profile('no-such-harness'), /names harness "nosuch": Unknown harness "nosuch"/],
    ['d. a retired harness', () => profile('retired'), /names harness "gemini": .*retired/i],
    ['e. a harness that cannot serve architects', () => profile('open'), /harness "opencode", which can run builders only, not architects/],
    ['f. no screen profile', () => profile('mine'), /runs "mytool" on harness "mytool": Codev cannot deliver messages to it/],
    ['g. program and harness disagree', () => profile('mismatch'), /runs "agy", which is agy, on harness "claude", which is claude/],
    ['g. a one-off with agy on claude', () => oneOff([AGY], 'claude', true), /runs "agy", which is agy, on harness "claude"/],
    ['h. the program is not installed', () => profile('missing'), /runs "codex", which is not installed here \(no executable file at that path\)/],
  ];

  it.each(CASES)('add-architect, %s', async (_step, choice, message) => {
    // Every harness signed out: had the check come first, the start would have been held.
    gateWith({ claude: false, codex: false });
    const { createSession } = startTower({ mainRunning: true });
    const result = await addArchitect(workspace, 'design', choice());
    expect(result).toMatchObject({ success: false });
    expect(result.error).toMatch(message);
    expect(getArchitectByName(workspace, 'design')).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
    expect(signInGate()!.heldStarts(workspace)).toEqual([]);
  });

  it.each(CASES)('workspace start, %s', async (_step, choice, message) => {
    gateWith({ claude: false, codex: false });
    const { createSession } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: choice() });
    expect(result).toMatchObject({ success: false });
    expect(result.error).toMatch(message);
    expect(getArchitectByName(workspace, 'main')).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
    expect(signInGate()!.heldStarts(workspace)).toEqual([]);
  });

  it.each(CASES)('workspace start on a new directory neither registers nor adopts it, %s', async (_step, choice, message) => {
    const { fresh, adopted, registered } = newDirectory();
    startTower();
    const result = await launchInstance(fresh, { mainLaunch: choice() });
    expect(result.error).toMatch(message);
    expect(adopted()).toBe(false);
    expect(registered()).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('a start on a profile that can run does register and adopt a new directory', async () => {
    const { fresh, adopted, registered } = newDirectory();
    startTower();
    expect(await launchInstance(fresh, { mainLaunch: profile('codex') })).toMatchObject({ success: true, adopted: true });
    expect(adopted()).toBe(true);
    expect(registered()).toBe(true);
  });

  it('R3: a choose: person profile and a one-off start with the flag', async () => {
    const { started } = startTower({ mainRunning: true });
    expect((await addArchitect(workspace, 'planner', profile('plan-only', true))).success).toBe(true);
    expect((await addArchitect(workspace, 'oneoff', oneOff([CODEX], 'codex', true))).success).toBe(true);
    expect(started().map((s) => s.name)).toEqual(['planner', 'oneoff']);
    expect(getArchitectByName(workspace, 'planner')?.launch).toMatchObject({ profile: 'plan-only' });
  });
});

/** Tower goes and comes back: a new gate with nothing held, and only global.db kept. */
function restartTower(signedIn: Partial<Record<MachineHarnessName, boolean>>, opts: { mainRunning?: boolean }) {
  shutdownInstances();
  shutdownSignInGate();
  gateWith(signedIn);
  return startTower(opts);
}

/** The workspace's profiles with `changes` over them: a person editing the file while a start is held. */
function editProfiles(changes: Record<string, unknown>): void {
  const config = profilesConfig();
  writeConfig({ ...config, profiles: { ...(config.profiles as Record<string, unknown>), ...changes } });
}

// `main` by `workspace start`; a sibling with no row yet by `add-architect`, with `main` running.
describe.each([
  { name: 'main', mainRunning: false },
  { name: 'review', mainRunning: true },
])("a start of $name held for sign-in keeps what was chosen for it", ({ name, mainRunning }) => {
  let signedIn: Partial<Record<MachineHarnessName, boolean>>;
  let codexRecord: LaunchRecord;

  /** Start it on `choice`: what `workspace start --profile` or `add-architect --profile` does. */
  const choose = (choice: ChosenLaunch) =>
    name === 'main' ? launchInstance(workspace, { mainLaunch: choice }) : addArchitect(workspace, name, choice);
  /** What an ordinary `afx workspace start` does. */
  const activate = () => launchInstance(workspace);
  const row = () => getArchitectByName(workspace, name);
  const heldNow = () => signInGate()!.heldStarts(workspace).map((h) => [h.agent, h.harness]);

  beforeEach(() => {
    signedIn = { claude: true, codex: false };
    codexRecord = { profile: 'codex', command: [CODEX], harness: 'codex' };
    gateWith(signedIn);
  });

  it('held, then released: the choice is on its row at once, and it starts on that', async () => {
    const { started } = startTower({ mainRunning });
    expect((await choose(profile('codex'))).success).toBe(true);
    expect(heldNow()).toEqual([[name, 'codex']]);
    expect(started()).toEqual([]);
    expect(row()).toMatchObject({ launch: codexRecord });
    expect(row()!.terminalId).toBeUndefined();
    expect(row()!.sessionId).toBeUndefined();

    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
    expect(row()).toMatchObject({ launch: codexRecord, terminalId: expect.any(String) });
  });

  it('held, Tower restarted, then signed in: an ordinary start is held on the choice, then starts it', async () => {
    startTower({ mainRunning });
    await choose(profile('codex'));
    const { started } = restartTower(signedIn, { mainRunning });
    expect(heldNow()).toEqual([]);

    await activate();
    expect(heldNow()).toEqual([[name, 'codex']]);
    expect(started()).toEqual([]);
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
  });

  it('held, Tower restarted and signed in before the ordinary start: it starts on the choice at once', async () => {
    startTower({ mainRunning });
    await choose(profile('codex'));
    const { started } = restartTower({ claude: true, codex: true }, { mainRunning });
    expect((await activate()).success).toBe(true);
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
    expect(row()).toMatchObject({ launch: codexRecord });
  });

  it('a sibling on claude, which #1150 would prune, and main alike come back after a Tower restart', async () => {
    signedIn.claude = false;
    startTower({ mainRunning });
    await choose(profile('opus'));
    const { started } = restartTower({ claude: true }, { mainRunning });
    expect((await activate()).success).toBe(true);
    expect(started()).toEqual([expect.objectContaining({ name, command: CLAUDE, args: expect.arrayContaining(['--model', 'opus']) })]);
  });

  it('held, then an ordinary activation: still held on the choice, and started on it once', async () => {
    const { started } = startTower({ mainRunning });
    await choose(profile('codex'));
    await activate();
    expect(heldNow()).toEqual([[name, 'codex']]);

    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
  });

  it('the profile edited while held: the command chosen then is what starts', async () => {
    const { started } = startTower({ mainRunning });
    await choose(profile('codex'));
    editProfiles({ codex: { command: [CLAUDE, '--model', 'opus'], harness: 'claude' } });
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
    expect(row()).toMatchObject({ launch: codexRecord });
  });

  it('the profile removed while held: the command chosen then is what starts', async () => {
    const { started } = startTower({ mainRunning });
    await choose(profile('codex'));
    writeConfig({ harness: { agy: AGY_BLOCK } });
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: CODEX })]);
  });

  it('a chosen default keeps the default of then: editing shell.architect while held changes nothing', async () => {
    signedIn.claude = false;
    const { started } = startTower({ mainRunning });
    await choose({ choice: { kind: 'default' }, approved: false });
    writeConfig({ ...profilesConfig(), shell: { architect: CODEX, architectHarness: 'codex' } });
    signedIn.claude = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name, command: 'claude' })]);
  });

  it('its program removed while held: nothing starts in its place, and every start says why', async () => {
    const { started } = startTower({ mainRunning });
    await choose(profile('codex'));
    removeStandIn(CODEX);
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([]);
    const refusal = new RegExp(`Architect '${name}' cannot start as it was started before.*runs "codex", which is not installed here`, 's');
    expect(log).toHaveBeenCalledWith('ERROR', expect.stringMatching(refusal));

    const result = await activate();
    expect(started()).toEqual([]);
    expect(name === 'main' ? result.error : result.launchNotices?.join('\n')).toMatch(refusal);
    expect(row()).toMatchObject({ launch: codexRecord });
  });

  it('a "choose": "person" profile edited while held: the old approval never starts the new command', async () => {
    signedIn.claude = false;
    const approved: LaunchRecord = { profile: 'plan-only', command: [CLAUDE, '--permission-mode', 'plan'], harness: 'claude' };
    const { started } = startTower({ mainRunning });
    await choose(profile('plan-only', true));
    expect(row()).toMatchObject({ launch: approved });
    editProfiles({ 'plan-only': { command: [CLAUDE, '--permission-mode', 'acceptEdits'], harness: 'claude', choose: 'person' } });

    await activate();
    signedIn.claude = true;
    await signInGate()!.recheck();
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatchObject({ name, command: CLAUDE });
    expect(started()[0].args.slice(0, 2)).toEqual(['--permission-mode', 'plan']);
    expect(started()[0].args).not.toContain('acceptEdits');
    expect(row()).toMatchObject({ launch: approved });
  });

  it('a choice that cannot be recorded refuses the start, saying so, and holds nothing', async () => {
    holder.db.exec("CREATE TRIGGER full BEFORE INSERT ON architect BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
    const { started } = startTower({ mainRunning });
    const result = await choose(profile('codex'));
    expect(result.success).toBe(false);
    expect(result.error).toBe(
      `Architect '${name}' was not started: codex is not signed in, and the launch chosen for it could not be recorded `
      + '(disk is full). Nothing is waiting to start; sign in, then start it again.',
    );
    expect(heldNow()).toEqual([]);
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([]);
  });
});

describe('a start held for sign-in: what its row keeps, and for how long', () => {
  it("main moved to another harness: its conversation is given up as it is held, and the start says so then", async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' }, 'conv-main');
    writeClaudeConversation('conv-main');
    const signedIn = { claude: true, codex: false };
    gateWith(signedIn);
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect(result.launchNotices).toEqual([
      "Architect 'main' moves from harness claude to codex: a conversation cannot move between harnesses, so it starts a fresh one; the earlier one is still in claude's own records.",
    ]);
    expect(getArchitectByName(workspace, 'main')!.sessionId).toBeUndefined();
    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()[0].args).not.toContain('conv-main');
  });

  it('main kept on its harness keeps its conversation, and resumes it once signed in', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' }, 'conv-main');
    writeClaudeConversation('conv-main');
    const signedIn = { claude: false };
    gateWith(signedIn);
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('opus') });
    expect(result.launchNotices).toBeUndefined();
    expect(getArchitectByName(workspace, 'main')).toMatchObject({ sessionId: 'conv-main', launch: { profile: 'opus' } });
    signedIn.claude = true;
    await signInGate()!.recheck();
    expect(started()[0].args.slice(0, 4)).toEqual(['--model', 'opus', '--resume', 'conv-main']);
  });

  it('a second choice while held replaces the first; a refused one leaves it', async () => {
    const signedIn = { claude: false, codex: false };
    gateWith(signedIn);
    const { started } = startTower();
    await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect((await launchInstance(workspace, { mainLaunch: profile('missing') })).success).toBe(false);
    expect(getArchitectByName(workspace, 'main')?.launch).toMatchObject({ profile: 'codex' });
    const second = await launchInstance(workspace, { mainLaunch: profile('opus') });
    expect(getArchitectByName(workspace, 'main')?.launch).toMatchObject({ profile: 'opus' });
    // It never ran on codex, so there is no conversation to say it left there.
    expect(second.launchNotices).toBeUndefined();

    signedIn.codex = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([]);
    signedIn.claude = true;
    await signInGate()!.recheck();
    expect(started()).toEqual([expect.objectContaining({ name: 'main', command: CLAUDE })]);
  });

  it('an ordinary start held for sign-in records nothing: nothing was chosen', async () => {
    gateWith({ claude: false });
    startTower();
    expect((await launchInstance(workspace)).held).toHaveLength(1);
    expect(getArchitectByName(workspace, 'main')).toBeNull();
  });

  it('a workspace start still prunes a dead sibling: one with a record that has run, one with none, one imported', async () => {
    const opus: LaunchRecord = { profile: 'opus', command: [CLAUDE, '--model', 'opus'], harness: 'claude' };
    const base = { cmd: 'claude', startedAt: new Date().toISOString() };
    // Neither a terminal session nor a conversation that exists, which is what #1150 calls dead.
    setArchitectByName(workspace, 'had-terminal', { ...base, name: 'had-terminal', launch: opus, terminalId: 'term-gone' });
    setArchitectByName(workspace, 'had-conversation', { ...base, name: 'had-conversation', launch: opus, sessionId: 'conv-gone' });
    setArchitectByName(workspace, 'no-record', { ...base, name: 'no-record' });
    setArchitectByName(workspace, 'imported', { ...base, name: 'imported', launch: opus });
    holder.db.prepare("UPDATE architect SET imported_from = ? WHERE id = 'imported'").run(
      JSON.stringify({ towerId: null, towerSlug: null, hostname: 'other.example.invalid', exportedAt: '2026-12-10T00:00:00.000Z' }),
    );
    setArchitectByName(workspace, 'held', { ...base, name: 'held', launch: opus });
    const { started } = startTower({ mainRunning: true });
    await launchInstance(workspace);
    expect(started().map((s) => s.name)).toEqual(['held']);
    const names = holder.db.prepare('SELECT id FROM architect ORDER BY id').all().map((r) => (r as { id: string }).id);
    expect(names).toEqual(['held']);
  });

  it('reads as held while it is, as not started after a Tower restart, and as neither once it runs', async () => {
    const signedIn = { claude: false, codex: false };
    gateWith(signedIn);
    const { entry } = startTower({ mainRunning: true });
    const listed = (e = entry) => architectsNotStarted(workspace, (name) => e.architects.has(name));
    await addArchitect(workspace, 'review', profile('codex'));
    await addArchitect(workspace, 'design', oneOff([CLAUDE, '--x'], 'claude', true));
    await addArchitect(workspace, 'plain', { choice: { kind: 'default' }, approved: false });
    // Held with nothing chosen: there is no record to say anything of.
    await addArchitect(workspace, 'unchosen');
    expect(listed()).toEqual([
      { name: 'review', words: 'held until codex is signed in, on profile codex' },
      { name: 'design', words: 'held until claude is signed in, on a one-off command' },
      { name: 'plain', words: 'held until claude is signed in, on the workspace default' },
    ]);

    const restarted = restartTower({ claude: false, codex: true }, { mainRunning: true });
    expect(listed(restarted.entry).find((a) => a.name === 'review')).toEqual(
      { name: 'review', words: 'not started yet, on profile codex: run `afx workspace start`' },
    );
    await addArchitect(workspace, 'review');
    expect(listed(restarted.entry).map((a) => a.name)).toEqual(['design', 'plain']);
  });

  it('an architect on record that has started, or whose record cannot be read, is not listed as waiting to start', () => {
    const codex: LaunchRecord = { profile: 'codex', command: [CODEX], harness: 'codex' };
    const base = { cmd: 'codex', startedAt: new Date().toISOString() };
    setArchitectByName(workspace, 'ran', { ...base, name: 'ran', launch: codex, terminalId: 'term-gone' });
    setArchitectByName(workspace, 'no-record', { ...base, name: 'no-record' });
    setArchitectByName(workspace, 'broken', { ...base, name: 'broken', launch: codex });
    holder.db.prepare("UPDATE architect SET command = 'not json' WHERE id = 'broken'").run();
    expect(architectsNotStarted(workspace, () => false)).toEqual([]);
    holder.db.exec('DROP TABLE architect');
    expect(architectsNotStarted(workspace, () => false)).toEqual([]);
  });

  it('remove-architect takes a held sibling off, its row and its start', async () => {
    const signedIn = { claude: true, codex: false };
    gateWith(signedIn);
    const { started } = startTower({ mainRunning: true });
    await addArchitect(workspace, 'review', profile('codex'));
    expect(await removeArchitect(workspace, 'review')).toEqual({ success: true });
    expect(getArchitectByName(workspace, 'review')).toBeNull();
    signedIn.codex = true;
    await signInGate()!.recheck();
    await launchInstance(workspace);
    expect(started()).toEqual([]);
  });

  it('remove-architect takes it off with the workspace stopped too; a sibling that has run still needs it running', async () => {
    gateWith({ claude: true, codex: false });
    startTower({ mainRunning: true });
    await addArchitect(workspace, 'review', profile('codex'));
    setArchitectByName(workspace, 'ran', { name: 'ran', cmd: 'codex', startedAt: new Date().toISOString(), terminalId: 'term-gone', launch: { profile: 'codex', command: [CODEX], harness: 'codex' } });
    restartTower({ claude: true, codex: false }, {});
    expect(await removeArchitect(workspace, 'review')).toEqual({ success: true });
    expect(getArchitectByName(workspace, 'review')).toBeNull();
    expect((await removeArchitect(workspace, 'ran')).error).toMatch(/is not running/);
    expect(getArchitectByName(workspace, 'ran')).not.toBeNull();
  });
});

describe("main's record: a running main is refused, a stopped one is replaced", () => {
  let OPUS: LaunchRecord;
  beforeEach(() => { OPUS = { profile: 'opus', command: [CLAUDE, '--model', 'opus'], harness: 'claude' }; });

  it('workspace start --profile while main runs refuses, saying so; its record is unchanged', async () => {
    recordArchitect('main', OPUS);
    const { createSession } = startTower({ mainRunning: true });
    const result = await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Architect 'main' is running.*`afx workspace stop`, then `afx workspace start --profile <name>`/s);
    expect(createSession).not.toHaveBeenCalled();
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual(OPUS);
  });

  it('after a stop, workspace start --profile replaces the surviving record; on the same harness it resumes the conversation', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' }, 'conv-main');
    writeClaudeConversation('conv-main');
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('opus') });
    expect(result.success).toBe(true);
    expect(result.launchNotices).toBeUndefined();
    expect(started()[0].command).toBe(CLAUDE);
    expect(started()[0].args.slice(0, 4)).toEqual(['--model', 'opus', '--resume', 'conv-main']);
    expect(getArchitectByName(workspace, 'main')).toMatchObject({
      sessionId: 'conv-main',
      launch: { profile: 'opus', command: [CLAUDE, '--model', 'opus'], harness: 'claude' },
    });
  });

  it('a choice on another harness starts a fresh conversation, clears the stored one, and says so', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' }, 'conv-main');
    writeClaudeConversation('conv-main');
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect(result.success).toBe(true);
    expect(started()[0].command).toBe(CODEX);
    expect(started()[0].args).not.toContain('conv-main');
    const row = getArchitectByName(workspace, 'main');
    expect(row?.sessionId).not.toBe('conv-main');
    expect(row?.launch).toEqual({ profile: 'codex', command: [CODEX], harness: 'codex' });
    expect(result.launchNotices).toEqual([
      "Architect 'main' moves from harness claude to codex: a conversation cannot move between harnesses, so it starts a fresh one; the earlier one is still in claude's own records.",
    ]);
  });

  it('the stored id is never offered to the new harness, even where that harness would accept it', async () => {
    // The row last ran codex under this id; a Claude conversation of the same id exists, so only
    // the harness change keeps Claude from resuming a conversation that was never its own.
    recordArchitect('main', { profile: 'codex', command: [CODEX], harness: 'codex' }, 'conv-main');
    writeClaudeConversation('conv-main');
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('opus') });
    expect(result.success).toBe(true);
    expect(started()[0].args).not.toContain('conv-main');
    expect(started()[0].args).toContain('--session-id');
    expect(getArchitectByName(workspace, 'main')?.sessionId).not.toBe('conv-main');
    expect(result.launchNotices).toEqual([expect.stringMatching(/moves from harness codex to claude/)]);
  });

  it('a sibling added again on another harness says so too, and does not resume', async () => {
    recordArchitect('review', { profile: 'codex', command: [CODEX], harness: 'codex' }, 'conv-review');
    writeClaudeConversation('conv-review');
    const { started } = startTower({ mainRunning: true });
    const result = await addArchitect(workspace, 'review', profile('opus'));
    expect(result.success).toBe(true);
    expect(result.launchNotice).toMatch(/Architect 'review' moves from harness codex to claude/);
    expect(started()[0].args).not.toContain('conv-review');
    expect(getArchitectByName(workspace, 'review')?.sessionId).not.toBe('conv-review');
  });

  it('a choice replaces an unreadable record, which is the remedy its refusal names', async () => {
    recordArchitect('main', OPUS, 'conv-main');
    holder.db.prepare("UPDATE architect SET command = 'not json' WHERE id = 'main'").run();
    const { started } = startTower();
    const result = await launchInstance(workspace, { mainLaunch: profile('codex') });
    expect(result.success).toBe(true);
    expect(started()[0].command).toBe(CODEX);
    expect(result.launchNotices).toEqual([expect.stringMatching(/earlier launch record could not be read, so it starts a fresh conversation on harness codex/)]);
    expect(getArchitectByName(workspace, 'main')?.launch).toEqual({ profile: 'codex', command: [CODEX], harness: 'codex' });
  });

  it("main started from a record that is not the current default says so, with the command that switches it", async () => {
    recordArchitect('main', OPUS);
    startTower();
    const result = await launchInstance(workspace);
    expect(result.success).toBe(true);
    expect(result.launchNotices).toEqual([
      "Architect 'main' runs opus · claude (claude), which is not the workspace default (default · claude (claude)). " +
      'To switch it: `afx workspace stop`, then `afx workspace start --profile default`.',
    ]);
  });

  it('no line when main runs the current default, or when the default it was recorded on is still the default', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' });
    startTower();
    expect((await launchInstance(workspace)).launchNotices).toBeUndefined();
  });

  it('a default record the config has since moved away from says so too', async () => {
    recordArchitect('main', { profile: 'default', command: 'claude', harness: 'claude' });
    writeConfig({ ...profilesConfig(), shell: { architect: 'codex', architectHarness: 'codex' } });
    startTower();
    const result = await launchInstance(workspace);
    expect(result.launchNotices).toEqual([expect.stringMatching(/runs default · claude \(claude\), which is not the workspace default \(default · codex \(codex\)\)/)]);
  });
});
