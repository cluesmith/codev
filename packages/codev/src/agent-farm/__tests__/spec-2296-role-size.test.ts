/**
 * Spec 2296, Issues #2385 and #2389: the Machine Manager's and an architect's role must fit the command line Windows
 * starts their agent with.
 *
 * Claude Code takes the role as an argument, `--append-system-prompt <role>` (`buildRoleInjection`). Since #1697 the
 * shellper takes its launch on standard input, and its own command line holds only what identifies it; but it then
 * starts the agent through node-pty, which on Windows joins the program and every argument into one command line for
 * ConPTY's `CreateProcess`: at most 32,767 characters, the NUL that ends it included. The environment is not on that
 * line (it is the process's environment block). A role past the room left there stops the Machine Manager starting on
 * Windows while every POSIX run passes. Spec 2296 found the limit when the shellper's own line still carried the
 * launch and its environment, and a 17.5 KB role did not start on the Windows runner: so the role holds judgment, and
 * how a message reads and how `afx notify` behaves are in the afx skill, which Tower writes into its directory.
 *
 * The line is built by the code that builds it at a launch: the arguments by `resolveMachineManagerLaunch` and
 * `resolveArchitectLaunch`, the program by `ptyCommand` on Windows for each install of Claude Code, the line by
 * node-pty's own `argsToCommandLine`. Every install starts a program `CreateProcess` runs directly, never `cmd.exe`,
 * whose own limit is 8,191 characters: the native installer's `claude.exe`, the `claude.exe` named by the `claude.cmd`
 * npm writes for Claude Code's native `bin` (#2389), and the `node.exe <entry>` of an npm shim of a script.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ExecutableLookupOptions } from '@cluesmith/codev-sdk/node/executable';
import { isWindows } from '../../lib/platform.js';
import { ptyCommand } from '../../lib/pty-command.js';
import { resolveMachineManagerLaunch, splitCommand, writeMachineManagerRole } from '../servers/machine-manager.js';
import type { ArchitectLaunchSpec } from '../servers/architect-launch.js';
import { resolveArchitectLaunch } from '../servers/tower-utils.js';
import { CLAUDE_HARNESS } from '../utils/harness.js';
import { resolveMachineManagerShell } from '../utils/config.js';

/** The Windows host `ptyCommand` resolves the agent's program on, while a line is built: its files and their text. */
const windowsHost = vi.hoisted(() => ({ files: null as Map<string, string> | null }));

vi.mock('../../lib/platform.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/platform.js')>();
  return { ...real, isWindows: vi.fn(real.isWindows) };
});

vi.mock('@cluesmith/codev-sdk/node/executable', async (importOriginal) => {
  const real = await importOriginal<typeof import('@cluesmith/codev-sdk/node/executable')>();
  return {
    ...real,
    resolveSpawnable: (command: string, args?: string[], options?: ExecutableLookupOptions) => {
      const files = windowsHost.files;
      if (files === null) return real.resolveSpawnable(command, args, options);
      return real.resolveSpawnable(command, args, {
        ...options,
        isExecutableFile: (candidate) => files.has(candidate.toLowerCase()),
        readText: (file) => files.get(file.toLowerCase()) ?? null,
      });
    },
  };
});

/** node-pty's Windows command line: the one its ConPTY agent hands `CreateProcess`. */
const { argsToCommandLine } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent') as {
  argsToCommandLine(file: string, args: string[] | string): string;
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const SKELETON = path.join(REPO_ROOT, 'codev-skeleton');

/** `CreateProcess`'s `lpCommandLine`: at most 32,767 characters, its terminating NUL included. */
const WINDOWS_COMMAND_LINE_LIMIT = 32_767;

/** The longest line `CreateProcess` takes, in characters, without the NUL. */
const LONGEST_LINE = WINDOWS_COMMAND_LINE_LIMIT - 1;

const USER = 'C:\\Users\\runneradmin';
const NPM_DIR = `${USER}\\AppData\\Roaming\\npm`;
const NODE = 'C:\\Program Files\\nodejs\\node.exe';

/** The `.cmd` npm writes for a package's script entry, as `resolveSpawnable` reads it. */
function npmScriptShim(entry: string): string {
  return [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0',
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${entry}" %*`,
  ].join('\r\n');
}

/** The `.cmd` npm writes for a package's native executable, as npm wrote it for Claude Code on the Windows runner. */
function npmExecutableShim(entry: string): string {
  return [
    '@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0',
    `"%dp0%\\${entry}"   %*`, '',
  ].join('\r\n');
}

