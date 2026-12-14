/**
 * Spec 2104 (plan phase 3): what an export selects, function by function, over scratch
 * databases, git workspaces and homes. No CLI and no Tower: the command (phase 4) composes
 * these.
 *
 * - Rows (X4, C8): exact columns per table, nothing runtime or derived, the held-mail count,
 *   the copy state, and a read-only handle.
 * - Walk (X2): each exclusion, git-checked dependency folders per repository, credential files
 *   reported with whether git tracks them, links kept as links, special files named.
 * - Conversations (X5): the per-session rule over synthetic transcripts.
 * - Trust (F2) and source identity: only the booleans, and only the two Tower fields.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { openDatabase } from '../../lib/sqlite.js';
import {
  EXPORT_COLUMNS, NotKnownWorkspaceError, harnessFromCommand, readExportRows,
} from '../lib/workspace-export/rows.js';
import {
  ExcludePatternError, WalkGitError, walkWorkspace, type WalkResult,
} from '../lib/workspace-export/walk.js';
import {
  knownConversationPaths, readTranscriptCwds, selectConversations,
} from '../lib/workspace-export/conversations.js';
import { readTrustFlags } from '../lib/claude-trust.js';
import { readSourceIdentity } from '../lib/cloud-config.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';

const onWindows = process.platform === 'win32';
/** Permission tests need a user that file modes bind (not root) and POSIX modes. */
const modesDoNotBind = onWindows || process.getuid?.() === 0;

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'spec-2104-selection-'));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

// ============================================================================
// Rows
// ============================================================================

