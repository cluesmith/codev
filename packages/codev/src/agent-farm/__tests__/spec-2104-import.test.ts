/**
 * Spec 2104 (plan phase 6): `afx workspace import`, called as a function over an archive that
 * `afx workspace export` made from a scratch world.
 *
 * Tower's route runs for real (`answerImportRecords`, over a scratch database and the same
 * scratch home the command writes into), so every refusal and every row is the route's own;
 * only the HTTP hop is left out (the e2e test makes it).
 *
 * - I1: refused on Windows and without Tower.
 * - I2/I2a: each crafted archive, and a row that fails validation, refused with nothing written.
 * - I3: a missing parent is created; an unwritable one refuses with the path and the reason.
 * - I3a: a path X3's list refuses, a path in a dot-folder of the home directory, in Tower's state
 *   directory, in ~/Library (macOS) or in ~/AppData (Windows, the list alone: import refuses on
 *   Windows at once) are refused before anything is written, a symbolic link on the way included;
 *   `--dry-run` reports the same refusal; a home it cannot read is a refusal, never a pass.
 * - I4: something at the path (an empty folder), and an existing conversation folder, refused and
 *   named; `--dry-run` reports every item and writes nothing; of two concurrent imports one wins.
 * - I5: files before rows; one transaction of rows with the first messages.
 * - I6: free space; a route failure removes exactly what was claimed; an archive changed in
 *   place after validation is refused at the changed entry; a lost answer is settled by asking.
 * - I7: the output, the sign-in command, and the predicted first-run screens.
 *
 * Import runs only on macOS and Linux, so this file does not run on Windows.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ImportRecordsRequest, ImportRecordsResponse, WorkspaceRows } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { GLOBAL_CURRENT_VERSION } from '../db/migrations.js';
import { workspaceExport } from '../commands/workspace-export.js';
import {
  ImportFailedError, ImportRefusedError, TowerNoAnswerError, workspaceImport,
  type ImportRecordsCall, type WorkspaceImportDeps, type WorkspaceImportOptions, type WorkspaceImportResult,
} from '../commands/workspace-import.js';
import { answerImportRecords, type WorkspaceImportDeps as RouteDeps } from '../servers/workspace-import.js';
import { importPathRefusals } from '../lib/workspace-import/protected-paths.js';
import type { ManifestFields } from '../lib/workspace-archive/manifest.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';
import { craftArchive, type CraftEntry } from './helpers/workspace-archive-craft.js';

const onWindows = process.platform === 'win32';
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const BUILDER_SESSION = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-08T01:15:00.000Z');
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0, 0);
const ARCHITECT_CMD = 'claude --dangerously-skip-permissions';
/** The state directory the scratch route answers with: a name only, never created. */
const TOWER_STATE = '/srv/scratch-tower-state';

const savedGitEnv = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [
    '-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function transcript(cwd: string, sessionId: string, lines = 2): string {
  let out = '';
  for (let i = 0; i < lines; i++) out += `${JSON.stringify({ type: 'user', sessionId, cwd, n: i })}\n`;
  return out;
}

/** The source world, built and exported once; the workspace is then parked out of the way. */
interface World {
  root: string;
  ws: string;
  wt: string;
  srcHome: string;
  stateDir: string;
  dbPath: string;
  archive: string;
  parked: string;
  /** `git status --porcelain` of the workspace and of the builder worktree, as exported. */
  sourceStatus: [string, string];
}

let w: World;

function park(): void {
  renameSync(w.ws, w.parked);
  rmSync(join(w.root, 'work'), { recursive: true, force: true });
}

function unpark(): void {
  mkdirSync(dirname(w.ws), { recursive: true });
  renameSync(w.parked, w.ws);
}

/** Export the source world (unparked) to `out`. */
async function exportTo(out: string): Promise<void> {
  await workspaceExport({ workspace: w.ws, output: out }, {
    cwd: w.root, homeDir: w.srcHome, stateDir: w.stateDir, dbPath: w.dbPath,
    now: () => NOW, hostname: () => 'source-host', claudeVersion: () => '2.1.400', print: () => {},
  });
}