const NPM_CLAUDE_EXE = `${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;

/**
 * The installs of Claude Code, each started by a program `CreateProcess` runs directly: the native installer's
 * `claude.exe`; `npm install -g @anthropic-ai/claude-code`, whose `claude.cmd` names its native `bin/claude.exe`,
 * which `ptyCommand` starts (#2389); and an npm `.cmd` shim of a script, which `ptyCommand` starts as the
 * `node.exe <entry>` it wraps.
 */
const INSTALLS = [
  {
    name: 'the native installer (claude.exe)',
    path: `${USER}\\.local\\bin`,
    files: { [`${USER}\\.local\\bin\\claude.exe`]: '' },
    program: `${USER}\\.local\\bin\\claude.exe`,
  },
  {
    name: 'npm install -g (claude.cmd naming bin\\claude.exe)',
    path: NPM_DIR,
    files: {
      [`${NPM_DIR}\\claude.cmd`]: npmExecutableShim('node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'),
      [NPM_CLAUDE_EXE]: '',
    },
    program: NPM_CLAUDE_EXE,
  },
  {
    name: 'an npm shim of a script (node.exe <entry>)',
    path: `${NPM_DIR};C:\\Program Files\\nodejs`,
    files: {
      [`${NPM_DIR}\\claude.cmd`]: npmScriptShim('node_modules\\@anthropic-ai\\claude-code\\cli.js'),
      [`${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`]: '',
      [NODE]: '',
    },
    program: NODE,
  },
];

type Install = (typeof INSTALLS)[number];

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-role-size-'));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

type Role = { content: string; file: string };

/**
 * The Machine Manager's shipped role, as Tower writes it for a launch with no override, with the line endings it ships
 * with (LF). A Windows checkout with `core.autocrlf` reads it with CRLF, one character more a line on the command line;
 * an installed package has LF.
 */
function shippedMachineManagerRole(): Role {
  const role = writeMachineManagerRole(scratch, { homeDir: path.join(scratch, 'no-override'), skeletonDir: SKELETON });
  return { ...role, content: role.content.replace(/\r\n/g, '\n') };
}

/** The architect's shipped role, the one an architect with no override of its own launches with (LF, as above). */
function shippedArchitectRole(): Role {
  const file = path.join(SKELETON, 'roles', 'architect.md');
  return { content: fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n'), file };
}

/** An architect launched with `claude` and the Claude harness, pinned, so no config (a developer's own included) is read. */
const ARCHITECT_LAUNCH: ArchitectLaunchSpec = {
  record: { profile: 'default', command: ['claude'], harness: 'claude' },
  provider: CLAUDE_HARNESS,
  currentProvider: () => CLAUDE_HARNESS,
};

/** An architect's launch arguments as Tower builds a fresh one, with `role` as its workspace's architect role. */
function architectLaunchArgs(role: Role): string[] {
  const workspace = path.join(scratch, 'workspace');
  fs.mkdirSync(path.join(workspace, 'codev', 'roles'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'codev', 'roles', 'architect.md'), role.content);
  return resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: null, launch: ARCHITECT_LAUNCH }).args;
}

/** The agents Tower starts with their role on the command line, with their default command (`claude`). */
const AGENTS = [
  {
    name: 'the Machine Manager',
    shippedRole: shippedMachineManagerRole,
    command: () => splitCommand(resolveMachineManagerShell({}).command).command,
    launchArgs: (role: Role) =>
      resolveMachineManagerLaunch({ shell: resolveMachineManagerShell({}), home: scratch, role, storedSessionId: null }).args,
  },
  {
    name: 'an architect',
    shippedRole: shippedArchitectRole,
    command: () => 'claude',
    launchArgs: architectLaunchArgs,
  },
];

type Agent = (typeof AGENTS)[number];

/**
 * `agent`'s command line on Windows, with `role`: its launch as Tower builds it, its program as the shellper's
 * `ptyCommand` resolves it for `install`, joined as node-pty joins it.
 */
function agentCommandLine(agent: Agent, role: Role, install: Install): string {
  const args = agent.launchArgs(role);
  expect(args).toContain(role.content);
  windowsHost.files = new Map(Object.entries(install.files).map(([file, text]) => [file.toLowerCase(), text]));
  vi.mocked(isWindows).mockReturnValueOnce(true);
  try {
    const env = { PATH: `C:\\Windows\\System32;${install.path}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    const pty = ptyCommand(agent.command(), args, env);
    // A program CreateProcess starts directly, not cmd.exe, whose own limit (8,191) no role fits.
    expect(pty.file.toLowerCase()).toBe(install.program.toLowerCase());
    return argsToCommandLine(pty.file, pty.args);
  } finally {
    windowsHost.files = null;
  }
}

/** `role` with `extra` more characters, none of which the command line escapes. */
function grown(role: Role, extra: number): Role {
  return { ...role, content: role.content + 'x'.repeat(extra) };
}

describe.each(AGENTS)('Spec 2296, #2385, #2389: the role fits the command line Windows starts $name with', (agent) => {
  const role = agent.shippedRole();

  describe.each(INSTALLS)('$name', (install) => {
    it('fits as shipped', () => {
      const line = agentCommandLine(agent, role, install);
      // On the Windows runner this is the figure that counts; printed so a run says how much room is left.
      console.log(`[spec-2296 role size] ${agent.name}, ${install.name}: role ${role.content.length} chars as shipped (LF); `
        + `the agent's command line ${line.length} of ${LONGEST_LINE}; room left ${LONGEST_LINE - line.length}`);
      expect(line.length, `the agent's command line is ${line.length} characters, with a ${role.content.length}-character role`)
        .toBeLessThanOrEqual(LONGEST_LINE);
    });

    it('catches a role one character past the room', () => {
      const room = LONGEST_LINE - agentCommandLine(agent, role, install).length;
      expect(room, 'the shipped role leaves no room (see "fits as shipped")').toBeGreaterThanOrEqual(0);
      expect(agentCommandLine(agent, grown(role, room), install).length).toBe(LONGEST_LINE);
      expect(agentCommandLine(agent, grown(role, room + 1), install).length).toBeGreaterThan(LONGEST_LINE);
    });
  });
});

describe("Spec 2296: the Machine Manager's role", () => {
  const [machineManager] = AGENTS;
  const role = machineManager.shippedRole();

  it.each(INSTALLS)("fits a 17.5 KB role, which the shellper's own command line refused before #1697 ($name)", (install) => {
    const before1697 = { ...role, content: role.content.padEnd(17_502, 'x') };
    expect(agentCommandLine(machineManager, before1697, install).length).toBeLessThanOrEqual(LONGEST_LINE);
  });
});
