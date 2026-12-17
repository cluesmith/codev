/**
 * Issue #2417: every Codex launch by Codev carries `-c check_for_update_on_startup=false`, so a
 * Codex started with no prompt does not stop at its update question, but only where the Codex
 * being launched takes the key, and never when the command already sets it.
 *
 * The Codex here is a stand-in program, run for real by the probe (`-c
 * check_for_update_on_startup=false features list`): one that takes the key, one that refuses it,
 * one that hangs past the deadline, and one that is not installed. No real Codex is launched.
 * Each launch path is built as its caller builds it: an architect's start, its clean-exit rerun
 * and the restart re-baked at a reconnect (from `architectLaunchFor`); a builder's launch script
 * and its relaunch loop, on a profile, a one-off or the default command; and the Machine
 * Manager's start, clean-exit rerun and reconnect.
 *
 * Part two of the issue: no shipped skill or command doc tells an architect to send `/arch-init`,
 * which Codex leaves unsent in its box; each gives the plain-words line instead.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { writeNodeScript } from '../../__tests__/helpers/warm-executables.js';
import { npmCmdShim } from '../../__tests__/helpers/npm-cmd-shim.js';
import { runTestResets } from '../../lib/test-env.js';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  rolePath: '',
  skeleton: '',
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});
vi.mock('../utils/roles.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/roles.js')>();
  return { ...actual, findMachineManagerRolePath: () => ({ path: holder.rolePath, source: 'bundled' as const }) };
});
vi.mock('../../lib/skeleton.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/skeleton.js')>();
  return { ...actual, getSkeletonDir: () => holder.skeleton };
});
const createTerminal = vi.fn().mockResolvedValue({ id: 'term-2417' });
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return { ...actual, getTowerClient: () => ({ createTerminal }) };
});

const { codexTakesUpdateCheckKey, NO_ANSWER_PAUSE_MS, probeCodexInThisTest, probeWordsOf } = await import('../utils/codex-update-check.js');
const { CODEX_HARNESS, harnessLaunchArgs } = await import('../utils/harness.js');
const { logger } = await import('../utils/logger.js');
const { architectLaunchFor } = await import('../servers/architect-launch.js');
const { buildArchitectFreshLaunch, buildArchitectReconnectRestartOptions, resolveArchitectLaunch } = await import('../servers/tower-utils.js');
const { buildWorktreeLaunchScript, startBuilderSession } = await import('../commands/spawn-worktree.js');
const { builderLaunchOf } = await import('../utils/builder-launch-record.js');
const { buildMachineManagerRestartOptions, resolveMachineManagerLaunch, splitCommand } = await import('../servers/machine-manager.js');
const { MACHINE_MANAGER_SKILLS } = await import('../servers/machine-manager.js');
const { SKILL_PROVIDERS } = await import('../../lib/scaffold.js');
const { skillRelDir } = await import('../../lib/skill-refresh.js');
const { workspaceKey } = await import('../utils/workspace-path.js');
const { setArchitectByName } = await import('../state.js');
type LaunchRecord = import('../utils/launch-profiles.js').LaunchRecord;
type MachineManagerShell = import('../utils/config.js').MachineManagerShell;
type Config = import('../types.js').Config;

const KEY = ['-c', 'check_for_update_on_startup=false'];
const KEY_TEXT = KEY.join(' ');

type Behaviour = 'takes' | 'refuses' | 'hangs';

let root: string;
let workspace: string;
const savedEnv: Record<string, string | undefined> = {};
const log = vi.fn();

/**
 * A stand-in `codex` in its own folder, run by the probe for real: it writes each run's arguments
 * to `runs.log` beside it, then takes the key (exit 0 only for exactly the probe's words), refuses
 * it (exit 1, as a refused `-c` key does), or hangs past the probe's deadline, ignoring SIGTERM. With `wrapper`, it
 * is a script named `start-agent` that starts that Codex only when its first word is `codex` (Issue
 * #2083's `./start-agent.sh codex`), and else exits 2. Returns the program as a command names it
 * (on Windows the npm `.cmd` shim npm writes is found for it).
 */
