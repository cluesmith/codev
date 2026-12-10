/**
 * Issue #2201: a process is a shellper by what it runs, never by the script's name appearing
 * somewhere on its command line.
 *
 * `afx cleanup` kept a finished builder's folder because the builder's own agent, whose prompt
 * mentioned `shellper-main.js`, was read as a shellper: it became its own session root, was not
 * the builder's terminal, and blocked as a plain process. Every reader of the marker shared the
 * substring test; these cases pin the shared reader and the readers that kill on it. On POSIX the
 * reader also asks what the process runs (`ps -o ucomm`, the census's second read): a program
 * that is not node is never a shellper, whatever its arguments end in.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import type { ProcessCensusEntry } from '../../lib/platform/processes.js';
import { classifyWorktreeUsers, shellperCwd, type UsersInput } from '../lib/worktree-users.js';
import { killShellperProcesses } from '../commands/cleanup.js';
import { isOwnArchitectShellper, isOwnMachineManagerShellper } from '../servers/architect-session-holder.js';
import {
  isShellperInScope,
  isShellperProcess,
  isUnreadShellper,
  shellperConfigOf,
  shellperSocketPath,
  shellpersOfTower,
} from '../../terminal/shellper-cmdline.js';
import { splitWindowsCommandLine } from '../../lib/platform/windows/command-line.js';
import { quoteWindowsArg, windowsShellperCmdline } from '../../terminal/__tests__/windows-cmdline-fixtures.js';
import { posixProcess, posixProgram } from '../../terminal/__tests__/census-fixtures.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { SessionManager } from '../../terminal/session-manager.js';
import { towerWorkspaceRemovalDeps } from '../servers/workspace-removal.js';

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, execFile: vi.fn() };
});

const WT = '/ws/.builders/bugfix-1813';
const RUN = '/home/me/.codev/run';
const SELF = 9999;

/** A census entry; on POSIX with the program `ps -o ucomm` reports (on Windows it goes unread). */
const entry = (pid: number, ppid: number, cmdline: string): ProcessCensusEntry => ({ pid, ppid, rssKb: 1, cmdline, program: posixProgram(cmdline) });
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
/** The review's case (PR #2204): a program given no options, whose arguments end in a launch line. */
const HELPER_LINE = `/usr/local/bin/helper launch /usr/bin/node /opt/codev/shellper-main.js {"cwd":"${WT}","socketPath":"${RUN}/s.sock"}`;

/** POSIX identity of `cmdline`, run by `program` (by default what `ps -o ucomm` would say; null: not read). */
const posix = (cmdline: string, program: string | null = posixProgram(cmdline)): string | null =>
  shellperConfigOf({ cmdline, program: program ?? undefined }, false);
/** Windows identity of a raw command line. */
const windows = (cmdline: string): string | null => shellperConfigOf({ cmdline }, true);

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

