/**
 * Spec 1658 Phase 3: session-tree teardown (`lib/process-tree.ts`).
 *
 * POSIX: `killSessionTree` reads the process table first and signals the
 * root's group and each descendant outside it (#1813); `waitForTreeExit`
 * probes the group.
 * Windows (seam forced, injected census/taskkill/kill): the descendant
 * snapshot is taken before the kill, recorded descendants that `taskkill /T`
 * missed are killed explicitly, a reused PID (creation-time mismatch) is
 * spared, and a census failure surfaces as an error.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { collectTree } from '../lib/platform/windows/process-tree.js';
import { START_TIME_PRECISION_MS } from '../lib/platform/posix/processes.js';
import { killSessionTree, waitForTreeExit, TreeTableUnreadableError, type TreeSnapshot } from '../lib/process-tree.js';
import type { ProcessCensusEntry } from '../agent-farm/servers/process-census.js';
import { forceHostPlatform } from './helpers/host-platform.js';

afterEach(() => {
  vi.useRealTimers();
});

function esrch(): Error {
  return Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
}

function entry(pid: number, ppid: number, creationTime: number): ProcessCensusEntry {
  return { pid, ppid, rssKb: 0, cmdline: `proc-${pid}`, creationTime };
}

describe('killSessionTree on POSIX', () => {
  beforeEach(() => {
    forceHostPlatform('linux');
  });

  /** Every process started at this time, well before any table read. */
  const STARTED = 1_000;
  const startedLongAgo = async () => STARTED;
  /** A process table holding only processes outside the tree. */
  const noDescendants = async () => [{ pid: 1, ppid: 0, pgid: 1 }];

  it('sends SIGTERM, then SIGCONT, to the process group and nothing else when the root has no descendants', async () => {
    const kill = vi.fn();
    const result = await killSessionTree(4321, { kill, groupTable: noDescendants, startTime: startedLongAgo });
    expect(kill.mock.calls).toEqual([[-4321, 'SIGTERM'], [-4321, 'SIGCONT']]);
    expect(result).toEqual({ signaled: true, snapshot: { rootPid: 4321, members: [] } });
  });

  it('reads the process table before it sends any signal (#1813)', async () => {
    const kill = vi.fn();
    let signalledBeforeRead = true;
    const groupTable = vi.fn(async () => {
      signalledBeforeRead = kill.mock.calls.length > 0;
      return [];
    });
    await killSessionTree(4321, { kill, groupTable, startTime: startedLongAgo });
    expect(groupTable).toHaveBeenCalledTimes(1);
    expect(signalledBeforeRead).toBe(false);
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
  });

  it('signals each group a descendant leads and each descendant in no signalled group, once each (#1813)', async () => {
    const table = [
      { pid: 100, ppid: 1, pgid: 100 }, // the root, leading its group
      { pid: 101, ppid: 100, pgid: 101 }, // its PTY child: a session (so a group) of its own
      { pid: 102, ppid: 101, pgid: 101 }, // in the PTY child's group
      { pid: 103, ppid: 102, pgid: 103 }, // set a group of its own
      { pid: 104, ppid: 101, pgid: 100 }, // in the root's group
      { pid: 105, ppid: 102, pgid: 900 }, // in a group whose leader is not in the tree
      { pid: 200, ppid: 1, pgid: 200 }, // not in the tree
      { pid: 201, ppid: 200, pgid: 200 }, // not in the tree
    ];
    const kill = vi.fn();
    const result = await killSessionTree(100, { kill, groupTable: async () => table, startTime: startedLongAgo });

    const sent = kill.mock.calls.filter(([, signal]) => signal === 'SIGTERM').map(([target]) => target);
    expect(sent).toEqual([-100, -101, -103, 105]);
    const continued = kill.mock.calls.filter(([, signal]) => signal === 'SIGCONT').map(([target]) => target);
    expect(continued).toEqual(sent);
    expect(result.signaled).toBe(true);
    expect(result.snapshot).toEqual({
      rootPid: 100,
      members: [101, 102, 104, 103, 105].map((pid) => ({ pid, creationTime: STARTED })),
    });
  });

  it('never signals a descendant whose pid another process took after the table read, or one that exited (#1813)', async () => {
    const first = [
      { pid: 100, ppid: 1, pgid: 100 },
      { pid: 101, ppid: 100, pgid: 101 }, // its pid is taken by an unrelated process before the second read
      { pid: 102, ppid: 100, pgid: 102 }, // exited: no start time
      { pid: 103, ppid: 100, pgid: 103 }, // still the process the table showed
    ];
    // The second read shows the truth: 101 now belongs to a process outside the tree, leading a
    // group of its own id.
    const second = [first[0], { pid: 101, ppid: 1, pgid: 101 }, first[3]];
    const startTime = vi.fn(async (pid: number) => (pid === 101 ? Date.now() + 60_000 : pid === 102 ? null : STARTED));
    const kill = vi.fn();
    const groupTable = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const result = await killSessionTree(100, { kill, groupTable, startTime });

    expect(startTime.mock.calls.map(([pid]) => pid).sort()).toEqual([101, 102, 103]);
    const targets = kill.mock.calls.map(([target]) => target);
    expect(targets).not.toContain(-101);
    expect(targets).not.toContain(101);
    expect(targets).not.toContain(-102);
    expect(targets).not.toContain(102);
    expect(targets).toContain(-103);
    // 101 is recorded, never signalled: the caller's wait reports it if it is still there.
    expect(result.snapshot.members).toEqual([{ pid: 101, creationTime: expect.any(Number) }, { pid: 103, creationTime: STARTED }]);
  });

  describe('proof that a pid is of the tree (#1813)', () => {
    // macOS reads a start time to the whole second and Linux to whole-second boot time plus
    // ticks, so either can read up to START_TIME_PRECISION_MS early: a process that took a pid
    // after the read, in the same second, can read as started before it.
    const NOW = 1_800_000_000_500;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
    });

    it('signals a descendant the second read shows under the root, however young: it is of the tree now', async () => {
      const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }, { pid: 102, ppid: 101, pgid: 102 }];
      const kill = vi.fn();
      await killSessionTree(100, { kill, groupTable: async () => table, startTime: async () => NOW - 400 });
      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, -101, -102]);
    });

    it('signals a descendant the second read shows under the root even when its start time could not be read', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(NOW);
      // A failed ps or /proc read leaves 101's start time unknown; the PTY child is still there.
      const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }, { pid: 102, ppid: 101, pgid: 102 }];
      const kill = vi.fn();
      const result = await killSessionTree(100, {
        kill,
        escalateAfterMs: 5000,
        groupTable: async () => table,
        startTime: async (pid) => (pid === 101 ? null : NOW - 5_000),
      });
      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, -101, -102]);
      // Recorded without a start time, so the caller's wait follows it while it answers.
      expect(result.snapshot.members).toEqual([{ pid: 101, creationTime: null }, { pid: 102, creationTime: NOW - 5_000 }]);

      kill.mockClear();
      await vi.advanceTimersByTimeAsync(5000);
      // No proof of identity: never SIGKILLed by its pid, only through the root's group.
      const sigkills = kill.mock.calls.filter(([, s]) => s === 'SIGKILL').map(([target]) => target);
      expect(sigkills).not.toContain(101);
      expect(sigkills).not.toContain(-101);
      expect(sigkills).toContain(-102);
    });

    it('signals the group a descendant set between the reads, not the one it left', async () => {
      const first = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 100 }];
      const second = [first[0], { pid: 101, ppid: 100, pgid: 101 }]; // setpgrp or setsid in between
      const kill = vi.fn();
      const groupTable = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      await killSessionTree(100, { kill, groupTable, startTime: async () => NOW - 400 });
      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, -101]);
    });

    it('signals an own-session descendant reparented between the reads only when its start time proves it', async () => {
      // An intermediate parent (101) exits between the reads: its own-session children are
      // reparented, each leading a group of its own id, as a process that took the pid would.
      const first = [
        { pid: 100, ppid: 1, pgid: 100 },
        { pid: 101, ppid: 100, pgid: 100 },
        { pid: 102, ppid: 101, pgid: 102 }, // old: proven the descendant
        { pid: 103, ppid: 101, pgid: 103 }, // same second as the read: proves nothing
      ];
      const second = [first[0], { pid: 102, ppid: 1, pgid: 102 }, { pid: 103, ppid: 1, pgid: 103 }];
      const starts = new Map([[101, NOW - 5_000], [102, NOW - 5_000], [103, NOW - 400]]);
      const kill = vi.fn();
      const groupTable = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      const result = await killSessionTree(100, { kill, groupTable, startTime: async (pid) => starts.get(pid) ?? null });

      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, -102]);
      expect(result.snapshot.members.map((m) => m.pid)).toEqual([102, 103]);
    });

    it('signals a descendant reparented into a recorded group by its pid only when its start time is clearly older than the read', async () => {
      const first = [
        { pid: 100, ppid: 1, pgid: 100 },
        { pid: 101, ppid: 100, pgid: 101 },
        { pid: 102, ppid: 101, pgid: 101 }, // same second as the read: could be a process that reused 102
        { pid: 103, ppid: 101, pgid: 101 }, // exactly the precision older: identified
        { pid: 104, ppid: 101, pgid: 101 }, // a millisecond short of it
      ];
      // 101 exited; its children were reparented and are still members of its group.
      const second = [first[0], ...first.slice(2).map((row) => ({ ...row, ppid: 1 }))];
      const starts = new Map([
        [101, NOW - 5_000],
        [102, NOW - 400],
        [103, NOW - START_TIME_PRECISION_MS],
        [104, NOW - START_TIME_PRECISION_MS + 1],
      ]);
      const kill = vi.fn();
      const groupTable = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      const result = await killSessionTree(100, { kill, groupTable, startTime: async (pid) => starts.get(pid) ?? null });

      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, 103]);
      // The others are recorded all the same, for the caller's wait.
      expect(result.snapshot.members.map((m) => m.pid)).toEqual([102, 103, 104]);
    });

    it('never SIGKILLs at escalation a member whose start time fell in the same second as the read', async () => {
      vi.useFakeTimers({ now: NOW });
      const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }, { pid: 102, ppid: 100, pgid: 102 }];
      const starts = new Map([[101, NOW - 400], [102, NOW - 5_000]]);
      const kill = vi.fn();
      await killSessionTree(100, { kill, escalateAfterMs: 5000, groupTable: async () => table, startTime: async (pid) => starts.get(pid) ?? null });
      kill.mockClear();

      await vi.advanceTimersByTimeAsync(5000);

      // Same start time is no proof for 101: an unrelated process started in that second reads the same.
      expect(kill.mock.calls.filter(([, s]) => s === 'SIGKILL').map(([target]) => target)).toEqual([-100, -102, 102]);
    });

    it('leaves a descendant the second table read no longer ties to the tree, and keeps one reparented in a recorded group', async () => {
      const first = [
        { pid: 100, ppid: 1, pgid: 100 },
        { pid: 101, ppid: 100, pgid: 101 },
        { pid: 102, ppid: 101, pgid: 101 },
        { pid: 103, ppid: 100, pgid: 103 },
        { pid: 104, ppid: 100, pgid: 100 },
      ];
      const second = [
        { pid: 100, ppid: 1, pgid: 100 },
        // 101 exited. 102, its child, was reparented and is still a member of 101's group.
        { pid: 102, ppid: 1, pgid: 101 },
        // 103 is no longer under the root and leads a group of its id: reparented, or an
        // unrelated process that took the pid. Its start time, old enough, says which.
        { pid: 103, ppid: 1, pgid: 103 },
        // 104 left the root's parent links but is still in the root's group.
        { pid: 104, ppid: 1, pgid: 100 },
      ];
      const groupTable = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      const kill = vi.fn();
      const result = await killSessionTree(100, { kill, groupTable, startTime: startedLongAgo });

      expect(groupTable).toHaveBeenCalledTimes(2);
      expect(kill.mock.calls.filter(([, s]) => s === 'SIGTERM').map(([target]) => target)).toEqual([-100, -103, 102]);
      expect(result.snapshot.members.map((m) => m.pid)).toEqual([103, 104, 102]);
    });

    it('reads the second table after the start times', async () => {
      const order: string[] = [];
      const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }];
      await killSessionTree(100, {
        kill: vi.fn(),
        groupTable: async () => (order.push('table'), table),
        startTime: async () => (order.push('start'), STARTED),
      });
      expect(order).toEqual(['table', 'start', 'table']);
    });

    it('rejects as an unreadable table when the second read fails, having signalled only the group', async () => {
      const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }];
      const groupTable = vi.fn().mockResolvedValueOnce(table).mockRejectedValueOnce(new Error('ps failed'));
      const kill = vi.fn();
      const result = killSessionTree(100, { kill, groupTable, startTime: startedLongAgo });
      await expect(result).rejects.toBeInstanceOf(TreeTableUnreadableError);
      expect(kill.mock.calls).toEqual([[-100, 'SIGTERM'], [-100, 'SIGCONT']]);
    });
  });

  it('escalates only through the root target its first signal reached (#1813)', async () => {
    vi.useFakeTimers();
    const table = [{ pid: 600, ppid: 1, pgid: 600 }, { pid: 601, ppid: 600, pgid: 601 }];
    // The root and its group are gone; a descendant in a group of its own is still there.
    const kill = vi.fn((target: number, signal: NodeJS.Signals | 0) => {
      if ((target === -600 || target === 600) && signal !== 0) throw esrch();
    });
    await killSessionTree(600, { kill, escalateAfterMs: 5000, fallbackToPid: true, groupTable: async () => table, startTime: startedLongAgo });
    kill.mockClear();

    await vi.advanceTimersByTimeAsync(5000);

    expect(kill.mock.calls.filter(([, s]) => s === 'SIGKILL').map(([target]) => target)).toEqual([-601, 601]);
  });

  it('cancels a pending escalation when the caller aborts it', async () => {
    vi.useFakeTimers();
    const kill = vi.fn();
    const cancel = new AbortController();
    await killSessionTree(500, { kill, escalateAfterMs: 5000, cancelEscalation: cancel.signal, groupTable: noDescendants, startTime: startedLongAgo });
    cancel.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kill.mock.calls).toEqual([[-500, 'SIGTERM'], [-500, 'SIGCONT']]);
  });

  it('sends no SIGCONT after SIGKILL', async () => {
    const kill = vi.fn();
    const table = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 101, ppid: 100, pgid: 101 }];
    await killSessionTree(100, { kill, signal: 'SIGKILL', groupTable: async () => table, startTime: startedLongAgo });
    expect(kill.mock.calls).toEqual([[-100, 'SIGKILL'], [-101, 'SIGKILL']]);
  });

  it('still signals the group, then rejects, when the process table cannot be read (#1813)', async () => {
    const kill = vi.fn();
    const groupTable = async () => {
      throw new Error('ps failed: timed out');
    };
    const result = killSessionTree(4321, { kill, groupTable, startTime: startedLongAgo });
    await expect(result).rejects.toThrow('could not read the process table, so only the process group of 4321 was signalled: ps failed: timed out');
    // What was signalled travels with the error, for a caller that counts or waits on it.
    await expect(result).rejects.toBeInstanceOf(TreeTableUnreadableError);
    await expect(result).rejects.toMatchObject({ signaled: true, snapshot: { rootPid: 4321, members: [] } });
    expect(kill.mock.calls).toEqual([[-4321, 'SIGTERM'], [-4321, 'SIGCONT']]);
  });

  it('says nothing was signalled when the process table cannot be read and the root is gone (#1813)', async () => {
    const kill = vi.fn(() => {
      throw esrch();
    });
    const groupTable = async () => {
      throw new Error('ps failed: timed out');
    };
    const result = killSessionTree(4321, { kill, groupTable, startTime: startedLongAgo });
    await expect(result).rejects.toThrow('could not read the process table, so nothing was signalled (process 4321 is gone): ps failed: timed out');
    await expect(result).rejects.toMatchObject({ signaled: false });
  });

  it('falls back to the single pid when the group signal fails, only if asked', async () => {
    const groupFails = vi.fn((pid: number) => {
      if (pid < 0) throw esrch();
    });
    const withFallback = await killSessionTree(77, { kill: groupFails, fallbackToPid: true, groupTable: noDescendants, startTime: startedLongAgo });
    expect(groupFails.mock.calls).toEqual([[-77, 'SIGTERM'], [77, 'SIGTERM'], [77, 'SIGCONT']]);
    expect(withFallback.signaled).toBe(true);

    const noFallback = vi.fn(() => {
      throw esrch();
    });
    const without = await killSessionTree(77, { kill: noFallback, groupTable: noDescendants, startTime: startedLongAgo });
    expect(noFallback.mock.calls).toEqual([[-77, 'SIGTERM']]);
    expect(without.signaled).toBe(false);
  });

  it('escalates to a group SIGKILL after the delay, only when the first signal landed', async () => {
    vi.useFakeTimers();
    const kill = vi.fn();
    await killSessionTree(500, { kill, escalateAfterMs: 5000, groupTable: noDescendants, startTime: startedLongAgo });
    expect(kill.mock.calls).toEqual([[-500, 'SIGTERM'], [-500, 'SIGCONT']]);
    vi.advanceTimersByTime(4999);
    expect(kill).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    // The root still answers with the start time it had: it is the root, so its group goes.
    expect(kill.mock.calls).toEqual([[-500, 'SIGTERM'], [-500, 'SIGCONT'], [500, 0], [-500, 'SIGKILL']]);

    const dead = vi.fn(() => {
      throw esrch();
    });
    await killSessionTree(501, { kill: dead, escalateAfterMs: 5000, groupTable: noDescendants, startTime: startedLongAgo });
    vi.advanceTimersByTime(10_000);
    expect(dead.mock.calls).toEqual([[-501, 'SIGTERM']]);
  });

  it("does not SIGKILL a root whose pid now names a process that started at another time (#1813)", async () => {
    vi.useFakeTimers();
    let rootStart = STARTED;
    const kill = vi.fn();
    await killSessionTree(500, { kill, escalateAfterMs: 5000, groupTable: noDescendants, startTime: async () => rootStart });
    rootStart = STARTED + 4000; // the root exited, its group emptied, and another process took 500
    kill.mockClear();

    await vi.advanceTimersByTimeAsync(5000);

    expect(kill.mock.calls.filter(([, s]) => s === 'SIGKILL')).toEqual([]);
  });

  it('escalates each descendant still the process recorded, and leaves one whose pid was reused (#1813)', async () => {
    vi.useFakeTimers();
    const table = [
      { pid: 500, ppid: 1, pgid: 500 },
      { pid: 501, ppid: 500, pgid: 501 }, // still running, same start time
      { pid: 502, ppid: 500, pgid: 502 }, // still running, but its pid now belongs to another process
      { pid: 503, ppid: 500, pgid: 503 }, // exited after the first signal
    ];
    const starts = new Map([[501, STARTED], [502, STARTED], [503, STARTED]]);
    const startTime = vi.fn(async (pid: number) => starts.get(pid) ?? null);
    const kill = vi.fn((pid: number, signal: NodeJS.Signals | 0) => {
      if (signal === 0 && pid === 503) throw esrch();
    });
    await killSessionTree(500, { kill, escalateAfterMs: 5000, groupTable: async () => table, startTime });
    starts.set(502, STARTED + 1);
    kill.mockClear();

    await vi.advanceTimersByTimeAsync(5000);

    const killed = kill.mock.calls.filter(([, signal]) => signal === 'SIGKILL').map(([target]) => target);
    expect(killed).toEqual([-500, -501, 501]);
  });

  it('never consults the census or taskkill', async () => {
    const census = vi.fn(async () => []);
    const taskkill = vi.fn(async () => {});
    await killSessionTree(9, { kill: vi.fn(), census, taskkill, groupTable: noDescendants, startTime: startedLongAgo });
    expect(census).not.toHaveBeenCalled();
    expect(taskkill).not.toHaveBeenCalled();
  });
});

