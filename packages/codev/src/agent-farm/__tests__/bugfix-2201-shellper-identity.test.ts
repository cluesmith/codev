/**
 * Issue #2201: a process is a shellper by the script it runs, never by the script's name
 * appearing somewhere on its command line.
 *
 * `afx cleanup` kept a finished builder's folder because the builder's own agent, whose prompt
 * mentioned `shellper-main.js`, was read as a shellper: it became its own session root, was not
 * the builder's terminal, and blocked as a plain process. Every reader of the marker shared the
 * substring test; these cases pin the shared reader and the readers that kill on it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import { classifyWorktreeUsers, shellperCwd, type UsersInput } from '../lib/worktree-users.js';
import { killShellperProcesses } from '../commands/cleanup.js';
import { isOwnArchitectShellper, isOwnMachineManagerShellper } from '../servers/architect-session-holder.js';
import {
  isShellperCommandLine,
  isShellperInScope,
  shellperConfigArgument,
  shellperConfigOf,
  shellperSocketPath,
  shellpersOfTower,
} from '../../terminal/shellper-cmdline.js';
import { quoteWindowsArg, windowsShellperCmdline } from '../../terminal/__tests__/windows-cmdline-fixtures.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { SessionManager } from '../../terminal/session-manager.js';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, execFile: vi.fn() };
});

const WT = '/ws/.builders/bugfix-1813';
const RUN = '/home/me/.codev/run';
const SELF = 9999;

const entry = (pid: number, ppid: number, cmdline: string): ProcessCensusEntry => ({ pid, ppid, rssKb: 1, cmdline });
const shellperLine = (config: Record<string, unknown>): string =>
  `/opt/homebrew/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`;
const shellper = (pid: number, cwd: string, ppid = 50): ProcessCensusEntry =>
  entry(pid, ppid, shellperLine({ command: '/bin/bash', args: [`${cwd}/.builder-start.sh`], cwd, socketPath: `${RUN}/shellper-${pid}.sock` }));

/**
 * A builder's task prompt that talks about shellpers: the script's name, a launch line, even a
 * config with this worktree's `cwd` and the socket directory, as an issue or a test quotes them.
 * About 21,000 characters, as measured on the agent that was kept.
 */
const PROMPT = [
  'Fix: isShellper is `entry.cmdline.includes(SHELLPER_MARKER)`, where SHELLPER_MARKER = shellper-main.js.',
  'A shellper is launched as `node shellper-main.js <json-config>`; cleanup.ts reads line.includes(\'shellper-main.js\').',
  `Example: node /opt/codev/dist/terminal/shellper-main.js {"cwd":"${WT}","socketPath":"${RUN}/s.sock","env":{"CODEV_ARCHITECT_NAME":"main","CODEV_MACHINE_MANAGER":"1"}}`,
  'x'.repeat(21_000),
  'Then open the PR.',
].join('\n');
const AGENT_LINE = `claude --model opus --dangerously-skip-permissions --settings /home/me/.agent-farm/hooks/settings.json ${PROMPT}`;
/** The case as measured: the prompt names the script, and nothing on the line parses as a config. */
const MEASURED_LINE = `claude --model opus --settings /home/me/settings.json Fix isShellper: it tests cmdline.includes('shellper-main.js'). ${'x'.repeat(21_000)}`;

const LAUNCHD = entry(1, 0, '/sbin/launchd');
const TOWER = entry(50, 1, 'node codev-tower-daemon');

function input(overrides: Partial<UsersInput>): UsersInput {
  return {
    census: [LAUNCHD, TOWER],
    cwds: new Map(),
    worktree: WT,
    worktreeReal: WT,
    terminals: { ok: true, terminals: [] },
    ownTerminalId: null,
    recordedOwnPid: null,
    selfPid: SELF,
    host: 'posix',
    ...overrides,
  };
}

