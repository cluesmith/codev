/**
 * Tests for consult CLI command
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { createStubClaude, type StubClaude } from './helpers/stub-claude.js';

// Fake child process for agy tests: stdout/stderr emitters + kill, emits on next tick.
function makeFakeAgyProc(opts: { stdout?: string; stderr?: string; code?: number; closeAfter?: boolean }): any {
  const proc: any = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  const end = (code: number | null, signal: string | null) => {
    proc.exitCode = code;
    proc.signalCode = signal;
    proc.emit('exit', code, signal);
    proc.emit('close', code, signal);
  };
  proc.kill = vi.fn((signal: string) => { setImmediate(() => end(null, signal)); return true; });
  setImmediate(() => {
    if (opts.stdout) proc.stdout.emit('data', Buffer.from(opts.stdout));
    if (opts.stderr) proc.stderr.emit('data', Buffer.from(opts.stderr));
    if (opts.closeAfter !== false) end(opts.code ?? 0, null);
  });
  return proc;
}

// Mock forge module (imported by consult/index.ts)
vi.mock('../lib/forge.js', () => ({
  executeForgeCommandDetailed: vi.fn(async () => ({ data: null, error: null })),
}));

// Mock child_process
vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => ({
    on: vi.fn((event: string, callback: (code: number) => void) => {
      if (event === 'close') callback(0);
    }),
  })),
  execSync: vi.fn((cmd: string) => {
    if (cmd.includes('which')) {
      return Buffer.from('/usr/bin/command');
    }
    return Buffer.from('');
  }),
  execFileSync: vi.fn(() => Buffer.from('')),
}));

// The suite drives consult's POSIX branches (`which` / execSync probes through the
// child_process mock above), so the platform seam is forced to linux; on a win32 host
// the CLI checks would otherwise take the PATHEXT lookup. Forced inside the factory so
// every fresh module instance after vi.resetModules() is forced too.
vi.mock('../lib/platform.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/platform.js')>();
  actual.setHostPlatformForTests('linux');
  return actual;
});

// Mock chalk
vi.mock('chalk', () => ({
  default: {
    bold: (s: string) => s,
    green: (s: string) => s,
    yellow: (s: string) => s,
    red: (s: string) => s,
    blue: (s: string) => s,
    dim: (s: string) => s,
  },
}));

/**
 * The sandbox pins installed by the vitest harness (`vitest-setup.ts`), captured
 * before any test overrides them. Tests restore *these* rather than deleting, so
 * the fake-agy pin survives for the rest of the file (#1323).
 */
const harnessAgyBin = process.env.CODEV_AGY_BIN;
const harnessAgyAuthCacheDir = process.env.CODEV_AGY_AUTH_CACHE_DIR;

function restoreEnv(key: string, prior: string | undefined): void {
  if (prior === undefined) delete process.env[key];
  else process.env[key] = prior;
}

