/**
 * Spec 2178 (R2–R5), on a scratch Tower: an architect or a builder started on a profile keeps it.
 *
 * The workspace defines a profile on a custom harness, `agy`, whose program is the agy stand-in
 * (`helpers/agent-stand-in.mjs`, named by absolute path) and whose `harness.agy` block gives it test
 * `roleArgs`. `main` runs the existing architect stub (`TOWER_ARCHITECT_CMD`). Tower and the CLI get
 * the guarded `PATH` (stand-ins, Node, `/usr/bin:/bin`), and the file fails at once unless every
 * lookup of agy, codex and claude through it lands on a stand-in: no real agent program is run, and
 * no model is ever chosen in one.
 *
 * - `afx workspace add-architect --name design --profile agy` launches the stand-in with the block's
 *   role arguments and no Claude flag, and an `afx send` to it is delivered.
 * - A program and harness that identify different harnesses (agy on claude) are refused (R4g).
 * - With the profile gone from config, each of these brings `design` back as the stand-in agy with
 *   its role arguments: a crash, a clean exit, a Tower restart (then a crash), and a workspace stop
 *   and start (the session-less sibling is kept and recreated).
 * - With the `harness.agy` block gone too, a new add on the profile is refused (R4d), and a clean
 *   exit's rerun stops rather than running another harness.
 *
 * Builders (Phase 5), in a workspace with one commit, a spec for issue 7 and a forge whose
 * `issue-view` is a local script:
 * - `afx spawn 7 --protocol spir --profile codex` probes the stand-in codex once in the builder's
 *   worktree (`-c check_for_update_on_startup=false features list`, issue #2417; the stand-in says
 *   yes), then runs it (by absolute path) there with the profile's words, that key and codex's role
 *   flag, and records the command as written. The probe is not counted as one of the builder's runs.
 * - After a Tower restart its process is still that stand-in, neither started nor probed again.
 * - With the profile gone and the default pointing at the stand-in claude, a workspace stop and
 *   start and `afx spawn 7 --resume` run the recorded codex again, never claude.
 *
 * The done-when composite (Phase 6, R7): with the config written once beforehand, one command line
 * each starts a builder on the default (the stand-in claude), a builder on `codex` and an architect on
 * `agy`; after a Tower restart each still runs the same process with the same command line, and
 * `afx status --json` labels all three.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { assertGuardedPath, installAgentStandIns, type AgentStandIns, type StandInRun } from './helpers/agent-stand-in.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const ARCHITECT_STUB = path.join(HERE, 'helpers', 'architect-stub.mjs');
const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '--role-file "${ROLE_FILE}"' };
/** The builder of issue 7, as `afx spawn 7 --protocol spir` names its worktree. */
const BUILDER_DIR = 'spir-7';
/** Flags Tower hands a Claude architect; none may reach agy. */
const CLAUDE_FLAGS = ['--session-id', '--resume', '--append-system-prompt', '--dangerously-skip-permissions'];
/** A clean exit within this long of a launch counts as a failed launch (FAST_CLEAN_EXIT_MS). */
const PAST_FAST_EXIT_MS = 2_500;
/** SessionManager's delay before it relaunches an exited session. */
const RESTART_DELAY_MS = 2_000;
/** The words that turn off Codex's update question, which a codex launch carries when its probe says yes (#2417). */
const UPDATE_CHECK_OFF = ['-c', 'check_for_update_on_startup=false'];
/** Codev's update-check probe of a program named codex: the program alone, the key, `features list`. */
const PROBE_ARGV = [...UPDATE_CHECK_OFF, 'features', 'list'];

interface CliResult {
  code: number;
  output: string;
  /** Standard output alone, for `--json`. */
  stdout: string;
}

