/**
 * Issue #1224: tests for architect session-holder detection & mint-or-reclaim.
 *
 * The critical safety property under test is NEVER-KILL-FOREIGN: only our own
 * identity-matched superseded shellper is ever reaped; a foreign holder (e.g. a
 * claude the user started by hand) is classified foreign and left untouched.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  sessionIdNeedles,
  cmdlineHoldsSession,
  isOwnArchitectShellper,
  classifyArchitectSessionHolder,
  findOwnArchitectShellpers,
  reapShellpers,
  reconcileArchitectSessionHolder,
  type ProcessEntry,
} from '../servers/architect-session-holder.js';
import { posixProcess } from '../../terminal/__tests__/census-fixtures.js';
import { useHostPlatform } from '../../__tests__/helpers/host-platform.js';

// POSIX fixtures (`ps` lines and their programs): the shellper identity reads them as POSIX on every host (#2201).
useHostPlatform('linux');

const SID = '166e1c25-fd66-46ed-a81c-5dfcf2295efd';
const WS = '/Users/x/workspace';

/** Build a realistic shellper-main.js process argv line (as `ps` reports it). */
function shellperCmdline(opts: {
  sessionId?: string;
  cwd?: string;
  architectName?: string;
  flag?: string;
}): string {
  const config = {
    command: 'claude',
    args: [opts.flag ?? '--session-id', opts.sessionId ?? SID],
    cwd: opts.cwd ?? WS,
    env: { CODEV_ARCHITECT_NAME: opts.architectName ?? 'main', PATH: '/usr/bin' },
    socketPath: '/tmp/sock/s.sock',
  };
  return `/usr/bin/node /opt/codev/dist/terminal/shellper-main.js ${JSON.stringify(config)}`;
}

/** A bare claude child's shell argv (the foreground-holder case). */
function claudeChildCmdline(sessionId = SID, flag = '--resume'): string {
  return `/usr/bin/claude ${flag} ${sessionId} --append-system-prompt xyz`;
}

describe('sessionIdNeedles / cmdlineHoldsSession (Issue #1224)', () => {
  it('matches the claude-child shell forms', () => {
    expect(cmdlineHoldsSession(`claude --session-id ${SID}`, SID)).toBe(true);
    expect(cmdlineHoldsSession(`claude --resume ${SID}`, SID)).toBe(true);
    expect(cmdlineHoldsSession(`claude --session-id=${SID}`, SID)).toBe(true);
    expect(cmdlineHoldsSession(`claude --resume=${SID}`, SID)).toBe(true);
  });

  it('matches the shellper-parent JSON argv form (the crash-loop remnant)', () => {
    // This is the form a remnant shellper carries while its child is dead.
    expect(cmdlineHoldsSession(shellperCmdline({}), SID)).toBe(true);
    expect(cmdlineHoldsSession(`x "--resume","${SID}" y`, SID)).toBe(true);
  });

  it('does not match an unrelated or bare-substring occurrence', () => {
    expect(cmdlineHoldsSession(`some/path/${SID}/file`, SID)).toBe(false);
    expect(cmdlineHoldsSession(`claude --resume other-id`, SID)).toBe(false);
    expect(sessionIdNeedles(SID)).toContain(`"--session-id","${SID}"`);
  });

  it('Issue #2252: a fork names its source after --resume and writes another conversation; it does not hold the source', () => {
    expect(cmdlineHoldsSession(`claude --resume ${SID} --fork-session`, SID)).toBe(false);
    expect(cmdlineHoldsSession(`claude --fork-session --resume=${SID}`, SID)).toBe(false);
    expect(cmdlineHoldsSession(`x "--resume","${SID}","--fork-session" y`, SID)).toBe(false);
    expect(cmdlineHoldsSession(`claude --session-id other-id --fork-session --resume ${SID}`, SID)).toBe(false);
    // The conversation a fork writes is held by it.
    expect(cmdlineHoldsSession(`claude --session-id ${SID} --fork-session --resume other-id`, SID)).toBe(true);
    // Only the flag itself: a longer word that starts with it is not.
    expect(cmdlineHoldsSession(`claude --resume ${SID} --fork-sessions`, SID)).toBe(true);
  });
});

