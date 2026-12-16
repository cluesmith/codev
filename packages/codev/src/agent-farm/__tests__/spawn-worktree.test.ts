/**
 * Unit tests for spawn-worktree.ts (Spec 0105 Phase 7)
 *
 * Tests: worktree creation, dependency checking, porch initialization,
 * bugfix collision detection, slugify, resume validation, and session creation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  slugify, buildWorktreeLaunchScript, startBuilderSession,
  checkDependencies, createWorktree, createWorktreeFromBranch,
  validateBranchName, validateRemoteName, detectForkRemote,
  symlinkConfigFiles,
  syncLocalConfigSnapshot,
  runPostSpawnHooks,
  checkBugfixCollisions,
  findExistingBugfixWorktree,
  validateResumeWorktree, initPorchInWorktree, type GitHubIssue,
} from '../commands/spawn-worktree.js';
import { DEFAULT_TOWER_PORT } from '../lib/tower-client.js';
import { join, resolve } from 'node:path';
import { agentSettingsPath } from '../utils/lifecycle-reporter.js';
import { towerPort } from '../lib/tower-port.js';
// node:fs is mocked below; import writeFileSync so resume-script assertions can
// read its captured calls without a per-test dynamic import.
import { writeFileSync } from 'node:fs';

// Mock dependencies
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    existsSync: vi.fn(() => false),
    lstatSync: vi.fn(() => { throw new Error('ENOENT'); }),
    statSync: vi.fn(() => ({ isDirectory: () => true })),
    readFileSync: vi.fn(() => '{}'),
    writeFileSync: vi.fn(),
    chmodSync: vi.fn(),
    symlinkSync: vi.fn(),
    mkdirSync: vi.fn(),
    copyFileSync: vi.fn(),
    renameSync: vi.fn(),
    rmSync: vi.fn(),
    readdirSync: vi.fn(() => []),
  };
});

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execSync: vi.fn(),
  };
});

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
  },
  fatal: vi.fn((msg: string) => { throw new Error(msg); }),
}));

vi.mock('../utils/shell.js', () => ({
  run: vi.fn(async () => ({ stdout: '', stderr: '' })),
  runStreaming: vi.fn(async () => undefined),
  commandExists: vi.fn(async () => true),
}));

const executeForgeCommandMock = vi.fn().mockResolvedValue(null);
vi.mock('../../lib/forge.js', () => ({
  executeForgeCommand: (...args: unknown[]) => executeForgeCommandMock(...args),
}));

// Mock the harness resolution to return claude harness by default
import { CLAUDE_HARNESS, CODEX_HARNESS, OPENCODE_HARNESS, toShellPath } from '../utils/harness.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
const getBuilderHarnessMock = vi.fn(() => CLAUDE_HARNESS);
const getWorktreeConfigMock = vi.fn(() => ({ symlinks: [], postSpawn: [], devCommand: null, devUrls: [] }));
vi.mock('../utils/config.js', () => ({
  getBuilderHarness: (...args: unknown[]) => getBuilderHarnessMock(...args),
  getWorktreeConfig: (...args: unknown[]) => getWorktreeConfigMock(...args),
}));

// Spec 2410: the reporter router, passed through to the real one; a test may give Codex's answer
// (whether Codex takes the reporter is reporter-injection.test.ts's), and every call is recorded.
const reporterControl = vi.hoisted(() => ({
  codex: null as null | { args: string[]; env: Record<string, string> },
  probes: [] as unknown[][],
  resolves: [] as unknown[][],
}));
vi.mock('../utils/reporter-injection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/reporter-injection.js')>();
  return {
    ...actual,
    readyReporterProbe: async (...args: Parameters<typeof actual.readyReporterProbe>) => {
      reporterControl.probes.push(args);
      await actual.readyReporterProbe(...args);
    },
    resolveReporterInjection: (...args: Parameters<typeof actual.resolveReporterInjection>) => {
      reporterControl.resolves.push(args.slice(0, 3));
      const [harness] = args;
      if (harness.buildHookDeclarationInjection !== undefined && reporterControl.codex !== null) {
        return harness.buildHookDeclarationInjection(reporterControl.codex.args, reporterControl.codex.env);
      }
      return actual.resolveReporterInjection(...args);
    },
  };
});

// Mock the glob package used for worktree.symlinks expansion
const globSyncMock = vi.fn(() => [] as string[]);
vi.mock('glob', () => ({
  globSync: (...args: unknown[]) => globSyncMock(...args),
}));

// Mock the Tower REST client so startBuilderSession can run without a live
// Tower (createPtySession → getTowerClient().createTerminal). DEFAULT_TOWER_PORT
// is preserved from the real module (asserted elsewhere in this file).
const createTerminalMock = vi.fn().mockResolvedValue({ id: 'term-test' });
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return {
    ...actual,
    getTowerClient: () => ({ createTerminal: createTerminalMock }),
  };
});

/**
 * The launch-script and link tests below assert the POSIX branch (the script a
 * POSIX host writes, the `symlinkSync` call POSIX makes), so they pin the
 * platform seam to linux; on a Windows host that branch would otherwise resolve
 * Git Bash and take the junction/hard-link path. The Windows branches are
 * covered by windows-launch-sites.test.ts and worktree-links.test.ts.
 */
function pinPosixHost(): void {
  beforeEach(() => {
    forceHostPlatform('linux');
  });
}

/** The product resolves paths with node:path, so expected paths are host-shaped. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The sibling temporary file syncLocalConfigSnapshot writes before its rename. */
function snapshotTemporary(worktree: string): unknown {
  const target = resolve(worktree, '.codev', 'config.local.json');
  return expect.stringMatching(new RegExp(`^${escapeRegExp(target)}\\.tmp-`));
}

/**
 * Spec 1595: the reporter fragment every Claude builder launch carries: since Issue #2274, the
 * builder's own settings file, naming its worktree and its Tower.
 */
// The harness hands the settings path to bash in forward-slash form (toShellPath), as on Windows.
function reporterFragment(worktreePath: string): string {
  return `--settings '${toShellPath(agentSettingsPath({ kind: 'builder', worktreePath, towerPort: towerPort() }))}'`;
}