describe('waitForTreeExit on POSIX', () => {
  beforeEach(() => {
    forceHostPlatform('linux');
  });

  it('probes the process group with signal 0 until it is empty', async () => {
    let probes = 0;
    const kill = vi.fn(() => {
      probes++;
      if (probes >= 3) throw esrch();
    });
    const done = await waitForTreeExit(600, { rootPid: 600, members: [] }, 5000, { kill, pollMs: 1 });
    expect(done).toBe(true);
    expect(kill.mock.calls.every(([pid, signal]) => pid === -600 && signal === 0)).toBe(true);
    expect(kill).toHaveBeenCalledTimes(3);
  });

  it('resolves false when the group outlives the timeout', async () => {
    const kill = vi.fn();
    expect(await waitForTreeExit(600, { rootPid: 600, members: [] }, 20, { kill, pollMs: 5 })).toBe(false);
  });

  // #2100: a shellper's PTY child runs in a session of its own, outside the shellper's group.
  describe('members outside the group (#2100)', () => {
    /** A process table: pids alive now; the group is `-600`. */
    function table(alive: Set<number>) {
      return (pid: number) => {
        if (!alive.has(pid)) throw esrch();
      };
    }

    it('waits for a member that outlives the group, then resolves true', async () => {
      const alive = new Set([701]); // the group (-600) is already gone; the agent 701 is not
      const kill = vi.fn(table(alive));
      setTimeout(() => alive.delete(701), 60);
      const started = Date.now();
      expect(await waitForTreeExit(600, { rootPid: 600, members: [{ pid: 701, creationTime: 5 }] }, 5000, { kill, pollMs: 5, startTime: async () => 5 })).toBe(true);
      expect(Date.now() - started).toBeGreaterThanOrEqual(50);
      expect(kill).toHaveBeenCalledWith(701, 0);
    });

    it('resolves false when a member outlives the timeout', async () => {
      const kill = vi.fn(table(new Set([701])));
      expect(await waitForTreeExit(600, { rootPid: 600, members: [{ pid: 701, creationTime: 5 }] }, 30, { kill, pollMs: 5, startTime: async () => 5 })).toBe(false);
    });

    it('does not wait on a member whose pid an unrelated process reused (start time differs)', async () => {
      const kill = vi.fn(table(new Set([701])));
      const startTime = vi.fn(async () => 9); // recorded 5: another process now holds pid 701
      expect(await waitForTreeExit(600, { rootPid: 600, members: [{ pid: 701, creationTime: 5 }] }, 5000, { kill, pollMs: 5, startTime })).toBe(true);
      expect(startTime).toHaveBeenCalledWith(701);
    });

    it('a member that answers with no recorded start time is waited on until the timeout', async () => {
      const kill = vi.fn(table(new Set([701])));
      expect(await waitForTreeExit(600, { rootPid: 600, members: [{ pid: 701, creationTime: null }] }, 30, { kill, pollMs: 5, startTime: async () => 9 })).toBe(false);
    });
  });
});