function makeCodex(name: string, behaviour: Behaviour, opts: { wrapper?: boolean } = {}): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const base = opts.wrapper ? 'start-agent' : 'codex';
  const program = path.join(dir, base);
  const source = [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    `fs.appendFileSync(${JSON.stringify(path.join(dir, 'runs.log'))}, JSON.stringify(args) + '\\n');`,
    `const behaviour = ${JSON.stringify(behaviour)};`,
    `if (${JSON.stringify(Boolean(opts.wrapper))} && args.shift() !== 'codex') process.exit(2);`,
    // A hang that ignores SIGTERM, as a stuck wrapper might: only SIGKILL ends it before 10 s.
    "if (behaviour === 'hangs') { process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 10000); }",
    "else if (behaviour === 'refuses') { process.stderr.write('Error: unknown configuration key\\n'); process.exit(1); }",
    `else process.exit(args.join(' ') === ${JSON.stringify(`${KEY_TEXT} features list`)} ? 0 : 2);`,
    '',
  ].join('\n');
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(dir, `${base}.cjs`), source);
    fs.writeFileSync(path.join(dir, `${base}.cmd`), npmCmdShim(`${base}.cjs`));
  } else {
    writeNodeScript(program, source);
  }
  return program;
}

/** Every run of the stand-in at `program`, oldest first. */
function runsOf(program: string): string[][] {
  const file = path.join(path.dirname(program), 'runs.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
}

function writeConfig(config: Record<string, unknown>, ws: string = workspace): void {
  fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify(config));
}

/** An architect row recording `launch`, as a start leaves it. */
function recordArchitect(name: string, launch: LaunchRecord): void {
  setArchitectByName(workspace, name, { name, cmd: 'recorded', startedAt: new Date().toISOString(), launch });
}