describe('#2201: shellperConfigOf — a shellper by what it runs', () => {
  it('reads the config argument of a real shellper', () => {
    const config = { command: 'claude', cwd: WT, socketPath: `${RUN}/s.sock` };
    expect(posix(shellperLine(config))).toBe(JSON.stringify(config));
    expect(posix(`node shellper-main.js ${JSON.stringify(config)}  `)).toBe(JSON.stringify(config));
  });

  it('an agent whose prompt names the script, a launch line and a config is not a shellper', () => {
    expect(AGENT_LINE.includes('shellper-main.js')).toBe(true);
    expect(AGENT_LINE.length).toBeGreaterThan(21_000);
    expect(posix(AGENT_LINE)).toBeNull();
    expect(isShellperProcess(posixProcess(AGENT_LINE), false)).toBe(false);
  });

  it('an agent whose prompt ENDS in a shellper launch line is not a shellper', () => {
    forceHostPlatform('darwin');
    const launch = `/opt/homebrew/bin/node /opt/codev/dist/terminal/shellper-main.js {"cwd":"${WT}","socketPath":"${RUN}/s.sock"}`;
    const nativeAgent = `claude --model opus --settings /home/me/settings.json Launch it as: ${launch}`;
    const absoluteAgent = `/Users/me/.local/bin/claude --model opus ${'x'.repeat(21_000)} ${launch}`;
    // An agent installed through npm runs under node, its own script first.
    const npmAgent = `/opt/homebrew/bin/node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js --model opus Launch it as: ${launch}`;
    for (const line of [nativeAgent, absoluteAgent, npmAgent]) {
      expect(posix(line)).toBeNull();
      expect(isShellperInScope(posixProcess(line), RUN)).toBe(false);
    }
    expect(posix(launch)).not.toBeNull();
  });

  it("the review's case: a program that is not node, given no options, whose arguments end in a launch line, is not a shellper", () => {
    forceHostPlatform('darwin');
    expect(posix(HELPER_LINE, 'helper')).toBeNull();
    expect(isShellperInScope({ cmdline: HELPER_LINE, program: 'helper' }, RUN)).toBe(false);
    expect(shellperSocketPath({ cmdline: HELPER_LINE, program: 'helper' })).toBeNull();
    expect(shellpersOfTower([{ pid: 7, cmdline: HELPER_LINE, program: 'helper' }], RUN, SELF)).toEqual({ ours: [], others: [], unread: [] });
  });

  it.each([
    ['time', `/usr/bin/time ${shellperLine({ cwd: WT })}`],
    ['nohup', `/usr/bin/nohup ${shellperLine({ cwd: WT })}`],
    ['sh, running a script given the launch line', `/bin/sh /opt/x/hold.sh ${shellperLine({ cwd: WT })}`],
    ['sudo', `/usr/bin/sudo ${shellperLine({ cwd: WT })}`],
  ])('a wrapper is not a shellper: %s', (_name, line) => {
    expect(posix(line)).toBeNull();
  });

  it('the stated limit: a node program given no options whose arguments end in a launch line reads as one', () => {
    // `ps` joins argv: `node /x/launcher.js <launch line>` cannot be told from a runtime whose
    // script path holds a space. Documented on `shellperConfigOf`; no agent Codev starts has this shape.
    expect(posix(`/usr/bin/node /x/launcher.js ${shellperLine({ cwd: WT })}`)).not.toBeNull();
  });

  it('a process whose program was not read is not a shellper, and is named as unread', () => {
    const line = shellperLine({ cwd: WT, socketPath: `${RUN}/s.sock` });
    expect(posix(line, null)).toBeNull();
    expect(isUnreadShellper({ cmdline: line }, false)).toBe(true);
    expect(isUnreadShellper({ cmdline: AGENT_LINE }, false)).toBe(false);
    expect(isUnreadShellper({ cmdline: line, program: 'node' }, false)).toBe(false);
    expect(isUnreadShellper({ cmdline: windowsShellperCmdline({ cwd: 'C:\\ws' }) }, true)).toBe(false);
  });

  it.each([
    ['node', 'node', '/usr/bin/node /opt/codev/dist/terminal/shellper-main.js'],
    ['nodejs', 'nodejs', '/usr/bin/nodejs /usr/lib/codev/dist/terminal/shellper-main.js'],
    ['a bare runtime and script', 'node', 'node shellper-main.js'],
    ['paths with spaces', 'node', '/Users/me/Library/Application Support/fnm/node-versions/v22/installation/bin/node /Users/me/My Projects/codev/dist/terminal/shellper-main.js'],
  ])('a shellper: %s', (_name, program, head) => {
    expect(posix(`${head} {"cwd":"/ws"}`, program)).toBe('{"cwd":"/ws"}');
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
    expect(posix(cmdline)).toBeNull();
    // Nor when the program is node: the line itself is not a shellper's.
    expect(posix(cmdline, 'node')).toBeNull();
  });

  it('Windows: the census spelling of a real shellper is split exactly and matches', () => {
    const config = { command: 'claude', cwd: 'C:\\ws\\.builders\\air-17', socketDir: 'C:\\Users\\me\\run', sessionId: 'abc' };
    const line = windowsShellperCmdline(config);
    expect(windows(line)).toBe(JSON.stringify(config));
    expect(isShellperProcess({ cmdline: line }, true)).toBe(true);
    expect(windows('"C:\\node.exe" C:\\codev\\shellper-main.js "{\\"cwd\\":\\"C:\\\\ws\\"}"')).toBe('{"cwd":"C:\\\\ws"}');
  });

  it('Windows: an agent whose quoted prompt names the script, or ends in its launch line, is not a shellper', () => {
    const agent = ['C:\\Users\\me\\.local\\bin\\claude.exe', '--model', 'opus', PROMPT].map(quoteWindowsArg).join(' ');
    expect(windows(agent)).toBeNull();
    const launch = 'C:\\Program Files\\nodejs\\node.exe C:\\codev\\dist\\terminal\\shellper-main.js {"cwd":"C:\\\\ws"}';
    const ending = ['C:\\Users\\me\\.local\\bin\\claude.exe', '--model', 'opus', `Launch it as: ${launch}`].map(quoteWindowsArg).join(' ');
    expect(windows(ending)).toBeNull();
  });

  it("Windows: the review's case, and node running another script, are not shellpers: the argv is exact", () => {
    const config = JSON.stringify({ cwd: 'C:\\ws', socketDir: 'C:\\run' });
    const node = 'C:\\Program Files\\nodejs\\node.exe';
    const script = 'C:\\codev\\dist\\terminal\\shellper-main.js';
    const helper = ['C:\\tools\\helper.exe', 'launch', node, script, config].map(quoteWindowsArg).join(' ');
    const launcher = [node, 'C:\\x\\launcher.js', script, config].map(quoteWindowsArg).join(' ');
    const extra = [node, script, config, 'more'].map(quoteWindowsArg).join(' ');
    const notNode = ['C:\\Python\\python.exe', script, config].map(quoteWindowsArg).join(' ');
    for (const line of [helper, launcher, extra, notNode]) expect(windows(line)).toBeNull();
    expect(windows([node, script, config].map(quoteWindowsArg).join(' '))).toBe(config);
  });

  it('the socket path and Tower scope read the config argument only', () => {
    forceHostPlatform('darwin');
    expect(shellperSocketPath(posixProcess(AGENT_LINE))).toBeNull();
    expect(isShellperInScope(posixProcess(AGENT_LINE), RUN)).toBe(false);
    const real = shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-7.sock` });
    expect(shellperSocketPath(posixProcess(real))).toBe(`${RUN}/shellper-7.sock`);
    expect(isShellperInScope(posixProcess(real), RUN)).toBe(true);
    expect(shellpersOfTower([entry(7, 50, real), entry(8, 7, AGENT_LINE)], RUN, SELF)).toEqual({ ours: [7], others: [], unread: [] });
    expect(shellpersOfTower([{ ...entry(7, 50, real), program: undefined }], RUN, SELF)).toEqual({ ours: [], others: [], unread: [7] });
  });
});

describe('#2201: splitWindowsCommandLine — the exact argv of a Windows command line', () => {
  it.each([
    ['plain words', ['C:\\node.exe', 'a', 'b']],
    ['spaces', ['C:\\Program Files\\nodejs\\node.exe', 'C:\\My Projects\\shellper-main.js', 'two words']],
    ['quotes', ['node.exe', '{"cwd":"C:\\\\ws","args":["a b"]}', 'say "hi"']],
    ['backslashes before a quote and at the end', ['node.exe', 'a\\"b', 'c:\\dir\\', 'x\\\\']],
    ['an empty argument', ['node.exe', '', 'after']],
    ['tabs and unicode', ['node.exe', 'a\tb', 'é ü']],
  ])('round-trips Node\'s quoting: %s', (_name, argv) => {
    expect(splitWindowsCommandLine(argv.map(quoteWindowsArg).join(' '))).toEqual(argv);
  });

  it('reads the program by its own rule: up to the closing quote, no backslash processing', () => {
    expect(splitWindowsCommandLine('"C:\\a b\\node.exe" x')).toEqual(['C:\\a b\\node.exe', 'x']);
    expect(splitWindowsCommandLine('C:\\node.exe\t  x   y  ')).toEqual(['C:\\node.exe', 'x', 'y']);
    expect(splitWindowsCommandLine('')).toEqual([]);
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

  it("the review's case in the folder: a program that is not node is a process, named, never stopped", () => {
    const helper = entry(500, 1, HELPER_LINE);
    expect(helper.program).toBe('helper');
    const users = classifyWorktreeUsers(input({ census: [LAUNCHD, TOWER, helper], cwds: new Map([[500, WT]]) }));
    expect(users).toEqual({ stop: [], blockers: [{ kind: 'process', pid: 500, command: HELPER_LINE }] });
  });

  it('a shellper whose program the census did not read is named, never stopped: unlisted, or the builder\'s own', () => {
    const unread = { ...shellper(200, WT, 1), program: undefined };
    const orphan = classifyWorktreeUsers(input({ census: [LAUNCHD, TOWER, unread], cwds: new Map([[200, WT]]) }));
    expect(orphan).toEqual({ stop: [], blockers: [{ kind: 'process', pid: 200, command: unread.cmdline }] });

    const ownUnread = { ...own, program: undefined };
    const users = classifyWorktreeUsers(input({ ...ownSession, census: [LAUNCHD, TOWER, ownUnread, launch, agent, toolShell] }));
    expect(users.stop).toEqual([]);
    expect(users.blockers).toEqual([{ kind: 'process', pid: 100, command: own.cmdline }]);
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

/**
 * `ps` as the census reads it (#2201): the table (`pid ppid rss args`) from `rows`, and the
 * second read, each row's program (`programs` overrides; a pid it maps to null is left out).
 * A read whose output passes execFile's `maxBuffer` fails, as execFile does. That second read is
 * macOS's (`ps -o ucomm`), so these tests force darwin; Linux reads `/proc/<pid>/exe`, tested in
 * `process-census.test.ts` and on a real shellper in the e2e.
 */
function simulateCensus(rows: Array<[number, string]>, programs: Record<number, string | null> = {}): void {
  const table = rows.map(([pid, args]) => `${pid}     1     1 ${args.replace(/\n/g, ' ')}\n`).join('');
  const names = rows
    .filter(([pid]) => programs[pid] !== null)
    .map(([pid, args]) => `${pid} ${programs[pid] ?? posixProgram(args)}\n`)
    .join('');
  vi.mocked(execFile).mockImplementation(((_cmd: string, args: readonly string[], ...rest: unknown[]) => {
    const callback = rest[rest.length - 1] as (err: Error | null, stdout: string) => void;
    const options = (rest.length > 1 ? rest[0] : {}) as { maxBuffer?: number };
    const out = args.includes('pid=,ppid=,pgid=') ? '    1     0     1\n' : args.includes('pid=,ucomm=') ? names : table;
    if (out.length > (options.maxBuffer ?? 1024 * 1024)) callback(new Error('stdout maxBuffer length exceeded'), '');
    else callback(null, out);
    return {} as ReturnType<typeof execFile>;
  }) as unknown as typeof execFile);
}

describe("#2201: cleanup's search of the census for the worktree's shellpers", () => {
  let killSpy: ReturnType<typeof vi.spyOn<typeof process, 'kill'>>;

  beforeEach(() => {
    forceHostPlatform('darwin');
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
  });
  afterEach(() => {
    killSpy.mockRestore();
    vi.clearAllMocks();
  });

  const signalled = (): number[] => killSpy.mock.calls.map(([pid]) => Math.abs(pid as number));

  it('kills the shellper, never the agent whose prompt carries the script and the cwd', async () => {
    simulateCensus([[12345, shellperLine({ cwd: WT, socketPath: `${RUN}/s.sock` })], [12346, AGENT_LINE]]);
    expect(await killShellperProcesses(WT)).toBe(1);
    expect(signalled()).toContain(12345);
    expect(signalled()).not.toContain(12346);
  });

  it("never kills the review's case, or a shellper's line whose program the second read did not give", async () => {
    const real = shellperLine({ cwd: WT, socketPath: `${RUN}/s.sock` });
    simulateCensus([[12345, real], [12347, HELPER_LINE], [12348, real]], { 12348: null });
    expect(await killShellperProcesses(WT)).toBe(1);
    expect(signalled()).toContain(12345);
    expect(signalled()).not.toContain(12347);
    expect(signalled()).not.toContain(12348);
  });
});

describe("#2201: Tower's orphan scan, which kills what it finds", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const shellperRow: [number, string] = [12345, shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-1.sock` })];
  const agentRow: [number, string] = [12346, `claude --model opus Sweep ${RUN}/ for shellper-main.js orphans: ${AGENT_LINE}`];

  /** The scan over the census of `rows`; `log` receives what the session manager logs. */
  async function scan(rows: Array<[number, string]>, programs: Record<number, string | null> = {}, log: (line: string) => void = () => {}): Promise<unknown[]> {
    forceHostPlatform('darwin');
    simulateCensus(rows, programs);
    const manager = new SessionManager({ socketDir: RUN, shellperScript: '/nonexistent/shellper-main.js', nodeExecutable: process.execPath, logger: log });
    return (manager as unknown as { findShellperProcesses(): Promise<unknown[]> }).findShellperProcesses();
  }

  it("finds this Tower's shellper, never an agent naming the script and the socket directory", async () => {
    expect(await scan([shellperRow, agentRow])).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
  });

  it("never finds the review's case; a shellper's line whose program was not read is named, never found", async () => {
    const lines: string[] = [];
    const unread: [number, string] = [12349, shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-2.sock` })];
    const found = await scan([shellperRow, [12347, HELPER_LINE], unread], { 12349: null }, (line) => lines.push(line));
    expect(found).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
    expect(lines.some((line) => line.includes('pid 12349') && line.includes('could not be read'))).toBe(true);
  });

  it("another user's shellper, unread (Linux shows no other user's exe) and with its socket in its own directory, is not this Tower's: not named", async () => {
    const lines: string[] = [];
    const theirs: [number, string] = [12350, shellperLine({ cwd: '/home/them/ws', socketPath: '/home/them/.codev/run/shellper-1.sock' })];
    const found = await scan([shellperRow, theirs], { 12350: null }, (line) => lines.push(line));
    expect(found).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
    expect(lines.some((line) => line.includes('12350'))).toBe(false);
  });

  it('reads a process table past 1 MB, as a busy machine has, rather than finding nothing', async () => {
    const others: Array<[number, string]> = Array.from({ length: 600 }, (_, i) => [20000 + i, `node /srv/app-${i}.js ${'a'.repeat(2000)}`]);
    const rows = [...others, shellperRow];
    expect(rows.reduce((n, [, args]) => n + args.length, 0)).toBeGreaterThan(1024 * 1024);
    expect(await scan(rows)).toEqual([{ pid: 12345, socketPath: `${RUN}/shellper-1.sock` }]);
  });
});

describe("#2201: workspace removal's look for this Tower's shellpers", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const towerShellpers = () => towerWorkspaceRemovalDeps(() => RUN, () => {}).towerShellpers();
  const real: [number, string] = [12345, shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-1.sock` })];

  it("lists this Tower's shellper with its cwd, never the review's case", async () => {
    forceHostPlatform('darwin');
    simulateCensus([real, [12347, HELPER_LINE]]);
    expect(await towerShellpers()).toEqual([{ pid: 12345, cwd: WT }]);
  });

  it("a shellper's line whose program was not read cannot be ruled out: the look fails, naming it", async () => {
    forceHostPlatform('darwin');
    simulateCensus([real, [12349, shellperLine({ cwd: WT, socketPath: `${RUN}/shellper-2.sock` })]], { 12349: null });
    await expect(towerShellpers()).rejects.toThrow(/12349/);
  });

  it("another user's unread shellper, its socket in its own directory, never holds the removal up", async () => {
    forceHostPlatform('darwin');
    simulateCensus([real, [12350, shellperLine({ cwd: WT, socketPath: '/home/them/.codev/run/shellper-1.sock' })]], { 12350: null });
    expect(await towerShellpers()).toEqual([{ pid: 12345, cwd: WT }]);
  });
});