describe('Spec 2104 export rows (X4, C8)', () => {
  const WS = '/work/repo';
  const OTHER = '/work/other';
  const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
  const OPS_SESSION = '22222222-2222-4222-8222-222222222222';
  const CRON_CANARY = 'CANARY-cron-last-output-7f3a';
  let dbPath: string;

  function seed(setup?: (db: Database.Database) => void): void {
    dbPath = join(scratch, 'global.db');
    const db = new Database(dbPath);
    // One commit for it all. Each statement used to be its own, dozens of them, and each waits for the
    // disk: on a busy Windows runner one seed ran past 30 s (#2277).
    db.exec('BEGIN');
    db.exec(GLOBAL_SCHEMA);
    db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at, address_name) VALUES (?, 'repo', '2026-12-01 00:00:00', 'myrepo')").run(WS);
    db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'other')").run(OTHER);
    const architect = db.prepare('INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id, imported_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    architect.run(WS, 'main', 4242, 4300, 'claude --dangerously-skip-permissions', '2026-12-01T00:00:00.000Z', 'term-main', MAIN_SESSION, null);
    architect.run(WS, 'ops', 4243, 4301, 'claude', '2026-12-01T00:01:00.000Z', 'term-ops', OPS_SESSION, null);
    architect.run(WS, 'cx', 4244, 4302, '/opt/homebrew/bin/codex --full-auto', '2026-12-01T00:02:00.000Z', 'term-cx', null, null);
    architect.run(OTHER, 'main', 1, 1, 'claude', '2026-12-01T00:00:00.000Z', null, null, null);
    db.prepare(`INSERT INTO builders (workspace_path, id, name, port, pid, status, phase, worktree, branch, type, task_text, protocol_name, issue_number, terminal_id, spawned_by_architect, started_at, updated_at, imported_from)
      VALUES (?, 'spir-7', 'Spec 7', 4400, 5151, 'implementing', 'implement', ?, 'builder/spir-7', 'spec', 'Build it', 'spir', '7', 'term-b', 'main', '2026-12-01T01:00:00.000Z', '2026-12-01T02:00:00.000Z', ?)`)
      .run(WS, `${WS}/.builders/spir-7`, JSON.stringify({ towerId: null, towerSlug: null, hostname: 'h', exportedAt: '2026-11-01T00:00:00.000Z' }));
    db.prepare("INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'bugfix-9', 'Bug 9', ?, 'builder/bugfix-9')")
      .run(WS, `${WS}/.builders/bugfix-9`);
    db.prepare("INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'spir-1', 'x', '/work/other/.builders/spir-1', 'b')").run(OTHER);
    const cron = db.prepare('INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, last_output, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)');
    cron.run('c1', WS, 'nightly', 1_700_000_000, 'success', CRON_CANARY, 1);
    cron.run('c2', WS, 'backup', null, null, null, 0);
    cron.run('c3', OTHER, 'theirs', null, null, null, 1);
    const mail = db.prepare("INSERT INTO mailbox (id, workspace_path, to_agent, body, formatted_message, status, created_at, updated_at) VALUES (?, ?, 'main', 'b', 'f', ?, 1, 1)");
    mail.run('m1', WS, 'held');
    mail.run('m2', WS, 'held');
    mail.run('m3', WS, 'delivered');
    mail.run('m4', OTHER, 'held');
    setup?.(db);
    db.exec('COMMIT');
    db.close();
  }

  function carried(entries: Record<string, string[]>): Map<string, Map<string, number>> {
    return new Map(Object.entries(entries).map(([cwd, ids]) => [cwd, new Map(ids.map((id) => [id, 100]))]));
  }

  it('carries exactly the listed columns of the four tables, for this workspace only', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, { carriedSessions: carried({ [WS]: [MAIN_SESSION, OPS_SESSION] }) });
      expect(Object.keys(read.rows)).toEqual(['known_workspaces', 'architect', 'builders', 'cron_tasks']);
      expect(read.rows.known_workspaces).toEqual({ workspace_path: WS, name: 'repo', address_name: 'myrepo' });
      expect(Object.keys(read.rows.known_workspaces)).toEqual([...EXPORT_COLUMNS.known_workspaces]);
      for (const row of read.rows.architect) expect(Object.keys(row)).toEqual([...EXPORT_COLUMNS.architect]);
      for (const row of read.rows.builders) expect(Object.keys(row)).toEqual([...EXPORT_COLUMNS.builders]);
      for (const row of read.rows.cron_tasks) expect(Object.keys(row)).toEqual(['task_name', 'enabled']);

      expect(read.rows.architect.map((a) => a.id)).toEqual(['main', 'cx', 'ops']);
      expect(read.rows.architect[0]).toEqual({
        id: 'main', session_id: MAIN_SESSION, cmd: 'claude --dangerously-skip-permissions', started_at: '2026-12-01T00:00:00.000Z',
      });
      expect(read.rows.builders.map((b) => b.id)).toEqual(['spir-7', 'bugfix-9']);
      expect(read.rows.builders.every((b) => b.workspace_path === WS)).toBe(true);
      expect(read.rows.cron_tasks).toEqual([{ task_name: 'backup', enabled: 0 }, { task_name: 'nightly', enabled: 1 }]);

      const json = JSON.stringify(read.rows);
      for (const absent of [CRON_CANARY, 'term-main', 'term-b', '4242', '5151', 'imported_from', 'last_run', 'hostname', OTHER]) {
        expect(json).not.toContain(absent);
      }
    } finally {
      db.close();
    }
  });

  it('counts the held mail that stays behind, and reports a workspace that is not a copy', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, { carriedSessions: new Map() });
      expect(read.heldMail).toBe(2);
      expect(read.copyOf).toBeNull();
    } finally {
      db.close();
    }
  });

  it('reports the copy state of a workspace that is itself an uncut import', () => {
    seed((db) => {
      db.prepare(`INSERT INTO workspace_imports (workspace_path, source, exported_at, imported_at, archive_sha256, conversation_folders)
        VALUES (?, ?, '2026-11-30T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ?, '[]')`)
        .run(WS, JSON.stringify({ towerId: 't-1', towerSlug: 'studio', hostname: 'studio.invalid' }), 'a'.repeat(64));
    });
    const db = openDatabase(dbPath, { readonly: true });
    try {
      expect(readExportRows(db, WS, { carriedSessions: new Map() }).copyOf).toEqual({
        towerId: 't-1', towerSlug: 'studio', hostname: 'studio.invalid', exportedAt: '2026-11-30T00:00:00.000Z',
      });
    } finally {
      db.close();
    }
  });

  it('C8: leaves out a session-capable sibling with no carried session and names how to add it again', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, { carriedSessions: carried({ [WS]: [MAIN_SESSION] }) });
      expect(read.rows.architect.map((a) => a.id)).toEqual(['main', 'cx']);
      expect(read.leftOut).toHaveLength(1);
      expect(read.leftOut[0].id).toBe('ops');
      expect(read.leftOut[0].reason).toContain('afx workspace add-architect --name ops');
      const ops = read.agents.find((a) => a.id === 'ops')!;
      expect(ops).toMatchObject({ kind: 'architect', harness: 'claude', carried: false, sessions: 0 });
      expect(ops.reason).toContain('not imported');
    } finally {
      db.close();
    }
  });

  it('C8: keeps main with a NULL session when its conversation is not carried', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, { carriedSessions: carried({ [WS]: [OPS_SESSION] }) });
      const main = read.rows.architect.find((a) => a.id === 'main')!;
      expect(main.session_id).toBeNull();
      expect(read.rows.architect.find((a) => a.id === 'ops')!.session_id).toBe(OPS_SESSION);
      expect(read.agents.find((a) => a.id === 'main')).toMatchObject({ carried: false, reason: 'its session was not among the carried transcripts; it starts fresh' });
    } finally {
      db.close();
    }
  });

  it('C8: keeps a sibling on a harness without the session capability, starting fresh', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, { carriedSessions: carried({ [WS]: [MAIN_SESSION, OPS_SESSION] }) });
      expect(read.rows.architect.find((a) => a.id === 'cx')).toMatchObject({ session_id: null });
      expect(read.agents.find((a) => a.id === 'cx')).toMatchObject({
        harness: 'codex', carried: false, reason: 'codex conversations are not carried; it starts fresh',
      });
    } finally {
      db.close();
    }
  });

  it('reports one line per builder, by whether transcripts for its worktree were carried', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      const read = readExportRows(db, WS, {
        carriedSessions: carried({ [`${WS}/.builders/spir-7`]: ['s-a', 's-b'] }),
      });
      expect(read.agents.filter((a) => a.kind === 'builder')).toEqual([
        { kind: 'builder', id: 'spir-7', harness: 'claude', carried: true, sessions: 2, reason: null },
        { kind: 'builder', id: 'bugfix-9', harness: 'unknown', carried: false, sessions: 0, reason: 'no conversation found for this worktree' },
      ]);
    } finally {
      db.close();
    }
  });

  it('the handle is read-only: a write through it throws, and a writable handle is refused', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      readExportRows(db, WS, { carriedSessions: new Map() });
      expect(() => db.prepare('DELETE FROM architect').run()).toThrow(/readonly/i);
    } finally {
      db.close();
    }
    const writable = openDatabase(dbPath);
    try {
      expect(() => readExportRows(writable, WS, { carriedSessions: new Map() })).toThrow(/read-only database handle/);
    } finally {
      writable.close();
    }
  });

  it('an unknown workspace names afx workspace list', () => {
    seed();
    const db = openDatabase(dbPath, { readonly: true });
    try {
      expect(() => readExportRows(db, '/work/nowhere', { carriedSessions: new Map() })).toThrow(NotKnownWorkspaceError);
      expect(() => readExportRows(db, '/work/nowhere', { carriedSessions: new Map() })).toThrow(/afx workspace list/);
    } finally {
      db.close();
    }
  });

  it.each([
    ['claude --dangerously-skip-permissions', 'claude', true],
    ['/Users/x/.local/bin/claude', 'claude', true],
    ['/opt/homebrew/bin/codex --full-auto', 'codex', false],
    ['gemini --yolo', 'gemini', false],
    ['opencode', 'opencode', false],
    ['my-agent --flag', 'claude', true],
  ])('harnessFromCommand(%s) is %s, session-capable %s', (cmd, name, sessionCapable) => {
    expect(harnessFromCommand(cmd)).toEqual({ name, sessionCapable });
  });
});