describe('isOwnArchitectShellper (Issue #1224)', () => {
  it('is true for a shellper matching cwd + CODEV_ARCHITECT_NAME', () => {
    const line = shellperCmdline({ architectName: 'reviewer', cwd: WS });
    expect(isOwnArchitectShellper(posixProcess(line), { workspacePath: WS, architectName: 'reviewer' })).toBe(true);
  });

  it('is false for a non-shellper process (a bare claude child)', () => {
    expect(isOwnArchitectShellper(posixProcess(claudeChildCmdline()), { workspacePath: WS, architectName: 'main' })).toBe(false);
  });

  it('is false when the architect name differs', () => {
    const line = shellperCmdline({ architectName: 'reviewer' });
    expect(isOwnArchitectShellper(posixProcess(line), { workspacePath: WS, architectName: 'main' })).toBe(false);
  });

  it('is false when the cwd differs', () => {
    const line = shellperCmdline({ cwd: '/some/other/ws', architectName: 'main' });
    expect(isOwnArchitectShellper(posixProcess(line), { workspacePath: WS, architectName: 'main' })).toBe(false);
  });
});

describe('classifyArchitectSessionHolder (Issue #1224)', () => {
  const identity = { workspacePath: WS, architectName: 'main' };

  it('classifies our own superseded shellper as reclaimable', () => {
    const list = (): ProcessEntry[] => [{ pid: 18907, ...posixProcess(shellperCmdline({})) }];
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, list });
    expect(r.reclaimable).toEqual([18907]);
    expect(r.foreign).toBe(false);
  });

  it('NEVER-KILL-FOREIGN: a bare claude holding the id is foreign, not reclaimable', () => {
    const list = (): ProcessEntry[] => [{ pid: 97841, ...posixProcess(claudeChildCmdline()) }];
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, list });
    expect(r.reclaimable).toEqual([]);
    expect(r.foreign).toBe(true);
  });

  it('a shellper for a DIFFERENT identity holding the id is foreign', () => {
    const list = (): ProcessEntry[] => [
      { pid: 500, ...posixProcess(shellperCmdline({ architectName: 'someone-else' })) },
    ];
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, list });
    expect(r.reclaimable).toEqual([]);
    expect(r.foreign).toBe(true);
  });

  it('ignores processes that do not hold the session and excludes selfPid', () => {
    const list = (): ProcessEntry[] => [
      { pid: 1, ...posixProcess('node server.js') },
      { pid: 18907, ...posixProcess(shellperCmdline({})) },
      { pid: 42, ...posixProcess(shellperCmdline({})) }, // would match but is self
    ];
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, selfPid: 42, list });
    expect(r.reclaimable).toEqual([18907]);
    expect(r.foreign).toBe(false);
  });

  it('Issue #2252: a fork that names the id only as its source is not a holder; one writing the id is', () => {
    const list = (): ProcessEntry[] => [
      { pid: 300, ...posixProcess(`${claudeChildCmdline()} --fork-session`) },
      { pid: 301, ...posixProcess(`/usr/bin/claude --session-id ${SID} --fork-session --resume other-id`) },
    ];
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, list });
    expect(r).toEqual({ reclaimable: [], foreign: true, foreignPids: [301] });
  });

  it('returns no holders when the ps scan throws', () => {
    const list = () => { throw new Error('ps failed'); };
    const r = classifyArchitectSessionHolder({ sessionId: SID, identity, list });
    expect(r).toEqual({ reclaimable: [], foreign: false, foreignPids: [] });
  });
});

