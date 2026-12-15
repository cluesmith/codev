/**
 * Spec 2104 (plan phase 4): `afx workspace export`, called as a function with injected roots
 * over a scratch git workspace, Tower state directory, `global.db` and home. No real Tower,
 * home or account is read; git runs with no global or system config.
 *
 * - X1: resolution by path, by name and by the current directory; the output file is 0600.
 * - X2: the output names each excluded credential file, `.env*` file and folder.
 * - X3: one test per refusal; nothing is written.
 * - X6: the source is unchanged (every table, and the workspace's files with their mtimes).
 * - X7: a transcript being written travels to its last complete line, and the archive validates.
 * - X8: a canary in every file that must never travel; a byte scan finds none of them.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { WorkspaceRows } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION } from '../db/migrations.js';
import { recordList } from '../db/attention-log.js';
import { recordRequest } from '../db/attention-thread.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import {
  ExportRefusedError, defaultArchiveName, gitConfigFiles, urlCredential, workspaceExport,
  type WorkspaceExportDeps, type WorkspaceExportOptions, type WorkspaceExportResult,
} from '../commands/workspace-export.js';
import { ArchiveReader } from '../lib/workspace-archive/reader.js';
import type { WalkEntry } from '../lib/workspace-export/walk.js';
import { validateRows } from '../lib/workspace-import/validate.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

const onWindows = process.platform === 'win32';
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const BUILDER_SESSION = '33333333-3333-4333-8333-333333333333';
const NOW = new Date(2026, 11, 8, 9, 5, 7);

/** A canary per file that must never travel; `.env` ones travel only with --include-env. */
const CANARY = {
  cloudApiKey: 'CANARY-cloud-api-key-a1',
  localKey: 'CANARY-local-key-a2',
  machineId: 'CANARY-machine-id-a3',
  ideToken: 'CANARY-ide-connection-token-a4',
  claudeCredentials: 'CANARY-claude-credentials-a5',
  claudeSettings: 'CANARY-claude-settings-a6',
  claudeHistory: 'CANARY-claude-history-a7',
  claudeJsonAccount: 'CANARY-claude-json-account-a8',
  claudeJsonUser: 'CANARY-claude-json-userid-a9',
  claudeJsonMcp: 'CANARY-claude-json-mcp-b1',
  claudeJsonProjectTools: 'CANARY-claude-json-project-tools-b2',
  claudeJsonProjectMcp: 'CANARY-claude-json-project-mcp-b3',
  codexAuth: 'CANARY-codex-auth-b4',
  nodeModules: 'CANARY-node-modules-b5',
  cronOutput: 'CANARY-cron-last-output-b6',
  env: 'CANARY-dotenv-b7',
  envLocal: 'CANARY-dotenv-local-b8',
  envrc: 'CANARY-envrc-b9',
};

/** One workspace file per deny-list pattern, with a canary each (relPath → content). */
const CREDENTIAL_FILES: Record<string, string> = {
  'certs/site.pem': 'CANARY-cred-pem-c1',
  'server.key': 'CANARY-cred-key-c2',
  'a/b/c.p12': 'CANARY-cred-p12-c3',
  'store.pfx': 'CANARY-cred-pfx-c4',
  'java/app.jks': 'CANARY-cred-jks-c5',
  'android/release.keystore': 'CANARY-cred-keystore-c6',
  'id_rsa': 'CANARY-cred-id-rsa-c7',
  'keys/id_dsa': 'CANARY-cred-id-dsa-c8',
  'keys/id_ecdsa': 'CANARY-cred-id-ecdsa-c9',
  'deep/x/id_ed25519': 'CANARY-cred-id-ed25519-d1',
  'id_rsa_old': 'CANARY-cred-id-rsa-prefix-d2',
  '.netrc': 'CANARY-cred-netrc-d3',
  'win/_netrc': 'CANARY-cred-underscore-netrc-d4',
  '.git-credentials': 'CANARY-cred-git-credentials-d5',
  'py/.pypirc': 'CANARY-cred-pypirc-d6',
  '.npmrc': '//registry.example.invalid/:_authToken=CANARY-cred-npmrc-d7',
  'app/.yarnrc.yml': 'npmAuthToken: CANARY-cred-yarnrc-d8',
  'svc/.credentials.json': 'CANARY-cred-credentials-json-d9',
  'tools/.codex/auth.json': 'CANARY-cred-codex-auth-e1',
};

const ALL_CANARIES = [...Object.values(CANARY), ...Object.values(CREDENTIAL_FILES).map((c) => c.replace(/^.*?(CANARY-)/, '$1'))];
const ENV_CANARIES = [CANARY.env, CANARY.envLocal, CANARY.envrc];

const savedGitEnv = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };

beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
});

