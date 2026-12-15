/**
 * #1697: the shellper's launch contract (`shellper-launch.ts`), both ends, and the readers of a
 * shellper's command line on both shapes.
 *
 * - The command line holds the identity, cwd, and of the launch only what the allowlist names.
 * - The shellper's end reads the whole launch from standard input and refuses anything else:
 *   no document, a malformed one, a wrong field, a stream error, a deadline.
 * - Every reader finds a shellper by its new-shape command line as it does by the old one (a
 *   shellper started before the upgrade): scope, recorded socket, cleanup's cwd, own-shellper
 *   reclaim, holder placement, the Windows session job. The real-spawn files prove it on a real
 *   process.
 */

import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import {
  parseShellperLaunch,
  readShellperLaunch,
  shellperCommandLineConfig,
  writeShellperLaunch,
  type ShellperIdentity,
  type ShellperLaunch,
} from '../shellper-launch.js';
import { isShellperInScope, isShellperOnSocket, shellperTeardownIdentities } from '../shellper-cmdline.js';
import { windowsShellperCmdline } from './windows-cmdline-fixtures.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { shellperCwd } from '../../agent-farm/lib/worktree-users.js';
import {
  classifyArchitectSessionHolder,
  isOwnMachineManagerShellper,
  placeSessionHolders,
} from '../../agent-farm/servers/architect-session-holder.js';
import { sessionJobName } from '../../lib/platform/windows/job-objects.js';

const LAUNCH: ShellperLaunch = {
  command: 'claude',
  args: ['--model', 'opus', 'MARKER_ARG_1697', '--resume', 'sess-1697'],
  cwd: '/ws/project',
  env: { PATH: '/usr/bin', MARKER_VAR_1697: 'marker-value-1697', CODEV_ARCHITECT_NAME: 'main' },
  cols: 80,
  rows: 24,
};

describe('#1697 shellperCommandLineConfig: the allowlist', () => {
  it('keeps the identity and cwd, and nothing else of args or env but the allowlist', () => {
    const config = shellperCommandLineConfig({ socketPath: '/run/s.sock' }, LAUNCH);
    expect(JSON.parse(config)).toEqual({
      cwd: '/ws/project',
      env: { CODEV_ARCHITECT_NAME: 'main' },
      args: ['--resume', 'sess-1697'],
      socketPath: '/run/s.sock',
    });
    expect(config).not.toContain('marker-value-1697');
    expect(config).not.toContain('MARKER_ARG_1697');
  });

  it('keeps each session flag with its id, the joined form, and every identity variable that is set', () => {
    const config = JSON.parse(shellperCommandLineConfig({ socketPath: '/run/s.sock' }, {
      cwd: '/home/mm',
      args: ['--resume', 'a', '--fork-session', '--session-id', 'b', '--resume=c', '--session-id'],
      env: { CODEV_MACHINE_MANAGER: '1', CODEV_SITE_MANAGER: '1', CODEV_ARCHITECT_NAME: '' },
    }));
    expect(config.args).toEqual(['--resume', 'a', '--session-id', 'b', '--resume=c']);
    expect(config.env).toEqual({ CODEV_MACHINE_MANAGER: '1', CODEV_SITE_MANAGER: '1' });
  });

  it('has no args or env when the allowlist finds nothing, and carries the Windows identity fields', () => {
    const identity: ShellperIdentity = { socketPath: '\\\\.\\pipe\\codev-x', socketDir: 'C:\\run', sessionId: 's1', deferPty: true };
    expect(JSON.parse(shellperCommandLineConfig(identity, { cwd: 'C:\\ws', args: ['-l'], env: { PATH: 'x' } })))
      .toEqual({ cwd: 'C:\\ws', socketPath: '\\\\.\\pipe\\codev-x', socketDir: 'C:\\run', sessionId: 's1', deferPty: true });
  });
});

