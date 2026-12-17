/**
 * Spec 2410, SC-REP-2: what a launch adds for the lifecycle reporter, over the whole matrix: the probe's
 * answer (hooks, the shared server, `--no-daemon`) by the trust mark (none, these declarations, others, for
 * another Codex home), and the kinds of agent; Claude Code's injection unchanged; the two launch forms
 * (argv, and the launch script's fragment through `sh` and `bash`) giving Codex byte-identical values.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { writeNodeScript } from '../../__tests__/helpers/warm-executables.js';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTestResets } from '../../lib/test-env.js';
import { findOnHostPath } from '../../lib/host-executable.js';
import { CLAUDE_HARNESS, CODEX_HARNESS, OPENCODE_HARNESS, buildCustomHarnessProvider } from '../utils/harness.js';
import { resolveLifecycleReporterInjection } from '../utils/lifecycle-reporter.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_REPORTER_SCRIPT_NAME, CODEX_TRUST_MARK_NAME, codexDeclarationArgs, codexDeclarationsHash,
  codexHookDeclarations,
} from '../utils/codex-lifecycle-reporter.js';
import { probeCodex, probeCodexFeaturesInThisTest } from '../utils/codex-probe.js';
import { launchProgram, readyReporterProbe, resolveReporterInjection } from '../utils/reporter-injection.js';

const BUILDER = { kind: 'builder', worktreePath: '/repo/.builders/x', towerPort: 4100 } as const;
const ARCHITECT = { kind: 'architect', workspacePath: '/repo', name: 'main', towerPort: 4100 } as const;

const posix = process.platform === 'win32' ? describe.skip : describe;

describe('the program a launch runs', () => {
  it('is the command\'s first word, or its leading quoted path', () => {
    expect(launchProgram('codex --model x')).toBe('codex');
    expect(launchProgram('  /opt/codex/bin/codex  ')).toBe('/opt/codex/bin/codex');
    expect(launchProgram(['/opt/x y/codex', '--model', 'x'])).toBe('/opt/x y/codex');
    expect(launchProgram([])).toBe('');
    // A leading quoted path is one program, as detectHarnessFromCommand reads it.
    expect(launchProgram('"C:\\Program Files\\OpenAI\\codex.exe" --model x')).toBe('C:\\Program Files\\OpenAI\\codex.exe');
    expect(launchProgram("  '/Applications/My Tools/codex'  ")).toBe('/Applications/My Tools/codex');
    expect(launchProgram('"codex"')).toBe('codex');
  });
});

describe('harnesses other than Codex (unchanged)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-injection-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('Claude Code: exactly its own resolver\'s settings injection, whatever the program', () => {
    expect(resolveReporterInjection(CLAUDE_HARNESS, BUILDER, 'anything', dir)).toEqual(resolveLifecycleReporterInjection(CLAUDE_HARNESS, dir, BUILDER));
    expect(resolveReporterInjection(CLAUDE_HARNESS, { kind: 'machine-manager', towerPort: 4100 }, '', dir)?.args[0]).toBe('--settings');
  });

  it('OpenCode and a custom harness: nothing', () => {
    const custom = buildCustomHarnessProvider({ roleArgs: [], roleScriptFragment: '' });
    expect(resolveReporterInjection(OPENCODE_HARNESS, BUILDER, 'opencode', dir)).toBeNull();
    expect(resolveReporterInjection(custom, BUILDER, 'x', dir)).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('Codex\'s launch script fragment, parsed by the shell (POSIX shells, and Git Bash on Windows)', () => {
  /**
   * The words `shell` parses out of `fragment`, NUL-separated so any character survives. The shell reads
   * it from a script file, as a builder's launch script is read: on Windows a `-c` argument is parsed
   * again by Git Bash's runtime on its way in, which a launch script never is.
   */
  function words(shell: string, fragment: string): string[] {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-fragment-'));
    try {
      const script = path.join(scratch, 'words.sh');
      fs.writeFileSync(script, `for w in ${fragment}; do printf '%s\\0' "$w"; done\n`);
      return execFileSync(shell, [script], { encoding: 'utf8' }).split('\0').slice(0, -1);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  it('gives back each declaration byte for byte, for script paths with spaces, quotes and Windows drive letters', () => {
    const shells = ['sh', 'bash'].filter(shell => findOnHostPath(shell) !== null);
    expect(shells.length).toBeGreaterThan(0);
    for (const script of ['/home/a/.agent-farm/hooks/x.cjs', "/home/a b/it's \"here\"/x.cjs", 'C:\\Users\\a b\\.agent-farm\\hooks\\x.cjs']) {
      const args = [...codexDeclarationArgs(codexHookDeclarations(script)), '--no-daemon'];
      const injection = CODEX_HARNESS.buildHookDeclarationInjection!(args, { [CODEX_DECLARATIONS_ENV]: 'h' });
      expect(injection.args).toEqual(args);
      expect(injection.env).toEqual({ [CODEX_DECLARATIONS_ENV]: 'h' });
      for (const shell of shells) expect(words(shell, injection.scriptFragment)).toEqual(args);
    }
  });
});