// ============================================================================
// Walk
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 workspace walk (X2)', () => {
  let ws: string;

  beforeAll(() => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  function git(cwd: string, ...args: string[]): string {
    return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  }

  function file(rel: string, content: string): void {
    const abs = join(ws, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }

  /** A repository with a worktree, every kind of exclusion, a link out and a FIFO. */
  function buildWorkspace(): void {
    ws = join(scratch, 'ws');
    mkdirSync(ws);
    git(ws, 'init', '-q');
    file('.gitignore', 'node_modules/\nbuild/\ndist\n.builders/\n*.tar.gz\n');
    file('src/index.ts', 'export {};\n');
    file('src/coverage/report.txt', 'not ignored, so kept\n');
    file('build/tracked.txt', 'tracked under an ignored name\n');
    file('secrets/server.pem', 'PEM-CANARY\n');
    file('README.md', 'readme\n');
    git(ws, 'add', '.gitignore', 'src', 'README.md');
    git(ws, 'add', '-f', 'build/tracked.txt', 'secrets/server.pem');
    git(ws, 'commit', '-qm', 'init');
    git(ws, 'worktree', 'add', '-q', '.builders/w1', '-b', 'w1');

    file('node_modules/pkg/index.js', '0123456789');
    file('node_modules/pkg/lib/a.js', 'abcde');
    file('dist/bundle.js', 'xyz');
    file('id_rsa', 'KEY-CANARY\n');
    file('id_rsa.pub', 'ssh-ed25519 AAAA public\n');
    file('.npmrc', '//registry.npmjs.org/:_authToken=NPM-CANARY\n');
    file('pkg/.npmrc', 'registry=https://registry.example.invalid/\n');
    file('.env', 'ENV-CANARY=1\n');
    file('.env.local', 'ENV-LOCAL-CANARY=1\n');
    file('app/.env.production', 'P=1\n');
    file('.envrc', 'export ENVRC=1\n');
    file('logs/app.log', 'log\n');
    file('logs/keep.txt', 'kept\n');
    file('scratch/temp/x.txt', 'scratch\n');
    file('codev/state/thread.md', 'gitignored state travels\n');
    file('.builders/w1/node_modules/dep/x.js', '1234');
    file('.builders/w1/notes.txt', 'worktree file\n');
    file('out.codev-workspace.tar.gz', 'the archive being written');
    symlinkSync('/etc', join(ws, 'link-out'));
    symlinkSync('src/index.ts', join(ws, 'link-in'));
    execFileSync('mkfifo', [join(ws, 'pipe')]);
  }

  function walk(opts: Partial<Parameters<typeof walkWorkspace>[1]> = {}): WalkResult {
    return walkWorkspace(ws, {
      includeEnv: false, exclude: [], outputPath: join(ws, 'out.codev-workspace.tar.gz'), ...opts,
    });
  }

  const pathsOf = (result: WalkResult) => result.entries.map((e) => e.relPath);

  it('excludes git-ignored dependency folders with their byte totals, and keeps a tracked build/', () => {
    buildWorkspace();
    const result = walk();
    const paths = pathsOf(result);
    expect(result.folders).toEqual([
      { path: '.builders/w1/node_modules', bytes: 4, partial: false },
      { path: 'dist', bytes: 3, partial: false },
      { path: 'node_modules', bytes: 15, partial: false },
    ]);
    expect(paths).toContain('build/tracked.txt');
    expect(paths).toContain('src/coverage/report.txt');
    expect(paths.some((p) => p.startsWith('node_modules') || p.startsWith('dist'))).toBe(false);
  });

  it('asks each worktree its own ignore rules: a worktree under an ignored .builders/ keeps its tracked build/', () => {
    buildWorkspace();
    const paths = pathsOf(walk());
    expect(paths).toContain('.builders/w1/build/tracked.txt');
    expect(paths).toContain('.builders/w1/.git');
    expect(paths).toContain('.builders/w1/notes.txt');
    expect(paths).not.toContain('.builders/w1/node_modules');
  });

  it('carries .git and gitignored files such as codev/state/', () => {
    buildWorkspace();
    const paths = pathsOf(walk());
    expect(paths).toContain('.git');
    expect(paths).toContain('.git/HEAD');
    expect(paths).toContain('codev/state/thread.md');
  });

  it('leaves out each untracked credential file and carries each tracked one, reporting which', () => {
    buildWorkspace();
    const result = walk();
    // The worktree checks out the same commit, so it holds its own tracked copy of the key.
    expect(result.credentialFiles).toEqual([
      { path: '.builders/w1/secrets/server.pem', rule: '*.pem', tracked: true },
      { path: '.npmrc', rule: '.npmrc holding _authToken', tracked: false },
      { path: 'id_rsa', rule: 'id_rsa*', tracked: false },
      { path: 'secrets/server.pem', rule: '*.pem', tracked: true },
    ]);
    const paths = pathsOf(result);
    for (const p of ['.npmrc', 'id_rsa']) expect(paths).not.toContain(p);
    // Tracked: its content is in .git already, so the working copy travels too.
    for (const p of ['secrets/server.pem', '.builders/w1/secrets/server.pem']) expect(paths).toContain(p);
    expect(paths).toContain('id_rsa.pub');
    expect(paths).toContain('pkg/.npmrc');
  });

  it('leaves .env* files out and names them, or carries and names them with includeEnv', () => {
    buildWorkspace();
    const without = walk();
    expect(without.envFiles).toEqual([
      { path: '.env', included: false, tracked: false },
      { path: '.env.local', included: false, tracked: false },
      { path: '.envrc', included: false, tracked: false },
      { path: 'app/.env.production', included: false, tracked: false },
    ]);
    expect(pathsOf(without).filter((p) => p.includes('.env'))).toEqual([]);

    const withEnv = walk({ includeEnv: true });
    expect(withEnv.envFiles.every((e) => e.included)).toBe(true);
    expect(pathsOf(withEnv)).toEqual(expect.arrayContaining(['.env', '.env.local', '.envrc', 'app/.env.production']));
  });

  it('carries a .env* file git tracks without includeEnv, in the workspace and in a builder worktree', () => {
    buildWorkspace();
    file('.env.example', 'KEY=\n');
    git(ws, 'add', '.env.example');
    git(ws, 'commit', '-qm', 'example');
    git(join(ws, '.builders', 'w1'), 'merge', '-q', '--ff-only', 'main');
    const result = walk();
    expect(result.envFiles.filter((e) => e.tracked)).toEqual([
      { path: '.builders/w1/.env.example', included: true, tracked: true },
      { path: '.env.example', included: true, tracked: true },
    ]);
    expect(pathsOf(result).filter((p) => p.includes('.env'))).toEqual(['.builders/w1/.env.example', '.env.example']);
    // In write order: the folder before its contents.
    expect(pathsOf(result).indexOf('.builders/w1')).toBeLessThan(pathsOf(result).indexOf('.builders/w1/.env.example'));
  });

  it('names each .env link and what its target does; with includeEnv a builder folder\'s link and its target both travel', () => {
    buildWorkspace();
    file('config/dev-settings', 'D=1\n');
    writeFileSync(join(scratch, 'outside.env'), 'OUTSIDE=1\n');
    symlinkSync(join('..', '..', '.env'), join(ws, '.builders', 'w1', '.env'));
    symlinkSync(join('config', 'dev-settings'), join(ws, '.env.dev'));
    symlinkSync(join(scratch, 'outside.env'), join(ws, '.env.shared'));
    symlinkSync('nowhere', join(ws, 'app', '.env.gone'));

    expect(walk().envLinks).toEqual([
      { path: '.builders/w1/.env', linkTarget: '../../.env', target: 'left-out', targetPath: '.env' },
      { path: '.env.dev', linkTarget: 'config/dev-settings', target: 'carried', targetPath: 'config/dev-settings' },
      { path: '.env.shared', linkTarget: join(scratch, 'outside.env'), target: 'outside', targetPath: null },
      { path: 'app/.env.gone', linkTarget: 'nowhere', target: 'missing', targetPath: null },
    ]);
    // The links travel either way; with includeEnv the target of the builder folder's link travels too.
    const withEnv = walk({ includeEnv: true });
    expect(withEnv.envLinks[0]).toEqual({ path: '.builders/w1/.env', linkTarget: '../../.env', target: 'carried', targetPath: '.env' });
    expect(pathsOf(withEnv)).toEqual(expect.arrayContaining(['.env', '.builders/w1/.env', '.env.dev', '.env.shared', 'app/.env.gone']));
    expect(withEnv.entries.find((e) => e.relPath === '.builders/w1/.env')).toMatchObject({ type: 'symlink' });
  });

  it('applies --exclude patterns gitignore-style and names what they matched', () => {
    buildWorkspace();
    const result = walk({ exclude: ['*.log', 'scratch/temp/'] });
    expect(result.patternExcluded).toEqual([
      { path: 'logs/app.log', pattern: '*.log' },
      { path: 'scratch/temp', pattern: 'scratch/temp/' },
    ]);
    const paths = pathsOf(result);
    expect(paths).toContain('logs/keep.txt');
    expect(paths).toContain('scratch');
    expect(paths.some((p) => p.startsWith('scratch/temp'))).toBe(false);
  });

  it('refuses an --exclude pattern it cannot apply', () => {
    buildWorkspace();
    expect(() => walk({ exclude: ['!keep.txt'] })).toThrow(ExcludePatternError);
    expect(() => walk({ exclude: ['   '] })).toThrow(ExcludePatternError);
  });

  it('keeps symbolic links as links, never following one out of the workspace', () => {
    buildWorkspace();
    const result = walk();
    expect(result.entries.find((e) => e.relPath === 'link-out')).toMatchObject({ type: 'symlink' });
    expect(result.entries.find((e) => e.relPath === 'link-in')).toMatchObject({ type: 'symlink' });
    expect(pathsOf(result).some((p) => p.startsWith('link-out/'))).toBe(false);
  });

  it('skips and names a FIFO, and skips the output file', () => {
    buildWorkspace();
    const result = walk();
    expect(result.special).toEqual([{ path: 'pipe', kind: 'FIFO' }]);
    expect(result.outputFileSkipped).toBe(true);
    expect(pathsOf(result)).not.toContain('pipe');
    expect(pathsOf(result)).not.toContain('out.codev-workspace.tar.gz');
  });

  it('stops, naming the repository, when git cannot say which folders it ignores', () => {
    buildWorkspace();
    file('vendor/broken/.git', 'gitdir: /nonexistent/spec-2104/gitdir\n');
    file('vendor/broken/node_modules/x.js', 'x');
    expect(() => walk()).toThrow(WalkGitError);
    expect(() => walk()).toThrow(/vendor\/broken/);
  });

  it.skipIf(modesDoNotBind)('an excluded folder that cannot be read in full reports a partial byte total', () => {
    buildWorkspace();
    file('node_modules/locked/inner.js', 'hidden');
    chmodSync(join(ws, 'node_modules', 'locked'), 0o000);
    try {
      expect(walk().folders.find((f) => f.path === 'node_modules')).toEqual({ path: 'node_modules', bytes: 15, partial: true });
    } finally {
      chmodSync(join(ws, 'node_modules', 'locked'), 0o755);
    }
  });

  it('lists every folder before its contents, with each file\'s size', () => {
    buildWorkspace();
    const result = walk();
    const index = new Map(result.entries.map((e, i) => [e.relPath, i]));
    for (const [i, entry] of result.entries.entries()) {
      const parent = entry.relPath.split('/').slice(0, -1).join('/');
      if (parent !== '') expect(index.get(parent)).toBeLessThan(i);
    }
    expect(result.entries.find((e) => e.relPath === 'README.md')).toMatchObject({ type: 'file', size: 7 });
  });
});

