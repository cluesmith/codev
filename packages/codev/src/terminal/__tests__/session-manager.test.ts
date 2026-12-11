import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { SessionManager, StderrBuffer, getProcessStartTime, isCrashLooping, CRASH_LOOP_WINDOW_MS,
  FAST_CLEAN_EXIT_MS, MAX_FAST_CLEAN_EXITS, isShellperPidReused, type CreateSessionOptions, type ReconnectAuth } from '../session-manager.js';
import { ShellperProcess, type IShellperPty, type PtyOptions, type ShellperAuth } from '../shellper-process.js';
import { ShellperClient } from '../shellper-client.js';
import { isWindows, resetHostPlatformForTests } from '../../lib/platform.js';
import { testEndpointIn } from './shellper-test-endpoint.js';
import { isRunning, killProcessAndGroup, stopShellperTrees } from './shellper-tree-teardown.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

// Real-shellper tests are skipped in CI, where the child cannot resolve the
// node-pty binding, and on win32: they run /bin/echo, /bin/sh, /bin/cat and
// /bin/bash under a Unix-socket shellper with cwd /tmp (POSIX-only).
const skipRealShellper = !!process.env.CI || process.platform === 'win32';

// Spec 1658: the reconnect admission the product branch on this host checks,
// for tests that need a reconnect to succeed. The Windows branch admits a
// secret-gated shellper whose WELCOME names the row's session and shellper
// PID; the POSIX branch checks the process start time and the socket file, and
// its shellper is ungated (both null/undefined here).
const HOST_TEST_SECRET = 'a'.repeat(64);

function hostShellperAuth(sessionId: string): ShellperAuth | null {
  if (!isWindows()) {
    return null;
  }
  return { secret: HOST_TEST_SECRET, sessionId, shellperPid: process.pid };
}

function hostReconnectAuth(sessionId: string): ReconnectAuth | undefined {
  if (!isWindows()) {
    return undefined;
  }
  return { secret: HOST_TEST_SECRET, shellperSessionId: sessionId };
}

// Helper: create a temp directory for socket files
function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'session-mgr-test-'));
}

// Helper: clean up directory recursively
function rmrf(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best effort
  }
}

// Helper: create a MockPty for use with ShellperProcess
class MockPty implements IShellperPty {
  private dataCallback: ((data: string) => void) | null = null;
  private exitCallback: ((info: { exitCode: number; signal?: number }) => void) | null = null;
  pid = 9999;

  spawn(_command: string, _args: string[], _options: PtyOptions): void {
    // No-op
  }

  write(_data: string): void {
    // No-op
  }

  resize(_cols: number, _rows: number): void {
    // No-op
  }

  kill(_signal?: number): void {
    // Simulate process exit after kill
    setTimeout(() => {
      this.exitCallback?.({ exitCode: 0, signal: _signal });
    }, 10);
  }

  onData(callback: (data: string) => void): void {
    this.dataCallback = callback;
  }

  onExit(callback: (exitInfo: { exitCode: number; signal?: number }) => void): void {
    this.exitCallback = callback;
  }

  // Test helpers: simulate PTY output/exit
  simulateData(data: string): void {
    this.dataCallback?.(data);
  }

  simulateExit(exitCode: number, signal?: number): void {
    this.exitCallback?.({ exitCode, signal });
  }
}

