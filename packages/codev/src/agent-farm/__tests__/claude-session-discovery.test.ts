/**
 * Tests for Claude session discovery via on-disk jsonl introspection.
 *
 * Issue #829 — conversation resume.
 * Issue #1145 — verifySessionOwnership: a stored session id is only resumable
 * while its jsonl still exists for the workspace's cwd.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  encodeClaudeProjectDir,
  findLatestSessionId,
  verifySessionOwnership,
} from '../utils/claude-session-discovery.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

describe('encodeClaudeProjectDir', () => {
  it('replaces / with -', () => {
    expect(encodeClaudeProjectDir('/Users/x/repo')).toBe('-Users-x-repo');
  });

  it('replaces . with -', () => {
    expect(encodeClaudeProjectDir('/Users/x/repo/.builders/pir-1')).toBe(
      '-Users-x-repo--builders-pir-1',
    );
  });

  it('leaves dashes in the source path untouched', () => {
    expect(encodeClaudeProjectDir('/Users/x/repo/pir-1298')).toBe(
      '-Users-x-repo-pir-1298',
    );
  });

  it('handles paths with multiple dots and slashes', () => {
    expect(encodeClaudeProjectDir('/a/b.c/.d.e/f')).toBe('-a-b-c--d-e-f');
  });

  // Issue #2066: each expected folder name below is the one Claude Code 2.1.336
  // itself wrote (macOS, isolated HOME, 2026-12-03), copied verbatim: `claude -p
  // … --session-id <id>` was run in each directory, unauthenticated, and the
  // folder holding `<id>.jsonl` read back. None is computed by the code under test.
  describe('matches the folders Claude Code 2.1.336 wrote (Issue #2066)', () => {
    const MEASURED: Array<[name: string, cwd: string, folder: string]> = [
      ['underscore',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/u_s',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-u-s'],
      ['space',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/s p',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-s-p'],
      ['plus',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/p+p',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-p-p'],
      ['at',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/a@b',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-a-b'],
      ['e-acute NFC',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/c\u00e9',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-c-'],
      ['e-acute NFD',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/de\u0301',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-d-'],
      ['combined',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/u_s sp+p@a\u00e9',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-u-s-sp-p-a-'],
      ['u-umlaut',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/\u00fcber',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2--ber'],
      ['cjk',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/\u6f22x',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2--x'],
      ['emoji (astral)',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/x\u{1F600}y',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-x--y'],
      ['tilde/paren/hash/pct/eq/comma/quote',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/t~(h#)%=,\'q',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-t--h------q'],
      ['dash/dot/digits/upper',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/Ab-9.Z',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-Ab-9-Z'],
      ['long (240 chars)',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas2/LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas2-LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL-8w0311'],
      ['200 characters',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas3/LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas3-LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL'],
      ['201 characters',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas3/LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas3-LLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL-9glovy'],
      ['over 200 with NFD',
        '/private/tmp/claude-501/s/447406041798/scratchpad/meas3/e\u0301MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM',
        '-private-tmp-claude-501-s-447406041798-scratchpad-meas3--MMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMMM-w0cp1b'],
    ];

    it.each(MEASURED)('%s', (_name, cwd, folder) => {
      expect(encodeClaudeProjectDir(cwd)).toBe(folder);
    });
  });

  describe('on Windows (Spec 1658)', () => {
    beforeEach(() => forceHostPlatform('win32'));

    it('replaces the drive colon and backslashes with -', () => {
      expect(encodeClaudeProjectDir('C:\\Users\\x\\repo')).toBe('C--Users-x-repo');
    });

    it('replaces every non-alphanumeric character, as Claude does', () => {
      expect(encodeClaudeProjectDir('C:\\Users\\RUNNER~1\\my_repo\\.builders\\pir-1')).toBe(
        'C--Users-RUNNER-1-my-repo--builders-pir-1',
      );
    });

    it('encodes a forward-slash Windows path the same way', () => {
      expect(encodeClaudeProjectDir('C:/Users/x/repo')).toBe('C--Users-x-repo');
    });
  });
});

describe('claude session discovery', () => {
  let fakeHome: string;
  let projectsRoot: string;

  beforeEach(() => {
    fakeHome = mkdtempSync(join(tmpdir(), 'csd-test-'));
    projectsRoot = join(fakeHome, '.claude', 'projects');
    mkdirSync(projectsRoot, { recursive: true });
  });

  afterEach(() => {
    rmSync(fakeHome, { recursive: true, force: true });
  });

  function writeSession(absPath: string, uuid: string, mtime: number): void {
    const dir = join(projectsRoot, encodeClaudeProjectDir(absPath));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${uuid}.jsonl`);
    writeFileSync(file, `{"sessionId":"${uuid}"}\n`, 'utf-8');
    const t = mtime / 1000;
    utimesSync(file, t, t);
  }

  describe('findLatestSessionId', () => {
    it('returns the newest session UUID by mtime', () => {
      const worktree = '/Users/x/repo/.builders/pir-1';
      writeSession(worktree, 'old-uuid', 1_000_000_000_000);
      writeSession(worktree, 'newest-uuid', 1_700_000_000_000);
      writeSession(worktree, 'middle-uuid', 1_400_000_000_000);
      expect(findLatestSessionId(worktree, { homeDir: fakeHome })).toBe('newest-uuid');
    });

    it('returns null when the project dir does not exist', () => {
      expect(findLatestSessionId('/nonexistent/path', { homeDir: fakeHome })).toBeNull();
    });

    it('returns null when the project dir exists but contains no jsonl files', () => {
      const worktree = '/Users/x/repo/.builders/pir-2';
      const dir = join(projectsRoot, encodeClaudeProjectDir(worktree));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'memory'), 'not a jsonl', 'utf-8');
      expect(findLatestSessionId(worktree, { homeDir: fakeHome })).toBeNull();
    });

    it('ignores non-jsonl files and subdirectories', () => {
      const worktree = '/Users/x/repo/.builders/pir-3';
      const dir = join(projectsRoot, encodeClaudeProjectDir(worktree));
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(dir, 'some-uuid'), { recursive: true });
      writeFileSync(join(dir, 'history.txt'), 'text', 'utf-8');
      writeSession(worktree, 'the-uuid', 1_500_000_000_000);
      expect(findLatestSessionId(worktree, { homeDir: fakeHome })).toBe('the-uuid');
    });

    it('returns the single jsonl when only one exists', () => {
      const worktree = '/Users/x/repo/.builders/pir-4';
      writeSession(worktree, 'only-uuid', 1_500_000_000_000);
      expect(findLatestSessionId(worktree, { homeDir: fakeHome })).toBe('only-uuid');
    });
  });

  describe('verifySessionOwnership (Issue #1145)', () => {
    it('accepts a session whose jsonl exists for the workspace cwd', () => {
      const worktree = '/Users/x/repo/ws-1';
      writeSession(worktree, 'owned-uuid', 1_500_000_000_000);
      expect(verifySessionOwnership(worktree, 'owned-uuid', { homeDir: fakeHome })).toBe(true);
    });

    it('rejects a session id with no jsonl on disk (stale stored id)', () => {
      const worktree = '/Users/x/repo/ws-2';
      mkdirSync(join(projectsRoot, encodeClaudeProjectDir(worktree)), { recursive: true });
      expect(verifySessionOwnership(worktree, 'gone-uuid', { homeDir: fakeHome })).toBe(false);
    });

    it('rejects a session id whose jsonl lives under a different cwd', () => {
      const worktree = '/Users/x/repo/ws-3';
      writeSession('/Users/x/repo/other-ws', 'other-uuid', 1_500_000_000_000);
      expect(verifySessionOwnership(worktree, 'other-uuid', { homeDir: fakeHome })).toBe(false);
    });

    // Issue #2066: the hash on a folder name over 200 characters is reverse-engineered
    // (Claude Code 2.1.336). A release that hashes differently leaves the computed
    // folder absent, and that must read as "no stored conversation" (a fresh
    // launch), never as an error.
    it('a long cwd whose folder carries another hash is no stored conversation, not an error', () => {
      const worktree = '/Users/x/' + 'L'.repeat(250);
      const theirs = encodeClaudeProjectDir(worktree).slice(0, 200) + '-otherhash';
      mkdirSync(join(projectsRoot, theirs), { recursive: true });
      writeFileSync(join(projectsRoot, theirs, 'their-uuid.jsonl'), '{}\n', 'utf-8');
      expect(verifySessionOwnership(worktree, 'their-uuid', { homeDir: fakeHome })).toBe(false);
      expect(findLatestSessionId(worktree, { homeDir: fakeHome })).toBeNull();
    });

    it('accepts a session stored under the physical form of a symlinked cwd', () => {
      // macOS: os.tmpdir() is /var/... which is a symlink to /private/var/....
      // Claude keys the store by its process cwd (physical form); the caller
      // may hold the logical form. Both must verify.
      const logicalDir = mkdtempSync(join(tmpdir(), 'csd-sym-'));
      try {
        const physicalDir = realpathSync(logicalDir);
        writeSession(physicalDir, 'sym-uuid', 1_500_000_000_000);
        expect(verifySessionOwnership(logicalDir, 'sym-uuid', { homeDir: fakeHome })).toBe(true);
      } finally {
        rmSync(logicalDir, { recursive: true, force: true });
      }
    });
  });
});

// Issue #832 introduced the stored-UUID spawn/revive path for architects;
// Issue #1145 removed the architect-side jsonl-discovery fallback entirely.
// findLatestSessionId (above) now serves builder resume only.