beforeAll(async () => {
  if (onWindows) return;
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-import-')));
  const ws = join(root, 'work', 'myrepo');
  const wt = join(ws, '.builders', 'spir-7');
  const srcHome = join(root, 'src-home');
  const stateDir = join(root, 'state');
  w = {
    root, ws, wt, srcHome, stateDir, dbPath: join(stateDir, 'global.db'), archive: join(root, 'myrepo.codev-workspace.tar.gz'),
    parked: join(root, 'parked-myrepo'), sourceStatus: ['', ''],
  };

  mkdirSync(ws, { recursive: true });
  git(ws, 'init', '-q', '-b', 'main');
  write(join(ws, 'README.md'), '# myrepo\n');
  write(join(ws, '.gitignore'), '.builders/\n.env\nsecrets/\n');
  write(join(ws, 'src', 'main.ts'), 'export const x = 1;\n');
  // A `.env*` file git tracks travels whatever its name; the untracked `.env` does not.
  write(join(ws, '.env.example'), 'API_KEY=\n');
  write(join(ws, '.env'), 'API_KEY=not-for-the-copy\n');
  // Likewise a credential-named file: a committed server.key travels (its content is in .git
  // anyway); an untracked one, here under an ignored folder, does not.
  write(join(ws, 'server.key'), 'committed by mistake\n');
  write(join(ws, 'secrets', 'server.key'), 'never-for-the-copy\n');
  git(ws, 'add', 'README.md', '.gitignore', 'src/main.ts', '.env.example', 'server.key');
  git(ws, 'commit', '-q', '-m', 'init');
  git(ws, 'worktree', 'add', '-q', '-b', 'builder/spir-7', wt);
  w.sourceStatus = [git(ws, 'status', '--porcelain'), git(wt, 'status', '--porcelain')];

  const projects = join(srcHome, '.claude', 'projects');
  write(join(projects, encodeClaudeProjectDir(ws), `${MAIN_SESSION}.jsonl`), transcript(ws, MAIN_SESSION));
  write(join(projects, encodeClaudeProjectDir(wt), `${BUILDER_SESSION}.jsonl`), transcript(wt, BUILDER_SESSION, 3));
  write(join(srcHome, '.claude.json'), JSON.stringify({ projects: { [ws]: { hasTrustDialogAccepted: true }, [wt]: { hasTrustDialogAccepted: false } } }));

  mkdirSync(stateDir, { recursive: true });
  const db = new Database(w.dbPath);
  db.exec(GLOBAL_SCHEMA);
  for (let v = 1; v <= GLOBAL_CURRENT_VERSION; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
  db.prepare("INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES (?, 'myrepo', 'myrepo')").run(ws);
  db.prepare('INSERT INTO architect (workspace_path, id, pid, port, cmd, started_at, terminal_id, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ws, 'main', 4242, 4300, ARCHITECT_CMD, '2026-12-01T00:00:00.000Z', 'term-main', MAIN_SESSION);
  db.prepare(`INSERT INTO builders (workspace_path, id, name, port, pid, status, phase, worktree, branch, type, issue_number, terminal_id, started_at, updated_at)
    VALUES (?, 'spir-7', 'Spec 7', 4400, 5151, 'implementing', 'implement', ?, 'builder/spir-7', 'spec', '7', 'term-b', '2026-12-01T01:00:00.000Z', '2026-12-01T02:00:00.000Z')`)
    .run(ws, wt);
  db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, enabled) VALUES ('c1', ?, 'nightly', 1700000000, 'success', 1)").run(ws);
  db.close();

  await exportTo(w.archive);
  park();
});

afterAll(() => {
  if (onWindows) return;
  if (savedGitEnv.global === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedGitEnv.global;
  if (savedGitEnv.nosystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  else process.env.GIT_CONFIG_NOSYSTEM = savedGitEnv.nosystem;
  rmSync(w.root, { recursive: true, force: true });
});

// The target machine, fresh for each test: the workspace path's parents absent, a new home, a new database.
let home: string;
let projects: string;
let db: Database.Database;
let lines: string[];
let calls: ImportRecordsRequest[];

beforeEach(() => {
  if (onWindows) return;
  rmSync(join(w.root, 'work'), { recursive: true, force: true });
  home = mkdtempSync(join(w.root, 'home-'));
  projects = join(home, '.claude', 'projects');
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  lines = [];
  calls = [];
});

afterEach(() => {
  if (onWindows) return;
  db.close();
  // A test may leave a folder read-only; give everything back its write bit before removal.
  for (const p of [join(w.root, 'work'), home]) if (existsSync(p)) execFileSync('chmod', ['-R', 'u+rwx', p]);
});

function routeDeps(): RouteDeps {
  return { db: () => db, homeDir: () => home, stateDir: () => TOWER_STATE, activeWorkspaces: async () => [], now: () => T0 };
}

/** Tower's route, run for real over the scratch database and home, as the command's `tower`. */
const route: ImportRecordsCall = async (request) => {
  calls.push(request);
  return (await answerImportRecords(JSON.parse(JSON.stringify(request)), routeDeps())).body;
};

function deps(extra: Partial<WorkspaceImportDeps> = {}): WorkspaceImportDeps {
  return {
    cwd: w.root,
    homeDir: home,
    stateDir: join(w.root, 'target-state'),
    tower: route,
    towerRunning: async () => true,
    freeBytes: () => Number.MAX_SAFE_INTEGER,
    checkHarness: async (name) => ({ name, installed: true, signedIn: true, plan: null, reason: null }),
    claudeVersion: () => '2.1.500',
    workspaceCommands: () => ({ architect: ARCHITECT_CMD, builder: 'claude' }),
    // Off a terminal, whatever runs the suite: the trust offer itself is spec-2104-trust.test.ts's.
    interactive: false,
    answerTrust: async () => {
      throw new Error('the trust offer is not made off a terminal');
    },
    print: (line) => lines.push(line),
    ...extra,
  };
}

function run(options: Partial<WorkspaceImportOptions> = {}, extra: Partial<WorkspaceImportDeps> = {}): Promise<WorkspaceImportResult> {
  return workspaceImport({ archive: w.archive, ...options }, deps(extra));
}

async function rejection<T extends Error>(promise: Promise<unknown>, type: new (...args: never[]) => T): Promise<T> {
  const err = await promise.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(type);
  return err as T;
}

function rowCount(table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function folderOf(p: string): string {
  return join(projects, encodeClaudeProjectDir(p));
}

/** Nothing of the import on disk or in the database. */
function expectNothingWritten(): void {
  expect(existsSync(w.ws)).toBe(false);
  expect(existsSync(folderOf(w.ws))).toBe(false);
  expect(existsSync(folderOf(w.wt))).toBe(false);
  for (const table of ['known_workspaces', 'architect', 'builders', 'cron_tasks', 'workspace_imports', 'mailbox']) expect(rowCount(table)).toBe(0);
}

/** An archive whose workspace is at `workspacePath`, with no agents and no conversations. */
async function craftAt(workspacePath: string, fields: Partial<ManifestFields> = {}, rows: Partial<WorkspaceRows> = {}): Promise<string> {
  const archive = join(w.root, 'crafted.tar.gz');
  const name = basename(workspacePath);
  await craftArchive(archive, [{ name: 'workspace/a.txt', body: 'a' }], {
    fields: {
      codevVersion: '4.0.0-test', exportedAt: NOW.toISOString(), platform: 'linux', workspacePath, workspaceName: name,
      source: { towerId: null, towerSlug: null, hostname: 'source-host' }, harnessVersions: { claude: null }, includesEnv: false,
      trust: [], trustNotRead: null, excluded: { credentialFiles: [], envFiles: [], folders: [], special: [] }, conversations: [], agents: [],
      ...fields,
    },
    rows: { known_workspaces: { workspace_path: workspacePath, name, address_name: null }, architect: [], builders: [], cron_tasks: [], ...rows },
  });
  return archive;
}

describe.skipIf(onWindows)('Spec 2104 afx workspace import', () => {
  // ==========================================================================
  // Success (I5, I7)
  // ==========================================================================

  describe('a whole import', () => {
    it('puts the files in place, then Tower writes the rows and the first messages', async () => {
      const result = await run();
      expect(result).toMatchObject({ outcome: 'imported', workspacePath: w.ws, written: { architects: 1, builders: 1, cronTasks: 1, firstMessages: 1 } });

      // The folder at the same path, with the worktree, and the conversations in their folders.
      expect(readFileSync(join(w.ws, 'src', 'main.ts'), 'utf8')).toBe('export const x = 1;\n');
      expect(existsSync(join(w.wt, '.git'))).toBe(true);
      expect(readFileSync(join(folderOf(w.ws), `${MAIN_SESSION}.jsonl`), 'utf8')).toBe(transcript(w.ws, MAIN_SESSION));
      expect(readFileSync(join(folderOf(w.wt), `${BUILDER_SESSION}.jsonl`), 'utf8')).toBe(transcript(w.wt, BUILDER_SESSION, 3));
      expect(result.outcome === 'imported' && result.conversationFolders).toEqual([folderOf(w.ws), folderOf(w.wt)]);

      // The rows, through the route.
      const architect = db.prepare('SELECT id, session_id, imported_from FROM architect').get() as { id: string; session_id: string; imported_from: string };
      expect(architect).toMatchObject({ id: 'main', session_id: MAIN_SESSION });
      expect(JSON.parse(architect.imported_from)).toEqual({ towerId: null, towerSlug: null, hostname: 'source-host', exportedAt: NOW.toISOString() });
      const record = db.prepare('SELECT conversation_folders, trust_offer FROM workspace_imports').get() as { conversation_folders: string; trust_offer: string };
      expect(JSON.parse(record.conversation_folders)).toEqual([folderOf(w.ws), folderOf(w.wt)]);
      expect(JSON.parse(record.trust_offer)).toEqual([w.ws]);
      expect(rowCount('mailbox')).toBe(1);

      // Dry run, then the real request: the same rows, the folders and the archive's hash.
      expect(calls.map((c) => c.dryRun === true)).toEqual([true, false]);
      expect(calls[1].archiveSha256).toBe(calls[0].archiveSha256);
    });

    it('says the Attention history it carries, in the dry run and when Tower has written it (Spec 2303)', async () => {
      const archive = await craftAt(w.ws, {}, {
        attention: {
          items: [{ item_id: 'web-1', first_seen_at: 1, left_at: null, closing_line: null, texts: [{ at: 1, kind: 'task', title: 'T', text: 'Body' }], rulings: [] }],
          thread: [{ item_id: 'request.0000000a', number: 1, kind: 'question', agent: 'main', text: 'Words', at: 2 }],
          requestsDone: [],
        },
      });
      await run({ archive, dryRun: true });
      expect(lines.filter((l) => l.endsWith('; its Attention history, 1 item and 1 request'))).toHaveLength(1);
      expect(rowCount('attention_item')).toBe(0);
      lines = [];
      await run({ archive });
      expect(lines).toContain('Tower also wrote its Attention history, 1 item and 1 request.');
      expect([rowCount('attention_item'), rowCount('attention_item_text'), rowCount('attention_thread')]).toEqual([1, 1, 1]);
    });

    it("leaves git status as clean as the source's: a tracked .env.example travels, the untracked .env does not (X2)", async () => {
      expect(w.sourceStatus).toEqual(['', '']);
      await run();
      expect([git(w.ws, 'status', '--porcelain'), git(w.wt, 'status', '--porcelain')]).toEqual(w.sourceStatus);
      expect(readFileSync(join(w.ws, '.env.example'), 'utf8')).toBe('API_KEY=\n');
      expect(readFileSync(join(w.wt, '.env.example'), 'utf8')).toBe('API_KEY=\n');
      expect(existsSync(join(w.ws, '.env'))).toBe(false);
    });

    it("carries a server.key git tracks, git status clean, and leaves an untracked server.key behind (X2, architect's ruling)", async () => {
      await run();
      expect([git(w.ws, 'status', '--porcelain'), git(w.wt, 'status', '--porcelain')]).toEqual(['', '']);
      expect(readFileSync(join(w.ws, 'server.key'), 'utf8')).toBe('committed by mistake\n');
      expect(readFileSync(join(w.wt, 'server.key'), 'utf8')).toBe('committed by mistake\n');
      expect(existsSync(join(w.ws, 'secrets', 'server.key'))).toBe(false);
    });

    it('prints what it wrote, the source, the next steps and how cutover works (I7)', async () => {
      await run({ port: 4321 });
      expect(lines[0]).toBe(`Tower: port 4321, from --port; its state directory is ${TOWER_STATE}`);
      expect(lines[1]).toBe(`Imported ${w.ws} from source-host (not connected to Codev Cloud) (exported ${NOW.toISOString()}): copy of source-host (not connected to Codev Cloud) · not cut over.`);
      expect(lines).toContain(`Wrote the conversation folder ${folderOf(w.wt)} (1 session)`);
      expect(lines).toContain("Tower wrote its records: the workspace, 1 architect, 1 builder, 1 cron task; 1 first message queued for the architects.");
      expect(lines).toContain('Source: source-host (not connected to Codev Cloud). Claude Code 2.1.400 there, 2.1.500 here.');
      expect(lines.some((l) => l.startsWith('Scheduled tasks: ') && l.includes('CronList'))).toBe(true);
      expect(lines).toContain(`Trust: the offer to re-apply the source's Claude Code trust decisions for ${w.ws} is kept for the next `
        + '`afx workspace start` of this workspace, run in your terminal (it is made only in your terminal, and stdin and stdout here are not both one).');
      expect(lines).toContain(`Next: start its architects with \`afx workspace start\`, run in ${w.ws}.`);
      // `afx spawn` takes the builder's issue, not its id.
      expect(lines).toContain('Builders are registered and stopped; resume each with its command: `afx spawn 7 --resume` (spir-7).');
      expect(lines.some((l) => l.startsWith('Cutover: ') && l.includes('afx workspace cutover') && l.includes('Codev never touches the original'))).toBe(true);
      expect(lines.some((l) => l.startsWith('Sign-in'))).toBe(false);
    });

    it('names the sign-in command when the harness check says signed out (I7)', async () => {
      await run({}, { checkHarness: async (name) => ({ name, installed: true, signedIn: false, plan: null, reason: 'not logged in' }) });
      expect(lines).toContain('Sign-in: claude is signed out on this machine. Sign in before starting the workspace: claude auth login');
    });

    it('lists the first-run screens for a home where Claude Code never ran (I7)', async () => {
      await run();
      const at = lines.indexOf("First-run screens the agents will still show here; answer each in the agent's terminal:");
      expect(at).toBeGreaterThan(0);
      expect(lines.slice(at + 1, at + 5)).toEqual([
        '  onboarding and theme (Claude Code has not been set up on this machine)',
        `  the folder-trust question for ${w.ws}`,
        `  the folder-trust question for ${w.wt}`,
        '  the bypass-permissions warning (the agent command passes --dangerously-skip-permissions)',
      ]);
    });

    it('lists only the untrusted paths for a home that trusts some, with the warning accepted (I7)', async () => {
      write(join(home, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, projects: { [w.ws]: { hasTrustDialogAccepted: true } } }));
      write(join(home, '.claude', 'settings.json'), JSON.stringify({ skipDangerousModePermissionPrompt: true }));
      await run();
      const at = lines.indexOf("First-run screens the agents will still show here; answer each in the agent's terminal:");
      expect(lines.slice(at + 1).filter((l) => l.startsWith('  '))).toEqual([`  the folder-trust question for ${w.wt}`]);
    });
  });

  describe('B2: why no trust decision travelled', () => {
    it("says the source's Claude Code state was not read, and why", async () => {
      await run({ archive: await craftAt(w.ws, { trustNotRead: '/home/u/.claude.json is not valid JSON' }) });
      expect(lines).toContain("Trust: no trust decision travelled: the source's Claude Code state was not read at export "
        + '(/home/u/.claude.json is not valid JSON). Claude Code will ask about each folder here.');
    });

    it("says the source's state was read and trusted none of these paths", async () => {
      await run({ archive: await craftAt(w.ws, { trust: [{ harness: 'claude', path: w.ws, trusted: false }] }) });
      expect(lines).toContain("Trust: no trust decision travelled: the source's Claude Code state was read, and it had trusted none of these paths.");
    });
  });

  describe('what the output cannot tell (a failed read is said, never taken as "none")', () => {
    it("says it could not tell the screens when this machine's .claude.json is not valid JSON", async () => {
      write(join(home, '.claude.json'), '{ not json');
      await run();
      const file = join(home, '.claude.json');
      expect(lines).toContain(`  could not tell: onboarding: ${file} is not valid JSON`);
      expect(lines).toContain(`  could not tell: folder trust: ${file} is not valid JSON`);
      expect(lines.some((l) => l.includes('folder-trust question for'))).toBe(false);
    });

    it('says when sign-in could not be told, the harness is missing, or the check failed', async () => {
      const answers: Record<string, () => Promise<never> | Promise<object>> = {
        unknown: async () => ({ name: 'claude', installed: true, signedIn: null, plan: null, reason: 'auth unknown: no output' }),
        missing: async () => ({ name: 'claude', installed: false, signedIn: null, plan: null, reason: 'claude not found on PATH' }),
        failed: async () => { throw new Error('spawn EACCES'); },
      };
      const said: string[] = [];
      for (const answer of Object.values(answers)) {
        rmSync(join(w.root, 'work'), { recursive: true, force: true });
        rmSync(projects, { recursive: true, force: true });
        db.exec('DELETE FROM known_workspaces; DELETE FROM architect; DELETE FROM builders; DELETE FROM cron_tasks; DELETE FROM workspace_imports; DELETE FROM mailbox;');
        lines = [];
        await run({}, { checkHarness: answer as WorkspaceImportDeps['checkHarness'] });
        said.push(...lines.filter((l) => l.startsWith('Sign-in: ')));
      }
      expect(said).toEqual([
        'Sign-in: could not tell whether claude is signed in (auth unknown: no output)',
        'Sign-in: claude is not installed on this machine (claude not found on PATH)',
        'Sign-in: could not check claude (spawn EACCES)',
      ]);
    });

    it("says it could not read the workspace's agent commands, and still reports the rest", async () => {
      await run({}, { workspaceCommands: () => { throw new Error('config.json is not valid JSON'); } });
      expect(lines).toContain("Could not read the workspace's agent commands (config.json is not valid JSON); sign-in and first-run screens are predicted from the imported architect rows alone.");
      expect(lines.some((l) => l.startsWith('Cutover: '))).toBe(true);
    });
  });

  // ==========================================================================
  // I1
  // ==========================================================================

  describe('I1', () => {
    it('refuses on Windows, at once', async () => {
      forceHostPlatform('win32');
      const err = await rejection(run(), Error);
      expect(err.message).toMatch(/^afx workspace import is not supported on Windows: /);
      expect(calls).toEqual([]);
    });

    it('refuses when Tower is not running, before reading the archive', async () => {
      const err = await rejection(run({ archive: join(w.root, 'missing.tar.gz') }, { towerRunning: async () => false }), Error);
      expect(err.message).toMatch(/^Tower is not running, and import needs it/);
      expectNothingWritten();
    });
  });

  // ==========================================================================
  // I2, I2a
  // ==========================================================================

  describe('I2: a crafted archive is refused with nothing written', () => {
    const fields = (): ManifestFields => ({
      codevVersion: '4.0.0-test', exportedAt: NOW.toISOString(), platform: 'linux', workspacePath: w.ws, workspaceName: 'myrepo',
      source: { towerId: null, towerSlug: null, hostname: 'source-host' }, harnessVersions: { claude: null }, includesEnv: false,
      trust: [], trustNotRead: null, excluded: { credentialFiles: [], envFiles: [], folders: [], special: [] }, conversations: [], agents: [],
    });
    const rows = () => ({ known_workspaces: { workspace_path: w.ws, name: 'myrepo', address_name: null }, architect: [], builders: [], cron_tasks: [] });
    const base: CraftEntry[] = [{ name: 'workspace/a.txt', body: 'a' }];

    it.each<[string, CraftEntry[], ((m: Record<string, unknown>) => void) | undefined, string]>([
      ['an absolute name', [{ name: '/etc/evil', body: 'x' }], undefined, 'Archive entry "/etc/evil" is an absolute path'],
      ['a ".." name', [{ name: 'workspace/../escape.txt', body: 'x' }], undefined, 'has a ".." segment'],
      ['a hard link', [...base, { name: 'workspace/hard', type: 'link', linkname: 'workspace/a.txt' }], undefined, 'Archive entry "workspace/hard" is a hard link'],
      ['a device file', [{ name: 'workspace/dev', type: 'character-device', devmajor: 1, devminor: 3 }], undefined, 'is a device file'],
      ['an entry written through a link', [{ name: 'workspace/l', type: 'symlink', linkname: 'elsewhere' }, { name: 'workspace/l/x', body: 'x' }], undefined, 'is written through the symbolic link'],
      ['a checksum that does not match', base, (m) => { (m.checksums as Record<string, string>).workspace = `sha256:${'0'.repeat(64)}`; }, 'do not match the checksum in manifest.json'],
      ['a total that does not match', base, (m) => { m.uncompressedBytes = 1; }, 'but manifest.json says 1'],
    ])('%s', async (_label, entries, tweak, fragment) => {
      const archive = join(w.root, 'crafted.tar.gz');
      await craftArchive(archive, entries, { fields: fields(), rows: rows(), tweak });
      const err = await rejection(run({ archive }), ImportRefusedError);
      expect(err.message).toContain(fragment);
      expect(calls).toEqual([]);
      expectNothingWritten();
    });

    it('prints an entry name holding an escape sequence escaped, never raw', async () => {
      const archive = join(w.root, 'crafted.tar.gz');
      await craftArchive(archive, [{ name: '/etc/\u001b]52;c;evil\u0007', body: 'x' }], { fields: fields(), rows: rows() });
      const err = await rejection(run({ archive }), ImportRefusedError);
      expect(err.refusals).toEqual(['Archive entry "/etc/\\u001b]52;c;evil\\u0007" is an absolute path']);
      expect(err.message).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    });

    it('an entry directly under the conversation root, outside any folder', async () => {
      const archive = join(w.root, 'crafted.tar.gz');
      await craftArchive(archive, [...base, { name: 'conversations/claude/loose.jsonl', body: '{}\n' }], { fields: fields(), rows: rows() });
      const err = await rejection(run({ archive }), ImportRefusedError);
      expect(err.refusals).toContain('Archive entry "conversations/claude/loose.jsonl" is not inside a conversation folder');
      expectNothingWritten();
    });

    it('a conversation folder not named for the workspace', async () => {
      const archive = join(w.root, 'crafted.tar.gz');
      await craftArchive(archive, [...base, { name: 'conversations/claude/-somewhere-else/s.jsonl', body: '{}\n' }], { fields: fields(), rows: rows() });
      const err = await rejection(run({ archive }), ImportRefusedError);
      expect(err.refusals).toContain(`Archive conversation folder "-somewhere-else" is not named for ${w.ws} or one of its worktrees`);
      expectNothingWritten();
    });

    describe('what a conversation folder holds is what export carries (a name cannot tell /x/ws/other from /x/ws-other)', () => {
      const SESSION = '21040000-0000-4000-8000-0000000000aa';
      const line = (cwd: string) => `${JSON.stringify({ type: 'user', cwd, sessionId: SESSION })}\n`;

      it.each<[string, (folder: string) => CraftEntry[], string]>([
        ["a sibling path's transcript, in a folder its name lets through",
          (folder) => [{ name: `${folder}/${SESSION}.jsonl`, body: line(`${'WS'}-other`) }],
          `holds ${SESSION}.jsonl, which names a cwd that is neither a known path of this workspace nor inside it (WS-other)`],
        ['memory in a folder that is not a known path\'s own',
          (folder) => [{ name: `${folder}/${SESSION}.jsonl`, body: line('WS/sub') }, { name: `${folder}/memory/MEMORY.md`, body: 'remember' }],
          "holds memory; only a known path's own folder carries anything besides transcripts and their session folders"],
        ['a transcript that records no cwd',
          (folder) => [{ name: `${folder}/${SESSION}.jsonl`, body: '{"type":"summary"}\n' }],
          `holds ${SESSION}.jsonl, which records no cwd`],
        ['no transcript at all',
          (folder) => [{ name: `${folder}/notes.txt`, body: 'x' }],
          "holds no transcript, so nothing shows it is this workspace's"],
      ])('%s is refused after extraction, and everything it wrote removed', async (_label, entries, fragment) => {
        const archive = join(w.root, 'crafted.tar.gz');
        const folderName = `${encodeClaudeProjectDir(w.ws)}-other`;
        const crafted = entries(`conversations/claude/${folderName}`).map((e) => ({ ...e, body: e.body?.replaceAll('WS', w.ws) }));
        await craftArchive(archive, [...base, ...crafted], { fields: fields(), rows: rows() });
        const err = await rejection(run({ archive }), ImportFailedError);
        expect(err.message).toContain(`the conversation folder ${join(projects, folderName)} ${fragment.replaceAll('WS', w.ws)}, so it is not what export writes`);
        expect(err.removed).toEqual([join(projects, folderName), w.ws]);
        expect(existsSync(join(projects, folderName))).toBe(false);
        expect(calls.map((c) => c.dryRun === true)).toEqual([true]);
        expectNothingWritten();
      });

      it('a subfolder\'s transcripts and their session folders travel in its own folder', async () => {
        const archive = join(w.root, 'crafted.tar.gz');
        const folderName = encodeClaudeProjectDir(join(w.ws, 'sub'));
        await craftArchive(archive, [
          ...base,
          { name: `conversations/claude/${folderName}/${SESSION}.jsonl`, body: line(join(w.ws, 'sub')) },
          { name: `conversations/claude/${folderName}/${SESSION}/subagents/agent-1.jsonl`, body: line(join(w.ws, 'sub')) },
        ], { fields: fields(), rows: rows() });
        expect(await run({ archive })).toMatchObject({ outcome: 'imported' });
        expect(existsSync(join(projects, folderName, SESSION, 'subagents', 'agent-1.jsonl'))).toBe(true);
      });
    });

    it('a row that fails validation names the table, the row and the rule (I2a)', async () => {
      const archive = join(w.root, 'crafted.tar.gz');
      const bad = { ...rows(), cron_tasks: [{ task_name: 'nightly', enabled: 7 }] };
      await craftArchive(archive, base, { fields: fields(), rows: bad });
      const err = await rejection(run({ archive }), ImportRefusedError);
      expect(err.refusals).toEqual([expect.stringMatching(/^rows\.json: cron_tasks row nightly: .*\(type\)$/)]);
      expect(calls.map((c) => c.dryRun)).toEqual([true]);
      expectNothingWritten();
    });

    it('a Windows workspace path (I3), without asking Tower', async () => {
      const archive = join(w.root, 'crafted.tar.gz');
      const winRows = { known_workspaces: { workspace_path: 'C:\\work\\myrepo', name: 'myrepo', address_name: null }, architect: [], builders: [], cron_tasks: [] };
      await craftArchive(archive, base, { fields: { ...fields(), workspacePath: 'C:\\work\\myrepo' }, rows: winRows });
      const err = await rejection(run({ archive }), ImportRefusedError);
      // The manifest's own parser refuses it (Phase 2), before any row or Tower is looked at.
      expect(err.refusals).toEqual(['Archive entry "manifest.json" field "workspacePath" must be an absolute POSIX path']);
      expect(calls).toEqual([]);
    });
  });

  // ==========================================================================
  // I3
  // ==========================================================================

  describe('I3', () => {
    it('creates the missing parents of the workspace path', async () => {
      expect(existsSync(dirname(w.ws))).toBe(false);
      await run();
      expect(lstatSync(dirname(w.ws)).isDirectory()).toBe(true);
    });

    it.skipIf(asRoot)('refuses a parent it may not create folders in, naming it and why the path must be that one', async () => {
      mkdirSync(join(w.root, 'work'));
      chmodSync(join(w.root, 'work'), 0o555);
      const err = await rejection(run(), ImportRefusedError);
      expect(err.refusals).toContain(
        `The workspace folder ${w.ws} cannot be created: you may not create folders in ${join(w.root, 'work')} (EACCES); `
        + "it must be exactly this path, because the workspace's worktrees, its conversation folders and Tower's records all hold it",
      );
      expect(existsSync(w.ws)).toBe(false);
    });
  });

  // ==========================================================================
  // I3a
  // ==========================================================================

  describe('I3a: an archive may not put its workspace where sign-ins and machine state live', () => {
    const WHY = 'an archive may not choose to put a workspace where sign-ins, settings and machine state live';

    /** Refused with exactly `refusals`, Tower asked only as a dry run, and nothing at `target` or in the database. */
    async function expectRefusedBeforeWriting(promise: Promise<unknown>, target: string, refusals: string[]): Promise<void> {
      const err = await rejection(promise, ImportRefusedError);
      expect(err.refusals).toEqual(refusals);
      expect(existsSync(target)).toBe(false);
      expect(calls.every((c) => c.dryRun === true)).toBe(true);
      for (const table of ['known_workspaces', 'architect', 'builders', 'cron_tasks', 'workspace_imports', 'mailbox']) expect(rowCount(table)).toBe(0);
    }

    it('refuses a path that is the Tower state directory, as export\'s list says', async () => {
      await expectRefusedBeforeWriting(run({}, { stateDir: w.ws }), w.ws, [
        `manifest.json workspacePath: ${w.ws} is the Tower state directory; ${WHY}`,
      ]);
    });

    it('refuses a path that holds the Tower state directory', async () => {
      const stateDir = join(w.ws, 'state');
      await expectRefusedBeforeWriting(run({}, { stateDir }), w.ws, [
        `manifest.json workspacePath: ${w.ws} holds the Tower state directory (${stateDir}); ${WHY}`,
      ]);
    });

    it('refuses a path that is the home directory, or holds it, naming each entry of the list it meets', async () => {
      forceHostPlatform('darwin');
      await expectRefusedBeforeWriting(run({}, { homeDir: w.ws }), w.ws, [
        `manifest.json workspacePath: ${w.ws} is the home directory; ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds Claude Code's home (~/.claude) (${join(w.ws, '.claude')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds Codex's home (~/.codex) (${join(w.ws, '.codex')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/.config (${join(w.ws, '.config')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/.ssh (${join(w.ws, '.ssh')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/Library (${join(w.ws, 'Library')}); ${WHY}`,
      ]);
      calls = [];
      const inner = join(w.ws, 'me');
      const err = await rejection(run({}, { homeDir: inner }), ImportRefusedError);
      expect(err.refusals).toEqual([
        `manifest.json workspacePath: ${w.ws} holds the home directory (${inner}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds Claude Code's home (~/.claude) (${join(inner, '.claude')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds Codex's home (~/.codex) (${join(inner, '.codex')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/.config (${join(inner, '.config')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/.ssh (${join(inner, '.ssh')}); ${WHY}`,
        `manifest.json workspacePath: ${w.ws} holds ~/Library (${join(inner, 'Library')}); ${WHY}`,
      ]);
      expect(existsSync(w.ws)).toBe(false);
    });

    it('refuses a path inside an existing dot-folder of the home directory', async () => {
      mkdirSync(join(home, '.ssh'), { recursive: true });
      const target = join(home, '.ssh', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), target, [
        `manifest.json workspacePath: ${target} is inside ${join(home, '.ssh')}, a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('refuses a path inside a dot-folder that does not exist yet, and does not create it', async () => {
      const target = join(home, '.newtool', 'skills', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), join(home, '.newtool'), [
        `manifest.json workspacePath: ${target} is inside ${join(home, '.newtool')}, a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('refuses a path that is a dot-folder of the home directory, naming both rules when export\'s list has it too', async () => {
      const target = join(home, '.codex');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), target, [
        `manifest.json workspacePath: ${target} is Codex's home (~/.codex); ${WHY}`,
        `manifest.json workspacePath: ${target} is a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('refuses a path inside the Tower state directory, outside the home directory', async () => {
      const stateDir = join(w.root, 'tower-state');
      mkdirSync(stateDir, { recursive: true });
      const target = join(stateDir, 'myrepo');
      try {
        await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }, { stateDir }), target, [
          `manifest.json workspacePath: ${target} is inside the Tower state directory (${stateDir}); ${WHY}`,
        ]);
      } finally {
        rmSync(stateDir, { recursive: true, force: true });
      }
    });

    it('refuses a path inside ~/Library on macOS, where LaunchAgents are loaded at login', async () => {
      forceHostPlatform('darwin');
      const library = join(home, 'Library');
      const target = join(library, 'LaunchAgents', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), library, [
        `manifest.json workspacePath: ${target} is inside ~/Library (${library}); ${WHY}`,
      ]);
      calls = [];
      await expectRefusedBeforeWriting(run({ archive: await craftAt(library) }), library, [
        `manifest.json workspacePath: ${library} is ~/Library; ${WHY}`,
      ]);
    });

    it('lists ~/Library on macOS only, and ~/AppData on Windows only', () => {
      const stateDir = join(w.root, 'target-state');
      const inLibrary = join(home, 'Library', 'Application Support', 'tool', 'myrepo');
      const inAppData = join(home, 'AppData', 'Roaming', 'tool', 'myrepo');
      forceHostPlatform('win32');
      expect(importPathRefusals(inAppData, home, stateDir)).toEqual([
        `${inAppData} is inside ~/AppData (${join(home, 'AppData')}); ${WHY}`,
      ]);
      for (const local of ['Local', 'LocalLow']) {
        expect(importPathRefusals(join(home, 'AppData', local, 'myrepo'), home, stateDir)).toHaveLength(1);
      }
      expect(importPathRefusals(inLibrary, home, stateDir)).toEqual([]);
      forceHostPlatform('linux');
      expect(importPathRefusals(inLibrary, home, stateDir)).toEqual([]);
      expect(importPathRefusals(inAppData, home, stateDir)).toEqual([]);
    });

    it('refuses a path reached through a symbolic link into a dot-folder, naming its real path', async () => {
      mkdirSync(join(home, '.ssh'), { recursive: true });
      symlinkSync(join(home, '.ssh'), join(home, 'via'));
      const target = join(home, 'via', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), join(home, '.ssh', 'myrepo'), [
        `manifest.json workspacePath: ${target} (its real path is ${join(home, '.ssh', 'myrepo')}) is inside ${join(home, '.ssh')}, `
        + `a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('refuses a path under the target of a dot-folder that is a symbolic link', async () => {
      mkdirSync(join(home, 'dotfiles', 'config'), { recursive: true });
      symlinkSync(join('dotfiles', 'config'), join(home, '.config'));
      const target = join(home, 'dotfiles', 'config', 'gh');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), target, [
        `manifest.json workspacePath: ${target} is inside ${join(home, '.config')}, a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('refuses a dot-folder spelled in another case, where the filesystem ignores case', async (ctx) => {
      const otherCase = join(dirname(home), basename(home).toUpperCase());
      if (!existsSync(otherCase)) ctx.skip();
      mkdirSync(join(home, '.ssh'), { recursive: true });
      const target = join(otherCase, '.ssh', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target) }), target, [
        `manifest.json workspacePath: ${target} (its real path is ${join(home, '.ssh', 'myrepo')}) is inside ${join(home, '.ssh')}, `
        + `a dot-folder of the home directory; ${WHY}`,
      ]);
    });

    it('--dry-run reports the same refusal and writes nothing', async () => {
      mkdirSync(join(home, '.ssh'), { recursive: true });
      const target = join(home, '.ssh', 'myrepo');
      await expectRefusedBeforeWriting(run({ archive: await craftAt(target), dryRun: true }), target, [
        `manifest.json workspacePath: ${target} is inside ${join(home, '.ssh')}, a dot-folder of the home directory; ${WHY}`,
      ]);
      expect(lines[0]).toMatch(/^Dry run of importing .*; nothing is written\.$/);
    });

    it.skipIf(asRoot)('refuses, never passes, when the home directory cannot be read', async () => {
      chmodSync(home, 0o300);
      try {
        await expectRefusedBeforeWriting(run(), w.ws, [
          `manifest.json workspacePath: ${w.ws} could not be checked against the home directory and the Tower state directory (EACCES); `
          + 'import refuses a path it cannot check',
        ]);
      } finally {
        chmodSync(home, 0o700);
      }
    });
  });

  // ==========================================================================
  // I4 (filesystem)
  // ==========================================================================

  describe('I4: never overwrites', () => {
    it('refuses an empty folder at the workspace path', async () => {
      mkdirSync(w.ws, { recursive: true });
      const err = await rejection(run(), ImportRefusedError);
      expect(err.refusals).toContain(`${w.ws} already exists (a folder); import never writes over anything, an empty folder included`);
      expect(readdirSync(w.ws)).toEqual([]);
      expect(calls.every((c) => c.dryRun === true)).toBe(true);
    });

    it("refuses an existing conversation folder of a builder's worktree", async () => {
      mkdirSync(folderOf(w.wt), { recursive: true });
      const err = await rejection(run(), ImportRefusedError);
      expect(err.refusals).toContain(`The conversation folder ${folderOf(w.wt)} already exists; a session already in it could be resumed in place of the imported one`);
      expect(existsSync(w.ws)).toBe(false);
      expect(readdirSync(folderOf(w.wt))).toEqual([]);
    });

    it('--dry-run reports every refusal at once, and every item it would write, writing nothing', async () => {
      mkdirSync(w.ws, { recursive: true });
      mkdirSync(folderOf(w.wt), { recursive: true });
      db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'myrepo')").run(w.ws);
      const err = await rejection(run({ dryRun: true }), ImportRefusedError);
      expect(err.refusals).toHaveLength(3);
      expect(err.refusals[0]).toMatch(/already exists \(a folder\)/);
      expect(err.refusals[1]).toMatch(/^The conversation folder .* already exists/);
      expect(err.refusals[2]).toMatch(/^Tower: .*known_workspaces/);
      expect(lines[0]).toBe(`Dry run of importing ${w.archive}; nothing is written.`);
      expect(lines).toContain(`Would create the conversation folder ${folderOf(w.ws)} (1 session)`);
      expect(lines.some((l) => l.startsWith(`Would create the workspace folder ${w.ws} (`))).toBe(true);
      expect(lines).toContain("Would create Tower's records: the workspace, 1 architect, 1 builder, 1 cron task, and 1 first message to the architects");
      expect(readdirSync(w.ws)).toEqual([]);
      expect(rowCount('workspace_imports')).toBe(0);
    });

    it('names the Tower it would write to, port and state directory, in the dry run and before writing', async () => {
      await expect(run({ dryRun: true, port: 4321 })).resolves.toEqual({ outcome: 'dry-run', workspacePath: w.ws });
      const towerLine = `Tower: port 4321, from --port; its state directory is ${TOWER_STATE}`;
      expect(lines.slice(0, 2)).toEqual([`Dry run of importing ${w.archive}; nothing is written.`, towerLine]);

      lines = [];
      let wsWhenNamed: boolean | null = null;
      await run({ port: 4321 }, { print: (line) => { if (line === towerLine) wsWhenNamed = existsSync(w.ws); lines.push(line); } });
      expect(lines).toContain(towerLine);
      expect(wsWhenNamed).toBe(false);
    });

    it('names the Tower that refused a dry run', async () => {
      db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'myrepo')").run(w.ws);
      await rejection(run({ dryRun: true, port: 4321 }), ImportRefusedError);
      expect(lines[1]).toBe(`Tower: port 4321, from --port; its state directory is ${TOWER_STATE}`);
    });

    it("refuses when Tower's dry-run answer does not name its state directory (another Codev)", async () => {
      const oldTower: ImportRecordsCall = async (request) => {
        const answer = await route(request);
        return answer.ok && 'tower' in answer ? { ok: true, dryRun: true } as unknown as ImportRecordsResponse : answer;
      };
      const err = await rejection(run({}, { tower: oldTower }), Error);
      expect(err.message).toMatch(/does not name its state directory: it runs another Codev/);
      expectNothingWritten();
    });

    it('--dry-run with nothing in the way says so and writes nothing', async () => {
      await expect(run({ dryRun: true })).resolves.toEqual({ outcome: 'dry-run', workspacePath: w.ws });
      expect(lines).toContain('Nothing refuses this import.');
      expectNothingWritten();
    });

    it('of two concurrent imports of one archive, exactly one succeeds and the other refuses at the path claim', async () => {
      // Both pass every check before either writes: each waits at its dry run for the other.
      let arrived = 0;
      let release!: () => void;
      const bothChecked = new Promise<void>((resolve) => { release = resolve; });
      const tower: ImportRecordsCall = async (request) => {
        if (request.dryRun) {
          const answer = await route(request);
          if (++arrived === 2) release();
          await bothChecked;
          return answer;
        }
        return route(request);
      };
      const outcomes = await Promise.allSettled([run({}, { tower }), run({}, { tower })]);
      const won = outcomes.filter((o) => o.status === 'fulfilled');
      const lost = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0].reason).toBeInstanceOf(ImportFailedError);
      expect((lost[0].reason as Error).message).toContain(`${w.ws} appeared after the check; import never writes over anything`);
      // The winner's files and rows are whole: the loser removed nothing.
      expect(readFileSync(join(w.ws, 'README.md'), 'utf8')).toBe('# myrepo\n');
      expect(existsSync(join(folderOf(w.ws), `${MAIN_SESSION}.jsonl`))).toBe(true);
      expect(rowCount('workspace_imports')).toBe(1);
    });
  });

  // ==========================================================================
  // I5 ordering, I6
  // ==========================================================================

  describe('I5 ordering and I6', () => {
    it('the conversation files are in place before any row, and a refused write removes exactly what was claimed', async () => {
      mkdirSync(join(w.root, 'work', 'sibling'), { recursive: true });
      mkdirSync(join(projects, '-other-project'), { recursive: true });
      let seen: { files: boolean; rows: number } | null = null;
      const tower: ImportRecordsCall = async (request) => {
        if (request.dryRun) return route(request);
        seen = {
          files: existsSync(join(folderOf(w.ws), `${MAIN_SESSION}.jsonl`)) && existsSync(join(folderOf(w.wt), `${BUILDER_SESSION}.jsonl`)),
          rows: rowCount('known_workspaces') + rowCount('architect') + rowCount('builders'),
        };
        return { ok: false, refusals: [{ code: 'WRITE_FAILED', item: 'request', message: 'Tower could not write the import, and wrote nothing: disk I/O error' }] };
      };
      const err = await rejection(run({}, { tower }), ImportFailedError);
      expect(seen).toEqual({ files: true, rows: 0 });
      expect(err.message).toContain('Tower refused the records:\n  - Tower: Tower could not write the import, and wrote nothing: disk I/O error');
      expect(err.removed).toEqual([folderOf(w.wt), folderOf(w.ws), w.ws]);
      expect(err.left).toEqual([]);
      expect(existsSync(w.ws)).toBe(false);
      expect(existsSync(folderOf(w.ws))).toBe(false);
      expect(existsSync(folderOf(w.wt))).toBe(false);
      // Siblings under the same parents survive.
      expect(existsSync(join(w.root, 'work', 'sibling'))).toBe(true);
      expect(existsSync(join(projects, '-other-project'))).toBe(true);
    });

    it('refuses before any write when the free space is below the computed total', async () => {
      const err = await rejection(run({}, { freeBytes: () => 10 }), ImportRefusedError);
      expect(err.refusals.some((r) => /^Not enough free space at .*: the archive unpacks to .*, and 10 B is free$/.test(r))).toBe(true);
      expectNothingWritten();
    });

    it('an archive changed in place after validation is refused at the changed entry, and the claimed folders are removed', async () => {
      // A second export of the same world, whose builder transcript differs, written over the
      // archive's bytes in place (same file) while Tower answers the dry run.
      const variant = join(w.root, 'variant.tar.gz');
      const original = readFileSync(w.archive);
      const transcriptPath = join(w.srcHome, '.claude', 'projects', encodeClaudeProjectDir(w.wt), `${BUILDER_SESSION}.jsonl`);
      unpark();
      try {
        writeFileSync(transcriptPath, transcript(w.wt, BUILDER_SESSION, 4));
        await exportTo(variant);
      } finally {
        writeFileSync(transcriptPath, transcript(w.wt, BUILDER_SESSION, 3));
        park();
      }
      const tower: ImportRecordsCall = async (request) => {
        if (request.dryRun) writeFileSync(w.archive, readFileSync(variant));
        return route(request);
      };
      try {
        const err = await rejection(run({}, { tower }), ImportFailedError);
        const name = `conversations/claude/${encodeClaudeProjectDir(w.wt)}/${BUILDER_SESSION}.jsonl`;
        expect(err.message).toContain(`Archive entry "${name}" differs from the archive as validated: the file changed after validation`);
        expect(err.removed).toEqual([w.ws]);
        expect(existsSync(w.ws)).toBe(false);
        expect(existsSync(folderOf(w.wt))).toBe(false);
        expect(calls.map((c) => c.dryRun === true)).toEqual([true]);
      } finally {
        writeFileSync(w.archive, original);
      }
    });

    it("keeps the files when Tower's answer is lost but its records show the import", async () => {
      const tower: ImportRecordsCall = async (request) => {
        const answer = await route(request);
        if (!request.dryRun && calls.filter((c) => !c.dryRun).length === 1) throw new TowerNoAnswerError('Tower did not answer (Request timeout)', true);
        return answer;
      };
      const result = await run({}, { tower });
      expect(result).toMatchObject({ outcome: 'imported', written: null });
      expect(calls.map((c) => c.dryRun === true)).toEqual([true, false, true]);
      expect(existsSync(join(folderOf(w.ws), `${MAIN_SESSION}.jsonl`))).toBe(true);
      expect(lines).toContain("Tower's answer was lost, but its records now hold the workspace; see them with: afx workspace list");
    });

    it("removes what it claimed when Tower's answer is lost and its records do not hold the workspace", async () => {
      const tower: ImportRecordsCall = async (request) => {
        if (!request.dryRun) {
          calls.push(request);
          throw new TowerNoAnswerError('Tower did not answer (Request timeout)', true);
        }
        return route(request);
      };
      const err = await rejection(run({}, { tower }), ImportFailedError);
      expect(err.message).toContain('Tower did not answer (Request timeout), and its records do not hold the workspace, so nothing was written there');
      expect(err.removed).toEqual([folderOf(w.wt), folderOf(w.ws), w.ws]);
      expectNothingWritten();
    });

    it("removes nothing, and does not call the import complete, when the answer is lost and another write registered the path meanwhile", async () => {
      // The write never reached Tower; before the probe, something else registers the path.
      const tower: ImportRecordsCall = async (request) => {
        if (!request.dryRun) {
          calls.push(request);
          db.prepare("INSERT INTO known_workspaces (workspace_path, name) VALUES (?, 'myrepo')").run(w.ws);
          throw new TowerNoAnswerError('Tower did not answer (Request timeout)', true);
        }
        return route(request);
      };
      const err = await rejection(run({}, { tower }), ImportFailedError);
      expect(err.message).toContain(`Tower now holds records for ${w.ws}, but no record of this import (none with this archive's checksum)`);
      expect(err.message).toContain('Nothing was removed');
      expect(err.removed).toEqual([]);
      expect(err.left).toEqual([w.ws, folderOf(w.ws), folderOf(w.wt)]);
      expect(existsSync(join(folderOf(w.ws), `${MAIN_SESSION}.jsonl`))).toBe(true);
      expect(db.prepare('SELECT COUNT(*) AS n FROM workspace_imports').get()).toEqual({ n: 0 });
      expect(lines.some((l) => l.startsWith("Tower's answer was lost, but its records now hold the workspace"))).toBe(false);
    });

    it("removes nothing when Tower's answer is lost and it does not answer again", async () => {
      let dryRuns = 0;
      const tower: ImportRecordsCall = async (request) => {
        if (request.dryRun && ++dryRuns === 1) return route(request);
        throw new TowerNoAnswerError('Tower did not answer (Request timeout)', true);
      };
      const err = await rejection(run({}, { tower }), ImportFailedError);
      expect(err.message).toMatch(/whether it wrote the records is unknown\. Nothing was removed\./);
      expect(err.removed).toEqual([]);
      expect(err.left).toEqual([w.ws, folderOf(w.ws), folderOf(w.wt)]);
      expect(existsSync(w.ws)).toBe(true);
    });

    it('removes what it claimed when the connection is refused at the write (the request never arrived)', async () => {
      const tower: ImportRecordsCall = async (request) => {
        if (request.dryRun) return route(request);
        throw new TowerNoAnswerError('Tower did not answer (Tower not running)', false);
      };
      const err = await rejection(run({}, { tower }), ImportFailedError);
      expect(err.message).toContain('Tower did not write the records: Tower did not answer (Tower not running)');
      expectNothingWritten();
    });
  });
});