describe('collectTree', () => {
  it('collects the root and its descendants through ppid links', () => {
    const census = [entry(10, 1, 100), entry(11, 10, 110), entry(12, 11, 120), entry(99, 1, 50)];
    expect(collectTree(census, 10).map((m) => m.pid)).toEqual([10, 11, 12]);
  });

  it('finds the children of a root that has already exited', () => {
    const census = [entry(11, 10, 110), entry(12, 11, 120)];
    expect(collectTree(census, 10).map((m) => m.pid)).toEqual([11, 12]);
  });

  it('skips a "child" created before its parent (the ppid names a reused pid)', () => {
    const census = [entry(10, 1, 100), entry(11, 10, 50)];
    expect(collectTree(census, 10).map((m) => m.pid)).toEqual([10]);
  });

  it('never includes the calling process', () => {
    const census = [entry(10, 1, 100), entry(process.pid, 10, 110)];
    expect(collectTree(census, 10).map((m) => m.pid)).toEqual([10]);
  });
});

describe('killSessionTree on Windows', () => {
  function windowsHarness(opts: {
    censuses: Array<ProcessCensusEntry[] | Error>;
    alive: Set<number>;
  }) {
    const events: string[] = [];
    let censusCalls = 0;
    const census = vi.fn(async () => {
      const next = opts.censuses[Math.min(censusCalls, opts.censuses.length - 1)];
      censusCalls++;
      events.push('census');
      if (next instanceof Error) throw next;
      return next;
    });
    const taskkill = vi.fn(async (pid: number) => {
      events.push(`taskkill ${pid}`);
    });
    const kill = vi.fn((pid: number, signal: NodeJS.Signals | 0) => {
      if (signal === 0) {
        if (!opts.alive.has(pid)) throw esrch();
        return;
      }
      events.push(`kill ${pid}`);
      opts.alive.delete(pid);
    });
    return { census, taskkill, kill, events };
  }

  it('snapshots the tree before taskkill, then kills a descendant taskkill missed', async () => {
    forceHostPlatform('win32');
    // root 10 -> intermediate 11 -> grandchild 12. The intermediate exits
    // after the snapshot, so taskkill /T cannot walk to 12.
    const before = [entry(10, 1, 100), entry(11, 10, 110), entry(12, 11, 120)];
    const after = [entry(12, 11, 120)];
    const h = windowsHarness({ censuses: [before, after], alive: new Set([12]) });

    const result = await killSessionTree(10, { census: h.census, taskkill: h.taskkill, kill: h.kill });

    expect(h.events).toEqual(['census', 'taskkill 10', 'census', 'kill 12']);
    expect(result.signaled).toBe(true);
    expect(result.snapshot.members.map((m) => m.pid)).toEqual([10, 11, 12]);
  });

  it('clears the recorded descendants when the root is already dead, without taskkill on its pid', async () => {
    forceHostPlatform('win32');
    const census = [entry(21, 20, 210), entry(22, 21, 220)];
    const h = windowsHarness({ censuses: [census, census], alive: new Set([21, 22]) });

    const result = await killSessionTree(20, { census: h.census, taskkill: h.taskkill, kill: h.kill });

    expect(h.events).toEqual(['census', 'census', 'kill 21', 'kill 22']);
    expect(result.signaled).toBe(true);
  });

  it('kills nothing when the root pid was reused (creation time differs from the known start)', async () => {
    forceHostPlatform('win32');
    const census = [entry(25, 1, 900_000), entry(26, 25, 900_100)];
    const h = windowsHarness({ censuses: [census], alive: new Set([25, 26]) });

    const result = await killSessionTree(25, { census: h.census, taskkill: h.taskkill, kill: h.kill, rootStartTime: 100_000 });

    expect(h.events).toEqual(['census']);
    expect(result).toEqual({ signaled: false, snapshot: { rootPid: 25, members: [] }, refused: 'reused-pid' });
  });

  it('fails closed and rejects, naming pid and cause, when the root has no creation time to check against the known start', async () => {
    forceHostPlatform('win32');
    const root: ProcessCensusEntry = { pid: 24, ppid: 1, rssKb: 0, cmdline: 'proc-24' };
    const h = windowsHarness({ censuses: [[root, entry(31, 24, 900)]], alive: new Set([24, 31]) });

    await expect(
      killSessionTree(24, { census: h.census, taskkill: h.taskkill, kill: h.kill, rootStartTime: 100_000, fallbackToPid: true }),
    ).rejects.toThrow(/pid 24 skipped: the census has no creation time/);

    // fallbackToPid does not reopen it: nothing is signaled.
    expect(h.events).toEqual(['census']);
  });

  it('accepts a root whose creation time is within tolerance of the known start', async () => {
    forceHostPlatform('win32');
    const census = [entry(27, 1, 101_500)];
    const h = windowsHarness({ censuses: [census], alive: new Set() });
    await killSessionTree(27, { census: h.census, taskkill: h.taskkill, kill: h.kill, rootStartTime: 100_000 });
    expect(h.events).toEqual(['census', 'taskkill 27']);
  });

  it('for a dead root with a known start, skips ppid matches created before it', async () => {
    forceHostPlatform('win32');
    // 29 predates the root's start: its ppid names an earlier holder of pid 28.
    const census = [entry(29, 28, 50_000), entry(30, 28, 100_500)];
    const h = windowsHarness({ censuses: [census, census], alive: new Set([29, 30]) });

    const result = await killSessionTree(28, { census: h.census, taskkill: h.taskkill, kill: h.kill, rootStartTime: 100_000 });

    expect(result.snapshot.members.map((m) => m.pid)).toEqual([30]);
    expect(h.events).toEqual(['census', 'census', 'kill 30']);
  });

  it('takes the snapshot before terminating the session job, then runs the kill pass', async () => {
    forceHostPlatform('win32');
    const census = [entry(40, 1, 100), entry(41, 40, 110)];
    const h = windowsHarness({ censuses: [census, census], alive: new Set([41]) });
    const terminateJob = vi.fn(async (name: string, rootPid: number) => {
      h.events.push(`terminate ${name} ${rootPid}`);
      return { ok: true, found: true, member: true };
    });

    const result = await killSessionTree(40, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });

    // The root is re-checked after the job round trip, before taskkill.
    expect(h.events).toEqual(['census', 'terminate J 40', 'census', 'taskkill 40', 'census', 'kill 41']);
    expect(result.jobError).toBeUndefined();
  });

  it('skips taskkill on the root when its pid was reused during the job round trip', async () => {
    forceHostPlatform('win32');
    const before = [entry(60, 1, 100), entry(61, 60, 110)];
    // The job took the root and its child; an unrelated process now holds pid 60.
    const after = [entry(60, 7, 5000), entry(62, 60, 5100)];
    const h = windowsHarness({ censuses: [before, after], alive: new Set([60]) });
    const terminateJob = vi.fn(async (name: string, rootPid: number) => {
      h.events.push(`terminate ${name} ${rootPid}`);
      return { ok: true, found: true, member: true };
    });

    await killSessionTree(60, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });

    expect(h.events).not.toContain('taskkill 60');
    expect(h.events).not.toContain('kill 60');
    expect(h.events).toEqual(['census', 'terminate J 60', 'census', 'census']);
  });

  it('kills a descendant that broke away from the job after the job took its parents', async () => {
    forceHostPlatform('win32');
    // 50 root, 51 bash inside the job, 52 a native child that broke away.
    const before = [entry(50, 1, 100), entry(51, 50, 110), entry(52, 51, 120)];
    // After the job ends: only the breakaway child is left, its parent gone.
    const after = [entry(52, 51, 120)];
    const h = windowsHarness({ censuses: [before, after], alive: new Set([52]) });
    const terminateJob = vi.fn(async (name: string, rootPid: number) => {
      h.events.push(`terminate ${name} ${rootPid}`);
      return { ok: true, found: true, member: true };
    });

    const result = await killSessionTree(50, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });

    expect(result.snapshot.members.map((m) => m.pid)).toEqual([50, 51, 52]);
    // The root died with the job, so its pid is not tree-killed.
    expect(h.events).toEqual(['census', 'terminate J 50', 'census', 'census', 'kill 52']);
  });

  it('counts a terminated job as signaled even when the census then finds nothing', async () => {
    forceHostPlatform('win32');
    const h = windowsHarness({ censuses: [[]], alive: new Set() });
    const terminateJob = vi.fn(async () => ({ ok: true, found: true, member: true }));
    const result = await killSessionTree(45, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });
    expect(result.signaled).toBe(true);

    const notOurs = vi.fn(async () => ({ ok: true, found: true, member: false }));
    const other = windowsHarness({ censuses: [[]], alive: new Set() });
    expect((await killSessionTree(46, { census: other.census, taskkill: other.taskkill, kill: other.kill, jobName: 'J', terminateJob: notOurs })).signaled).toBe(false);
  });

  it('does not report a job error when jobs are disabled (reported once already)', async () => {
    forceHostPlatform('win32');
    const h = windowsHarness({ censuses: [[entry(47, 1, 100)]], alive: new Set() });
    const terminateJob = vi.fn(async () => ({ ok: false, error: 'Per-session job objects disabled', helperFailure: true, disabled: true }));
    const result = await killSessionTree(47, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });
    expect(result.jobError).toBeUndefined();
  });

  it('reports a failed job terminate and still runs the snapshot pass', async () => {
    forceHostPlatform('win32');
    const census = [entry(42, 1, 100)];
    const h = windowsHarness({ censuses: [census], alive: new Set() });
    const terminateJob = vi.fn(async () => ({ ok: false, error: 'TerminateJobObject failed', code: 5 }));

    const result = await killSessionTree(42, { census: h.census, taskkill: h.taskkill, kill: h.kill, jobName: 'J', terminateJob });

    expect(h.events).toEqual(['census', 'census', 'taskkill 42']);
    expect(result.jobError).toBe('job J not terminated: TerminateJobObject failed (Win32 error 5)');
  });

  it('terminates the job even when the root pid was reused, and names it in a refusal or census failure', async () => {
    forceHostPlatform('win32');
    const terminateJob = vi.fn(async () => ({ ok: true, found: true, member: true }));
    const reused = windowsHarness({ censuses: [[entry(43, 1, 900_000)]], alive: new Set([43]) });
    const refused = await killSessionTree(43, { census: reused.census, taskkill: reused.taskkill, kill: reused.kill, rootStartTime: 100_000, jobName: 'J', terminateJob });
    expect(refused.refused).toBe('reused-pid');
    expect(terminateJob).toHaveBeenCalledTimes(1);

    const failing = windowsHarness({ censuses: [new Error('cim down')], alive: new Set() });
    await expect(
      killSessionTree(44, { census: failing.census, taskkill: failing.taskkill, kill: failing.kill, jobName: 'J', terminateJob }),
    ).rejects.toThrow(/cim down; its session job was terminated/);
  });

  it('ignores the job name on POSIX', async () => {
    forceHostPlatform('linux');
    const kill = vi.fn();
    const terminateJob = vi.fn();
    await killSessionTree(4321, { kill, jobName: 'J', terminateJob, groupTable: async () => [], startTime: async () => 0 });
    expect(terminateJob).not.toHaveBeenCalled();
  });

  it('spares a recorded pid whose creation time no longer matches (pid reused)', async () => {
    forceHostPlatform('win32');
    const before = [entry(30, 1, 300), entry(31, 30, 310)];
    const after = [entry(31, 5, 999)];
    const h = windowsHarness({ censuses: [before, after], alive: new Set([31]) });

    await killSessionTree(30, { census: h.census, taskkill: h.taskkill, kill: h.kill });

    expect(h.events).toEqual(['census', 'taskkill 30', 'census']);
  });

  it('skips the second census when taskkill left nothing alive', async () => {
    forceHostPlatform('win32');
    const h = windowsHarness({ censuses: [[entry(40, 1, 400), entry(41, 40, 410)]], alive: new Set() });

    await killSessionTree(40, { census: h.census, taskkill: h.taskkill, kill: h.kill });

    expect(h.events).toEqual(['census', 'taskkill 40']);
  });

  it('reports nothing signaled when the census shows no tree', async () => {
    forceHostPlatform('win32');
    const h = windowsHarness({ censuses: [[entry(99, 1, 1)]], alive: new Set() });
    const result = await killSessionTree(50, { census: h.census, taskkill: h.taskkill, kill: h.kill });
    expect(result.signaled).toBe(false);
  });

  it('on a census failure still runs taskkill on the root, then rejects', async () => {
    forceHostPlatform('win32');
    const h = windowsHarness({ censuses: [new Error('CIM blocked by policy')], alive: new Set() });

    await expect(killSessionTree(60, { census: h.census, taskkill: h.taskkill, kill: h.kill }))
      .rejects.toThrow(/taskkill only.*CIM blocked by policy/);
    expect(h.events).toEqual(['census', 'taskkill 60']);
  });
});

