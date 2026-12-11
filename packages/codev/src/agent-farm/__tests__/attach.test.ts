/**
 * Tests for attach command
 *
 * These are unit tests for the attach command logic. Integration tests
 * that attach to actual builders require git and Tower to be running.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Builder } from '../types.js';
import { EventEmitter } from 'node:events';
import { DEFAULT_REPLAY_TIMEOUT_MS } from '../../terminal/shellper-client.js';

// Mock state module
const mockBuilders: Builder[] = [];
vi.mock('../state.js', () => ({
  loadState: () => ({ builders: mockBuilders, architect: null, utils: [], annotations: [] }),
  getBuilder: (id: string) => mockBuilders.find(b => b.id === id) ?? null,
  getBuilders: () => mockBuilders,
}));

// Mock shell utilities
vi.mock('../utils/shell.js', () => ({
  run: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
  openBrowser: vi.fn().mockResolvedValue(undefined),
}));

// Mock config
vi.mock('../utils/config.js', () => ({
  getConfig: () => ({
    workspaceRoot: '/test/workspace',
  }),
}));

// Mock TowerClient (constructor reads local-key file)
vi.mock('../lib/tower-client.js', () => ({
  TowerClient: class {
    getWorkspaceUrl(path: string) {
      return `http://localhost:4100/workspace/${Buffer.from(path).toString('base64url')}/`;
    }
  },
}));

// Mock logger
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    kv: vi.fn(),
    row: vi.fn(),
    blank: vi.fn(),
    debug: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg || 'Fatal error'); }),
}));

// Mock DB — configurable per test
const mockDbGet = vi.fn();
const mockDbAll = vi.fn().mockReturnValue([]);
vi.mock('../db/index.js', () => ({
  getGlobalDb: () => ({
    prepare: () => ({ get: mockDbGet, all: mockDbAll }),
  }),
}));

// Mock normalizeWorkspacePath
vi.mock('../servers/tower-utils.js', () => ({
  normalizeWorkspacePath: (p: string) => p,
}));

// Configurable fs mock
const mockExistsSync = vi.fn().mockReturnValue(false);
const mockAccessSync = vi.fn();
const mockReaddirSync = vi.fn().mockReturnValue([]);
vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: (...args: unknown[]) => mockExistsSync(...args),
      accessSync: (...args: unknown[]) => mockAccessSync(...args),
      readdirSync: (...args: unknown[]) => mockReaddirSync(...args),
    },
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
    accessSync: (...args: unknown[]) => mockAccessSync(...args),
    readdirSync: (...args: unknown[]) => mockReaddirSync(...args),
  };
});

// Mock ShellperClient as a class
const mockShellperConnect = vi.fn();
const mockShellperDisconnect = vi.fn();
const mockShellperWrite = vi.fn();
const mockShellperResize = vi.fn();
const mockShellperWaitForReplay = vi.fn();

let lastShellperInstance: EventEmitter | null = null;

vi.mock('../../terminal/shellper-client.js', () => ({
  DEFAULT_REPLAY_TIMEOUT_MS: 500,
  ShellperClient: class MockShellperClient extends EventEmitter {
    socketPath: string;
    clientType: string;
    connected = true;

    constructor(socketPath: string, clientType: string = 'tower') {
      super();
      this.socketPath = socketPath;
      this.clientType = clientType;
      lastShellperInstance = this;
    }

    connect() { return mockShellperConnect(); }
    disconnect() { mockShellperDisconnect(); }
    write(data: string | Buffer) { mockShellperWrite(data); }
    resize(cols: number, rows: number) { mockShellperResize(cols, rows); }
    waitForReplay(ms?: number) { return mockShellperWaitForReplay(ms); }
    signal() {}
    spawn() {}
    ping() {}
    getReplayData() { return null; }
  },
}));

describe('attach command', () => {
  beforeEach(() => {
    mockBuilders.length = 0;
    mockDbGet.mockReset();
    mockDbAll.mockReset().mockReturnValue([]);
    mockExistsSync.mockReset().mockReturnValue(false);
    mockAccessSync.mockReset();
    mockReaddirSync.mockReset().mockReturnValue([]);
    mockShellperConnect.mockReset().mockResolvedValue({
      pid: 12345, cols: 80, rows: 24, version: 1, startTime: Date.now(),
    });
    mockShellperDisconnect.mockReset();
    mockShellperWrite.mockReset();
    mockShellperResize.mockReset();
    mockShellperWaitForReplay.mockReset().mockResolvedValue(Buffer.alloc(0));
    lastShellperInstance = null;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('findBuilderByIssue', () => {
    it('should find builder by issue number', async () => {
      mockBuilders.push({
        id: 'bugfix-42',
        name: 'Bugfix #42: Test issue',
        status: 'implementing',
        phase: 'init',
        worktree: '/path/to/.builders/bugfix-42',
        branch: 'builder/bugfix-42-test-issue',
        type: 'bugfix',
        issueNumber: 42,
      });

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ issue: 42, browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('should error when issue not found', async () => {
      const { attach } = await import('../commands/attach.js');
      const { fatal } = await import('../utils/logger.js');

      await expect(attach({ issue: 999 })).rejects.toThrow();
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('No builder found for issue #999'));
    });

    // Regression for bugfix #717: when local state.db is empty but Tower's
    // terminal_sessions table knows about the builder, attach must fall back
    // to that registry instead of erroring "Builder not found."
    it('should fall back to Tower terminal_sessions when local state has no match', async () => {
      mockDbAll.mockReturnValue([
        {
          role_id: 'builder-bugfix-717',
          cwd: '/workspace/.builders/bugfix-717',
          label: 'Bugfix #717',
        },
      ]);

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ issue: 717, browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('finds a tracker-key builder by key, case-insensitively (#1740)', async () => {
      mockBuilders.push({
        id: 'builder-bugfix-eng-12', name: 'Bugfix ENG-12', status: 'implementing', phase: 'init',
        worktree: '/path/to/.builders/bugfix-ENG-12', branch: 'builder/bugfix-ENG-12', type: 'bugfix',
        issueNumber: 'eng-12',
      });

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ issue: 'ENG-12', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('falls back to a tracker-key Tower row (#1740)', async () => {
      mockDbAll.mockReturnValue([
        { role_id: 'builder-bugfix-eng-12', cwd: '/workspace/.builders/bugfix-ENG-12', label: 'Bugfix ENG-12' },
      ]);

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ issue: 'ENG-12', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('does not match a numeric issue to a key builder sharing its digits (#1740)', async () => {
      mockDbAll.mockReturnValue([
        { role_id: 'builder-bugfix-eng-12', cwd: '/workspace/.builders/bugfix-ENG-12', label: 'Bugfix ENG-12' },
      ]);

      const { attach } = await import('../commands/attach.js');
      await expect(attach({ issue: 12 })).rejects.toThrow();
    });
  });

  describe('findBuilderById', () => {
    it('should find builder by exact ID', async () => {
      mockBuilders.push({
        id: '0073',
        name: '0073-feature',
        status: 'implementing',
        phase: 'init',
        worktree: '/path/to/.builders/0073',
        branch: 'builder/0073-feature',
        type: 'spec',
      });

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ project: '0073', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('should find builder by prefix match', async () => {
      mockBuilders.push({
        id: 'bugfix-173',
        name: 'Bugfix #173: Test',
        status: 'implementing',
        phase: 'init',
        worktree: '/path/to/.builders/bugfix-173',
        branch: 'builder/bugfix-173-test',
        type: 'bugfix',
        issueNumber: 173,
      });

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ project: 'bugfix-173', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('should error when builder not found', async () => {
      const { attach } = await import('../commands/attach.js');
      const { fatal } = await import('../utils/logger.js');

      await expect(attach({ project: 'nonexistent' })).rejects.toThrow();
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('Builder "nonexistent" not found'));
    });

    // Regression for bugfix #717: a builder visible in Tower (via
    // terminal_sessions.role_id) but missing from local state.db must still
    // be resolvable by `afx attach -p`.
    it('should fall back to Tower terminal_sessions for exact ID', async () => {
      mockDbAll.mockReturnValue([
        {
          role_id: 'builder-spir-118',
          cwd: '/workspace/.builders/spir-118',
          label: '118-feature',
        },
      ]);

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ project: 'builder-spir-118', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('should fall back to Tower terminal_sessions for substring match', async () => {
      mockDbAll.mockReturnValue([
        {
          role_id: 'builder-bugfix-717',
          cwd: '/workspace/.builders/bugfix-717',
          label: 'Bugfix #717',
        },
      ]);

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ project: '717', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });

    it('should error when Tower fallback also has no match', async () => {
      mockDbAll.mockReturnValue([
        {
          role_id: 'builder-spir-100',
          cwd: '/workspace/.builders/spir-100',
          label: '100-other',
        },
      ]);

      const { attach } = await import('../commands/attach.js');
      const { fatal } = await import('../utils/logger.js');

      await expect(attach({ project: 'nonexistent' })).rejects.toThrow();
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('Builder "nonexistent" not found'));
    });
  });

  describe('displayBuilderList', () => {
    it('should display list when no args provided', async () => {
      mockBuilders.push({
        id: 'bugfix-42',
        name: 'Bugfix #42: Test',
        status: 'implementing',
        phase: 'init',
        worktree: '/path',
        branch: 'branch',
        type: 'bugfix',
        issueNumber: 42,
      });

      const { attach } = await import('../commands/attach.js');
      const { logger } = await import('../utils/logger.js');

      await attach({});

      expect(logger.header).toHaveBeenCalledWith('Running Builders');
      expect(logger.row).toHaveBeenCalled();
    });

    it('should show helpful message when no builders running', async () => {
      const { attach } = await import('../commands/attach.js');
      const { logger } = await import('../utils/logger.js');

      await attach({});

      expect(logger.info).toHaveBeenCalledWith('No builders running.');
      expect(logger.info).toHaveBeenCalledWith('Spawn a builder with:');
    });
  });

  describe('browser option', () => {
    it('should open browser when --browser flag is set', async () => {
      mockBuilders.push({
        id: '0073',
        name: 'Test',
        status: 'implementing',
        phase: 'init',
        worktree: '/path',
        branch: 'branch',
        type: 'spec',
      });

      const { attach } = await import('../commands/attach.js');
      const { openBrowser } = await import('../utils/shell.js');

      await attach({ project: '0073', browser: true });

      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining('localhost:4100/workspace/'));
    });
  });

  describe('findShellperSocket', () => {
    it('should return socket path from SQLite when available', async () => {
      const { findShellperSocket } = await import('../commands/attach.js');

      mockDbGet.mockReturnValue({ shellper_socket: '/tmp/shellper-test.sock' });
      mockExistsSync.mockImplementation((p) => p === '/tmp/shellper-test.sock');

      const builder: Builder = {
        id: '0116',
        name: 'test-builder',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/0116',
        branch: 'builder/0116-test',
        type: 'spec',
      };

      const result = findShellperSocket(builder);
      expect(result).toBe('/tmp/shellper-test.sock');
    });

    // Regression for bugfix #717: terminal_sessions.workspace_path stores
    // config.workspaceRoot (the workspace ROOT), not the builder's worktree
    // path. Querying with the worktree would always miss and the fallback
    // scan could attach to the wrong builder.
    it('should query SQLite with workspace ROOT, not builder.worktree', async () => {
      const { findShellperSocket } = await import('../commands/attach.js');

      mockDbGet.mockReturnValue(undefined);

      const builder: Builder = {
        id: 'spir-118',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/spir-118',
        branch: 'builder/spir-118',
        type: 'spec',
      };

      findShellperSocket(builder);

      // Mock config.workspaceRoot is '/test/workspace' (see top of file).
      expect(mockDbGet).toHaveBeenCalledWith('/test/workspace', 'spir-118');
    });

    it('should return null when no socket found in DB or filesystem', async () => {
      const { findShellperSocket } = await import('../commands/attach.js');

      mockDbGet.mockReturnValue(undefined);
      mockExistsSync.mockReturnValue(false);

      const builder: Builder = {
        id: '0099',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/0099',
        branch: 'builder/0099',
        type: 'spec',
      };

      const result = findShellperSocket(builder);
      expect(result).toBeNull();
    });

    it('should skip stale socket paths that no longer exist', async () => {
      const { findShellperSocket } = await import('../commands/attach.js');

      mockDbGet.mockReturnValue({ shellper_socket: '/tmp/stale-shellper.sock' });
      mockExistsSync.mockReturnValue(false);

      const builder: Builder = {
        id: '0099',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/0099',
        branch: 'builder/0099',
        type: 'spec',
      };

      const result = findShellperSocket(builder);
      expect(result).toBeNull();
    });

    // Spec 1658: a Windows row names a pipe (no file to check) and carries the
    // secret and WELCOME identity the attach must present and verify.
    it('returns a pipe endpoint with its credentials from the row', async () => {
      const { findShellperAttachTarget } = await import('../commands/attach.js');
      const pipe = '\\\\.\\pipe\\codev-shellper-user-0000';

      mockDbGet.mockReturnValue({
        shellper_socket: pipe,
        shellper_pid: 4242,
        shellper_session_id: 'sess-1',
        shellper_secret: 'f'.repeat(64),
      });
      mockExistsSync.mockReturnValue(false);

      const builder: Builder = {
        id: '1658',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/1658',
        branch: 'builder/1658',
        type: 'spec',
      };

      expect(findShellperAttachTarget(builder)).toEqual({
        endpoint: pipe,
        auth: { secret: 'f'.repeat(64), expectedSessionId: 'sess-1', expectedShellperPid: 4242 },
      });
    });

    it('returns null for a pipe row without a secret', async () => {
      const { findShellperAttachTarget } = await import('../commands/attach.js');

      mockDbGet.mockReturnValue({
        shellper_socket: '\\\\.\\pipe\\codev-shellper-user-0001',
        shellper_pid: 4242,
        shellper_session_id: 'sess-1',
        shellper_secret: null,
      });
      mockExistsSync.mockReturnValue(false);

      const builder: Builder = {
        id: '1658',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/1658',
        branch: 'builder/1658',
        type: 'spec',
      };

      expect(findShellperAttachTarget(builder)).toBeNull();
    });
  });

  describe('attachTerminal', () => {
    let exitSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    });

    afterEach(() => {
      exitSpy.mockRestore();
    });

    it('should create ShellperClient with terminal clientType', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      expect(lastShellperInstance).toBeTruthy();
      expect((lastShellperInstance as any).clientType).toBe('terminal');

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));
    });

    it('should call connect on the client', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      expect(mockShellperConnect).toHaveBeenCalled();

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));
    });

    it('should wait for replay data', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      expect(mockShellperWaitForReplay).toHaveBeenCalledWith(DEFAULT_REPLAY_TIMEOUT_MS);

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));
    });

    it('should call disconnect on error', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      mockShellperConnect.mockRejectedValue(new Error('Connection refused'));

      await expect(attachTerminal('/tmp/bad.sock')).rejects.toThrow('Connection refused');

      expect(mockShellperDisconnect).toHaveBeenCalled();
    });

    it('should exit cleanly on EXIT frame from shellper', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));

      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(mockShellperDisconnect).toHaveBeenCalled();
    });

    it('should forward DATA frames from client to stdout', async () => {
      const { attachTerminal } = await import('../commands/attach.js');
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      const testData = Buffer.from('hello terminal');
      lastShellperInstance!.emit('data', testData);
      await new Promise((r) => setTimeout(r, 10));

      expect(stdoutSpy).toHaveBeenCalledWith(testData);

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));
      stdoutSpy.mockRestore();
    });

    it('should forward stdin data to client.write', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      // Emit data on process.stdin (it's an EventEmitter)
      const inputData = Buffer.from('ls\n');
      process.stdin.emit('data', inputData);
      await new Promise((r) => setTimeout(r, 10));

      expect(mockShellperWrite).toHaveBeenCalledWith(inputData);

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));
    });

    it('should detach on Ctrl-\\ key', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      // Send detach key (Ctrl-\, 0x1c)
      process.stdin.emit('data', Buffer.from([0x1c]));
      await new Promise((r) => setTimeout(r, 10));

      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(mockShellperDisconnect).toHaveBeenCalled();
      // Should NOT forward the detach key to the client
      expect(mockShellperWrite).not.toHaveBeenCalled();
    });

    it('should send resize on terminal size change', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      // Set up stdout columns/rows
      const origCols = process.stdout.columns;
      const origRows = process.stdout.rows;
      Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true });

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      // Initial resize should have been sent
      expect(mockShellperResize).toHaveBeenCalledWith(120, 40);

      // Simulate terminal resize
      mockShellperResize.mockClear();
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
      process.stdout.emit('resize');
      await new Promise((r) => setTimeout(r, 10));

      expect(mockShellperResize).toHaveBeenCalledWith(80, 24);

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));

      // Restore
      Object.defineProperty(process.stdout, 'columns', { value: origCols, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true });
    });

    it('should restore raw mode on cleanup (when TTY)', async () => {
      const { attachTerminal } = await import('../commands/attach.js');

      // Mock process.stdin as a TTY
      const origIsTTY = process.stdin.isTTY;
      const mockSetRawMode = vi.fn();
      const origSetRawMode = process.stdin.setRawMode;
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      process.stdin.setRawMode = mockSetRawMode as any;

      const connectPromise = attachTerminal('/tmp/test.sock');
      await new Promise((r) => setTimeout(r, 10));

      // Raw mode should have been enabled
      expect(mockSetRawMode).toHaveBeenCalledWith(true);

      // Trigger cleanup via exit
      mockSetRawMode.mockClear();
      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      await new Promise((r) => setTimeout(r, 10));

      // Raw mode should have been restored (set to false)
      expect(mockSetRawMode).toHaveBeenCalledWith(false);

      // Restore originals
      Object.defineProperty(process.stdin, 'isTTY', { value: origIsTTY, configurable: true });
      process.stdin.setRawMode = origSetRawMode as any;
    });
  });

  describe('attachTerminal holds the size through Tower (Spec 2202)', () => {
    let exitSpy: ReturnType<typeof vi.spyOn>;
    const origCols = process.stdout.columns;
    const origRows = process.stdout.rows;
    const tick = () => new Promise((r) => setTimeout(r, 10));

    beforeEach(() => {
      exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
      Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true });
    });

    afterEach(() => {
      exitSpy.mockRestore();
      Object.defineProperty(process.stdout, 'columns', { value: origCols, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: origRows, configurable: true });
    });

    /** Tower's side: every take lands; the release answers when the test says, before or after it is sent. */
    function tower() {
      let answered = false;
      let answer: (() => void) | null = null;
      const resize = vi.fn(async (_cols: number, _rows: number) => 'resized' as const);
      const release = vi.fn(() => new Promise<void>((resolve) => {
        if (answered) resolve();
        else answer = resolve;
      }));
      const answerRelease = () => {
        answered = true;
        answer?.();
      };
      return { resize, release, answerRelease };
    }

    it('takes the size on start and when the person types; a terminal reply is not typing', async () => {
      const { attachTerminal } = await import('../commands/attach.js');
      const t = tower();
      void attachTerminal('/tmp/test.sock', null, { resize: t.resize, release: t.release });
      await tick();
      expect(t.resize.mock.calls).toEqual([[120, 40]]);

      process.stdin.emit('data', Buffer.from('\x1b[?1;2c')); // a DA reply from the terminal
      await tick();
      expect(t.resize).toHaveBeenCalledTimes(1);
      expect(mockShellperWrite).toHaveBeenCalledWith(Buffer.from('\x1b[?1;2c'));

      process.stdin.emit('data', Buffer.from('l'));
      await tick();
      expect(t.resize.mock.calls).toEqual([[120, 40], [120, 40]]);
      expect(mockShellperResize).not.toHaveBeenCalled();

      lastShellperInstance!.emit('exit', { code: 0, signal: null });
      t.answerRelease();
      await tick();
    });

    it.each([
      ['Ctrl-\\', () => process.stdin.emit('data', Buffer.from([0x1c])), 0],
      ['the session ending', () => lastShellperInstance!.emit('exit', { code: 0, signal: null }), 0],
      ['the connection closing', () => lastShellperInstance!.emit('close'), 0],
      ['a connection error', () => lastShellperInstance!.emit('error', new Error('reset')), 1],
    ])('on %s, tells Tower it left and only then exits', async (_way, leave, code) => {
      const { attachTerminal } = await import('../commands/attach.js');
      const t = tower();
      void attachTerminal('/tmp/test.sock', null, { resize: t.resize, release: t.release });
      await tick();

      leave();
      await tick();
      expect(mockShellperDisconnect).toHaveBeenCalled();
      expect(t.release).toHaveBeenCalledTimes(1);
      expect(exitSpy).not.toHaveBeenCalled();

      t.answerRelease();
      await tick();
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(code);
    });

    it('leaves once when the connection errors and then closes', async () => {
      const { attachTerminal } = await import('../commands/attach.js');
      const t = tower();
      void attachTerminal('/tmp/test.sock', null, { resize: t.resize, release: t.release });
      await tick();
      lastShellperInstance!.emit('error', new Error('reset'));
      lastShellperInstance!.emit('close');
      t.answerRelease();
      await tick();
      expect(t.release).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledTimes(1);
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('a window resize while leaving sends no take', async () => {
      const { attachTerminal } = await import('../commands/attach.js');
      const t = tower();
      void attachTerminal('/tmp/test.sock', null, { resize: t.resize, release: t.release });
      await tick();
      process.stdin.emit('data', Buffer.from([0x1c]));
      Object.defineProperty(process.stdout, 'columns', { value: 90, configurable: true });
      process.stdout.emit('resize');
      t.answerRelease();
      await tick();
      expect(t.resize.mock.calls).toEqual([[120, 40]]);
    });

    it('after the direct fallback, exits without a release', async () => {
      const { attachTerminal } = await import('../commands/attach.js');
      const t = tower();
      const direct = vi.fn(async () => ({ direct: 'Tower does not hold this session' }));
      void attachTerminal('/tmp/test.sock', null, { resize: direct, release: t.release });
      await tick();
      expect(mockShellperResize).toHaveBeenCalledWith(120, 40);
      process.stdin.emit('data', Buffer.from([0x1c]));
      await tick();
      expect(t.release).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(0);
    });
  });

  describe('terminal mode (default, no --browser)', () => {
    it('should error when no shellper socket found', async () => {
      mockBuilders.push({
        id: '0116',
        name: 'test',
        status: 'implementing',
        phase: 'init',
        worktree: '/workspace/.builders/0116',
        branch: 'builder/0116',
        type: 'spec',
      });

      mockDbGet.mockReturnValue(undefined);
      mockExistsSync.mockReturnValue(false);

      const { attach } = await import('../commands/attach.js');
      const { fatal } = await import('../utils/logger.js');

      await expect(attach({ project: '0116' })).rejects.toThrow();
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('No shellper socket found'));
    });

    // Regression for bugfix #717: end-to-end terminal-mode attach when the
    // builder is only in Tower's terminal_sessions (not local state.db) —
    // must locate the right shellper socket via the SQLite lookup, not the
    // first-socket-found scan.
    it('should attach to Tower-only builder using its socket from SQLite', async () => {
      mockDbAll.mockReturnValue([
        {
          role_id: 'builder-spir-118',
          cwd: '/workspace/.builders/spir-118',
          label: '118-feature',
        },
      ]);
      mockDbGet.mockReturnValue({ shellper_socket: '/tmp/shellper-118.sock' });
      mockExistsSync.mockImplementation((p) => p === '/tmp/shellper-118.sock');

      // Make attachTerminal exit immediately so the test doesn't hang.
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      mockShellperConnect.mockImplementation(() => {
        throw new Error('attachTerminal aborted for test');
      });

      const { attach } = await import('../commands/attach.js');
      const { fatal } = await import('../utils/logger.js');

      await expect(attach({ project: 'builder-spir-118' })).rejects.toThrow();

      // Tower fallback must have been queried.
      expect(mockDbAll).toHaveBeenCalled();
      // SQLite socket lookup must use workspace ROOT + role_id.
      expect(mockDbGet).toHaveBeenCalledWith('/test/workspace', 'builder-spir-118');
      // We should fail on the connect step (socket was found), not "no socket".
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('Failed to attach'));

      exitSpy.mockRestore();
    });
  });
});
