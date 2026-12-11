/**
 * Unit tests for tower-terminals.ts (Spec 0105 Phase 4)
 *
 * Tests: session CRUD, file tab persistence, shell ID allocation,
 * terminal manager lifecycle, reconciliation,
 * getTerminalsForWorkspace, and initTerminals/shutdownTerminals lifecycle.
 */

import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  initTerminals,
  shutdownTerminals,
  getWorkspaceTerminals,
  getTerminalManager,
  getWorkspaceTerminalsEntry,
  getNextShellId,
  saveTerminalSession,
  isSessionPersistent,
  deleteTerminalSession,
  removeTerminalFromRegistry,
  deleteWorkspaceTerminalSessions,
  saveFileTab,
  deleteFileTab,
  loadFileTabsForWorkspace,
  processExists,
  getTerminalSessionsForWorkspace,
  markStartupReconcileSettled,
  isStartupReconcileSettled,
  whenStartupReconcileSettled,
  getRehydratedTerminalsEntry,
  __resetStartupReconcileSettledForTest,
  type TerminalDeps,
} from '../servers/tower-terminals.js';
import { getProcessStartTime } from '../../terminal/session-manager.js';

// ============================================================================
// Mocks
// ============================================================================

const {
  mockDbPrepare, mockDbRun, mockDbAll, mockArchitectRows,
  mockSaveFileTabToDb, mockDeleteFileTabFromDb, mockLoadFileTabsFromDb,
} = vi.hoisted(() => ({
  mockDbPrepare: vi.fn(),
  // Spec 2178: the workspace's architect rows, as state's getArchitects reads them.
  mockArchitectRows: vi.fn((): unknown[] => []),
  mockDbRun: vi.fn(),
  mockDbAll: vi.fn(),
  mockSaveFileTabToDb: vi.fn(),
  mockDeleteFileTabFromDb: vi.fn(),
  mockLoadFileTabsFromDb: vi.fn(() => new Map()),
}));

vi.mock('../db/index.js', () => ({
  getGlobalDb: () => ({
    prepare: (...args: unknown[]) => {
      mockDbPrepare(...args);
      return { run: mockDbRun, all: mockDbAll };
    },
  }),
  // Spec 2178: an architect's restart is re-baked from its row (its launch record), read through
  // state's getDb. No row here, so it re-bakes on the workspace default; a read that throws would
  // configure no auto-restart at all.
  getDb: () => ({
    prepare: (sql: string) => ({
      get: () => undefined,
      all: () => (sql.includes('FROM architect WHERE workspace_path') ? mockArchitectRows() : []),
      run: () => ({ changes: 0 }),
    }),
  }),
}));

vi.mock('../utils/file-tabs.js', () => ({
  saveFileTab: (...args: unknown[]) => mockSaveFileTabToDb(...args),
  deleteFileTab: (...args: unknown[]) => mockDeleteFileTabFromDb(...args),
  loadFileTabsForWorkspace: (...args: unknown[]) => mockLoadFileTabsFromDb(...args),
}));

// ============================================================================
// Helpers
// ============================================================================

/**
 * Issue #2221: no test in this file sends a real signal. Rows here carry made-up process ids,
 * which on the machine running the suite can be anyone's, so here no process exists but this one.
 * Assigned rather than spied, so a test's own `vi.spyOn(process, 'kill')` wraps it and
 * `vi.restoreAllMocks()` returns to it.
 */
process.kill = ((pid: number, signal?: string | number) => {
  if (pid === process.pid && signal === 0) return true;
  throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
}) as typeof process.kill;

function makeDeps(overrides: Partial<TerminalDeps> = {}): TerminalDeps {
  return {
    log: vi.fn(),
    shellperManager: null,
    registerKnownWorkspace: vi.fn(),
    getKnownWorkspacePaths: vi.fn(() => []),
    ...overrides,
  };
}

/**
 * The live process's real start time, as the PID-reuse guard reads it. A test row
 * that models a genuine live shellper must record this, or the guard rightly
 * classifies its pid as reused (#1877). Fails loudly if it cannot be read.
 */
async function realStartTime(pid: number): Promise<number> {
  const startTime = await getProcessStartTime(pid);
  if (startTime !== null) return startTime;
  // Spec 1658: Windows reads no start time here, so the guard never calls a pid
  // reused and any recorded value models a live shellper.
  if (process.platform === 'win32') return Date.now();
  throw new Error(`cannot read start time of pid ${pid}`);
}

// ============================================================================
// Tests
// ============================================================================