/** How many times `KEY` appears, as adjacent words, in `args`. */
function keyCount(args: readonly string[]): number {
  let count = 0;
  for (let i = 0; i + 1 < args.length; i++) if (args[i] === KEY[0] && args[i + 1] === KEY[1]) count++;
  return count;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2417-'));
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const dir = path.join(root, 'ws');
  fs.mkdirSync(path.join(dir, 'codev'), { recursive: true });
  workspace = workspaceKey(fs.realpathSync(dir));
  for (const key of ['HOME', 'USERPROFILE', 'TOWER_ARCHITECT_CMD', 'CODEV_SKIP_RESUME']) savedEnv[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.TOWER_ARCHITECT_CMD;
  delete process.env.CODEV_SKIP_RESUME;
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`);
  holder.rolePath = path.join(root, 'machine-manager.md');
  fs.writeFileSync(holder.rolePath, 'THE MACHINE MANAGER ROLE');
  holder.skeleton = path.join(root, 'skeleton');
  for (const provider of SKILL_PROVIDERS) {
    for (const name of MACHINE_MANAGER_SKILLS) {
      const skill = path.join(holder.skeleton, skillRelDir(provider, name));
      fs.mkdirSync(skill, { recursive: true });
      fs.writeFileSync(path.join(skill, 'SKILL.md'), `${provider} ${name}`);
    }
  }
  log.mockClear();
  createTerminal.mockClear();
  probeCodexInThisTest();
});

afterEach(() => {
  holder.db.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the probe: whether this Codex takes the key', () => {
  it('a Codex that takes it says yes, and is asked once in a process', () => {
    const codex = makeCodex('takes', 'takes');
    expect(codexTakesUpdateCheckKey([codex])).toBe(true);
    expect(codexTakesUpdateCheckKey([codex])).toBe(true);
    expect(runsOf(codex)).toEqual([[...KEY, 'features', 'list']]);
  });

  it('a Codex that refuses it says no, one line says so, and that answer is kept too', () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const codex = makeCodex('refuses', 'refuses');
    expect(codexTakesUpdateCheckKey([codex])).toBe(false);
    expect(codexTakesUpdateCheckKey([codex])).toBe(false);
    expect(runsOf(codex)).toHaveLength(1);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/exited 1 on its update-check probe \(-c check_for_update_on_startup=false features list\)/));
    expect(info.mock.calls.filter(([line]) => String(line).includes(codex))).toHaveLength(1);
    info.mockRestore();
  });

  describe('a probe that gets no answer (on a fake clock: only Date is faked, the stand-in runs for real)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-16T21:00:00Z'));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('past its deadline: no key, one line says so; launches in the pause are not probed; the first after it asks again', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      probeCodexInThisTest({ timeoutMs: 300 });
      const codex = makeCodex('slow', 'hangs');
      const started = performance.now();
      expect(codexTakesUpdateCheckKey([codex])).toBe(false);
      // Killed at the deadline although it ignores SIGTERM: far sooner than its own 10 s.
      expect(performance.now() - started).toBeLessThan(5000);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/did not answer \(no answer in 300 ms\).*for 60 s, and the next one after that asks again/));

      // The machine is less loaded now, and this Codex would answer in time.
      probeCodexInThisTest();
      makeCodex('slow', 'takes');
      const runsBefore = runsOf(codex).length;
      // Within the pause: no key, as before this issue, and Codex is not asked.
      vi.setSystemTime(Date.now() + NO_ANSWER_PAUSE_MS - 1000);
      expect(codexTakesUpdateCheckKey([codex])).toBe(false);
      expect(runsOf(codex)).toHaveLength(runsBefore);
      // After it: asked again, and the yes is kept, which it could not be if the no-answer had been
      // kept as a refusal.
      vi.setSystemTime(Date.now() + 2000);
      expect(codexTakesUpdateCheckKey([codex])).toBe(true);
      expect(runsOf(codex)).toEqual([...runsOf(codex).slice(0, runsBefore), [...KEY, 'features', 'list']]);
      vi.setSystemTime(Date.now() + 10 * NO_ANSWER_PAUSE_MS);
      expect(codexTakesUpdateCheckKey([codex])).toBe(true);
      expect(runsOf(codex)).toHaveLength(runsBefore + 1);
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
    });

    it('a program that cannot start: no key, not asked again in the pause, asked again after it', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const missing = path.join(root, 'not-installed', 'codex');
      expect(codexTakesUpdateCheckKey([missing])).toBe(false);
      expect(codexTakesUpdateCheckKey([missing])).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + NO_ANSWER_PAUSE_MS + 1);
      expect(codexTakesUpdateCheckKey([missing])).toBe(false);
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });

    it('the pause is per command: another Codex is still asked', () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      probeCodexInThisTest({ timeoutMs: 300 });
      expect(codexTakesUpdateCheckKey([makeCodex('slow', 'hangs')])).toBe(false);
      probeCodexInThisTest();
      expect(codexTakesUpdateCheckKey([makeCodex('other', 'takes')])).toBe(true);
      warn.mockRestore();
    });
  });

  it('a shell line that sets variables first gets no key and probes nothing: a probe without them might ask another Codex', () => {
    const codex = makeCodex('takes', 'takes');
    expect(harnessLaunchArgs(CODEX_HARNESS, `PATH=/elsewhere:$PATH ${codex} --yolo`, root)).toEqual([]);
    expect(runsOf(codex)).toEqual([]);
    expect(harnessLaunchArgs(CODEX_HARNESS, `${codex} --yolo`, root)).toEqual(KEY);
  });

  it('a relative program with no folder to resolve it in is no, unprobed', () => {
    expect(codexTakesUpdateCheckKey(['./start-agent', 'codex'])).toBe(false);
  });

  it('Codex itself is probed alone; a wrapper with the words that start Codex, up to its first option', () => {
    expect(probeWordsOf(['/opt/bin/codex', '--model', 'm1'])).toEqual(['/opt/bin/codex']);
    expect(probeWordsOf(['C:\\tools\\codex.cmd', 'resume'])).toEqual(['C:\\tools\\codex.cmd']);
    expect(probeWordsOf(['./start-agent.sh', 'codex', '--yolo'])).toEqual(['./start-agent.sh', 'codex']);
    expect(probeWordsOf(['node', '/opt/codex.js', '-m', 'x'])).toEqual(['node', '/opt/codex.js']);
  });

  it('under a test runner, a test that has not asked probes nothing', () => {
    runTestResets();
    const codex = makeCodex('takes', 'takes');
    expect(codexTakesUpdateCheckKey([codex])).toBe(false);
    expect(runsOf(codex)).toEqual([]);
  });
});

describe('an architect (architectLaunchFor: every start, rerun and restart)', () => {
  it('a Codex default carries the key on its start, its clean-exit rerun and its reconnect restart', () => {
    const codex = makeCodex('takes', 'takes');
    writeConfig({ shell: { architect: codex, architectHarness: 'codex' } });
    const launch = architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null });
    expect(launch.argv).toEqual([codex, ...KEY]);
    // The record keeps the command as written.
    expect(launch.store?.command).toBe(codex);

    const start = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: launch.argv.slice(1), launch: launch.spec });
    expect(start.args.slice(0, 2)).toEqual(KEY);
    expect(keyCount(start.args)).toBe(1);

    const rerun = buildArchitectFreshLaunch({ workspacePath: workspace, architectName: 'main', baseArgs: launch.argv.slice(1), baseEnv: {}, log, launch: launch.spec }).next();
    expect(rerun && 'args' in rerun ? keyCount(rerun.args) : rerun).toBe(1);

    const restart = buildArchitectReconnectRestartOptions({
      workspacePath: workspace,
      architectName: 'main',
      launch: () => architectLaunchFor(workspace, 'main', { mode: 'relaunch', log, row: null }),
      cleanEnv: {},
      includeFreshLaunch: true,
      log,
    });
    expect(restart?.command).toBe(codex);
    expect(keyCount(restart!.args)).toBe(1);
    // Asked once in the process, however many launches.
    expect(runsOf(codex)).toHaveLength(1);
  });

  it('a caller that reads only the launch spec (a sibling liveness check) probes nothing', () => {
    const codex = makeCodex('takes', 'takes');
    writeConfig({ shell: { architect: codex, architectHarness: 'codex' } });
    const launch = architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null });
    expect(launch.spec.record.harness).toBe('codex');
    expect(runsOf(codex)).toEqual([]);
    expect(launch.argv).toEqual([codex, ...KEY]);
    expect(launch.argv).toEqual([codex, ...KEY]);
    expect(runsOf(codex)).toHaveLength(1);
  });

  it('a recorded profile or one-off on codex carries it', () => {
    const codex = makeCodex('takes', 'takes');
    writeConfig({});
    recordArchitect('design', { profile: 'one-off', command: [codex, '--model', 'm1'], harness: 'codex' });
    const launch = architectLaunchFor(workspace, 'design', { mode: 'start', log });
    expect(launch.argv).toEqual([codex, '--model', 'm1', ...KEY]);
    // Codex itself is probed as the issue gives it, without the command's options.
    expect(runsOf(codex)).toEqual([[...KEY, 'features', 'list']]);
  });

  it('a wrapper that starts Codex (`start-agent codex`, harness named codex) carries it, probed with its `codex` word', () => {
    const wrapper = makeCodex('wrapper', 'takes', { wrapper: true });
    writeConfig({ shell: { architect: `${wrapper} codex`, architectHarness: 'codex' } });
    const launch = architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null });
    expect(launch.argv).toEqual([wrapper, 'codex', ...KEY]);
    expect(runsOf(wrapper)).toEqual([['codex', ...KEY, 'features', 'list']]);
  });

  it('a relative wrapper (`./start-agent codex`) is probed in its own workspace: one there that takes the key gets it, another that refuses does not', () => {
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    const takes = makeCodex('ws', 'takes', { wrapper: true }); // in this test's workspace
    fs.mkdirSync(path.join(root, 'ws2', 'codev'), { recursive: true });
    const other = workspaceKey(fs.realpathSync(path.join(root, 'ws2')));
    const refuses = makeCodex('ws2', 'refuses', { wrapper: true });
    for (const ws of [workspace, other]) writeConfig({ shell: { architect: './start-agent codex', architectHarness: 'codex' } }, ws);
    expect(architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null }).argv).toEqual(['./start-agent', 'codex', ...KEY]);
    expect(architectLaunchFor(other, 'main', { mode: 'start', log, row: null }).argv).toEqual(['./start-agent', 'codex']);
    expect(runsOf(takes)).toEqual([['codex', ...KEY, 'features', 'list']]);
    expect(runsOf(refuses)).toEqual([['codex', ...KEY, 'features', 'list']]);
    vi.mocked(logger.info).mockRestore();
  });

  it('a command that already sets the key, either way, keeps its own and Codex is not asked', () => {
    const codex = makeCodex('takes', 'takes');
    writeConfig({});
    recordArchitect('design', { profile: 'fast', command: [codex, '-c', 'check_for_update_on_startup=true'], harness: 'codex' });
    const launch = architectLaunchFor(workspace, 'design', { mode: 'start', log });
    expect(launch.argv).toEqual([codex, '-c', 'check_for_update_on_startup=true']);
    expect(runsOf(codex)).toEqual([]);
  });

  it('a Codex that refuses the key, or does not answer in time, starts exactly as before', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    for (const behaviour of ['refuses', 'hangs'] as const) {
      probeCodexInThisTest({ timeoutMs: 300 });
      const codex = makeCodex(behaviour, behaviour);
      writeConfig({ shell: { architect: codex, architectHarness: 'codex' } });
      expect(architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null }).argv).toEqual([codex]);
    }
    warn.mockRestore();
  });

  it('another harness is never given it', () => {
    const codex = makeCodex('takes', 'takes');
    writeConfig({ shell: { architect: codex, architectHarness: 'claude' } });
    expect(architectLaunchFor(workspace, 'main', { mode: 'start', log, row: null }).argv).toEqual([codex]);
    expect(runsOf(codex)).toEqual([]);
  });
});

describe("a builder's launch script and its relaunch loop", () => {
  const worktree = () => path.join(root, 'worktree');

  /** The lines of `script` that run the program at `codex`. */
  const launchLines = (script: string, codex: string) => script.split('\n').filter((line) => line.includes(codex));

  it('a one-off on codex: the script runs Codex with the key on every pass of its loop', () => {
    const codex = makeCodex('takes', 'takes');
    fs.mkdirSync(worktree());
    const launch = builderLaunchOf({ profile: 'one-off', command: [codex, '--model', 'm1'], harness: 'codex' }, CODEX_HARNESS);
    const script = buildWorktreeLaunchScript(worktree(), launch.scriptCommand, { content: 'ROLE', source: 'test' }, workspace, launch);
    const lines = launchLines(script, codex);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain(`--model m1 ${KEY_TEXT} `);
    // The loop reruns that same line on every exit.
    expect(script).toMatch(/while true; do\n {2}\S/);
  });

  it('the default command (a shell line) carries it, at a spawn too', async () => {
    const codex = makeCodex('takes', 'takes');
    fs.mkdirSync(worktree());
    const launch = builderLaunchOf({ profile: 'default', command: `${codex} --yolo`, harness: 'codex' }, CODEX_HARNESS);
    const config = { workspaceRoot: workspace } as Config;
    await startBuilderSession(config, 'builder-x', worktree(), launch.scriptCommand, 'THE MISSION', 'ROLE', 'test', undefined, undefined, launch);
    const script = fs.readFileSync(path.join(worktree(), '.builder-start.sh'), 'utf-8');
    const lines = launchLines(script, codex);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain(`--yolo ${KEY_TEXT} `);
    expect(createTerminal).toHaveBeenCalledOnce();
  });

  it('a relative wrapper shell line (`./start-agent codex --yolo`) is probed in the worktree, with its `codex` word, and carries it', () => {
    const wrapper = makeCodex('worktree', 'takes', { wrapper: true }); // the worktree's own wrapper
    const launch = builderLaunchOf({ profile: 'default', command: './start-agent codex --yolo', harness: 'codex' }, CODEX_HARNESS);
    const script = buildWorktreeLaunchScript(worktree(), launch.scriptCommand, null, workspace, launch);
    const lines = launchLines(script, './start-agent');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain(`./start-agent codex --yolo ${KEY_TEXT}`);
    expect(runsOf(wrapper)).toEqual([['codex', ...KEY, 'features', 'list']]);
  });

  it('a profile that sets the key keeps its own; a Codex that refuses it gets the script it had before', () => {
    const own = makeCodex('own', 'takes');
    fs.mkdirSync(worktree());
    const ownLaunch = builderLaunchOf({ profile: 'p', command: [own, '-c', 'check_for_update_on_startup=true'], harness: 'codex' }, CODEX_HARNESS);
    const ownScript = buildWorktreeLaunchScript(worktree(), ownLaunch.scriptCommand, null, workspace, ownLaunch);
    expect(ownScript).not.toContain('check_for_update_on_startup=false');
    expect(runsOf(own)).toEqual([]);

    const refuses = makeCodex('refuses', 'refuses');
    const launch = builderLaunchOf({ profile: 'one-off', command: [refuses], harness: 'codex' }, CODEX_HARNESS);
    const withProbe = buildWorktreeLaunchScript(worktree(), launch.scriptCommand, null, workspace, launch);
    runTestResets(); // no probe: the script as it was before this issue
    const before = buildWorktreeLaunchScript(worktree(), launch.scriptCommand, null, workspace, launch);
    expect(withProbe).toBe(before);
    expect(runsOf(refuses)).toHaveLength(1);
  });
});

describe("the Machine Manager's launch", () => {
  const shellFor = (command: string): MachineManagerShell => ({ command, harness: CODEX_HARNESS, harnessName: 'codex', identifiedHarness: 'codex' });

  it('its start, its clean-exit rerun and its reconnect restart carry the key', () => {
    const codex = makeCodex('takes', 'takes');
    const home = path.join(root, 'mm-home');
    fs.mkdirSync(home);
    const shell = shellFor(`${codex} --model m1`);
    const role = { content: 'ROLE', file: path.join(home, 'role.md') };
    const start = resolveMachineManagerLaunch({ shell, home, role, storedSessionId: null });
    expect(splitCommand(shell.command).command).toBe(codex);
    expect(start.args.slice(0, 4)).toEqual(['--model', 'm1', ...KEY]);
    expect(keyCount(start.args)).toBe(1);

    const restart = buildMachineManagerRestartOptions({ shell, home, towerPort: undefined, includeFreshLaunch: true, log });
    expect(keyCount(restart.args)).toBe(1);
    const rerun = restart.freshLaunch!.next();
    expect(rerun && 'args' in rerun ? keyCount(rerun.args) : rerun).toBe(1);
  });

  it('a relative wrapper is probed in its home', () => {
    const home = path.join(root, 'mm-home');
    const wrapper = makeCodex('mm-home', 'takes', { wrapper: true });
    const start = resolveMachineManagerLaunch({ shell: shellFor('./start-agent codex'), home, role: { content: 'ROLE', file: path.join(home, 'role.md') }, storedSessionId: null });
    expect(start.args.slice(0, 3)).toEqual(['codex', ...KEY]);
    expect(runsOf(wrapper)).toEqual([['codex', ...KEY, 'features', 'list']]);
  });

  it('a Codex that refuses the key starts as before', () => {
    const codex = makeCodex('refuses', 'refuses');
    const home = path.join(root, 'mm-home');
    fs.mkdirSync(home);
    const start = resolveMachineManagerLaunch({ shell: shellFor(codex), home, role: { content: 'ROLE', file: path.join(home, 'role.md') }, storedSessionId: null });
    expect(keyCount(start.args)).toBe(0);
  });
});

describe('part two: the re-init line a Codex architect acts on', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../../..');
  const LINE = 'You are architect <name> in this workspace. Use your arch-init skill with the name <name>: read codev/state/<name>.md and follow it.';
  const copies = (skill: string) => ['', 'codev-skeleton/'].flatMap((tree) => ['.claude', '.codex'].map((h) => path.join(repoRoot, `${tree}${h}/skills/${skill}/SKILL.md`)));
  const docs = ['codev/resources/commands/agent-farm.md', 'codev-skeleton/resources/commands/agent-farm.md'].map((p) => path.join(repoRoot, p));
  const read = (file: string) => fs.readFileSync(file, 'utf-8');
  /** A command line, a code-block line, that sends `/arch-init`. */
  const SENDS_SLASH_INIT = /afx send[^\n]*['"]\/arch-init/;

  it('no skill copy or command doc, in either tree, sends `/arch-init`', () => {
    for (const file of [...copies('afx'), ...copies('arch-save'), ...copies('arch-init'), ...docs]) {
      expect(read(file), file).not.toMatch(SENDS_SLASH_INIT);
    }
  });

  it("the afx skill's recreation and arch-save's scheduled and by-hand re-init send the plain words", () => {
    for (const file of copies('afx')) expect(read(file), file).toContain(`afx send architect:<name> '${LINE}'`);
    for (const file of copies('arch-save')) {
      expect(read(file), file).toContain(`afx send architect:<name> --delay 15 --raw '${LINE}'`);
      expect(read(file), file).toContain(`afx send architect:<name> --raw '${LINE}'`);
    }
    for (const file of copies('arch-init')) expect(read(file), file).toContain(LINE);
  });
});