// ============================================================================
// Conversations
// ============================================================================

describe.skipIf(onWindows)('Spec 2104 conversation selection (X5)', () => {
  let projects: string;
  let root: string;

  beforeEach(() => {
    projects = join(scratch, 'home', '.claude', 'projects');
    mkdirSync(projects, { recursive: true });
    root = join(scratch, 'paths');
  });

  /** Write a synthetic transcript: one record per cwd value given (undefined: a record with no cwd). */
  function transcript(folderOf: string, session: string, cwds: (string | undefined)[], tail = ''): string {
    const dir = join(projects, encodeClaudeProjectDir(folderOf));
    mkdirSync(dir, { recursive: true });
    const lines = cwds.map((cwd, i) => JSON.stringify(cwd === undefined ? { type: 'summary', n: i } : { type: 'user', cwd, n: i }));
    const file = join(dir, `${session}.jsonl`);
    writeFileSync(file, lines.map((l) => `${l}\n`).join('') + tail);
    return file;
  }

  it('the /x/ws vs /x/ws-other prefix pair: only the workspace\'s own sessions travel', () => {
    const ws = `${root}/x/ws`;
    transcript(ws, 's-ws', [ws, ws]);
    transcript(`${root}/x/ws-other`, 's-other', [`${root}/x/ws-other`]);
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.entries.map((e) => e.relPath)).toEqual([
      encodeClaudeProjectDir(ws),
      `${encodeClaudeProjectDir(ws)}/s-ws.jsonl`,
    ]);
    expect(sel.uncarried).toEqual([{ folder: encodeClaudeProjectDir(`${root}/x/ws-other`), session: 's-other', reason: 'outside' }]);
    expect([...sel.sessionsByCwd.keys()]).toEqual([ws]);
  });

  it('the /x/a.b vs /x/a-b collision in one folder: a session travels by its cwd, and the folder\'s other content stays', () => {
    const ws = `${root}/x/a.b`;
    expect(encodeClaudeProjectDir(ws)).toBe(encodeClaudeProjectDir(`${root}/x/a-b`));
    transcript(ws, 's-mine', [ws]);
    transcript(`${root}/x/a-b`, 's-theirs', [`${root}/x/a-b`]);
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 'memory'));
    writeFileSync(join(projects, folder, 'memory', 'MEMORY.md'), 'whose?\n');

    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.entries.map((e) => e.relPath)).toEqual([folder, `${folder}/s-mine.jsonl`]);
    expect(sel.uncarried).toEqual([{ folder, session: 's-theirs', reason: 'outside' }]);
    expect(sel.folders).toEqual([{ folder, carried: [{ cwd: ws, sessions: 1 }], otherContent: 'left', otherItems: ['memory'] }]);
  });

  it('carries memory/ only when the folder is unambiguously one known path\'s', () => {
    const ws = `${root}/x/ws`;
    transcript(ws, 's1', [ws]);
    transcript(ws, 's2', [ws, ws]);
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 'memory'));
    writeFileSync(join(projects, folder, 'memory', 'MEMORY.md'), 'mine\n');

    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.folders).toEqual([{ folder, carried: [{ cwd: ws, sessions: 2 }], otherContent: 'carried', otherItems: ['memory'] }]);
    expect(sel.entries.map((e) => e.relPath)).toEqual([
      folder, `${folder}/s1.jsonl`, `${folder}/s2.jsonl`, `${folder}/memory`, `${folder}/memory/MEMORY.md`,
    ]);
  });

  it('a folder holding only memory/ and no transcript keeps it behind: nothing shows whose it is', () => {
    const ws = `${root}/x/ws`;
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 'memory'), { recursive: true });
    writeFileSync(join(projects, folder, 'memory', 'MEMORY.md'), 'stale\n');
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.entries).toEqual([]);
    expect(sel.folders).toEqual([{ folder, carried: [], otherContent: 'left', otherItems: ['memory'] }]);
  });

  it('a transcript with no cwd, a malformed one, and one naming any cwd outside are not carried, and are counted', () => {
    const ws = `${root}/x/ws`;
    transcript(ws, 's-none', [undefined, undefined]);
    transcript(ws, 's-outside', [ws, `${ws}/sub`, `${root}/x/elsewhere`]);
    const bad = transcript(ws, 's-bad', [ws]);
    writeFileSync(bad, `${JSON.stringify({ cwd: ws })}\nnot json at all\n`);
    transcript(ws, 's-relative', ['relative/dir']);
    transcript(ws, 's-good', [ws]);
    const sel = selectConversations(projects, ws, [ws]);
    const folder = encodeClaudeProjectDir(ws);
    expect(sel.uncarried).toEqual([
      { folder, session: 's-bad', reason: 'malformed' },
      { folder, session: 's-none', reason: 'no-cwd' },
      { folder, session: 's-outside', reason: 'outside' },
      { folder, session: 's-relative', reason: 'malformed' },
    ]);
    expect(sel.entries.map((e) => e.relPath)).toEqual([folder, `${folder}/s-good.jsonl`]);
  });

  it('a transcript naming several cwds, all under the workspace, travels; with every transcript travelling, memory/ does too', () => {
    // Agents change directory: most real transcripts name more than one cwd (C3, ruled 2026-12-08).
    const ws = `${root}/x/ws`;
    const wt = `${ws}/.builders/spir-3`;
    transcript(ws, 's-moved', [ws, `${ws}/packages/app`, wt, ws]);
    transcript(ws, 's-plain', [ws]);
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 'memory'));
    writeFileSync(join(projects, folder, 'memory', 'MEMORY.md'), 'mine\n');

    const sel = selectConversations(projects, ws, [ws, wt]);
    expect(sel.uncarried).toEqual([]);
    expect(sel.folders).toEqual([{ folder, carried: [{ cwd: ws, sessions: 2 }], otherContent: 'carried', otherItems: ['memory'] }]);
    expect(sel.entries.map((e) => e.relPath)).toEqual([
      folder, `${folder}/s-moved.jsonl`, `${folder}/s-plain.jsonl`, `${folder}/memory`, `${folder}/memory/MEMORY.md`,
    ]);
  });

  it('one transcript that stays keeps memory/ behind, though the others travel', () => {
    const ws = `${root}/x/ws`;
    transcript(ws, 's-good', [ws, `${ws}/sub`]);
    transcript(ws, 's-out', [ws, `${root}/x/other-repo`]);
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 'memory'));
    writeFileSync(join(projects, folder, 'memory', 'MEMORY.md'), 'whose?\n');
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.uncarried).toEqual([{ folder, session: 's-out', reason: 'outside' }]);
    expect(sel.folders).toEqual([{ folder, carried: [{ cwd: ws, sessions: 1 }], otherContent: 'left', otherItems: ['memory'] }]);
  });

  it("counts a session under its folder's known path when it names it, else under the first cwd it names", () => {
    const ws = `${root}/x/ws`;
    const wt = `${ws}/.builders/spir-3`;
    const sub = `${ws}/packages/app`;
    transcript(wt, 'b-sub-first', [`${wt}/src`, wt]);
    transcript(sub, 's-sub', [sub, `${sub}/deeper`]);
    const sel = selectConversations(projects, ws, [ws, wt]);
    expect(sel.uncarried).toEqual([]);
    expect([...sel.sessionsByCwd.get(wt)?.keys() ?? []]).toEqual(['b-sub-first']);
    expect([...sel.sessionsByCwd.get(sub)?.keys() ?? []]).toEqual(['s-sub']);
  });

  it('a session started in a subfolder travels, and so does one whose folder name is hashed (over 200 characters)', () => {
    const ws = `${root}/x/ws`;
    const sub = `${ws}/packages/app`;
    const deep = `${ws}/${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(60)}/${'g'.repeat(40)}`;
    const deepFolder = encodeClaudeProjectDir(deep);
    expect(deepFolder.length).toBeGreaterThan(200);
    expect(deepFolder.startsWith(`${encodeClaudeProjectDir(ws)}-`)).toBe(true);
    transcript(sub, 's-sub', [sub]);
    transcript(deep, 's-deep', [deep]);
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.uncarried).toEqual([]);
    expect(new Set(sel.sessionsByCwd.keys())).toEqual(new Set([sub, deep]));
    expect(sel.entries.map((e) => e.relPath)).toContain(`${deepFolder}/s-deep.jsonl`);
  });

  it('a workspace whose own folder name is hashed still finds its sessions', () => {
    const ws = `${root}/${'w'.repeat(120)}/${'v'.repeat(100)}`;
    const wt = `${ws}/.builders/spir-1`;
    expect(encodeClaudeProjectDir(ws).length).toBeGreaterThan(200);
    transcript(ws, 's-main', [ws]);
    transcript(wt, 's-wt', [wt]);
    const sel = selectConversations(projects, ws, [ws, wt]);
    expect(sel.uncarried).toEqual([]);
    expect(new Set(sel.sessionsByCwd.keys())).toEqual(new Set([ws, wt]));
  });

  it('a transcript being written travels to its last complete line', () => {
    const ws = `${root}/x/ws`;
    const complete = `${JSON.stringify({ type: 'user', cwd: ws, n: 0 })}\n`;
    const file = transcript(ws, 's-live', [ws], '{"cwd": "/somewhere/else", "partial');
    expect(readTranscriptCwds(file)).toEqual({ cwds: [ws], bytes: complete.length });
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.sessionsByCwd.get(ws)?.get('s-live')).toBe(complete.length);
    expect(sel.entries.find((e) => e.relPath.endsWith('s-live.jsonl'))).toMatchObject({ jsonl: true });
  });

  it('carries a session\'s folder with it, and skips a link inside it', () => {
    const ws = `${root}/x/ws`;
    transcript(ws, 's1', [ws]);
    const folder = encodeClaudeProjectDir(ws);
    mkdirSync(join(projects, folder, 's1', 'subagents'), { recursive: true });
    writeFileSync(join(projects, folder, 's1', 'subagents', 'agent-1.jsonl'), `${JSON.stringify({ cwd: ws })}\n`);
    symlinkSync('/etc/hosts', join(projects, folder, 's1', 'linked'));
    const sel = selectConversations(projects, ws, [ws]);
    expect(sel.entries.map((e) => [e.relPath, e.type])).toEqual([
      [folder, 'directory'],
      [`${folder}/s1.jsonl`, 'file'],
      [`${folder}/s1`, 'directory'],
      [`${folder}/s1/subagents`, 'directory'],
      [`${folder}/s1/subagents/agent-1.jsonl`, 'file'],
    ]);
    expect(sel.skipped).toEqual([{ path: `${folder}/s1/linked`, kind: 'symbolic link' }]);
  });

  it('a builder worktree\'s sessions travel under its own known path', () => {
    const ws = `${root}/x/ws`;
    const wt = `${ws}/.builders/spir-3`;
    transcript(wt, 'b1', [wt]);
    transcript(wt, 'b2', [wt]);
    const sel = selectConversations(projects, ws, [ws, wt]);
    expect(sel.sessionsByCwd.get(wt)?.size).toBe(2);
    expect(sel.folders).toEqual([{ folder: encodeClaudeProjectDir(wt), carried: [{ cwd: wt, sessions: 2 }], otherContent: 'none', otherItems: [] }]);
  });

  it.skipIf(modesDoNotBind)('a transcript that cannot be read is not carried, and is counted', () => {
    const ws = `${root}/x/ws`;
    const file = transcript(ws, 's-locked', [ws]);
    chmodSync(file, 0o000);
    try {
      expect(readTranscriptCwds(file)).toEqual({ reason: 'unreadable' });
      const sel = selectConversations(projects, ws, [ws]);
      expect(sel.uncarried).toEqual([{ folder: encodeClaudeProjectDir(ws), session: 's-locked', reason: 'unreadable' }]);
      expect(sel.entries).toEqual([]);
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('a project folder that is a link, and a transcript that is a link, are skipped and named', () => {
    const ws = `${root}/x/ws`;
    const elsewhere = join(scratch, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(projects, encodeClaudeProjectDir(ws)));
    const wt = `${ws}/.builders/b1`;
    transcript(wt, 'real', [wt]);
    symlinkSync(join(elsewhere, 'x.jsonl'), join(projects, encodeClaudeProjectDir(wt), 'linked.jsonl'));
    const sel = selectConversations(projects, ws, [ws, wt]);
    expect(sel.skipped).toEqual([
      { path: encodeClaudeProjectDir(ws), kind: 'symbolic link' },
      { path: `${encodeClaudeProjectDir(wt)}/linked.jsonl`, kind: 'symbolic link' },
    ]);
    // The linked transcript makes the worktree's folder ambiguous; its real session still travels.
    expect(sel.sessionsByCwd.get(wt)?.size).toBe(1);
  });

  it('no projects folder means no conversations', () => {
    const sel = selectConversations(join(scratch, 'nohome', '.claude', 'projects'), '/x/ws', ['/x/ws']);
    expect(sel).toEqual({ entries: [], folders: [], uncarried: [], skipped: [], sessionsByCwd: new Map() });
  });

  it('known paths: the workspace, builder rows\' worktrees, and git worktrees under .builders/', () => {
    const ws = join(scratch, 'real-ws');
    mkdirSync(join(ws, '.builders', 'spir-1'), { recursive: true });
    writeFileSync(join(ws, '.builders', 'spir-1', '.git'), 'gitdir: elsewhere\n');
    mkdirSync(join(ws, '.builders', 'not-a-worktree'));
    writeFileSync(join(ws, '.builders', 'stray-file'), '');
    expect(knownConversationPaths(ws, [join(ws, '.builders', 'spir-1'), join(ws, '.builders', 'gone')])).toEqual([
      ws, join(ws, '.builders', 'spir-1'), join(ws, '.builders', 'gone'),
    ]);
    expect(knownConversationPaths(join(scratch, 'no-builders'), [])).toEqual([join(scratch, 'no-builders')]);
  });
});

// ============================================================================
// Trust
// ============================================================================

describe('Spec 2104 trust flags (F2)', () => {
  const WS = '/work/repo';
  const WT = '/work/repo/.builders/spir-1';

  function writeState(content: string): string {
    const home = join(scratch, 'home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, '.claude.json'), content);
    return home;
  }

  it('returns only the trust booleans of the paths asked for', () => {
    const home = writeState(JSON.stringify({
      userID: 'CANARY-user-id',
      oauthAccount: { emailAddress: 'CANARY-email' },
      projects: {
        [WS]: { hasTrustDialogAccepted: true, mcpServers: { s: { command: 'CANARY-mcp' } }, allowedTools: ['CANARY-tool'] },
        [WT]: { hasTrustDialogAccepted: false },
        '/work/elsewhere': { hasTrustDialogAccepted: true },
        '/work/odd': { hasTrustDialogAccepted: 'yes' },
      },
    }));
    const read = readTrustFlags(home, [WS, WT, '/work/odd', '/work/missing']);
    expect(read).toEqual({
      flags: [{ path: WS, trusted: true }, { path: WT, trusted: false }],
      noEntry: ['/work/odd', '/work/missing'],
      reason: null,
    });
    expect(JSON.stringify(read)).not.toMatch(/CANARY|elsewhere/);
  });

  it('a file with no projects key records nothing for any path', () => {
    const home = writeState(JSON.stringify({ numStartups: 3 }));
    expect(readTrustFlags(home, [WS])).toEqual({ flags: [], noEntry: [WS], reason: null });
  });

  it('a missing file returns none, with the reason', () => {
    const read = readTrustFlags(join(scratch, 'empty-home'), [WS]);
    expect(read.flags).toEqual([]);
    expect(read.reason).toMatch(/does not exist/);
  });

  it.skipIf(modesDoNotBind)('an unreadable file returns none, with the reason', () => {
    const home = writeState('{"projects": {}}');
    chmodSync(join(home, '.claude.json'), 0o000);
    try {
      expect(readTrustFlags(home, [WS])).toEqual({ flags: [], noEntry: [], reason: expect.stringMatching(/could not be read \(EACCES\)/) });
    } finally {
      chmodSync(join(home, '.claude.json'), 0o644);
    }
  });

  it.each([
    ['{"projects": {', /not valid JSON/],
    ['[1, 2]', /does not hold a JSON object/],
    ['{"projects": ["CANARY-in-array"]}', /"projects" value that is not an object/],
  ])('a malformed file (%s) returns none, with the reason and none of its content', (content, reason) => {
    const read = readTrustFlags(writeState(content), [WS]);
    expect(read.flags).toEqual([]);
    expect(read.reason).toMatch(reason);
    expect(read.reason).not.toContain('CANARY');
  });
});

// ============================================================================
// Source identity
// ============================================================================

describe('Spec 2104 source identity', () => {
  const API_KEY_CANARY = 'ctk_CANARY-api-key-5d1e';

  function writeConfig(value: unknown): string {
    const stateDir = join(scratch, 'agent-farm');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'cloud-config.json'), typeof value === 'string' ? value : JSON.stringify(value));
    return stateDir;
  }

  const registration = {
    tower_id: 'tower-abc', tower_name: 'studio-mac', api_key: API_KEY_CANARY,
    server_url: 'https://cloud.example.invalid', display_name: 'Studio',
  };

  it('returns only towerId and towerSlug', () => {
    const identity = readSourceIdentity(writeConfig(registration));
    expect(identity).toEqual({ towerId: 'tower-abc', towerSlug: 'studio-mac' });
    expect(Object.keys(identity!)).toEqual(['towerId', 'towerSlug']);
    expect(JSON.stringify(identity)).not.toContain(API_KEY_CANARY);
  });

  it('is null for a deregistered config', () => {
    expect(readSourceIdentity(writeConfig({ ...registration, deregistered_at: '2026-12-01T00:00:00Z' }))).toBeNull();
  });

  it('is null when there is no config', () => {
    expect(readSourceIdentity(join(scratch, 'no-state-dir'))).toBeNull();
  });

  it('is null for a config missing a field Tower requires', () => {
    expect(readSourceIdentity(writeConfig({ tower_id: 'tower-abc', tower_name: 'studio-mac', api_key: API_KEY_CANARY }))).toBeNull();
  });

  it.skipIf(modesDoNotBind)('throws, naming the file, when the config cannot be read', () => {
    const stateDir = writeConfig(registration);
    chmodSync(join(stateDir, 'cloud-config.json'), 0o000);
    try {
      expect(() => readSourceIdentity(stateDir)).toThrow(/could not be read \(EACCES\)/);
    } finally {
      chmodSync(join(stateDir, 'cloud-config.json'), 0o600);
    }
  });

  it('throws for a file that is not a JSON object, without quoting it', () => {
    const stateDir = writeConfig(`{"api_key": "${API_KEY_CANARY}"`);
    expect(() => readSourceIdentity(stateDir)).toThrow(/is not a JSON object/);
    try {
      readSourceIdentity(stateDir);
    } catch (err) {
      expect((err as Error).message).not.toContain(API_KEY_CANARY);
    }
  });
});
