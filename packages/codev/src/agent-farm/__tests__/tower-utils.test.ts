/**
 * Unit tests for tower-utils.ts (Spec 0105 Phase 1)
 *
 * Tests: rate limiting, path normalization, temp directory detection,
 * workspace name extraction, MIME types, static file serving.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { writeNodeScript } from '../../__tests__/helpers/warm-executables.js';
import { tmpdir } from 'node:os';

// We need to import the functions under test
import {
  isRateLimited,
  cleanupRateLimits,
  startRateLimitCleanup,
  normalizeWorkspacePath,
  isTempDirectory,
  serveStaticFile,
  buildArchitectArgs,
  resolveArchitectLaunch,
  resolveArchitectRestart,
  siblingRegistrationIsLive,
  buildArchitectCrashLoopFallback,
  buildArchitectCrashRelaunch,
  buildArchitectFreshLaunch,
  buildArchitectReconnectRestartOptions,
  sessionHasLiveHolder,
  architectConversationEnd,
  resolveArchitectChain,
  sessionHolderNow,
  type SessionHolder,
} from '../servers/tower-utils.js';
import type { ArchitectLaunchSpec } from '../servers/architect-launch.js';
import { CLAUDE_HARNESS, CODEX_HARNESS } from '../utils/harness.js';
import { lifecycleReporterDir } from '../utils/lifecycle-reporter.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_REPORTER_SCRIPT_NAME, CODEX_TRUST_MARK_NAME, codexDeclarationArgs, codexDeclarationsHash,
  codexHookDeclarations,
} from '../utils/codex-lifecycle-reporter.js';
import { probeCodexFeaturesInThisTest } from '../utils/codex-probe.js';
import { readyReporterProbe } from '../utils/reporter-injection.js';
import { runTestResets } from '../../lib/test-env.js';

// resolveArchitectRestart reads the architect row via getArchitectByName, and
// buildArchitectCrashLoopFallback's onApply writes it back via
// setArchitectSessionId; mock just those two exports so the wiring is testable
// without a live state.db.
vi.mock('../state.js', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('../state.js');
  return { ...actual, getArchitectByName: vi.fn(), getArchitects: vi.fn(() => []), setArchitectSessionId: vi.fn() };
});
import { getArchitectByName, getArchitects, setArchitectSessionId } from '../state.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { agentSettingsPath } from '../utils/lifecycle-reporter.js';
import { CLAUDE_HARNESS, toShellPath } from '../utils/harness.js';

/** Spec 1595: the reporter argv every Claude architect launch carries. */
// The harness hands --settings a forward-slash path (toShellPath, #1658), so a
// Windows reporter path is expected in that form; on POSIX it is unchanged.
/** Issue #2274: an architect launch hands Claude Code that architect's own reporter settings file. */
function reporterArgs(workspacePath: string, name: string): string[] {
  return ['--settings', toShellPath(agentSettingsPath({ kind: 'architect', workspacePath, name }))];
}

/**
 * Issue #1145: stored-id resume now requires the session jsonl to exist under
 * the (test-pinned) home dir. This writes a minimal session file so ownership
 * verification passes; omit it to simulate a stale stored id.
 */