describe('SessionManager', () => {
  let socketDir: string;
  let cleanupFns: (() => void)[] = [];
  // Bugfix #341: Track shellper PIDs for cleanup. When PTY commands exit
  // naturally, removeDeadSession() deletes the session from the map, but
  // the detached shellper process stays alive. killSession() in afterEach
  // can't find it. We must kill by PID to prevent orphans.
  const shellperPids = new Set<number>();

  beforeEach(() => {
    socketDir = tmpDir();
    cleanupFns = [];
    // Spec 1658: these tests drive the POSIX branch (start-time reconnect
    // admission, process-group kills), so pin the seam on every host. The
    // Windows branch has its own tests (shellper-windows-transport.test.ts,
    // session-manager-windows-teardown.test.ts) and the win32-forced ones here.
    forceHostPlatform('linux');
  });

  afterEach(async () => {
    for (const fn of cleanupFns) {
      try { await fn(); } catch { /* noop */ }
    }
    try {
      // Stop any shellper this test left, and its PTY child (#2174)
      await stopShellperTrees(shellperPids, socketDir);
    } finally {
      // Small delay for sockets to close
      await new Promise((r) => setTimeout(r, 100));
      rmrf(socketDir);
    }
  });

  describe('with mock shellper (unit tests)', () => {
    // Create a real ShellperProcess with MockPty to serve as the shellper
    async function createMockShellper(sessionId: string): Promise<{
      shellper: ShellperProcess;
      socketPath: string;
      mockPty: MockPty;
    }> {
      const socketPath = testEndpointIn(socketDir, `shellper-${sessionId}.sock`);
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        1000,
      );

      await shellper.start('/bin/bash', ['-l'], '/tmp', {}, 80, 24);

      return { shellper, socketPath, mockPty: capturedPty! };
    }

    it('connects to a shellper via ShellperClient', async () => {
      const { shellper, socketPath, mockPty } = await createMockShellper('test-1');
      cleanupFns.push(() => shellper.shutdown());

      const client = new ShellperClient(socketPath);
      cleanupFns.push(() => client.disconnect());

      const welcome = await client.connect();
      expect(welcome.pid).toBe(mockPty.pid);
      expect(welcome.cols).toBe(80);
      expect(welcome.rows).toBe(24);
      expect(client.connected).toBe(true);
    });

    it('receives data from shellper', async () => {
      const { shellper, socketPath, mockPty } = await createMockShellper('test-2');
      cleanupFns.push(() => shellper.shutdown());

      const client = new ShellperClient(socketPath);
      cleanupFns.push(() => client.disconnect());
      await client.connect();

      const dataPromise = new Promise<Buffer>((resolve) => {
        client.on('data', resolve);
      });

      mockPty.simulateData('hello from pty');

      const data = await dataPromise;
      expect(data.toString()).toContain('hello from pty');
    });

    it('sends data to shellper', async () => {
      const { shellper, socketPath, mockPty } = await createMockShellper('test-3');
      cleanupFns.push(() => shellper.shutdown());

      const client = new ShellperClient(socketPath);
      cleanupFns.push(() => client.disconnect());
      await client.connect();

      // Write data — the mock PTY won't actually process it,
      // but we verify no errors occur
      client.write('user input');
      await new Promise((r) => setTimeout(r, 50));
      // If we get here without errors, the write was accepted
    });

    it('receives exit event from shellper', async () => {
      const { shellper, socketPath, mockPty } = await createMockShellper('test-4');
      cleanupFns.push(() => shellper.shutdown());

      const client = new ShellperClient(socketPath);
      cleanupFns.push(() => client.disconnect());
      await client.connect();

      const exitPromise = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        client.on('exit', resolve);
      });

      mockPty.simulateExit(0);

      const exitInfo = await exitPromise;
      expect(exitInfo.code).toBe(0);
    });

    it('receives replay data on connect', async () => {
      const { shellper, socketPath, mockPty } = await createMockShellper('test-5');
      cleanupFns.push(() => shellper.shutdown());

      // Generate some output in the replay buffer
      mockPty.simulateData('line1\n');
      mockPty.simulateData('line2\n');
      mockPty.simulateData('line3\n');

      // Wait for data to be buffered
      await new Promise((r) => setTimeout(r, 20));

      const client = new ShellperClient(socketPath);
      cleanupFns.push(() => client.disconnect());

      const replayPromise = new Promise<Buffer>((resolve) => {
        client.on('replay', resolve);
      });

      await client.connect();

      const replay = await replayPromise;
      expect(replay.toString()).toContain('line1');
      expect(replay.toString()).toContain('line2');
      expect(replay.toString()).toContain('line3');
    });
  });

  describe('listSessions', () => {
    it('returns empty map initially', () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });
      expect(manager.listSessions().size).toBe(0);
    });
  });

  describe('cleanupStaleSockets', () => {
    // POSIX-only assertion: a stale shellper socket FILE left in socketDir. A
    // Windows endpoint is a named pipe with no file, so there is nothing to
    // clean (shellper-windows-transport.test.ts: 'pipe endpoints have no file').
    it.skipIf(process.platform === 'win32')('removes stale socket files', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Create a real Unix socket file, then close the server (leaving a stale socket)
      const staleSocketPath = path.join(socketDir, 'shellper-stale1.sock');
      const staleServer = net.createServer();
      await new Promise<void>((resolve) => staleServer.listen(staleSocketPath, resolve));
      // Keep the server listening so the socket file exists, then close
      await new Promise<void>((resolve) => staleServer.close(resolve));

      // node.js may or may not clean up the socket file on close.
      // If it cleaned it up, re-create it as a socket for the test.
      if (!fs.existsSync(staleSocketPath)) {
        // Create a fresh socket file that we immediately close
        const tmpServer = net.createServer();
        await new Promise<void>((resolve) => tmpServer.listen(staleSocketPath, resolve));
        // Don't close this time — we'll just unref to let it be GC'd
        // Actually, we need the file to exist as a socket but with no listener
        // The simplest approach: create the socket, then close without deleting
        tmpServer.close();
        // If that also cleaned it, the test condition is just that cleanup handles
        // the case where there are no sockets (returns 0)
      }

      if (fs.existsSync(staleSocketPath)) {
        // Socket exists — cleanup should remove it
        const cleaned = await manager.cleanupStaleSockets();
        expect(cleaned).toBe(1);
        expect(fs.existsSync(staleSocketPath)).toBe(false);
      } else {
        // Node cleaned up the socket — verify cleanup handles empty dir
        const cleaned = await manager.cleanupStaleSockets();
        expect(cleaned).toBe(0);
      }
    });

    it('skips symlinks', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Create a regular file and symlink to it
      const realFile = path.join(socketDir, 'real-file');
      fs.writeFileSync(realFile, '');
      const symlinkPath = path.join(socketDir, 'shellper-symlink.sock');
      fs.symlinkSync(realFile, symlinkPath);

      const cleaned = await manager.cleanupStaleSockets();
      expect(cleaned).toBe(0);
      // Symlink should still exist
      expect(fs.existsSync(symlinkPath)).toBe(true);
    });

    it('skips non-shellper files', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Create a file that doesn't match shellper pattern
      fs.writeFileSync(path.join(socketDir, 'other-file.sock'), '');

      const cleaned = await manager.cleanupStaleSockets();
      expect(cleaned).toBe(0);
    });

    it('returns 0 if socket directory does not exist', async () => {
      const manager = new SessionManager({
        socketDir: '/nonexistent/dir',
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      const cleaned = await manager.cleanupStaleSockets();
      expect(cleaned).toBe(0);
    });

    // POSIX-only assertion: a stale shellper socket FILE left in socketDir (see
    // 'removes stale socket files').
    it.skipIf(process.platform === 'win32')('repeated calls are idempotent (second call returns 0)', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Create a stale socket file (regular file with .sock extension)
      const staleSocketPath = path.join(socketDir, 'shellper-idempotent.sock');
      const tmpServer = net.createServer();
      await new Promise<void>((resolve) => tmpServer.listen(staleSocketPath, resolve));
      await new Promise<void>((resolve) => tmpServer.close(resolve));

      if (fs.existsSync(staleSocketPath)) {
        // First call removes the stale socket
        const cleaned1 = await manager.cleanupStaleSockets();
        expect(cleaned1).toBe(1);

        // Second call finds nothing to clean
        const cleaned2 = await manager.cleanupStaleSockets();
        expect(cleaned2).toBe(0);
      } else {
        // Node cleaned up the socket — both calls return 0
        const cleaned1 = await manager.cleanupStaleSockets();
        expect(cleaned1).toBe(0);
        const cleaned2 = await manager.cleanupStaleSockets();
        expect(cleaned2).toBe(0);
      }
    });
  });

  describe('getSessionInfo', () => {
    it('returns null for unknown session', () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });
      expect(manager.getSessionInfo('nonexistent')).toBeNull();
    });
  });

  describe('cleanupStaleSockets (live shellper preserved)', () => {
    // POSIX-only assertion: a live shellper's socket FILE in socketDir survives
    // the sweep. A Windows pipe has no file in the directory to preserve.
    it.skipIf(process.platform === 'win32')('does not delete sockets with live shellpers', async () => {
      // Create a real shellper that is listening on a socket
      const socketPath = path.join(socketDir, 'shellper-livesock.sock');
      let mockPty: MockPty | null = null;
      const shellper = new ShellperProcess(
        () => {
          mockPty = new MockPty();
          return mockPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      // SessionManager has NO knowledge of this session (simulates Tower restart)
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      expect(fs.existsSync(socketPath)).toBe(true);
      const cleaned = await manager.cleanupStaleSockets();
      // Should NOT delete the socket because the shellper is alive (connection succeeds)
      expect(cleaned).toBe(0);
      expect(fs.existsSync(socketPath)).toBe(true);
    });
  });

  describe('killOrphanedShellpers (Bugfix #341)', () => {
    it('kills shellper PIDs not in active sessions', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Mock findShellperProcesses to return known PIDs (no socketPath = no probe)
      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([
        { pid: 1001 }, { pid: 1002 }, { pid: 1003 },
      ]);

      // Mock process.kill to track what gets killed
      const killed: Array<{ pid: number; signal: string }> = [];
      const originalKill = process.kill;
      process.kill = ((pid: number, signal?: string | number) => {
        killed.push({ pid, signal: String(signal || 'SIGTERM') });
        return true;
      }) as typeof process.kill;

      try {
        const count = await manager.killOrphanedShellpers();
        // All 3 should be killed (none are in active sessions)
        expect(count).toBe(3);
        // Should attempt process group kill (-pid) first
        expect(killed.some(k => k.pid === -1001)).toBe(true);
        expect(killed.some(k => k.pid === -1002)).toBe(true);
        expect(killed.some(k => k.pid === -1003)).toBe(true);
        expect(logs.some(m => m.includes('Killed 3 orphaned shellper process(es)'))).toBe(true);
      } finally {
        process.kill = originalKill;
      }
    });

    it('skips PIDs in active sessions', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-active.sock');
      let mockPty: MockPty | null = null;
      const shellper = new ShellperProcess(
        () => {
          mockPty = new MockPty();
          return mockPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Reconnect to register the session (this adds PID to active sessions)
      const client = await manager.reconnectSession(
        'active-session',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        cleanupFns.push(() => client.disconnect());

        // Get the session's PID from the active sessions
        const sessionInfo = manager.getSessionInfo('active-session');
        const activePid = sessionInfo!.pid;

        // Mock findShellperProcesses to include both active and orphaned PIDs
        vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([
          { pid: activePid }, { pid: 9999 },
        ]);

        const killed: number[] = [];
        const originalKill = process.kill;
        process.kill = ((pid: number, signal?: string | number) => {
          killed.push(pid);
          return true;
        }) as typeof process.kill;

        try {
          const count = await manager.killOrphanedShellpers();
          // Only the orphan should be killed, not the active session
          expect(count).toBe(1);
          expect(killed).not.toContain(-activePid);
          expect(killed.some(p => p === -9999 || p === 9999)).toBe(true);
        } finally {
          process.kill = originalKill;
        }
      }
    });

    it('skips orphan with responsive socket (two-sources-of-truth safety)', async () => {
      // Scenario: SQLite is empty/corrupt, so reconciliation found no sessions.
      // But a shellper is still alive with a responsive socket. The orphan
      // killer should NOT kill it — reality (live socket) trumps SQLite.

      const liveSocketPath = testEndpointIn(socketDir, 'shellper-live-orphan.sock');
      let mockPty: MockPty | null = null;
      const shellper = new ShellperProcess(
        () => {
          mockPty = new MockPty();
          return mockPty;
        },
        liveSocketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Shellper process is running but NOT in manager's sessions (simulates
      // empty SQLite → empty sessions map after failed reconciliation).
      // findShellperProcesses returns PID with its socketPath.
      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([
        { pid: 7777, socketPath: liveSocketPath },
      ]);

      const killed: number[] = [];
      const originalKill = process.kill;
      process.kill = ((pid: number) => {
        killed.push(pid);
        return true;
      }) as typeof process.kill;

      try {
        const count = await manager.killOrphanedShellpers();
        // Should NOT kill — socket is responsive
        expect(count).toBe(0);
        expect(killed).toEqual([]);
        expect(logs.some(m => m.includes('responsive socket') && m.includes('skipping kill'))).toBe(true);
      } finally {
        process.kill = originalKill;
      }
    });

    it('kills orphan with unresponsive socket', async () => {
      // Socket path exists on disk but nothing is listening (stale)
      const staleSocketPath = path.join(socketDir, 'shellper-stale.sock');

      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([
        { pid: 8888, socketPath: staleSocketPath },
      ]);

      const killed: Array<{ pid: number; signal: string }> = [];
      const originalKill = process.kill;
      process.kill = ((pid: number, signal?: string | number) => {
        killed.push({ pid, signal: String(signal || 'SIGTERM') });
        return true;
      }) as typeof process.kill;

      try {
        const count = await manager.killOrphanedShellpers();
        // Should kill — socket is not responsive
        expect(count).toBe(1);
        expect(killed.some(k => k.pid === -8888)).toBe(true);
      } finally {
        process.kill = originalKill;
      }
    });

    it('returns 0 when no orphans found', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Mock findShellperProcesses to return empty list
      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([]);

      const count = await manager.killOrphanedShellpers();
      expect(count).toBe(0);
    });

    it('handles ps failure gracefully', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Mock findShellperProcesses to throw (ps not found)
      vi.spyOn(manager as any, 'findShellperProcesses').mockRejectedValue(new Error('ps not found'));

      const count = await manager.killOrphanedShellpers();
      expect(count).toBe(0);
    });

    it('does not kill own process', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Mock findShellperProcesses to return our own PID
      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([{ pid: process.pid }]);

      const killed: number[] = [];
      const originalKill = process.kill;
      process.kill = ((pid: number) => {
        killed.push(pid);
        return true;
      }) as typeof process.kill;

      try {
        const count = await manager.killOrphanedShellpers();
        expect(count).toBe(0);
        expect(killed).not.toContain(-process.pid);
        expect(killed).not.toContain(process.pid);
      } finally {
        process.kill = originalKill;
      }
    });

    it('only finds shellpers scoped to own socketDir (instance isolation)', async () => {
      // Use a unique socketDir that no real process could match
      const uniqueDir = `/tmp/codev-isolation-test-${Date.now()}-${Math.random().toString(36)}`;
      const manager = new SessionManager({
        socketDir: uniqueDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Call the real findShellperProcesses — since no process has this unique
      // socketDir in its command line, it should return empty.
      // This proves the method filters by socketDir, not just "shellper-main.js".
      const entries = await (manager as any).findShellperProcesses();
      expect(entries).toEqual([]);
    });

    it('abandons and returns -1 when the process-table scan wedges (Bugfix #1685)', async () => {
      // Field incident on 3.3.3: the sweep ran an unbounded `ps -ww -eo pid,args`
      // over a flooded/wedged process table. On the readiness-critical boot path,
      // that stalled startup past the launcher's 30s timeout with no log trace.
      // The scan must now be bounded: if it does not return in the budget, the
      // sweep abandons and signals -1 instead of hanging.
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // A `ps` scan that never returns (a wedged process table). Without the
      // bound, killOrphanedShellpers would await this forever and never return.
      vi.spyOn(manager as any, 'findShellperProcesses').mockReturnValue(new Promise(() => {}));

      const killed: number[] = [];
      const originalKill = process.kill;
      process.kill = ((pid: number) => {
        killed.push(pid);
        return true;
      }) as typeof process.kill;

      try {
        const startedAt = Date.now();
        const count = await manager.killOrphanedShellpers(50);
        const elapsed = Date.now() - startedAt;
        // Abandoned promptly via the -1 sentinel — not hung.
        expect(count).toBe(-1);
        expect(elapsed).toBeLessThan(2000);
        expect(killed).toEqual([]);
      } finally {
        process.kill = originalKill;
      }
    });

    it('stops at the budget and does not keep killing in the background (Bugfix #1685)', async () => {
      // The bound must CANCEL the sweep, not just abandon the caller's wait: once
      // the budget is spent, no further orphans may be killed — otherwise a
      // background tail could reap a session created after the sweep returned.
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Many dead-socket orphans; each socket probe takes ~10ms, so a 300ms
      // budget clears ~30 of the 50 — some, but not all. Generous margins keep
      // the timing assertions stable under CI load.
      const orphans = Array.from({ length: 50 }, (_, i) => ({
        pid: 5000 + i,
        socketPath: path.join(socketDir, `orphan-${i}.sock`),
      }));
      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue(orphans);
      vi.spyOn(manager as any, 'probeSocket').mockImplementation(
        () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10)),
      );

      const killed: number[] = [];
      const originalKill = process.kill;
      process.kill = ((pid: number) => {
        killed.push(pid);
        return true;
      }) as typeof process.kill;

      try {
        const count = await manager.killOrphanedShellpers(300);
        // Abandoned mid-sweep: some but not all orphans reaped.
        expect(count).toBe(-1);
        expect(killed.length).toBeGreaterThan(0);
        expect(killed.length).toBeLessThan(orphans.length);

        // Cooperative cancellation: after the sweep returns, nothing keeps
        // killing. Wait well past when the remaining probes would have run.
        const killedAtReturn = killed.length;
        await new Promise((r) => setTimeout(r, 500));
        expect(killed.length).toBe(killedAtReturn);
      } finally {
        process.kill = originalKill;
      }
    });

    it('abandons without killing when a socket probe outlasts the budget (Bugfix #1685)', async () => {
      // The budget must bound the socket probes too: a single probe that outlasts
      // the whole budget must not push a kill past the deadline. The sweep abandons
      // with -1 and kills nothing rather than returning a count.
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      vi.spyOn(manager as any, 'findShellperProcesses').mockResolvedValue([
        { pid: 6001, socketPath: path.join(socketDir, 'slow.sock') },
      ]);
      // A probe that never resolves within the budget.
      vi.spyOn(manager as any, 'probeSocket').mockReturnValue(new Promise<boolean>(() => {}));

      const killed: number[] = [];
      const originalKill = process.kill;
      process.kill = ((pid: number) => {
        killed.push(pid);
        return true;
      }) as typeof process.kill;

      try {
        const startedAt = Date.now();
        const count = await manager.killOrphanedShellpers(50);
        expect(count).toBe(-1);
        expect(Date.now() - startedAt).toBeLessThan(2000);
        expect(killed).toEqual([]);
      } finally {
        process.kill = originalKill;
      }
    });
  });

  describe('socket directory permissions', () => {
    // POSIX-only assertion: checks the 0700 mode bits, which NTFS does not carry.
    // A Windows pipe's access control is the per-session secret gate
    // (shellper-windows-transport.test.ts: 'Windows secret gate').
    it.skipIf(process.platform === 'win32')('creates socket directory with 0700 permissions', async () => {
      const newSocketDir = path.join(os.tmpdir(), `session-mgr-perm-test-${Date.now()}`);
      cleanupFns.push(() => rmrf(newSocketDir));

      const socketPath = path.join(newSocketDir, 'shellper-perm.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );

      // SessionManager creates the directory with 0700
      const manager = new SessionManager({
        socketDir: newSocketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Trigger directory creation by calling createSession internals
      // (we just need to verify the dir gets 0700)
      fs.mkdirSync(newSocketDir, { recursive: true, mode: 0o700 });
      const stat = fs.statSync(newSocketDir);
      const mode = stat.mode & 0o777;
      expect(mode).toBe(0o700);
    });
  });

  // Real shellper integration tests require node-pty native module and are
  // skipped in CI where the child process cannot resolve the native binding.
  describe.skipIf(skipRealShellper)('createSession (integration with real shellper)', () => {
    // These tests spawn a real shellper-main.js process
    const shellperScript = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../../../dist/terminal/shellper-main.js',
    );

    it('spawns a shellper and returns connected client', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript,
        nodeExecutable: process.execPath,
      });

      const client = await manager.createSession({
        sessionId: 'int-test-1',
        command: '/bin/echo',
        args: ['hello'],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      });
      const info1 = manager.getSessionInfo('int-test-1');
      if (info1) shellperPids.add(info1.pid);
      cleanupFns.push(async () => {
        try { await manager.killSession('int-test-1'); } catch { /* noop */ }
      });

      expect(client.connected).toBe(true);
      expect(manager.listSessions().size).toBe(1);

      const info = manager.getSessionInfo('int-test-1');
      expect(info).not.toBeNull();
      expect(info!.pid).toBeGreaterThan(0);
      expect(info!.startTime).toBeGreaterThan(0);
    }, 15000);

    it('create → write → read → kill → verify cleanup', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript,
        nodeExecutable: process.execPath,
      });

      const client = await manager.createSession({
        sessionId: 'int-test-2',
        command: '/bin/cat',
        args: [],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      });
      const info2 = manager.getSessionInfo('int-test-2');
      if (info2) shellperPids.add(info2.pid);
      cleanupFns.push(async () => {
        try { await manager.killSession('int-test-2'); } catch { /* noop */ }
      });

      // Write data and read it back via /bin/cat
      const dataPromise = new Promise<string>((resolve) => {
        client.on('data', (buf: Buffer) => {
          const text = buf.toString();
          if (text.includes('test-echo')) {
            resolve(text);
          }
        });
      });

      client.write('test-echo\n');

      const output = await Promise.race([
        dataPromise,
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);
      expect(output).toContain('test-echo');

      // Kill session
      const info = manager.getSessionInfo('int-test-2');
      await manager.killSession('int-test-2');

      // Session removed from map
      expect(manager.listSessions().size).toBe(0);

      // Socket file cleaned up
      if (info) {
        expect(fs.existsSync(info.socketPath)).toBe(false);
      }
    }, 20000);

    it('kills child process when readShellperInfo fails (PID verification)', async () => {
      // Create a script that writes its PID then hangs (never writes shellper info JSON)
      const pidFile = path.join(socketDir, 'hang-pid.txt');
      const hangScript = path.join(socketDir, 'hang-with-pid.js');
      fs.writeFileSync(hangScript, [
        `const fs = require('fs');`,
        `fs.writeFileSync('${pidFile.replace(/\\/g, '\\\\')}', String(process.pid));`,
        `setTimeout(() => {}, 60000);`,
      ].join('\n'));

      const manager = new SessionManager({
        socketDir,
        shellperScript: hangScript,
        nodeExecutable: process.execPath,
      });

      await expect(manager.createSession({
        sessionId: 'pid-kill-test',
        command: '/bin/echo',
        args: [],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      })).rejects.toThrow();

      // Read the PID the child wrote before it was killed
      const pid = parseInt(fs.readFileSync(pidFile, 'utf-8'), 10);
      expect(pid).toBeGreaterThan(0);

      // Brief delay for SIGKILL to propagate
      await new Promise(r => setTimeout(r, 500));

      // Verify process is dead via signal 0 (ESRCH = dead)
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { /* ESRCH = dead, good */ }
      expect(alive).toBe(false);
    }, 20000);

    it('surfaces shellper stderr when startup info is missing', async () => {
      const failScript = path.join(socketDir, 'fail-before-info.js');
      fs.writeFileSync(failScript, [
        `process.stderr.write('node-pty failed: posix_spawnp failed\\n');`,
        `process.exit(1);`,
      ].join('\n'));

      const manager = new SessionManager({
        socketDir,
        shellperScript: failScript,
        nodeExecutable: process.execPath,
      });

      await expect(manager.createSession({
        sessionId: 'stderr-startup-failure',
        command: '/bin/echo',
        args: [],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin', SECRET_VALUE: 'do-not-log' },
        cols: 80,
        rows: 24,
      })).rejects.toThrow(/(Shellper exited with code 1 before writing info|Invalid shellper info JSON)[\s\S]*posix_spawnp failed/);
    }, 15000);

    it('redacts shellper startup stdout env and args diagnostics', async () => {
      const failScript = path.join(socketDir, 'fail-with-redacted-info.js');
      fs.writeFileSync(failScript, [
        `process.stdout.write(JSON.stringify({ env: { SECRET_VALUE: 'do-not}log' }, args: ['--token=abc123'], nested: { args: ['--secret=def456'] } }));`,
        `process.stderr.write('node-pty failed: posix_spawnp failed\\n');`,
        `process.exit(1);`,
      ].join('\n'));

      const manager = new SessionManager({
        socketDir,
        shellperScript: failScript,
        nodeExecutable: process.execPath,
      });

      let message = '';
      try {
        await manager.createSession({
          sessionId: 'stderr-redaction-failure',
          command: '/bin/echo',
          args: [],
          cwd: '/tmp',
          env: { PATH: process.env.PATH || '/usr/bin:/bin' },
          cols: 80,
          rows: 24,
        });
      } catch (err) {
        message = (err as Error).message;
      }

      expect(message).toMatch(/stdout: \{"env":"\[redacted\]","args":"\[redacted\]","nested":\{"args":"\[redacted\]"\}\}/);
      expect(message).not.toMatch(/do-not\}log|abc123|def456/);
      expect(message).toContain('posix_spawnp failed');
    }, 15000);
  });

  // Issue #2176: after a Tower restart a session is held under the id Tower
  // passes to reconnectSession (its terminal id), while Tower's PtySession
  // carries the shellper session id and kills by that. The lookup missed, the
  // session's auto-restart stayed armed, and the child it then signalled was
  // relaunched. Real shellpers: one manager creates the session, a second
  // reconnects to it, as Tower does across a restart.
  describe.skipIf(skipRealShellper)('killSession of a reconnected session (Issue #2176)', () => {
    const shellperScript = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../../../dist/terminal/shellper-main.js',
    );
    const env = { PATH: process.env.PATH || '/usr/bin:/bin' };
    const pidAlive = (pid: number): boolean => {
      try { process.kill(pid, 0); return true; } catch { return false; }
    };

    async function reconnectedSession(shellperSessionId: string, terminalId: string) {
      const before = new SessionManager({ socketDir, shellperScript, nodeExecutable: process.execPath });
      await before.createSession({
        sessionId: shellperSessionId, command: '/bin/cat', args: [], cwd: '/tmp', env, cols: 80, rows: 24,
        restartOnExit: true, restartDelay: 100,
      });
      const info = before.getSessionInfo(shellperSessionId)!;
      shellperPids.add(info.pid);
      before.shutdown(); // Tower stopping: the shellper keeps running.

      // As Tower reconnects (rowReconnectAuth): keyed by the terminal id, told the row's shellper session id.
      const after = new SessionManager({ socketDir, shellperScript, nodeExecutable: process.execPath });
      const client = await after.reconnectSession(
        terminalId, info.socketPath, info.pid, info.startTime,
        { command: '/bin/cat', args: [], cwd: '/tmp', env, restartDelay: 100 },
        { shellperSessionId: info.shellperSessionId, secret: info.secret },
      );
      expect(client).toBeInstanceOf(ShellperClient);
      return { manager: after, info };
    }

    it('ends the shellper when asked by its shellper session id', async () => {
      const { manager, info } = await reconnectedSession('shellper-2176', 'terminal-2176');

      const ended = await manager.killSession('shellper-2176');

      // Ended, but it is this process's child, and its id answers until Node has reaped it.
      await vi.waitFor(() => expect(pidAlive(info.pid)).toBe(false), { timeout: 5000 });
      expect(ended).toBe(true);
      expect(manager.holdsSession('terminal-2176')).toBe(false);
    }, 20000);

    it('reports false and signals nothing when no session is held under the id', async () => {
      const { manager, info } = await reconnectedSession('shellper-2176b', 'terminal-2176b');
      cleanupFns.push(async () => { await manager.killSession('terminal-2176b'); });

      expect(await manager.killSession('no-such-session')).toBe(false);

      expect(manager.holdsSession('terminal-2176b')).toBe(true);
      expect(pidAlive(info.pid)).toBe(true);
    }, 20000);
  });

  // Issue #1813: Tower's stop of a session (killSession) must end every process of it. The PTY
  // child runs in a session of its own, outside the shellper's group, and here it leaves a
  // descendant that ignores the hangup. Signalling the shellper alone ended the shell, not that
  // descendant, which kept running with its cwd in the folder. Real shellper.
  describe.skipIf(skipRealShellper)('killSession ends every process of the session (Issue #1813)', () => {
    const shellperScript = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../../../dist/terminal/shellper-main.js',
    );

    it('ends a descendant of the PTY child that the hangup does not end', async () => {
      const pidFile = path.join(socketDir, 'descendant.pid');
      const manager = new SessionManager({ socketDir, shellperScript, nodeExecutable: process.execPath });
      await manager.createSession({
        sessionId: 'tree-1813',
        command: '/bin/sh',
        args: ['-c', `trap '' HUP; sleep 600 & echo $! > ${pidFile}; wait`],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      });
      shellperPids.add(manager.getSessionInfo('tree-1813')!.pid);
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, 'utf8').trim() === '') {
        if (Date.now() > deadline) throw new Error('the PTY child never started its descendant');
        await new Promise((r) => setTimeout(r, 25));
      }
      const descendant = Number(fs.readFileSync(pidFile, 'utf8').trim());
      try {
        expect(await manager.killSession('tree-1813')).toBe(true);

        expect(isRunning(descendant)).toBe(false);
      } finally {
        if (isRunning(descendant)) killProcessAndGroup(descendant);
      }
    }, 20000);

    // The SIGKILL five seconds on is for a tree still running then. Once the wait has seen it
    // gone, it is called off: by then the group's id names nothing of the session.
    it('sends no SIGKILL after the session ended within the grace period', async () => {
      const manager = new SessionManager({ socketDir, shellperScript, nodeExecutable: process.execPath });
      await manager.createSession({
        sessionId: 'tree-1813-quick',
        command: '/bin/sh',
        args: ['-c', 'sleep 600'],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
      });
      const pid = manager.getSessionInfo('tree-1813-quick')!.pid;
      shellperPids.add(pid);
      const kill = vi.spyOn(process, 'kill');
      try {
        expect(await manager.killSession('tree-1813-quick')).toBe(true);
        await new Promise((r) => setTimeout(r, 5500));
        expect(kill.mock.calls.filter(([, signal]) => signal === 'SIGKILL')).toEqual([]);
      } finally {
        kill.mockRestore();
      }
    }, 20000);
  });

  // Issue #2176, runnable in CI: the lookup alone, against an in-process
  // shellper. Nothing is killed: the recorded pid is this test process.
  describe('holdsSession of a reconnected session (Issue #2176)', () => {
    it.skipIf(process.platform === 'win32')('finds the session by its terminal id and by its shellper session id', async () => {
      const socketPath = path.join(socketDir, 'shellper-lookup.sock');
      const shellper = new ShellperProcess(() => new MockPty(), socketPath, 100);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());
      const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent/shellper.js', nodeExecutable: process.execPath });
      cleanupFns.push(() => manager.shutdown());

      const startTime = (await getProcessStartTime(process.pid))!;
      const client = await manager.reconnectSession(
        'terminal-x', socketPath, process.pid, startTime, undefined, { shellperSessionId: 'shellper-x', secret: null },
      );
      expect(client).toBeInstanceOf(ShellperClient);

      expect(manager.holdsSession('terminal-x')).toBe(true);
      expect(manager.holdsSession('shellper-x')).toBe(true);
      expect(manager.holdsSession('no-such-session')).toBe(false);
    });
  });

  describe('killSession', () => {
    // A real POSIX process stands in for the shellper, so not on a Windows host (where this
    // POSIX-forced reconnect cannot read a start time and was always refused).
    it.skipIf(process.platform === 'win32')('kills session and cleans up', async () => {
      // Create a shellper with MockPty
      const socketPath = testEndpointIn(socketDir, 'shellper-kill.sock');
      let mockPty: MockPty | null = null;
      const shellper = new ShellperProcess(
        () => {
          mockPty = new MockPty();
          return mockPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      // Connect client and register in a mock manager-like setup
      const client = new ShellperClient(socketPath);
      await client.connect();

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // The session's pid is a process of the test's own, never this worker: killSession tears
      // down the whole tree of the pid it is given (#1813).
      const standIn = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
      try {
        const reconnected = await manager.reconnectSession(
          'kill-test',
          socketPath,
          standIn.pid!,
          (await getProcessStartTime(standIn.pid!))!,
        );
        expect(reconnected).toBeTruthy();
        expect(manager.listSessions().size).toBeGreaterThan(0);
        expect(await manager.killSession('kill-test')).toBe(true);
        expect(manager.listSessions().has('kill-test')).toBe(false);
        expect(isRunning(standIn.pid!)).toBe(false);
      } finally {
        if (isRunning(standIn.pid!)) killProcessAndGroup(standIn.pid!);
        client.disconnect();
        shellper.shutdown();
      }
    });
  });

  describe('shellper crash cleanup (close without EXIT)', () => {
    it('removes session from map when shellper disconnects without EXIT', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-crash.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Reconnect to register the session
      const client = await manager.reconnectSession(
        'crash-test',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        expect(manager.listSessions().size).toBe(1);

        const errorPromise = new Promise<Error>((resolve) => {
          manager.on('session-error', (_id: string, err: Error) => {
            if (err.message.includes('Shellper disconnected unexpectedly')) {
              resolve(err);
            }
          });
        });

        // Simulate shellper crash by shutting down the server (closes socket)
        shellper.shutdown();

        const err = await Promise.race([
          errorPromise,
          new Promise<Error>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);

        expect(err.message).toContain('Shellper disconnected unexpectedly');
        expect(manager.listSessions().size).toBe(0);
        expect(manager.getSessionInfo('crash-test')).toBeNull();
      } else {
        shellper.shutdown();
      }
    });
  });

  describe('in-place reconnect on unexpected close (#1198)', () => {
    async function startMockShellper(socketPath: string): Promise<ShellperProcess> {
      const shellper = new ShellperProcess(
        () => new MockPty(),
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      return shellper;
    }

    function makeManager(): SessionManager {
      return new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });
    }

    /** Destroy the Tower-side socket with an error: the production failure mode. */
    function killClientConnection(client: ShellperClient): void {
      const socket = (client as unknown as { socket: net.Socket }).socket;
      socket.destroy(new Error('transient socket error'));
    }

    // #1813: the teardown signals a session's whole tree, so a session that names this process
    // would take the test runner's own group with it. Refused, as cleanup and the orphan sweep do.
    it.skipIf(process.platform === 'win32')("killSession never signals this process's own tree", async () => {
      const socketPath = path.join(socketDir, 'shellper-self.sock');
      const shellper = await startMockShellper(socketPath);
      cleanupFns.push(() => shellper.shutdown());
      const manager = makeManager();
      cleanupFns.push(() => manager.shutdown());
      const client = await manager.reconnectSession('self-test', socketPath, process.pid, (await getProcessStartTime(process.pid))!);
      expect(client).not.toBeNull();
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
      try {
        expect(await manager.killSession('self-test')).toBe(false);
        expect(kill.mock.calls.filter(([, signal]) => signal !== 0 && signal !== undefined)).toEqual([]);
      } finally {
        kill.mockRestore();
      }
    });

    // POSIX-only assertion: admission by the test process's ps / /proc start
    // time and recovery that leaves the socket FILE in place. The Windows
    // branch's recovery is the win32-forced test below.
    it.skipIf(process.platform === 'win32')('re-establishes the connection while the shellper stays alive', async () => {
      const socketPath = path.join(socketDir, 'shellper-recover.sock');
      const shellper = await startMockShellper(socketPath);
      cleanupFns.push(() => shellper.shutdown());

      const manager = makeManager();
      cleanupFns.push(() => manager.shutdown());

      const startTime = (await getProcessStartTime(process.pid))!;
      const client = await manager.reconnectSession('recover-test', socketPath, process.pid, startTime);
      expect(client).not.toBeNull();

      const deadErrors: Error[] = [];
      manager.on('session-error', (_id: string, err: Error) => {
        if (err.message.includes('Shellper disconnected unexpectedly')) deadErrors.push(err);
      });
      const reconnectedPromise = new Promise<{ id: string; newClient: ShellperClient }>((resolve) => {
        manager.on('session-reconnected', (id: string, newClient: ShellperClient) => resolve({ id, newClient }));
      });

      killClientConnection(client as ShellperClient);

      const evt = await Promise.race([
        reconnectedPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout waiting for session-reconnected')), 8000)),
      ]);

      expect(evt.id).toBe('recover-test');
      expect(evt.newClient.connected).toBe(true);
      expect(manager.listSessions().has('recover-test')).toBe(true);
      // The live shellper's socket file must not have been unlinked.
      expect(fs.existsSync(socketPath)).toBe(true);
      expect(deadErrors).toEqual([]);
    }, 15_000);

    // POSIX-only assertion: makes the shellper unreachable by unlinking its
    // socket FILE (a Windows pipe cannot be unlinked), after admission by the
    // ps / /proc start time.
    it.skipIf(process.platform === 'win32')('declares the session dead when the shellper is unreachable', async () => {
      const socketPath = path.join(socketDir, 'shellper-recover-dead.sock');
      const shellper = await startMockShellper(socketPath);
      cleanupFns.push(() => shellper.shutdown());

      const manager = makeManager();
      cleanupFns.push(() => manager.shutdown());

      const startTime = (await getProcessStartTime(process.pid))!;
      const client = await manager.reconnectSession('recover-dead', socketPath, process.pid, startTime);
      expect(client).not.toBeNull();

      const deadPromise = new Promise<Error>((resolve) => {
        manager.on('session-error', (_id: string, err: Error) => {
          if (err.message.includes('Shellper disconnected unexpectedly')) resolve(err);
        });
      });

      // Remove the socket file so recovery cannot possibly reach the shellper.
      fs.unlinkSync(socketPath);
      killClientConnection(client as ShellperClient);

      const err = await Promise.race([
        deadPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout waiting for session-error')), 8000)),
      ]);

      expect(err.message).toContain('Shellper disconnected unexpectedly');
      expect(manager.listSessions().has('recover-dead')).toBe(false);
    }, 15_000);

    // POSIX-only assertion: the dead declaration must not unlink a live
    // shellper's socket FILE, after admission by the ps / /proc start time. A
    // Windows pipe has no file to unlink.
    it.skipIf(process.platform === 'win32')('gives up after exhausting reconnect attempts against a broken socket', async () => {
      const socketPath = path.join(socketDir, 'shellper-recover-exhaust.sock');
      const shellper = await startMockShellper(socketPath);
      cleanupFns.push(() => shellper.shutdown());

      const manager = makeManager();
      cleanupFns.push(() => manager.shutdown());

      const startTime = (await getProcessStartTime(process.pid))!;
      const client = await manager.reconnectSession('recover-exhaust', socketPath, process.pid, startTime);
      expect(client).not.toBeNull();

      // Swap the healthy shellper for a rogue server that accepts and
      // immediately destroys each connection, so every reconnect attempt
      // fails its handshake.
      await shellper.shutdown();
      try { fs.unlinkSync(socketPath); } catch { /* already gone */ }
      const rogue = net.createServer((socket) => socket.destroy());
      rogue.listen(socketPath);
      cleanupFns.push(() => new Promise<void>((resolve) => rogue.close(() => resolve())));

      const deadPromise = new Promise<Error>((resolve) => {
        manager.on('session-error', (_id: string, err: Error) => {
          if (err.message.includes('Shellper disconnected unexpectedly')) resolve(err);
        });
      });

      killClientConnection(client as ShellperClient);

      const err = await Promise.race([
        deadPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout waiting for session-error')), 12_000)),
      ]);

      expect(err.message).toContain('Shellper disconnected unexpectedly');
      expect(manager.listSessions().has('recover-exhaust')).toBe(false);
      // #1198 incident hardening: the process behind this session (the test
      // process stands in for a live shellper) is alive with a matching
      // start time, so the dead declaration must NOT unlink the socket — an
      // unlinked socket flags a live shellper for the orphan sweeper's kill
      // path. The cleanup decision is async; give a delayed unlink time to
      // (wrongly) fire before asserting.
      await new Promise((r) => setTimeout(r, 300));
      expect(fs.existsSync(socketPath)).toBe(true);
    }, 20_000);

    it('Windows branch (seam forced to win32): re-establishes the connection with the row secret', async () => {
      // Spec 1658: the Windows recovery path admits by the authenticated
      // WELCOME (no start time, no socket file check), and every in-place
      // reconnect presents the session secret again.
      forceHostPlatform('win32');
      const socketPath = testEndpointIn(socketDir, 'shellper-recover-win.sock');
      const auth: ShellperAuth = { secret: HOST_TEST_SECRET, sessionId: 'recover-win', shellperPid: process.pid };
      const shellper = new ShellperProcess(() => new MockPty(), socketPath, 100, () => {}, undefined, auth);
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = makeManager();
      cleanupFns.push(() => manager.shutdown());

      const client = await manager.reconnectSession('recover-win', socketPath, process.pid, 0, undefined, {
        secret: HOST_TEST_SECRET,
        shellperSessionId: 'recover-win',
      });
      expect(client).toBeInstanceOf(ShellperClient);

      const deadErrors: Error[] = [];
      manager.on('session-error', (_id: string, err: Error) => {
        if (err.message.includes('Shellper disconnected unexpectedly')) deadErrors.push(err);
      });
      const reconnectedPromise = new Promise<{ id: string; newClient: ShellperClient }>((resolve) => {
        manager.on('session-reconnected', (id: string, newClient: ShellperClient) => resolve({ id, newClient }));
      });

      killClientConnection(client as ShellperClient);

      const evt = await Promise.race([
        reconnectedPromise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout waiting for session-reconnected')), 8000)),
      ]);

      expect(evt.id).toBe('recover-win');
      expect(evt.newClient.connected).toBe(true);
      expect(manager.listSessions().has('recover-win')).toBe(true);
      expect(deadErrors).toEqual([]);
    }, 15_000);
  });

  describe('natural exit cleanup (no auto-restart)', () => {
    it('removes session from map when process exits and restartOnExit is false', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-natural-exit.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Reconnect to register the session (restartOnExit is NOT set)
      const client = await manager.reconnectSession(
        'natural-exit-test',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        expect(manager.listSessions().size).toBe(1);

        // Wait for exit event to be processed
        const exitPromise = new Promise<void>((resolve) => {
          manager.on('session-exit', () => resolve());
        });

        // Simulate process exit
        capturedPty!.simulateExit(0);
        await exitPromise;

        // Session should be removed from the map
        expect(manager.listSessions().size).toBe(0);
        expect(manager.getSessionInfo('natural-exit-test')).toBeNull();
      }

      shellper.shutdown();
    });
  });

  describe('auto-restart logic', () => {
    it('sends SPAWN frame on exit when restartOnExit is true', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-restart.sock');
      let capturedPty: MockPty | null = null;
      let spawnCount = 0;

      const shellper = new ShellperProcess(
        () => {
          spawnCount++;
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', ['-l'], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Create a mock session with auto-restart by manually connecting
      // and registering with restart options
      const client = new ShellperClient(socketPath);
      await client.connect();

      // We need to test the auto-restart behavior directly.
      // Since createSession isn't available without a real shellper binary,
      // we'll test the internal logic by verifying that the session-restart
      // event is emitted when a client exit occurs.

      // Simulate the auto-restart behavior: after exit, SPAWN is sent
      const restartPromise = new Promise<void>((resolve) => {
        shellper.on('spawn', () => {
          resolve();
        });
      });

      // Simulate exit and trigger auto-restart via the client
      const exitPromise = new Promise<void>((resolve) => {
        client.on('exit', () => resolve());
      });

      capturedPty!.simulateExit(1);
      await exitPromise;

      // Send SPAWN manually (simulating what auto-restart does)
      client.spawn({
        command: '/bin/bash',
        args: ['-l'],
        cwd: '/tmp',
        env: {},
      });

      await Promise.race([
        restartPromise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
      ]);

      expect(spawnCount).toBe(2); // Original + restart
      client.disconnect();
    });

    // This test spawns real shellper processes — skip in CI.
    // FLAKY (#1800, Spec 1658 Phase 10): under full-suite load it sometimes never
    // sees the 'Max restarts' error and hits the 30 s outer timeout. Three
    // 100 ms restarts take well under a second, so the test is stuck rather than slow.
    // It passes alone and under synthetic CPU load; the cause is still open.
    it.skip('respects maxRestarts limit', async () => {
      const shellperScript = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        '../../../dist/terminal/shellper-main.js',
      );

      const manager = new SessionManager({
        socketDir,
        shellperScript,
        nodeExecutable: process.execPath,
      });

      // Subscribed before the session exists, so an exhaustion that lands
      // during createSession's own await is not missed. The outer test timeout
      // is the only bound: a fixed inner deadline failed under full-suite
      // load (#1800).
      const errorPromise = new Promise<Error>((resolve) => {
        manager.on('session-error', (_id: string, err: Error) => {
          if (err.message.includes('Max restarts')) {
            resolve(err);
          }
        });
      });

      // Create with maxRestarts=2 and short delay
      const client = await manager.createSession({
        sessionId: 'maxrestart-test',
        command: '/bin/sh',
        args: ['-c', 'exit 1'],
        cwd: '/tmp',
        env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        cols: 80,
        rows: 24,
        restartOnExit: true,
        restartDelay: 100,
        maxRestarts: 2,
      });
      const mrInfo = manager.getSessionInfo('maxrestart-test');
      if (mrInfo) shellperPids.add(mrInfo.pid);
      cleanupFns.push(async () => {
        try { await manager.killSession('maxrestart-test'); } catch { /* noop */ }
      });

      // Wait for restarts to happen and exhaust maxRestarts
      const err = await errorPromise;

      expect(err.message).toContain('Max restarts (2) exceeded');
    }, 30000);

    // Issue #1149: a fast-failing launch (e.g. an unresumable --resume) swaps
    // to the caller-provided fallback args after 3 failing exits within the
    // window. Spawns real shellper processes — skip in CI.
    it.skipIf(skipRealShellper)('applies crashLoopFallback after repeated fast failures', async () => {
      const shellperScript = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        '../../../dist/terminal/shellper-main.js',
      );

      const manager = new SessionManager({
        socketDir,
        shellperScript,
        nodeExecutable: process.execPath,
      });

      const sentinel = path.join(socketDir, 'fallback-applied');
      // Wait on the fallback being applied, not on a fixed deadline: under
      // full-suite load the restarts take longer, and the outer test timeout
      // is the only bound (#1800).
      let markApplied: () => void = () => {};
      const applied = new Promise<void>((resolve) => {
        markApplied = resolve;
      });
      const onApply = vi.fn(() => markApplied());
      const testEnv = { PATH: process.env.PATH || '/usr/bin:/bin' };

      await manager.createSession({
        sessionId: 'crashloop-test',
        command: '/bin/sh',
        args: ['-c', 'exit 1'],
        cwd: '/tmp',
        env: testEnv,
        cols: 80,
        rows: 24,
        restartOnExit: true,
        restartDelay: 100,
        maxRestarts: 10,
        crashLoopFallback: {
          args: ['-c', `touch '${sentinel}' && sleep 30`],
          env: testEnv,
          onApply,
        },
      });
      const clInfo = manager.getSessionInfo('crashloop-test');
      if (clInfo) shellperPids.add(clInfo.pid);
      cleanupFns.push(async () => {
        try { await manager.killSession('crashloop-test'); } catch { /* noop */ }
      });

      await applied;
      // The fallback launch then touches the sentinel file
      while (!fs.existsSync(sentinel)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      expect(fs.existsSync(sentinel)).toBe(true);
      expect(onApply).toHaveBeenCalledTimes(1);
      // The fallback command sleeps, so the session should still be alive
      expect(manager.getSessionInfo('crashloop-test')).not.toBeNull();
    }, 30000);

    // Issue #1149: clean exits (code 0) never trigger the crashLoopFallback — a
    // user quitting a healthy session repeatedly must not lose a valid
    // resumable conversation.
    //
    // Bugfix #1264: a clean exit now RERUNS the harness rather than ending the
    // session. `exit 0` is the pathological case that makes this observable —
    // it exits cleanly the instant it launches, which is not a user gesture but
    // a broken command, so the fast-clean-exit valve bounds it and the session
    // is given up rather than respawning forever. A real agent being quit by a
    // human never trips this (see FAST_CLEAN_EXIT_MS).
    // Spawns real shellper processes — skip in CI.
    // FLAKY (#1800, Spec 1658 Phase 10): failed 2 of ~22 full POSIX suite runs by never
    // receiving session-gave-up (stuck at the 30 s timeout, like 'respects maxRestarts limit').
    // It subscribes before createSession, so it is not the listener race fixed in the stderr
    // test. The restart-log capture below dumps the manager's log if it recurs once un-skipped.
    it.skip('bounds a harness that exits 0 immediately, without applying crashLoopFallback', async () => {
      const shellperScript = path.resolve(
        path.dirname(new URL(import.meta.url).pathname),
        '../../../dist/terminal/shellper-main.js',
      );

      // #1800 evidence: the manager's own log, dumped if the give-up never arrives.
      const restartLog: string[] = [];
      const started = Date.now();
      const manager = new SessionManager({
        socketDir,
        shellperScript,
        nodeExecutable: process.execPath,
        logger: (message: string) => restartLog.push(`+${Date.now() - started}ms ${message}`),
      });

      const sentinel = path.join(socketDir, 'fallback-clean-exit');
      const onApply = vi.fn();
      const testEnv = { PATH: process.env.PATH || '/usr/bin:/bin' };

      // Subscribed before the session exists: `exit 0` can land during
      // createSession's own await.
      const cleanExits: string[] = [];
      manager.on('session-clean-exit', (id: string) => cleanExits.push(id));
      const errors: string[] = [];
      manager.on('session-error', (_id: string, err: Error) => errors.push(err.message));
      // Wait on the give-up itself, not on a fixed deadline: the outer test
      // timeout is the only bound (#1800).
      const gaveUp = new Promise<void>((resolve) => {
        manager.on('session-gave-up', (id: string) => {
          if (id === 'cleanexit-test') resolve();
        });
      });

      await manager.createSession({
        sessionId: 'cleanexit-test',
        command: '/bin/sh',
        args: ['-c', 'exit 0'],
        cwd: '/tmp',
        env: testEnv,
        cols: 80,
        rows: 24,
        restartOnExit: true,
        restartDelay: 50,
        maxRestarts: 3,
        crashLoopFallback: {
          args: ['-c', `touch '${sentinel}' && sleep 30`],
          env: testEnv,
          onApply,
        },
      });
      const ceInfo = manager.getSessionInfo('cleanexit-test');
      if (ceInfo) shellperPids.add(ceInfo.pid);
      cleanupFns.push(async () => {
        try { await manager.killSession('cleanexit-test'); } catch { /* noop */ }
      });

      // Bugfix #1264: each clean exit reruns the harness; because this one
      // exits instantly, the fast-clean-exit valve trips and the session is
      // given up. Crucially it is NOT via the restart budget, and the
      // crashLoopFallback is still never applied (#1149).
      await new Promise<void>((resolve, reject) => {
        const stuck = setTimeout(() => {
          reject(new Error(`#1800: no session-gave-up after 25s; errors=${JSON.stringify(errors)}; restart log:\n${restartLog.join('\n')}`));
        }, 25_000);
        gaveUp.then(() => {
          clearTimeout(stuck);
          resolve();
        });
      });

      expect(manager.getSessionInfo('cleanexit-test')).toBeNull();
      // Not a "clean exit ends the session" event any more — that concept is gone.
      expect(cleanExits).toEqual([]);
      expect(errors.some((m) => m.includes('immediately after launch'))).toBe(true);
      expect(errors.some((m) => m.includes('Max restarts'))).toBe(false);
      expect(onApply).not.toHaveBeenCalled();
      expect(fs.existsSync(sentinel)).toBe(false);
    }, 30000);
  });

  describe('isCrashLooping (Issue #1149)', () => {
    it('returns false below the failure threshold', () => {
      const now = 1_000_000;
      expect(isCrashLooping([], now)).toBe(false);
      expect(isCrashLooping([now - 1000], now)).toBe(false);
      expect(isCrashLooping([now - 2000, now - 1000], now)).toBe(false);
    });

    it('returns true at 3 failures inside the window', () => {
      const now = 1_000_000;
      expect(isCrashLooping([now - 5000, now - 2500, now], now)).toBe(true);
    });

    it('ignores failures older than the window', () => {
      const now = 1_000_000;
      const stale = now - CRASH_LOOP_WINDOW_MS - 1;
      expect(isCrashLooping([stale, now - 2000, now - 1000], now)).toBe(false);
    });

    it('counts a failure exactly at the window boundary', () => {
      const now = 1_000_000;
      const edge = now - CRASH_LOOP_WINDOW_MS;
      expect(isCrashLooping([edge, now - 1000, now], now)).toBe(true);
    });
  });

  describe('shutdown (disconnect without killing)', () => {
    it('disconnects clients but leaves shellper processes alive', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-shutdown.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Reconnect to register the session
      const client = await manager.reconnectSession(
        'shutdown-test',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        expect(manager.listSessions().size).toBe(1);
        expect(client.connected).toBe(true);

        // Shutdown should disconnect but NOT kill the shellper
        manager.shutdown();

        expect(manager.listSessions().size).toBe(0);

        // The shellper should still be accepting connections (still alive)
        const client2 = new ShellperClient(socketPath);
        cleanupFns.push(() => client2.disconnect());
        const welcome = await client2.connect();
        expect(welcome.pid).toBeGreaterThan(0);
        client2.disconnect();
      }
    });
  });

  describe('stop/reconnect/replay integration', () => {
    it('disconnects Tower connection, reconnects, and receives replay', async () => {
      const socketPath = testEndpointIn(socketDir, 'shellper-replay.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        1000,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Connect first client
      const client1 = await manager.reconnectSession(
        'replay-test',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client1) {
        // Simulate PTY output that goes into the replay buffer
        capturedPty!.simulateData('hello world\r\n');
        await new Promise((r) => setTimeout(r, 50));

        // Disconnect (simulates Tower stop) — shutdown doesn't kill shellper
        manager.shutdown();
        expect(manager.listSessions().size).toBe(0);

        // Wait for socket to fully close
        await new Promise((r) => setTimeout(r, 100));

        // Reconnect — shellper is still alive
        const manager2 = new SessionManager({
          socketDir,
          shellperScript: '/nonexistent/shellper.js',
          nodeExecutable: process.execPath,
        });

        const client2 = await manager2.reconnectSession(
          'replay-test',
          socketPath,
          process.pid,
          Date.now(),
        );

        if (client2) {
          cleanupFns.push(() => client2.disconnect());
          expect(client2.connected).toBe(true);

          // Wait for replay to arrive
          const replayPromise = new Promise<Buffer>((resolve) => {
            client2.on('replay', (data: Buffer) => resolve(data));
          });

          const replayData = await Promise.race([
            replayPromise,
            new Promise<Buffer>((_, reject) => setTimeout(() => reject(new Error('replay timeout')), 3000)),
          ]);

          // Replay should contain the data written before disconnect
          expect(replayData.toString()).toContain('hello world');
        }
      }
    });
  });

  describe('reconnectSession', () => {
    it('returns null for dead process', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Use a PID that doesn't exist
      const result = await manager.reconnectSession('test', '/tmp/nonexistent.sock', 999999, Date.now());
      expect(result).toBeNull();
    });

    it('logs reason when reconnect fails: dead process', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      await manager.reconnectSession('dead-pid', '/tmp/nonexistent.sock', 999999, Date.now());
      expect(logs.some((m) => m.includes('reconnect failed: process 999999 is dead'))).toBe(true);
    });

    it('logs reason when reconnect fails: socket missing', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Use actual process start time so we pass the PID reuse check
      const actualStartTime = await getProcessStartTime(process.pid);
      if (actualStartTime === null) return; // Skip if can't determine start time
      await manager.reconnectSession('no-socket', '/tmp/nonexistent.sock', process.pid, actualStartTime);
      expect(logs.some((m) => m.includes('reconnect failed: socket missing'))).toBe(true);
    });

    it('logs reason when reconnect fails: PID reused (start time mismatch)', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Use our own PID (alive) but a wildly wrong start time to trigger PID reuse detection
      await manager.reconnectSession('pid-reuse', '/tmp/nonexistent.sock', process.pid, 1000);
      expect(logs.some((m) => m.includes('reconnect failed: PID') && m.includes('reused (start time mismatch)'))).toBe(true);
    });

    // POSIX-only assertion: a socket FILE with no listener (connect refused).
    // A Windows pipe exists only while it listens; its missing-endpoint case is
    // shellper-windows-transport.test.ts: 'is identity-refused when the
    // endpoint does not exist but the pid is alive'.
    it.skipIf(process.platform === 'win32')('logs reason when reconnect fails: connect error', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Create a real socket file that nothing is listening on
      const staleSocketPath = path.join(socketDir, 'shellper-connect-err.sock');
      const tmpServer = net.createServer();
      await new Promise<void>((resolve) => tmpServer.listen(staleSocketPath, resolve));
      await new Promise<void>((resolve) => tmpServer.close(resolve));

      // If Node cleaned up the socket, skip (can't reproduce connect error without a socket file)
      if (!fs.existsSync(staleSocketPath)) return;

      const actualStartTime = await getProcessStartTime(process.pid);
      if (actualStartTime === null) return;

      await manager.reconnectSession('connect-err', staleSocketPath, process.pid, actualStartTime);
      expect(logs.some((m) => m.includes('reconnect failed: connect error:'))).toBe(true);
    });

    it('returns null if socket file missing', async () => {
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Use our own PID (alive) but nonexistent socket
      const result = await manager.reconnectSession('test', '/tmp/nonexistent.sock', process.pid, Date.now());
      expect(result).toBeNull();
    });

    it('reconnects to a live shellper', async () => {
      // Create a real mock shellper
      const socketPath = testEndpointIn(socketDir, 'shellper-reconnect.sock');
      let mockPty: MockPty | null = null;
      const shellper = new ShellperProcess(
        () => {
          mockPty = new MockPty();
          return mockPty;
        },
        socketPath,
        1000,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
      });

      // Use our own PID since the shellper doesn't have its own process
      // and the socket is alive. We mock start time validation.
      const client = await manager.reconnectSession(
        'reconnect-test',
        socketPath,
        process.pid,
        Date.now(),
      );

      // This might be null on CI due to start time validation.
      // The key test is that it attempts connection properly.
      if (client) {
        cleanupFns.push(() => client.disconnect());
        expect(client.connected).toBe(true);
        expect(manager.listSessions().size).toBe(1);
      }
    });
  });

  describe('logger callback', () => {
    it('logs session creation', async () => {
      const logs: string[] = [];
      const socketPath = testEndpointIn(socketDir, 'shellper-logcreate.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      const client = await manager.reconnectSession(
        'log-create',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        cleanupFns.push(() => client.disconnect());
        expect(logs.some((m) => m.includes('Session log-create reconnected: pid='))).toBe(true);
      }
    });

    it('logs kill session', async () => {
      const logs: string[] = [];
      const socketPath = testEndpointIn(socketDir, 'shellper-logkill.sock');

      const shellper = new ShellperProcess(
        () => new MockPty(),
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      const client = await manager.reconnectSession(
        'log-kill',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        await manager.killSession('log-kill');
        expect(logs.some((m) => m.includes('Killing session log-kill: pid='))).toBe(true);
      }
    });

    it('logs unexpected disconnect', async () => {
      const logs: string[] = [];
      const socketPath = testEndpointIn(socketDir, 'shellper-logdisconnect.sock');

      const shellper = new ShellperProcess(
        () => new MockPty(),
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      const client = await manager.reconnectSession(
        'log-disconnect',
        socketPath,
        process.pid,
        Date.now(),
      );

      if (client) {
        const errorPromise = new Promise<void>((resolve) => {
          manager.on('session-error', () => resolve());
        });

        // Crash the shellper
        shellper.shutdown();
        await Promise.race([
          errorPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);

        expect(logs.some((m) => m.includes('Session log-disconnect shellper disconnected unexpectedly'))).toBe(true);
      } else {
        shellper.shutdown();
      }
    });

    it('logs reconnect attempt with pid and socket', async () => {
      const logs: string[] = [];
      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Will fail (dead pid), but should still log the attempt first
      await manager.reconnectSession('attempt-test', '/tmp/some.sock', 999999, Date.now());
      expect(logs.some((m) => m.includes('Reconnecting session attempt-test: pid=999999, socket=/tmp/some.sock'))).toBe(true);
    });
  });

  describe('auto-restart logging', () => {
    it('logs auto-restart count, max, and delay', async () => {
      const logs: string[] = [];
      const socketPath = testEndpointIn(socketDir, 'shellper-autorestart-log.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', ['-l'], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Reconnect with restart options to enable auto-restart
      const client = await manager.reconnectSession(
        'restart-log',
        socketPath,
        process.pid,
        Date.now(),
        {
          command: '/bin/bash',
          args: ['-l'],
          cwd: '/tmp',
          env: {},
          restartDelay: 100,
          maxRestarts: 3,
        },
      );

      if (client) {
        const restartPromise = new Promise<void>((resolve) => {
          manager.on('session-restart', () => resolve());
        });

        // Simulate PTY exit to trigger auto-restart
        capturedPty!.simulateExit(1);
        await Promise.race([
          restartPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);

        expect(logs.some((m) => m.includes('Session restart-log auto-restart #1/3 in 100ms'))).toBe(true);
      }
    });

    it('logs max restarts exceeded', async () => {
      const logs: string[] = [];
      const socketPath = testEndpointIn(socketDir, 'shellper-maxrestart-log.sock');
      let capturedPty: MockPty | null = null;

      const shellper = new ShellperProcess(
        () => {
          capturedPty = new MockPty();
          return capturedPty;
        },
        socketPath,
        100,
      );
      await shellper.start('/bin/bash', ['-l'], '/tmp', {}, 80, 24);
      cleanupFns.push(() => shellper.shutdown());

      const manager = new SessionManager({
        socketDir,
        shellperScript: '/nonexistent/shellper.js',
        nodeExecutable: process.execPath,
        logger: (msg) => logs.push(msg),
      });

      // Reconnect with maxRestarts=1
      const client = await manager.reconnectSession(
        'maxrestart-log',
        socketPath,
        process.pid,
        Date.now(),
        {
          command: '/bin/bash',
          args: ['-l'],
          cwd: '/tmp',
          env: {},
          restartDelay: 50,
          maxRestarts: 1,
        },
      );

      if (client) {
        // First exit: triggers restart #1/1
        const restart1 = new Promise<void>((resolve) => {
          manager.on('session-restart', () => resolve());
        });
        capturedPty!.simulateExit(1);
        await Promise.race([
          restart1,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);

        // Wait for SPAWN to fire (restartDelay=50ms)
        await new Promise((r) => setTimeout(r, 100));

        // Second exit: restartCount (1) >= maxRestarts (1), should log exhausted
        const errorPromise = new Promise<void>((resolve) => {
          manager.on('session-error', (_id: string, err: Error) => {
            if (err.message.includes('Max restarts')) resolve();
          });
        });
        capturedPty!.simulateExit(1);
        await Promise.race([
          errorPromise,
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);

        expect(logs.some((m) => m.includes('Session maxrestart-log exhausted max restarts (1)'))).toBe(true);
      }
    });
  });
});

describe('StderrBuffer', () => {
  it('retains last maxLines lines (ring buffer)', () => {
    const buf = new StderrBuffer(5, 10000);
    for (let i = 0; i < 10; i++) {
      buf.push(`line ${i}\n`);
    }
    const lines = buf.getLines();
    expect(lines).toEqual(['line 5', 'line 6', 'line 7', 'line 8', 'line 9']);
  });

  it('retains last 500 lines with default config', () => {
    const buf = new StderrBuffer();
    for (let i = 0; i < 600; i++) {
      buf.push(`line ${i}\n`);
    }
    const lines = buf.getLines();
    expect(lines.length).toBe(500);
    expect(lines[0]).toBe('line 100');
    expect(lines[499]).toBe('line 599');
  });

  it('truncates lines at maxLineLength', () => {
    const buf = new StderrBuffer(500, 100);
    const longLine = 'x'.repeat(200);
    buf.push(longLine + '\n');
    const lines = buf.getLines();
    expect(lines.length).toBe(1);
    expect(lines[0].length).toBe(100);
  });

  it('truncates at 10000 chars with default config', () => {
    const buf = new StderrBuffer();
    const longLine = 'A'.repeat(20000);
    buf.push(longLine + '\n');
    const lines = buf.getLines();
    expect(lines[0].length).toBe(10000);
  });

  it('replaces U+FFFD with ?', () => {
    const buf = new StderrBuffer();
    buf.push('hello \uFFFD world \uFFFD\n');
    const lines = buf.getLines();
    expect(lines[0]).toBe('hello ? world ?');
  });

  it('handles partial lines across chunks', () => {
    const buf = new StderrBuffer();
    buf.push('hello ');
    buf.push('world\n');
    const lines = buf.getLines();
    expect(lines).toEqual(['hello world']);
  });

  it('flushes partial line into buffer', () => {
    const buf = new StderrBuffer();
    buf.push('incomplete');
    expect(buf.getLines()).toEqual([]);
    buf.flush();
    expect(buf.getLines()).toEqual(['incomplete']);
  });

  it('flush truncates partial line at maxLineLength', () => {
    const buf = new StderrBuffer(500, 50);
    buf.push('x'.repeat(100));
    buf.flush();
    const lines = buf.getLines();
    expect(lines[0].length).toBe(50);
  });

  it('flush is no-op when no partial line', () => {
    const buf = new StderrBuffer();
    buf.push('complete\n');
    buf.flush();
    expect(buf.getLines()).toEqual(['complete']);
  });

  it('hasContent returns true for buffered lines', () => {
    const buf = new StderrBuffer();
    expect(buf.hasContent()).toBe(false);
    buf.push('line\n');
    expect(buf.hasContent()).toBe(true);
  });

  it('hasContent returns true for partial content', () => {
    const buf = new StderrBuffer();
    buf.push('partial');
    expect(buf.hasContent()).toBe(true);
  });

  it('getLines returns a copy', () => {
    const buf = new StderrBuffer();
    buf.push('a\nb\n');
    const lines1 = buf.getLines();
    lines1.push('c');
    expect(buf.getLines()).toEqual(['a', 'b']);
  });

  it('handles empty lines', () => {
    const buf = new StderrBuffer();
    buf.push('a\n\nb\n');
    expect(buf.getLines()).toEqual(['a', '', 'b']);
  });

  it('handles chunk ending with newline', () => {
    const buf = new StderrBuffer();
    buf.push('line1\nline2\n');
    expect(buf.getLines()).toEqual(['line1', 'line2']);
    // No partial line
    buf.flush();
    expect(buf.getLines()).toEqual(['line1', 'line2']);
  });
});

describe('stderr tail logging (integration)', () => {
  let socketDir: string;
  let cleanupFns: (() => void)[] = [];
  // Bugfix #341: Track shellper PIDs to kill in afterEach (see SessionManager describe)
  const stderrShellperPids = new Set<number>();

  const shellperScript = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '../../../dist/terminal/shellper-main.js',
  );

  beforeEach(() => {
    socketDir = tmpDir();
    cleanupFns = [];
  });

  afterEach(async () => {
    for (const fn of cleanupFns) {
      try { await fn(); } catch { /* noop */ }
    }
    try {
      await stopShellperTrees(stderrShellperPids, socketDir);
    } finally {
      await new Promise((r) => setTimeout(r, 100));
      rmrf(socketDir);
    }
  });

  it.skipIf(skipRealShellper)('logs session exit without stderr tail (stderr goes to file)', async () => {
    // Bugfix #324: stderr is redirected to a log file (not a pipe), so
    // logStderrTail returns early (stderrBuffer is null). No "Last stderr"
    // message is expected — diagnostics are in the .log file instead.
    const logs: string[] = [];
    const manager = new SessionManager({
      socketDir,
      shellperScript,
      nodeExecutable: process.execPath,
      logger: (msg) => logs.push(msg),
    });

    // Subscribed before the session exists: `exit 0` can land during createSession's
    // own await, and a listener added after it would wait forever.
    const exited = new Promise<void>((resolve) => {
      manager.on('session-exit', (id: string) => {
        if (id === 'stderr-exit-test') resolve();
      });
    });

    const client = await manager.createSession({
      sessionId: 'stderr-exit-test',
      command: '/bin/sh',
      args: ['-c', 'echo "stderr msg" >&2; exit 0'],
      cwd: '/tmp',
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      cols: 80,
      rows: 24,
    });
    const seInfo = manager.getSessionInfo('stderr-exit-test');
    if (seInfo) stderrShellperPids.add(seInfo.pid);
    cleanupFns.push(async () => {
      try { await manager.killSession('stderr-exit-test'); } catch { /* noop */ }
    });

    await exited;
    await new Promise((r) => setTimeout(r, 500));

    expect(logs.some((m) => m.includes('Session stderr-exit-test exited (code=0)'))).toBe(true);
    // stderr goes to file now — no pipe-based "Last stderr" tail
    expect(logs.some((m) => m.includes('last stderr'))).toBe(false);
  }, 15000);

  it.skipIf(skipRealShellper)('logs session kill without stderr tail (stderr goes to file)', async () => {
    // Bugfix #324: stderr goes to a file, not a pipe — no "Last stderr" log.
    const logs: string[] = [];
    const manager = new SessionManager({
      socketDir,
      shellperScript,
      nodeExecutable: process.execPath,
      logger: (msg) => logs.push(msg),
    });

    const client = await manager.createSession({
      sessionId: 'stderr-kill-test',
      command: '/bin/cat',
      args: [],
      cwd: '/tmp',
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      cols: 80,
      rows: 24,
    });
    const skInfo = manager.getSessionInfo('stderr-kill-test');
    if (skInfo) stderrShellperPids.add(skInfo.pid);

    // Wait briefly for shellper to start
    await new Promise((r) => setTimeout(r, 500));

    await manager.killSession('stderr-kill-test');
    await new Promise((r) => setTimeout(r, 500));

    // killSession logs stderr with exitCode=-1
    expect(logs.some((m) => m.includes('Session stderr-kill-test exited (code=-1)'))).toBe(true);
    // stderr goes to file now — no pipe-based "Last stderr" tail
    expect(logs.some((m) => m.includes('last stderr'))).toBe(false);
  }, 15000);

  it.skipIf(skipRealShellper)('does not log stderr for reconnected sessions', async () => {
    const logs: string[] = [];
    const socketPath = path.join(socketDir, 'shellper-no-stderr.sock');
    let mockPty: MockPty | null = null;

    const shellper = new ShellperProcess(
      () => {
        mockPty = new MockPty();
        return mockPty;
      },
      socketPath,
      100,
    );
    await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);
    cleanupFns.push(() => shellper.shutdown());

    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
      logger: (msg) => logs.push(msg),
    });

    const client = await manager.reconnectSession(
      'no-stderr-test',
      socketPath,
      process.pid,
      Date.now(),
    );

    if (client) {
      await manager.killSession('no-stderr-test');
      await new Promise((r) => setTimeout(r, 200));
      // No stderr tail log — reconnected sessions have no stderr capture
      expect(logs.some((m) => m.includes('last stderr'))).toBe(false);
    }
  });

  // FLAKY (#1800; skipped by spir-1797, 2026-10-13): intermittently times out locally
  // waiting for the session-exit event (2 of 4 full-suite runs); unrelated to Spec 1797.
  // Already skipped under CI.
  it.skip('no stderr tail logged for file-based stderr (Bugfix #324)', async () => {
    // Bugfix #324: stderr goes to a file — stderrBuffer is null, so
    // logStderrTail returns early. No "Last stderr" messages at all.
    const logs: string[] = [];
    const manager = new SessionManager({
      socketDir,
      shellperScript,
      nodeExecutable: process.execPath,
      logger: (msg) => logs.push(msg),
    });

    const client = await manager.createSession({
      sessionId: 'stderr-dedup-test',
      command: '/bin/sh',
      args: ['-c', 'echo "dedup stderr" >&2; exit 1'],
      cwd: '/tmp',
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
      cols: 80,
      rows: 24,
    });
    const sdInfo = manager.getSessionInfo('stderr-dedup-test');
    if (sdInfo) stderrShellperPids.add(sdInfo.pid);
    cleanupFns.push(async () => {
      try { await manager.killSession('stderr-dedup-test'); } catch { /* noop */ }
    });

    // Wait for exit event
    await new Promise<void>((resolve) => {
      manager.on('session-exit', () => resolve());
    });
    await new Promise((r) => setTimeout(r, 500));

    // No "Last stderr" entries — stderr goes to file, not pipe
    const stderrLogCount = logs.filter((m) => m.includes('last stderr')).length;
    expect(stderrLogCount).toBe(0);
  }, 15000);
});

describe('getProcessStartTime', () => {
  it('returns a timestamp for the current process', async () => {
    const startTime = await getProcessStartTime(process.pid);
    // On macOS and Linux, this should return a valid timestamp
    if (process.platform === 'darwin' || process.platform === 'linux') {
      expect(startTime).not.toBeNull();
      expect(startTime!).toBeGreaterThan(0);
      // Should be within the last hour
      expect(startTime!).toBeGreaterThan(Date.now() - 3600_000);
      expect(startTime!).toBeLessThanOrEqual(Date.now());
    }
  });

  it('returns null for a non-existent PID', async () => {
    const startTime = await getProcessStartTime(999999);
    expect(startTime).toBeNull();
  });

  it('returns consistent results for repeated calls', async () => {
    const t1 = await getProcessStartTime(process.pid);
    const t2 = await getProcessStartTime(process.pid);
    if (t1 !== null && t2 !== null) {
      // Should be very close (within 1 second)
      expect(Math.abs(t1 - t2)).toBeLessThan(1000);
    }
  });
});

// Bugfix #1877: only a KNOWN start-time mismatch proves a pid reused. An
// unknown start time on either side must not, or a transient `ps` failure
// would turn the #1686 "never delete a live shellper row" rule off.
describe('isShellperPidReused', () => {
  // Spec 1658: getProcessStartTime reads no start time on Windows, so there a
  // pid never reads as reused (identity is the WELCOME check on reconnect).
  it.skipIf(process.platform === 'win32')('is true when the live process started at a different time than recorded', async () => {
    const startTime = (await getProcessStartTime(process.pid))!;
    expect(await isShellperPidReused(process.pid, startTime - 24 * 60 * 60 * 1000)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('is false when the recorded start time matches the live process', async () => {
    const startTime = (await getProcessStartTime(process.pid))!;
    expect(await isShellperPidReused(process.pid, startTime)).toBe(false);
  });

  it('is false when no start time was recorded', async () => {
    expect(await isShellperPidReused(process.pid, null)).toBe(false);
  });

  it('is false when the live start time cannot be read', async () => {
    expect(await isShellperPidReused(999999, Date.now())).toBe(false);
  });
});

describe('schema migration', () => {
  it('GLOBAL_SCHEMA includes shellper columns', async () => {
    const { GLOBAL_SCHEMA } = await import('../../agent-farm/db/schema.js');
    expect(GLOBAL_SCHEMA).toContain('shellper_socket TEXT');
    expect(GLOBAL_SCHEMA).toContain('shellper_pid INTEGER');
    expect(GLOBAL_SCHEMA).toContain('shellper_start_time INTEGER');
  });
});

describe('crash-loop give-up (Issue #1224)', () => {
  // Drive the setupAutoRestart exit handler to the maxRestarts give-up branch
  // and assert it reaps the shellper husk (process-group SIGTERM) so give-up
  // leaves no live-process-without-a-registry-row zombie.
  function fakeSession(pid: number, socketDir: string) {
    const client = new EventEmitter() as any;
    client.spawn = vi.fn();
    return {
      client,
      socketPath: path.join(socketDir, 'giveup.sock'),
      pid,
      startTime: 0,
      options: {
        sessionId: 'giveup-1',
        command: 'claude',
        args: [],
        cwd: '/tmp',
        env: {},
        restartOnExit: true,
        restartDelay: 1,
        maxRestarts: 1,
      },
      restartCount: 1, // already at the cap → next failing exit gives up
      restartResetTimer: null,
      failingExitTimes: [] as number[],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
    };
  }

  it('SIGTERMs the shellper process group on give-up', async () => {
    // Spec 1658: the POSIX branch's group signal; pin the seam on every host.
    // The Windows give-up reaps the session tree instead (process-tree tests).
    forceHostPlatform('linux');
    const socketDir = tmpDir();
    const HUSK_PID = 424242;
    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
    });
    const session = fakeSession(HUSK_PID, socketDir);
    (manager as any).sessions.set('giveup-1', session);

    const killed: Array<[number, string | number | undefined]> = [];
    const originalKill = process.kill;
    process.kill = ((pid: number, signal?: string | number) => {
      killed.push([pid, signal]);
      return true;
    }) as typeof process.kill;

    const errors: string[] = [];
    manager.on('session-error', (_id, err) => errors.push(err.message));

    try {
      (manager as any).setupAutoRestart(session, 'giveup-1');
      session.client.emit('exit', { code: 1, signal: null });

      // The whole process group is signalled (negative pid), once the teardown has read the
      // process table (#1813).
      await vi.waitFor(() => expect(killed).toContainEqual([-HUSK_PID, 'SIGTERM']));
      // Give-up surfaced as a session-error, and the session was dropped.
      expect(errors.some((m) => m.includes('Max restarts'))).toBe(true);
      expect((manager as any).sessions.has('giveup-1')).toBe(false);
    } finally {
      process.kill = originalKill;
      resetHostPlatformForTests();
      rmrf(socketDir);
    }
  });
});

describe('clean exits rerun the harness without recovery (Bugfix #1264)', () => {
  // A clean exit (double Ctrl-C, `/quit`, `exit`) ends the *harness*, not the
  // session: the shellper survives and the harness is rerun in the same PTY
  // with recovery disabled — a fresh conversation, because the user just
  // deliberately left the old one. Crashes and signal deaths keep restarting
  // WITH recovery; node-pty reports a signal death as code 0 with a signal
  // attached, so that stays the interesting negative case.
  //
  // (#1241 ended the session on a clean exit, which made double Ctrl-C
  // unrecoverable without a manual respawn — the #1264 regression.)
  function fakeSession(socketDir: string, freshLaunch?: { next: () => any }, command = 'claude') {
    const client = new EventEmitter() as any;
    client.spawn = vi.fn();
    return {
      client,
      socketPath: path.join(socketDir, 'clean-exit.sock'),
      pid: 424243,
      startTime: 0,
      options: {
        sessionId: 'clean-1',
        command,
        args: ['--resume', 'old-conversation-id'],
        cwd: '/tmp',
        env: { KEEP: '1' },
        restartOnExit: true,
        restartDelay: 1,
        maxRestarts: 50,
        freshLaunch,
      },
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [] as number[],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      // Just launched: exits driven in these tests count as "fast" unless a
      // test ages this deliberately (see the valve cases).
      lastSpawnAt: Date.now(),
      fastCleanExits: 0,
    };
  }

  function driveExit(
    exit: { code: number | null; signal: string | null },
    freshLaunch?: { next: () => any },
    command = 'claude',
  ) {
    const socketDir = tmpDir();
    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
    });
    const session = fakeSession(socketDir, freshLaunch, command);
    (manager as any).sessions.set('clean-1', session);
    const cleanExits: string[] = [];
    manager.on('session-clean-exit', (id: string) => cleanExits.push(id));
    const freshRestarts: string[] = [];
    manager.on('session-fresh-restart', (id: string) => freshRestarts.push(id));
    const gaveUp: Array<{ id: string; reason: string }> = [];
    manager.on('session-gave-up', (id: string, reason: string) => gaveUp.push({ id, reason }));
    (manager as any).setupAutoRestart(session, 'clean-1');
    session.client.emit('exit', exit);
    return { manager, session, cleanExits, freshRestarts, gaveUp, socketDir };
  }

  /** A fresh-launch factory that mints a new id per call, like the real one. */
  function fakeFreshLaunch() {
    let n = 0;
    return {
      calls: () => n,
      factory: {
        next: () => {
          n++;
          return { args: ['--session-id', `fresh-${n}`], env: { FRESH: String(n) } };
        },
      },
    };
  }

  it('reruns the harness and keeps the session alive on a clean exit', async () => {
    const fresh = fakeFreshLaunch();
    const { manager, session, cleanExits, freshRestarts, socketDir } = driveExit(
      { code: 0, signal: null },
      fresh.factory,
    );
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn).toHaveBeenCalledTimes(1);
      // The session must NOT be dropped — only an explicit kill ends it now.
      expect((manager as any).sessions.has('clean-1')).toBe(true);
      expect(cleanExits).toEqual([]);
      expect(freshRestarts).toEqual(['clean-1']);
    } finally {
      rmrf(socketDir);
    }
  });

  it('relaunches WITHOUT the recovery args — the headline guarantee', async () => {
    const fresh = fakeFreshLaunch();
    const { session, socketDir } = driveExit({ code: 0, signal: null }, fresh.factory);
    try {
      await new Promise((r) => setTimeout(r, 50));
      const argv = session.client.spawn.mock.calls[0][0].args;
      expect(argv).not.toContain('--resume');
      expect(argv).not.toContain('old-conversation-id');
      expect(argv).toEqual(['--session-id', 'fresh-1']);
      // The factory's env, plus the PTY's terminal type (Issue #1920).
      expect(session.client.spawn.mock.calls[0][0].env).toEqual({ FRESH: '1', TERM: 'xterm-256color' });
    } finally {
      rmrf(socketDir);
    }
  });

  it('mints a NEW conversation for every clean exit, never reusing the first', async () => {
    const fresh = fakeFreshLaunch();
    const { session, socketDir } = driveExit({ code: 0, signal: null }, fresh.factory);
    try {
      await new Promise((r) => setTimeout(r, 50));
      session.client.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 50));
      expect(fresh.calls()).toBe(2);
      expect(session.client.spawn.mock.calls[1][0].args).toEqual(['--session-id', 'fresh-2']);
    } finally {
      rmrf(socketDir);
    }
  });

  it('leaves the restart budget and crash-loop history untouched across many clean exits', async () => {
    // A user quitting their agent is a gesture, not a failure. A long-lived
    // architect can easily out-quit the 50-restart budget, and burning it would
    // eventually strand the session — the exact class of bug #1264 reported.
    const fresh = fakeFreshLaunch();
    const { session, socketDir } = driveExit({ code: 0, signal: null }, fresh.factory);
    try {
      for (let i = 0; i < 8; i++) {
        // Each rerun stayed up long enough to be genuinely used, so every exit
        // is a real quit rather than the broken-command case the valve catches.
        session.lastSpawnAt = Date.now() - (FAST_CLEAN_EXIT_MS + 1000);
        session.client.emit('exit', { code: 0, signal: null });
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(session.restartCount).toBe(0);
      expect(session.failingExitTimes).toEqual([]);
      // 9 = driveExit's own clean exit + the 8 driven above. Well past the
      // valve's threshold, and past it repeatedly — none of them count.
      expect(session.client.spawn.mock.calls.length).toBe(9);
    } finally {
      rmrf(socketDir);
    }
  });

  // Issue #1338 — a freshLaunch factory may signal `{ stop: true }` when the
  // architect harness was retired after launch (buildArchitectFreshLaunch does
  // this). next() cannot change the retained launch command, only the args/env —
  // and here the retained command IS the retired binary (a custom `gemini` command
  // whose harness was later removed). So the ONLY fail-closed move is to not
  // respawn at all. This is the end-to-end regression Codex asked for: exercise the
  // retained `command: "gemini"`, not just the returned args.
  it('does NOT respawn a retired-harness command on clean exit; ends the session with a visible reason (#1338)', async () => {
    const stopFactory = { next: () => ({ stop: true }) };
    const { manager, session, freshRestarts, gaveUp, socketDir } = driveExit(
      { code: 0, signal: null },
      stopFactory,
      'gemini', // the retained launch command is the retired binary itself
    );
    try {
      await new Promise((r) => setTimeout(r, 50));
      // Fail closed: the retired command is never relaunched...
      expect(session.client.spawn).not.toHaveBeenCalled();
      // ...the session is torn down rather than left half-alive with no process...
      expect((manager as any).sessions.has('clean-1')).toBe(false);
      expect(freshRestarts).toEqual([]);
      // ...and the reason is surfaced to the pane (session-gave-up → PtySession.notice).
      expect(gaveUp).toHaveLength(1);
      expect(gaveUp[0].reason).toMatch(/retired/i);
      expect(gaveUp[0].reason).toContain('gemini');
    } finally {
      rmrf(socketDir);
    }
  });

  // --- The fast-clean-exit valve (#1264) ---
  //
  // Unlimited reruns are correct for gestures but must not become an infinite
  // spawn loop for a harness that exits 0 on startup. `lastSpawnAt` is set to
  // "just now" by fakeSession, so every exit driven here counts as fast unless
  // the test ages it deliberately.

  it('gives up loudly after MAX_FAST_CLEAN_EXITS immediate clean exits', async () => {
    const fresh = fakeFreshLaunch();
    const socketDir = tmpDir();
    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
    });
    const session = fakeSession(socketDir, fresh.factory);
    (manager as any).sessions.set('clean-1', session);
    const gaveUp: Array<[string, string]> = [];
    manager.on('session-gave-up', (id: string, reason: string) => gaveUp.push([id, reason]));
    const errors: string[] = [];
    manager.on('session-error', (_id: string, e: Error) => errors.push(e.message));
    (manager as any).setupAutoRestart(session, 'clean-1');

    try {
      for (let i = 0; i < MAX_FAST_CLEAN_EXITS; i++) {
        session.client.emit('exit', { code: 0, signal: null });
        await new Promise((r) => setTimeout(r, 20));
      }
      // Stopped respawning, and the session is gone.
      expect((manager as any).sessions.has('clean-1')).toBe(false);
      // Loud: a user-facing reason, not just a log line. It must name the
      // behavior and say respawning stopped, so a misconfigured command is
      // diagnosable from the terminal alone.
      expect(gaveUp.length).toBe(1);
      expect(gaveUp[0][0]).toBe('clean-1');
      expect(gaveUp[0][1]).toMatch(/exited immediately/i);
      expect(gaveUp[0][1]).toMatch(/respawning has stopped/i);
      expect(errors.some((m) => /immediately after launch/.test(m))).toBe(true);
    } finally {
      rmrf(socketDir);
    }
  });

  it('resets the valve after one healthy session, so gestures stay unlimited', async () => {
    const fresh = fakeFreshLaunch();
    const { manager, session, socketDir } = driveExit({ code: 0, signal: null }, fresh.factory);
    try {
      await new Promise((r) => setTimeout(r, 30));
      expect(session.fastCleanExits).toBe(1);

      // The harness then stayed up long enough to be genuinely used, so the
      // next clean exit is a real quit and the counter must start over.
      session.lastSpawnAt = Date.now() - (FAST_CLEAN_EXIT_MS + 1000);
      session.client.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 30));

      expect(session.fastCleanExits).toBe(0);
      expect((manager as any).sessions.has('clean-1')).toBe(true);
    } finally {
      rmrf(socketDir);
    }
  });

  it('never trips the valve for exits that are slow enough to be real quits', async () => {
    const fresh = fakeFreshLaunch();
    const { manager, session, socketDir } = driveExit({ code: 0, signal: null }, fresh.factory);
    try {
      for (let i = 0; i < MAX_FAST_CLEAN_EXITS * 2; i++) {
        session.lastSpawnAt = Date.now() - (FAST_CLEAN_EXIT_MS + 1000);
        session.client.emit('exit', { code: 0, signal: null });
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(session.fastCleanExits).toBe(0);
      expect((manager as any).sessions.has('clean-1')).toBe(true);
    } finally {
      rmrf(socketDir);
    }
  });

  // Caught in review: `reconnectSession` accepted `freshLaunch` in its options
  // type but never copied it onto the session. Because a reconnected
  // architect's args already carry `--resume` (baked by the #832 restart
  // resolution), every clean exit AFTER a Tower restart would have relaunched
  // straight back into the conversation the user had just quit — the spec
  // violation this fix exists to prevent, on the most common surface there is.
  it('carries freshLaunch across reconnect, so post-Tower-restart clean exits stay fresh', async () => {
    const socketDir = tmpDir();
    let capturedPty: MockPty | null = null;
    const socketPath = testEndpointIn(socketDir, 'reconnect-fresh.sock');
    const shellper = new ShellperProcess(
      () => {
        capturedPty = new MockPty();
        return capturedPty;
      },
      socketPath,
      100,
      () => {},
      undefined,
      hostShellperAuth('reconnect-1'),
    );
    await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
    });

    try {
      const freshLaunch = { next: () => ({ args: ['--session-id', 'reconnect-fresh'] }) };
      // Reconnect exactly as Tower's reconciliation does, with the `--resume`
      // args the #832 restart resolution bakes in for a surviving architect.
      // The real start time: on POSIX reconnectSession validates it against
      // the process table to guard against PID reuse, and returns null on a
      // mismatch. On Windows the row's secret is the proof (Spec 1658).
      const startTime = (await getProcessStartTime(process.pid)) ?? 0;
      const client = await manager.reconnectSession('reconnect-1', socketPath, process.pid, startTime, {
        command: 'claude',
        args: ['--resume', 'abandoned-conversation'],
        cwd: '/tmp',
        env: {},
        restartDelay: 1,
        maxRestarts: 50,
        freshLaunch,
      }, hostReconnectAuth('reconnect-1'));
      expect(client).not.toBeNull();

      const spawnSpy = vi.fn();
      const realSpawn = client!.spawn.bind(client!);
      client!.spawn = (msg: any) => { spawnSpy(msg); return realSpawn(msg); };

      capturedPty!.simulateExit(0);
      await new Promise((r) => setTimeout(r, 200));

      expect(spawnSpy).toHaveBeenCalledTimes(1);
      const argv = spawnSpy.mock.calls[0][0].args;
      expect(argv).not.toContain('--resume');
      expect(argv).not.toContain('abandoned-conversation');
      expect(argv).toEqual(['--session-id', 'reconnect-fresh']);
      // And the session survived, as on any other clean exit.
      expect(manager.getSessionInfo('reconnect-1')).not.toBeNull();
    } finally {
      shellper.shutdown();
      rmrf(socketDir);
    }
  });

  it('reuses the current args when no fresh-launch factory is supplied', async () => {
    // Sessions with no recovery concept (plain shells) still rerun.
    const { session, socketDir } = driveExit({ code: 0, signal: null });
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn).toHaveBeenCalledTimes(1);
      expect(session.client.spawn.mock.calls[0][0].args).toEqual(['--resume', 'old-conversation-id']);
    } finally {
      rmrf(socketDir);
    }
  });

  it('still respawns after a signal death (code 0 with a signal), WITH recovery', async () => {
    const fresh = fakeFreshLaunch();
    const { session, socketDir } = driveExit({ code: 0, signal: '9' }, fresh.factory);
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn).toHaveBeenCalledTimes(1);
      expect(session.restartCount).toBe(1);
      // An unnatural exit must revive the SAME conversation — the fresh-launch
      // factory is for clean exits only and must not have been consulted.
      expect(fresh.calls()).toBe(0);
      expect(session.client.spawn.mock.calls[0][0].args).toEqual(['--resume', 'old-conversation-id']);
    } finally {
      rmrf(socketDir);
    }
  });

  it('still respawns after a crash (nonzero exit), WITH recovery', async () => {
    const fresh = fakeFreshLaunch();
    const { session, socketDir } = driveExit({ code: 1, signal: null }, fresh.factory);
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn).toHaveBeenCalledTimes(1);
      expect(session.restartCount).toBe(1);
      expect(fresh.calls()).toBe(0);
      expect(session.client.spawn.mock.calls[0][0].args).toEqual(['--resume', 'old-conversation-id']);
      expect(session.failingExitTimes.length).toBe(1);
    } finally {
      rmrf(socketDir);
    }
  });
  // Issue #1920: a relaunch is how an architect born without TERM (and so drawing claude's ASCII
  // `>` composer marker) gets one, so both relaunch SPAWN frames must carry it, whatever env the
  // session's stored options hold.
  it('a crash relaunch carries TERM=xterm-256color alongside the stored env (#1920)', async () => {
    const { session, socketDir } = driveExit({ code: 1, signal: null });
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn.mock.calls[0][0].env).toEqual({ KEEP: '1', TERM: 'xterm-256color' });
    } finally {
      rmrf(socketDir);
    }
  });

  it('a clean-exit rerun with no factory carries TERM=xterm-256color too (#1920)', async () => {
    const { session, socketDir } = driveExit({ code: 0, signal: null });
    try {
      await new Promise((r) => setTimeout(r, 50));
      expect(session.client.spawn.mock.calls[0][0].env).toEqual({ KEEP: '1', TERM: 'xterm-256color' });
    } finally {
      rmrf(socketDir);
    }
  });
});