describe('findOwnArchitectShellpers (Issue #1224)', () => {
  it('finds our shellpers by identity regardless of the session they hold', async () => {
    const list = (): ProcessEntry[] => [
      { pid: 61274, ...posixProcess(shellperCmdline({ sessionId: 'aaa', architectName: 'C', cwd: WS })) },
      { pid: 99, ...posixProcess(shellperCmdline({ sessionId: 'bbb', architectName: 'other', cwd: WS })) },
      { pid: 12, ...posixProcess(claudeChildCmdline()) },
    ];
    const pids = await findOwnArchitectShellpers({ identity: { workspacePath: WS, architectName: 'C' }, list });
    expect(pids).toEqual([61274]);
  });
});

describe('reapShellpers (Issue #1224)', () => {
  it('SIGTERMs all, then SIGKILLs survivors, and resolves', async () => {
    const kills: Array<[number, string]> = [];
    let aliveMap: Record<number, boolean> = { 10: true, 20: true };
    const r = reapShellpers([10, 20], {
      kill: (pid, sig) => {
        kills.push([pid, sig]);
        // pid 10 dies on SIGTERM; pid 20 survives until SIGKILL
        if (sig === 'SIGTERM' && pid === 10) aliveMap[10] = false;
        if (sig === 'SIGKILL') aliveMap[pid] = false;
      },
      isAlive: (pid) => aliveMap[pid] ?? false,
      wait: async () => {},
      graceMs: 300,
      pollMs: 100,
    });
    await r;
    expect(kills).toContainEqual([10, 'SIGTERM']);
    expect(kills).toContainEqual([20, 'SIGTERM']);
    // 20 survived the grace window → escalated
    expect(kills).toContainEqual([20, 'SIGKILL']);
    // 10 died on SIGTERM → not escalated
    expect(kills).not.toContainEqual([10, 'SIGKILL']);
  });

  it('is a no-op for an empty pid list', async () => {
    const kill = vi.fn();
    await reapShellpers([], { kill, isAlive: () => false, wait: async () => {} });
    expect(kill).not.toHaveBeenCalled();
  });

  it('confirms death after SIGKILL before resolving (no resume race)', async () => {
    // The holder survives SIGTERM and even the first poll after SIGKILL, then
    // dies. reapShellpers must not resolve until it observes the death — a
    // premature return would let the caller resume while the lock is still held.
    let aliveChecks = 0;
    const kill = vi.fn();
    const waits: number[] = [];
    await reapShellpers([20], {
      kill,
      // alive for SIGTERM grace + one post-SIGKILL poll, dead thereafter.
      isAlive: () => { aliveChecks += 1; return aliveChecks <= 5; },
      wait: async (ms) => { waits.push(ms); },
      graceMs: 300,
      killGraceMs: 400,
      pollMs: 100,
    });
    expect(kill).toHaveBeenCalledWith(20, 'SIGTERM');
    expect(kill).toHaveBeenCalledWith(20, 'SIGKILL');
    // It kept polling after SIGKILL rather than returning immediately.
    expect(waits.length).toBeGreaterThan(3);
  });
});

describe('reapShellpers with an asynchronous teardown (Spec 1658)', () => {
  it('waits for each teardown to finish before polling for death', async () => {
    const order: string[] = [];
    const kill = vi.fn(async (pid: number, signal: NodeJS.Signals) => {
      await new Promise((r) => setTimeout(r, 20));
      order.push(`killed ${pid} ${signal}`);
    });
    const isAlive = vi.fn((pid: number) => {
      order.push(`probe ${pid}`);
      return false;
    });
    await reapShellpers([10, 20], { kill, isAlive, wait: async () => {} });
    expect(order.slice(0, 2).sort()).toEqual(['killed 10 SIGTERM', 'killed 20 SIGTERM']);
    expect(order.slice(2).every((step) => step.startsWith('probe'))).toBe(true);
  });

  it('still kills and polls every pid when one teardown fails, then reports the failure', async () => {
    const kill = vi.fn(async (pid: number) => {
      if (pid === 10) throw new Error('process census failed');
    });
    const isAlive = vi.fn(() => false);
    await expect(reapShellpers([10, 20], { kill, isAlive, wait: async () => {} }))
      .rejects.toThrow(/teardown incomplete: pid 10: process census failed/);
    expect(kill).toHaveBeenCalledWith(20, 'SIGTERM');
    expect(isAlive).toHaveBeenCalled();
  });
});

