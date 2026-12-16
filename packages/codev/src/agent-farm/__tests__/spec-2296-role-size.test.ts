/**
 * Spec 2296, Issue #2385: the Machine Manager's role must fit the command line Windows starts its agent with.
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
 * The line is built by the code that builds it at a launch: the arguments by `resolveMachineManagerLaunch`, the
 * program by `ptyCommand` on Windows for each install of Claude Code that `CreateProcess` starts directly, the line by
 * node-pty's own `argsToCommandLine`. Not measured here: the `claude.cmd` npm writes for Claude Code's native binary
 * (its `bin` is `bin/claude.exe`) is no script shim, so `ptyCommand` starts it through `cmd.exe /d /s /c`, whose own
 * limit, 8,191 characters, is not this one.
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

/**
 * The installs of Claude Code whose program `CreateProcess` starts directly: the native installer's `claude.exe`,
 * and an npm `.cmd` shim of a script, which `ptyCommand` starts as the `node.exe <entry>` it wraps.
 */
const INSTALLS = [
  {
    name: 'the native installer (claude.exe)',
    path: `${USER}\\.local\\bin`,
    files: { [`${USER}\\.local\\bin\\claude.exe`]: '' },
    program: `${USER}\\.local\\bin\\claude.exe`,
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

/**
 * The shipped role, as Tower writes it for a launch with no override, with the line endings it ships with (LF). A
 * Windows checkout with `core.autocrlf` reads it with CRLF, one character more a line on the command line; an
 * installed package has LF.
 */
function shippedRole(): { content: string; file: string } {
  const role = writeMachineManagerRole(scratch, { homeDir: path.join(scratch, 'no-override'), skeletonDir: SKELETON });
  return { ...role, content: role.content.replace(/\r\n/g, '\n') };
}

/**
 * The Machine Manager's command line on Windows, with `role`: its launch as Tower builds it for the default shell
 * (`claude`), its program as the shellper's `ptyCommand` resolves it for `install`, joined as node-pty joins it.
 */
function agentCommandLine(role: { content: string; file: string }, install: Install): string {
  const shell = resolveMachineManagerShell({});
  const launch = resolveMachineManagerLaunch({ shell, home: scratch, role, storedSessionId: null });
  expect(launch.args).toContain(role.content);
  windowsHost.files = new Map(Object.entries(install.files).map(([file, text]) => [file.toLowerCase(), text]));
  vi.mocked(isWindows).mockReturnValueOnce(true);
  try {
    const env = { PATH: `C:\\Windows\\System32;${install.path}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    const pty = ptyCommand(splitCommand(shell.command).command, launch.args, env);
    // A program CreateProcess starts directly, not cmd.exe, whose own limit is not this one.
    expect(pty.file.toLowerCase()).toBe(install.program.toLowerCase());
    return argsToCommandLine(pty.file, pty.args);
  } finally {
    windowsHost.files = null;
  }
}

/** `role` with `extra` more characters, none of which the command line escapes. */
function grown(role: { content: string; file: string }, extra: number): { content: string; file: string } {
  return { ...role, content: role.content + 'x'.repeat(extra) };
}

describe("Spec 2296, #2385: the Machine Manager's role fits the command line Windows starts its agent with", () => {
  const role = shippedRole();

  describe.each(INSTALLS)('$name', (install) => {
    it('fits as shipped', () => {
      const line = agentCommandLine(role, install);
      // On the Windows runner this is the figure that counts; printed so a run says how much room is left.
      console.log(`[spec-2296 role size] ${install.name}: role ${role.content.length} chars as shipped (LF); `
        + `the agent's command line ${line.length} of ${LONGEST_LINE}; room left ${LONGEST_LINE - line.length}`);
      expect(line.length, `the agent's command line is ${line.length} characters, with a ${role.content.length}-character role`)
        .toBeLessThanOrEqual(LONGEST_LINE);
    });

    it('catches a role one character past the room', () => {
      const room = LONGEST_LINE - agentCommandLine(role, install).length;
      expect(room, 'the shipped role leaves no room (see "fits as shipped")').toBeGreaterThanOrEqual(0);
      expect(agentCommandLine(grown(role, room), install).length).toBe(LONGEST_LINE);
      expect(agentCommandLine(grown(role, room + 1), install).length).toBeGreaterThan(LONGEST_LINE);
    });

    it("fits a 17.5 KB role, which the shellper's own command line refused before #1697", () => {
      const before1697 = { ...role, content: role.content.padEnd(17_502, 'x') };
      expect(agentCommandLine(before1697, install).length).toBeLessThanOrEqual(LONGEST_LINE);
    });
  });
});