describe('#2201: the session holder reclaims only shellpers', () => {
  it("an agent whose prompt carries an architect's name and cwd is not reclaimed as its shellper", () => {
    forceHostPlatform('darwin');
    const architect = { workspacePath: WT, architectName: 'main' };
    expect(isOwnArchitectShellper(posixProcess(AGENT_LINE), architect)).toBe(false);
    expect(isOwnArchitectShellper(posixProcess(shellperLine({ cwd: WT, env: { CODEV_ARCHITECT_NAME: 'main' } })), architect)).toBe(true);
  });

  it("an agent whose prompt carries the Machine Manager's marker is not reclaimed as its shellper", () => {
    forceHostPlatform('darwin');
    const manager = { machineManagerHome: WT };
    expect(isOwnMachineManagerShellper(posixProcess(AGENT_LINE), manager)).toBe(false);
    expect(isOwnMachineManagerShellper(posixProcess(shellperLine({ cwd: WT, env: { CODEV_MACHINE_MANAGER: '1' } })), manager)).toBe(true);
  });

  it("the review's case, and a shellper whose program was not read, are not reclaimed", () => {
    forceHostPlatform('darwin');
    const line = shellperLine({ cwd: WT, env: { CODEV_ARCHITECT_NAME: 'main' } });
    const architect = { workspacePath: WT, architectName: 'main' };
    expect(isOwnArchitectShellper({ cmdline: line }, architect)).toBe(false);
    expect(isOwnArchitectShellper({ cmdline: `/usr/local/bin/helper launch ${line}`, program: 'helper' }, architect)).toBe(false);
  });
});