describe('spawn-worktree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Constants
  // =========================================================================

  describe('DEFAULT_TOWER_PORT', () => {
    it('exports the tower port constant', () => {
      expect(DEFAULT_TOWER_PORT).toBe(4100);
    });
  });

  // =========================================================================
  // Slugify
  // =========================================================================

  describe('slugify', () => {
    it('converts title to lowercase slug', () => {
      const result = slugify('Login fails when username has spaces');
      expect(result.length).toBeLessThanOrEqual(30);
      expect(result).toMatch(/^login-fails-when-username-has/);
    });

    it('removes special characters', () => {
      const result = slugify("Can't authenticate with OAuth2.0!");
      expect(result.length).toBeLessThanOrEqual(30);
      expect(result).toMatch(/^can-t-authenticate-with-oauth2/);
    });

    it('handles empty string', () => {
      expect(slugify('')).toBe('');
    });

    it('truncates to 30 characters', () => {
      const longTitle = 'This is a very long issue title that exceeds thirty characters';
      expect(slugify(longTitle).length).toBeLessThanOrEqual(30);
    });

    it('collapses multiple hyphens', () => {
      expect(slugify('a---b')).toBe('a-b');
    });

    it('trims leading/trailing hyphens', () => {
      expect(slugify('--hello--')).toBe('hello');
    });
  });

  // =========================================================================
  // findExistingBugfixWorktree (Bugfix #316)
  // =========================================================================

  describe('findExistingBugfixWorktree', () => {
    it('returns matching directory when issue number matches', async () => {
      const { readdirSync } = await import('node:fs');
      vi.mocked(readdirSync).mockReturnValueOnce([
        { name: 'bugfix-315-gate-notification-indicator-mi', isDirectory: () => true },
        { name: 'bugfix-316-af-spawn-issue-resume-fails', isDirectory: () => true },
        { name: 'spir-42-some-feature', isDirectory: () => true },
      ] as any);
      expect(findExistingBugfixWorktree('/builders', 316)).toBe('bugfix-316-af-spawn-issue-resume-fails');
    });

    it('returns null when no matching directory exists', async () => {
      const { readdirSync } = await import('node:fs');
      vi.mocked(readdirSync).mockReturnValueOnce([
        { name: 'bugfix-315-some-other-issue', isDirectory: () => true },
        { name: 'spir-42-some-feature', isDirectory: () => true },
      ] as any);
      expect(findExistingBugfixWorktree('/builders', 316)).toBeNull();
    });

    it('returns null when builders directory does not exist', async () => {
      const { readdirSync } = await import('node:fs');
      vi.mocked(readdirSync).mockImplementationOnce(() => { throw new Error('ENOENT'); });
      expect(findExistingBugfixWorktree('/nonexistent', 316)).toBeNull();
    });

    it('ignores files that are not directories', async () => {
      const { readdirSync } = await import('node:fs');
      vi.mocked(readdirSync).mockReturnValueOnce([
        { name: 'bugfix-316-some-file.txt', isDirectory: () => false },
      ] as any);
      expect(findExistingBugfixWorktree('/builders', 316)).toBeNull();
    });

    it('does not match issue 31 when looking for issue 316', async () => {
      const { readdirSync } = await import('node:fs');
      vi.mocked(readdirSync).mockReturnValueOnce([
        { name: 'bugfix-31-some-issue', isDirectory: () => true },
      ] as any);
      expect(findExistingBugfixWorktree('/builders', 316)).toBeNull();
    });
  });

  // =========================================================================
  // Build Worktree Launch Script
  // =========================================================================

  describe('buildWorktreeLaunchScript', () => {
    pinPosixHost();

    it('generates script without role', () => {
      const script = buildWorktreeLaunchScript('/tmp/worktree', 'claude', null);
      expect(script).toContain('#!/bin/bash');
      expect(script).toContain('cd "/tmp/worktree"');
      expect(script).toContain('claude');
      expect(script).not.toContain('--append-system-prompt');
    });

    it('generates script with role via harness (claude default)', () => {
      const role = { content: 'Tower at {PORT}', source: 'codev' };
      const script = buildWorktreeLaunchScript('/tmp/worktree', 'claude', role);
      // Claude harness uses --append-system-prompt
      expect(script).toContain('--append-system-prompt');
      expect(script).toContain('.builder-role.md');
    });

    it('includes restart loop with agent message', () => {
      const script = buildWorktreeLaunchScript('/tmp/worktree', 'claude', null);
      expect(script).toContain('while true');
      expect(script).toContain('Agent exited');
      expect(script).toContain('Restarting in 2 seconds');
    });
  });

  // =========================================================================
  // buildWorktreeLaunchScript — OpenCode harness (Spec 178)
  // =========================================================================

  describe('buildWorktreeLaunchScript (opencode harness)', () => {
    pinPosixHost();

    it('generates script with empty fragment for opencode', () => {
      getBuilderHarnessMock.mockReturnValueOnce(OPENCODE_HARNESS);
      const role = { content: 'You are a builder', source: 'codev' };
      const script = buildWorktreeLaunchScript('/tmp/worktree', 'opencode run', role);
      expect(script).toContain('opencode run');
      expect(script).not.toContain('--append-system-prompt');
      expect(script).toContain('while true');
    });

    it('writes opencode.json via getWorktreeFiles', async () => {
      getBuilderHarnessMock.mockReturnValueOnce(OPENCODE_HARNESS);
      const { writeFileSync } = await import('node:fs');
      const role = { content: 'You are a builder', source: 'codev' };
      buildWorktreeLaunchScript('/tmp/worktree', 'opencode run', role);
      // Should write .builder-role.md and opencode.json
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const opencodeCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('opencode.json'),
      );
      expect(opencodeCall).toBeDefined();
      const content = JSON.parse(opencodeCall![1] as string);
      expect(content.instructions).toContain('.builder-role.md');
    });

    it('merges with existing opencode.json preserving permission config', async () => {
      getBuilderHarnessMock.mockReturnValueOnce(OPENCODE_HARNESS);
      const { existsSync, writeFileSync } = await import('node:fs');
      const { readFileSync } = await import('node:fs');
      // Mock: opencode.json already exists with permission (singular, per OpenCode docs)
      vi.mocked(existsSync).mockImplementation((p) => {
        if (typeof p === 'string' && p.endsWith('opencode.json')) return true;
        return false;
      });
      vi.mocked(readFileSync).mockReturnValueOnce(JSON.stringify({
        permission: { edit: 'allow', bash: 'allow' },
        instructions: ['existing.md'],
      }));
      const role = { content: 'You are a builder', source: 'codev' };
      buildWorktreeLaunchScript('/tmp/worktree', 'opencode run', role);
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const opencodeCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('opencode.json'),
      );
      expect(opencodeCall).toBeDefined();
      const merged = JSON.parse(opencodeCall![1] as string);
      expect(merged.permission).toEqual({ edit: 'allow', bash: 'allow' });
      expect(merged.instructions).toContain('existing.md');
      expect(merged.instructions).toContain('.builder-role.md');
    });

    it('warns and skips when existing opencode.json is JSONC (not valid JSON)', async () => {
      getBuilderHarnessMock.mockReturnValueOnce(OPENCODE_HARNESS);
      const { existsSync, writeFileSync } = await import('node:fs');
      const { readFileSync } = await import('node:fs');
      vi.mocked(existsSync).mockImplementation((p) => {
        if (typeof p === 'string' && p.endsWith('opencode.json')) return true;
        return false;
      });
      // JSONC with comments — JSON.parse will fail
      vi.mocked(readFileSync).mockReturnValueOnce('{ // this is a comment\n  "permission": { "bash": "allow" }\n}');
      const role = { content: 'You are a builder', source: 'codev' };
      buildWorktreeLaunchScript('/tmp/worktree', 'opencode run', role);
      const { logger } = await import('../utils/logger.js');
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Cannot merge opencode.json'));
      // Should NOT have written opencode.json (skipped to preserve user config)
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const opencodeCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('opencode.json'),
      );
      expect(opencodeCall).toBeUndefined();
    });

    it('does not write worktree files for claude harness', async () => {
      getBuilderHarnessMock.mockReturnValueOnce(CLAUDE_HARNESS);
      const { writeFileSync } = await import('node:fs');
      const role = { content: 'You are a builder', source: 'codev' };
      buildWorktreeLaunchScript('/tmp/worktree', 'claude', role);
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const opencodeCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('opencode.json'),
      );
      expect(opencodeCall).toBeUndefined();
    });

    it('installs the write-guard for claude WITH a role (#1018)', async () => {
      getBuilderHarnessMock.mockReturnValueOnce(CLAUDE_HARNESS);
      const { writeFileSync } = await import('node:fs');
      const role = { content: 'You are a builder', source: 'codev' };
      buildWorktreeLaunchScript('/tmp/worktree', 'claude', role);
      const written = vi.mocked(writeFileSync).mock.calls.map(c => String(c[0]));
      expect(written.some(p => p.endsWith(join('.claude', 'settings.local.json')))).toBe(true);
      expect(written.some(p => p.endsWith(join('.claude', 'hooks', 'worktree-write-guard.cjs')))).toBe(true);
    });

    it('installs the write-guard for claude even WITHOUT a role (#1018 — no-role spawn path)', async () => {
      // Regression: the guard must be deterministic across all Claude spawn
      // modes. A no-role spawn previously fell through unguarded.
      getBuilderHarnessMock.mockReturnValueOnce(CLAUDE_HARNESS);
      const { writeFileSync } = await import('node:fs');
      buildWorktreeLaunchScript('/tmp/worktree', 'claude', null);
      const written = vi.mocked(writeFileSync).mock.calls.map(c => String(c[0]));
      expect(written.some(p => p.endsWith(join('.claude', 'settings.local.json')))).toBe(true);
      expect(written.some(p => p.endsWith(join('.claude', 'hooks', 'worktree-write-guard.cjs')))).toBe(true);
    });
  });

  // =========================================================================
  // startBuilderSession — resume script shape (Issue #929)
  //
  // The crash-loop lived in the builder restart-loop script: a resumed builder
  // baked `<cmd> --resume "<id>"` into .builder-start.sh. The fix threads a
  // harness-provided, pre-escaped `scriptFragment` through instead of
  // re-deriving the flag (which risked a comma-joined / word-split argv), and
  // codex/opencode builders never reach this branch (resume === undefined → fresh
  // role-injected script, no --resume).
  // =========================================================================

  describe('startBuilderSession resume script (Issue #929)', () => {
    pinPosixHost();

    function findScript(): string | undefined {
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const scriptCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('.builder-start.sh'),
      );
      return scriptCall ? (scriptCall[1] as string) : undefined;
    }

    /** The body of a generated `codev_launch_<name>() { … }` launcher. */
    function launcherBody(script: string, name: 'entry' | 'pinned' | 'unpinned' | 'resume'): string | undefined {
      return script.match(new RegExp(`codev_launch_${name}\\(\\) \\{\\n(.*)\\n\\}`))?.[1].trim();
    }

    // Issue #1783: the builder's identity travels in its environment, so `afx send`
    // resolves it from any cwd — fresh spawns and resumes alike.
    it.each([
      ['fresh', undefined],
      ['resume', { sessionId: 'abc-1234-uuid', scriptFragment: "--resume 'abc-1234-uuid'" }],
    ])('%s → exports CODEV_BUILDER_WORKTREE before launching the agent', async (_label, resume) => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'bugfix-1783', "/tmp/ws/.builders/it's", 'claude',
        'PROMPT', 'ROLE', 'codev', resume,
      );
      const script = findScript()!;
      const exportLine = `export CODEV_BUILDER_WORKTREE='/tmp/ws/.builders/it'\\''s'`;
      expect(script).toContain(exportLine);
      expect(script.indexOf(exportLine)).toBeLessThan(script.indexOf('codev_launch_entry()'));
    });

    // Spec 1595 (Test 7): the lifecycle reporter rides on the base command, so
    // every launcher a Claude builder script can run carries it exactly once.
    it.each([
      ['fresh', undefined, ['entry', 'pinned', 'unpinned', 'resume']],
      ['resume', { sessionId: 'abc-1234-uuid', scriptFragment: "--resume 'abc-1234-uuid'" }, ['entry', 'pinned', 'unpinned', 'resume']],
    ] as const)('%s → every Claude launcher carries the lifecycle reporter once', async (_label, resume, launchers) => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'spir-1595', '/tmp/ws/.builders/spir-1595', 'claude',
        'PROMPT', 'ROLE', 'codev', resume,
      );
      const script = findScript()!;
      for (const name of launchers) {
        const body = launcherBody(script, name);
        expect(body, name).toBeDefined();
        expect(body!.startsWith(`claude ${reporterFragment('/tmp/ws/.builders/spir-1595')}`), name).toBe(true);
        expect(body!.split('--settings').length - 1, name).toBe(1);
      }
    });

    it('no role → the Claude launchers still carry the lifecycle reporter', async () => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'spir-1595b', '/tmp/ws/.builders/spir-1595b', 'claude',
        'PROMPT', null, 'none',
      );
      const script = findScript()!;
      for (const name of ['entry', 'pinned', 'unpinned', 'resume'] as const) {
        expect(launcherBody(script, name)!.startsWith(`claude ${reporterFragment('/tmp/ws/.builders/spir-1595b')}`), name).toBe(true);
      }
    });

    it('worktree-mode Claude script carries the lifecycle reporter on every launcher', () => {
      const script = buildWorktreeLaunchScript('/tmp/ws/.builders/task-x', 'claude', { content: 'ROLE', source: 'codev' });
      for (const name of ['entry', 'pinned', 'unpinned', 'resume'] as const) {
        expect(launcherBody(script, name)!.startsWith(`claude ${reporterFragment('/tmp/ws/.builders/task-x')}`), name).toBe(true);
      }
    });

    it.each([
      ['codex', CODEX_HARNESS],
      ['opencode', OPENCODE_HARNESS],
    ] as const)('%s builder script carries no lifecycle reporter', async (name, harness) => {
      getBuilderHarnessMock.mockReturnValue(harness);
      try {
        await startBuilderSession(
          { workspaceRoot: '/tmp/ws' } as any,
          `spir-${name}`, `/tmp/ws/.builders/spir-${name}`, name,
          'PROMPT', 'ROLE', 'codev',
        );
        expect(findScript()).not.toContain('--settings');
        expect(buildWorktreeLaunchScript('/tmp/ws/.builders/task-y', name, null)).not.toContain('--settings');
      } finally {
        getBuilderHarnessMock.mockReturnValue(CLAUDE_HARNESS);
      }
    });

    it('Spec 2410: a Codex builder whose Codex takes the reporter carries its declarations on every launch of the script, and the hash', async () => {
      getBuilderHarnessMock.mockReturnValue(CODEX_HARNESS);
      const declaration = 'hooks.Stop=[{ hooks = [{ type = "command", command = "node \'/a b/x.cjs\'", async = true }] }]';
      reporterControl.codex = { args: ['-c', declaration, '--no-daemon'], env: { CODEV_CODEX_DECLARATIONS: 'abc' } };
      reporterControl.probes.length = 0;
      reporterControl.resolves.length = 0;
      const fragment = `'-c' '${declaration.replace(/'/g, `'\\''`)}' '--no-daemon'`;
      /** Every run of `command` in `script` carries the fragment right after it; and there is at least one. */
      const everyLaunchCarries = (script: string, command: string): void => {
        const runs = script.split(command).length - 1;
        expect(runs).toBeGreaterThan(0);
        expect(script.split(`${command} ${fragment}`).length - 1).toBe(runs);
      };
      try {
        await startBuilderSession(
          { workspaceRoot: '/tmp/ws' } as any,
          'spir-cx', '/tmp/ws/.builders/spir-cx', 'codex --model m',
          'PROMPT', 'ROLE', 'codev',
        );
        const script = findScript()!;
        everyLaunchCarries(script, 'codex --model m');
        expect(script).toContain(`export CODEV_CODEX_DECLARATIONS='abc'`);
        // The role and the prompt still come after it, the prompt last.
        expect(script).toMatch(/'--no-daemon' -c model_instructions_file=.* "\$\(cat '[^']*\.builder-prompt\.txt'\)"$/m);
        expect(reporterControl.probes).toContainEqual([CODEX_HARNESS, 'codex']);
        expect(reporterControl.resolves).toContainEqual([CODEX_HARNESS, { kind: 'builder', worktreePath: '/tmp/ws/.builders/spir-cx', towerPort: expect.any(Number) }, 'codex']);

        const worktreeMode = buildWorktreeLaunchScript('/tmp/ws/.builders/task-cx', '/opt/codex/bin/codex', null);
        everyLaunchCarries(worktreeMode, '/opt/codex/bin/codex');
        expect(worktreeMode).toContain(`export CODEV_CODEX_DECLARATIONS='abc'`);
        expect(reporterControl.resolves.at(-1)?.[2]).toBe('/opt/codex/bin/codex');

        // Without Codex's word, the script is exactly today's.
        reporterControl.codex = null;
        const today = buildWorktreeLaunchScript('/tmp/ws/.builders/task-cx', 'codex', null);
        expect(today).not.toContain('hooks.');
        expect(today).not.toContain('--no-daemon');
        expect(today).not.toContain('CODEV_CODEX_DECLARATIONS');
      } finally {
        reporterControl.codex = null;
        getBuilderHarnessMock.mockReturnValue(CLAUDE_HARNESS);
      }
    });

    it('worktree-mode script exports CODEV_BUILDER_WORKTREE too', () => {
      const script = buildWorktreeLaunchScript('/tmp/ws/.builders/task-x', 'claude', null);
      expect(script).toContain(`export CODEV_BUILDER_WORKTREE='/tmp/ws/.builders/task-x'`);
    });

    it('resume → entry command is the escaped scriptFragment, with no role injection', async () => {
      const resume = { sessionId: 'abc-1234-uuid', scriptFragment: "--resume 'abc-1234-uuid'" };
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'pir-1', '/tmp/worktree', 'claude',
        'PROMPT', 'ROLE', 'codev', resume,
      );

      const script = findScript();
      expect(script).toBeDefined();
      // Exact escaped fragment appended verbatim — not an unquoted or
      // comma-joined argv form. Bugfix #1267 gave the resume script a second,
      // fresh command, so this asserts on the *entry* launcher specifically:
      // the resumed conversation carries its own system prompt, so role
      // injection and the initial prompt stay off this path.
      expect(launcherBody(script!, 'entry')).toBe(`claude ${reporterFragment('/tmp/worktree')} --resume 'abc-1234-uuid'`);
      expect(script).not.toContain('--resume,');
      expect(script).toContain('while true');
      // Resume never rewrites the prompt file: `afx refresh` reads the spawn-time
      // `## Mode:` heading out of it, and it cannot be regenerated faithfully.
      const writeCalls = vi.mocked(writeFileSync).mock.calls;
      const promptCall = writeCalls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('.builder-prompt.txt'),
      );
      expect(promptCall).toBeUndefined();
    });

    // Bugfix #1267: the Enter-gated relaunch after a *clean* exit must start a
    // new conversation — resuming the one the user just deliberately ended is
    // the bug. The fresh command is the ordinary role-injected, prompt-carrying
    // invocation a non-resume spawn would have used.
    it('resume → clean-exit relaunch is fresh: role-injected, prompted, no --resume', async () => {
      const resume = { sessionId: 'abc-1234-uuid', scriptFragment: "--resume 'abc-1234-uuid'" };
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'pir-1b', '/tmp/worktree', 'claude',
        'PROMPT', 'ROLE', 'codev', resume,
      );

      // PIR #1233: the fresh relaunch is now the PINNED launcher — a new
      // conversation under a newly minted id. The #1267 invariant is intact:
      // no --resume on this path, role and prompt re-injected.
      const pinned = launcherBody(findScript()!, 'pinned');
      expect(pinned).toBeDefined();
      expect(pinned).not.toContain('--resume');
      expect(pinned).toContain('--append-system-prompt');
      expect(pinned).toContain('.builder-prompt.txt');
      expect(pinned).toContain('--session-id "$codev_session_id"');
      // …and the clean-exit branch re-mints and switches to it.
      expect(findScript()).toContain('codev_relaunch_fresh');
      expect(findScript()).toContain('codev_launch=codev_launch_pinned');
    });

    it('resume → the role file the fresh relaunch injects is (re)written', async () => {
      const resume = { sessionId: 'abc-1234-uuid', scriptFragment: "--resume 'abc-1234-uuid'" };
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'pir-1c', '/tmp/worktree', 'claude',
        'PROMPT', 'ROLE {PORT}', 'codev', resume,
      );

      const roleCall = vi.mocked(writeFileSync).mock.calls.find(
        call => typeof call[0] === 'string' && call[0].endsWith('.builder-role.md'),
      );
      expect(roleCall).toBeDefined();
      expect(roleCall![1]).toBe(`ROLE ${DEFAULT_TOWER_PORT}`);
    });

    // PIR #1233: a fresh Claude spawn now gets the session-aware loop — it
    // ENTERS on a pinned fresh invocation (never a resume), and the crash
    // branch resumes that pinned conversation instead of replaying the prompt.
    it('no resume → enters on a pinned fresh invocation, not a resume', async () => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'pir-1d', '/tmp/worktree', 'claude',
        'PROMPT', 'ROLE', 'codev',
      );

      const entry = launcherBody(findScript()!, 'entry');
      expect(entry).toBeDefined();
      expect(entry).toContain('--session-id "$codev_session_id"');
      expect(entry).toContain('.builder-prompt.txt');
      expect(entry).not.toContain('--resume');
    });

    it('no resume + role → entry is role-injected and never a resume; --resume exists only in the crash-resume launcher', async () => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        'pir-2', '/tmp/worktree', 'claude',
        'PROMPT', 'ROLE {PORT}', 'codev',
      );

      const script = findScript();
      expect(script).toBeDefined();
      const entry = launcherBody(script!, 'entry');
      expect(entry).toContain('--append-system-prompt');
      expect(entry).not.toContain('--resume');
      expect(launcherBody(script!, 'resume')).toContain('--resume "$codev_session_id"');
    });

    // Bugfix #1241: every generated variant must gate the relaunch on exit
    // code, not respawn blindly — this is the assertion that catches a new
    // launch-script code path being added without the deliberate-quit branch.
    it.each([
      ['resume', { sessionId: 'abc', scriptFragment: "--resume 'abc'" }, 'ROLE'],
      ['role', undefined, 'ROLE'],
      ['no role', undefined, null],
    ] as const)('%s → script does not auto-restart on exit 0', async (name, resume, role) => {
      await startBuilderSession(
        { workspaceRoot: '/tmp/ws' } as any,
        `b-${name}`, '/tmp/worktree', 'claude',
        'PROMPT', role, role ? 'codev' : null, resume,
      );

      const script = findScript()!;
      expect(script).toContain('status=$?');
      expect(script).toContain('if [ "$status" -eq 0 ]; then');
      expect(script).toContain('Press Enter to relaunch');
      expect(script).toContain('read -r || exit 0');
      // The crash path is untouched.
      expect(script).toContain('Restarting in 2 seconds');
    });
  });

  // =========================================================================
  // Collision Detection (unit-level)
  // =========================================================================

  describe('collision detection', () => {
    it('slugify produces filesystem-safe branch names', () => {
      const issueNumber = 42;
      const slug = slugify('Login fails with special chars!@#');
      const branchName = `builder/bugfix-${issueNumber}-${slug}`;
      expect(branchName).toMatch(/^builder\/bugfix-42-[a-z0-9-]+$/);
    });

    it('bugfix IDs match expected pattern', () => {
      const builderId = `bugfix-${42}`;
      expect(builderId).toBe('bugfix-42');
    });
  });

  // =========================================================================
  // checkDependencies
  // =========================================================================

  describe('checkDependencies', () => {
    it('succeeds when git is available', async () => {
      const { commandExists } = await import('../utils/shell.js');
      vi.mocked(commandExists).mockResolvedValueOnce(true);
      await expect(checkDependencies()).resolves.toBeUndefined();
    });

    it('fatals when git is not found', async () => {
      const { commandExists } = await import('../utils/shell.js');
      vi.mocked(commandExists).mockResolvedValueOnce(false);
      await expect(checkDependencies()).rejects.toThrow('git not found');
    });
  });

  // =========================================================================
  // createWorktree
  // =========================================================================

  describe('createWorktree', () => {
    const config = { workspaceRoot: '/projects/test' } as any;

    it('creates branch and worktree', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValue({ stdout: '', stderr: '' } as any);
      await expect(createWorktree(config, 'my-branch', '/tmp/wt')).resolves.toBeUndefined();
      expect(run).toHaveBeenCalledWith('git branch my-branch', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith('git worktree add "/tmp/wt" my-branch', { cwd: '/projects/test' });
    });

    it('continues if branch already exists', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockRejectedValueOnce(new Error('branch already exists'))
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any);
      await expect(createWorktree(config, 'my-branch', '/tmp/wt')).resolves.toBeUndefined();
    });

    it('fatals if worktree creation fails', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)
        .mockRejectedValueOnce(new Error('worktree add failed'));
      await expect(createWorktree(config, 'my-branch', '/tmp/wt')).rejects.toThrow('Failed to create worktree');
    });

    it('refreshes the personal config snapshot before post-spawn hooks', async () => {
      const { existsSync, copyFileSync, renameSync } = await import('node:fs');
      const { run, runStreaming } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValue({ stdout: '', stderr: '' } as any);
      vi.mocked(existsSync)
        .mockReturnValueOnce(false) // root .env
        .mockReturnValueOnce(false) // root .codev/config.json
        .mockReturnValueOnce(true); // root .codev/config.local.json
      const worktreeConfig = {
        symlinks: [],
        postSpawn: ['install-deps'],
        devCommand: null,
        devUrls: [],
      };
      getWorktreeConfigMock
        .mockReturnValueOnce(worktreeConfig)
        .mockReturnValueOnce(worktreeConfig);

      await createWorktree(config, 'my-branch', '/tmp/wt');

      expect(copyFileSync).toHaveBeenCalledWith(
        resolve('/projects/test', '.codev', 'config.local.json'),
        snapshotTemporary('/tmp/wt'),
      );
      expect(renameSync).toHaveBeenCalledWith(
        snapshotTemporary('/tmp/wt'),
        resolve('/tmp/wt', '.codev', 'config.local.json'),
      );
      expect(vi.mocked(renameSync).mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(runStreaming).mock.invocationCallOrder[0]);
    });
  });

  // =========================================================================
  // checkBugfixCollisions
  // =========================================================================

  describe('checkBugfixCollisions', () => {
    const baseIssue: GitHubIssue = {
      title: 'Test issue',
      body: 'body',
      state: 'OPEN',
      comments: [],
    };

    it('fatals when worktree already exists', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(true);
      await expect(
        checkBugfixCollisions(42, '/tmp/wt', baseIssue, false),
      ).rejects.toThrow('Worktree already exists');
    });

    it('fatals when recent "On it" comment exists and no --force', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      const issue: GitHubIssue = {
        ...baseIssue,
        comments: [{
          body: 'On it! Working on a fix.',
          createdAt: new Date().toISOString(),
          author: { login: 'builder-bot' },
        }],
      };
      await expect(
        checkBugfixCollisions(42, '/tmp/wt', issue, false),
      ).rejects.toThrow('On it');
    });

    it('warns but continues when "On it" comment exists with --force', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([]); // pr-search returns empty
      const issue: GitHubIssue = {
        ...baseIssue,
        comments: [{
          body: 'On it!',
          createdAt: new Date().toISOString(),
          author: { login: 'builder-bot' },
        }],
      };
      await expect(
        checkBugfixCollisions(42, '/tmp/wt', issue, true),
      ).resolves.toBeUndefined();
    });

    it('fatals when open PRs reference the issue and no --force', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([{ number: 99, headRefName: 'fix-42' }]);
      const { fatal } = await import('../utils/logger.js');
      await checkBugfixCollisions(42, '/tmp/wt', baseIssue, false);
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('open PR'));
      expect(executeForgeCommandMock).toHaveBeenCalledWith(
        'pr-search',
        expect.objectContaining({ CODEV_SEARCH_QUERY: expect.stringContaining('#42') }),
        expect.any(Object),
      );
    });

    it('ignores merged PRs referencing the issue (#1637)', async () => {
      // pr-search runs --state all (#759), so merged PRs come back too. The guard
      // must not count them as open, else it blocks spawns on already-resolved work.
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([
        { number: 4747, headRefName: 'fix-a', state: 'MERGED' },
        { number: 4766, headRefName: 'fix-b', state: 'CLOSED' },
      ]);
      const { fatal } = await import('../utils/logger.js');
      await expect(
        checkBugfixCollisions(4750, '/tmp/wt', baseIssue, false),
      ).resolves.toBeUndefined();
      expect(fatal).not.toHaveBeenCalled();
    });

    it('still fatals for an open PR referencing the issue (#1637)', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([{ number: 99, headRefName: 'fix-42', state: 'OPEN' }]);
      const { fatal } = await import('../utils/logger.js');
      await checkBugfixCollisions(42, '/tmp/wt', baseIssue, false);
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('open PR'));
    });

    it('counts only the open PRs when results mix open and merged (#1637)', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([
        { number: 10, headRefName: 'merged', state: 'MERGED' },
        { number: 11, headRefName: 'open', state: 'OPEN' },
      ]);
      const { fatal } = await import('../utils/logger.js');
      await checkBugfixCollisions(42, '/tmp/wt', baseIssue, false);
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('Found 1 open PR(s)'));
    });

    it('treats a missing state as open for stale pr-search overrides (#1637)', async () => {
      // A project-local pr-search.sh predating the state field returns no state;
      // the guard keeps the conservative pre-fix behavior rather than silently
      // dropping the collision check.
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([{ number: 99, headRefName: 'fix-42' }]);
      const { fatal } = await import('../utils/logger.js');
      await checkBugfixCollisions(42, '/tmp/wt', baseIssue, false);
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('open PR'));
    });

    it('treats a blank state as open (gitlab pr-search leaves it empty) (#1637)', async () => {
      // gitlab/pr-search.sh maps a missing glab state to "" via jq; the guard must
      // treat that the same as absent — conservatively counting it as open.
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([{ number: 99, headRefName: 'fix-42', state: '' }]);
      const { fatal } = await import('../utils/logger.js');
      await checkBugfixCollisions(42, '/tmp/wt', baseIssue, false);
      expect(fatal).toHaveBeenCalledWith(expect.stringContaining('open PR'));
    });

    it('warns when issue is already closed', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([]); // pr-search returns empty
      const { logger } = await import('../utils/logger.js');
      const closedIssue: GitHubIssue = { ...baseIssue, state: 'CLOSED' };
      await checkBugfixCollisions(42, '/tmp/wt', closedIssue, false);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('already closed'));
    });

    it('skips PR collision check when pr-search concept returns null', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce(null); // concept unavailable
      // Should not fatal — just skips the PR check
      await expect(
        checkBugfixCollisions(42, '/tmp/wt', baseIssue, false),
      ).resolves.toBeUndefined();
    });

    it('skips collision check gracefully when issue has no comments array', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      executeForgeCommandMock.mockResolvedValueOnce([]); // pr-search returns empty
      const noCommentsIssue = { title: 'Test', body: 'body', state: 'OPEN' } as GitHubIssue;
      await expect(
        checkBugfixCollisions(42, '/tmp/wt', noCommentsIssue, false),
      ).resolves.toBeUndefined();
    });
  });

  // =========================================================================
  // validateResumeWorktree
  // =========================================================================

  describe('validateResumeWorktree', () => {
    it('fatals when worktree does not exist', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync).mockReturnValueOnce(false);
      expect(() => validateResumeWorktree('/tmp/missing')).toThrow('worktree does not exist');
    });

    it('fatals when .git file is missing', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync)
        .mockReturnValueOnce(true)  // worktreePath exists
        .mockReturnValueOnce(false); // .git does not
      expect(() => validateResumeWorktree('/tmp/broken')).toThrow('not a valid git worktree');
    });

    it('succeeds when worktree is valid', async () => {
      const { existsSync } = await import('node:fs');
      vi.mocked(existsSync)
        .mockReturnValueOnce(true)  // worktreePath exists
        .mockReturnValueOnce(true); // .git exists
      expect(() => validateResumeWorktree('/tmp/good')).not.toThrow();
    });
  });

  // =========================================================================
  // initPorchInWorktree
  // =========================================================================

  describe('initPorchInWorktree', () => {
    it('runs porch init with sanitized inputs', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({ stdout: '', stderr: '' } as any);
      await initPorchInWorktree('/tmp/wt', 'spir', '0105', 'my-feature');
      expect(run).toHaveBeenCalledWith('porch init spir 0105 "my-feature"', { cwd: '/tmp/wt' });
    });

    it('sanitizes special characters from inputs', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({ stdout: '', stderr: '' } as any);
      await initPorchInWorktree('/tmp/wt', 'sp!r', '01;05', 'my feature & more');
      expect(run).toHaveBeenCalledWith(
        expect.stringMatching(/^porch init spr 0105 "my-feature---more"$/),
        { cwd: '/tmp/wt' },
      );
    });

    it('warns but does not fatal on failure', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockRejectedValueOnce(new Error('porch not found'));
      const { logger } = await import('../utils/logger.js');
      await expect(initPorchInWorktree('/tmp/wt', 'spir', '0105', 'feat')).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Failed to initialize porch'));
    });
  });

  // =========================================================================
  // validateBranchName (Spec 609)
  // =========================================================================

  describe('validateBranchName', () => {
    it('accepts valid branch names', () => {
      expect(() => validateBranchName('main')).not.toThrow();
      expect(() => validateBranchName('builder/bugfix-603-slug')).not.toThrow();
      expect(() => validateBranchName('feature/my-feature')).not.toThrow();
      expect(() => validateBranchName('release/v1.2.3')).not.toThrow();
      expect(() => validateBranchName('my_branch.name')).not.toThrow();
    });

    it('rejects empty branch name', () => {
      expect(() => validateBranchName('')).toThrow('--branch requires a branch name');
    });

    it('rejects branch names with shell metacharacters', () => {
      expect(() => validateBranchName('foo;rm -rf /')).toThrow('Invalid branch name');
      expect(() => validateBranchName('foo$(whoami)')).toThrow('Invalid branch name');
      expect(() => validateBranchName('foo`whoami`')).toThrow('Invalid branch name');
      expect(() => validateBranchName('foo & bar')).toThrow('Invalid branch name');
      expect(() => validateBranchName('foo | bar')).toThrow('Invalid branch name');
    });

    it('rejects branch names with spaces', () => {
      expect(() => validateBranchName('my branch')).toThrow('Invalid branch name');
    });
  });

  // =========================================================================
  // createWorktreeFromBranch (Spec 609)
  // =========================================================================

  describe('createWorktreeFromBranch', () => {
    const config = { workspaceRoot: '/projects/test' } as any;

    it('fetches, verifies remote branch, and creates worktree', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git fetch origin
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any) // git ls-remote
        .mockResolvedValueOnce({ stdout: 'worktree /projects/test\nbranch refs/heads/main\n', stderr: '' } as any) // git worktree list
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any);        // git worktree add
      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt')).resolves.toBeUndefined();
      expect(run).toHaveBeenCalledWith('git fetch "origin"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith('git ls-remote --heads "origin" "my-branch"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith(
        'git worktree add "/tmp/wt" -b "my-branch" "origin/my-branch"',
        { cwd: '/projects/test' },
      );
    });

    it('fatals when branch does not exist on remote', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)  // git fetch origin
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any); // git ls-remote (empty = not found)
      await expect(createWorktreeFromBranch(config, 'nonexistent', '/tmp/wt'))
        .rejects.toThrow("Branch 'nonexistent' does not exist on the remote");
    });

    it('fatals when branch is already checked out in another worktree', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)  // git fetch origin
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any) // git ls-remote
        .mockResolvedValueOnce({
          stdout: 'worktree /projects/test\nbranch refs/heads/main\n\nworktree /other/wt\nbranch refs/heads/my-branch\n',
          stderr: '',
        } as any); // git worktree list
      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt'))
        .rejects.toThrow("Branch 'my-branch' is already checked out at '/other/wt'");
    });

    it('falls back to using existing local branch when -b fails', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git fetch origin
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any) // git ls-remote
        .mockResolvedValueOnce({ stdout: 'worktree /projects/test\nbranch refs/heads/main\n', stderr: '' } as any) // git worktree list
        .mockRejectedValueOnce(new Error('branch already exists'))         // git worktree add -b (fails)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any);        // git worktree add (fallback)
      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt')).resolves.toBeUndefined();
      expect(run).toHaveBeenCalledWith(
        'git worktree add "/tmp/wt" "my-branch"',
        { cwd: '/projects/test' },
      );
    });

    it('rejects invalid branch names before any git operations', async () => {
      const { run } = await import('../utils/shell.js');
      await expect(createWorktreeFromBranch(config, 'foo;rm -rf /', '/tmp/wt'))
        .rejects.toThrow('Invalid branch name');
      expect(run).not.toHaveBeenCalled();
    });

    it('refreshes the personal config snapshot before post-spawn hooks', async () => {
      const { existsSync, copyFileSync, renameSync } = await import('node:fs');
      const { run, runStreaming } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any) // git fetch
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any)
        .mockResolvedValueOnce({ stdout: 'worktree /projects/test\nbranch refs/heads/main\n', stderr: '' } as any)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any); // git worktree add
      vi.mocked(existsSync)
        .mockReturnValueOnce(false) // root .env
        .mockReturnValueOnce(false) // root .codev/config.json
        .mockReturnValueOnce(true); // root .codev/config.local.json
      const worktreeConfig = {
        symlinks: [],
        postSpawn: ['install-deps'],
        devCommand: null,
        devUrls: [],
      };
      getWorktreeConfigMock
        .mockReturnValueOnce(worktreeConfig)
        .mockReturnValueOnce(worktreeConfig);

      await createWorktreeFromBranch(config, 'my-branch', '/tmp/wt');

      expect(copyFileSync).toHaveBeenCalledWith(
        resolve('/projects/test', '.codev', 'config.local.json'),
        snapshotTemporary('/tmp/wt'),
      );
      expect(renameSync).toHaveBeenCalledWith(
        snapshotTemporary('/tmp/wt'),
        resolve('/tmp/wt', '.codev', 'config.local.json'),
      );
      expect(vi.mocked(renameSync).mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(runStreaming).mock.invocationCallOrder[0]);
    });
  });

  // =========================================================================
  // validateRemoteName (Bugfix #615)
  // =========================================================================

  describe('validateRemoteName', () => {
    it('accepts valid remote names', () => {
      expect(() => validateRemoteName('origin')).not.toThrow();
      expect(() => validateRemoteName('upstream')).not.toThrow();
      expect(() => validateRemoteName('nharward')).not.toThrow();
      expect(() => validateRemoteName('my-fork')).not.toThrow();
    });

    it('rejects empty remote name', () => {
      expect(() => validateRemoteName('')).toThrow('--remote requires a remote name');
    });

    it('rejects remote names with shell metacharacters', () => {
      expect(() => validateRemoteName('foo;rm -rf /')).toThrow('Invalid remote name');
      expect(() => validateRemoteName('foo$(whoami)')).toThrow('Invalid remote name');
    });
  });

  // =========================================================================
  // detectForkRemote (Bugfix #615)
  // =========================================================================

  describe('detectForkRemote', () => {
    const config = { workspaceRoot: '/projects/test' } as any;

    it('returns fork owner and URL when a fork PR is found', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({
        stdout: JSON.stringify([{
          number: 604,
          headRepositoryOwner: { login: 'nharward' },
          headRepository: { name: 'codev' },
          isCrossRepository: true,
        }]),
        stderr: '',
      } as any);

      const result = await detectForkRemote(config, 'feature-branch');
      expect(result).toEqual({
        owner: 'nharward',
        url: 'https://github.com/nharward/codev.git',
      });
    });

    it('returns null when no PRs are found', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({ stdout: '[]', stderr: '' } as any);

      const result = await detectForkRemote(config, 'feature-branch');
      expect(result).toBeNull();
    });

    it('returns null when PRs exist but none are cross-repository', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({
        stdout: JSON.stringify([{
          number: 604,
          headRepositoryOwner: { login: 'owner' },
          headRepository: { name: 'codev' },
          isCrossRepository: false,
        }]),
        stderr: '',
      } as any);

      const result = await detectForkRemote(config, 'feature-branch');
      expect(result).toBeNull();
    });

    it('returns null when gh command fails', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockRejectedValueOnce(new Error('gh not found'));

      const result = await detectForkRemote(config, 'feature-branch');
      expect(result).toBeNull();
    });

    it('fatals when multiple fork PRs share the same branch name', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run).mockResolvedValueOnce({
        stdout: JSON.stringify([
          {
            number: 604,
            headRepositoryOwner: { login: 'nharward' },
            headRepository: { name: 'codev' },
            isCrossRepository: true,
          },
          {
            number: 610,
            headRepositoryOwner: { login: 'otherfork' },
            headRepository: { name: 'codev' },
            isCrossRepository: true,
          },
        ]),
        stderr: '',
      } as any);

      await expect(detectForkRemote(config, 'feature-branch'))
        .rejects.toThrow('Multiple fork PRs found');
    });
  });

  // =========================================================================
  // createWorktreeFromBranch with --remote and fork detection (Bugfix #615)
  // =========================================================================

  describe('createWorktreeFromBranch (fork support)', () => {
    const config = { workspaceRoot: '/projects/test' } as any;

    it('uses explicit --remote instead of origin', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git fetch "nharward"
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any) // git ls-remote nharward
        .mockResolvedValueOnce({ stdout: 'worktree /projects/test\nbranch refs/heads/main\n', stderr: '' } as any) // git worktree list
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any);        // git worktree add

      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt', { remote: 'nharward' }))
        .resolves.toBeUndefined();

      expect(run).toHaveBeenCalledWith('git fetch "nharward"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith('git ls-remote --heads "nharward" "my-branch"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith(
        'git worktree add "/tmp/wt" -b "my-branch" "nharward/my-branch"',
        { cwd: '/projects/test' },
      );
    });

    it('auto-detects fork when branch not found on origin', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git fetch "origin"
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git ls-remote origin (not found)
        // Fork detection: gh pr list
        .mockResolvedValueOnce({
          stdout: JSON.stringify([{
            number: 604,
            headRepositoryOwner: { login: 'nharward' },
            headRepository: { name: 'codev' },
            isCrossRepository: true,
          }]),
          stderr: '',
        } as any)
        // ensureRemote: git remote get-url fails (remote doesn't exist)
        .mockRejectedValueOnce(new Error('No such remote'))
        // ensureRemote: git remote add
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)
        // git fetch fork
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)
        // git ls-remote fork (found)
        .mockResolvedValueOnce({ stdout: 'abc123\trefs/heads/my-branch', stderr: '' } as any)
        // git worktree list
        .mockResolvedValueOnce({ stdout: 'worktree /projects/test\nbranch refs/heads/main\n', stderr: '' } as any)
        // git worktree add
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any);

      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt'))
        .resolves.toBeUndefined();

      // Verify fork remote was added and used
      expect(run).toHaveBeenCalledWith('git remote add "nharward" "https://github.com/nharward/codev.git"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith('git fetch "nharward" "my-branch"', { cwd: '/projects/test' });
      expect(run).toHaveBeenCalledWith(
        'git worktree add "/tmp/wt" -b "my-branch" "nharward/my-branch"',
        { cwd: '/projects/test' },
      );
    });

    it('fatals with helpful message when branch not found anywhere', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)  // git fetch origin
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)  // git ls-remote (not found)
        .mockResolvedValueOnce({ stdout: '[]', stderr: '' } as any); // gh pr list (no fork PRs)

      await expect(createWorktreeFromBranch(config, 'nonexistent', '/tmp/wt'))
        .rejects.toThrow('does not exist on the remote');
    });

    it('fatals with remote name in message when explicit --remote fails', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)  // git fetch nharward
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any); // git ls-remote (not found)

      await expect(createWorktreeFromBranch(config, 'nonexistent', '/tmp/wt', { remote: 'nharward' }))
        .rejects.toThrow("does not exist on remote 'nharward'");
    });

    it('fatals when existing remote has mismatched URL during fork detection', async () => {
      const { run } = await import('../utils/shell.js');
      vi.mocked(run)
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git fetch "origin"
        .mockResolvedValueOnce({ stdout: '', stderr: '' } as any)         // git ls-remote origin (not found)
        // Fork detection: gh pr list
        .mockResolvedValueOnce({
          stdout: JSON.stringify([{
            number: 604,
            headRepositoryOwner: { login: 'nharward' },
            headRepository: { name: 'codev' },
            isCrossRepository: true,
          }]),
          stderr: '',
        } as any)
        // ensureRemote: git remote get-url succeeds with WRONG URL
        .mockResolvedValueOnce({ stdout: 'https://github.com/other/repo.git', stderr: '' } as any);

      await expect(createWorktreeFromBranch(config, 'my-branch', '/tmp/wt'))
        .rejects.toThrow("Remote 'nharward' already exists but points to");
    });

    it('rejects invalid remote names', () => {
      expect(() => validateRemoteName('foo;rm -rf /')).toThrow('Invalid remote name');
    });
  });

  // =========================================================================
  // symlinkConfigFiles (Spec 609 — extracted helper)
  // =========================================================================

  describe('symlinkConfigFiles', () => {
    const config = { workspaceRoot: '/projects/test' } as any;
    pinPosixHost();

    it('symlinks .env and .codev/config.json when they exist at root', async () => {
      const { existsSync, symlinkSync, mkdirSync } = await import('node:fs');
      vi.mocked(existsSync)
        .mockReturnValueOnce(true)   // .env exists at root
        .mockReturnValueOnce(false)  // .env not in worktree
        .mockReturnValueOnce(true)   // .codev/config.json exists at root
        .mockReturnValueOnce(false)  // .codev/ dir not in worktree
        .mockReturnValueOnce(false); // .codev/config.json not in worktree
      symlinkConfigFiles(config, '/tmp/wt');
      expect(symlinkSync).toHaveBeenCalledTimes(2);
      expect(mkdirSync).toHaveBeenCalled();
    });

    it('skips symlink when file already exists in worktree', async () => {
      const { existsSync, symlinkSync } = await import('node:fs');
      vi.mocked(existsSync)
        .mockReturnValueOnce(true)  // .env exists at root
        .mockReturnValueOnce(true)  // .env already in worktree
        .mockReturnValueOnce(true)  // .codev/config.json exists at root
        .mockReturnValueOnce(true)  // .codev/ dir exists in worktree
        .mockReturnValueOnce(true); // .codev/config.json already in worktree
      symlinkConfigFiles(config, '/tmp/wt');
      expect(symlinkSync).not.toHaveBeenCalled();
    });

    it('does not run glob expansion when worktree.symlinks is unset', async () => {
      const { symlinkSync } = await import('node:fs');
      // Default mock returns symlinks: [] — should never invoke globSync
      symlinkConfigFiles(config, '/tmp/wt');
      expect(globSyncMock).not.toHaveBeenCalled();
      // Only the hardcoded .env / .codev/config.json paths are eligible to symlink
      // (which our existsSync mock defaults to false → 0 calls expected here)
      expect(symlinkSync).not.toHaveBeenCalled();
    });

    it('symlinks glob-matched files when worktree.symlinks is configured', async () => {
      const { existsSync, symlinkSync, mkdirSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.env.local', 'packages/*/.env'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      // Hardcoded section (.env / .codev/config.json) — both absent
      vi.mocked(existsSync)
        .mockReturnValueOnce(false)  // root .env
        .mockReturnValueOnce(false); // root .codev/config.json
      // Glob expansion produces three matches across two patterns
      globSyncMock
        .mockReturnValueOnce(['.env.local'])
        .mockReturnValueOnce(['packages/web/.env', 'packages/api/.env']);
      // Each match: existsSync(target) → false (clear path to symlink)
      vi.mocked(existsSync)
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(false);

      symlinkConfigFiles(config, '/tmp/wt');

      expect(globSyncMock).toHaveBeenCalledTimes(2);
      expect(symlinkSync).toHaveBeenCalledTimes(3);
      expect(symlinkSync).toHaveBeenCalledWith(resolve('/projects/test', '.env.local'), resolve('/tmp/wt', '.env.local'));
      expect(symlinkSync).toHaveBeenCalledWith(
        resolve('/projects/test', 'packages/web/.env'), resolve('/tmp/wt', 'packages/web/.env'),
      );
      expect(symlinkSync).toHaveBeenCalledWith(
        resolve('/projects/test', 'packages/api/.env'), resolve('/tmp/wt', 'packages/api/.env'),
      );
      // mkdirSync called for the nested dirs (packages/web, packages/api)
      expect(mkdirSync).toHaveBeenCalled();
    });

    it('skips glob match when target already exists in worktree', async () => {
      const { existsSync, symlinkSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.env.local'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      // Hardcoded section: both absent so no calls there
      vi.mocked(existsSync)
        .mockReturnValueOnce(false)  // root .env
        .mockReturnValueOnce(false); // root .codev/config.json
      globSyncMock.mockReturnValueOnce(['.env.local']);
      // Target already exists in worktree → skip
      vi.mocked(existsSync).mockReturnValueOnce(true);

      symlinkConfigFiles(config, '/tmp/wt');

      expect(symlinkSync).not.toHaveBeenCalled();
    });

    // -- Directory entries (trailing-slash opt-in, Issue #805) ----------------

    it('symlinks a trailing-slash directory entry whole, with the dir type', async () => {
      const { existsSync, symlinkSync, statSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.local-user-data/'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      vi.mocked(existsSync)
        .mockReturnValueOnce(false)  // root .env
        .mockReturnValueOnce(false)  // root .codev/config.json
        .mockReturnValueOnce(false)  // pathOccupied(target): existsSync
        .mockReturnValueOnce(true);  // existsSync(srcAbs): source dir present
      vi.mocked(statSync).mockReturnValueOnce({ isDirectory: () => true } as any);

      symlinkConfigFiles(config, '/tmp/wt');

      // Directory entries are literal — never globbed.
      expect(globSyncMock).not.toHaveBeenCalled();
      expect(symlinkSync).toHaveBeenCalledTimes(1);
      expect(symlinkSync).toHaveBeenCalledWith(
        resolve('/projects/test', '.local-user-data'),
        resolve('/tmp/wt', '.local-user-data'),
        'dir',
      );
    });

    it('creates a dangling link when the source directory is absent', async () => {
      const { symlinkSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.local-user-data/'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      // Default mocks: existsSync → false everywhere (incl. srcAbs), lstatSync throws.
      symlinkConfigFiles(config, '/tmp/wt');

      // Link still created (no throw); no 'dir' type since the source isn't a dir.
      expect(symlinkSync).toHaveBeenCalledTimes(1);
      expect(symlinkSync).toHaveBeenCalledWith(
        resolve('/projects/test', '.local-user-data'),
        resolve('/tmp/wt', '.local-user-data'),
        undefined,
      );
    });

    it('skips a directory entry when the target dir already exists', async () => {
      const { existsSync, symlinkSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.local-user-data/'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      vi.mocked(existsSync)
        .mockReturnValueOnce(false)  // root .env
        .mockReturnValueOnce(false)  // root .codev/config.json
        .mockReturnValueOnce(true);  // pathOccupied(target): existsSync → true
      symlinkConfigFiles(config, '/tmp/wt');

      expect(symlinkSync).not.toHaveBeenCalled();
    });

    it('skips a directory entry when a dangling link already occupies the target', async () => {
      const { lstatSync, symlinkSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['.local-user-data/'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      // existsSync(target) → false (default), but lstatSync(target) succeeds:
      // the link file is present though its target is absent (dangling).
      vi.mocked(lstatSync).mockReturnValueOnce({} as any);
      symlinkConfigFiles(config, '/tmp/wt');

      // No EEXIST — re-run is idempotent.
      expect(symlinkSync).not.toHaveBeenCalled();
    });

    it('still skips a directory matched by a non-slash entry (footgun guard)', async () => {
      const { symlinkSync } = await import('node:fs');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['apps/auth'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      // nodir:true filtered the directory out → no matches.
      globSyncMock.mockReturnValueOnce([]);
      symlinkConfigFiles(config, '/tmp/wt');

      expect(globSyncMock).toHaveBeenCalledWith(
        'apps/auth',
        expect.objectContaining({ nodir: true }),
      );
      expect(symlinkSync).not.toHaveBeenCalled();
    });

    it('warns and skips a trailing-slash entry containing glob metacharacters', async () => {
      const { symlinkSync } = await import('node:fs');
      const { logger } = await import('../utils/logger.js');
      getWorktreeConfigMock.mockReturnValueOnce({
        symlinks: ['packages/*/data/'],
        postSpawn: [],
        devCommand: null,
        devUrls: [],
      });
      symlinkConfigFiles(config, '/tmp/wt');

      expect(symlinkSync).not.toHaveBeenCalled();
      expect(globSyncMock).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
    });

  });

  describe('syncLocalConfigSnapshot', () => {
    const config = { workspaceRoot: '/projects/test' } as any;

    it('does nothing when the main personal config is absent', async () => {
      const { copyFileSync, renameSync } = await import('node:fs');

      expect(syncLocalConfigSnapshot(config, '/tmp/wt')).toBe(false);
      expect(copyFileSync).not.toHaveBeenCalled();
      expect(renameSync).not.toHaveBeenCalled();
    });
  });

  describe('runPostSpawnHooks', () => {
    it('is a no-op when commands array is empty', async () => {
      const { runStreaming } = await import('../utils/shell.js');
      await runPostSpawnHooks('/tmp/wt', []);
      expect(runStreaming).not.toHaveBeenCalled();
    });

    it('runs each command sequentially with cwd = worktreePath', async () => {
      const { runStreaming } = await import('../utils/shell.js');
      await runPostSpawnHooks('/tmp/wt', ['cmd1', 'cmd2', 'cmd3']);
      expect(runStreaming).toHaveBeenCalledTimes(3);
      expect(runStreaming).toHaveBeenNthCalledWith(1, 'cmd1', { cwd: '/tmp/wt' });
      expect(runStreaming).toHaveBeenNthCalledWith(2, 'cmd2', { cwd: '/tmp/wt' });
      expect(runStreaming).toHaveBeenNthCalledWith(3, 'cmd3', { cwd: '/tmp/wt' });
    });

    it('aborts on non-zero exit and does not run subsequent commands', async () => {
      const { runStreaming } = await import('../utils/shell.js');
      vi.mocked(runStreaming)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('Command failed: bad-cmd (exit 7)'));

      await expect(
        runPostSpawnHooks('/tmp/wt', ['good-cmd', 'bad-cmd', 'never-run-cmd']),
      ).rejects.toThrow(/Command failed: bad-cmd/);

      expect(runStreaming).toHaveBeenCalledTimes(2);
      expect(runStreaming).not.toHaveBeenCalledWith('never-run-cmd', expect.anything());
    });
  });
});