describe('#2201: shellperConfigArgument — a shellper by the script it runs', () => {
  it('reads the config argument of a real shellper', () => {
    const config = { command: 'claude', cwd: WT, socketPath: `${RUN}/s.sock` };
    expect(shellperConfigArgument(shellperLine(config))).toBe(JSON.stringify(config));
    expect(shellperConfigArgument(`node shellper-main.js ${JSON.stringify(config)}  `)).toBe(JSON.stringify(config));
  });

  it('an agent whose prompt names the script, a launch line and a config is not a shellper', () => {
    expect(AGENT_LINE.includes('shellper-main.js')).toBe(true);
    expect(AGENT_LINE.length).toBeGreaterThan(21_000);
    expect(shellperConfigArgument(AGENT_LINE)).toBeNull();
    expect(isShellperCommandLine(AGENT_LINE, false)).toBe(false);
  });

  it('an agent whose prompt ENDS in a shellper launch line is not a shellper', () => {
    forceHostPlatform('linux');
    const launch = `/opt/homebrew/bin/node /opt/codev/dist/terminal/shellper-main.js {"cwd":"${WT}","socketPath":"${RUN}/s.sock"}`;
    const nativeAgent = `claude --model opus --settings /home/me/settings.json Launch it as: ${launch}`;
    const absoluteAgent = `/Users/me/.local/bin/claude --model opus ${'x'.repeat(21_000)} ${launch}`;
    // An agent installed through npm runs under node, its own script first.
    const npmAgent = `/opt/homebrew/bin/node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js --model opus Launch it as: ${launch}`;
    for (const line of [nativeAgent, absoluteAgent, npmAgent]) {
      expect(shellperConfigArgument(line)).toBeNull();
      expect(isShellperInScope(line, RUN)).toBe(false);
    }
    expect(shellperConfigArgument(launch)).not.toBeNull();
  });

  it.each([
    ['node', '/usr/bin/node /opt/codev/dist/terminal/shellper-main.js'],
    ['nodejs', '/usr/bin/nodejs /usr/lib/codev/dist/terminal/shellper-main.js'],
    ['a bare runtime and script', 'node shellper-main.js'],
    ['paths with spaces', '/Users/me/Library/Application Support/fnm/node-versions/v22/installation/bin/node /Users/me/My Projects/codev/dist/terminal/shellper-main.js'],
  ])('a shellper: %s', (_name, head) => {
    expect(shellperConfigArgument(`${head} {"cwd":"/ws"}`)).toBe('{"cwd":"/ws"}');
  });

  it.each([
    ['the script followed by no config', 'node shellper-main.js'],
    ['another program running the script name', 'python3 /opt/shellper-main.js {"cwd":"/ws"}'],
    ['an option before the script', 'node -e setInterval(()=>{},1e6) shellper-main.js {"cwd":"/ws"}'],
    ['the script followed by something else', 'node shellper-main.js --socket /run/s.sock'],
    ['a config that does not run to the end of the line', 'node shellper-main.js {"cwd":"/ws"} and then more prose'],
    ['a config that is not an object', 'node shellper-main.js ["cwd"]'],
    ['the name inside a longer file name', 'node /opt/my-shellper-main.js {"cwd":"/ws"}'],
    ['the name with no argument boundary after it', 'grep shellper-main.js.map {"cwd":"/ws"}'],
  ])('not a shellper: %s', (_name, cmdline) => {
    expect(shellperConfigArgument(cmdline)).toBeNull();
  });

  it('Windows: the census spelling of a real shellper matches once its quoting is undone', () => {
    const config = { command: 'claude', cwd: 'C:\\ws\\.builders\\air-17', socketDir: 'C:\\Users\\me\\run', sessionId: 'abc' };
    const line = windowsShellperCmdline(config);
    expect(shellperConfigOf(line, true)).toBe(JSON.stringify(config));
    expect(isShellperCommandLine(line, true)).toBe(true);
    expect(isShellperCommandLine('"C:\\node.exe" C:\\codev\\shellper-main.js "{\\"cwd\\":\\"C:\\\\ws\\"}"', true)).toBe(true);
  });

  it('Windows: an agent whose quoted prompt names the script, or ends in its launch line, is not a shellper', () => {
    const agent = ['C:\\Users\\me\\.local\\bin\\claude.exe', '--model', 'opus', PROMPT].map(quoteWindowsArg).join(' ');
    expect(isShellperCommandLine(agent, true)).toBe(false);
    const launch = 'C:\\Program Files\\nodejs\\node.exe C:\\codev\\dist\\terminal\\shellper-main.js {"cwd":"C:\\\\ws"}';
    const ending = ['C:\\Users\\me\\.local\\bin\\claude.exe', '--model', 'opus', `Launch it as: ${launch}`].map(quoteWindowsArg).join(' ');
    expect(isShellperCommandLine(ending, true)).toBe(false);
  });

  it('the socket path and Tower scope read the config argument only', () => {
    forceHostPlatform('linux');
    expect(shellperSocketPath(AGENT_LINE)).toBeNull();
    expect(isShellperInScope(AGENT_LINE, RUN)).toBe(false);
    const real = shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-7.sock` });
    expect(shellperSocketPath(real)).toBe(`${RUN}/shellper-7.sock`);
    expect(isShellperInScope(real, RUN)).toBe(true);
    expect(shellpersOfTower([entry(7, 50, real), entry(8, 7, AGENT_LINE)], RUN, SELF)).toEqual({ ours: [7], others: [] });
  });
});

describe('#2201: afx cleanup — what uses a builder worktree', () => {
  // The builder's own session: its shellper (Tower lists it as the builder's terminal), the
  // launch script, the agent whose prompt names the script, and the agent's tool shell.
  const own = shellper(100, WT);
  const launch = entry(101, 100, `/bin/bash ${WT}/.builder-start.sh`);
  const agent = entry(102, 101, AGENT_LINE);
  const toolShell = entry(103, 102, '/bin/zsh -c make test');
  const session = [LAUNCHD, TOWER, own, launch, agent, toolShell];
  const inWorktree = new Map([[100, WT], [101, WT], [102, WT], [103, WT]]);

  const ownSession = {
    cwds: inWorktree,
    terminals: { ok: true as const, terminals: [{ id: 't-own', pid: 100, label: 'bugfix-1813' }] },
    ownTerminalId: 't-own',
    recordedOwnPid: 100,
  };

  it("as measured: the builder's own agent, its prompt naming the script, is its own session: stopped, no blocker", () => {
    const measured = entry(102, 101, MEASURED_LINE);
    const users = classifyWorktreeUsers(input({ ...ownSession, census: [LAUNCHD, TOWER, own, launch, measured, toolShell] }));
    expect(users).toEqual({ stop: [own], blockers: [] });
  });

  it("a prompt that also quotes a config with this worktree's cwd: the agent is not taken for a shellper to stop", () => {
    const users = classifyWorktreeUsers(
      input({
        census: session,
        cwds: inWorktree,
        terminals: { ok: true, terminals: [{ id: 't-own', pid: 100, label: 'bugfix-1813' }] },
        ownTerminalId: 't-own',
        recordedOwnPid: 100,
      }),
    );
    expect(users).toEqual({ stop: [own], blockers: [] });
  });

  it('the same, with Tower down: the recorded shellper still names the session', () => {
    const users = classifyWorktreeUsers(
      input({
        census: session,
        cwds: inWorktree,
        terminals: { ok: false, unreachable: true, reason: 'connection refused' },
        ownTerminalId: 't-own',
        recordedOwnPid: 100,
      }),
    );
    expect(users).toEqual({ stop: [own], blockers: [] });
  });

  it("the agent's command line is not read for a shellper's cwd", () => {
    expect(shellperCwd(agent, 'posix')).toBeNull();
    expect(shellperCwd(own, 'posix')).toBe(WT);
  });

  it('a shellper in the folder that Tower does not list is still found and stopped, its agent with it', () => {
    const orphan = shellper(200, WT, 1);
    const orphanAgent = entry(201, 200, AGENT_LINE);
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, TOWER, orphan, orphanAgent], cwds: new Map([[200, WT], [201, WT]]) }));
    expect(users).toEqual({ stop: [orphan], blockers: [] });
  });

  it("a shellper belonging to another terminal is still a blocker, named as that terminal", () => {
    const dev = shellper(300, WT);
    const devAgent = entry(301, 300, AGENT_LINE);
    const terminal = { id: 't-dev', pid: 300, label: 'Dev: bugfix-1813' };
    const users = classifyWorktreeUsers(
      input({ census: [LAUNCHD, TOWER, dev, devAgent], cwds: new Map([[300, WT], [301, WT]]), terminals: { ok: true, terminals: [terminal] } }),
    );
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'terminal', pid: 300, terminal }] });
  });

  it("Windows: the builder's own shellper in the census spelling, and its agent naming the script", () => {
    const wt = 'C:\\ws\\.builders\\air-17';
    const ownWin = entry(400, 50, windowsShellperCmdline({ command: 'claude', cwd: wt, sessionId: 'abc' }));
    const agentWin = entry(401, 400, ['C:\\bin\\claude.exe', '--model', 'opus', PROMPT.replace(WT, wt)].map(quoteWindowsArg).join(' '));
    const users = classifyWorktreeUsers(
      input({
        census: [ownWin, agentWin],
        cwds: null,
        worktree: wt,
        worktreeReal: wt.toLowerCase(),
        terminals: { ok: true, terminals: [{ id: 't-own', pid: 400, label: 'air-17' }] },
        ownTerminalId: 't-own',
        recordedOwnPid: 400,
        host: 'win32',
      }),
    );
    expect(shellperCwd(ownWin, 'win32')).toBe(wt);
    expect(users).toEqual({ stop: [ownWin], blockers: [] });
  });
});

describe("#2201: cleanup's own ps search for the worktree's shellpers", () => {
  const mockExecFile = vi.mocked(execFile);
  let killSpy: ReturnType<typeof vi.spyOn<typeof process, 'kill'>>;

  beforeEach(() => {
    forceHostPlatform('linux');
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(() => {
    killSpy.mockRestore();
    vi.clearAllMocks();
  });

  it('kills the shellper, never the agent whose prompt carries the script and the cwd', async () => {
    const table = `  PID ARGS\n12345 ${shellperLine({ cwd: WT, socketPath: `${RUN}/s.sock` })}\n12346 ${AGENT_LINE.replace(/\n/g, ' ')}\n`;
    mockExecFile.mockImplementation(((_cmd: string, args: readonly string[], ...rest: unknown[]) => {
      const callback = rest[rest.length - 1] as (err: Error | null, stdout: string) => void;
      callback(null, args.includes('pid=,ppid=,pgid=') ? '    1     0     1\n' : table);
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);

    expect(await killShellperProcesses(WT)).toBe(1);
    const signalled = killSpy.mock.calls.map(([pid]) => Math.abs(pid as number));
    expect(signalled).toContain(12345);
    expect(signalled).not.toContain(12346);
  });
});

describe("#2201: Tower's orphan scan, which kills what it finds", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const shellperRow = `12345 ${shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-1.sock` })}`;
  const agentRow = `12346 claude --model opus Sweep ${RUN}/ for shellper-main.js orphans: ${AGENT_LINE.replace(/\n/g, ' ')}`;

  /** The scan over `table`, with `ps` failing as execFile does when its output passes `maxBuffer`. */
  async function scan(table: string): Promise<unknown[]> {
    forceHostPlatform('linux');
    vi.mocked(execFile).mockImplementation(((_cmd: string, _args: readonly string[], options: { maxBuffer?: number }, callback: (err: Error | null, stdout: string) => void) => {
      const overflow = table.length > (options.maxBuffer ?? 1024 * 1024);
      callback(overflow ? new Error('stdout maxBuffer length exceeded') : null, overflow ? '' : table);
      return {} as ReturnType<typeof execFile>;
    }) as unknown as typeof execFile);
    const manager = new SessionManager({ socketDir: RUN, shellperScript: '/nonexistent/shellper-main.js', nodeExecutable: process.execPath });
    return (manager as unknown as { findShellperProcesses(): Promise<unknown[]> }).findShellperProcesses();
  }

  it("finds this Tower's shellper, never an agent naming the script and the socket directory", async () => {
    expect(await scan(['  PID ARGS', shellperRow, agentRow, ''].join('\n'))).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
  });

  it('reads a process table past 1 MB, as a busy machine has, rather than finding nothing', async () => {
    const others = Array.from({ length: 600 }, (_, i) => `${20000 + i} node /srv/app-${i}.js ${'a'.repeat(2000)}`);
    const table = ['  PID ARGS', ...others, shellperRow, ''].join('\n');
    expect(table.length).toBeGreaterThan(1024 * 1024);
    expect(await scan(table)).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
  });
});

describe('#2201: the session holder reclaims only shellpers', () => {
  it("an agent whose prompt carries an architect's name and cwd is not reclaimed as its shellper", () => {
    forceHostPlatform('linux');
    const architect = { workspacePath: WT, architectName: 'main' };
    expect(isOwnArchitectShellper(AGENT_LINE, architect)).toBe(false);
    expect(isOwnArchitectShellper(shellperLine({ cwd: WT, env: { CODEV_ARCHITECT_NAME: 'main' } }), architect)).toBe(true);
  });

  it("an agent whose prompt carries the Machine Manager's marker is not reclaimed as its shellper", () => {
    forceHostPlatform('linux');
    const manager = { machineManagerHome: WT };
    expect(isOwnMachineManagerShellper(AGENT_LINE, manager)).toBe(false);
    expect(isOwnMachineManagerShellper(shellperLine({ cwd: WT, env: { CODEV_MACHINE_MANAGER: '1' } }), manager)).toBe(true);
  });
});