describe('failing exits ask crashRelaunch for the relaunch args (Bugfix #2066)', () => {
  // A first launch pins a new conversation (`--session-id <id>`). Once that
  // conversation has a message, the harness refuses the same id, so replaying
  // the launch args after a crash or kill burned all 50 restarts on the refusal.
  // The caller's crashRelaunch decides at each failing exit; null keeps the args.
  const PINNED = ['--session-id', 'conv-1'];
  const RESUME = ['--resume', 'conv-1'];

  function fakeSession(socketDir: string, extra: Record<string, unknown> = {}) {
    const client = new EventEmitter() as any;
    client.spawn = vi.fn();
    return {
      client,
      socketPath: path.join(socketDir, 'crash-relaunch.sock'),
      pid: 424244,
      startTime: 0,
      options: {
        sessionId: 'crash-1',
        command: 'claude',
        args: PINNED,
        cwd: '/tmp',
        env: { KEEP: '1' },
        restartOnExit: true,
        restartDelay: 1,
        maxRestarts: 50,
        ...extra,
      },
      restartCount: 0,
      restartResetTimer: null,
      failingExitTimes: [] as number[],
      stderrBuffer: null,
      stderrStream: null,
      stderrTailLogged: false,
      recoveryRounds: 0,
      lastRecoveryAt: 0,
      lastSpawnAt: Date.now(),
      fastCleanExits: 0,
    };
  }

  function setup(extra: Record<string, unknown> = {}) {
    const socketDir = tmpDir();
    const logs: string[] = [];
    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
      logger: (m: string) => logs.push(m),
    });
    const session = fakeSession(socketDir, extra);
    (manager as any).sessions.set('crash-1', session);
    (manager as any).setupAutoRestart(session, 'crash-1');
    const exit = async (e: { code: number | null; signal: string | null }) => {
      session.client.emit('exit', e);
      await new Promise((r) => setTimeout(r, 30));
    };
    return { manager, session, socketDir, logs, exit };
  }

  const spawnedArgs = (session: ReturnType<typeof fakeSession>) =>
    session.client.spawn.mock.calls.map((c: any[]) => c[0].args);

  it('a killed harness (signal death) relaunches with the args crashRelaunch returns', async () => {
    const crashRelaunch = { next: vi.fn(() => ({ args: RESUME, env: { RESUMED: '1' } })) };
    const { session, socketDir, exit } = setup({ crashRelaunch });
    try {
      await exit({ code: 0, signal: '9' });
      expect(crashRelaunch.next).toHaveBeenCalledTimes(1);
      expect(spawnedArgs(session)).toEqual([RESUME]);
      expect(session.client.spawn.mock.calls[0][0].env).toEqual({ RESUMED: '1', TERM: 'xterm-256color' });
      expect(session.restartCount).toBe(1);
    } finally {
      rmrf(socketDir);
    }
  });

  it('a crash (nonzero exit) relaunches with the args crashRelaunch returns', async () => {
    const crashRelaunch = { next: vi.fn(() => ({ args: RESUME })) };
    const { session, socketDir, exit } = setup({ crashRelaunch });
    try {
      await exit({ code: 1, signal: null });
      expect(spawnedArgs(session)).toEqual([RESUME]);
      // No env returned: the stored env stands.
      expect(session.client.spawn.mock.calls[0][0].env).toEqual({ KEEP: '1', TERM: 'xterm-256color' });
    } finally {
      rmrf(socketDir);
    }
  });

  it('null keeps the current args (a pinned conversation that does not exist yet)', async () => {
    const crashRelaunch = { next: vi.fn(() => null) };
    const { session, socketDir, exit } = setup({ crashRelaunch });
    try {
      await exit({ code: 1, signal: null });
      expect(crashRelaunch.next).toHaveBeenCalledTimes(1);
      expect(spawnedArgs(session)).toEqual([PINNED]);
    } finally {
      rmrf(socketDir);
    }
  });

  it('asks again at every failing exit, not once: the conversation appears after the first message', async () => {
    let conversationExists = false;
    const crashRelaunch = { next: vi.fn(() => (conversationExists ? { args: RESUME } : null)) };
    const { session, socketDir, exit } = setup({ crashRelaunch });
    try {
      await exit({ code: 0, signal: '9' });
      conversationExists = true;
      await exit({ code: 0, signal: '9' });
      expect(crashRelaunch.next).toHaveBeenCalledTimes(2);
      expect(spawnedArgs(session)).toEqual([PINNED, RESUME]);
    } finally {
      rmrf(socketDir);
    }
  });

  it('a clean exit never asks it: the fresh-launch rerun (#1264) is unchanged', async () => {
    const crashRelaunch = { next: vi.fn(() => ({ args: RESUME })) };
    const freshLaunch = { next: vi.fn(() => ({ args: ['--session-id', 'fresh-1'] })) };
    const { session, socketDir, exit } = setup({ crashRelaunch, freshLaunch });
    try {
      await exit({ code: 0, signal: null });
      expect(crashRelaunch.next).not.toHaveBeenCalled();
      expect(spawnedArgs(session)).toEqual([['--session-id', 'fresh-1']]);
    } finally {
      rmrf(socketDir);
    }
  });

  it('a crash-loop fallback (#1149) applied on the same exit wins over it', async () => {
    const crashRelaunch = { next: vi.fn(() => ({ args: ['--resume', 'unresumable'] })) };
    const onApply = vi.fn();
    const crashLoopFallback = { args: ['--session-id', 'fallback-1'], env: { FALLBACK: '1' }, onApply };
    const { session, socketDir, exit } = setup({ crashRelaunch, crashLoopFallback, args: ['--resume', 'unresumable'] });
    try {
      // Two failing exits already in the window: this one makes the crash loop.
      const now = Date.now();
      session.failingExitTimes.push(now - 2, now - 1);
      await exit({ code: 1, signal: null });
      expect(crashRelaunch.next).toHaveBeenCalledTimes(1);
      expect(onApply).toHaveBeenCalledTimes(1);
      expect(spawnedArgs(session)).toEqual([['--session-id', 'fallback-1']]);
    } finally {
      rmrf(socketDir);
    }
  });

  it('a throwing crashRelaunch is logged and the current args are kept; the respawn still happens', async () => {
    const crashRelaunch = { next: vi.fn(() => { throw new Error('state unreadable'); }) };
    const { session, socketDir, logs, exit } = setup({ crashRelaunch });
    try {
      await exit({ code: 1, signal: null });
      expect(spawnedArgs(session)).toEqual([PINNED]);
      expect(logs.some((m) => m.includes('crash relaunch failed') && m.includes('state unreadable'))).toBe(true);
    } finally {
      rmrf(socketDir);
    }
  });

  it('is not asked on the exit that gives up, which relaunches nothing', async () => {
    forceHostPlatform('linux');
    const crashRelaunch = { next: vi.fn(() => ({ args: RESUME })) };
    const { manager, session, socketDir, logs } = setup({ crashRelaunch, maxRestarts: 1 });
    session.restartCount = 1;   // at the cap: this failing exit gives up
    const originalKill = process.kill;
    process.kill = (() => true) as typeof process.kill;   // the give-up reaps the (fake) shellper group
    try {
      session.client.emit('exit', { code: 1, signal: null });
      await new Promise((r) => setTimeout(r, 30));
      expect(crashRelaunch.next).not.toHaveBeenCalled();
      expect(session.client.spawn).not.toHaveBeenCalled();
      expect((manager as any).sessions.has('crash-1')).toBe(false);
      expect(logs.some((m) => m.includes('exhausted max restarts'))).toBe(true);
    } finally {
      process.kill = originalKill;
      resetHostPlatformForTests();
      rmrf(socketDir);
    }
  });

  it('is carried across reconnect, so a crash after a Tower restart asks it too', async () => {
    const socketDir = tmpDir();
    let capturedPty: MockPty | null = null;
    const socketPath = testEndpointIn(socketDir, 'reconnect-crash.sock');
    const shellper = new ShellperProcess(
      () => {
        capturedPty = new MockPty();
        return capturedPty;
      },
      socketPath,
      100,
      () => {},
      undefined,
      hostShellperAuth('reconnect-2066'),
    );
    await shellper.start('/bin/bash', [], '/tmp', {}, 80, 24);

    const manager = new SessionManager({
      socketDir,
      shellperScript: '/nonexistent/shellper.js',
      nodeExecutable: process.execPath,
    });

    try {
      const crashRelaunch = { next: vi.fn(() => ({ args: RESUME })) };
      const startTime = (await getProcessStartTime(process.pid)) ?? 0;
      const client = await manager.reconnectSession('reconnect-2066', socketPath, process.pid, startTime, {
        command: 'claude',
        args: PINNED,
        cwd: '/tmp',
        env: {},
        restartDelay: 1,
        maxRestarts: 50,
        crashRelaunch,
      }, hostReconnectAuth('reconnect-2066'));
      expect(client).not.toBeNull();

      const spawnSpy = vi.fn();
      const realSpawn = client!.spawn.bind(client!);
      client!.spawn = (msg: any) => { spawnSpy(msg); return realSpawn(msg); };

      capturedPty!.simulateExit(1);
      await new Promise((r) => setTimeout(r, 200));

      expect(crashRelaunch.next).toHaveBeenCalledTimes(1);
      expect(spawnSpy).toHaveBeenCalledTimes(1);
      expect(spawnSpy.mock.calls[0][0].args).toEqual(RESUME);
    } finally {
      shellper.shutdown();
      rmrf(socketDir);
    }
  });
});