describe('waitForTreeExit on Windows', () => {
  const snapshot: TreeSnapshot = {
    rootPid: 70,
    members: [{ pid: 70, creationTime: 700 }, { pid: 71, creationTime: 710 }],
  };

  it('polls the snapshot members until none answers', async () => {
    forceHostPlatform('win32');
    const alive = new Set([70, 71]);
    let polls = 0;
    const kill = vi.fn((pid: number) => {
      polls++;
      if (polls > 3) alive.clear();
      if (!alive.has(pid)) throw esrch();
    });
    expect(await waitForTreeExit(70, snapshot, 5000, { kill, pollMs: 1 })).toBe(true);
    expect(kill.mock.calls.every(([pid]) => pid === 70 || pid === 71)).toBe(true);
  });

  it('treats a survivor whose creation time changed as gone (pid reused)', async () => {
    forceHostPlatform('win32');
    const kill = vi.fn();
    const census = vi.fn(async () => [entry(70, 1, 1234), entry(71, 1, 5678)]);
    expect(await waitForTreeExit(70, snapshot, 10, { kill, pollMs: 2, census })).toBe(true);
    expect(census).toHaveBeenCalledTimes(1);
  });

  it('resolves false when a member is still the same process at the deadline', async () => {
    forceHostPlatform('win32');
    const kill = vi.fn();
    const census = vi.fn(async () => [entry(71, 70, 710)]);
    expect(await waitForTreeExit(70, snapshot, 10, { kill, pollMs: 2, census })).toBe(false);
  });
});