describe('tower-terminals', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Ensure module is in clean state
    shutdownTerminals();
    getWorkspaceTerminals().clear();
    // #997: reset the startup-readiness barrier so each test starts pre-reconcile
    // (reconcileTerminalSessions in other tests settles it as a side effect).
    __resetStartupReconcileSettledForTest();
  });

  afterEach(() => {
    shutdownTerminals();
    getWorkspaceTerminals().clear();
  });

  // =========================================================================
  // Lifecycle
  // =========================================================================

  describe('initTerminals / shutdownTerminals', () => {
    it('initializes without error', () => {
      const deps = makeDeps();
      expect(() => initTerminals(deps)).not.toThrow();
    });

    it('shutdown is idempotent', () => {
      expect(() => shutdownTerminals()).not.toThrow();
      expect(() => shutdownTerminals()).not.toThrow();
    });

    it('safe re-init', () => {
      const deps1 = makeDeps();
      const deps2 = makeDeps();
      initTerminals(deps1);
      initTerminals(deps2);
      shutdownTerminals();
    });
  });

  // =========================================================================
  // getWorkspaceTerminals (accessor)
  // =========================================================================

  describe('getWorkspaceTerminals', () => {
    it('returns a Map', () => {
      expect(getWorkspaceTerminals()).toBeInstanceOf(Map);
    });

    it('entries persist across calls', () => {
      const map = getWorkspaceTerminals();
      map.set('/test', { builders: new Map(), shells: new Map(), fileTabs: new Map() });
      expect(getWorkspaceTerminals().has('/test')).toBe(true);
    });
  });

  // =========================================================================
  // getWorkspaceTerminalsEntry
  // =========================================================================

  describe('getWorkspaceTerminalsEntry', () => {
    it('creates new entry for unknown path', () => {
      const entry = getWorkspaceTerminalsEntry('/new/project');
      expect(entry).toBeDefined();
      expect(entry.builders).toBeInstanceOf(Map);
      expect(entry.shells).toBeInstanceOf(Map);
      expect(getWorkspaceTerminals().has('/new/project')).toBe(true);
    });

    it('returns existing entry', () => {
      const entry1 = getWorkspaceTerminalsEntry('/existing');
      entry1.architect = 'test-id';
      const entry2 = getWorkspaceTerminalsEntry('/existing');
      expect(entry2.architect).toBe('test-id');
    });

    it('ensures fileTabs exists for older entries', () => {
      // Simulate an older entry without fileTabs
      const map = getWorkspaceTerminals();
      map.set('/old', { builders: new Map(), shells: new Map() } as any);
      const entry = getWorkspaceTerminalsEntry('/old');
      expect(entry.fileTabs).toBeInstanceOf(Map);
    });
  });

  // =========================================================================
  // getNextShellId
  // =========================================================================

  describe('getNextShellId', () => {
    it('returns shell-1 for empty project', () => {
      expect(getNextShellId('/project')).toBe('shell-1');
    });

    it('increments based on existing shells', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.shells.set('shell-1', 'term-1');
      entry.shells.set('shell-2', 'term-2');
      expect(getNextShellId('/project')).toBe('shell-3');
    });

    it('handles gaps in shell numbering', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.shells.set('shell-1', 'term-1');
      entry.shells.set('shell-5', 'term-5');
      expect(getNextShellId('/project')).toBe('shell-6');
    });
  });

  // =========================================================================
  // saveTerminalSession
  // =========================================================================

  describe('saveTerminalSession', () => {
    it('saves to SQLite when project is active', () => {
      const deps = makeDeps();
      initTerminals(deps);
      getWorkspaceTerminals().set('/project', { builders: new Map(), shells: new Map(), fileTabs: new Map() });

      saveTerminalSession('term-1', '/project', 'architect', null, 1234);
      expect(mockDbPrepare).toHaveBeenCalledWith(expect.stringContaining('INSERT OR REPLACE'));
      expect(mockDbRun).toHaveBeenCalled();
    });

    it('skips save when project is not active', () => {
      const deps = makeDeps();
      initTerminals(deps);

      saveTerminalSession('term-1', '/inactive', 'architect', null, 1234);
      expect(mockDbRun).not.toHaveBeenCalled();
    });

    it('handles DB errors gracefully', () => {
      const deps = makeDeps();
      initTerminals(deps);
      getWorkspaceTerminals().set('/project', { builders: new Map(), shells: new Map(), fileTabs: new Map() });
      mockDbRun.mockImplementation(() => { throw new Error('DB error'); });

      expect(() => saveTerminalSession('term-1', '/project', 'architect', null, 1234)).not.toThrow();
    });
  });

  // =========================================================================
  // isSessionPersistent
  // =========================================================================

  describe('isSessionPersistent', () => {
    it('returns true for shellper-backed sessions', () => {
      const session = { shellperBacked: true } as any;
      expect(isSessionPersistent('term-1', session)).toBe(true);
    });

    it('returns false for non-shellper sessions', () => {
      const session = { shellperBacked: false } as any;
      expect(isSessionPersistent('term-1', session)).toBe(false);
    });
  });

  // =========================================================================
  // deleteTerminalSession
  // =========================================================================

  describe('deleteTerminalSession', () => {
    it('deletes from SQLite', () => {
      deleteTerminalSession('term-1');
      expect(mockDbPrepare).toHaveBeenCalledWith('DELETE FROM terminal_sessions WHERE id = ?');
      expect(mockDbRun).toHaveBeenCalledWith('term-1');
    });

    it('handles DB errors gracefully', () => {
      mockDbRun.mockImplementation(() => { throw new Error('DB error'); });
      expect(() => deleteTerminalSession('term-1')).not.toThrow();
    });
  });

  // =========================================================================
  // deleteWorkspaceTerminalSessions
  // =========================================================================

  describe('deleteWorkspaceTerminalSessions', () => {
    it('deletes by normalized path', () => {
      deleteWorkspaceTerminalSessions('/project');
      expect(mockDbPrepare).toHaveBeenCalledWith('DELETE FROM terminal_sessions WHERE workspace_path = ?');
    });

    it('handles DB errors gracefully', () => {
      mockDbRun.mockImplementation(() => { throw new Error('DB error'); });
      expect(() => deleteWorkspaceTerminalSessions('/project')).not.toThrow();
    });
  });

  // =========================================================================
  // File tab operations
  // =========================================================================

  describe('saveFileTab', () => {
    it('delegates to utils/file-tabs', () => {
      saveFileTab('tab-1', '/project', '/project/file.ts', Date.now());
      expect(mockSaveFileTabToDb).toHaveBeenCalled();
    });

    it('handles errors gracefully', () => {
      mockSaveFileTabToDb.mockImplementation(() => { throw new Error('err'); });
      const deps = makeDeps();
      initTerminals(deps);
      expect(() => saveFileTab('tab-1', '/project', '/file.ts', 0)).not.toThrow();
    });
  });

  describe('deleteFileTab', () => {
    it('delegates to utils/file-tabs', () => {
      deleteFileTab('tab-1');
      expect(mockDeleteFileTabFromDb).toHaveBeenCalled();
    });

    it('handles errors gracefully', () => {
      mockDeleteFileTabFromDb.mockImplementation(() => { throw new Error('err'); });
      const deps = makeDeps();
      initTerminals(deps);
      expect(() => deleteFileTab('tab-1')).not.toThrow();
    });
  });

  describe('loadFileTabsForWorkspace', () => {
    it('returns a Map', () => {
      const result = loadFileTabsForWorkspace('/project');
      expect(result).toBeInstanceOf(Map);
    });

    it('returns empty Map on error', () => {
      mockLoadFileTabsFromDb.mockImplementation(() => { throw new Error('err'); });
      const deps = makeDeps();
      initTerminals(deps);
      const result = loadFileTabsForWorkspace('/project');
      expect(result).toBeInstanceOf(Map);
      expect(result.size).toBe(0);
    });
  });

  // =========================================================================
  // processExists
  // =========================================================================

  describe('processExists', () => {
    it('returns true for current process', () => {
      expect(processExists(process.pid)).toBe(true);
    });

    it('returns false for non-existent PID', () => {
      expect(processExists(999999999)).toBe(false);
    });
  });

  // =========================================================================
  // getTerminalSessionsForWorkspace
  // =========================================================================

  describe('getTerminalSessionsForWorkspace', () => {
    it('returns sessions from SQLite', () => {
      const mockSessions = [
        { id: 'term-1', workspace_path: '/project', type: 'architect' },
      ];
      mockDbAll.mockReturnValue(mockSessions);

      const result = getTerminalSessionsForWorkspace('/project');
      expect(result).toEqual(mockSessions);
    });

    it('returns empty array on DB error', () => {
      mockDbAll.mockImplementation(() => { throw new Error('DB error'); });
      const result = getTerminalSessionsForWorkspace('/project');
      expect(result).toEqual([]);
    });
  });

  // =========================================================================
  // getTerminalManager
  // =========================================================================

  describe('getTerminalManager', () => {
    it('returns a TerminalManager instance', () => {
      const manager = getTerminalManager();
      expect(manager).toBeDefined();
      expect(typeof manager.getSession).toBe('function');
    });

    it('returns same instance on multiple calls', () => {
      const manager1 = getTerminalManager();
      const manager2 = getTerminalManager();
      expect(manager1).toBe(manager2);
    });
  });

  // =========================================================================
  // removeTerminalFromRegistry (Bugfix #290)
  // =========================================================================

  describe('removeTerminalFromRegistry', () => {
    it('removes a builder terminal from the registry', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.builders.set('builder-1', 'term-abc');
      entry.builders.set('builder-2', 'term-def');

      removeTerminalFromRegistry('term-abc');

      expect(entry.builders.has('builder-1')).toBe(false);
      expect(entry.builders.has('builder-2')).toBe(true);
    });

    it('removes a shell terminal from the registry', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.shells.set('shell-1', 'term-shell');

      removeTerminalFromRegistry('term-shell');

      expect(entry.shells.has('shell-1')).toBe(false);
    });

    it('removes an architect terminal from the registry', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.architects.set('main', 'term-arch');

      removeTerminalFromRegistry('term-arch');

      expect(entry.architects.has('main')).toBe(false);
    });

    it('is a no-op when terminal ID does not exist', () => {
      const entry = getWorkspaceTerminalsEntry('/project');
      entry.builders.set('builder-1', 'term-abc');

      removeTerminalFromRegistry('nonexistent');

      expect(entry.builders.has('builder-1')).toBe(true);
    });

    it('scans across multiple workspaces', () => {
      const entry1 = getWorkspaceTerminalsEntry('/project-a');
      entry1.builders.set('builder-1', 'term-a');
      const entry2 = getWorkspaceTerminalsEntry('/project-b');
      entry2.builders.set('builder-2', 'term-b');

      removeTerminalFromRegistry('term-b');

      expect(entry1.builders.has('builder-1')).toBe(true);
      expect(entry2.builders.has('builder-2')).toBe(false);
    });
  });

  // =========================================================================
  // reconcileTerminalSessions (startup guard)
  // =========================================================================

  // =========================================================================
  // Startup-readiness barrier (#997)
  // =========================================================================

  describe('startup-readiness barrier', () => {
    it('starts unsettled and flips on markStartupReconcileSettled', () => {
      expect(isStartupReconcileSettled()).toBe(false);
      markStartupReconcileSettled();
      expect(isStartupReconcileSettled()).toBe(true);
    });

    it('whenStartupReconcileSettled stays pending until settled, then resolves', async () => {
      let resolved = false;
      const wait = whenStartupReconcileSettled().then(() => { resolved = true; });

      // Not settled yet — must not resolve on the next microtask turn.
      await Promise.resolve();
      expect(resolved).toBe(false);

      markStartupReconcileSettled();
      await wait;
      expect(resolved).toBe(true);
    });

    it('resolves immediately once already settled', async () => {
      markStartupReconcileSettled();
      await expect(whenStartupReconcileSettled()).resolves.toBeUndefined();
    });

    it('honors the defensive timeout and resolves even if never settled', async () => {
      const log = vi.fn();
      initTerminals(makeDeps({ log }));
      // Tiny timeout: the barrier is never marked, so the timeout path fires.
      await expect(whenStartupReconcileSettled(5)).resolves.toBeUndefined();
      expect(isStartupReconcileSettled()).toBe(false);
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('not settled'));
    });

    it('reconcileTerminalSessions settles the barrier when uninitialized', async () => {
      // No initTerminals() → early !_deps return must still release waiters.
      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();
      expect(isStartupReconcileSettled()).toBe(true);
    });

    it('reconcileTerminalSessions settles the barrier after a normal run', async () => {
      initTerminals(makeDeps());
      mockDbAll.mockReturnValue([]);
      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();
      expect(isStartupReconcileSettled()).toBe(true);
    });

    it('getRehydratedTerminalsEntry blocks until the barrier settles', async () => {
      initTerminals(makeDeps());
      mockDbAll.mockReturnValue([]);

      let resolved = false;
      const pending = getRehydratedTerminalsEntry('/existing/project').then((e) => { resolved = true; return e; });

      // Barrier unsettled — the read must not complete yet.
      await Promise.resolve();
      expect(resolved).toBe(false);

      markStartupReconcileSettled();
      const entry = await pending;
      expect(resolved).toBe(true);
      expect(entry).toBeDefined();
    });

    // Restart-race regression (#997, plan Test Plan): with a real reconcile in
    // flight, a SINGLE getRehydratedTerminalsEntry read must block until reconcile
    // finishes and then reflect the fully-reconnected role→terminalId mapping —
    // never resolve early into the incomplete startup window.
    //
    // The assertion is an ordering one (deterministic, not timing-sensitive): the
    // read must resolve AFTER reconcile. Without the barrier gate the read runs
    // mid-reconcile (the `!_reconciling` guard skips on-the-fly reconnect, and
    // getTerminalsForWorkspace then *atomically overwrites* the cache with an
    // empty entry) and resolves BEFORE reconcile — flipping the recorded order,
    // which is exactly what this test pins.
    it('a single read after a restart reflects the completed reconcile (resolves after it)', async () => {
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      // Hold reconnectSession open until the test releases it, so reconcile is
      // deterministically mid-flight when the read is issued (no timing races).
      let releaseReconnect!: () => void;
      const reconnectGate = new Promise<void>((r) => { releaseReconnect = r; });
      const makeClient = () => ({
        getReplayData: () => Buffer.alloc(0),
        waitForReplay: async () => Buffer.alloc(0),
        connected: true,
        connect: vi.fn(), disconnect: vi.fn(), write: vi.fn(), resize: vi.fn(),
        signal: vi.fn(), spawn: vi.fn(), ping: vi.fn(), setReplayData: vi.fn(),
        on: vi.fn(), emit: vi.fn(), removeAllListeners: vi.fn(), removeListener: vi.fn(),
        addListener: vi.fn(), once: vi.fn(), off: vi.fn(), listenerCount: vi.fn().mockReturnValue(0),
      });
      const mockReconnectSession = vi.fn(async () => { await reconnectGate; return makeClient(); });

      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: 'recon-builder', workspace_path: '/real/project', type: 'builder',
        role_id: 'builder-x', pid: 7000, shellper_socket: '/tmp/shellper-recon-builder.sock',
        shellper_pid: 8000, shellper_start_time: Date.now(), created_at: new Date().toISOString(),
      }]);
      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) =>
        String(p) === '/real/project' ? true : false);

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');

      const events: string[] = [];
      // Reconcile parks inside reconnectSession (barrier unsettled, _reconciling=true).
      const reconcilePromise = reconcileTerminalSessions().then(() => { events.push('reconcile'); });
      const readPromise = getRehydratedTerminalsEntry('/real/project').then((e) => { events.push('read'); return e; });

      // Give the read a full macrotask to complete early IF it were ungated.
      await new Promise((r) => setImmediate(r));

      // Now let reconcile finish; the gated read unblocks only after it settles.
      releaseReconnect();
      await reconcilePromise;
      const entry = await readPromise;

      // The single read resolved strictly after reconcile completed.
      expect(events).toEqual(['reconcile', 'read']);
      // …and reflects the fully-reconnected mapping (complete on the first read).
      expect(entry.builders.size).toBe(1);
      expect(entry.builders.has('builder-x')).toBe(true);

      vi.restoreAllMocks();
    });
  });

  describe('reconcileTerminalSessions', () => {
    // Full reconciliation tests would require complex shellper mocking.
    // Here we test the startup guard and basic paths.

    it('returns silently when not initialized', async () => {
      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      // Not initialized — should return without error
      // (already shutdown in beforeEach)
      await expect(reconcileTerminalSessions()).resolves.toBeUndefined();
    });

    it('handles empty terminal_sessions table', async () => {
      const deps = makeDeps();
      initTerminals(deps);
      mockDbAll.mockReturnValue([]);

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await expect(reconcileTerminalSessions()).resolves.toBeUndefined();
    });

    it('handles DB read error gracefully', async () => {
      const deps = makeDeps();
      initTerminals(deps);
      mockDbAll.mockImplementation(() => { throw new Error('DB read error'); });

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await expect(reconcileTerminalSessions()).resolves.toBeUndefined();
    });

    it('probes shellper sockets with bounded concurrency', async () => {
      // Reset mocks that may have been set to throw by prior tests
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      // Track concurrent probe count to verify bounded concurrency
      let activeConcurrency = 0;
      let maxConcurrency = 0;
      const probeOrder: string[] = [];

      const mockReconnectSession = vi.fn(async (sessionId: string) => {
        activeConcurrency++;
        maxConcurrency = Math.max(maxConcurrency, activeConcurrency);
        probeOrder.push(sessionId);
        // Simulate network delay
        await new Promise(r => setTimeout(r, 10));
        activeConcurrency--;
        return null; // All sessions are stale
      });

      const mockShellperManager = {
        reconnectSession: mockReconnectSession,
      };

      const deps = makeDeps({ shellperManager: mockShellperManager as any });
      initTerminals(deps);

      // Create 8 shellper sessions in DB (more than concurrency limit of 5)
      const sessions = Array.from({ length: 8 }, (_, i) => ({
        id: `session-${i}`,
        workspace_path: '/existing/project', // must exist for fs.existsSync
        type: 'builder' as const,
        role_id: `builder-${i}`,
        pid: 1000 + i,
        shellper_socket: `/tmp/shellper-${i}.sock`,
        shellper_pid: 2000 + i,
        shellper_start_time: Date.now(),
        created_at: new Date().toISOString(),
      }));

      mockDbAll.mockReturnValue(sessions);

      // Mock fs.existsSync for workspace paths
      const origExistsSync = fs.existsSync;
      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/existing/project') return true;
        if (String(p).endsWith('.codev/config.json')) return false;
        return origExistsSync(p);
      });

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      // All 8 sessions should have been probed
      expect(mockReconnectSession).toHaveBeenCalledTimes(8);

      // Concurrency should not exceed 5 (the limit)
      expect(maxConcurrency).toBeLessThanOrEqual(5);
      expect(maxConcurrency).toBeGreaterThan(1); // Should actually run in parallel

      // All sessions probed
      expect(probeOrder).toHaveLength(8);

      vi.restoreAllMocks();
    });

    it('processes probe results sequentially after parallel probing', async () => {
      // Reset mocks that may have been set to throw by prior tests
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      // Mock a shellper client that returns successfully
      const makeClient = () => ({
        getReplayData: () => Buffer.alloc(0),
        waitForReplay: async () => Buffer.alloc(0),
        connected: true,
        connect: vi.fn(),
        disconnect: vi.fn(),
        write: vi.fn(),
        resize: vi.fn(),
        signal: vi.fn(),
        spawn: vi.fn(),
        ping: vi.fn(),
        setReplayData: vi.fn(),
        on: vi.fn(),
        emit: vi.fn(),
        removeAllListeners: vi.fn(),
        removeListener: vi.fn(),
        addListener: vi.fn(),
        once: vi.fn(),
        off: vi.fn(),
        listenerCount: vi.fn().mockReturnValue(0),
      });

      const mockReconnectSession = vi.fn(async () => {
        await new Promise(r => setTimeout(r, 5));
        return makeClient();
      });

      const mockShellperManager = {
        reconnectSession: mockReconnectSession,
      };

      const deps = makeDeps({ shellperManager: mockShellperManager as any });
      initTerminals(deps);

      // 3 sessions — small enough to stay within concurrency limit
      const sessions = Array.from({ length: 3 }, (_, i) => ({
        id: `recon-${i}`,
        workspace_path: '/real/project',
        type: 'builder' as const,
        role_id: `builder-${i}`,
        pid: 3000 + i,
        shellper_socket: `/tmp/shellper-recon-${i}.sock`,
        shellper_pid: 4000 + i,
        shellper_start_time: Date.now(),
        created_at: new Date().toISOString(),
      }));

      mockDbAll.mockReturnValue(sessions);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        if (String(p).endsWith('.codev/config.json')) return false;
        return false;
      });

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      // All 3 should have been probed
      expect(mockReconnectSession).toHaveBeenCalledTimes(3);

      // Verify log messages show successful reconnection
      expect(deps.log).toHaveBeenCalledWith('INFO', expect.stringContaining('Reconnected shellper session'));

      vi.restoreAllMocks();
    });

    it('overlaps waitForReplay calls within a probe batch instead of serializing them (#1215)', async () => {
      // Reset mocks that may have been set to throw by prior tests
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      // Before #1215, waitForReplay() ran in the strictly-sequential
      // "process probe results" loop, so only one could ever be in flight
      // at a time regardless of how parallel the connect phase was. Moving
      // it into the same bounded-concurrency batch as reconnectSession
      // means several waitForReplay calls now overlap.
      let activeReplayWaits = 0;
      let maxActiveReplayWaits = 0;

      const makeClient = () => ({
        getReplayData: () => Buffer.alloc(0),
        waitForReplay: vi.fn(async () => {
          activeReplayWaits++;
          maxActiveReplayWaits = Math.max(maxActiveReplayWaits, activeReplayWaits);
          await new Promise((r) => setTimeout(r, 20));
          activeReplayWaits--;
          return Buffer.alloc(0);
        }),
        connected: true,
        connect: vi.fn(),
        disconnect: vi.fn(),
        write: vi.fn(),
        resize: vi.fn(),
        signal: vi.fn(),
        spawn: vi.fn(),
        ping: vi.fn(),
        setReplayData: vi.fn(),
        on: vi.fn(),
        emit: vi.fn(),
        removeAllListeners: vi.fn(),
        removeListener: vi.fn(),
        addListener: vi.fn(),
        once: vi.fn(),
        off: vi.fn(),
        listenerCount: vi.fn().mockReturnValue(0),
      });

      const mockReconnectSession = vi.fn(async () => makeClient());
      const mockShellperManager = { reconnectSession: mockReconnectSession };
      const deps = makeDeps({ shellperManager: mockShellperManager as any });
      initTerminals(deps);

      // 6 sessions — exceeds the concurrency limit of 5, so the first batch
      // alone should show overlap.
      const sessions = Array.from({ length: 6 }, (_, i) => ({
        id: `overlap-${i}`,
        workspace_path: '/overlap/project',
        type: 'builder' as const,
        role_id: `builder-${i}`,
        pid: 5000 + i,
        shellper_socket: `/tmp/shellper-overlap-${i}.sock`,
        shellper_pid: 6000 + i,
        shellper_start_time: Date.now(),
        created_at: new Date().toISOString(),
      }));

      mockDbAll.mockReturnValue(sessions);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/overlap/project') return true;
        if (String(p).endsWith('.codev/config.json')) return false;
        return false;
      });

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      expect(mockReconnectSession).toHaveBeenCalledTimes(6);
      expect(maxActiveReplayWaits).toBeGreaterThan(1);

      vi.restoreAllMocks();
    });

    // Bugfix #1686: a shellper row whose reconnect FAILS but whose process is
    // still alive and whose socket file is still present must survive Phase 2
    // untouched — never deleted, never signaled. reconnectSession() returns null
    // for transient reasons (socket connect refused because another Tower client
    // owns the shellper, or a boot-time socket/fd hiccup), not just for a dead
    // process; treating that as death SIGTERMed 53 live sessions in the #1629
    // incident. Fails without the guard (Phase 2 killed session.pid + DELETEd
    // the row on reconnect failure alone).
    it('leaves a live-pid + present-socket row untouched when reconnect fails (#1686)', async () => {
      // onTestFinished so the mocked process.kill (dangerous if leaked into
      // other tests) is always restored, even if an assertion throws.
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const liveId = 'bugfix-1686-live-session';
      const socketPath = '/tmp/shellper-bugfix-1686.sock';
      // A genuine live shellper: its recorded start time matches the live pid's (#1877).
      const liveStartTime = await realStartTime(process.pid);

      // Reconnect fails (e.g. socket owned by the real Tower — one-client-per-
      // shellper), the same null this path returns for a genuinely dead process.
      const mockReconnectSession = vi.fn(async () => null);
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      // process.pid is genuinely alive, so processExists() returns true.
      mockDbAll.mockReturnValue([{
        id: liveId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-live',
        pid: process.pid,
        shellper_socket: socketPath,
        shellper_pid: process.pid,
        shellper_start_time: liveStartTime,
        created_at: new Date().toISOString(),
      }]);

      // Workspace exists; the shellper socket FILE is present (connect refused,
      // not file-gone). Config lookups resolve false.
      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        if (String(p) === socketPath) return true;
        return false;
      });

      // Swallow real SIGTERMs (would kill the test runner if the bug regressed),
      // but let the liveness probe (signal 0) pass through to the real kill.
      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      // Never signaled.
      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      // Row left in place — no DELETE run for this session id.
      expect(mockDbRun).not.toHaveBeenCalledWith(liveId);
      // Logged WARN for the next-pass retry.
      expect(deps.log).toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
    });

    // Bugfix #1686 (sibling site): a row the reconcile guard above preserved
    // must also survive the on-the-fly reconnect in getTerminalsForWorkspace()
    // when that reconnect still fails. Before the fold, this path deleted the
    // row on any null reconnect (no liveness check), so the first /api/state or
    // /api/overview read after a Tower restart would delete the very row Phase 2
    // had just preserved — falsifying the "retried next pass" promise. Fails
    // without the on-the-fly guard (deleteTerminalSession runs DELETE for the id).
    it('leaves a live-pid + present-socket row untouched when on-the-fly reconnect fails (#1686)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const liveId = 'bugfix-1686-onthefly-session';
      const socketPath = '/tmp/shellper-bugfix-1686-otf.sock';
      // A genuine live shellper: its recorded start time matches the live pid's (#1877).
      const liveStartTime = await realStartTime(process.pid);

      // On-the-fly reconnect still fails (persistent ownership/transient hiccup).
      const mockReconnectSession = vi.fn(async () => null);
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      // getTerminalSessionsForWorkspace() reads this row; its PtySession is gone
      // (never created), so getTerminalsForWorkspace takes the on-the-fly path.
      mockDbAll.mockReturnValue([{
        id: liveId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-live-otf',
        pid: process.pid,
        shellper_socket: socketPath,
        shellper_pid: process.pid,
        shellper_start_time: liveStartTime,
        created_at: new Date().toISOString(),
      }]);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        if (String(p) === socketPath) return true;
        return false;
      });

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { getTerminalsForWorkspace: getTerms } = await import('../servers/tower-terminals.js');
      await getTerms('/real/project', 'http://proxy');

      // On-the-fly never signals, but before the fold it DELETEd the row.
      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      expect(mockDbRun).not.toHaveBeenCalledWith(liveId);
      expect(deps.log).toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
    });

    // Spec 1658 (scenario 5): on Windows a reconnect can REFUSE on identity — the
    // pipe's WELCOME names another session/shellper, or the pipe is gone while the
    // pid lives on (PID reuse). That is proof, not a transient failure: the row
    // must be deleted even though the pid is alive, and the pid (someone else's
    // process) is never signaled. The #1686 keep-row guard still covers `null`.
    it('deletes an identity-refused row without signaling its live pid — reconcile (Spec 1658)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const refusedId = 'spec-1658-refused-session';
      const pipeName = '\\\\.\\pipe\\codev-shellper-user-0000';

      const mockReconnectSession = vi.fn(async () => ({ identityRefused: true as const, reason: 'WELCOME sessionId mismatch' }));
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: refusedId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-refused',
        pid: process.pid,
        shellper_socket: pipeName,
        shellper_pid: process.pid,
        shellper_start_time: Date.now(),
        shellper_session_id: 'shellper-sess-1',
        shellper_secret: 'a'.repeat(64),
        created_at: new Date().toISOString(),
      }]);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => String(p) === '/real/project');

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      // The row's persisted shellper identity reached the reconnect.
      expect(mockReconnectSession).toHaveBeenCalledWith(
        refusedId, pipeName, process.pid, expect.any(Number), undefined,
        { shellperSessionId: 'shellper-sess-1', secret: 'a'.repeat(64) },
      );
      // Never signaled: the live pid is not this row's shellper.
      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      // Row deleted despite the live pid.
      expect(mockDbRun).toHaveBeenCalledWith(refusedId);
      expect(deps.log).toHaveBeenCalledWith('WARN', expect.stringContaining('refused reconnect on identity'));
    });

    it('deletes an identity-refused row without signaling its live pid — on-the-fly (Spec 1658)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const refusedId = 'spec-1658-refused-otf-session';
      const pipeName = '\\\\.\\pipe\\codev-shellper-user-0001';

      const mockReconnectSession = vi.fn(async () => ({ identityRefused: true as const, reason: 'pipe does not exist' }));
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: refusedId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-refused-otf',
        pid: process.pid,
        shellper_socket: pipeName,
        shellper_pid: process.pid,
        shellper_start_time: Date.now(),
        shellper_session_id: 'shellper-sess-2',
        shellper_secret: 'b'.repeat(64),
        created_at: new Date().toISOString(),
      }]);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => String(p) === '/real/project');

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { getTerminalsForWorkspace: getTerms } = await import('../servers/tower-terminals.js');
      await getTerms('/real/project', 'http://proxy');

      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      expect(mockDbRun).toHaveBeenCalledWith(refusedId);
      expect(deps.log).not.toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
    });

    // Bugfix #1686 (socket-absent edge, #1693 ruling): the sole proof of death
    // is the pid being down. A live pid whose socket FILE is absent — the same
    // transient-failure class (fd pressure / hiccup) that fails the reconnect —
    // must still be preserved, never signaled. This closes the issue's internal
    // "AND/OR socket absent" ambiguity in favor of its "a live pid is never
    // signaled" invariant. Would SIGTERM + delete under the earlier
    // shellperAlive && socketPresent guard.
    it('leaves a live-pid row untouched even when its socket file is absent — reconcile (#1686)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const liveId = 'bugfix-1686-socketgone-session';
      const socketPath = '/tmp/shellper-bugfix-1686-gone.sock';
      // A genuine live shellper: its recorded start time matches the live pid's (#1877).
      const liveStartTime = await realStartTime(process.pid);

      const mockReconnectSession = vi.fn(async () => null);
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: liveId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-socketgone',
        pid: process.pid,
        shellper_socket: socketPath,
        shellper_pid: process.pid,
        shellper_start_time: liveStartTime,
        created_at: new Date().toISOString(),
      }]);

      // Socket FILE is ABSENT (returns false), but the pid is alive.
      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        return false; // socket file gone, config lookups false
      });

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      expect(mockDbRun).not.toHaveBeenCalledWith(liveId);
      expect(deps.log).toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
    });

    // Same socket-absent edge at the on-the-fly sibling site.
    it('leaves a live-pid row untouched even when its socket file is absent — on-the-fly (#1686)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const liveId = 'bugfix-1686-socketgone-otf';
      const socketPath = '/tmp/shellper-bugfix-1686-gone-otf.sock';
      // A genuine live shellper: its recorded start time matches the live pid's (#1877).
      const liveStartTime = await realStartTime(process.pid);

      const mockReconnectSession = vi.fn(async () => null);
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: liveId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-socketgone-otf',
        pid: process.pid,
        shellper_socket: socketPath,
        shellper_pid: process.pid,
        shellper_start_time: liveStartTime,
        created_at: new Date().toISOString(),
      }]);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        return false; // socket file gone
      });

      const realKill = process.kill.bind(process);
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal === 0 || signal === undefined) return realKill(pid, signal);
        return true;
      }) as typeof process.kill);

      const { getTerminalsForWorkspace: getTerms } = await import('../servers/tower-terminals.js');
      await getTerms('/real/project', 'http://proxy');

      expect(killSpy).not.toHaveBeenCalledWith(process.pid, 'SIGTERM');
      expect(mockDbRun).not.toHaveBeenCalledWith(liveId);
      expect(deps.log).toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
    });

    // Bugfix #1686 (other direction): the guard must NOT over-preserve. A
    // shellper row whose pid is genuinely DEAD is still swept — deleted as
    // before. Without this, an over-broad guard (`if (shellper_socket) continue`)
    // would pass the rest of the suite unnoticed. Here the guard's shellperAlive
    // is false (dead pid), so Phase 2 falls through to the DELETE.
    it('still deletes a shellper row whose pid is dead (#1686)', async () => {
      onTestFinished(() => vi.restoreAllMocks());
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

      const deadId = 'bugfix-1686-dead-session';
      const deadPid = 2147483646; // no such process → processExists() === false

      const mockReconnectSession = vi.fn(async () => null);
      const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
      initTerminals(deps);

      mockDbAll.mockReturnValue([{
        id: deadId,
        workspace_path: '/real/project',
        type: 'builder',
        role_id: 'builder-dead',
        pid: deadPid,
        shellper_socket: '/tmp/shellper-bugfix-1686-dead.sock',
        shellper_pid: deadPid,
        shellper_start_time: Date.now(),
        created_at: new Date().toISOString(),
      }]);

      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === '/real/project') return true;
        return false;
      });

      const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
      await reconcileTerminalSessions();

      // Dead pid → not preserved → row is deleted (DELETE run with the id).
      expect(mockDbRun).toHaveBeenCalledWith(deadId);
    });

    // Bugfix #1877: after a reboot a row's shellper pid can be reused by an
    // unrelated process. The pid is alive, so the #1686 guard alone kept the row
    // forever and retried it on every pass. A recorded start time that does not
    // match the live process's is proof the pid is not our shellper: the row is
    // deleted, and the pid (someone else's) is never signaled. Shellper rows
    // persist `pid == shellper_pid`, so the stale-row SIGTERM branch must not be
    // reached either. Fails without the fix (row kept with the WARN).
    // Spec 1658: reuse is proven by a start-time mismatch, which Windows cannot read
    // here (its reconnect identity is the WELCOME check instead).
    describe.skipIf(process.platform === 'win32')('reused shellper pid (#1877)', () => {
      const reusedId = 'bugfix-1877-reused-session';
      const socketPath = '/tmp/shellper-bugfix-1877.sock';

      async function setUpReusedPidRow(): Promise<{ deps: TerminalDeps; killSpy: ReturnType<typeof vi.spyOn> }> {
        mockDbRun.mockReset();
        mockDbAll.mockReset();
        mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });

        const mockReconnectSession = vi.fn(async () => null);
        const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        // process.pid is alive (processExists() === true), but the row recorded a
        // shellper that started a day before this process did: the pid was reused.
        const recordedStartTime = (await realStartTime(process.pid)) - 24 * 60 * 60 * 1000;
        mockDbAll.mockReturnValue([{
          id: reusedId,
          workspace_path: '/real/project',
          type: 'architect',
          role_id: 'guidebook',
          pid: process.pid,
          shellper_socket: socketPath,
          shellper_pid: process.pid,
          shellper_start_time: recordedStartTime,
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => String(p) === '/real/project');

        const realKill = process.kill.bind(process);
        const killSpy = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
          if (signal === 0 || signal === undefined) return realKill(pid, signal);
          return true;
        }) as typeof process.kill);
        return { deps, killSpy };
      }

      function expectDeletedUnsignaled(deps: TerminalDeps, killSpy: ReturnType<typeof vi.spyOn>): void {
        expect(mockDbRun).toHaveBeenCalledWith(reusedId);
        const signals = killSpy.mock.calls.filter(([, signal]) => signal !== 0 && signal !== undefined);
        expect(signals).toEqual([]);
        expect(deps.log).toHaveBeenCalledWith('INFO', expect.stringContaining(`pid ${process.pid} was reused`));
        expect(deps.log).not.toHaveBeenCalledWith('WARN', expect.stringContaining('leaving row untouched'));
      }

      it('reconcile deletes the row without signaling the pid', async () => {
        onTestFinished(() => vi.restoreAllMocks());
        const { deps, killSpy } = await setUpReusedPidRow();

        const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
        await reconcileTerminalSessions();

        expectDeletedUnsignaled(deps, killSpy);
      });

      it('on-the-fly reconnect deletes the row without signaling the pid', async () => {
        onTestFinished(() => vi.restoreAllMocks());
        const { deps, killSpy } = await setUpReusedPidRow();

        const { getTerminalsForWorkspace: getTerms } = await import('../servers/tower-terminals.js');
        await getTerms('/real/project', 'http://proxy');

        expectDeletedUnsignaled(deps, killSpy);
      });
    });

    // =========================================================================
    // Spec 786 Phase 2 — Identity preservation on shellper auto-restart
    // =========================================================================
    //
    // The reconciliation path builds `restartOptions.env` that shellper uses
    // when it auto-restarts a dead process. Prior to Spec 786, the env was
    // `{ ...process.env }` minus CLAUDECODE — without `CODEV_ARCHITECT_NAME`
    // re-injection. That meant a restarted sibling's claude process inherited
    // Tower's env (default 'main' or unset), and builders spawned afterward
    // lost affinity to the sibling. Phase 2 injects
    // `CODEV_ARCHITECT_NAME: dbSession.role_id || 'main'` into the restart env.

    describe('Spec 786 Phase 2 — CODEV_ARCHITECT_NAME re-injection', () => {
      beforeEach(() => {
        mockDbRun.mockReset();
        mockDbAll.mockReset();
        mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });
      });

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it('injects CODEV_ARCHITECT_NAME=<role_id> into restartOptions.env for a sibling architect', async () => {
        let capturedRestartOptions: any = null;
        const mockReconnectSession = vi.fn(async (_id, _socket, _pid, _start, restartOptions) => {
          capturedRestartOptions = restartOptions;
          return null; // stale — phase 2 cares only about restartOptions construction
        });

        const deps = makeDeps({ towerPort: 4242, shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        mockDbAll.mockReturnValue([{
          id: 'arch-ob-refine',
          workspace_path: '/real/project',
          type: 'architect',
          role_id: 'ob-refine',
          pid: 5000,
          shellper_socket: '/tmp/shellper-ob-refine.sock',
          shellper_pid: 6000,
          shellper_start_time: Date.now(),
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
          if (String(p) === '/real/project') return true;
          // No .codev/config.json — buildArchitectArgs will see no role and
          // return empty harnessEnv (early return when loadRolePrompt is null).
          return false;
        });

        const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
        await reconcileTerminalSessions();

        expect(capturedRestartOptions).not.toBeNull();
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_NAME).toBe('ob-refine');
        // Spec 1595: the workspace travels beside the name, with Tower's port.
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_WORKSPACE).toBe('/real/project');
        expect(capturedRestartOptions.env.CODEV_TOWER_PORT).toBe('4242');
      });

      it('falls back to CODEV_ARCHITECT_NAME=main when role_id is null (legacy rows)', async () => {
        let capturedRestartOptions: any = null;
        const mockReconnectSession = vi.fn(async (_id, _socket, _pid, _start, restartOptions) => {
          capturedRestartOptions = restartOptions;
          return null;
        });

        const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        mockDbAll.mockReturnValue([{
          id: 'arch-legacy',
          workspace_path: '/real/project',
          type: 'architect',
          role_id: null, // pre-v13 backfill — should fall back to 'main'
          pid: 5000,
          shellper_socket: '/tmp/shellper-legacy.sock',
          shellper_pid: 6000,
          shellper_start_time: Date.now(),
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
          if (String(p) === '/real/project') return true;
          return false;
        });

        const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
        await reconcileTerminalSessions();

        expect(capturedRestartOptions).not.toBeNull();
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_NAME).toBe('main');
      });

      it('keeps main`s restart env unchanged in behaviour (role_id=main → CODEV_ARCHITECT_NAME=main)', async () => {
        let capturedRestartOptions: any = null;
        const mockReconnectSession = vi.fn(async (_id, _socket, _pid, _start, restartOptions) => {
          capturedRestartOptions = restartOptions;
          return null;
        });

        const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        mockDbAll.mockReturnValue([{
          id: 'arch-main',
          workspace_path: '/real/project',
          type: 'architect',
          role_id: 'main',
          pid: 5000,
          shellper_socket: '/tmp/shellper-main.sock',
          shellper_pid: 6000,
          shellper_start_time: Date.now(),
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
          if (String(p) === '/real/project') return true;
          return false;
        });

        const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
        await reconcileTerminalSessions();

        expect(capturedRestartOptions).not.toBeNull();
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_NAME).toBe('main');
      });

      it('injects CODEV_ARCHITECT_NAME on the on-the-fly reconnect path (getTerminalsForWorkspace)', async () => {
        // Site 2 (workspace-status reconnect at tower-terminals.ts:777-798)
        // is structurally identical to site 1 but lives in a different
        // function. The plan explicitly requires "Tests assert env contents
        // on each path", so this test exercises getTerminalsForWorkspace
        // directly rather than reconcileTerminalSessions.
        let capturedRestartOptions: any = null;
        const mockReconnectSession = vi.fn(async (_id, _socket, _pid, _start, restartOptions) => {
          capturedRestartOptions = restartOptions;
          return null; // stale — phase 2 cares only about restartOptions construction
        });

        const deps = makeDeps({ towerPort: 4242, shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        // getTerminalSessionsForWorkspace queries via mockDbAll. Return a
        // sibling architect session whose runtime PTY is gone (so the on-the-
        // fly reconnect path is triggered).
        mockDbAll.mockReturnValue([{
          id: 'arch-sibling-onthefly',
          workspace_path: '/real/project',
          type: 'architect',
          role_id: 'team-a',
          pid: 7000,
          shellper_socket: '/tmp/shellper-team-a.sock',
          shellper_pid: 8000,
          shellper_start_time: Date.now(),
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
          if (String(p) === '/real/project') return true;
          return false;
        });

        const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
        await getTerminalsForWorkspace('/real/project', 'http://example.test');

        expect(mockReconnectSession).toHaveBeenCalledTimes(1);
        expect(capturedRestartOptions).not.toBeNull();
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_NAME).toBe('team-a');
        expect(capturedRestartOptions.env.CODEV_ARCHITECT_WORKSPACE).toBe('/real/project');
        expect(capturedRestartOptions.env.CODEV_TOWER_PORT).toBe('4242');
      });

      it('does not set CODEV_ARCHITECT_NAME for non-architect sessions (builders/shells)', async () => {
        let capturedRestartOptions: any = null;
        const mockReconnectSession = vi.fn(async (_id, _socket, _pid, _start, restartOptions) => {
          capturedRestartOptions = restartOptions;
          return null;
        });

        const deps = makeDeps({ shellperManager: { reconnectSession: mockReconnectSession } as any });
        initTerminals(deps);

        mockDbAll.mockReturnValue([{
          id: 'builder-1',
          workspace_path: '/real/project',
          type: 'builder',
          role_id: 'builder-1',
          pid: 5000,
          shellper_socket: '/tmp/shellper-b1.sock',
          shellper_pid: 6000,
          shellper_start_time: Date.now(),
          created_at: new Date().toISOString(),
        }]);

        vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
          if (String(p) === '/real/project') return true;
          return false;
        });

        const { reconcileTerminalSessions } = await import('../servers/tower-terminals.js');
        await reconcileTerminalSessions();

        // Builders take the non-architect branch — restartOptions is undefined,
        // so this is a no-op for env-injection purposes. (Builders restart via
        // their own mechanism handled by spawn-worktree.)
        expect(capturedRestartOptions).toBeUndefined();
      });
    });
  });

  // =========================================================================
  // Spec 786 Phase 5 — Surface enumeration (v1 collapse removal)
  // =========================================================================
  //
  // Replaces the Spec 755 v1 single-entry emission with one terminal entry per
  // registered architect. Verifies tab id scheme (main → bare `'architect'`,
  // siblings → `'architect:<name>'`), main-first ordering, and the new
  // `architectName` / `pid` fields on each entry.

  describe('Spec 786 Phase 5 — per-architect emission', () => {
    let workspaceTerminals: ReturnType<typeof getWorkspaceTerminals>;

    beforeEach(() => {
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbAll.mockReturnValue([]);
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function setupWorkspaceWithArchitects(names: string[]) {
      const deps = makeDeps();
      initTerminals(deps);
      // Host-resolved: the entry is keyed by this path and the read normalizes
      // it, which on Windows (not on disk, so `resolve`) prefixes the drive.
      const wsPath = path.resolve('/real/project');
      vi.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
        if (String(p) === wsPath) return true;
        return false;
      });
      // Seed in-memory architects via the entry helper, then mock the manager
      // to return live PtySessions for each.
      const entry = getWorkspaceTerminalsEntry(wsPath);
      const manager = getTerminalManager();
      const sessions = new Map<string, { id: string; pid: number; label: string; status: string }>();
      for (const name of names) {
        const terminalId = `term-${name}`;
        entry.architects.set(name, terminalId);
        sessions.set(terminalId, { id: terminalId, pid: 1000 + sessions.size, label: name, status: 'running' });
      }
      vi.spyOn(manager, 'getSession').mockImplementation((id: string) => {
        return sessions.get(id) as any;
      });
      workspaceTerminals = getWorkspaceTerminals();
      return { wsPath };
    }

    it('emits ONE entry per registered architect (no v1 collapse)', async () => {
      const { wsPath } = setupWorkspaceWithArchitects(['main', 'ob-refine', 'architect-3']);
      const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
      const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');

      const architectEntries = result.terminals.filter(t => t.type === 'architect');
      expect(architectEntries).toHaveLength(3);
    });

    it('uses bare "architect" id for main and "architect:<name>" for siblings', async () => {
      const { wsPath } = setupWorkspaceWithArchitects(['main', 'ob-refine']);
      const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
      const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');

      const architectEntries = result.terminals.filter(t => t.type === 'architect');
      const ids = architectEntries.map(t => t.id);
      expect(ids).toContain('architect');
      expect(ids).toContain('architect:ob-refine');
    });

    it('sorts main first regardless of insertion order', async () => {
      // Insert sibling BEFORE main — main must still appear at index 0.
      const { wsPath } = setupWorkspaceWithArchitects(['ob-refine', 'main', 'architect-3']);
      const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
      const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');

      const architectEntries = result.terminals.filter(t => t.type === 'architect');
      expect(architectEntries[0].architectName).toBe('main');
      expect(architectEntries[0].id).toBe('architect');
    });

    it('populates architectName, pid, label per entry', async () => {
      const { wsPath } = setupWorkspaceWithArchitects(['main', 'ob-refine']);
      const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
      const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');

      const mainEntry = result.terminals.find(t => t.id === 'architect')!;
      expect(mainEntry.architectName).toBe('main');
      expect(mainEntry.label).toBe('main');
      expect(mainEntry.pid).toBeGreaterThan(0);

      const siblingEntry = result.terminals.find(t => t.id === 'architect:ob-refine')!;
      expect(siblingEntry.architectName).toBe('ob-refine');
      expect(siblingEntry.label).toBe('ob-refine');
      expect(siblingEntry.pid).toBeGreaterThan(0);
    });

    it('Spec 2178 (R7): carries each architect\'s profile and harness, unrecorded, or unreadable, from one read', async () => {
      const { wsPath } = setupWorkspaceWithArchitects(['main', 'review', 'older', 'old']);
      const row = (id: string, launch: { profile: string | null; harness: string | null; command: string | null }) => ({
        workspace_path: wsPath, id, cmd: 'claude', started_at: '2026-12-10T10:00:00.000Z', terminal_id: `term-${id}`,
        session_id: null, imported_from: null, ...launch,
      });
      mockArchitectRows.mockReturnValue([
        row('main', { profile: 'default', harness: 'claude', command: JSON.stringify('claude --secret') }),
        row('review', { profile: 'agy', harness: 'agy', command: JSON.stringify(['/opt/agy', '--model', 'm1']) }),
        row('older', { profile: null, harness: null, command: null }),
        row('old', { profile: 'x', harness: 'claude', command: '{ not json' }),
      ]);
      try {
        const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
        const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');
        const fields = Object.fromEntries(result.terminals.filter(t => t.type === 'architect')
          .map(t => [t.architectName, [t.profile, t.harness, t.launchUnreadable]]));
        expect(fields.main).toEqual(['default', 'claude', null]);
        expect(fields.review).toEqual(['agy', 'agy', null]);
        expect(fields.older).toEqual([null, null, null]);
        expect(fields.old[0]).toBeNull();
        expect(fields.old[2]).toMatch(/^architect launch record of old in .*"command" is not JSON/);
        // R9: the stored command is never served.
        expect(JSON.stringify(result.terminals)).not.toContain('--model');
        expect(JSON.stringify(result.terminals)).not.toContain('--secret');
        expect(mockArchitectRows).toHaveBeenCalledTimes(1);
      } finally {
        mockArchitectRows.mockReset();
        mockArchitectRows.mockReturnValue([]);
      }
    });

    it('emits no architect entries when none are registered', async () => {
      const { wsPath } = setupWorkspaceWithArchitects([]);
      const { getTerminalsForWorkspace } = await import('../servers/tower-terminals.js');
      const result = await getTerminalsForWorkspace(wsPath, 'http://example.test');

      const architectEntries = result.terminals.filter(t => t.type === 'architect');
      expect(architectEntries).toHaveLength(0);
    });
  });
  // =========================================================================
  // Spec 2041 — a read creates no slot
  // =========================================================================
  //
  // Reading a path's terminals (`/api/overview?workspace=`, `/api/state`, which `afx status`
  // sends for the directory it runs in) must not put the path on the map: a slot is what
  // listing and removal count as a workspace.

  describe('Spec 2041 — a read of a path creates no slot', () => {
    beforeEach(() => {
      mockDbRun.mockReset();
      mockDbAll.mockReset();
      mockDbAll.mockReturnValue([]);
      mockDbPrepare.mockReturnValue({ run: mockDbRun, all: mockDbAll });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('a path with no slot and nothing running is answered, and gets no slot', async () => {
      initTerminals(makeDeps());
      markStartupReconcileSettled();
      const askedAbout = path.resolve('/spec-2041/only-asked-about');

      const entry = await getRehydratedTerminalsEntry(askedAbout);

      expect(entry.architects.size + entry.builders.size + entry.shells.size).toBe(0);
      expect(getWorkspaceTerminals().has(askedAbout)).toBe(false);
    });

    it('a path that has a slot keeps it after a read', async () => {
      initTerminals(makeDeps());
      markStartupReconcileSettled();
      const known = path.resolve('/spec-2041/has-a-slot');
      getWorkspaceTerminalsEntry(known);

      await getRehydratedTerminalsEntry(known);

      expect(getWorkspaceTerminals().has(known)).toBe(true);
    });
  });
});