describe('reconcileArchitectSessionHolder when the reap fails (Spec 1658)', () => {
  it('logs it and mints fresh instead of resuming a session that may still be held', async () => {
    const list = (): ProcessEntry[] => [
      { pid: 61274, ...posixProcess(shellperCmdline({ sessionId: SID, architectName: 'main', cwd: WS })) },
    ];
    const reap = vi.fn(async () => {
      throw new Error('shellper teardown incomplete: pid 61274: process census failed');
    });
    const log = vi.fn();
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity: { workspacePath: WS, architectName: 'main' }, list, reap, log });
    expect(r).toEqual({ foreignHolder: true, reclaimedPids: [] });
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('could not be reclaimed'));
  });
});

describe('reconcileArchitectSessionHolder (Issue #1224)', () => {
  const identity = { workspacePath: WS, architectName: 'main' };

  it('foreign holder → foreignHolder:true and NEVER reaps', async () => {
    const reap = vi.fn(async () => {});
    const log = vi.fn();
    const list = (): ProcessEntry[] => [{ pid: 97841, ...posixProcess(claudeChildCmdline()) }];
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity, list, reap, log });
    expect(r.foreignHolder).toBe(true);
    expect(r.reclaimedPids).toEqual([]);
    expect(reap).not.toHaveBeenCalled(); // architect's explicit never-kill-foreign requirement
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('foreign process'));
  });

  it('own superseded shellper → reaps it and allows resume', async () => {
    const reap = vi.fn(async () => {});
    const list = (): ProcessEntry[] => [{ pid: 18907, ...posixProcess(shellperCmdline({})) }];
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity, list, reap });
    expect(r.foreignHolder).toBe(false);
    expect(r.reclaimedPids).toEqual([18907]);
    expect(reap).toHaveBeenCalledWith([18907]);
  });

  it('no holder → foreignHolder:false and no reap', async () => {
    const reap = vi.fn(async () => {});
    const list = (): ProcessEntry[] => [{ pid: 1, ...posixProcess('node server.js') }];
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity, list, reap });
    expect(r.foreignHolder).toBe(false);
    expect(r.reclaimedPids).toEqual([]);
    expect(reap).not.toHaveBeenCalled();
  });

  it('Issue #2252: a fork of the architect\'s conversation (--fork-session) is not a holder: it resumes, and nothing is reaped', async () => {
    const reap = vi.fn(async () => {});
    const log = vi.fn();
    const list = (): ProcessEntry[] => [
      { pid: 97841, ...posixProcess(`${claudeChildCmdline()} --fork-session`) },
      { pid: 97842, ...posixProcess(`/usr/bin/claude --session-id other-id --fork-session --resume ${SID}`) },
    ];
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity, list, reap, log });
    expect(r).toEqual({ foreignHolder: false, reclaimedPids: [] });
    expect(reap).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalledWith('WARN', expect.stringContaining('foreign process'));
  });

  it('a foreign holder alongside an own shellper still refuses to reap (foreign wins)', async () => {
    const reap = vi.fn(async () => {});
    const list = (): ProcessEntry[] => [
      { pid: 18907, ...posixProcess(shellperCmdline({})) },
      { pid: 97841, ...posixProcess(claudeChildCmdline()) },
    ];
    const r = await reconcileArchitectSessionHolder({ sessionId: SID, identity, list, reap });
    expect(r.foreignHolder).toBe(true);
    expect(reap).not.toHaveBeenCalled();
  });
});