afterAll(() => {
  if (savedGitEnv.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGitEnv.global;
  if (savedGitEnv.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = savedGitEnv.nosystem;
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [
    '-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function transcript(cwd: string, sessionId: string, lines = 2): string {
  let out = '';
  for (let i = 0; i < lines; i++) out += `${JSON.stringify({ type: 'user', sessionId, cwd, n: i })}\n`;
  return out;
}

interface Fixture {
  root: string;
  ws: string;
  wt: string;
  home: string;
  projects: string;
  stateDir: string;
  dbPath: string;
  out: string;
}

let f: Fixture;

/** The scratch world: a git workspace with a builder worktree, a home, a state directory, a database. */
function build(): Fixture {
  // Real path: on macOS the temp directory is reached through /var → /private/var, which X3 refuses.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-export-')));
  const ws = join(root, 'work', 'myrepo');
  const wt = join(ws, '.builders', 'spir-7');
  const home = join(root, 'home');
  const projects = join(home, '.claude', 'projects');
  const stateDir = join(root, 'state');
  const fixture: Fixture = { root, ws, wt, home, projects, stateDir, dbPath: join(stateDir, 'global.db'), out: join(root, 'out', 'export.tar.gz') };
  mkdirSync(join(root, 'out'), { recursive: true });

  // Workspace
  mkdirSync(ws, { recursive: true });
  git(ws, 'init', '-q', '-b', 'main');
  write(join(ws, 'README.md'), '# myrepo\n');
  write(join(ws, '.gitignore'), 'node_modules/\ndist/\n.builders/\n');
  for (const [rel, content] of Object.entries(CREDENTIAL_FILES)) write(join(ws, rel), `${content}\n`);
  write(join(ws, 'id_rsa.pub'), 'ssh-ed25519 AAAA public\n');
  write(join(ws, 'node_modules', 'pkg', 'index.js'), `${CANARY.nodeModules}\n`);
  write(join(ws, 'dist', 'out.js'), 'x'.repeat(1000));
  write(join(ws, '.env'), `TOKEN=${CANARY.env}\n`);
  write(join(ws, '.env.local'), `TOKEN=${CANARY.envLocal}\n`);
  write(join(ws, '.envrc'), `export TOKEN=${CANARY.envrc}\n`);
  write(join(ws, 'src', 'main.ts'), 'export const x = 1;\n');
  write(join(ws, 'notes', 'draft.md'), 'draft\n');
  // A key committed by mistake: git tracks it, so it travels and is named (no canary in it).
  write(join(ws, 'deploy', 'committed.key'), 'committed by mistake\n');
  git(ws, 'add', 'README.md', '.gitignore', 'deploy/committed.key', 'src/main.ts');
  git(ws, 'commit', '-q', '-m', 'init');
  git(ws, 'worktree', 'add', '-q', '-b', 'builder/spir-7', wt);

  // Conversations
  write(join(projects, encodeClaudeProjectDir(ws), `${MAIN_SESSION}.jsonl`), transcript(ws, MAIN_SESSION));
  write(join(projects, encodeClaudeProjectDir(wt), `${BUILDER_SESSION}.jsonl`), transcript(wt, BUILDER_SESSION, 3));

  // Harness homes
  write(join(home, '.claude', '.credentials.json'), JSON.stringify({ token: CANARY.claudeCredentials }));
  write(join(home, '.claude', 'settings.json'), JSON.stringify({ env: CANARY.claudeSettings }));
  write(join(home, '.claude', 'history.jsonl'), `${JSON.stringify({ display: CANARY.claudeHistory })}\n`);
  write(join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: CANARY.claudeJsonAccount },
    userID: CANARY.claudeJsonUser,
    mcpServers: { s: { command: CANARY.claudeJsonMcp } },
    projects: {
      [ws]: { hasTrustDialogAccepted: true, allowedTools: [CANARY.claudeJsonProjectTools], mcpServers: { p: { command: CANARY.claudeJsonProjectMcp } } },
    },
  }));
  write(join(home, '.codex', 'auth.json'), JSON.stringify({ key: CANARY.codexAuth }));

  // Tower state directory
  write(join(stateDir, 'cloud-config.json'), JSON.stringify({
    tower_id: 'tower-id-1', tower_name: 'source-tower', api_key: CANARY.cloudApiKey, server_url: 'https://cloud.example.invalid',
  }));
  write(join(stateDir, 'local-key'), CANARY.localKey);
  write(join(stateDir, 'machine-id'), CANARY.machineId);
  write(join(stateDir, 'ide-connection-token'), CANARY.ideToken);
  return fixture;
}

interface SeedOptions {
  builders?: boolean;
  schemaVersion?: number;
  /** The schema to create instead of today's (an older release's, from fixtures/global-db). */
  schemaSql?: string;
  workspacePath?: string;
  worktreePath?: string;
  extra?: (db: Database.Database) => void;
}

/** `global.db` as a fresh install makes it, with this workspace's rows and a neighbour's. */
function seed(opts: SeedOptions = {}): void {
  const ws = opts.workspacePath ?? f.ws;
  const db = new Database(f.dbPath);
  db.exec(opts.schemaSql ?? GLOBAL_SCHEMA);
  for (let v = 1; v <= (opts.schemaVersion ?? GLOBAL_CURRENT_VERSION); v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'myrepo')").run(ws);
  db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES ('/elsewhere/other', 'other')").run();
  db.prepare('INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ws, 'main', 4242, 4300, 'claude --dangerously-skip-permissions', '2026-12-01T00:00:00.000Z', 'term-main', MAIN_SESSION);
  if (opts.builders !== false) {
    db.prepare(`INSERT INTO builders (workspace_path, id, name, port, pid, status, phase, worktree, branch, type, terminal_id, started_at, updated_at)
      VALUES (?, 'spir-7', 'Spec 7', 4400, 5151, 'implementing', 'implement', ?, 'builder/spir-7', 'spec', 'term-b', '2026-12-01T01:00:00.000Z', '2026-12-01T02:00:00.000Z')`)
      .run(ws, opts.worktreePath ?? f.wt);
  }
  db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, last_output, enabled) VALUES ('c1', ?, 'nightly', 1700000000, 'success', ?, 1)")
    .run(ws, CANARY.cronOutput);
  db.prepare("INSERT INTO mailbox (id, workspace_path, to_agent, body, formatted_message, status, created_at, updated_at) VALUES ('m1', ?, 'main', 'b', 'f', 'held', 1, 1)").run(ws);
  opts.extra?.(db);
  db.close();
}

interface Run {
  result: WorkspaceExportResult;
  lines: string[];
}

function deps(extra: Partial<WorkspaceExportDeps> = {}, lines: string[] = []): WorkspaceExportDeps {
  return {
    cwd: f.root,
    homeDir: f.home,
    stateDir: f.stateDir,
    dbPath: f.dbPath,
    now: () => NOW,
    hostname: () => 'source-host',
    claudeVersion: () => '2.1.400',
    print: (line) => lines.push(line),
    ...extra,
  };
}

async function run(options: WorkspaceExportOptions = {}, extra: Partial<WorkspaceExportDeps> = {}): Promise<Run> {
  const lines: string[] = [];
  const result = await workspaceExport({ workspace: f.ws, output: f.out, ...options }, deps(extra, lines));
  return { result, lines };
}

async function refusal(options: WorkspaceExportOptions = {}, extra: Partial<WorkspaceExportDeps> = {}): Promise<ExportRefusedError> {
  const lines: string[] = [];
  const err = await workspaceExport({ workspace: f.ws, output: f.out, ...options }, deps(extra, lines)).then(
    () => { throw new Error('export was expected to refuse'); },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ExportRefusedError);
  expect(existsSync(f.out)).toBe(false);
  expect(lines).toEqual([]);
  return err as ExportRefusedError;
}

async function failure(options: WorkspaceExportOptions = {}, extra: Partial<WorkspaceExportDeps> = {}): Promise<Error> {
  return workspaceExport({ workspace: f.ws, output: f.out, ...options }, deps(extra)).then(
    () => { throw new Error('export was expected to fail'); },
    (e: unknown) => e as Error,
  );
}

function decompressed(path: string): string {
  return gunzipSync(readFileSync(path)).toString('latin1');
}

async function validated(path: string) {
  const reader = ArchiveReader.open(path);
  try {
    return await reader.validate();
  } finally {
    reader.close();
  }
}

function entryNames(archive: Awaited<ReturnType<typeof validated>>): string[] {
  return archive.entries.map((e) => e.name);
}

describe.skipIf(onWindows)('Spec 2104 afx workspace export', () => {
  beforeEach(() => {
    f = build();
  });

  afterEach(() => {
    rmSync(f.root, { recursive: true, force: true });
  });

  // ==========================================================================
  // X1: which workspace, and the file
  // ==========================================================================

  describe('X1 resolution and the output file', () => {
    it('exports by path, writing one 0600 archive that validates', async () => {
      seed();
      const { result } = await run();
      expect(result.path).toBe(f.out);
      expect(statSync(f.out).mode & 0o777).toBe(0o600);
      expect(readdirSync(dirname(f.out))).toEqual(['export.tar.gz']);
      const archive = await validated(f.out);
      expect(archive.manifest.workspacePath).toBe(f.ws);
      expect(archive.manifest.workspaceName).toBe('myrepo');
      expect(archive.archiveSha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it('exports by address name, from a directory where the name is not a path', async () => {
      seed();
      const { result } = await run({ workspace: 'myrepo' });
      expect(result.manifest.workspacePath).toBe(f.ws);
    });

    it('exports the workspace holding the current directory when none is named, from a subfolder or a worktree', async () => {
      seed();
      const fromSub = await run({ workspace: undefined }, { cwd: join(f.ws, 'src') });
      expect(fromSub.result.manifest.workspacePath).toBe(f.ws);
      rmSync(f.out);
      const fromWorktree = await run({ workspace: undefined }, { cwd: f.wt });
      expect(fromWorktree.result.manifest.workspacePath).toBe(f.ws);
    });

    it('writes the default name in the current directory when --output is not given', async () => {
      seed();
      const cwd = join(f.root, 'out');
      const { result } = await run({ output: undefined }, { cwd });
      expect(result.path).toBe(join(cwd, defaultArchiveName('myrepo', NOW)));
      expect(defaultArchiveName('myrepo', NOW)).toBe('myrepo-20261208-090507.codev-workspace.tar.gz');
      expect(statSync(result.path).mode & 0o777).toBe(0o600);
    });

    it('names afx workspace list for an unknown workspace, by path, by name and by the current directory', async () => {
      seed();
      expect((await failure({ workspace: join(f.root, 'nowhere') })).message).toMatch(/not a workspace this Tower knows.*afx workspace list/);
      expect((await failure({ workspace: 'nosuchname' })).message).toMatch(/afx workspace list/);
      expect((await failure({ workspace: undefined }, { cwd: f.home })).message).toMatch(/not inside a workspace.*afx workspace list/);
      expect(existsSync(f.out)).toBe(false);
    });

    it('refuses a name that is also, from the current directory, the path of something else', async () => {
      seed();
      const cwd = join(f.root, 'elsewhere');
      mkdirSync(join(cwd, 'myrepo'), { recursive: true });
      expect((await failure({ workspace: 'myrepo' }, { cwd })).message).toMatch(/ambiguous/);
    });

    it('never overwrites an existing file', async () => {
      seed();
      writeFileSync(f.out, 'keep');
      expect((await failure()).message).toMatch(/already exists, and export never overwrites/);
      expect(readFileSync(f.out, 'utf8')).toBe('keep');
    });

    it('fails, naming the cause, when there is no global.db', async () => {
      expect((await failure()).message).toMatch(/no Tower state/);
    });
  });

  // ==========================================================================
  // C4 (architect's ruling, 2026-12-08): an older database, read as it is
  // ==========================================================================

  describe('C4: a database back to v17, read-only and never migrated', () => {
    const fixture = (version: number) => readFileSync(
      fileURLToPath(new URL(`./fixtures/global-db/v${version}-fresh-schema.sql`, import.meta.url)), 'utf8',
    );
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

    it.each([
      [17, '3.3.0', false],
      [18, '3.3.3', false],
      [19, '3.3.8', false],
      [24, '4.0.0', true],
    ])('exports from a v%d database (Codev %s), changing nothing in it', async (version, _release, hasAddressName) => {
      seed({
        schemaSql: fixture(version),
        schemaVersion: version,
        extra: hasAddressName ? (db) => db.prepare("UPDATE known_workspaces SET address_name = 'my-repo' WHERE workspace_path = ?").run(f.ws) : undefined,
      });
      const before = { sha: sha(f.dbPath), files: readdirSync(dirname(f.dbPath)).sort() };

      const { lines } = await run();
      const rows = (await validated(f.out)).rows as { known_workspaces: Record<string, unknown>; architect: unknown[]; builders: unknown[] };
      expect(rows.known_workspaces).toEqual({ workspace_path: f.ws, name: 'myrepo', address_name: hasAddressName ? 'my-repo' : null });
      expect(rows.architect).toHaveLength(1);
      expect(rows.builders).toHaveLength(1);
      expect(lines).toContain('Held messages: 1 held message stays on this machine (messages are not carried).');

      expect(sha(f.dbPath)).toBe(before.sha);
      expect(readdirSync(dirname(f.dbPath)).sort()).toEqual(before.files);
      const db = new Database(f.dbPath, { readonly: true });
      try {
        expect((db.prepare('SELECT MAX(version) AS v FROM _migrations').get() as { v: number }).v).toBe(version);
      } finally {
        db.close();
      }
    });

    it('refuses a database below v17, naming its version', async () => {
      seed({ schemaSql: fixture(17), schemaVersion: 16 });
      const before = sha(f.dbPath);
      expect((await failure()).message).toBe(
        `${f.dbPath} is at schema version 16; export reads version 17 (Codev 3.3.0) and later. `
        + 'Start Tower with this Codev once (it migrates the database), then export again.',
      );
      expect(sha(f.dbPath)).toBe(before);
    });

    it('refuses, naming the column, a database that lacks a column export reads', async () => {
      seed({ schemaSql: fixture(19), schemaVersion: 19, extra: (db) => db.exec('ALTER TABLE builders DROP COLUMN task_text') });
      expect((await failure()).message).toBe(
        'global.db lacks builders.task_text, which export reads: its schema matches no Codev release export knows.',
      );
    });
  });

  // ==========================================================================
  // X2, X4, X5: what travels and what the output says
  // ==========================================================================

  describe('X2 contents and output', () => {
    it('names each excluded credential file, each tracked one that travels, each .env file and each excluded folder with its bytes', async () => {
      seed();
      const { lines, result } = await run();
      for (const rel of Object.keys(CREDENTIAL_FILES)) {
        expect(lines.some((l) => l.startsWith(`Excluded credential file: ${rel} (`))).toBe(true);
      }
      expect(lines).toContain('Excluded credential file: server.key (*.key)');
      // The worktree checks out the same commit, so its copy is tracked there too; both travel.
      expect(lines.filter((l) => l.includes('git tracks it'))).toEqual([
        "Included credential file: .builders/spir-7/deploy/committed.key (*.key): it travels because git tracks it, so the archive's .git holds it anyway",
        "Included credential file: deploy/committed.key (*.key): it travels because git tracks it, so the archive's .git holds it anyway",
      ]);
      expect(result.manifest.excluded.credentialFiles).not.toContain('deploy/committed.key');
      expect(entryNames(await validated(f.out))).toEqual(expect.arrayContaining(['workspace/deploy/committed.key', 'workspace/.builders/spir-7/deploy/committed.key']));
      expect(lines).toContain('Excluded .env file: .env (--include-env carries it)');
      expect(lines).toContain('Excluded .env file: .env.local (--include-env carries it)');
      expect(lines).toContain('Excluded .env file: .envrc (--include-env carries it)');
      expect(lines).toContain('Excluded folder: dist (1000 B)');
      expect(lines.find((l) => l.startsWith('Excluded folder: node_modules ('))).toBe(
        `Excluded folder: node_modules (${CANARY.nodeModules.length + 1} B)`,
      );
      expect(result.manifest.excluded.credentialFiles).toEqual(expect.arrayContaining(Object.keys(CREDENTIAL_FILES)));
      expect(result.manifest.excluded.envFiles).toEqual(['.env', '.env.local', '.envrc']);
      expect(result.manifest.excluded.folders).toEqual(expect.arrayContaining([{ path: 'dist', bytes: 1000 }]));
    });

    it('carries a .env* file git tracks without --include-env, and says why', async () => {
      write(join(f.ws, '.env.example'), 'TOKEN=\n');
      git(f.ws, 'add', '.env.example');
      git(f.ws, 'commit', '-q', '-m', 'example');
      seed();
      const { lines, result } = await run();
      expect(lines).toContain('Included .env file: .env.example (git tracks it, so it travels without --include-env)');
      expect(lines).toContain('Excluded .env file: .env (--include-env carries it)');
      expect(result.manifest.excluded.envFiles).toEqual(['.env', '.env.local', '.envrc']);
      expect(entryNames(await validated(f.out))).toContain('workspace/.env.example');
    });

    it('names each .env file it carries with --include-env', async () => {
      seed();
      const { lines, result } = await run({ includeEnv: true });
      expect(lines).toContain('Included .env file: .env');
      expect(lines).toContain('Included .env file: .env.local');
      expect(lines).toContain('Included .env file: .envrc');
      expect(result.manifest.includesEnv).toBe(true);
      expect(result.manifest.excluded.envFiles).toEqual([]);
    });

    it("says a builder folder's .env link will dangle without --include-env, and carries both the link and its target with it", async () => {
      seed();
      symlinkSync(join('..', '..', '.env'), join(f.wt, '.env'));
      const without = await run();
      expect(without.lines).toContain(
        '.env link: .builders/spir-7/.env (to ../../.env) travels as a link; its target .env does not travel (--include-env carries it), '
        + 'so on the new machine it dangles until the target is put in place',
      );
      rmSync(f.out);
      const withEnv = await run({ includeEnv: true });
      expect(withEnv.lines).toContain('.env link: .builders/spir-7/.env (to ../../.env) travels as a link; its target .env travels too');
      const entries = (await validated(f.out)).entries;
      expect(entries.find((e) => e.name === 'workspace/.env')?.type).toBe('file');
      expect(entries.find((e) => e.name === 'workspace/.builders/spir-7/.env')).toMatchObject({ type: 'symlink', linkname: '../../.env' });
    });

    it('carries the folder with .git, the worktree and public keys; links as links; leaves out --exclude matches', async () => {
      seed();
      symlinkSync('README.md', join(f.ws, 'readme-link'));
      const { lines } = await run({ exclude: ['notes/'] });
      const names = entryNames(await validated(f.out));
      for (const name of [
        'workspace/README.md', 'workspace/.git/HEAD', 'workspace/.builders/spir-7/.git', 'workspace/.builders/spir-7/README.md',
        'workspace/id_rsa.pub', 'workspace/src/main.ts', 'workspace/readme-link', 'rows.json', 'manifest.json',
      ]) {
        expect(names).toContain(name);
      }
      expect(names.some((n) => n.startsWith('workspace/notes'))).toBe(false);
      expect(names.some((n) => n.startsWith('workspace/node_modules'))).toBe(false);
      const link = (await validated(f.out)).entries.find((e) => e.name === 'workspace/readme-link');
      expect(link?.type).toBe('symlink');
      expect(link?.linkname).toBe('README.md');
      expect(lines).toContain('Excluded by --exclude notes/: notes');
    });

    it('says how many transcripts travel and how many stay, with the reasons; one naming several cwds in the workspace travels', async () => {
      seed();
      const folder = join(f.projects, encodeClaudeProjectDir(f.ws));
      write(join(folder, 'aaaaaaaa-0000-4000-8000-000000000001.jsonl'),
        `${JSON.stringify({ type: 'user', cwd: f.ws })}\n${JSON.stringify({ type: 'user', cwd: join(f.ws, 'src') })}\n`);
      write(join(folder, 'aaaaaaaa-0000-4000-8000-000000000002.jsonl'), `${JSON.stringify({ type: 'summary' })}\n`);
      write(join(folder, 'aaaaaaaa-0000-4000-8000-000000000003.jsonl'),
        `${JSON.stringify({ type: 'user', cwd: f.ws })}\n${JSON.stringify({ type: 'user', cwd: f.home })}\n`);
      const { lines } = await run();
      expect(lines).toContain('Transcripts: 3 travel, 2 stay (1 record no working directory; 1 name a working directory outside this workspace\'s paths).');
    });

    it('prints one line per agent, carries the conversations, and writes the rows and manifest', async () => {
      seed();
      const { lines, result } = await run();
      expect(lines).toContain(`  architect main: carried (1 session, ${statSync(join(f.projects, encodeClaudeProjectDir(f.ws), `${MAIN_SESSION}.jsonl`)).size} B)`);
      expect(lines.find((l) => l.startsWith('  builder spir-7: '))).toMatch(/^ {2}builder spir-7: carried \(1 session, \d+ B\)$/);
      expect(lines).toContain('Held messages: 1 held message stays on this machine (messages are not carried).');
      expect(lines).toContain('Transcripts: 2 travel, none stay.');
      expect(lines).toContain(`Trust: ${f.ws} was trusted by Claude Code (recorded)`);
      expect(lines).toContain(`Trust: ${f.wt} has no trust decision in Claude Code's state; nothing recorded`);
      expect(lines.some((l) => l.includes('may contain secrets'))).toBe(true);

      const m = result.manifest;
      expect(m.source).toEqual({ towerId: 'tower-id-1', towerSlug: 'source-tower', hostname: 'source-host' });
      expect(m.harnessVersions).toEqual({ claude: '2.1.400' });
      expect(m.exportedAt).toBe(NOW.toISOString());
      expect(m.trust).toEqual([{ harness: 'claude', path: f.ws, trusted: true }]);
      expect(m.trustNotRead).toBeNull();
      expect(m.agents.map((a) => [a.kind, a.id, a.carried])).toEqual([['architect', 'main', true], ['builder', 'spir-7', true]]);
      expect(m.conversations).toEqual(expect.arrayContaining([
        { harness: 'claude', folder: encodeClaudeProjectDir(f.ws), cwd: f.ws, sessions: 1 },
        { harness: 'claude', folder: encodeClaudeProjectDir(f.wt), cwd: f.wt, sessions: 1 },
      ]));

      const archive = await validated(f.out);
      expect(entryNames(archive)).toContain(`conversations/claude/${encodeClaudeProjectDir(f.ws)}/${MAIN_SESSION}.jsonl`);
      const rows = archive.rows as Record<string, unknown>;
      expect(Object.keys(rows)).toEqual(['known_workspaces', 'architect', 'builders', 'cron_tasks']);
      expect(rows.architect).toEqual([{ id: 'main', session_id: MAIN_SESSION, cmd: 'claude --dangerously-skip-permissions', started_at: '2026-12-01T00:00:00.000Z' }]);
      expect(rows.cron_tasks).toEqual([{ task_name: 'nightly', enabled: 1 }]);
    });

    it('carries the Attention history and says what an older Codev does with it; --no-attention-history leaves it out (Spec 2303)', async () => {
      seed();
      const none = await run({ output: join(f.root, 'out', 'none.tar.gz') });
      expect(none.lines).toContain('Attention history: none.');
      const db = new Database(f.dbPath);
      recordList(db, f.ws, loggedList('## Open\n\n### web-1 · Keep it?\n\n**Your word:** `yes`\n'), { now: 1 });
      recordRequest(db, { workspacePath: f.ws, to: 'main', text: 'Words', requestId: 'p' }, () => {}, { now: 2 });
      db.close();

      const whole = await run();
      expect(whole.lines).toContain(
        'Attention history: 1 item and 1 request. Importing this archive needs a Codev with Attention history; --no-attention-history makes one an older Codev takes.',
      );
      const rowsOf = async (path: string) => (await validated(path)).rows as WorkspaceRows;
      expect((await rowsOf(f.out)).attention).toMatchObject({ items: [{ item_id: 'web-1', left_at: null }], thread: [{ kind: 'question', text: 'Words' }], requestsDone: [] });

      const left = join(f.root, 'out', 'left.tar.gz');
      const without = await run({ output: left, attentionHistory: false });
      expect(without.lines).toContain('Attention history: 1 item and 1 request left out, and kept on this machine (--no-attention-history).');
      expect(await rowsOf(left)).toEqual(await rowsOf(join(f.root, 'out', 'none.tar.gz')));
    });

    it('says a Tower not yet run on this Codev keeps no items (Spec 2303)', async () => {
      seed({ extra: (db) => db.exec('DROP TABLE attention_item_text; DROP TABLE attention_item_ruling; DROP TABLE attention_item;') });
      expect((await run()).lines).toContain('Attention history: none. This Tower has not yet run on a Codev that keeps one.');
    });

    it('says so when a stopped workspace has no builder rows', async () => {
      seed({ builders: false });
      const { lines, result } = await run();
      expect(result.manifest.agents.filter((a) => a.kind === 'builder')).toEqual([]);
      expect(lines.some((l) => l.startsWith('  No builder rows: a stopped workspace has none') && l.includes('afx spawn <id> --resume'))).toBe(true);
    });

    it('leaves out a sibling architect with no conversation, and writes its builders as reporting to main', async () => {
      seed({
        extra: (db) => {
          db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, session_id) VALUES (?, 'ops', 0, 0, 'claude', '2026-12-01T00:00:00.000Z', '44444444-4444-4444-8444-444444444444')").run(f.ws);
          db.prepare("UPDATE builders SET spawned_by_architect = 'ops' WHERE id = 'spir-7'").run();
        },
      });
      const { lines } = await run();
      expect(lines.find((l) => l.startsWith('  architect ops: '))).toMatch(/not carried: .*afx workspace add-architect --name ops/);
      expect(lines).toContain('  builder spir-7 was spawned by architect ops, which does not travel; on the copy it reports to main.');
      const rows = (await validated(f.out)).rows as { architect: { id: string }[]; builders: { id: string; spawned_by_architect: string | null }[] };
      expect(rows.architect.map((a) => a.id)).toEqual(['main']);
      expect(rows.builders).toEqual([expect.objectContaining({ id: 'spir-7', spawned_by_architect: null })]);
    });

    it('warns about a builder row whose worktree lies outside the workspace, and still exports it', async () => {
      const outside = join(f.root, 'elsewhere-wt');
      mkdirSync(outside, { recursive: true });
      seed({ worktreePath: outside });
      const { lines } = await run();
      expect(lines).toContain(`  Warning: builder spir-7's worktree ${outside} does not lie under the workspace, so import will refuse this row, and with it the whole archive.`);
      const rows = (await validated(f.out)).rows as { builders: { id: string; worktree: string }[] };
      expect(rows.builders).toEqual([expect.objectContaining({ id: 'spir-7', worktree: outside })]);
      expect(validateRows(rows, f.ws, null)).toMatchObject({ ok: false, refusals: [expect.objectContaining({ rule: 'containment' })] });
    });

    it('keeps a builder\'s spawning architect when that architect travels', async () => {
      seed({ extra: (db) => db.prepare("UPDATE builders SET spawned_by_architect = 'main' WHERE id = 'spir-7'").run() });
      const { lines } = await run();
      expect(lines.some((l) => l.includes('which does not travel'))).toBe(false);
      const rows = (await validated(f.out)).rows as { builders: { spawned_by_architect: string | null }[] };
      expect(rows.builders[0].spawned_by_architect).toBe('main');
    });

    it("records in the manifest why nothing about trust travelled when Claude Code's state cannot be read (B2)", async () => {
      seed();
      writeFileSync(join(f.home, '.claude.json'), 'not json');
      const { lines, result } = await run();
      const reason = `${join(f.home, '.claude.json')} is not valid JSON`;
      expect(lines).toContain(`Trust: nothing recorded, because ${reason}`);
      expect(result.manifest.trust).toEqual([]);
      expect(result.manifest.trustNotRead).toBe(reason);
    });

    it('reports a source not connected to Codev Cloud by hostname alone', async () => {
      seed();
      unlinkSync(join(f.stateDir, 'cloud-config.json'));
      const { lines, result } = await run({}, { claudeVersion: () => null });
      expect(result.manifest.source).toEqual({ towerId: null, towerSlug: null, hostname: 'source-host' });
      expect(result.manifest.harnessVersions.claude).toBeNull();
      expect(lines).toContain('Source: source-host (not connected to Codev Cloud); Claude Code version unknown (claude --version failed).');
    });
  });

  // ==========================================================================
  // X3: refusals, one test each
  // ==========================================================================

  describe('X3 refusals (nothing is written)', () => {
    it('refuses on Windows, at once', async () => {
      seed();
      forceHostPlatform('win32');
      const err = await failure();
      expect(err.message).toMatch(/^afx workspace export is not supported on Windows: /);
      expect(existsSync(f.out)).toBe(false);
    });

    it('refuses on a platform other than macOS and Linux', async () => {
      seed();
      forceHostPlatform('freebsd');
      expect((await failure()).message).toMatch(/not supported on freebsd/);
      expect(existsSync(f.out)).toBe(false);
    });

    it('refuses a registered workspace whose folder does not exist', async () => {
      const missing = join(f.root, 'work', 'gone');
      seed({ workspacePath: missing });
      const err = await refusal({ workspace: missing });
      expect(err.refusals).toEqual([`The workspace folder ${missing} does not exist.`]);
    });

    it.skipIf(process.getuid?.() === 0)('refuses a known worktree whose path cannot be checked for links, naming the error', async () => {
      const locked = join(f.root, 'locked');
      mkdirSync(join(locked, 'wt'), { recursive: true });
      seed({ worktreePath: join(locked, 'wt') });
      chmodSync(locked, 0o000);
      try {
        const err = await refusal();
        expect(err.refusals).toEqual([expect.stringMatching(new RegExp(`The worktree ${join(locked, 'wt')} could not be checked for symbolic links \\(EACCES\\)`))]);
      } finally {
        chmodSync(locked, 0o755);
      }
    });

    it('refuses when a git config file that would travel cannot be read by git', async () => {
      seed();
      const modules = join(f.ws, '.git', 'modules', 'broken');
      write(join(modules, 'HEAD'), 'ref: refs/heads/main\n');
      write(join(modules, 'config'), 'this is [not a config\n');
      const err = await refusal();
      expect(err.refusals).toEqual([expect.stringMatching(/^\.git\/modules\/broken\/config could not be read by git \(.*\), so it could not be checked for credentials\.$/)]);
    });

    it('refuses a name two workspaces answer to, asking for the full path', async () => {
      const twin = join(f.root, 'other', 'myrepo');
      mkdirSync(twin, { recursive: true });
      seed({ extra: (db) => db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'myrepo')").run(twin) });
      expect((await failure({ workspace: 'myrepo' })).message).toMatch(/ambiguous.*Pass the full path/);
    });

    it('refuses when the workspace is the home directory', async () => {
      seed();
      const err = await refusal({}, { homeDir: f.ws });
      expect(err.refusals[0]).toMatch(/is the home directory/);
    });

    it('refuses when the workspace holds the home directory', async () => {
      seed();
      const err = await refusal({}, { homeDir: join(f.ws, 'home') });
      expect(err.refusals.join('\n')).toMatch(/holds the home directory/);
    });

    it('refuses when the workspace is or holds the Tower state directory', async () => {
      seed();
      expect((await refusal({}, { stateDir: f.ws })).refusals.join('\n')).toMatch(/is the Tower state directory/);
      expect((await refusal({}, { stateDir: join(f.ws, 'state') })).refusals.join('\n')).toMatch(/holds the Tower state directory/);
    });

    it('refuses when the workspace is ~/Library on macOS', async () => {
      forceHostPlatform('darwin');
      const target = join(f.home, 'Library');
      mkdirSync(target, { recursive: true });
      seed({ workspacePath: target });
      const err = await refusal({ workspace: target });
      expect(err.refusals).toEqual([`${target} is ~/Library. Export a repository folder that holds no home or state directory.`]);
    });

    it.skipIf(process.getuid?.() === 0)('refuses, never passes, when a protected directory cannot be resolved', async () => {
      seed();
      const locked = join(f.root, 'locked-home');
      mkdirSync(join(locked, 'me'), { recursive: true });
      chmodSync(locked, 0o000);
      try {
        const err = await refusal({}, { homeDir: join(locked, 'me') });
        expect(err.refusals).toEqual([
          `${f.ws} could not be checked against the home and state directories (EACCES). Export refuses a folder it cannot check.`,
        ]);
      } finally {
        chmodSync(locked, 0o755);
      }
    });

    it.each([
      ['.claude', /Claude Code's home/],
      ['.codex', /Codex's home/],
      ['.config', /~\/\.config/],
      ['.ssh', /~\/\.ssh/],
    ])('refuses when the workspace is the harness or config home %s', async (dir, what) => {
      const target = join(f.home, dir);
      mkdirSync(target, { recursive: true });
      seed({ workspacePath: target });
      const err = await refusal({ workspace: target });
      expect(err.refusals.join('\n')).toMatch(what);
    });

    it('refuses when the workspace holds a harness home (another user\'s home inside it)', async () => {
      seed();
      const err = await refusal({}, { homeDir: join(f.ws, 'users', 'someone') });
      expect(err.refusals.join('\n')).toMatch(/holds the home directory/);
      expect(err.refusals.join('\n')).toMatch(/holds Claude Code's home/);
    });

    it('refuses a remote URL with a password, naming the remote and the fix, never the secret', async () => {
      seed();
      git(f.ws, 'remote', 'add', 'origin', 'https://alice:s3cr3t-pass@example.invalid/org/repo.git');
      const err = await refusal();
      const text = err.refusals.join('\n');
      expect(text).toMatch(/\.git\/config: remote\.origin\.url carries a password/);
      expect(text).toContain(`git -C ${f.ws} remote set-url origin https://example.invalid/org/repo.git`);
      expect(err.message).not.toContain('s3cr3t-pass');
    });

    it('refuses a remote URL whose user part is a token', async () => {
      seed();
      git(f.ws, 'remote', 'add', 'origin', 'https://ghp_abcdefghijklmnopqrstuvwxyz0123456789@github.example.invalid/org/repo.git');
      const err = await refusal();
      expect(err.refusals.join('\n')).toMatch(/remote\.origin\.url carries a token/);
      expect(err.message).not.toContain('ghp_abcdefghij');
    });

    it('refuses an Authorization http.extraheader', async () => {
      seed();
      git(f.ws, 'config', 'http.https://example.invalid/.extraheader', 'Authorization: Bearer hidden-bearer-value');
      const err = await refusal();
      expect(err.refusals.join('\n')).toMatch(/sets an Authorization header in http\.https:\/\/example\.invalid\/\.extraheader/);
      expect(err.message).not.toContain('hidden-bearer-value');
    });

    it('refuses a credential in a submodule\'s git config, which would travel too', async () => {
      seed();
      const modules = join(f.ws, '.git', 'modules', 'libs', 'dep');
      write(join(modules, 'HEAD'), 'ref: refs/heads/main\n');
      write(join(modules, 'config'), '[remote "origin"]\n\turl = https://bob:other-secret@example.invalid/dep.git\n');
      const err = await refusal();
      expect(err.refusals.join('\n')).toMatch(/\.git\/modules\/libs\/dep\/config: remote\.origin\.url carries a password/);
    });

    it('refuses a folder that is not the top of a git repository', async () => {
      const sub = join(f.ws, 'src');
      seed({ workspacePath: sub });
      const err = await refusal({ workspace: sub });
      expect(err.refusals).toEqual([expect.stringMatching(/is not the top of a git repository: its repository's top is/)]);
    });

    it('refuses a folder that is not in a git repository at all', async () => {
      const plain = join(f.root, 'plain');
      mkdirSync(plain);
      seed({ workspacePath: plain });
      const err = await refusal({ workspace: plain });
      expect(err.refusals).toEqual([expect.stringMatching(/is not the top of a git repository \(/)]);
    });

    it('refuses a workspace path reached through a symbolic link', async () => {
      const link = join(f.root, 'linked-repo');
      symlinkSync(f.ws, link);
      seed({ workspacePath: link });
      const err = await refusal({ workspace: link });
      expect(err.refusals).toEqual([expect.stringMatching(new RegExp(`The workspace ${link} is reached through a symbolic link \\(its real path is ${f.ws}\\)`))]);
    });

    it('refuses a known worktree path reached through a symbolic link', async () => {
      const link = join(f.root, 'linked-worktree');
      symlinkSync(f.wt, link);
      seed({ worktreePath: link });
      const err = await refusal();
      expect(err.refusals).toEqual([expect.stringMatching(new RegExp(`The worktree ${link} is reached through a symbolic link`))]);
    });

    it('refuses a copy that has not been cut over', async () => {
      seed({
        extra: (db) => db.prepare(`INSERT INTO workspace_imports (workspace_path, source, exported_at, imported_at, archive_sha256, conversation_folders)
          VALUES (?, ?, '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', ?, '[]')`)
          .run(f.ws, JSON.stringify({ towerId: 't', towerSlug: 'origin-tower', hostname: 'h' }), 'a'.repeat(64)),
      });
      const err = await refusal();
      expect(err.refusals).toEqual([expect.stringMatching(/is a copy of origin-tower · not cut over\. A copy cannot be exported until it is cut over \(afx workspace cutover/)]);
    });

    it('exports a copy once it has been cut over', async () => {
      seed({
        extra: (db) => db.prepare(`INSERT INTO workspace_imports (workspace_path, source, exported_at, imported_at, archive_sha256, conversation_folders, cutover_at)
          VALUES (?, ?, '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', ?, '[]', '2026-12-03T00:00:00.000Z')`)
          .run(f.ws, JSON.stringify({ towerId: 't', towerSlug: 'origin-tower', hostname: 'h' }), 'a'.repeat(64)),
      });
      const { result } = await run();
      expect(result.manifest.workspacePath).toBe(f.ws);
    });
  });

  // ==========================================================================
  // X6: the source is unchanged
  // ==========================================================================

  describe('X6 export changes nothing on the source', () => {
    function dumpTables(): string {
      const db = new Database(f.dbPath, { readonly: true });
      try {
        const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
        return JSON.stringify(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}"`).all()]));
      } finally {
        db.close();
      }
    }

    function listing(root: string): Map<string, string> {
      const out = new Map<string, string>();
      const visit = (dir: string, rel: string) => {
        for (const name of readdirSync(dir).sort()) {
          const abs = join(dir, name);
          const r = rel === '' ? name : `${rel}/${name}`;
          const st = lstatSync(abs);
          out.set(r, `${st.mode}:${st.size}:${st.mtimeMs}`);
          if (st.isDirectory()) visit(abs, r);
        }
      };
      visit(root, '');
      return out;
    }

    it('leaves every table, and the workspace and home with their mtimes, as they were, apart from the output file', async () => {
      seed();
      const out = join(f.ws, 'export.codev-workspace.tar.gz');
      const tablesBefore = dumpTables();
      const wsBefore = listing(f.ws);
      const homeBefore = listing(f.home);

      await run({ output: out });

      expect(dumpTables()).toBe(tablesBefore);
      const wsAfter = listing(f.ws);
      expect(wsAfter.has('export.codev-workspace.tar.gz')).toBe(true);
      wsAfter.delete('export.codev-workspace.tar.gz');
      expect(wsAfter).toEqual(wsBefore);
      expect(listing(f.home)).toEqual(homeBefore);
      expect(entryNames(await validated(out)).some((n) => n.includes('export.codev-workspace'))).toBe(false);
    });
  });

  // ==========================================================================
  // X7: a running workspace
  // ==========================================================================

  describe('X7 a running workspace', () => {
    it('carries a transcript being written up to its last complete line, and the archive validates', async () => {
      seed();
      const file = join(f.projects, encodeClaudeProjectDir(f.ws), `${MAIN_SESSION}.jsonl`);
      const complete = readFileSync(file, 'utf8');
      appendFileSync(file, `{"type":"assistant","cwd":"${f.ws}","partial`);
      await run();
      const archive = await validated(f.out);
      const entry = archive.entries.find((e) => e.name === `conversations/claude/${encodeClaudeProjectDir(f.ws)}/${MAIN_SESSION}.jsonl`);
      expect(entry?.size).toBe(Buffer.byteLength(complete));
      expect(archive.manifest.agents[0]).toMatchObject({ id: 'main', carried: true });
    });

    it('does not carry lines appended after the transcript was checked', async () => {
      seed();
      const file = join(f.projects, encodeClaudeProjectDir(f.ws), `${MAIN_SESSION}.jsonl`);
      const checked = readFileSync(file);
      let appended = false;
      await run({}, {
        print: (line) => {
          // Printed after selection, before any entry is written.
          if (!appended && line.startsWith('Exporting ')) {
            appendFileSync(file, `${JSON.stringify({ type: 'user', cwd: '/somewhere/else' })}\n`);
            appended = true;
          }
        },
      });
      expect(appended).toBe(true);
      const archive = await validated(f.out);
      const entry = archive.entries.find((e) => e.name === `conversations/claude/${encodeClaudeProjectDir(f.ws)}/${MAIN_SESSION}.jsonl`);
      expect(entry?.size).toBe(checked.length);
      expect(decompressed(f.out)).not.toContain('/somewhere/else');
    });

    it('skips, and names, a workspace file removed between the walk and the write', async () => {
      seed();
      const gone = join(f.ws, 'src', 'main.ts');
      const lines: string[] = [];
      const result = await workspaceExport({ workspace: f.ws, output: f.out }, deps({
        print: (line) => {
          if (line.startsWith('Exporting ')) unlinkSync(gone);
          lines.push(line);
        },
      }));
      expect(result.vanished).toEqual(['src/main.ts']);
      expect(lines).toContain('Vanished during export (not carried): src/main.ts');
      expect(entryNames(await validated(f.out))).not.toContain('workspace/src/main.ts');
    });

    it('removes the partial archive when writing fails part-way', async () => {
      seed();
      const transcriptFile = join(f.projects, encodeClaudeProjectDir(f.ws), `${MAIN_SESSION}.jsonl`);
      const err = await failure({}, {
        print: (line) => {
          if (line.startsWith('Exporting ')) unlinkSync(transcriptFile);
        },
      });
      expect(err.message).toMatch(/ENOENT/);
      expect(existsSync(f.out)).toBe(false);
    });
  });

  // ==========================================================================
  // X8: secret canaries
  // ==========================================================================

  describe('X8 secret canaries', () => {
    it('finds no canary in the decompressed archive, rows.json and manifest.json included', async () => {
      seed();
      await run();
      const bytes = decompressed(f.out);
      expect(bytes).toContain('rows.json');
      expect(bytes).toContain('"format": "codev-workspace-export"');
      for (const canary of ALL_CANARIES) expect(bytes, canary).not.toContain(canary);
    });

    it('with --include-env finds the three .env canaries and no other', async () => {
      seed();
      await run({ includeEnv: true });
      const bytes = decompressed(f.out);
      for (const canary of ENV_CANARIES) expect(bytes, canary).toContain(canary);
      for (const canary of ALL_CANARIES.filter((c) => !ENV_CANARIES.includes(c))) expect(bytes, canary).not.toContain(canary);
    });
  });
});

// ============================================================================
// Pure helpers
// ============================================================================

describe('Spec 2104 export helpers', () => {
  it('urlCredential: a password or a token-shaped user is a credential; an ssh user or a plain name is not', () => {
    expect(urlCredential('https://user:pass@example.invalid/r.git')).toBe('password');
    expect(urlCredential('ssh://git:pw@example.invalid/r.git')).toBe('password');
    expect(urlCredential('https://ghp_abc123@github.example.invalid/r.git')).toBe('token');
    expect(urlCredential('https://x-access-token:ghs_abc@github.example.invalid/r.git')).toBe('password');
    expect(urlCredential('https://glpat-abcdef@gitlab.example.invalid/r.git')).toBe('token');
    expect(urlCredential('https://a1b2c3d4e5f6g7h8i9j0k1@example.invalid/r.git')).toBe('token');
    expect(urlCredential('https://alice@bitbucket.example.invalid/team/r.git')).toBeNull();
    expect(urlCredential('ssh://git@github.example.invalid/org/r.git')).toBeNull();
    expect(urlCredential('git@github.example.invalid:org/r.git')).toBeNull();
    expect(urlCredential('https://user:@example.invalid/r.git')).toBeNull();
    expect(urlCredential('https://example.invalid/r.git')).toBeNull();
    expect(urlCredential('not a url')).toBeNull();
  });

  it('gitConfigFiles: the configs of .git folders, worktrees and submodules, and nothing named config elsewhere', () => {
    const entry = (type: WalkEntry['type'], relPath: string): WalkEntry =>
      (type === 'file' ? { type, relPath, absPath: `/w/${relPath}`, size: 1 } : { type, relPath, absPath: `/w/${relPath}` }) as WalkEntry;
    const entries: WalkEntry[] = [
      entry('directory', '.git'),
      entry('file', '.git/config'),
      entry('file', '.git/HEAD'),
      entry('directory', '.git/refs'),
      entry('directory', '.git/refs/heads'),
      entry('file', '.git/refs/heads/config'),
      entry('directory', '.git/worktrees'),
      entry('directory', '.git/worktrees/spir-7'),
      entry('file', '.git/worktrees/spir-7/config.worktree'),
      entry('directory', '.git/modules'),
      entry('directory', '.git/modules/libs'),
      entry('directory', '.git/modules/libs/dep'),
      entry('file', '.git/modules/libs/dep/HEAD'),
      entry('file', '.git/modules/libs/dep/config'),
      entry('directory', 'vendor'),
      entry('directory', 'vendor/x'),
      entry('directory', 'vendor/x/.git'),
      entry('file', 'vendor/x/.git/config'),
      entry('file', 'app/config'),
    ];
    expect(gitConfigFiles(entries).map((e) => e.relPath).sort()).toEqual([
      '.git/config', '.git/modules/libs/dep/config', '.git/worktrees/spir-7/config.worktree', 'vendor/x/.git/config',
    ]);
  });
});