function writeSessionFixture(homeDir: string, cwdPath: string, uuid: string): void {
  const dir = path.join(homeDir, '.claude', 'projects', encodeClaudeProjectDir(cwdPath));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${uuid}.jsonl`), `{"sessionId":"${uuid}"}\n`, 'utf-8');
}

// Harness-default tests must not inherit a developer's global
// ~/.codev/config.json (for example, shell.architect: "codex"). They verify the
// product default, so isolate HOME for this file and clean it up afterward.
let originalHome: string | undefined;
let isolatedHome: string;

beforeAll(() => {
  originalHome = process.env.HOME;
  isolatedHome = fs.mkdtempSync(path.join(tmpdir(), 'tower-utils-home-'));
  process.env.HOME = isolatedHome;
});

afterAll(() => {
  if (originalHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = originalHome;
  }
  fs.rmSync(isolatedHome, { recursive: true, force: true });
});

describe('tower-utils', () => {
  describe('isRateLimited', () => {
    beforeEach(() => {
      // Clean up rate limit state between tests
      cleanupRateLimits();
    });

    it('allows first request from a client', () => {
      expect(isRateLimited('192.168.1.1')).toBe(false);
    });

    it('allows multiple requests within limit', () => {
      for (let i = 0; i < 9; i++) {
        expect(isRateLimited('192.168.1.2')).toBe(false);
      }
    });

    it('blocks requests exceeding rate limit', () => {
      // First 10 requests should be allowed
      for (let i = 0; i < 10; i++) {
        isRateLimited('192.168.1.3');
      }
      // 11th should be blocked
      expect(isRateLimited('192.168.1.3')).toBe(true);
    });

    it('tracks clients independently', () => {
      // Exhaust limit for client A
      for (let i = 0; i < 10; i++) {
        isRateLimited('client-a');
      }
      expect(isRateLimited('client-a')).toBe(true);
      // Client B should still be allowed
      expect(isRateLimited('client-b')).toBe(false);
    });

    it('resets after window expires', () => {
      vi.useFakeTimers();
      try {
        // Exhaust limit
        for (let i = 0; i < 10; i++) {
          isRateLimited('192.168.1.4');
        }
        expect(isRateLimited('192.168.1.4')).toBe(true);

        // Advance past the 1-minute window
        vi.advanceTimersByTime(61_000);

        // Should be allowed again
        expect(isRateLimited('192.168.1.4')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('cleanupRateLimits', () => {
    it('removes stale entries', () => {
      vi.useFakeTimers();
      try {
        // Create an entry
        isRateLimited('stale-client');

        // Advance past 2x the window (cleanup threshold)
        vi.advanceTimersByTime(121_000);

        cleanupRateLimits();

        // After cleanup, the client should get a fresh window
        // (first request in new window = not limited)
        expect(isRateLimited('stale-client')).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('startRateLimitCleanup', () => {
    it('returns an interval handle', () => {
      vi.useFakeTimers();
      try {
        const handle = startRateLimitCleanup();
        expect(handle).toBeDefined();
        clearInterval(handle);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('normalizeWorkspacePath', () => {
    it('resolves existing paths with realpath', () => {
      // Use the current directory which exists
      const normalized = normalizeWorkspacePath('.');
      expect(path.isAbsolute(normalized)).toBe(true);
    });

    it('resolves non-existent paths with path.resolve', () => {
      // path.resolve, not a literal: on Windows a rooted path gains the
      // current drive and backslashes ('D:\\nonexistent\\...').
      const normalized = normalizeWorkspacePath('/nonexistent/path/to/workspace');
      expect(normalized).toBe(path.resolve('/nonexistent/path/to/workspace'));
    });

    it('resolves relative paths', () => {
      const normalized = normalizeWorkspacePath('relative/path');
      expect(path.isAbsolute(normalized)).toBe(true);
    });
  });

  describe('isTempDirectory', () => {
    // POSIX temp roots; Windows counts only the host temp dir (spec-1658-posix-residue.test.ts).
    it.skipIf(process.platform === 'win32')('detects /tmp/ paths', () => {
      expect(isTempDirectory('/tmp/test-project')).toBe(true);
    });

    it.skipIf(process.platform === 'win32')('detects /private/tmp/ paths (macOS)', () => {
      expect(isTempDirectory('/private/tmp/test-project')).toBe(true);
    });

    it('detects OS tmpdir paths', () => {
      const tmp = tmpdir();
      expect(isTempDirectory(path.join(tmp, 'test-project'))).toBe(true);
    });

    it('rejects normal paths', () => {
      expect(isTempDirectory('/Users/dev/my-project')).toBe(false);
    });

    it('rejects paths that merely contain tmp', () => {
      expect(isTempDirectory('/Users/dev/tmp-stuff/project')).toBe(false);
    });
  });

  describe('serveStaticFile', () => {
    it('returns false for non-existent file', () => {
      const mockRes = {
        writeHead: vi.fn(),
        end: vi.fn(),
      };
      const result = serveStaticFile('/nonexistent/file.html', mockRes as any);
      expect(result).toBe(false);
      expect(mockRes.writeHead).not.toHaveBeenCalled();
    });

    it('serves existing file with correct MIME type', () => {
      // Create a temp file
      const tmpFile = path.join(tmpdir(), `test-${Date.now()}.html`);
      fs.writeFileSync(tmpFile, '<html>test</html>');

      try {
        const mockRes = {
          writeHead: vi.fn(),
          end: vi.fn(),
        };
        const result = serveStaticFile(tmpFile, mockRes as any);
        expect(result).toBe(true);
        expect(mockRes.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'text/html' });
        expect(mockRes.end).toHaveBeenCalled();
      } finally {
        fs.unlinkSync(tmpFile);
      }
    });

    it('uses application/octet-stream for unknown extensions', () => {
      const tmpFile = path.join(tmpdir(), `test-${Date.now()}.xyz`);
      fs.writeFileSync(tmpFile, 'data');

      try {
        const mockRes = {
          writeHead: vi.fn(),
          end: vi.fn(),
        };
        serveStaticFile(tmpFile, mockRes as any);
        expect(mockRes.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/octet-stream' });
      } finally {
        fs.unlinkSync(tmpFile);
      }
    });
  });

});

describe('resolveArchitectLaunch (Issue #832)', () => {
  let workspace: string;
  let fakeHome: string;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  beforeEach(() => {
    // A bare temp dir: no codev/roles, so buildArchitectArgs returns baseArgs
    // unchanged (loadRolePrompt → null). Default harness resolves to Claude
    // (which has the session capability). fakeHome pins the session store the
    // ownership check (Issue #1145) reads.
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'ral-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'ral-home-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  it('resumes the stored id (no role injection) and echoes it back', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-abc');
    const { args, env, sessionId, resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'reviewer', baseArgs: [], storedSessionId: 'stored-abc', homeDir: fakeHome,
    });
    expect(args).toEqual(['--resume', 'stored-abc', ...reporterArgs(workspace, 'reviewer')]);
    expect(env).toEqual({});
    expect(sessionId).toBe('stored-abc');
    expect(resumed).toBe(true);   // drives the "Resuming…" log line at the callers
  });

  it('mints a fresh --session-id when there is no stored id, and returns it', () => {
    const { args, sessionId, resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'reviewer', baseArgs: [], storedSessionId: null, homeDir: fakeHome,
    });
    expect(args).not.toContain('--resume');
    expect(args).toContain('--session-id');
    // The id passed to --session-id is exactly the one returned for persistence.
    expect(args[args.indexOf('--session-id') + 1]).toBe(sessionId);
    expect(sessionId).toMatch(UUID_RE);
    expect(resumed).toBe(false);
  });

  it('mints distinct ids across fresh spawns', () => {
    const a = resolveArchitectLaunch({ workspacePath: workspace, name: 'a', baseArgs: [], homeDir: fakeHome }).sessionId;
    const b = resolveArchitectLaunch({ workspacePath: workspace, name: 'b', baseArgs: [], homeDir: fakeHome }).sessionId;
    expect(a).not.toBe(b);
  });

  it('preserves baseArgs ahead of the session flags', () => {
    writeSessionFixture(fakeHome, workspace, 'x');
    const { args } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: ['--foo'], storedSessionId: 'x', homeDir: fakeHome,
    });
    expect(args).toEqual(['--foo', '--resume', 'x', ...reporterArgs(workspace, 'main')]);
  });

  it('two siblings with distinct stored ids resume independently (no cross-attachment)', () => {
    writeSessionFixture(fakeHome, workspace, 'rev-1');
    writeSessionFixture(fakeHome, workspace, 'casa-1');
    const reviewer = resolveArchitectLaunch({ workspacePath: workspace, name: 'reviewer', baseArgs: [], storedSessionId: 'rev-1', homeDir: fakeHome });
    const casa = resolveArchitectLaunch({ workspacePath: workspace, name: 'casa', baseArgs: [], storedSessionId: 'casa-1', homeDir: fakeHome });
    expect(reviewer.args).toEqual(['--resume', 'rev-1', ...reporterArgs(workspace, 'reviewer')]);
    expect(casa.args).toEqual(['--resume', 'casa-1', ...reporterArgs(workspace, 'casa')]);
  });

  // Issue #1145: ownership verification ahead of the resume branch.

  it('spawns fresh when the stored id has no jsonl on disk (stale stored id)', () => {
    const { args, sessionId, resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'ghost-id', homeDir: fakeHome,
    });
    expect(args).not.toContain('--resume');
    expect(args).toContain('--session-id');
    expect(resumed).toBe(false);
    expect(sessionId).toMatch(UUID_RE);          // replacement id for the caller to persist
    expect(sessionId).not.toBe('ghost-id');
  });

  it('spawns fresh when the stored session file lives under a different cwd', () => {
    writeSessionFixture(fakeHome, '/somewhere/else/entirely', 'foreign-id');
    const { args, resumed, sessionId } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'foreign-id', homeDir: fakeHome,
    });
    expect(args).not.toContain('--resume');
    expect(resumed).toBe(false);
    expect(sessionId).not.toBe('foreign-id');
  });

  it('no-session harness → plain fresh, returns null sessionId', () => {
    // Force a Codex architect harness (no `session` capability) via config.
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: 'codex' } }),
    );
    const { args, sessionId, resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: ['--base'], storedSessionId: null,
    });
    expect(args).not.toContain('--session-id');
    expect(args).not.toContain('--resume');
    expect(sessionId).toBeNull();
    expect(resumed).toBe(false);
  });

  // Issue #1149: the resume branch precomputes the crash-loop fallback.

  it('resume branch returns a fallback holding the fresh-launch variant', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-abc');
    const { resumed, fallback } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: ['--foo'], storedSessionId: 'stored-abc', homeDir: fakeHome,
    });
    expect(resumed).toBe(true);
    expect(fallback).toBeDefined();
    expect(fallback!.sessionId).toMatch(UUID_RE);
    expect(fallback!.sessionId).not.toBe('stored-abc');
    // The fallback is a real fresh launch: pinned to the minted id, no resume,
    // baseArgs preserved.
    expect(fallback!.args).not.toContain('--resume');
    expect(fallback!.args).toContain('--session-id');
    expect(fallback!.args[fallback!.args.indexOf('--session-id') + 1]).toBe(fallback!.sessionId);
    expect(fallback!.args).toContain('--foo');
  });

  it('fresh branch returns no fallback', () => {
    const { resumed, fallback } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: null, homeDir: fakeHome,
    });
    expect(resumed).toBe(false);
    expect(fallback).toBeUndefined();
  });

  it('CODEV_SKIP_RESUME=1 forces a fresh launch even with a valid stored id', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-abc');
    vi.stubEnv('CODEV_SKIP_RESUME', '1');
    try {
      const { args, sessionId, resumed, fallback } = resolveArchitectLaunch({
        workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'stored-abc', homeDir: fakeHome,
      });
      expect(args).not.toContain('--resume');
      expect(args).toContain('--session-id');
      expect(resumed).toBe(false);
      expect(fallback).toBeUndefined();
      expect(sessionId).toMatch(UUID_RE);
      expect(sessionId).not.toBe('stored-abc');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Issue #1224: a stored id whose jsonl exists but is held by a live process
  // must NOT be resumed (that bakes `--resume <id>` → "Session ID is already in
  // use" → shellper crash loop). It mints fresh instead.

  it('mints fresh — not resume — when the owned stored id is held by a live process', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-abc');
    const log = vi.fn();
    const { args, sessionId, resumed, fallback } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'stored-abc',
      homeDir: fakeHome, hasLiveHolder: () => true, log,
    });
    expect(args).not.toContain('--resume');       // no collision baked
    expect(args).toContain('--session-id');
    expect(resumed).toBe(false);
    expect(fallback).toBeUndefined();
    expect(sessionId).toMatch(UUID_RE);
    expect(sessionId).not.toBe('stored-abc');
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('held by a live process'));
  });

  it('still resumes the owned stored id when no live process holds it', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-abc');
    const { args, sessionId, resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'stored-abc',
      homeDir: fakeHome, hasLiveHolder: () => false,
    });
    expect(args).toEqual(['--resume', 'stored-abc', ...reporterArgs(workspace, 'main')]);
    expect(sessionId).toBe('stored-abc');
    expect(resumed).toBe(true);
  });

  it('does not probe for a live holder when the stored id is stale (no jsonl)', () => {
    // Ownership fails first, so the (potentially expensive) holder scan is skipped.
    const hasLiveHolder = vi.fn(() => true);
    const { resumed } = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'ghost-id',
      homeDir: fakeHome, hasLiveHolder,
    });
    expect(resumed).toBe(false);
    expect(hasLiveHolder).not.toHaveBeenCalled();
  });
});

describe('sessionHasLiveHolder (Issue #1224)', () => {
  it('is true when a running process carries the session id in its argv', () => {
    const list = () => [
      '/usr/bin/some-daemon',
      'claude --session-id abc-123-def --append-system-prompt ...',
      'node server.js',
    ];
    expect(sessionHasLiveHolder('abc-123-def', { list })).toBe(true);
  });

  it('is true for a resume holder (--resume <id>)', () => {
    const list = () => ['claude --resume abc-123-def'];
    expect(sessionHasLiveHolder('abc-123-def', { list })).toBe(true);
  });

  it('is false when no process carries the id', () => {
    const list = () => ['claude --resume other-id', 'node server.js'];
    expect(sessionHasLiveHolder('abc-123-def', { list })).toBe(false);
  });

  it('is false (not throwing) when the process scan fails', () => {
    const list = () => { throw new Error('ps not found'); };
    expect(sessionHasLiveHolder('abc-123-def', { list })).toBe(false);
  });
});

describe('siblingRegistrationIsLive (Issue #1150)', () => {
  let workspace: string;
  let fakeHome: string;

  beforeEach(() => {
    // Bare temp dir → default Claude harness (session-capable, with the
    // #1145 verifyOwnership check). fakeHome pins the session store.
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'srl-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'srl-home-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  function forceCodexHarness(): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: 'codex' } }),
    );
  }

  function forceGeminiHarness(): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: 'gemini' } }),
    );
  }

  it('live when the stored session jsonl exists on disk', () => {
    writeSessionFixture(fakeHome, workspace, 'sib-1');
    expect(siblingRegistrationIsLive(workspace, 'sib-1', { homeDir: fakeHome })).toBe(true);
  });

  it('dead when the stored session jsonl is missing (stale registration)', () => {
    expect(siblingRegistrationIsLive(workspace, 'gone-1', { homeDir: fakeHome })).toBe(false);
  });

  it('dead when a session-capable harness row has no stored id (legacy pre-#832 row)', () => {
    expect(siblingRegistrationIsLive(workspace, null, { homeDir: fakeHome })).toBe(false);
  });

  it('live for a session-less harness regardless of stored id (Spec 786 persistence preserved)', () => {
    // Codex has no `session` capability: its rows can never carry session
    // evidence and respawn is always fresh, so they must not be pruned.
    forceCodexHarness();
    expect(siblingRegistrationIsLive(workspace, null, { homeDir: fakeHome })).toBe(true);
    expect(siblingRegistrationIsLive(workspace, 'whatever', { homeDir: fakeHome })).toBe(true);
  });

  it('dead when the jsonl lives under a different cwd (not this workspace\'s session)', () => {
    writeSessionFixture(fakeHome, '/somewhere/else/entirely', 'foreign-1');
    expect(siblingRegistrationIsLive(workspace, 'foreign-1', { homeDir: fakeHome })).toBe(false);
  });

  // Issue #1338: a retired gemini architect makes getArchitectHarness throw. This
  // predicate must NOT propagate that throw (it would abort the whole
  // sibling-reconcile pass for every architect in the workspace). It returns `true`
  // — not because a retired registration can launch (it cannot; addArchitect fails
  // closed on the same retirement), but so the reconcile loop routes to addArchitect
  // and leaves the user's config row intact instead of DELETEing it. Same launch
  // safety, non-destructive to a registration the user can still repair.
  it('live (returns true, no throw) for a retired gemini architect config so its row survives', () => {
    forceGeminiHarness();
    expect(() => siblingRegistrationIsLive(workspace, 'sib-1', { homeDir: fakeHome })).not.toThrow();
    expect(siblingRegistrationIsLive(workspace, 'sib-1', { homeDir: fakeHome })).toBe(true);
    // Also true with no stored id (the reconcile loop's other liveness input): the
    // decision is harness retirement, independent of any session evidence.
    expect(siblingRegistrationIsLive(workspace, null, { homeDir: fakeHome })).toBe(true);
  });

  // Issue #1338: returning true keeps the row, but the reason must stay diagnosable.
  // The catch emits an INFO explaining the row is KEPT (addArchitect fails closed)
  // rather than pruned, so a retired sibling that re-fails on every reconcile is
  // traceable to its harness instead of a misattributed "no resumable session".
  it('logs the retirement reason (INFO) for a retired gemini architect (row kept, not pruned)', () => {
    forceGeminiHarness();
    const logged: Array<{ level: string; message: string }> = [];
    const log = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => logged.push({ level, message });
    expect(siblingRegistrationIsLive(workspace, 'sib-1', { homeDir: fakeHome, log })).toBe(true);
    expect(logged).toHaveLength(1);
    expect(logged[0].level).toBe('INFO');
    expect(logged[0].message).toMatch(/retired harness/i);
    // The message describes keeping the row, not pruning it (the behavior change).
    expect(logged[0].message).toMatch(/keeping the row/i);
  });

  it('does NOT log for a live (supported) sibling registration', () => {
    // Session-less codex is always live → the retirement catch is never reached,
    // so no diagnostic line is emitted (non-vacuity: the log is retirement-specific,
    // not emitted on every call).
    forceCodexHarness();
    const logged: string[] = [];
    const log = (_level: 'INFO' | 'WARN' | 'ERROR', message: string) => logged.push(message);
    expect(siblingRegistrationIsLive(workspace, null, { homeDir: fakeHome, log })).toBe(true);
    expect(logged).toEqual([]);
  });
});

// Issue #1338 tests write a workspace `.codev/config.json` and assert the harness
// resolves from it. But `getArchitectHarness` → `getResolvedCommands` gives
// `TOWER_ARCHITECT_CMD` precedence over workspace config, and `loadUserConfig` can
// pick up a global `~/.codev/config.json` (HOME) — either set locally would mask
// the fixture with a loud, misleading failure (phase_2 iter2 review nit). Isolate
// both for every retirement describe below.
function isolateHarnessEnv(): { restore: () => void } {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'ret-home-'));
  const saved: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    TOWER_ARCHITECT_CMD: process.env.TOWER_ARCHITECT_CMD,
    TOWER_BUILDER_CMD: process.env.TOWER_BUILDER_CMD,
  };
  process.env.HOME = home;
  delete process.env.TOWER_ARCHITECT_CMD;
  delete process.env.TOWER_BUILDER_CMD;
  return {
    restore: () => {
      fs.rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

// Issue #1338 — buildArchitectArgs is the shared launch-injection boundary every
// architect launch funnels through. A retired architect harness (gemini) must
// fail closed here with the retirement message (a retired architect must not
// launch); a supported harness resolves unchanged.
describe('buildArchitectArgs retirement (#1338)', () => {
  let workspace: string;
  let envGuard: { restore: () => void };

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'baa-ws-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    envGuard.restore();
  });

  function writeArchitectConfig(architect: string): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect } }),
    );
  }

  it('throws the retirement for a gemini architect config', () => {
    writeArchitectConfig('gemini');
    expect(() => buildArchitectArgs([], workspace)).toThrow(/retired/i);
  });

  it('does not throw for a codex architect config (regression)', () => {
    writeArchitectConfig('codex');
    // Codex resolves normally (no retirement); baseArgs stay at the front, with
    // any role injection (from the bundled skeleton architect role) appended.
    expect(() => buildArchitectArgs(['--base'], workspace)).not.toThrow();
    expect(buildArchitectArgs(['--base'], workspace).args[0]).toBe('--base');
  });

  it('does not throw for the default (claude) architect (regression)', () => {
    expect(() => buildArchitectArgs([], workspace)).not.toThrow();
  });
});

// Issue #1338 — the clean-exit relaunch path. SessionManager invokes
// freshLaunch.next() WITHOUT a try/catch, so if the architect's harness was
// retired after launch (a config edit before a clean exit), next() must not throw
// and must not re-inject/relaunch the retired harness.
describe('buildArchitectFreshLaunch retirement (#1338)', () => {
  let workspace: string;
  let envGuard: { restore: () => void };

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'bafl-ws-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    envGuard.restore();
  });

  function writeArchitectConfig(architect: string): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(
      path.join(workspace, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect } }),
    );
  }

  it('next() for a retired gemini architect signals stop (fail closed) and does not throw', () => {
    writeArchitectConfig('gemini');
    const fl = buildArchitectFreshLaunch({
      workspacePath: workspace, architectName: 'main', baseArgs: ['--base'], baseEnv: { FOO: 'bar' }, log: vi.fn(),
    });
    // next() can only change args/env, not the retained launch command — which
    // may itself be the retired binary. So returning baseArgs would still let
    // SessionManager respawn it (fail-open). Fail closed by signalling stop; the
    // clean-exit handler then ends the session instead of relaunching. No throw
    // (SessionManager calls next() without a try/catch).
    expect(() => fl.next()).not.toThrow();
    expect(fl.next()).toEqual({ stop: true });
  });

  it('next() for a supported (codex) architect resolves normally (regression)', () => {
    writeArchitectConfig('codex');
    const fl = buildArchitectFreshLaunch({
      workspacePath: workspace, architectName: 'main', baseArgs: ['--base'], baseEnv: {}, log: vi.fn(),
    });
    expect(() => fl.next()).not.toThrow();
    expect(fl.next().args[0]).toBe('--base');
  });
});

// Issue #1338 — the shellper reconnect / startup-reconcile path. A retired harness
// must NOT produce restart options that relaunch the retired command (the previous
// fail-OPEN bug); it fails closed by returning undefined (reconnect only, never an
// auto-restart into the retired binary). Non-retirement harness errors still
// degrade to the plain configured command so a transient failure can reconnect.
describe('buildArchitectReconnectRestartOptions retirement (#1338)', () => {
  let workspace: string;
  let envGuard: { restore: () => void };

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'barro-ws-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    envGuard.restore();
  });

  function writeConfig(cfg: object): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify(cfg));
  }

  it('returns undefined (fail closed) for a retired gemini architect', () => {
    writeConfig({ shell: { architect: 'gemini' } });
    const opts = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['gemini', '--yolo'], cleanEnv: {}, includeFreshLaunch: true, log: vi.fn(),
    });
    expect(opts).toBeUndefined();
  });

  it('returns undefined for a retired gemini architect regardless of includeFreshLaunch', () => {
    writeConfig({ shell: { architect: 'gemini' } });
    expect(buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['gemini'], cleanEnv: {}, includeFreshLaunch: false, log: vi.fn(),
    })).toBeUndefined();
  });

  it('returns restart options for a supported (codex) architect (regression)', () => {
    writeConfig({ shell: { architect: 'codex' } });
    const opts = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['codex', '--flag'], cleanEnv: { CODEV_ARCHITECT_NAME: 'main' }, includeFreshLaunch: false, log: vi.fn(),
    });
    expect(opts).toBeDefined();
    expect(opts!.command).toBe('codex');
    expect(opts!.env.CODEV_ARCHITECT_NAME).toBe('main');
    expect(opts!.freshLaunch).toBeUndefined();
  });

  it('wires freshLaunch only when includeFreshLaunch is true', () => {
    writeConfig({ shell: { architect: 'codex' } });
    const base = { workspacePath: workspace, architectName: 'main', cmdParts: ['codex'], cleanEnv: {}, log: vi.fn() };
    expect(buildArchitectReconnectRestartOptions({ ...base, includeFreshLaunch: true })!.freshLaunch).toBeDefined();
    expect(buildArchitectReconnectRestartOptions({ ...base, includeFreshLaunch: false })!.freshLaunch).toBeUndefined();
  });

  it('falls back to the plain command for a non-retirement harness error', () => {
    // An unknown harness name throws a generic error (not the retirement), so the
    // helper degrades to the plain configured command so the session can reconnect
    // (identity preserved via cleanEnv). This must NOT change for retired harnesses.
    writeConfig({ shell: { architectHarness: 'no-such-harness', architect: 'weirdcmd' } });
    const opts = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['weirdcmd', '--x'], cleanEnv: { CODEV_ARCHITECT_NAME: 'main' }, includeFreshLaunch: true, log: vi.fn(),
    });
    expect(opts).toBeDefined();
    expect(opts!.command).toBe('weirdcmd');
    expect(opts!.args).toEqual(['--x']);
    expect(opts!.env.CODEV_ARCHITECT_NAME).toBe('main');
    expect(opts!.freshLaunch).toBeUndefined();
  });
});

describe('resolveArchitectRestart (Issue #832 — shellper auto-restart bake)', () => {
  let workspace: string;
  let fakeHome: string;
  const mockGet = vi.mocked(getArchitectByName);

  beforeEach(() => {
    // Bare temp dir → default Claude harness (has the session capability).
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'rar-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'rar-home-'));
    mockGet.mockReset();
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  it('revives the architect\'s stored session id on restart (--resume, no role injection)', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-xyz');
    mockGet.mockReturnValue({ name: 'reviewer', cmd: 'claude', startedAt: 'x', sessionId: 'stored-xyz' } as never);
    const { args, env, resumed, storedSessionId } = resolveArchitectRestart(workspace, 'reviewer', [], { homeDir: fakeHome });
    expect(mockGet).toHaveBeenCalledWith(workspace, 'reviewer');
    expect(args).toEqual(['--resume', 'stored-xyz', ...reporterArgs(workspace, 'reviewer')]);
    expect(env).toEqual({});
    expect(resumed).toBe(true);              // drives the "Resuming…" log line at the bake sites
    expect(storedSessionId).toBe('stored-xyz');
  });

  it('spawns fresh on restart when the stored session fails ownership verification (#1145)', () => {
    // No jsonl fixture written → stale stored id.
    mockGet.mockReturnValue({ name: 'reviewer', cmd: 'claude', startedAt: 'x', sessionId: 'stale-xyz' } as never);
    const { args, resumed, storedSessionId } = resolveArchitectRestart(workspace, 'reviewer', [], { homeDir: fakeHome });
    expect(args).not.toContain('--resume');
    expect(args).toContain('--session-id');
    expect(resumed).toBe(false);
    expect(storedSessionId).toBe('stale-xyz'); // still reported for the caller's log line
  });

  it('falls back to a fresh session when the row has no stored id (legacy / self-heal)', () => {
    mockGet.mockReturnValue({ name: 'reviewer', cmd: 'claude', startedAt: 'x' } as never); // no sessionId
    const { args, resumed, storedSessionId } = resolveArchitectRestart(workspace, 'reviewer', []);
    expect(storedSessionId).toBeNull();
    expect(resumed).toBe(false);
    expect(args).toContain('--session-id');  // minted fresh, with role injection
    expect(args).not.toContain('--resume');
  });

  it('falls back to a fresh session when no architect row exists', () => {
    mockGet.mockReturnValue(undefined as never);
    const { args, resumed, storedSessionId } = resolveArchitectRestart(workspace, 'ghost', []);
    expect(storedSessionId).toBeNull();
    expect(resumed).toBe(false);
    expect(args).not.toContain('--resume');
  });

  it('looks each architect up by its own name — no cross-attachment between siblings', () => {
    writeSessionFixture(fakeHome, workspace, 'rev-1');
    writeSessionFixture(fakeHome, workspace, 'casa-1');
    mockGet.mockImplementation((_ws: string, name: string) =>
      (name === 'reviewer' ? { sessionId: 'rev-1' } : { sessionId: 'casa-1' }) as never);
    expect(resolveArchitectRestart(workspace, 'reviewer', [], { homeDir: fakeHome }).args).toEqual(['--resume', 'rev-1', ...reporterArgs(workspace, 'reviewer')]);
    expect(resolveArchitectRestart(workspace, 'casa', [], { homeDir: fakeHome }).args).toEqual(['--resume', 'casa-1', ...reporterArgs(workspace, 'casa')]);
  });

  it('passes the crash-loop fallback through on resume (Issue #1149)', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-xyz');
    mockGet.mockReturnValue({ name: 'reviewer', cmd: 'claude', startedAt: 'x', sessionId: 'stored-xyz' } as never);
    const { resumed, fallback } = resolveArchitectRestart(workspace, 'reviewer', [], { homeDir: fakeHome });
    expect(resumed).toBe(true);
    expect(fallback).toBeDefined();
    expect(fallback!.args).toContain('--session-id');
    expect(fallback!.args).not.toContain('--resume');
  });
});

describe('buildArchitectCrashLoopFallback (Issue #1149)', () => {
  const mockSet = vi.mocked(setArchitectSessionId);
  const baseFallback = { args: ['--session-id', 'minted-1'], env: { HARNESS: 'x' }, sessionId: 'minted-1' };

  beforeEach(() => {
    mockSet.mockReset();
  });

  it('carries the fresh args and merges the base env under the fallback env', () => {
    const built = buildArchitectCrashLoopFallback({
      workspacePath: '/ws', architectName: 'main', storedSessionId: 'poisoned-1',
      fallback: baseFallback, baseEnv: { PATH: '/bin', HARNESS: 'base' }, log: vi.fn(),
    });
    expect(built.args).toEqual(['--session-id', 'minted-1']);
    expect(built.env).toEqual({ PATH: '/bin', HARNESS: 'x' });
  });

  it('onApply logs the unrecoverable session and persists the minted id', () => {
    const log = vi.fn();
    const built = buildArchitectCrashLoopFallback({
      workspacePath: '/ws', architectName: 'reviewer', storedSessionId: 'poisoned-12345678',
      fallback: baseFallback, baseEnv: {}, log,
    });
    built.onApply!();
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('poisoned'));
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining("reviewer"));
    expect(mockSet).toHaveBeenCalledExactlyOnceWith('/ws', 'reviewer', 'minted-1');
  });

  it('onApply does not throw when persistence fails; it logs instead', () => {
    const log = vi.fn();
    mockSet.mockImplementation(() => { throw new Error('db locked'); });
    const built = buildArchitectCrashLoopFallback({
      workspacePath: '/ws', architectName: 'main', storedSessionId: 'poisoned-1',
      fallback: baseFallback, baseEnv: {}, log,
    });
    expect(() => built.onApply!()).not.toThrow();
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('db locked'));
  });
});

// Issue #2066: a first launch pins a new conversation (`--session-id <id>`).
// Once it holds a message Claude refuses that id, so a crash or kill must
// relaunch with `--resume <id>`; until it exists the pinned args stand.
describe('buildArchitectCrashRelaunch (Issue #2066)', () => {
  let workspace: string;
  let fakeHome: string;
  let envGuard: { restore: () => void };
  const mockGet = vi.mocked(getArchitectByName);
  const mockSet = vi.mocked(setArchitectSessionId);
  const BASE_ARGS = ['--model', 'm'];
  /** The architect row's session id, as the mocked state module holds it. */
  let rowSessionId: string | null;

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'bacr-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'bacr-home-'));
    rowSessionId = null;
    mockGet.mockReset();
    mockGet.mockImplementation((_ws, name) => (
      rowSessionId === null ? undefined : { name, cmd: 'claude', startedAt: 'x', sessionId: rowSessionId }
    ) as never);
    mockSet.mockReset();
    mockSet.mockImplementation((_ws, _name, id) => { rowSessionId = id; });
  });

  afterEach(() => {
    mockGet.mockReset();
    mockSet.mockReset();
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    envGuard.restore();
  });

  function crashRelaunch(log = vi.fn(), architectName = 'main') {
    return buildArchitectCrashRelaunch({
      workspacePath: workspace, architectName, baseArgs: BASE_ARGS, baseEnv: { BASE: '1' }, homeDir: fakeHome, log,
    });
  }

  it('a first launch resumes its conversation once it exists, and keeps --session-id until then', () => {
    const launch = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: BASE_ARGS, homeDir: fakeHome });
    expect(launch.resumed).toBe(false);
    const id = launch.sessionId!;
    expect(launch.args).toEqual(expect.arrayContaining(['--session-id', id]));
    rowSessionId = id;   // what the launch site persists on the row

    const relaunch = crashRelaunch();
    // Killed before the first message: no conversation, so the pinned launch stands.
    expect(relaunch.next()).toBeNull();

    // One message later the conversation exists, and only --resume is accepted.
    writeSessionFixture(fakeHome, workspace, id);
    expect(relaunch.next()).toEqual({ args: [...BASE_ARGS, '--resume', id, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
  });

  it('a resumed launch relaunches with the args it launched with', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-1');
    const launch = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: BASE_ARGS, storedSessionId: 'stored-1', homeDir: fakeHome, hasLiveHolder: () => false,
    });
    expect(launch.resumed).toBe(true);
    rowSessionId = 'stored-1';
    expect(crashRelaunch().next()!.args).toEqual(launch.args);
  });

  it('after a clean-exit rerun (#1264) it resumes the new conversation, never the one the user quit', () => {
    writeSessionFixture(fakeHome, workspace, 'quit-1');
    rowSessionId = 'quit-1';
    const rerun = buildArchitectFreshLaunch({
      workspacePath: workspace, architectName: 'main', baseArgs: BASE_ARGS, baseEnv: {}, log: vi.fn(),
    }).next();
    const newId = rowSessionId as string;
    expect(newId).not.toBe('quit-1');
    if (!rerun || !('args' in rerun)) throw new Error('expected the clean-exit rerun to launch');
    expect(rerun.args).toEqual(expect.arrayContaining(['--session-id', newId]));

    const relaunch = crashRelaunch();
    expect(relaunch.next()).toBeNull();
    writeSessionFixture(fakeHome, workspace, newId);
    const next = relaunch.next()!;
    expect(next.args).toEqual(expect.arrayContaining(['--resume', newId]));
    expect(next.args).not.toContain('quit-1');
  });

  it('reads the architect\'s own row, so siblings never cross', () => {
    rowSessionId = 'rev-1';
    writeSessionFixture(fakeHome, workspace, 'rev-1');
    crashRelaunch(vi.fn(), 'reviewer').next();
    expect(mockGet).toHaveBeenCalledWith(workspace, 'reviewer');
  });

  it('keeps the current args when the row has no session id', () => {
    expect(crashRelaunch().next()).toBeNull();
  });

  it('keeps the current args for a harness without sessions (codex)', () => {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: 'codex' } }));
    rowSessionId = 'any-1';
    expect(crashRelaunch().next()).toBeNull();
  });

  it('a state read that fails is logged as such and keeps the current args', () => {
    mockGet.mockImplementation(() => { throw new Error('database is locked'); });
    const log = vi.fn();
    expect(crashRelaunch(log).next()).toBeNull();
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('database is locked'));
  });

  it('a retired harness is logged and keeps the current args, without throwing', () => {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: 'gemini' } }));
    const log = vi.fn();
    expect(crashRelaunch(log).next()).toBeNull();
    expect(log).toHaveBeenCalledWith('WARN', expect.stringMatching(/retired/i));
  });

  it('under CODEV_SKIP_RESUME the reconnect bake puts its fresh id on the row, so a crash never resumes the skipped conversation', () => {
    writeSessionFixture(fakeHome, workspace, 'skipped-1');
    rowSessionId = 'skipped-1';
    const saved = process.env.CODEV_SKIP_RESUME;
    process.env.CODEV_SKIP_RESUME = '1';
    try {
      const opts = buildArchitectReconnectRestartOptions({
        workspacePath: workspace, architectName: 'main', cmdParts: ['claude'], cleanEnv: {}, includeFreshLaunch: false, log: vi.fn(),
      })!;
      expect(opts.args).not.toContain('--resume');
      expect(rowSessionId).not.toBe('skipped-1');
      expect(opts.args).toEqual(expect.arrayContaining(['--session-id', rowSessionId]));
    } finally {
      if (saved === undefined) delete process.env.CODEV_SKIP_RESUME;
      else process.env.CODEV_SKIP_RESUME = saved;
    }
  });

  it('without the hatch the reconnect bake leaves the row alone', () => {
    rowSessionId = 'not-yet-written-1';   // its conversation has no file yet: the bake goes fresh
    const opts = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['claude'], cleanEnv: {}, includeFreshLaunch: false, log: vi.fn(),
    })!;
    expect(opts.args).toContain('--session-id');
    expect(mockSet).not.toHaveBeenCalled();
    expect(rowSessionId).toBe('not-yet-written-1');
  });

  it('is wired into the reconnect restart options, with or without the clean-exit rerun', () => {
    const base = { workspacePath: workspace, architectName: 'main', cmdParts: ['claude'], cleanEnv: {}, log: vi.fn() };
    expect(buildArchitectReconnectRestartOptions({ ...base, includeFreshLaunch: true })!.crashRelaunch).toBeDefined();
    expect(buildArchitectReconnectRestartOptions({ ...base, includeFreshLaunch: false })!.crashRelaunch).toBeDefined();
  });
});

// Spec 1595 (Test 7): every architect launch form carries the lifecycle
// reporter exactly once on Claude; a harness without the capability carries none.
describe('Issue #2275: a restart follows the conversation to where it went on', () => {
  const A = 'aaaaaaaa-0000-4000-8000-000000000001';
  const B = 'bbbbbbbb-0000-4000-8000-000000000002';
  const C = 'cccccccc-0000-4000-8000-000000000003';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  let workspace: string;
  let fakeHome: string;
  let envGuard: { restore: () => void };
  const mockGet = vi.mocked(getArchitectByName);
  const mockSet = vi.mocked(setArchitectSessionId);
  const mockRows = vi.mocked(getArchitects);
  let rowSessionId: string | null;

  /** A record of `sessionId` in the workspace's project folder, derived from `from`, last spoken in at `minute`. */
  function record(sessionId: string, minute: number, from?: string): void {
    const dir = path.join(fakeHome, '.claude', 'projects', encodeClaudeProjectDir(workspace));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${sessionId}.jsonl`);
    const lines: unknown[] = [{ type: 'mode', sessionId }];
    if (from !== undefined) lines.push({ type: 'derived-from', v: 1, sessionId, sessions: [{ type: 'claude_code_session', id: from, via: 'fork' }] });
    const at = new Date(Date.UTC(2026, 11, 13, 5, minute));
    lines.push({ type: 'user', sessionId, timestamp: at.toISOString(), message: { role: 'user', content: 'x' } });
    fs.writeFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
    fs.utimesSync(file, at, at);
  }

  function launch(holder: SessionHolder, extra: Partial<Parameters<typeof resolveArchitectLaunch>[0]> = {}) {
    return resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: ['--model', 'm'], storedSessionId: A, homeDir: fakeHome,
      hasLiveHolder: () => false, chain: { end: B, holder }, ...extra,
    });
  }

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'chain-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'chain-home-'));
    rowSessionId = A;
    mockGet.mockReset();
    mockGet.mockImplementation((_ws, name) => (
      rowSessionId === null ? undefined : { name, cmd: 'claude', startedAt: 'x', sessionId: rowSessionId }
    ) as never);
    mockSet.mockReset();
    mockSet.mockImplementation((_ws, _name, id) => { rowSessionId = id; });
    mockRows.mockReset();
    mockRows.mockReturnValue([]);
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    envGuard.restore();
  });

  describe('resolveArchitectLaunch with a chain', () => {
    beforeEach(() => {
      record(A, 1);
      record(B, 2, A);
    });

    it('resumes the session the conversation went on in when no process holds it', () => {
      const result = launch('free');
      expect(result.args).toEqual(['--model', 'm', '--resume', B, ...reporterArgs(workspace, 'main')]);
      expect(result.sessionId).toBe(B);
      expect(result.resumed).toBe(true);
      expect(result.notice).toMatch(/moved on from session aaaaaaaa… to session bbbbbbbb…; resuming it there/);
    });

    it('resumes a session a process outside every agent holds as a copy under a new id, and says the holder is left alone', () => {
      const log = vi.fn();
      const result = launch('outside', { log });
      const id = result.sessionId!;
      expect(id).toMatch(UUID_RE);
      expect(id).not.toBe(B);
      expect(result.args).toEqual(['--model', 'm', '--resume', B, '--fork-session', '--session-id', id, ...reporterArgs(workspace, 'main')]);
      expect(result.resumed).toBe(true);
      expect(result.fallback?.args).toEqual(expect.arrayContaining(['--session-id', result.fallback!.sessionId]));
      expect(result.notice).toContain(`continues in this architect's own terminal as a new session ${id.slice(0, 8)}…`);
      expect(result.notice).toContain('That process stays alive on session bbbbbbbb…, idle; Codev does not stop it or touch it.');
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining(result.notice!));
    });

    it('copies too when it cannot tell whether a process holds the session, and says so', () => {
      const result = launch('unknown');
      expect(result.args).toEqual(expect.arrayContaining(['--resume', B, '--fork-session']));
      expect(result.notice).toContain('Codev cannot tell whether another process still holds that session');
    });

    it('does not follow the conversation into a session another agent\'s process holds: launches as before', () => {
      const result = launch('agent');
      expect(result.args).toEqual(['--model', 'm', '--resume', A, ...reporterArgs(workspace, 'main')]);
      expect(result.notice).toBeUndefined();
    });

    it('launches as before when the chain\'s end has no record in this workspace', () => {
      const result = launch('free', { chain: { end: C, holder: 'free' } });
      expect(result.args).toEqual(['--model', 'm', '--resume', A, ...reporterArgs(workspace, 'main')]);
      expect(result.notice).toBeUndefined();
    });

    it('launches as before when the harness cannot copy a session that may be held', () => {
      const { forkResumeArgs: _dropped, ...session } = CLAUDE_HARNESS.session!;
      const provider = { ...CLAUDE_HARNESS, session };
      const result = launch('outside', { launch: { provider } as unknown as ArchitectLaunchSpec });
      expect(result.args).toEqual(['--model', 'm', '--resume', A, ...reporterArgs(workspace, 'main')]);
      expect(result.notice).toBeUndefined();
    });

    it('a chain that did not move leaves the stored session\'s #1224 holder check as it was', () => {
      const result = launch('free', { chain: { end: A, holder: 'free' }, hasLiveHolder: () => true });
      expect(result.args).toEqual(expect.arrayContaining(['--session-id', result.sessionId!]));
      expect(result.sessionId).not.toBe(A);
      expect(result.args).not.toContain('--resume');
    });
  });

  describe('architectConversationEnd', () => {
    it('is the newest record derived from the stored session, read where the ownership check reads', () => {
      record(A, 1);
      record(B, 2, A);
      record(C, 3, B);
      expect(architectConversationEnd(workspace, 'main', A, { homeDir: fakeHome })).toBe(C);
    });

    it('reads no rows when the conversation did not go on', () => {
      record(A, 1);
      expect(architectConversationEnd(workspace, 'main', A, { homeDir: fakeHome })).toBe(A);
      expect(mockRows).not.toHaveBeenCalled();
    });

    it('never enters a session a sibling architect\'s row names', () => {
      record(A, 1);
      record(B, 2, A);
      mockRows.mockReturnValue([
        { name: 'main', cmd: 'claude', startedAt: 'x', sessionId: A },
        { name: 'second', cmd: 'claude', startedAt: 'x', sessionId: B },
      ]);
      expect(architectConversationEnd(workspace, 'main', A, { homeDir: fakeHome })).toBe(A);
      // The same rows do not stop the sibling's own chain.
      record(C, 3, B);
      expect(architectConversationEnd(workspace, 'second', B, { homeDir: fakeHome })).toBe(C);
    });

    it('stops before a fork, keeps the record before it, and logs it', () => {
      record(A, 1);
      record(B, 2, A);
      record(C, 3, A);
      const log = vi.fn();
      expect(architectConversationEnd(workspace, 'main', A, { homeDir: fakeHome, log })).toBe(A);
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('its conversation went on in 2 records from session aaaaaaaa…; not choosing between them'));
    });

    it('keeps the stored session, logged, when the rows cannot be read', () => {
      record(A, 1);
      record(B, 2, A);
      const log = vi.fn();
      const siblings = () => { throw new Error('rows unreadable'); };
      expect(architectConversationEnd(workspace, 'main', A, { homeDir: fakeHome, log, siblings })).toBe(A);
      expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('could not read where its conversation went on from session aaaaaaaa…'));
    });
  });

  describe('resolveArchitectChain', () => {
    it('is undefined, and asks no holder, when the conversation did not go on', async () => {
      record(A, 1);
      const holderOf = vi.fn(async (): Promise<SessionHolder> => { throw new Error('census failed'); });
      expect(await resolveArchitectChain(workspace, 'main', A, { homeDir: fakeHome, holderOf })).toBeUndefined();
      expect(holderOf).not.toHaveBeenCalled();
    });

    it('is undefined, reading nothing, when every launch is forced fresh (CODEV_SKIP_RESUME=1)', async () => {
      record(A, 1);
      record(B, 2, A);
      const holderOf = vi.fn(async () => 'free' as const);
      vi.stubEnv('CODEV_SKIP_RESUME', '1');
      try {
        expect(await resolveArchitectChain(workspace, 'main', A, { homeDir: fakeHome, holderOf })).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
      expect(holderOf).not.toHaveBeenCalled();
    });

    it('names the end and its holder', async () => {
      record(A, 1);
      record(B, 2, A);
      const holderOf = vi.fn(async () => 'outside' as const);
      expect(await resolveArchitectChain(workspace, 'main', A, { homeDir: fakeHome, holderOf })).toEqual({ end: B, holder: 'outside' });
      expect(holderOf).toHaveBeenCalledWith(B);
    });
  });

  describe('sessionHolderNow', () => {
    const own = { workspacePath: '/ws', architectName: 'main' };
    // A daemon launchd started, hosting B; a sibling's shellper with its claude on C; this architect's
    // own shellper, whose config still names A, the session it was launched on.
    const table = [
      { pid: 100, ppid: 1, cmdline: 'claude daemon' },
      { pid: 101, ppid: 100, cmdline: `claude --resume ${A} --fork-session --session-id ${B}` },
      { pid: 200, ppid: 1, cmdline: 'node shellper-main.js {"cwd":"/ws"}' },
      { pid: 201, ppid: 200, cmdline: 'bash .architect-start.sh' },
      { pid: 202, ppid: 201, cmdline: `claude --resume ${C}` },
      { pid: 300, ppid: 1, cmdline: `node shellper-main.js {"args":["--resume","${A}"]}` },
    ];
    const agents = () => ({ pids: new Set([200, 300]), own: new Set([300]) });
    const now = (id: string, list: () => typeof table = () => table) => sessionHolderNow(id, own, { list, agents });

    it('places a holder the daemon runs outside every agent', () => {
      expect(now(B)).toBe('outside');
    });

    it('places a holder below another agent\'s terminal as that agent\'s', () => {
      expect(now(C)).toBe('agent');
    });

    it('leaves out this architect\'s own terminal, whose child just exited', () => {
      expect(now(A, () => table.filter(entry => entry.pid !== 101))).toBe('free');
    });

    it('cannot tell when a holder\'s parent is not listed, when the table or the process read fails', () => {
      expect(now(B, () => table.filter(entry => entry.pid !== 100))).toBe('unknown');
      expect(sessionHolderNow(B, own, { list: () => table, agents: () => { throw new Error('table unreadable'); } })).toBe('unknown');
      expect(sessionHolderNow(B, own, { list: () => { throw new Error('ps failed'); }, agents })).toBe('unknown');
    });
  });

  describe('Issue #2274: the architect\'s own session, held', () => {
    beforeEach(() => record(A, 1));

    function held(holderPlace: SessionHolder | undefined, extra: Partial<Parameters<typeof resolveArchitectLaunch>[0]> = {}) {
      return resolveArchitectLaunch({
        workspacePath: workspace, name: 'main', baseArgs: ['--model', 'm'], storedSessionId: A, homeDir: fakeHome,
        hasLiveHolder: () => true, ...(holderPlace && holderPlace !== 'free' ? { holderPlace } : {}), ...extra,
      });
    }

    it('a holder outside every agent (Claude Code\'s daemon): a copy under a new id, which the row takes, said in words', () => {
      const log = vi.fn();
      const result = held('outside', { log });
      const id = result.sessionId!;
      expect(id).toMatch(UUID_RE);
      expect(id).not.toBe(A);
      expect(result.args).toEqual(['--model', 'm', '--resume', A, '--fork-session', '--session-id', id, ...reporterArgs(workspace, 'main')]);
      expect(result.resumed).toBe(true);
      expect(result.notice).toBe(`Architect 'main': its session aaaaaaaa… is held by another process (such as Claude Code's background daemon). It continues in this architect's own terminal as a new session ${id.slice(0, 8)}…, with its history; that process stays alive on session aaaaaaaa…, idle; Codev does not stop it or touch it.`);
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining(result.notice!));
    });

    for (const place of ['agent', 'unknown', undefined] as const) {
      it(`a holder that is ${place === 'agent' ? 'another agent\'s process' : place === 'unknown' ? 'not placed' : 'not asked about'}: a fresh conversation, exactly as before`, () => {
        const log = vi.fn();
        const result = held(place, { log });
        expect(result.sessionId).not.toBe(A);
        expect(result.resumed).toBe(false);
        expect(result.args).not.toContain('--resume');
        expect(result.args).not.toContain('--fork-session');
        expect(result.args).toEqual(expect.arrayContaining(['--session-id', result.sessionId!]));
        expect(result.notice).toBeUndefined();
        expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('is held by a live process; minting a fresh session'));
      });
    }

    it('a harness that cannot copy: a fresh conversation, as before', () => {
      const { forkResumeArgs: _dropped, ...session } = CLAUDE_HARNESS.session!;
      const result = held('outside', { launch: { provider: { ...CLAUDE_HARNESS, session } } as unknown as ArchitectLaunchSpec });
      expect(result.resumed).toBe(false);
      expect(result.args).not.toContain('--resume');
    });
  });

  describe('the crash relaunch', () => {
    function crashRelaunch(holders: Record<string, SessionHolder> | SessionHolder, log = vi.fn()) {
      const holderOf = vi.fn((id: string): SessionHolder => (typeof holders === 'string' ? holders : holders[id] ?? 'free'));
      return Object.assign(buildArchitectCrashRelaunch({
        workspacePath: workspace, architectName: 'main', baseArgs: ['--model', 'm'], baseEnv: { BASE: '1' }, homeDir: fakeHome, log,
        holderOf,
      }), { holderOf });
    }

    it('copies a conversation that went on into a session held outside every agent, records it on the row, and says what is left behind', () => {
      record(A, 1);
      record(B, 2, A);
      const log = vi.fn();
      const next = crashRelaunch({ [B]: 'outside' }, log).next();
      const id = rowSessionId!;
      expect(id).toMatch(UUID_RE);
      expect(mockSet).toHaveBeenCalledWith(workspace, 'main', id);
      expect(next).toEqual({ args: ['--model', 'm', '--resume', B, '--fork-session', '--session-id', id, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('That process stays alive on session bbbbbbbb…, idle; Codev does not stop it or touch it.'));
    });

    it('Issue #2314: warns when it resumes the row\'s session although a derived record was spoken in later', () => {
      record(A, 1);
      record(B, 2, A);
      record(C, 3, A);
      const log = vi.fn();
      crashRelaunch('free', log).next();
      expect(mockSet).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith('WARN', expect.stringMatching(/WARNING: architect 'main' resumes an older record.*after a failing exit/));
      log.mockClear();
      // A conversation followed to its latest record warns of nothing.
      fs.rmSync(path.join(fakeHome, '.claude', 'projects', encodeClaudeProjectDir(workspace), `${C}.jsonl`));
      crashRelaunch('free', log).next();
      expect(rowSessionId).toBe(B);
      expect(log).not.toHaveBeenCalledWith('WARN', expect.anything());
    });

    it('resumes where the conversation went on when no process holds it, and records that session', () => {
      record(A, 1);
      record(B, 2, A);
      expect(crashRelaunch('free').next()).toEqual({ args: ['--model', 'm', '--resume', B, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
      expect(rowSessionId).toBe(B);
    });

    it('resumes the row\'s session as before when the conversation did not go on and nothing holds it', () => {
      record(A, 1);
      expect(crashRelaunch('free').next()).toEqual({ args: ['--model', 'm', '--resume', A, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
      expect(mockSet).not.toHaveBeenCalled();
    });

    it('Issue #2274: copies the row\'s own session when a process outside every agent holds it, and the row takes the copy', () => {
      record(A, 1);
      const log = vi.fn();
      const relaunch = crashRelaunch({ [A]: 'outside' }, log);
      const next = relaunch.next();
      const id = rowSessionId!;
      expect(id).toMatch(UUID_RE);
      expect(id).not.toBe(A);
      expect(mockSet).toHaveBeenCalledWith(workspace, 'main', id);
      expect(next).toEqual({ args: ['--model', 'm', '--resume', A, '--fork-session', '--session-id', id, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('its session aaaaaaaa… is held by another process (such as Claude Code\'s background daemon)'));
      expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('that process stays alive on session aaaaaaaa…, idle; Codev does not stop it or touch it.'));
    });

    for (const place of ['agent', 'unknown'] as const) {
      it(`Issue #2274: an ordinary agent whose session ${place === 'agent' ? 'another agent\'s process holds' : 'Codev cannot place (Windows, a failed census)'} resumes it plainly, no new record`, () => {
        record(A, 1);
        expect(crashRelaunch({ [A]: place }).next()).toEqual({ args: ['--model', 'm', '--resume', A, ...reporterArgs(workspace, 'main')], env: { BASE: '1' } });
        expect(mockSet).not.toHaveBeenCalled();
        expect(rowSessionId).toBe(A);
      });
    }
  });
});

describe('architect lifecycle reporter injection (Spec 1595)', () => {
  let workspace: string;
  let fakeHome: string;
  let envGuard: { restore: () => void };

  beforeEach(() => {
    envGuard = isolateHarnessEnv();
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'lri-ws-'));
    fakeHome = fs.mkdtempSync(path.join(tmpdir(), 'lri-home-'));
  });

  afterEach(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
    envGuard.restore();
  });

  function writeRole(): void {
    fs.mkdirSync(path.join(workspace, 'codev', 'roles'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'codev', 'roles', 'architect.md'), 'ARCHITECT ROLE');
  }

  function writeArchitect(architect: string): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect } }));
  }

  function reporterCount(args: string[]): number {
    return args.filter(arg => arg === '--settings').length;
  }

  function expectReporterOnce(args: string[]): void {
    expect(reporterCount(args)).toBe(1);
    const at = args.indexOf('--settings');
    expect(args.slice(at, at + 2)).toEqual(reporterArgs(workspace, 'main'));
  }

  it('fresh launch without a role', () => {
    const launch = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], homeDir: fakeHome });
    expectReporterOnce(launch.args);
  });

  it('fresh launch with a role', () => {
    writeRole();
    const launch = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], homeDir: fakeHome });
    expect(launch.args).toContain('--append-system-prompt');
    expectReporterOnce(launch.args);
  });

  it('resume and its fallback', () => {
    writeRole();
    writeSessionFixture(fakeHome, workspace, 'stored-1');
    const launch = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'stored-1', homeDir: fakeHome, hasLiveHolder: () => false,
    });
    expect(launch.resumed).toBe(true);
    expectReporterOnce(launch.args);
    expectReporterOnce(launch.fallback!.args);
  });

  it('crash-loop fallback', () => {
    writeSessionFixture(fakeHome, workspace, 'stored-2');
    const launch = resolveArchitectLaunch({
      workspacePath: workspace, name: 'main', baseArgs: [], storedSessionId: 'stored-2', homeDir: fakeHome, hasLiveHolder: () => false,
    });
    const fallback = buildArchitectCrashLoopFallback({
      workspacePath: workspace, architectName: 'main', storedSessionId: 'stored-2',
      fallback: launch.fallback!, baseEnv: {}, log: vi.fn(),
    });
    expectReporterOnce(fallback.args);
  });

  it('clean-exit fresh rerun', () => {
    const fresh = buildArchitectFreshLaunch({
      workspacePath: workspace, architectName: 'main', baseArgs: [], baseEnv: {}, log: vi.fn(),
    });
    const next = fresh.next();
    expect('args' in next).toBe(true);
    if ('args' in next) expectReporterOnce(next.args);
  });

  it('reconnect restart', () => {
    vi.mocked(getArchitectByName).mockReturnValueOnce(undefined);
    const opts = buildArchitectReconnectRestartOptions({
      workspacePath: workspace, architectName: 'main', cmdParts: ['claude'], cleanEnv: {}, includeFreshLaunch: false, log: vi.fn(),
    });
    expectReporterOnce(opts!.args);
  });

  it('a codex architect carries no reporter, fresh or with a role', () => {
    writeArchitect('codex');
    expect(reporterCount(resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], homeDir: fakeHome }).args)).toBe(0);
    writeRole();
    expect(reporterCount(buildArchitectArgs([], workspace).args)).toBe(0);
  });
});