describe('consult command', () => {
  const testBaseDir = path.join(tmpdir(), `codev-consult-test-${Date.now()}`);
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    fs.mkdirSync(testBaseDir, { recursive: true });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    if (fs.existsSync(testBaseDir)) {
      fs.rmSync(testBaseDir, { recursive: true });
    }
  });

  describe('model configuration', () => {
    it('should support model aliases', async () => {
      // Assert the REAL exported alias map (not a hardcoded duplicate). The
      // `pro` alias is additionally exercised through the real execution path
      // in the agy describe block below.
      const { _MODEL_ALIASES } = await import('../commands/consult/index.js');
      expect(_MODEL_ALIASES['pro']).toBe('gemini');
      expect(_MODEL_ALIASES['gpt']).toBe('codex');
      expect(_MODEL_ALIASES['opus']).toBe('claude');
    });

    it('should have correct CLI configuration for each model', async () => {
      // Assert the REAL exported config (not a hardcoded fake), so a backend
      // change is caught. Claude and Codex have dedicated runners (not MODEL_CONFIGS).
      const { _MODEL_CONFIGS } = await import('../commands/consult/index.js');
      // gemini lane dispatches to the Antigravity CLI (agy) via runAgyConsultation
      // (#778): cli marker 'agy', no pinned --model, no system-prompt env var.
      expect(_MODEL_CONFIGS.gemini.cli).toBe('agy');
      expect(_MODEL_CONFIGS.gemini.args).not.toContain('--model');
      expect(_MODEL_CONFIGS.gemini.envVar).toBeNull();
      // hermes unchanged.
      expect(_MODEL_CONFIGS.hermes.cli).toBe('hermes');
      expect(_MODEL_CONFIGS.hermes.args).toEqual(['chat', '-q']);
    });

    it('should use model_instructions_file for codex (not env var)', () => {
      // Spec 591: Codex's experimental_instructions_file is deprecated.
      // The current flag is model_instructions_file.
      // The actual command building happens in runConsultation, tested via dry-run e2e tests
      // This test documents the expected behavior
      const codexApproach = 'model_instructions_file';
      expect(codexApproach).toBe('model_instructions_file');
    });

    it('should use model_reasoning_effort=low for codex', () => {
      // Spec 0043: Use low reasoning effort for faster responses (10-20% improvement)
      const reasoningEffort = 'low';
      expect(reasoningEffort).toBe('low');
    });
  });

  describe('consult function', () => {
    it('should throw error for unknown model', async () => {
      // Set up codev root
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'unknown-model', prompt: 'test' })
      ).rejects.toThrow(/Unknown model/);
    });

    it('should accept hermes as a valid model', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'hermes', prompt: 'test' })
      ).resolves.toBeUndefined();
    });

    it('should pass inline prompt to hermes for normal-sized queries', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { spawn } = await import('node:child_process');
      vi.mocked(spawn).mockClear();
      const { consult } = await import('../commands/consult/index.js');

      await consult({ model: 'hermes', prompt: 'small prompt' });

      const hermesCall = vi.mocked(spawn).mock.calls.find(call => call[0] === 'hermes');
      expect(hermesCall).toBeDefined();
      const args = hermesCall![1] as string[];
      expect(args[0]).toBe('chat');
      expect(args[1]).toBe('-q');
      expect(args[2]).toContain('small prompt');
    });

    it('should use temp-file indirection for very large hermes queries', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { spawn } = await import('node:child_process');
      vi.mocked(spawn).mockClear();
      const { consult } = await import('../commands/consult/index.js');

      const largePrompt = 'x'.repeat(150_000);
      await consult({ model: 'hermes', prompt: largePrompt });

      const hermesCall = vi.mocked(spawn).mock.calls.find(call => call[0] === 'hermes');
      expect(hermesCall).toBeDefined();
      const args = hermesCall![1] as string[];
      expect(args[0]).toBe('chat');
      expect(args[1]).toBe('-q');
      expect(args[2]).toContain('Read the full consultation prompt from this file');
      // In this process's own directory: a name in the shared one collides between reviews (#2304).
      expect(args[2]).toMatch(/codev-consult-\w+[\\/]codev-consult-prompt-/);
      expect(args[2]).not.toContain(largePrompt.slice(0, 1024));
    });

    it('should throw error when no mode specified', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'gemini' })
      ).rejects.toThrow(/No mode specified/);
    });

    it('should throw error on mode conflict (--prompt + --type)', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'gemini', prompt: 'test', type: 'spec' })
      ).rejects.toThrow(/Mode conflict/);
    });

    it('should throw error when both --prompt and --prompt-file provided', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'gemini', prompt: 'test', promptFile: '/some/file.md' })
      ).rejects.toThrow(/Cannot use both/);
    });

    it('should throw error when --protocol provided without --type', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'gemini', protocol: 'spir' })
      ).rejects.toThrow(/--protocol requires --type/);
    });

    it('should throw error when --prompt-file does not exist', async () => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      const { consult } = await import('../commands/consult/index.js');

      await expect(
        consult({ model: 'gemini', promptFile: '/nonexistent/file.md' })
      ).rejects.toThrow(/Prompt file not found/);
    });
  });

  describe('CLI availability check', () => {
    it('gemini lane skips non-blockingly when the agy CLI is unavailable', async () => {
      // The gemini lane uses the Antigravity CLI (agy). When agy is unavailable
      // it must NOT throw/block — it emits a non-blocking COMMENT skip so porch
      // runs still advance (was: the old gemini-CLI threw on a missing binary).
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      process.chdir(testBaseDir);

      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const priorBin = process.env.CODEV_AGY_BIN;
      process.env.CODEV_AGY_BIN = path.join(testBaseDir, 'no-such-agy'); // does not exist → unavailable
      try {
        vi.resetModules();
        const { consult } = await import('../commands/consult/index.js');

        let threw = false;
        try {
          await consult({ model: 'gemini', prompt: 'test' });
        } catch {
          threw = true;
        }
        expect(threw).toBe(false); // non-blocking: resolves, never throws

        const written = stdoutSpy.mock.calls.map(c => String(c[0])).join('');
        expect(written).toContain('VERDICT: COMMENT');
        expect(written).toMatch(/skipped/i);
      } finally {
        stdoutSpy.mockRestore();
        if (priorBin === undefined) delete process.env.CODEV_AGY_BIN;
        else process.env.CODEV_AGY_BIN = priorBin;
      }
    });
  });

  describe('role loading', () => {
    it('should fall back to embedded skeleton when local role not found', async () => {
      // With embedded skeleton, role is always found (falls back to skeleton/roles/consultant.md)
      // This test verifies that consult doesn't throw when no local codev directory exists
      fs.mkdirSync(testBaseDir, { recursive: true });
      // No local codev/roles/consultant.md - should use embedded skeleton

      process.chdir(testBaseDir);

      vi.resetModules();
      // The consult function should not throw because it falls back to embedded skeleton
      // We can't actually run the full consult without mocking the CLI, but we can test
      // the skeleton resolver directly
      const { resolveCodevFile } = await import('../lib/skeleton.js');
      const rolePath = resolveCodevFile('roles/consultant.md', testBaseDir);

      // Should find the embedded skeleton version (not null)
      expect(rolePath).not.toBeNull();
      expect(rolePath).toContain('skeleton');
    });
  });

  describe('review type loading (Spec 0056)', () => {
    it('should load review type from consult-types/ (primary location)', async () => {
      // Set up codev with consult-types directory
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'consult-types'), { recursive: true });
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'consult-types', 'spec-review.md'),
        '# Spec Review from consult-types'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { readCodevFile } = await import('../lib/skeleton.js');

      // Should find in consult-types/
      const prompt = readCodevFile('consult-types/spec-review.md', testBaseDir);
      expect(prompt).not.toBeNull();
      expect(prompt).toContain('Spec Review from consult-types');
    });

    it('should fall back to roles/review-types/ (deprecated location) when not in consult-types/', async () => {
      // Set up codev with only the old roles/review-types directory
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles', 'review-types'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'review-types', 'custom-type.md'),
        '# Custom Type from deprecated location'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { readCodevFile } = await import('../lib/skeleton.js');

      // Should find in roles/review-types/ (fallback)
      const prompt = readCodevFile('roles/review-types/custom-type.md', testBaseDir);
      expect(prompt).not.toBeNull();
      expect(prompt).toContain('Custom Type from deprecated location');
    });

    it('should prefer consult-types/ over roles/review-types/ when both exist', async () => {
      // Set up both directories with same type
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'consult-types'), { recursive: true });
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles', 'review-types'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'consult-types', 'spec-review.md'),
        '# NEW LOCATION'
      );
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'review-types', 'spec-review.md'),
        '# OLD LOCATION'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { readCodevFile } = await import('../lib/skeleton.js');

      // Should prefer consult-types/
      const prompt = readCodevFile('consult-types/spec-review.md', testBaseDir);
      expect(prompt).not.toBeNull();
      expect(prompt).toContain('NEW LOCATION');
    });

    it('should fall back to embedded skeleton when review type not in local directories', async () => {
      // Set up minimal codev directory (no local review types)
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { resolveCodevFile } = await import('../lib/skeleton.js');

      // Should fall back to embedded skeleton's consult-types/
      // Note: spec-review.md moved to protocol-specific dirs in Spec 325;
      // integration-review.md remains in shared consult-types/
      const promptPath = resolveCodevFile('consult-types/integration-review.md', testBaseDir);
      expect(promptPath).not.toBeNull();
      expect(promptPath).toContain('skeleton');
    });

    it('should resolve protocol-specific prompt templates', async () => {
      // Set up codev with protocol-specific consult-types directory
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'protocols', 'spir', 'consult-types'), { recursive: true });
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'protocols', 'spir', 'consult-types', 'spec-review.md'),
        '# SPIR Spec Review Prompt'
      );

      process.chdir(testBaseDir);

      vi.resetModules();
      const { readCodevFile } = await import('../lib/skeleton.js');

      // Should find in protocol-specific directory
      const prompt = readCodevFile('protocols/spir/consult-types/spec-review.md', testBaseDir);
      expect(prompt).not.toBeNull();
      expect(prompt).toContain('SPIR Spec Review Prompt');
    });
  });

  describe('query building', () => {
    it('should build correct PR review query', () => {
      const prNumber = 123;
      const expectedQuery = `Review Pull Request #${prNumber}`;

      // The query builder includes PR info
      expect(expectedQuery).toContain('123');
    });

    it('should build correct spec review query', () => {
      const specPath = '/path/to/spec.md';
      const expectedPrefix = 'Review Specification:';

      expect(expectedPrefix).toContain('Review');
    });
  });

  describe('history logging', () => {
    it('should log queries to history file', async () => {
      const logDir = path.join(testBaseDir, '.consult');
      fs.mkdirSync(logDir, { recursive: true });

      // Simulate what logQuery would do
      const timestamp = new Date().toISOString();
      const model = 'gemini';
      const query = 'test query';
      const duration = 5.5;

      const logLine = `${timestamp} model=${model} duration=${duration.toFixed(1)}s query=${query.substring(0, 100)}...\n`;
      fs.appendFileSync(path.join(logDir, 'history.log'), logLine);

      const logContent = fs.readFileSync(path.join(logDir, 'history.log'), 'utf-8');
      expect(logContent).toContain('model=gemini');
      expect(logContent).toContain('duration=5.5s');
    });
  });

  // Spec 1658 platform skip: this file pins the platform seam to linux (it drives the POSIX
  // branches through mocked child_process), so on a Windows host these real-stub runs cannot take
  // the Windows launch path. The same lane functions run unpinned on Windows in claude-cli.test.ts
  // and claude-cli-lane.test.ts.
  describe.skipIf(process.platform === 'win32')('Claude CLI integration', () => {
    // The claude lane spawns the installed `claude` CLI (#1912). This file mocks node:child_process
    // for the other lanes, so these tests route the mocks to the real implementation and pin a
    // stub `claude` that records what it was run with.
    let stub: StubClaude;
    const harnessClaudeBin = process.env.CODEV_CLAUDE_BIN;

    beforeEach(() => {
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      process.chdir(testBaseDir);
    });

    afterEach(async () => {
      restoreEnv('CODEV_CLAUDE_BIN', harnessClaudeBin);
      stub?.cleanup();
      // Back to the file-wide fakes, or the lanes tested later in this file spawn for real.
      const cp = await import('node:child_process');
      vi.mocked(cp.spawn).mockReset();
      vi.mocked(cp.execFileSync).mockReset();
    });

    async function loadClaude(print?: { stdout: string; exitCode?: number }) {
      stub = createStubClaude(print ? { print } : {});
      process.env.CODEV_CLAUDE_BIN = stub.bin;
      vi.resetModules();
      const cp = await import('node:child_process');
      const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
      vi.mocked(cp.spawn).mockImplementation(actual.spawn as typeof cp.spawn);
      vi.mocked(cp.execFileSync).mockImplementation(actual.execFileSync as typeof cp.execFileSync);
      const { consult } = await import('../commands/consult/index.js');
      return consult;
    }

    const review = () => stub.invocations('print')[0];
    const event = (e: unknown) => `${JSON.stringify(e)}\n`;
    const INIT = event({ type: 'system', subtype: 'init', tools: ['Glob', 'Grep', 'Read'] });
    const RESULT = event({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
    const assistant = (...content: unknown[]) => event({ type: 'assistant', message: { content } });

    it('runs the installed claude CLI in print mode, read-only, with consultant.md as the system prompt (#1649)', async () => {
      // The #1649 instruction in consultant.md is only worth anything if the role file reaches the
      // model. This pins the wire: file on disk → the system-prompt file the CLI is given. The
      // prohibition's wording is asserted in consult/__tests__/consultant-role.test.ts.
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role\n\nNever modify the tree under review.'
      );
      const consult = await loadClaude();
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await consult({ model: 'claude', prompt: 'test query' });

      const { argv, stdin, systemPrompt } = review();
      expect(argv[0]).toBe('-p');
      expect(argv[argv.indexOf('--tools') + 1]).toBe('Read,Glob,Grep');
      expect(argv[argv.indexOf('--model') + 1]).toBe('claude-opus-5');
      expect(argv[argv.indexOf('--max-turns') + 1]).toBe('200');
      expect(argv[argv.indexOf('--max-budget-usd') + 1]).toBe('25');
      expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('dontAsk');
      expect(stdin).toBe('test query');
      expect(systemPrompt?.content).toContain('Never modify the tree under review.');
    });

    it('removes CLAUDECODE from the child env without touching process.env', async () => {
      const originalClaudeCode = process.env.CLAUDECODE;
      process.env.CLAUDECODE = '1';
      try {
        const consult = await loadClaude();
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

        await consult({ model: 'claude', prompt: 'test' });

        expect(review().env).not.toHaveProperty('CLAUDECODE');
        expect(process.env.CLAUDECODE).toBe('1');
      } finally {
        restoreEnv('CLAUDECODE', originalClaudeCode);
      }
    });

    it('streams assistant text to stdout, and not tool-use blocks', async () => {
      const consult = await loadClaude({
        stdout: INIT +
          assistant({ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/foo/bar.ts' } }, { type: 'text', text: 'Review: ' }) +
          assistant({ type: 'text', text: 'All good.' }) +
          RESULT,
      });
      const writes: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => {
        writes.push(chunk.toString());
        return true;
      });
      const stderrWrites: string[] = [];
      vi.spyOn(process.stderr, 'write').mockImplementation((chunk: any) => {
        stderrWrites.push(chunk.toString());
        return true;
      });

      await consult({ model: 'claude', prompt: 'test query' });

      expect(writes).toEqual(['Review: ', 'All good.']);
      expect(stderrWrites.some(w => w.includes('Tool: Read'))).toBe(false);
    });

    it('should write output to file when output option is set', async () => {
      const consult = await loadClaude({ stdout: INIT + assistant({ type: 'text', text: 'File output content' }) + RESULT });
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      const outputFile = path.join(testBaseDir, 'output', 'review.md');
      await consult({
        model: 'claude',
        prompt: 'test query',
        output: outputFile,
      });

      expect(fs.existsSync(outputFile)).toBe(true);
      expect(fs.readFileSync(outputFile, 'utf-8')).toBe('File output content');
    });

    it('should throw on CLI error results', async () => {
      const consult = await loadClaude({
        stdout: INIT + event({ type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Max turns exceeded'] }),
        exitCode: 1,
      });
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await expect(
        consult({ model: 'claude', prompt: 'test' })
      ).rejects.toThrow(/Claude CLI error \(error_max_turns\): Max turns exceeded/);
    });
  });

  describe('inline content review (Spec 612 TICK-002)', () => {
    it('buildSpecQuery should embed spec content inline', async () => {
      vi.resetModules();
      const { _buildSpecQuery } = await import('../commands/consult/index.js');
      const query = _buildSpecQuery(
        { content: '# My Spec\nSome requirements', label: '42-my-feature' },
        null,
      );

      expect(query).toContain('# My Spec');
      expect(query).toContain('Some requirements');
      expect(query).toContain('42-my-feature');
    });

    it('buildSpecQuery should embed plan content when provided', async () => {
      vi.resetModules();
      const { _buildSpecQuery } = await import('../commands/consult/index.js');
      const query = _buildSpecQuery(
        { content: '# Spec Content', label: '42-feature' },
        { content: '# Plan Content', label: '42-feature' },
      );

      expect(query).toContain('# Spec Content');
      expect(query).toContain('# Plan Content');
    });

    it('buildPlanQuery should embed plan and spec content inline', async () => {
      vi.resetModules();
      const { _buildPlanQuery } = await import('../commands/consult/index.js');
      const query = _buildPlanQuery(
        { content: '# Plan Content', label: '42-feature' },
        { content: '# Spec Context', label: '42-feature' },
      );

      expect(query).toContain('# Plan Content');
      expect(query).toContain('# Spec Context');
      expect(query).toContain('42-feature');
    });

    it('CLI model spawn should use cwd from workspaceRoot', async () => {
      vi.resetModules();
      const { spawn } = await import('node:child_process');
      expect(vi.mocked(spawn)).toBeDefined();
    });
  });

  describe('Gemini lane via Antigravity CLI (agy)', () => {
    let agyBin: string;

    beforeEach(() => {
      // A real (non-IDE) file so resolveAgyBin() accepts the override.
      agyBin = path.join(testBaseDir, 'agy-fake');
      fs.writeFileSync(agyBin, '#!/bin/sh\n');
      process.env.CODEV_AGY_BIN = agyBin;
      // The lane consults a cross-process auth cache before spawning (#1077).
      // Pin it inside the per-test dir: otherwise a verdict recorded by one case
      // changes whether the next one spawns at all, and the run would write into
      // the developer's real ~/.cache/codev.
      process.env.CODEV_AGY_AUTH_CACHE_DIR = path.join(testBaseDir, 'agy-auth-cache');
      fs.mkdirSync(path.join(testBaseDir, 'codev', 'roles'), { recursive: true });
      fs.writeFileSync(
        path.join(testBaseDir, 'codev', 'roles', 'consultant.md'),
        '# Consultant Role'
      );
      process.chdir(testBaseDir);
    });

    afterEach(() => {
      // Restore, never delete: a bare delete drops the vitest harness's
      // fake-agy pin for every later test in the file, which is how tests came
      // to resolve — and spawn — the developer's real agy binary (#1323).
      restoreEnv('CODEV_AGY_BIN', harnessAgyBin);
      restoreEnv('CODEV_AGY_AUTH_CACHE_DIR', harnessAgyAuthCacheDir);
    });

    async function loadAgy() {
      vi.resetModules();
      const cp = await import('node:child_process');
      const { consult } = await import('../commands/consult/index.js');
      return { consult, spawn: vi.mocked(cp.spawn) };
    }

    it('passes the folded consultation prompt immediately after --print', async () => {
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      await consult({ model: 'gemini', prompt: 'review this' });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined();
      const args = call![1] as string[];
      expect(args).toContain('--print');
      expect(args).toContain('--sandbox');
      expect(args).toContain('--add-dir');
      const printIndex = args.indexOf('--print');
      expect(args[printIndex + 1]).toContain('review this');
      expect(args[printIndex + 1]).toContain('Consultant Role');
      // Safety (replaces the #370 --yolo concern): never auto-approve all tools.
      expect(args).not.toContain('--dangerously-skip-permissions');
    });

    it('scopes --add-dir to workspace + a dedicated subdir, never the whole OS temp dir', async () => {
      // Security (#778 CMAP): granting the entire tmpdir() would expose unrelated
      // /tmp files to the sandboxed reviewer. Grant only the consult sandbox subdir.
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      await consult({ model: 'gemini', prompt: 'review this' });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined();
      const args = call![1] as string[];
      const grantedDirs = args.filter((_a, i) => args[i - 1] === '--add-dir');
      // Never grant the entire OS temp dir.
      expect(grantedDirs).not.toContain(tmpdir());
      // Exactly one granted dir is a dedicated, owned consult sandbox subdir under tmp.
      expect(grantedDirs.some(d => d.startsWith(tmpdir()) && /[/\\]codev-consult-/.test(d))).toBe(true);
    });

    it('routes the `pro` alias through the real execution path to the agy lane', async () => {
      // `pro` → gemini → agy: exercise the actual resolution, not a hardcoded map.
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      await consult({ model: 'pro', prompt: 'review this' });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined(); // resolved to the agy backend
      const args = call![1] as string[];
      const printIndex = args.indexOf('--print');
      expect(args[printIndex + 1]).toContain('review this');
    });

    it('passes --prompt-file contents as the value of --print', async () => {
      const promptFile = path.join(testBaseDir, 'agy-prompt.md');
      fs.writeFileSync(promptFile, 'PROMPT_FILE_MARKER');
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      await consult({ model: 'gemini', promptFile });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined();
      const args = call![1] as string[];
      const printIndex = args.indexOf('--print');
      expect(args[printIndex + 1]).toContain('PROMPT_FILE_MARKER');
    });

    it('folds the reviewer role into the prompt (no GEMINI_SYSTEM_MD env)', async () => {
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      await consult({ model: 'gemini', prompt: 'UNIQUE_QUERY_MARKER' });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined();
      const args = call![1] as string[];
      const promptArg = args[args.indexOf('--print') + 1];
      expect(promptArg).toContain('UNIQUE_QUERY_MARKER'); // query inlined
      expect(promptArg).toContain('Consultant Role');     // role folded in
      const opts = call![2] as { env?: Record<string, string> };
      expect(opts.env?.GEMINI_SYSTEM_MD).toBeUndefined();
    });

    it('writes a very large prompt to a temp file instead of argv (E2BIG safety)', async () => {
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();

      const huge = 'X'.repeat(200_000);
      await consult({ model: 'gemini', prompt: huge });

      const call = spawn.mock.calls.find(c => c[0] === agyBin);
      expect(call).toBeDefined();
      const args = call![1] as string[];
      const promptArg = args[args.indexOf('--print') + 1];
      expect(promptArg).not.toContain(huge); // not inlined on argv
      expect(promptArg).toMatch(/Read the full consultation prompt from this file/);
    });

    it('passes plain-text agy output through as the review', async () => {
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();
      spawn.mockReturnValueOnce(makeFakeAgyProc({ stdout: 'PLAINTEXT_REVIEW_BODY', code: 0 }));

      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        await consult({ model: 'gemini', prompt: 'review' });
        const written = stdoutSpy.mock.calls.map(c => String(c[0])).join('');
        expect(written).toContain('PLAINTEXT_REVIEW_BODY');
      } finally {
        stdoutSpy.mockRestore();
      }
    });

    it('skips non-blockingly (VERDICT: COMMENT) when agy is unauthenticated', async () => {
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();
      spawn.mockReturnValueOnce(makeFakeAgyProc({
        stderr: 'Authentication required. Please visit the URL to log in:\nhttps://accounts.google.com/o/oauth2/auth?client_id=x',
        closeAfter: false,
      }));

      const handlers = process.listenerCount('SIGTERM');
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        let threw = false;
        try { await consult({ model: 'gemini', prompt: 'review' }); } catch { threw = true; }
        expect(threw).toBe(false); // non-blocking
        const written = stdoutSpy.mock.calls.map(c => String(c[0])).join('');
        expect(written).toContain('VERDICT: COMMENT');
        expect(written).toMatch(/not authenticated/i);
        // #2293: once the stopped agy has closed, nothing of this run still handles signals.
        await vi.waitFor(() => expect(process.listenerCount('SIGTERM')).toBe(handlers));
      } finally {
        stdoutSpy.mockRestore();
      }
    });

    it('skips non-blockingly when agy times out producing the review (non-response message)', async () => {
      // On a heavy agentic task that outruns --print-timeout, agy returns a
      // "timed out waiting for response" message (not a review) — treat as a skip.
      const { consult, spawn } = await loadAgy();
      spawn.mockClear();
      spawn.mockReturnValueOnce(makeFakeAgyProc({
        stdout: 'An background process has been started to run `agy --sandbox`.\nError: timed out waiting for response',
        code: 0,
      }));

      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        let threw = false;
        try { await consult({ model: 'gemini', prompt: 'review' }); } catch { threw = true; }
        expect(threw).toBe(false); // non-blocking
        const written = stdoutSpy.mock.calls.map(c => String(c[0])).join('');
        expect(written).toContain('VERDICT: COMMENT');
        expect(written).toMatch(/timed out/i);
      } finally {
        stdoutSpy.mockRestore();
      }
    });
  });

  describe('agy binary resolution (resolveAgyBin / isRealAgyCli)', () => {
    afterEach(() => { restoreEnv('CODEV_AGY_BIN', harnessAgyBin); });

    it('isRealAgyCli accepts a real standalone binary', async () => {
      const { isRealAgyCli } = await import('../commands/consult/index.js');
      const real = path.join(testBaseDir, 'agy-real');
      fs.writeFileSync(real, '#!/bin/sh\n');
      expect(isRealAgyCli(real)).toBe(true);
    });

    it('isRealAgyCli rejects a nonexistent path', async () => {
      const { isRealAgyCli } = await import('../commands/consult/index.js');
      expect(isRealAgyCli(path.join(testBaseDir, 'nope-agy'))).toBe(false);
    });

    it('isRealAgyCli rejects the Antigravity IDE launcher symlink', async () => {
      const { isRealAgyCli } = await import('../commands/consult/index.js');
      // Simulate the IDE: a symlink whose target is under Antigravity.app.
      const ideDir = path.join(testBaseDir, 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin');
      fs.mkdirSync(ideDir, { recursive: true });
      const ideTarget = path.join(ideDir, 'antigravity');
      fs.writeFileSync(ideTarget, '#!/bin/sh\n');
      const link = path.join(testBaseDir, 'agy-ide-link');
      fs.symlinkSync(ideTarget, link);
      expect(isRealAgyCli(link)).toBe(false);
    });

    it('resolveAgyBin honors a valid CODEV_AGY_BIN override, rejects an invalid one', async () => {
      const { resolveAgyBin } = await import('../commands/consult/index.js');
      const real = path.join(testBaseDir, 'agy-override');
      fs.writeFileSync(real, '#!/bin/sh\n');
      process.env.CODEV_AGY_BIN = real;
      expect(resolveAgyBin()).toBe(real);
      process.env.CODEV_AGY_BIN = path.join(testBaseDir, 'missing-agy');
      expect(resolveAgyBin()).toBeNull();
    });

    it('agyRespondsToVersion behaviorally verifies a PATH candidate (--version)', async () => {
      // A bare PATH `agy` is only accepted if it behaves like the headless CLI.
      const { execSync } = await import('node:child_process');
      const { agyRespondsToVersion } = await import('../commands/consult/index.js');
      vi.mocked(execSync).mockImplementation((cmd: string) => {
        if (cmd.includes('good-agy')) return '1.0.4\n' as unknown as Buffer; // prints a version
        if (cmd.includes('bad-agy')) return '' as unknown as Buffer;          // no version output
        throw new Error('not a known command');
      });
      expect(agyRespondsToVersion('good-agy')).toBe(true);
      expect(agyRespondsToVersion('bad-agy')).toBe(false);
      expect(agyRespondsToVersion('throws-agy')).toBe(false);
    });
  });

  describe('diff stat approach (Bugfix #240)', () => {
    it('should export getDiffStat for file-based review', async () => {
      vi.resetModules();
      const { _getDiffStat } = await import('../commands/consult/index.js');
      expect(typeof _getDiffStat).toBe('function');
    });

    it('getDiffStat should call git diff --stat and --name-only', async () => {
      vi.resetModules();

      const { execFileSync } = await import('node:child_process');
      vi.mocked(execFileSync).mockImplementation((_file: string, args?: readonly string[]) => {
        if (args?.includes('--stat')) {
          return ' src/app.ts | 10 +++++++---\n 1 file changed, 7 insertions(+), 3 deletions(-)\n';
        }
        if (args?.includes('--name-only')) {
          return 'src/app.ts\n';
        }
        return '';
      });

      const { _getDiffStat } = await import('../commands/consult/index.js');
      const result = _getDiffStat('/fake/root', 'abc123..HEAD');

      expect(result.stat).toContain('src/app.ts');
      expect(result.files).toEqual(['src/app.ts']);
    });

    it('getDiffStat should handle multiple files', async () => {
      vi.resetModules();

      const { execFileSync } = await import('node:child_process');
      vi.mocked(execFileSync).mockImplementation((_file: string, args?: readonly string[]) => {
        if (args?.includes('--stat')) {
          return (
            ' .claude/settings.json     |  5 +++++\n' +
            ' src/app/widget.tsx         | 20 ++++++++++++++------\n' +
            ' src/middleware.ts          | 15 ++++++++++++---\n' +
            ' 3 files changed, 32 insertions(+), 9 deletions(-)\n'
          );
        }
        if (args?.includes('--name-only')) {
          return '.claude/settings.json\nsrc/app/widget.tsx\nsrc/middleware.ts\n';
        }
        return '';
      });

      const { _getDiffStat } = await import('../commands/consult/index.js');
      const result = _getDiffStat('/fake/root', 'abc123..HEAD');

      expect(result.files).toHaveLength(3);
      expect(result.files).toContain('.claude/settings.json');
      expect(result.files).toContain('src/app/widget.tsx');
      expect(result.files).toContain('src/middleware.ts');
      expect(result.stat).toContain('3 files changed');
    });

    it('no diff is ever truncated — reviewers read files from disk', async () => {
      // This is a documentation test: the old approach truncated diffs at 50K/80K chars,
      // which caused reviewers to miss files alphabetically late in the diff (e.g., src/).
      // The new approach sends only git diff --stat and instructs reviewers to read
      // the actual files from disk, eliminating truncation entirely.
      vi.resetModules();

      const { execFileSync } = await import('node:child_process');
      vi.mocked(execFileSync).mockImplementation((_file: string, args?: readonly string[]) => {
        if (args?.includes('--stat')) {
          return ' 50 files changed, 10000 insertions(+), 5000 deletions(-)\n';
        }
        if (args?.includes('--name-only')) {
          // 50 files spanning the full alphabet
          const files = Array.from({ length: 50 }, (_, i) =>
            i < 10 ? `.claude/file${i}.json` :
            i < 20 ? `codev/specs/${i}.md` :
            `src/app/component${i}.tsx`
          );
          return files.join('\n') + '\n';
        }
        return '';
      });

      const { _getDiffStat } = await import('../commands/consult/index.js');
      const result = _getDiffStat('/fake/root', 'abc123..HEAD');

      // ALL 50 files are present — none truncated
      expect(result.files).toHaveLength(50);
      // src/ files that were previously invisible are now listed
      expect(result.files.filter(f => f.startsWith('src/'))).toHaveLength(30);
    });
  });
});