posix('Codex (stand-in codex programs)', () => {
  let dir: string;
  let hooks: string;
  let home: string;
  let env: NodeJS.ProcessEnv;
  let hash: string;
  let declarations: string[];

  /** A stand-in `codex` answering the probe as given; every other run prints its argv, NUL-separated. */
  function standIn(name: string, features: string, help: string): string {
    const file = path.join(dir, name);
    writeNodeScript(file, `const args = process.argv.slice(2);
if (args[0] === 'features') { process.stdout.write(${JSON.stringify(features)}); process.exit(0); }
if (args[0] === '--help') { process.stdout.write(${JSON.stringify(help)}); process.exit(0); }
process.stdout.write(args.join('\\0'));
`);
    return file;
  }

  const FEATURES = { both: 'hooks stable true\ndaemon_auto_start stable true\n', noServer: 'hooks stable true\ndaemon_auto_start stable false\n', noHooks: 'hooks stable false\n', unknown: 'nothing here\n' };
  const HELP = { flag: '      --no-daemon   Run without the shared server\n', none: 'Options:\n' };

  function mark(homes: Record<string, string>): void {
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, CODEX_TRUST_MARK_NAME), JSON.stringify({
      homes: Object.fromEntries(Object.entries(homes).map(([h, d]) => [h, { declarations: d, at: 1 }])),
    }));
  }

  async function probed(features: string, help: string): Promise<string> {
    const program = standIn(`codex-${Math.random().toString(36).slice(2)}`, features, help);
    await readyReporterProbe(CODEX_HARNESS, program);
    return program;
  }

  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-injection-')));
    hooks = path.join(dir, 'hooks');
    home = path.join(dir, 'codex-home');
    env = { CODEX_HOME: home, HOME: dir };
    declarations = codexHookDeclarations(path.join(hooks, CODEX_REPORTER_SCRIPT_NAME));
    hash = codexDeclarationsHash(declarations);
    probeCodexFeaturesInThisTest();
  });

  afterEach(() => {
    runTestResets();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const resolve = (program: string, identity: Parameters<typeof resolveReporterInjection>[1] = BUILDER) =>
    resolveReporterInjection(CODEX_HARNESS, identity, program, hooks, env);

  it('hooks and --no-daemon, with the mark for these declarations and this home: the declarations, then --no-daemon, and the hash', async () => {
    const program = await probed(FEATURES.both, HELP.flag);
    mark({ [home]: hash });
    const injection = resolve(program);
    expect(injection?.args).toEqual([...codexDeclarationArgs(declarations), '--no-daemon']);
    expect(injection?.env).toEqual({ [CODEX_DECLARATIONS_ENV]: hash });
    expect(resolve(program, ARCHITECT)).toEqual(injection);
    expect(resolve(program, undefined)).toEqual(injection);
  });

  it('no mark, a mark for other declarations, or for another Codex home: nothing, as today', async () => {
    const program = await probed(FEATURES.both, HELP.flag);
    expect(resolve(program)).toBeNull();
    mark({ [home]: 'f'.repeat(32) });
    expect(resolve(program)).toBeNull();
    mark({ [path.join(dir, 'other-home')]: hash });
    expect(resolve(program)).toBeNull();
  });

  it('a Codex Machine Manager keeps its terminal: nothing, even with the mark', async () => {
    const program = await probed(FEATURES.both, HELP.flag);
    mark({ [home]: hash });
    expect(resolve(program, { kind: 'machine-manager', towerPort: 4100 })).toBeNull();
  });

  it('no shared server and no flag: the declarations alone; a shared server and no flag: nothing', async () => {
    mark({ [home]: hash });
    expect(resolve(await probed(FEATURES.noServer, HELP.none))?.args).toEqual(codexDeclarationArgs(declarations));
    expect(resolve(await probed(FEATURES.both, HELP.none))).toBeNull();
  });

  it('no hooks, nothing recognisable, or no probe yet: nothing; --no-daemon is never alone', async () => {
    mark({ [home]: hash });
    expect(resolve(await probed(FEATURES.noHooks, HELP.flag))).toBeNull();
    expect(resolve(await probed(FEATURES.unknown, HELP.flag))).toBeNull();
    // Not yet probed: a launch built now is today's.
    expect(resolve(standIn('codex-unprobed', FEATURES.both, HELP.flag))).toBeNull();
    expect(resolve(path.join(dir, 'no-such-codex'))).toBeNull();
  });

  it('the probe is only asked for a harness that needs it, and once for callers at once', async () => {
    const program = standIn('codex-once', FEATURES.both, HELP.flag);
    const counted = path.join(dir, 'runs');
    fs.writeFileSync(`${program}.cjs`, fs.readFileSync(`${program}.cjs`, 'utf8').replace("const args", `require('fs').appendFileSync(${JSON.stringify(counted)}, 'x');\nconst args`));
    await readyReporterProbe(CLAUDE_HARNESS, program);
    expect(fs.existsSync(counted)).toBe(false);
    await Promise.all([readyReporterProbe(CODEX_HARNESS, program), readyReporterProbe(CODEX_HARNESS, program), probeCodex(program)]);
    expect(fs.readFileSync(counted, 'utf8')).toBe('xx');
  });

  it('the two launch forms give Codex byte-identical arguments: argv as is, and the script fragment through sh and bash', async () => {
    const program = await probed(FEATURES.both, HELP.flag);
    mark({ [home]: hash });
    const injection = resolve(program)!;
    const viaArgv = execFileSync(program, injection.args, { encoding: 'utf8' }).split('\0');
    expect(viaArgv).toEqual(injection.args);
    const shells = ['sh', 'bash'].filter(shell => findOnHostPath(shell) !== null);
    expect(shells.length).toBeGreaterThan(0);
    for (const shell of shells) {
      const viaScript = execFileSync(shell, ['-c', `'${program}' ${injection.scriptFragment}`], { encoding: 'utf8' }).split('\0');
      expect(viaScript).toEqual(injection.args);
    }
  });

  it('a hooks folder that cannot be made: nothing, and the launch goes on', async () => {
    const program = await probed(FEATURES.both, HELP.flag);
    const blocker = path.join(dir, 'file');
    fs.writeFileSync(blocker, '');
    expect(resolveReporterInjection(CODEX_HARNESS, BUILDER, program, path.join(blocker, 'hooks'), env)).toBeNull();
  });
});
