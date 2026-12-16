/**
 * Tests for afx architect command
 *
 * Bugfix #393: afx architect starts an agent session with the architect role
 * in the current terminal. No Tower dependency.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { CLAUDE_HARNESS, CODEX_HARNESS, type HarnessProvider } from '../utils/harness.js';

// Issue #2417: which architect command and harness this test runs (Claude unless it says).
const shell = vi.hoisted(() => ({ architect: 'claude', harness: null as HarnessProvider | null }));

// Issue #2417: the probe's answer, without running a Codex (spawn is mocked here).
const updateCheckArgs = vi.hoisted(() => vi.fn((): string[] => ['-c', 'check_for_update_on_startup=false']));
vi.mock('../utils/codex-update-check.js', () => ({ codexUpdateCheckArgs: updateCheckArgs }));

// Mock child_process.spawn
const mockSpawn = vi.fn();
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args),
}));

// Mock fs — buildArchitectArgs (tower-utils) uses a default `import fs from 'node:fs'`,
// architect.ts historically used the named export, so provide both.
vi.mock('node:fs', () => {
  const fns = { writeFileSync: vi.fn(), existsSync: vi.fn(() => false), mkdirSync: vi.fn() };
  return { ...fns, default: fns };
});

// Mock config — include getArchitectHarness
vi.mock('../utils/index.js', () => ({
  getConfig: () => ({
    workspaceRoot: '/test/workspace',
    codevDir: '/test/workspace/codev',
    bundledRolesDir: '/test/workspace/codev/roles',
  }),
  getResolvedCommands: () => ({
    architect: shell.architect,
    builder: 'claude',
    shell: 'bash',
  }),
  getArchitectHarness: () => shell.harness ?? CLAUDE_HARNESS,
}));

// architect() now delegates role injection to buildArchitectArgs (tower-utils),
// which resolves the harness via config.js directly (not the index.js barrel
// mocked above). Mock that seam too so the unit test stays filesystem-free.
vi.mock('../utils/config.js', () => ({
  getArchitectHarness: () => CLAUDE_HARNESS,
}));

// Mock role loading
vi.mock('../utils/roles.js', () => ({
  loadRolePrompt: vi.fn(() => ({
    content: '# Architect Role\n\nYou are an architect.',
    source: 'local',
  })),
}));

describe('afx architect command', () => {
  afterEach(() => {
    vi.clearAllMocks();
    shell.architect = 'claude';
    shell.harness = null;
  });

  it('Issue #2417: a Codex architect carries the update key after its command, ahead of the extra args', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') setTimeout(() => callback(0), 0);
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);
    shell.architect = 'codex --model m1';
    shell.harness = CODEX_HARNESS;

    const { architect } = await import('../commands/architect.js');
    await architect({ args: ['--search'] });

    expect(updateCheckArgs).toHaveBeenCalledWith(['codex', '--model', 'm1', '--search'], 'codex --model m1 --search', '/test/workspace');
    const [program, args] = mockSpawn.mock.calls[0] as [string, string[]];
    expect(program).toBe('codex');
    expect(args.slice(0, 5)).toEqual(['--model', 'm1', '-c', 'check_for_update_on_startup=false', '--search']);
  });

  it('Issue #2417: a Claude architect is never given it', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') setTimeout(() => callback(0), 0);
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);

    const { architect } = await import('../commands/architect.js');
    await architect();

    expect(updateCheckArgs).not.toHaveBeenCalled();
  });

  it('should spawn claude with architect role in current terminal', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') {
          setTimeout(() => callback(0), 0);
        }
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);

    const { architect } = await import('../commands/architect.js');

    await architect();

    // shell: false — command is split, args passed as array
    expect(mockSpawn).toHaveBeenCalledWith(
      'claude',
      ['--append-system-prompt', '# Architect Role\n\nYou are an architect.'],
      expect.objectContaining({
        stdio: 'inherit',
        cwd: '/test/workspace',
        env: expect.any(Object),
      })
    );
    // Verify shell: false (no shell key means Node default = false)
    const spawnOpts = mockSpawn.mock.calls[0][2];
    expect(spawnOpts.shell).toBeUndefined();
  });

  it('should pass through additional args', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') {
          setTimeout(() => callback(0), 0);
        }
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);

    const { architect } = await import('../commands/architect.js');

    await architect({ args: ['--resume'] });

    expect(mockSpawn).toHaveBeenCalledWith(
      'claude',
      ['--resume', '--append-system-prompt', '# Architect Role\n\nYou are an architect.'],
      expect.objectContaining({
        stdio: 'inherit',
        cwd: '/test/workspace',
      })
    );
  });

  it('should not require Tower to be running', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') {
          setTimeout(() => callback(0), 0);
        }
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);

    const { architect } = await import('../commands/architect.js');

    // Should not throw - no Tower check
    await architect();

    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });

  it('should reject on non-zero exit code', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') {
          setTimeout(() => callback(1), 0);
        }
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);

    const { architect } = await import('../commands/architect.js');

    await expect(architect()).rejects.toThrow('claude exited with code 1');
  });

  // Spec 1595: a nested launch (from inside a builder or another architect)
  // must not inherit its parent's identity, or its reporter would post as the parent.
  it('strips inherited agent identity from the spawned env', async () => {
    const mockProcess = {
      on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
        if (event === 'close') {
          setTimeout(() => callback(0), 0);
        }
        return mockProcess;
      }),
    };
    mockSpawn.mockReturnValue(mockProcess);
    vi.stubEnv('CODEV_BUILDER_WORKTREE', '/repo/.builders/spir-1');
    vi.stubEnv('CODEV_ARCHITECT_WORKSPACE', '/repo');
    vi.stubEnv('CODEV_P8_KEPT', 'yes');

    const { architect } = await import('../commands/architect.js');
    await architect();
    vi.unstubAllEnvs();

    const env = mockSpawn.mock.calls[0][2].env as Record<string, string>;
    expect(env.CODEV_BUILDER_WORKTREE).toBeUndefined();
    expect(env.CODEV_ARCHITECT_WORKSPACE).toBeUndefined();
    expect(env.CODEV_P8_KEPT).toBe('yes');
  });
});
