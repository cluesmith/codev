/**
 * Spec 2041, test 15b: the session holder's machine-scope identity.
 *
 * The Machine Manager resumes its conversation the way an architect does (#1224), but has no
 * workspace and no architect name. Its own superseded shellper is proven by
 * shellper-main.js + the session id + cwd equal to its home + `CODEV_MACHINE_MANAGER=1`, and is
 * reclaimed so the conversation resumes. Any other holder of its conversation id is foreign:
 * never touched, and a fresh conversation is started.
 */

import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyArchitectSessionHolder,
  isOwnArchitectShellper,
  isOwnShellper,
  isOwnMachineManagerShellper,
  reconcileArchitectSessionHolder,
  type ProcessEntry,
} from '../servers/architect-session-holder.js';
import { resolveMachineManagerLaunch } from '../servers/machine-manager.js';
import { resolveMachineManagerShell } from '../utils/config.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { lifecycleReporterDir, LIFECYCLE_REPORTER_SETTINGS_NAME } from '../utils/lifecycle-reporter.js';
import { toShellPath } from '../utils/harness.js';
import { posixProcess } from '../../terminal/__tests__/census-fixtures.js';
import { useHostPlatform } from '../../__tests__/helpers/host-platform.js';

// POSIX fixtures (`ps` lines and their programs): the shellper identity reads them as POSIX on every host (#2201).
useHostPlatform('linux');

const SID = '2041c25f-fd66-46ed-a81c-5dfcf2295efd';
const HOME = '/Users/x/.agent-farm/site-manager';
const WS = '/Users/x/workspace';

/** A shellper-main.js argv line (as `ps` reports it) whose child runs with `env`. */
function shellperCmdline(opts: { sessionId?: string; cwd: string; env: Record<string, string>; flag?: string }): string {
  const config = {
    command: 'claude',
    args: [opts.flag ?? '--session-id', opts.sessionId ?? SID],
    cwd: opts.cwd,
    env: { ...opts.env, PATH: '/usr/bin' },
    socketPath: '/var/run/codev/s.sock',
  };
  return `/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`;
}

const machineManagerShellper = (overrides: Partial<{ sessionId: string; cwd: string; flag: string }> = {}): string =>
  shellperCmdline({ cwd: HOME, env: { CODEV_MACHINE_MANAGER: '1' }, ...overrides });
const architectShellper = (cwd = HOME): string =>
  shellperCmdline({ cwd, env: { CODEV_ARCHITECT_NAME: 'main' } });

const identity = { machineManagerHome: HOME };

describe('the Machine Manager shellper identity (Spec 2041)', () => {
  it('is ours with the marker, CODEV_MACHINE_MANAGER=1 and cwd = its home', () => {
    expect(isOwnMachineManagerShellper(posixProcess(machineManagerShellper()), identity)).toBe(true);
    expect(isOwnShellper(posixProcess(machineManagerShellper()), identity)).toBe(true);
  });

  it('is not ours with another cwd, another value, no variable, or no shellper marker', () => {
    expect(isOwnMachineManagerShellper(posixProcess(machineManagerShellper({ cwd: WS })), identity)).toBe(false);
    expect(isOwnMachineManagerShellper(posixProcess(shellperCmdline({ cwd: HOME, env: { CODEV_MACHINE_MANAGER: 'yes' } })), identity)).toBe(false);
    expect(isOwnMachineManagerShellper(posixProcess(shellperCmdline({ cwd: HOME, env: {} })), identity)).toBe(false);
    expect(isOwnMachineManagerShellper(posixProcess(`/usr/bin/claude --resume ${SID} {"CODEV_MACHINE_MANAGER":"1","cwd":"${HOME}"}`), identity)).toBe(false);
  });

  it('an architect shellper is never the Machine Manager, and the Machine Manager never an architect', () => {
    expect(isOwnMachineManagerShellper(posixProcess(architectShellper()), identity)).toBe(false);
    expect(isOwnArchitectShellper(posixProcess(machineManagerShellper()), { workspacePath: HOME, architectName: 'main' })).toBe(false);
  });
});