describe('#1697 the launch on standard input', () => {
  it('reads back exactly what Tower wrote: a 40 KB argument list and a 40 KB environment', async () => {
    const launch: ShellperLaunch = { ...LAUNCH, args: ['a'.repeat(40_000)], env: { BIG: 'b'.repeat(40_000) }, replayBufferLines: 100 };
    const pipe = new PassThrough();
    const read = readShellperLaunch(pipe, 1_000);
    writeShellperLaunch(pipe, launch, (err) => { throw err; });
    expect(await read).toEqual(launch);
  });

  it('passes a failed write to its error handler', () => {
    const errors: string[] = [];
    const stdin = new PassThrough();
    writeShellperLaunch(stdin, LAUNCH, (err) => errors.push(err.message));
    stdin.emit('error', new Error('write EPIPE'));
    expect(errors).toEqual(['write EPIPE']);
  });

  it('passes a spawn that gave no standard input to its error handler', () => {
    const errors: string[] = [];
    writeShellperLaunch(null, LAUNCH, (err) => errors.push(err.message));
    expect(errors).toEqual(['the shellper has no standard input']);
  });

  it('waits on while the document arrives in parts, each within the deadline', async () => {
    const pipe = new PassThrough();
    const read = readShellperLaunch(pipe, 80);
    const text = JSON.stringify(LAUNCH);
    for (let at = 0; at < text.length; at += 20) {
      pipe.write(text.slice(at, at + 20));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    pipe.end();
    expect(await read).toEqual(LAUNCH);
  });

  it('refuses no document', async () => {
    const pipe = new PassThrough();
    const read = readShellperLaunch(pipe, 1_000);
    pipe.end();
    await expect(read).rejects.toThrow('no launch document on standard input');
  });

  it('refuses a document that is not JSON', () => {
    expect(() => parseShellperLaunch('{"command":')).toThrow(/^the launch document on standard input is not JSON/);
  });

  it('refuses a document that is not an object', () => {
    expect(() => parseShellperLaunch('["claude"]')).toThrow('the launch document is not a JSON object');
  });

  it('refuses a document with a missing or wrong field, naming each', () => {
    const { cols: _cols, ...noCols } = LAUNCH;
    expect(() => parseShellperLaunch(JSON.stringify({ ...noCols, args: 'claude', env: { A: 1 }, replayBufferBytes: -1 })))
      .toThrow('the launch document has no valid args, env, cols, replayBufferBytes');
    expect(() => parseShellperLaunch(JSON.stringify({ ...LAUNCH, command: '' }))).toThrow('the launch document has no valid command');
  });

  it('refuses when standard input cannot be read', async () => {
    const pipe = new PassThrough();
    const read = readShellperLaunch(pipe, 1_000);
    pipe.destroy(new Error('EBADF'));
    await expect(read).rejects.toThrow('standard input could not be read (EBADF)');
  });

  it('refuses when nothing arrives by the deadline', async () => {
    await expect(readShellperLaunch(new PassThrough(), 50)).rejects.toThrow('no launch document on standard input within 50 ms');
  });

  it('refuses when the document stops arriving before its end', async () => {
    const pipe = new PassThrough();
    const read = readShellperLaunch(pipe, 50);
    pipe.write('{"command":"claude"');
    await expect(read).rejects.toThrow('the launch document on standard input stopped arriving (nothing for 50 ms before its end)');
  });
});

/** The command line a shellper started before #1697 carries: the whole launch. */
function oldShape(identity: ShellperIdentity, launch: ShellperLaunch): string {
  return JSON.stringify({ command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env, cols: launch.cols, rows: launch.rows, ...identity });
}

const SHAPES = [
  ['new shape (#1697)', shellperCommandLineConfig],
  ['old shape (started before the upgrade)', oldShape],
] as const;

describe('#1697 every reader finds a shellper by either command-line shape', () => {
  for (const [shape, configOf] of SHAPES) {
    it(`POSIX, ${shape}: scope, recorded socket, cleanup's cwd, own-shellper reclaim, holder placement`, () => {
      forceHostPlatform('linux');
      const config = configOf({ socketPath: '/run/s.sock' }, LAUNCH);
      const entry = { pid: 4242, ppid: 1, rssKb: 1, program: 'node', cmdline: `/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${config}` };

      expect(isShellperInScope(entry, '/run')).toBe(true);
      expect(isShellperOnSocket(entry, '/run/s.sock')).toBe(true);
      expect(shellperCwd(entry, 'posix')).toBe('/ws/project');
      const identity = { workspacePath: '/ws/project', architectName: 'main' };
      expect(classifyArchitectSessionHolder({ sessionId: 'sess-1697', identity, list: () => [entry] }))
        .toEqual({ reclaimable: [4242], foreign: false, foreignPids: [] });
      expect(placeSessionHolders({ sessionId: 'sess-1697', entries: [entry], agents: { pids: new Set() }, windows: false })).toBe('agent');
    });

    it(`POSIX, ${shape}: the Machine Manager's own shellper`, () => {
      forceHostPlatform('linux');
      const launch = { ...LAUNCH, cwd: '/home/me/.codev/manager', env: { PATH: '/usr/bin', CODEV_MACHINE_MANAGER: '1' } };
      const entry = { pid: 4343, program: 'node', cmdline: `node /opt/codev/dist/terminal/shellper-main.js ${configOf({ socketPath: '/run/m.sock' }, launch)}` };
      expect(isOwnMachineManagerShellper(entry, { machineManagerHome: '/home/me/.codev/manager' })).toBe(true);
    });

    it(`Windows, ${shape}: scope, cleanup's cwd, the session job, own-shellper reclaim`, () => {
      forceHostPlatform('win32');
      const launch = { ...LAUNCH, cwd: 'C:\\Users\\me\\ws' };
      const identity: ShellperIdentity = { socketPath: '\\\\.\\pipe\\codev-shellper-x', socketDir: 'C:\\Users\\me\\.codev\\run', sessionId: 's-1697', deferPty: true };
      const entry = { pid: 5151, ppid: 1, rssKb: 1, cmdline: windowsShellperCmdline(JSON.parse(configOf(identity, launch)) as Record<string, unknown>) };

      expect(isShellperInScope(entry, 'C:\\Users\\me\\.codev\\run')).toBe(true);
      expect(shellperCwd(entry, 'win32')).toBe('C:\\Users\\me\\ws');
      expect(shellperTeardownIdentities([entry], [5151]).jobNames.get(5151)).toBe(sessionJobName('s-1697'));
      expect(classifyArchitectSessionHolder({ sessionId: 'sess-1697', identity: { workspacePath: 'C:\\Users\\me\\ws', architectName: 'main' }, list: () => [entry] }).reclaimable)
        .toEqual([5151]);
    });
  }
});
