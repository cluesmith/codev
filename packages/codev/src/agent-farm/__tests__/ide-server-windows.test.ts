/**
 * Spec 1658 Phase 9: the Codev IDE server's Windows lifecycle, with the host
 * platform forced and every system seam injected.
 *
 * - Spawn goes through `ideServerSpawnable` on Windows (a JS launcher under
 *   Node, a `.cmd` shim through the shared shim resolver) and is the plain
 *   `spawn` on POSIX. The server env keeps Windows' own `Path` key.
 * - Discovery on Windows uses the shared executable resolver (`PATHEXT`).
 * - Stop kills the server's process tree on Windows: the recorded root only
 *   when a live listener descends from it (so a reused pid is never a root),
 *   any other listener as a root of its own. POSIX keeps the per-pid
 *   SIGTERM/SIGKILL loop.
 * - The Windows readiness probe is a loopback connect.
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import http from 'node:http';
import { rmSync } from 'node:fs';
import path from 'node:path';
import type { ProcessCensusEntry } from '../servers/process-census.js';

const TMP_DIR = await vi.hoisted(async () => {
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return join(tmpdir(), `ide-server-windows-${process.pid}-${Date.now()}`);
});

vi.mock('@cluesmith/codev-core/constants', async (importActual) => {
  const actual = await importActual<typeof import('@cluesmith/codev-core/constants')>();
  return { ...actual, AGENT_FARM_DIR: TMP_DIR };
});

const spawnMock = vi.hoisted(() => vi.fn());
const spawnableOnHostMock = vi.hoisted(() => vi.fn());
const findOnHostPathMock = vi.hoisted(() => vi.fn());
const portPids = vi.hoisted(() => ({ value: [] as number[] }));
const killSessionTreeMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importActual) => {
  const actual = await importActual<typeof import('node:child_process')>();
  return { ...actual, spawn: spawnMock };
});
vi.mock('../../lib/host-executable.js', async (importActual) => {
  const actual = await importActual<typeof import('../../lib/host-executable.js')>();
  return { ...actual, spawnableOnHost: spawnableOnHostMock, findOnHostPath: findOnHostPathMock };
});
vi.mock('../utils/port.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/port.js')>();
  return { ...actual, getProcessesOnPort: () => portPids.value, getProcessesOnPortAsync: async () => portPids.value };
});
vi.mock('../../lib/process-tree.js', async (importActual) => {
  const actual = await importActual<typeof import('../../lib/process-tree.js')>();
  return { ...actual, killSessionTree: killSessionTreeMock };
});
vi.mock('../servers/process-census.js', async (importActual) => {
  const actual = await importActual<typeof import('../servers/process-census.js')>();
  return { ...actual, listProcessCensus: async () => [] };
});

import {
  stopUnreadyIdeServer,
  windowsIdeRecordedServerPlan,
  isPortAccepting,
  spawnIdeServerProcess,
  stopIdeServer,
  stopWindowsIdeServer,
  windowsIdeStopRoots,
} from '../servers/ide-server.js';
import { getIdeConnectionTokenPath, readIdeRecord, writeIdeRecord, type IdeServerRecord } from '../lib/ide-record.js';
import { buildIdeServerEnv, ideServerSpawnable } from '../lib/ide-version.js';
import { resolveIdeServerPath } from '../commands/ide.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

function entry(pid: number, ppid: number, creationTime: number): ProcessCensusEntry {
  return { pid, ppid, rssKb: 1, cmdline: `proc-${pid}`, creationTime };
}

function record(pid: number, port = 8200): IdeServerRecord {
  return { prefix: '/ide/', port, serverPath: 'C:\\tools\\codev-ide-server.cmd', pid, startedAt: new Date().toISOString() };
}

const noopLog = (): void => {};

afterEach(() => {
  vi.clearAllMocks();
  spawnableOnHostMock.mockReset();
  findOnHostPathMock.mockReset();
  portPids.value = [];
});

afterAll(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('spawnIdeServerProcess', () => {
  const env = { Path: 'C:\\Windows' };
  const options = { detached: true, stdio: 'ignore' as const, env };

  it('Windows: spawns the resolved form, no console window, the arguments unaltered', () => {
    forceHostPlatform('win32');
    const longDir = `C:\\Users\\dev\\${'nested-folder\\'.repeat(20)}`;
    const args = ['--extensions-dir', `${longDir}ide-extensions`];
    expect(args[1].length).toBeGreaterThan(260);
    const resolved = { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/s', '/c', '"line"'], windowsVerbatimArguments: true };
    spawnableOnHostMock.mockReturnValue(resolved);
    spawnIdeServerProcess('C:\\tools\\codev-ide-server.cmd', args, options);
    expect(spawnableOnHostMock).toHaveBeenCalledWith('C:\\tools\\codev-ide-server.cmd', args, env);
    expect(spawnMock).toHaveBeenCalledWith(resolved.command, resolved.args, {
      ...options,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  });

  it('POSIX: the plain spawn, exactly as before', () => {
    forceHostPlatform('linux');
    spawnIdeServerProcess('/opt/codev-ide/bin/server', ['--port', '8200'], options);
    expect(spawnMock).toHaveBeenCalledWith('/opt/codev-ide/bin/server', ['--port', '8200'], options);
    expect(spawnableOnHostMock).not.toHaveBeenCalled();
  });
});

describe('ideServerSpawnable', () => {
  const env = { Path: 'C:\\Windows' };

  it('Windows: a JS launcher runs under the Node running Tower', () => {
    forceHostPlatform('win32');
    const launcher = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@cluesmith\\codev-ide\\bin\\codev-ide-server.js';
    expect(ideServerSpawnable(launcher, ['--version'], env)).toEqual({
      command: process.execPath,
      args: [launcher, '--version'],
      windowsVerbatimArguments: false,
    });
    expect(spawnableOnHostMock).not.toHaveBeenCalled();
  });

  it('Windows: a .cmd shim goes through the shim resolver', () => {
    forceHostPlatform('win32');
    const resolved = { command: 'node.exe', args: ['entry.js', '--version'], windowsVerbatimArguments: false };
    spawnableOnHostMock.mockReturnValue(resolved);
    expect(ideServerSpawnable('C:\\npm\\codev-ide-server.cmd', ['--version'], env)).toBe(resolved);
  });

  it('POSIX: as given, even a .js path (its shebang finds Node)', () => {
    forceHostPlatform('darwin');
    expect(ideServerSpawnable('/usr/lib/codev-ide/bin/server.js', ['--version'], env)).toEqual({
      command: '/usr/lib/codev-ide/bin/server.js',
      args: ['--version'],
      windowsVerbatimArguments: false,
    });
  });
});

describe('buildIdeServerEnv on Windows', () => {
  it('puts Node first under the inherited Path key, never a second PATH', () => {
    forceHostPlatform('win32');
    const nodeDir = path.dirname(process.execPath);
    const env = buildIdeServerEnv({ Path: `C:\\Windows;${nodeDir.toUpperCase()};C:\\Git\\cmd`, USERPROFILE: 'C:\\Users\\dev' });
    expect(Object.keys(env).filter((key) => key.toUpperCase() === 'PATH')).toEqual(['Path']);
    expect(env.Path).toBe(`${nodeDir};C:\\Windows;C:\\Git\\cmd`);
  });

  it('folds case-variant duplicates into one key', () => {
    forceHostPlatform('win32');
    const env = buildIdeServerEnv({ Path: 'C:\\A', PATH: 'C:\\B' });
    const keys = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH');
    expect(keys).toHaveLength(1);
    expect(env[keys[0]].split(';').slice(1)).toEqual(['C:\\A', 'C:\\B']);
  });

  it('POSIX: unchanged', () => {
    forceHostPlatform('linux');
    const nodeDir = path.dirname(process.execPath);
    // Issue #2485: a directory that is never the running Node's (a system Node lives in /usr/bin).
    const other = path.join(nodeDir, 'codev-test-not-node');
    expect(buildIdeServerEnv({ PATH: other }).PATH).toBe(`${nodeDir}${path.delimiter}${other}`);
  });
});

describe('resolveIdeServerPath on Windows', () => {
  it('looks codev-ide-server up through the shared resolver (PATHEXT)', async () => {
    forceHostPlatform('win32');
    const env = { Path: 'C:\\Users\\dev\\AppData\\Roaming\\npm', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    findOnHostPathMock.mockReturnValue('C:\\Users\\dev\\AppData\\Roaming\\npm\\codev-ide-server.cmd');
    const found = await resolveIdeServerPath({ env });
    expect(findOnHostPathMock).toHaveBeenCalledWith('codev-ide-server', env);
    expect(found).toBe('C:\\Users\\dev\\AppData\\Roaming\\npm\\codev-ide-server.cmd');
  });

  it('POSIX: the direct PATH scan, not the shared resolver', async () => {
    forceHostPlatform('linux');
    spawnableOnHostMock.mockImplementation((command: string, args: string[]) => ({ command, args, windowsVerbatimArguments: false }));
    await resolveIdeServerPath({ env: { PATH: '' }, codevRoot: TMP_DIR });
    expect(findOnHostPathMock).not.toHaveBeenCalled();
  });
});

describe('windowsIdeStopRoots', () => {
  // Tower 10 → cmd.exe 20 (recorded) → node 30 (listener) → extension host 40.
  const census = [entry(10, 1, 1000), entry(20, 10, 2000), entry(30, 20, 2100), entry(40, 30, 2200)];

  it('kills the recorded root when the listener descends from it', () => {
    const plan = windowsIdeStopRoots(census, 20, [30]);
    expect(plan.roots).toEqual([20]);
    expect(plan.targets.map((m) => m.pid).sort()).toEqual([20, 30, 40]);
  });

  it('a recorded pid with no listener under it (reused) is never a root', () => {
    // pid 20 now belongs to an unrelated process; the server is an adopted 50.
    const reused = [entry(20, 10, 9000), entry(50, 1, 3000), entry(60, 50, 3100)];
    const plan = windowsIdeStopRoots(reused, 20, [50]);
    expect(plan.roots).toEqual([50]);
    expect(plan.targets.map((m) => m.pid).sort()).toEqual([50, 60]);
  });

  it('a recorded pid that is the listener itself (npm shim, adoption) is one root', () => {
    const plan = windowsIdeStopRoots(census, 30, [30]);
    expect(plan.roots).toEqual([30]);
    expect(plan.targets.map((m) => m.pid).sort()).toEqual([30, 40]);
  });

  it('a listener missing from the census is still a root and a target', () => {
    const plan = windowsIdeStopRoots([], 20, [77]);
    expect(plan.roots).toEqual([77]);
    expect(plan.targets).toEqual([{ pid: 77, creationTime: null }]);
  });
});

describe('stopWindowsIdeServer', () => {
  beforeEach(() => {
    writeIdeRecord(record(20));
  });

  it('kills the tree, waits for every target, deletes the record', async () => {
    const alive = new Set([20, 30, 40]);
    const killTree = vi.fn(async (pid: number) => {
      if (pid === 20) {
        alive.delete(20);
        alive.delete(30);
        setTimeout(() => alive.delete(40), 50);
      }
    });
    const census = async () => [entry(20, 10, 2000), entry(30, 20, 2100), entry(40, 30, 2200)];
    const result = await stopWindowsIdeServer(record(20), [30], noopLog, {
      census,
      killTree,
      isAlive: (pid) => alive.has(pid),
    });
    expect(killTree).toHaveBeenCalledTimes(1);
    expect(killTree).toHaveBeenCalledWith(20);
    expect(alive.size).toBe(0);
    expect(result).toEqual({ stopped: true, port: 8200 });
    expect(readIdeRecord()).toBeNull();
  });

  it('a census failure falls back to the listeners and says so', async () => {
    const log = vi.fn();
    const killTree = vi.fn(async () => {});
    await stopWindowsIdeServer(record(20), [30, 31], log, {
      census: async () => {
        throw new Error('powershell unavailable');
      },
      killTree,
      isAlive: () => false,
    });
    expect(killTree.mock.calls.map((call) => call[0])).toEqual([30, 31]);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('powershell unavailable'));
  });

  it('a survivor keeps the record and fails the stop, naming it, so the stop can be retried', async () => {
    const log = vi.fn();
    const attempt = stopWindowsIdeServer(record(20), [30], log, {
      census: async () => [entry(30, 1, 2100)],
      killTree: async () => {
        throw new Error('taskkill timed out');
      },
      isAlive: (pid) => pid === 30,
    });
    await expect(attempt).rejects.toThrow(/was not stopped: process\(es\) 30 still running.*record is kept/);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('taskkill timed out'));
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('survived the tree kill: 30'));
    expect(readIdeRecord()?.pid).toBe(20);
  }, 10_000);

  it('nothing listening and the recorded pid is not ours (reused): no kill, record deleted, stopped false', async () => {
    const killTree = vi.fn(async () => {});
    const census = async () => [entry(20, 10, 9000)];
    const result = await stopWindowsIdeServer(record(20), [], noopLog, { census, killTree, isAlive: () => true });
    expect(killTree).not.toHaveBeenCalled();
    expect(result).toEqual({ stopped: false, port: 8200 });
    expect(readIdeRecord()).toBeNull();
  });

  it('nothing listening but the recorded tree is this server (port closed): killed, then the record goes', async () => {
    const tokenArg = `--connection-token-file ${getIdeConnectionTokenPath()}`;
    const census = async () => [
      { ...entry(20, 10, 2000), cmdline: `cmd.exe /d /s /c "codev-ide-server.cmd ^"${getIdeConnectionTokenPath()}^""` },
      { ...entry(30, 20, 2100), cmdline: `node.exe server.js ${tokenArg.toUpperCase()}` },
    ];
    const alive = new Set([20, 30]);
    const killTree = vi.fn(async () => {
      alive.clear();
    });
    const result = await stopWindowsIdeServer(record(20), [], noopLog, { census, killTree, isAlive: (pid) => alive.has(pid) });
    expect(killTree).toHaveBeenCalledWith(20);
    expect(result).toEqual({ stopped: true, port: 8200 });
    expect(readIdeRecord()).toBeNull();
  });

  it('a failed port query keeps the record and fails the stop; nothing is killed', async () => {
    const killTree = vi.fn(async () => {});
    const attempt = stopWindowsIdeServer(record(20), null, noopLog, { killTree });
    await expect(attempt).rejects.toThrow(/port query failed.*record is kept/);
    expect(killTree).not.toHaveBeenCalled();
    expect(readIdeRecord()?.pid).toBe(20);
  });

  it('no listener and a failed census keeps the record and fails the stop', async () => {
    const attempt = stopWindowsIdeServer(record(20), [], noopLog, {
      census: async () => {
        throw new Error('powershell unavailable');
      },
    });
    await expect(attempt).rejects.toThrow(/whether pid 20 still runs is unknown/);
    expect(readIdeRecord()?.pid).toBe(20);
  });

  it('a target pid reused during the wait is not reported as a survivor', async () => {
    let calls = 0;
    const census = async () => {
      calls += 1;
      if (calls === 1) return [entry(30, 1, 2100)];
      return [entry(30, 1, 7777)];
    };
    const result = await stopWindowsIdeServer(record(20), [30], noopLog, {
      census,
      killTree: async () => {},
      isAlive: (pid) => pid === 30,
    });
    expect(result).toEqual({ stopped: true, port: 8200 });
    expect(readIdeRecord()).toBeNull();
  }, 10_000);
});

describe('stopUnreadyIdeServer on Windows', () => {
  const snapshot = { rootPid: 20, members: [{ pid: 20, creationTime: 2000 }] };

  it('reports stopped only once the snapshot has exited', async () => {
    forceHostPlatform('win32');
    const waitExit = vi.fn(async () => true);
    const stopped = await stopUnreadyIdeServer(20, noopLog, { killTree: async () => ({ signaled: true, snapshot }), waitExit });
    expect(stopped).toBe(true);
    expect(waitExit).toHaveBeenCalledWith(20, snapshot, expect.any(Number));
  });

  it('a tree that outlives the kill (taskkill failed silently) is reported not stopped', async () => {
    forceHostPlatform('win32');
    const log = vi.fn();
    const stopped = await stopUnreadyIdeServer(20, log, { killTree: async () => ({ signaled: true, snapshot }), waitExit: async () => false });
    expect(stopped).toBe(false);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('outlived the kill'));
  });

  it('a kill that throws is reported not stopped', async () => {
    forceHostPlatform('win32');
    const stopped = await stopUnreadyIdeServer(20, noopLog, {
      killTree: async () => {
        throw new Error('census unavailable');
      },
    });
    expect(stopped).toBe(false);
  });
});

describe('windowsIdeRecordedServerPlan', () => {
  it('matches a token path that cmd.exe ^-escaped on the root line', () => {
    const token = 'C:\\Users\\Tom & Jerry\\.agent-farm\\ide-connection-token';
    const census = [{ ...entry(20, 10, 2000), cmdline: 'cmd.exe /d /s /c "x.cmd ^"--connection-token-file^" ^"C:\\Users\\Tom ^& Jerry\\.agent-farm\\ide-connection-token^""' }];
    expect(windowsIdeRecordedServerPlan(census, 20, token).roots).toEqual([20]);
  });
});

describe('stopIdeServer routing', () => {
  it('Windows: tree kill, no signals', async () => {
    forceHostPlatform('win32');
    writeIdeRecord(record(999_990));
    portPids.value = [999_991];
    const signal = vi.spyOn(process, 'kill');
    await stopIdeServer(noopLog);
    expect(killSessionTreeMock).toHaveBeenCalledWith(999_991);
    expect(signal.mock.calls.filter((call) => call[1] === 'SIGTERM' || call[1] === 'SIGKILL')).toEqual([]);
    signal.mockRestore();
  });

  it('POSIX: SIGTERM per listener pid, no tree kill', async () => {
    forceHostPlatform('linux');
    writeIdeRecord(record(999_990));
    portPids.value = [999_991];
    const signal = vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
      if (sig === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      return true;
    }) as typeof process.kill);
    await stopIdeServer(noopLog);
    expect(signal).toHaveBeenCalledWith(999_991, 'SIGTERM');
    expect(killSessionTreeMock).not.toHaveBeenCalled();
    signal.mockRestore();
  });
});

describe('isPortAccepting', () => {
  it('true for a listening loopback port, false once it closes', async () => {
    const server = http.createServer((_req, res) => res.end());
    const port = await new Promise<number>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr !== 'string') resolve(addr.port);
      });
    });
    expect(await isPortAccepting(port)).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await isPortAccepting(port)).toBe(false);
  });
});