/**
 * Spec 2410 (SC-REP-2): a Codex architect's launch carries the reporter's declarations and `--no-daemon`
 * exactly when the probe of the program it runs and the trust mark allow, on every architect path that
 * can run Codex (a start, from config or from its record, and the clean-exit rerun). A stand-in program
 * named `codex` answers the probe; nothing runs Codex.
 */
const posixOnly = process.platform === 'win32' ? describe.skip : describe;
posixOnly('a Codex architect\'s reporter (Spec 2410)', () => {
  let workspace: string;
  let codexHome: string;
  let program: string;
  let envGuard: { restore: () => void };
  let savedCodexHome: string | undefined;
  const markFile = () => path.join(lifecycleReporterDir(), CODEX_TRUST_MARK_NAME);
  const declarations = () => codexHookDeclarations(path.join(lifecycleReporterDir(), CODEX_REPORTER_SCRIPT_NAME));
  const expected = () => [...codexDeclarationArgs(declarations()), '--no-daemon'];

  function trust(): void {
    fs.mkdirSync(lifecycleReporterDir(), { recursive: true });
    fs.writeFileSync(markFile(), JSON.stringify({ homes: { [codexHome]: { declarations: codexDeclarationsHash(declarations()), at: 1 } } }));
  }

  /** The reporter's arguments in `args`, once, in order, at the end. */
  function expectDeclarationsOnce(args: string[]): void {
    const want = expected();
    expect(args.filter(arg => arg === '--no-daemon')).toHaveLength(1);
    expect(args.slice(-want.length)).toEqual(want);
  }

  beforeEach(async () => {
    envGuard = isolateHarnessEnv();
    savedCodexHome = process.env.CODEX_HOME;
    workspace = fs.mkdtempSync(path.join(tmpdir(), 'lri-codex-ws-'));
    codexHome = path.join(workspace, 'codex-home');
    process.env.CODEX_HOME = codexHome;
    const bin = fs.mkdtempSync(path.join(tmpdir(), 'lri-codex-bin-'));
    program = path.join(bin, 'codex');
    writeNodeScript(program, `const a = process.argv.slice(2);
if (a[0] === 'features') process.stdout.write('hooks stable true\\ndaemon_auto_start stable true\\n');
if (a[0] === '--help') process.stdout.write('      --no-daemon   no shared server\\n');
`);
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: program } }));
    probeCodexFeaturesInThisTest();
    await readyReporterProbe(CODEX_HARNESS, program);
  });

  afterEach(() => {
    runTestResets();
    fs.rmSync(markFile(), { force: true });
    fs.rmSync(path.dirname(program), { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    if (savedCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = savedCodexHome;
    envGuard.restore();
  });

  /** No reporter argument and no hash: the launch is today's (its role's `-c` stays). */
  function expectToday(launch: { args: string[]; env: Record<string, string> }): void {
    expect(launch.args.filter(arg => arg.startsWith('hooks.') || arg === '--no-daemon')).toEqual([]);
    expect(launch.env).not.toHaveProperty(CODEX_DECLARATIONS_ENV);
  }

  it('untrusted: a start is exactly today\'s, with no Codex flag added', () => {
    const launch = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: ['--model', 'x'] });
    expect(launch.args.slice(0, 2)).toEqual(['--model', 'x']);
    expectToday(launch);
  });

  it('trusted: a start from config carries the declarations and --no-daemon once, and the hash', () => {
    trust();
    const launch = resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: ['--model', 'x'] });
    expect(launch.args.slice(0, 2)).toEqual(['--model', 'x']);
    expectDeclarationsOnce(launch.args);
    expect(launch.env[CODEX_DECLARATIONS_ENV]).toBe(codexDeclarationsHash(declarations()));
  });

  it('trusted: a start from its record asks the probe of the record\'s program, whatever config says now', () => {
    trust();
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: 'claude' } }));
    const spec: ArchitectLaunchSpec = {
      record: { profile: 'default', command: [program], harness: 'codex' },
      provider: CODEX_HARNESS,
      currentProvider: () => CODEX_HARNESS,
    };
    expectDeclarationsOnce(resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], launch: spec }).args);
    // A record whose program was never probed: today's launch.
    const other: ArchitectLaunchSpec = { ...spec, record: { ...spec.record, command: [`${program}-other`] } };
    expectToday(resolveArchitectLaunch({ workspacePath: workspace, name: 'main', baseArgs: [], launch: other }));
  });

  it('trusted: the clean-exit rerun carries them too', () => {
    trust();
    const next = buildArchitectFreshLaunch({ workspacePath: workspace, architectName: 'main', baseArgs: [], baseEnv: { KEEP: '1' }, log: vi.fn() }).next();
    expect(next !== null && 'args' in next).toBe(true);
    if (next !== null && 'args' in next) {
      expectDeclarationsOnce(next.args);
      expect(next.env).toMatchObject({ KEEP: '1', [CODEX_DECLARATIONS_ENV]: codexDeclarationsHash(declarations()) });
    }
  });

  it('a Claude Code architect beside it is unchanged by the mark', () => {
    trust();
    const args = buildArchitectArgs([], workspace, CLAUDE_HARNESS, 'main').args;
    expect(args).not.toContain('--no-daemon');
    expect(args).toContain('--settings');
  });
});