describe('classify and reconcile a stored Machine Manager conversation (test 15b)', () => {
  it('its own superseded shellper is reclaimable, and nothing is foreign', () => {
    const list = (): ProcessEntry[] => [
      { pid: 501, ...posixProcess(machineManagerShellper()) },
      { pid: 502, ...posixProcess(machineManagerShellper({ flag: '--resume' })) },
    ];
    expect(classifyArchitectSessionHolder({ sessionId: SID, identity, list })).toEqual({ reclaimable: [501, 502], foreign: false });
  });

  it('any other holder is foreign: a bare claude, an architect shellper, a Machine Manager shellper of another home', () => {
    for (const cmdline of [
      `/usr/bin/claude --resume ${SID}`,
      architectShellper(),
      machineManagerShellper({ cwd: '/elsewhere/site-manager' }),
    ]) {
      const list = (): ProcessEntry[] => [{ pid: 777, cmdline }];
      expect(classifyArchitectSessionHolder({ sessionId: SID, identity, list })).toEqual({ reclaimable: [], foreign: true });
    }
  });

  it('reconcile reaps its own shellper and reports the conversation free to resume', async () => {
    const reap = vi.fn(async () => {});
    const log = vi.fn();
    const result = await reconcileArchitectSessionHolder({
      sessionId: SID, identity, list: () => [{ pid: 501, ...posixProcess(machineManagerShellper()) }], reap, log,
    });
    expect(result).toEqual({ foreignHolder: false, reclaimedPids: [501] });
    expect(reap).toHaveBeenCalledWith([501]);
    expect(log.mock.calls.some(([, msg]) => String(msg).startsWith('Machine Manager session') && String(msg).includes(HOME))).toBe(true);
  });

  it('reconcile never touches a foreign holder', async () => {
    const reap = vi.fn(async () => {});
    const result = await reconcileArchitectSessionHolder({
      sessionId: SID, identity, list: () => [{ pid: 777, ...posixProcess(`/usr/bin/claude --resume ${SID}`) }], reap,
    });
    expect(result).toEqual({ foreignHolder: true, reclaimedPids: [] });
    expect(reap).not.toHaveBeenCalled();
  });
});

/** Spec 2245: the reporter's settings, installed in the test run's sandboxed agent-farm directory. */
// The harness hands --settings a forward-slash path (toShellPath, #1658): on Windows, not path.join's spelling.
const REPORTER_SETTINGS = toShellPath(path.join(lifecycleReporterDir(), LIFECYCLE_REPORTER_SETTINGS_NAME));

describe('what the launch does with that verdict (test 15b)', () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-holder-home-'));
  const mmHome = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-holder-mm-'));
  // The stored conversation exists for the Machine Manager's home, as claude would keep it.
  const store = path.join(homeDir, '.claude', 'projects', encodeClaudeProjectDir(mmHome));
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(path.join(store, `${SID}.jsonl`), '{}\n');
  const shell = resolveMachineManagerShell({ shell: { machineManager: 'claude' } });
  const role = { content: 'ROLE', file: path.join(mmHome, '.machine-manager-role.md') };

  it('reclaimed (no foreign holder): resumes the stored conversation', () => {
    const launch = resolveMachineManagerLaunch({ shell, home: mmHome, role, storedSessionId: SID, foreignHolder: false, homeDir });
    expect(launch.resumed).toBe(true);
    // Spec 2245: with the lifecycle reporter, as every Machine Manager launch carries it.
    expect(launch.args).toEqual(['--resume', SID, '--settings', REPORTER_SETTINGS]);
    expect(launch.sessionId).toBe(SID);
  });

  it('CODEV_SKIP_RESUME=1 forces a fresh conversation, as for architects (#1149)', () => {
    const saved = process.env.CODEV_SKIP_RESUME;
    process.env.CODEV_SKIP_RESUME = '1';
    try {
      const launch = resolveMachineManagerLaunch({ shell, home: mmHome, role, storedSessionId: SID, foreignHolder: false, homeDir });
      expect(launch.resumed).toBe(false);
      expect(launch.sessionId).not.toBe(SID);
      expect(launch.args).toEqual(['--session-id', launch.sessionId, '--append-system-prompt', 'ROLE', '--settings', REPORTER_SETTINGS]);
    } finally {
      if (saved === undefined) delete process.env.CODEV_SKIP_RESUME;
      else process.env.CODEV_SKIP_RESUME = saved;
    }
  });

  it('held by a foreign process: a fresh conversation, with the role, and a new id', () => {
    const launch = resolveMachineManagerLaunch({ shell, home: mmHome, role, storedSessionId: SID, foreignHolder: true, homeDir });
    expect(launch.resumed).toBe(false);
    expect(launch.sessionId).not.toBe(SID);
    expect(launch.args).toEqual(['--session-id', launch.sessionId, '--append-system-prompt', 'ROLE', '--settings', REPORTER_SETTINGS]);
  });
});