describe.skipIf(process.platform === 'win32')('Spec 2178 — an architect on a custom-harness profile, on a scratch Tower', () => {
  let tower: TestTower;
  let standIns: AgentStandIns;
  let workspace: string;
  let agyProfile: Record<string, unknown>;
  /** The forge setting every config in this file carries: `issue-view` answers from a local script. */
  let forge: Record<string, string>;

  function writeConfig(config: Record<string, unknown>): void {
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ forge, ...config }));
  }

  /** The built `afx` in the workspace, against this Tower only, on the guarded PATH. */
  function afx(...args: string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd: workspace,
        env: {
          PATH: standIns.path,
          HOME: tower.home,
          TMPDIR: os.tmpdir(),
          NODE_ENV: 'test',
          AF_TEST_DB: `test-${tower.port}.db`,
          CODEV_AGENT_FARM_DIR: tower.agentFarmDir,
          CODEV_TOWER_PORT: String(tower.port),
          FORCE_COLOR: '0',
        },
        timeout: 90_000,
      }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        resolve({ code, output: `${stdout}${stderr}`, stdout });
      });
    });
  }

  const workspaceStatus = () => tower.json<TowerWorkspaceStatus>(`/api/workspaces/${encodeWorkspacePath(workspace)}/status`);
  const architectNames = async () => (await workspaceStatus()).terminals.filter((t) => t.type === 'architect').map((t) => t.architectName);
  const architectRow = (name: string) =>
    tower.query<{ profile: string | null; harness: string | null; command: string | null }>(
      'SELECT profile, harness, command FROM architect WHERE workspace_path = ? AND id = ?', workspace, name,
    )[0] ?? null;

  /** `design`'s interactive launches so far (not a version or subcommand check). */
  const designRuns = (): StandInRun[] => standIns.runs().filter((r) => r.architect === 'design' && r.argv[0] !== '--version');

  /** The launch `design` should have every time: the profile's words, then the block's role arguments. */
  const expectedArgv = () => ['--model', 'm1', '--role-file', path.join(workspace, '.architect-role.md')];

  /** Wait for `design`'s launch number `n` (1-based), and check it ran the stand-in agy as recorded. */
  async function expectDesignLaunch(n: number, what: string): Promise<StandInRun> {
    await tower.waitUntil(() => designRuns().length >= n, 30_000, what);
    const run = designRuns()[n - 1];
    expect(run.name).toBe('agy');
    expect(run.argv).toEqual(expectedArgv());
    for (const flag of CLAUDE_FLAGS) expect(run.argv).not.toContain(flag);
    return run;
  }

  /** `design`'s stand-in processes alive now: one while it runs, none once it is stopped. */
  const liveDesigns = (): StandInRun[] => designRuns().filter((r) => isAlive(r.pid));

  /** Have the running `design` exit, once it is past the fast-exit window, and wait for it to be gone. */
  async function exitDesign(word: '/crash' | '/exit-clean'): Promise<void> {
    const live = liveDesigns();
    expect(live.map((r) => r.pid), 'exactly one design runs before it is told to exit').toHaveLength(1);
    const current = live[0];
    await new Promise((r) => setTimeout(r, PAST_FAST_EXIT_MS));
    standIns.command('design', word);
    await tower.waitUntil(() => !isAlive(current.pid), 15_000, `design (pid ${current.pid}) to exit on ${word}`);
  }

  beforeAll(async () => {
    standIns = installAgentStandIns();
    // Before anything runs: no lookup through the guarded PATH may reach a real agent program.
    assertGuardedPath(standIns);
    agyProfile = { command: [standIns.bin('agy'), '--model', 'm1'], harness: 'agy', for: ['architect'] };

    // Tower lists no workspace under a temp directory, so it goes where the other e2e workspaces go.
    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'codev-2178-ws-')));
    fs.mkdirSync(path.join(workspace, 'codev'));
    fs.writeFileSync(path.join(workspace, 'codev', '.keep'), '');
    fs.mkdirSync(path.join(workspace, '.codev'));
    // One commit (a builder's worktree branches from it), with the spec issue 7's builder works on.
    fs.mkdirSync(path.join(workspace, 'codev', 'specs'));
    fs.writeFileSync(path.join(workspace, 'codev', 'specs', '7-builder-on-a-profile.md'), '# Spec 7\n');
    // Issues 8 and 9 are the composite's builders (Phase 6).
    fs.writeFileSync(path.join(workspace, 'codev', 'specs', '8-builder-on-the-default.md'), '# Spec 8\n');
    fs.writeFileSync(path.join(workspace, 'codev', 'specs', '9-builder-on-codex.md'), '# Spec 9\n');
    fs.writeFileSync(path.join(workspace, '.gitignore'), '.builders/\n.codev/\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    git('init', '-q');
    git('-c', 'user.email=test@test.local', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'add', '.gitignore', 'codev');
    git('-c', 'user.email=test@test.local', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
    const forgeScript = path.join(workspace, '.codev', 'fake-forge.cjs');
    fs.writeFileSync(forgeScript, `process.stdout.write(${JSON.stringify(JSON.stringify({ title: 'Builder on a profile', body: 'Issue 7.' }))});\n`);
    forge = { 'issue-view': `"${process.execPath}" "${forgeScript}"` };
    writeConfig({ harness: { agy: AGY_BLOCK }, profiles: { agy: agyProfile } });

    tower = await TestTower.create({
      PATH: standIns.path,
      // The sign-in checks look their CLIs up here: they reach only the stand-ins, which refuse.
      CODEV_TOWER_HARNESS_PATH: standIns.path,
      TOWER_ARCHITECT_CMD: `${process.execPath} ${ARCHITECT_STUB}`,
    });
    await tower.start();
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && workspace) {
      // An architect's shellper outlives Tower: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    // A failed run must not leave a stand-in or its shellper behind: one SIGTERM each.
    if (standIns) for (const pid of processesNaming(standIns.dir)) killOnce(pid);
    for (const dir of [standIns?.dir, workspace]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('add-architect --profile agy launches the stand-in agy with its role arguments, records it, and delivers mail to it', async () => {
    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);

    const add = await afx('workspace', 'add-architect', '--name', 'design', '--profile', 'agy');
    expect(add.code, add.output).toBe(0);
    expect(add.output).toContain("Started architect 'design'");
    const run = await expectDesignLaunch(1, 'design to launch on the agy profile');
    // The running process is the stand-in, with those words.
    const commandLine = execFileSync('ps', ['-o', 'command=', '-p', String(run.pid)], { encoding: 'utf8' }).trim();
    expect(commandLine).toContain(`agent-stand-in.mjs ${standIns.dir} agy ${expectedArgv().join(' ')}`);
    expect(architectRow('design')).toEqual({ profile: 'agy', harness: 'agy', command: JSON.stringify(agyProfile.command) });
    expect(await architectNames()).toEqual(['main', 'design']);

    const token = `profiles-e2e-${crypto.randomUUID()}`;
    const send = await afx('send', 'architect:design', token);
    expect(send.code, send.output).toBe(0);
    await tower.waitUntil(
      () => standIns.inputs().some((i) => i.architect === 'design' && i.text.includes(token)),
      30_000,
      'the message to reach design',
    );
  }, 180_000);

  it('a one-off whose program and harness identify different harnesses (agy on claude) is refused, and nothing is added', async () => {
    const add = await afx('workspace', 'add-architect', '--name', 'mixed', '--cmd', standIns.bin('agy'), '--harness', 'claude', '--a-human-explicitly-approved-this');
    expect(add.code).toBe(1);
    expect(add.output).toContain('runs "agy", which is agy, on harness "claude", which is claude');
    expect(architectRow('mixed')).toBeNull();
    expect(await architectNames()).toEqual(['main', 'design']);
  }, 60_000);

  it('with the profile gone from config, a crash and a clean exit each bring design back on agy', async () => {
    writeConfig({ harness: { agy: AGY_BLOCK } });
    await exitDesign('/crash');
    await expectDesignLaunch(2, 'design to be relaunched after a crash');
    await exitDesign('/exit-clean');
    await expectDesignLaunch(3, 'design to be rerun after a clean exit');
    expect(architectRow('design')?.profile).toBe('agy');
  }, 120_000);

  it('after a Tower restart design keeps running, and its re-baked relaunch is agy', async () => {
    const before = designRuns().length;
    const running = designRuns()[before - 1];
    await tower.restart();
    expect(isAlive(running.pid)).toBe(true);
    await tower.waitUntil(async () => (await architectNames()).includes('design'), 30_000, 'Tower to reconnect design');
    // Reconnected, not started again.
    expect(designRuns()).toHaveLength(before);
    await exitDesign('/crash');
    await expectDesignLaunch(before + 1, 'design to be relaunched by the re-baked restart');
  }, 180_000);

  it('a workspace stop and start keeps the session-less sibling and recreates it on agy', async () => {
    const before = designRuns().length;
    const stop = await afx('workspace', 'stop');
    expect(stop.code, stop.output).toBe(0);
    await tower.waitUntil(() => liveDesigns().length === 0, 15_000, 'workspace stop to end design');
    // This design was reconnected by the Tower restart above. A stop must also disarm its
    // auto-restart, so nothing comes back once the restart delay has passed.
    await new Promise((r) => setTimeout(r, RESTART_DELAY_MS + 1_500));
    expect(designRuns(), 'no design relaunched after workspace stop').toHaveLength(before);
    expect(architectRow('design')?.profile).toBe('agy');
    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    await expectDesignLaunch(before + 1, 'design to be recreated at workspace start');
    expect(await architectNames()).toEqual(['main', 'design']);
    expect(liveDesigns()).toHaveLength(1);
  }, 180_000);

  it('with the harness.agy block gone, a new add is refused and a clean exit stops rather than run another harness', async () => {
    writeConfig({ profiles: { agy: agyProfile } });
    const add = await afx('workspace', 'add-architect', '--name', 'other', '--profile', 'agy');
    expect(add.code).toBe(1);
    expect(add.output).toContain('names harness "agy": Unknown harness "agy"');
    expect(architectRow('other')).toBeNull();

    const before = designRuns().length;
    await exitDesign('/exit-clean');
    // The rerun would come after the restart delay (2 s); it must not come at all.
    await new Promise((r) => setTimeout(r, 6_000));
    expect(designRuns()).toHaveLength(before);
    expect(standIns.runs().filter((r) => r.architect === 'design' && r.name !== 'agy')).toEqual([]);
    await tower.waitUntil(async () => !(await architectNames()).includes('design'), 15_000, 'design to be gone');
  }, 120_000);

  // --- Builders (Phase 5) ---------------------------------------------------------------------

  const builderWorktree = () => path.join(workspace, '.builders', BUILDER_DIR);
  const codexProfile = () => ({ command: [standIns.bin('codex'), '-m', 'm2'], harness: 'codex', for: ['builder'] });
  /** The builder's agent launches so far: the stand-in runs in its worktree, but for the update-check probes. */
  const builderRuns = (): StandInRun[] => standIns.runs().filter((r) => r.cwd === builderWorktree() && !isUpdateCheckProbe(r));
  /** The update-check probes run in the builder's worktree so far (#2417): one per `afx spawn` that launches codex. */
  const builderProbes = (): StandInRun[] => standIns.runs().filter((r) => r.cwd === builderWorktree() && isUpdateCheckProbe(r));
  /**
   * What the builder is handed every time: the profile's words, then the key that turns off Codex's
   * update question (#2417: the stand-in answered the probe that it takes it), then codex's role
   * flag (then its prompt).
   */
  const expectedBuilderArgv = () => [
    '-m', 'm2',
    ...UPDATE_CHECK_OFF,
    '-c', `model_instructions_file=${path.join(builderWorktree(), '.builder-role.md')}`,
  ];

  async function expectBuilderLaunch(n: number, what: string): Promise<StandInRun> {
    await tower.waitUntil(() => builderRuns().length >= n, 30_000, what);
    const run = builderRuns()[n - 1];
    expect(run.name).toBe('codex');
    expect(run.argv.slice(0, 6)).toEqual(expectedBuilderArgv());
    expect(run.argv, 'the profile\'s words, the update-check key, the role flag, the prompt').toHaveLength(7);
    for (const flag of CLAUDE_FLAGS) expect(run.argv).not.toContain(flag);
    return run;
  }

  it('afx spawn --profile codex probes the stand-in codex once, then runs it in the builder\'s worktree with the key, and records it', async () => {
    writeConfig({ profiles: { codex: codexProfile() } });
    const spawned = await afx('spawn', '7', '--protocol', 'spir', '--profile', 'codex');
    expect(spawned.code, spawned.output).toBe(0);
    expect(spawned.output).toContain('codex · codex (codex)');

    const run = await expectBuilderLaunch(1, 'the builder to launch on the codex profile');
    // #2417: the probe ran first, in the worktree, on the program alone, and is not the builder.
    const [probe, ...moreProbes] = builderProbes();
    expect(moreProbes, 'one probe for one afx spawn').toEqual([]);
    expect(probe).toMatchObject({ name: 'codex', argv: PROBE_ARGV, architect: null });
    const runs = standIns.runs();
    expect(runs.findIndex((r) => r.pid === probe.pid), 'the probe before the launch').toBeLessThan(runs.findIndex((r) => r.pid === run.pid));
    expect(isAlive(probe.pid), 'the probe has answered and exited').toBe(false);

    const commandLine = execFileSync('ps', ['-o', 'command=', '-p', String(run.pid)], { encoding: 'utf8' }).trim();
    expect(commandLine).toContain(`agent-stand-in.mjs ${standIns.dir} codex ${expectedBuilderArgv().join(' ')}`);
    // The record keeps the command as written, without the key.
    expect(JSON.parse(fs.readFileSync(path.join(builderWorktree(), '.builder-launch.json'), 'utf8')))
      .toEqual({ version: 1, profile: 'codex', command: codexProfile().command, harness: 'codex' });
  }, 120_000);

  it('after a Tower restart the builder is still the stand-in codex, neither started nor probed again', async () => {
    const [running] = builderRuns();
    expect(isAlive(running.pid), 'the builder runs before the restart').toBe(true);
    await tower.restart();
    await tower.waitUntil(
      async () => (await workspaceStatus()).terminals.some((t) => t.type === 'builder'),
      30_000,
      'Tower to reconnect the builder',
    );
    expect(isAlive(running.pid)).toBe(true);
    expect(builderRuns(), 'reconnected, not started again').toHaveLength(1);
    expect(builderProbes(), 'a reconnect does not probe').toHaveLength(1);
  }, 180_000);

  it('with the profile gone and another default, a stop, a start and afx spawn --resume run the recorded codex', async () => {
    const running = builderRuns()[0];
    writeConfig({ shell: { builder: standIns.bin('claude') } });
    const stop = await afx('workspace', 'stop');
    expect(stop.code, stop.output).toBe(0);
    await tower.waitUntil(() => !isAlive(running.pid), 15_000, 'workspace stop to end the builder');
    const start = await afx('workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);

    const resumed = await afx('spawn', '7', '--resume');
    expect(resumed.code, resumed.output).toBe(0);
    await expectBuilderLaunch(2, 'the resumed builder to launch on its recorded codex');
    expect(builderRuns().filter((r) => r.name !== 'codex'), 'never the new default').toEqual([]);
    // #2417: the recorded codex is probed again, by this afx spawn's own process.
    expect(builderProbes().map((r) => r.argv)).toEqual([PROBE_ARGV, PROBE_ARGV]);
  }, 180_000);

  // --- The done-when composite (Phase 6) -------------------------------------------------------

  it('done when: a builder on the default, a builder on codex and an architect on agy, one line each, keep what they run across a Tower restart, each labelled', async () => {
    // Written once, beforehand; no file is edited from here on.
    writeConfig({
      shell: { builder: standIns.bin('claude') },
      harness: { agy: AGY_BLOCK },
      profiles: { agy: agyProfile, codex: codexProfile() },
    });
    const configBefore = fs.readFileSync(path.join(workspace, '.codev', 'config.json'), 'utf8');

    const onDefault = await afx('spawn', '8', '--protocol', 'spir');
    expect(onDefault.code, onDefault.output).toBe(0);
    const onCodex = await afx('spawn', '9', '--protocol', 'spir', '--profile', 'codex');
    expect(onCodex.code, onCodex.output).toBe(0);
    const onAgy = await afx('workspace', 'add-architect', '--name', 'studio', '--profile', 'agy');
    expect(onAgy.code, onAgy.output).toBe(0);
    expect(fs.readFileSync(path.join(workspace, '.codev', 'config.json'), 'utf8')).toBe(configBefore);

    const inBuilder = (dir: string) => (r: StandInRun) => r.cwd === path.join(workspace, '.builders', dir);
    const runIn = (dir: string) => () => standIns.runs().filter((r) => inBuilder(dir)(r) && !isUpdateCheckProbe(r));
    const probesIn = (dir: string) => standIns.runs().filter((r) => inBuilder(dir)(r) && isUpdateCheckProbe(r));
    const agents = {
      'spir-8': { runs: runIn('spir-8'), program: 'claude' },
      'spir-9': { runs: runIn('spir-9'), program: 'codex' },
      studio: { runs: () => standIns.runs().filter((r) => r.architect === 'studio' && r.argv[0] !== '--version'), program: 'agy' },
    };
    const commandLineOf = (pid: number) => execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const started = new Map<string, { pid: number; commandLine: string }>();
    for (const [name, agent] of Object.entries(agents)) {
      await tower.waitUntil(() => agent.runs().length >= 1, 30_000, `${name} to launch`);
      const [run] = agent.runs();
      expect(run.name, `${name} runs the stand-in ${agent.program}`).toBe(agent.program);
      const commandLine = commandLineOf(run.pid);
      expect(commandLine).toContain(`agent-stand-in.mjs ${standIns.dir} ${agent.program}`);
      started.set(name, { pid: run.pid, commandLine });
    }
    expect(started.get('spir-9')!.commandLine).toContain(`codex -m m2 ${UPDATE_CHECK_OFF.join(' ')} -c model_instructions_file=`);
    expect(started.get('studio')!.commandLine).toContain('agy --model m1 --role-file');
    // #2417: only the codex builder is probed, once; the Claude builder is not.
    expect(probesIn('spir-9').map((r) => r.argv)).toEqual([PROBE_ARGV]);
    expect(probesIn('spir-8')).toEqual([]);

    await tower.restart();
    await tower.waitUntil(async () => {
      const terminals = (await workspaceStatus()).terminals;
      const builders = terminals.filter((t) => t.type === 'builder').map((t) => t.id.toLowerCase());
      return builders.some((id) => id.includes('spir-8')) && builders.some((id) => id.includes('spir-9'))
        && terminals.some((t) => t.type === 'architect' && t.architectName === 'studio');
    }, 30_000, 'Tower to reconnect the three agents');

    for (const [name, agent] of Object.entries(agents)) {
      const before = started.get(name)!;
      expect(isAlive(before.pid), `${name} still runs`).toBe(true);
      expect(commandLineOf(before.pid), `${name} runs what it started as`).toBe(before.commandLine);
      expect(agent.runs(), `${name} was reconnected, not started again`).toHaveLength(1);
    }
    expect(probesIn('spir-9'), 'a reconnect does not probe').toHaveLength(1);

    const status = await afx('status', '--json');
    expect(status.code, status.output).toBe(0);
    const payload = JSON.parse(status.stdout);
    const builder = (dir: string) => payload.builders.find((b: { worktree: string }) => path.basename(b.worktree) === dir);
    expect(builder('spir-8')).toMatchObject({ profile: 'default', harness: 'claude', launchUnreadable: null });
    expect(builder('spir-9')).toMatchObject({ profile: 'codex', harness: 'codex', launchUnreadable: null });
    expect(payload.architects.find((a: { name: string }) => a.name === 'studio'))
      .toMatchObject({ profile: 'agy', harness: 'agy', launchUnreadable: null });
    // R9: none of the commands' words beyond their programs.
    for (const word of ['--model', 'm1', '-m', 'm2', '--role-file']) {
      expect(JSON.stringify({ a: payload.architects, b: payload.builders.map((b: object) => ({ ...b, worktree: null, branch: null })) }))
        .not.toContain(`"${word}"`);
    }
  }, 300_000);
});

/** A stand-in run that is Codev's update-check probe, not an agent's launch. */
function isUpdateCheckProbe(run: StandInRun): boolean {
  return run.name === 'codex' && run.argv.length === PROBE_ARGV.length && run.argv.every((word, i) => word === PROBE_ARGV[i]);
}

/** The processes whose command line names `dir`: the stand-ins run from it, and their shellpers. */
function processesNaming(dir: string): number[] {
  const table = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return table.split('\n')
    .filter((line) => line.includes(dir))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
    .filter((pid) => Number.isInteger(pid) && pid !== process.pid);
}

function killOnce(pid: number): void {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
