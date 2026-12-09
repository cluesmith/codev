/**
 * Spec 2104 E1 (scenario E2E-1): a workspace moves, with its Tower records and its agents'
 * conversations, from one machine to another, and its agents resume there. No second machine:
 * two scratch environments, A and B, each with its own Tower (port, state directory, database,
 * socket directory), its own HOME (so `~/.claude/projects` is scratch) and its own stub harness.
 * Every step runs the built CLI (`bin/afx.js`), as a person would.
 *
 * - The harness is `workspace-move-stub.mjs`, run through a wrapper named `claude` that each
 *   machine's `~/.codev/config.json` names as `shell.architect` and `shell.builder`. It records the
 *   arguments of every run in that machine's record, and on `--session-id` writes a synthetic
 *   transcript as claude would. Harness checks (sign-in, version) run a stub `claude` CLI that
 *   reports signed in (`CODEV_CLAUDE_BIN`, `CODEV_TOWER_HARNESS_PATH`). No real harness runs and
 *   no real conversation, account or machine path is in any fixture.
 * - The workspace path is the same on both machines (import requires it): a fresh random folder
 *   under `~/.agent-farm/test-workspaces/`, the existing seam for e2e workspaces (Tower lists no
 *   workspace under the temp directory, `isTempDirectory`), real-pathed. Neither machine's HOME is
 *   that home, so neither machine's export nor import sees it as a home folder.
 *
 * In A the workspace is started (`afx workspace start` mints the architect's session) and two
 * builders are started in worktrees made beforehand (`afx spawn <issue> --resume`, which needs no
 * forge when the worktree holds its saved prompt); each stub run writes its transcript. Then A
 * exports while it runs, the folder is removed, and B imports (a dry run first), starts the
 * workspace (the architect resumes the carried session), resumes one builder from its carried
 * conversation, is refused a send to the other (stopped) builder, and cuts over.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { COPY_CRON_HOLD, formatCopyNotice, type WorkspaceCopyOf } from '@cluesmith/codev-types';
import { startTower, encodeWorkspacePath, type TowerHandle } from './helpers/tower-test-utils.js';
import { createStubClaude, type StubClaude } from '../../__tests__/helpers/stub-claude.js';
import { ArchiveReader, type ValidatedArchive } from '../lib/workspace-archive/reader.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import { getTaskId } from '../servers/tower-cron.js';
import { resumeCopyWarningText, stoppedImportedBuilderText } from '../lib/workspace-import/builder-notices.js';
import { firstMessageText, IMPORT_SENDER } from '../lib/workspace-import/first-message.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AFX = path.resolve(HERE, '../../../bin/afx.js');
const STUB = path.join(HERE, 'helpers', 'workspace-move-stub.mjs');

/** Distinct strings planted where X8 says secrets live; none may reach the archive. */
const CANARY = {
  stateDir: 'canary-2104-state-dir-0b7e',
  credentials: 'canary-2104-claude-credentials-5c1a',
  claudeJson: 'canary-2104-claude-json-account-91d4',
  env: 'canary-2104-workspace-env-3f62',
  pem: 'canary-2104-untracked-pem-a7c0',
  cronOutput: 'canary-2104-cron-last-output-e258',
} as const;

const BUILDERS = [
  { issue: '42', id: 'builder-spir-42', dir: 'spir-42', branch: 'builder/spir-42' },
  { issue: '43', id: 'builder-spir-43', dir: 'spir-43', branch: 'builder/spir-43' },
] as const;

interface CliResult {
  code: number;
  output: string;
  stdout: string;
}

interface StubRun {
  pid: number;
  args: string[];
  cwd: string;
  architect: string | null;
}

/** One scratch machine: its Tower, HOME, harness wrapper and the record of the harness's runs. */
interface Machine {
  name: string;
  dir: string;
  home: string;
  runsFile: string;
  tower: TowerHandle;
  dbPath: string;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

function writeFile(file: string, body: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

function readRuns(machine: Machine): StubRun[] {
  if (!fs.existsSync(machine.runsFile)) return [];
  return fs.readFileSync(machine.runsFile, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as StubRun);
}

function query<T>(machine: Machine, sql: string, ...params: unknown[]): T[] {
  const db = new Database(machine.dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Every file and folder under `root` with its mtime, for X6 (export changes nothing). */
function listing(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      out.push(`${path.relative(root, full)} ${stat.mtimeMs}`);
      if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out.sort();
}

describe.skipIf(process.platform === 'win32')('Spec 2104 E2E-1: a workspace moves between two scratch machines', () => {
  let root: string;
  let ws: string;
  let stubs: string;
  let carrier: string;
  let claude: StubClaude;
  let a: Machine;
  let b: Machine;
  const machines: Machine[] = [];

  /** The built `afx` in `cwd`, as a person on `machine` runs it. */
  function afx(machine: Machine, cwd: string, ...args: string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd,
        env: {
          ...(process.env as Record<string, string>),
          HOME: machine.home,
          NODE_ENV: 'test',
          AF_TEST_DB: `test-${machine.tower.port}.db`,
          CODEV_AGENT_FARM_DIR: machine.tower.agentFarmDir,
          CODEV_TOWER_PORT: String(machine.tower.port),
          CODEV_CLAUDE_BIN: claude.bin,
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_CONFIG_NOSYSTEM: '1',
          FORCE_COLOR: '0',
        },
        timeout: 90_000,
      }, (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        resolve({ code, output: `${stdout}${stderr}`, stdout });
      });
    });
  }

  async function machine(name: string): Promise<Machine> {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `spec-2104-move-${name}-`)));
    const home = path.join(dir, 'home');
    const runsFile = path.join(dir, 'stub-runs.jsonl');
    const wrapper = path.join(dir, 'bin', 'claude');
    writeFile(wrapper, `#!/bin/sh\nSPEC_2104_STUB_RUNS='${runsFile}' exec '${process.execPath}' '${STUB}' "$@"\n`);
    fs.chmodSync(wrapper, 0o755);
    writeFile(path.join(home, '.codev', 'config.json'), JSON.stringify({ shell: { architect: wrapper, builder: wrapper } }));
    const tower = await startTower(undefined, {
      HOME: home,
      CODEV_CLAUDE_BIN: claude.bin,
      CODEV_TOWER_HARNESS_PATH: stubs,
    });
    const m: Machine = { name, dir, home, runsFile, tower, dbPath: path.join(tower.agentFarmDir, `test-${tower.port}.db`) };
    machines.push(m);
    return m;
  }

  async function deactivate(m: Machine): Promise<void> {
    await fetch(`http://localhost:${m.tower.port}/api/workspaces/${encodeWorkspacePath(ws)}/deactivate`, { method: 'POST' }).catch(() => undefined);
  }

  const conversationFolder = (m: Machine, cwd: string) => path.join(m.home, '.claude', 'projects', encodeClaudeProjectDir(cwd));
  const worktree = (dir: string) => path.join(ws, '.builders', dir);
  /** The session each stub run in `cwd` was launched with (`--session-id`). */
  const mintedSession = (m: Machine, cwd: string): string | null => {
    const run = readRuns(m).find((r) => r.cwd === cwd && r.args.includes('--session-id'));
    return run ? run.args[run.args.indexOf('--session-id') + 1] : null;
  };

  let architectSession: string;
  const builderSessions = new Map<string, string>();
  let archive: string;
  let validated: ValidatedArchive;
  let sourceStatus: Map<string, string>;
  let exportOutput: string;
  let copyOf: WorkspaceCopyOf;

  beforeAll(async () => {
    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    root = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'spec-2104-move-')));
    ws = path.join(root, 'repo');

    stubs = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-move-stubs-')));
    const which = ['/usr/bin/which', '/bin/which'].find((p) => fs.existsSync(p));
    if (!which) throw new Error('no which on this host');
    fs.symlinkSync(which, path.join(stubs, 'which'));
    claude = createStubClaude();
    // The archive travels between the machines through a folder of neither.
    carrier = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2104-move-carrier-')));

    a = await machine('a');
    b = await machine('b');
  }, 120_000);

  afterAll(async () => {
    // Each agent's shellper outlives its Tower: stop the workspace on both machines first.
    for (const m of machines) await deactivate(m);
    for (const m of machines) await m.tower.stop();
    claude?.cleanup();
    for (const dir of [root, stubs, carrier, ...machines.map((m) => m.dir)]) {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('A: a workspace with an architect, two builders in worktrees and a cron task, running', async () => {
    writeFile(path.join(ws, 'README.md'), '# repo\n');
    writeFile(path.join(ws, '.gitignore'), 'node_modules/\n.builders/\ncodev/state/\n.env\n*.pem\n');
    writeFile(path.join(ws, 'codev', 'README.md'), 'codev workspace\n');
    writeFile(path.join(ws, '.af-cron', 'nightly.yaml'), 'name: nightly\nschedule: "0 3 * * *"\ncommand: echo nightly\nmessage: "nightly ran"\n');
    git(path.dirname(ws), 'init', '-q', '-b', 'main', ws);
    git(ws, 'add', 'README.md', '.gitignore', 'codev/README.md', '.af-cron/nightly.yaml');
    git(ws, 'commit', '-q', '-m', 'initial');
    // Gitignored: state that travels (X2), a dependency folder that does not, and secrets.
    writeFile(path.join(ws, 'codev', 'state', 'notes.md'), 'architect notes\n');
    writeFile(path.join(ws, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 0;\n');
    writeFile(path.join(ws, '.env'), `API_TOKEN=${CANARY.env}\n`);
    writeFile(path.join(ws, 'server.pem'), `-----BEGIN PRIVATE KEY-----\n${CANARY.pem}\n-----END PRIVATE KEY-----\n`);
    for (const builder of BUILDERS) {
      git(ws, 'worktree', 'add', '-q', '-b', builder.branch, path.join('.builders', builder.dir));
      // The mission a spawn saves: with it, `afx spawn <issue> --resume` needs no forge.
      writeFile(path.join(worktree(builder.dir), '.builder-prompt.txt'), `You are the builder for issue ${builder.issue}.\n`);
    }

    // Canaries where X8 says secrets live: the Tower state directory, the harness's sign-in files.
    writeFile(path.join(a.tower.agentFarmDir, 'spec-2104-canary.txt'), CANARY.stateDir);
    writeFile(path.join(a.home, '.claude', '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: CANARY.credentials } }));
    writeFile(path.join(a.home, '.claude.json'), JSON.stringify({
      oauthAccount: { emailAddress: `${CANARY.claudeJson}@example.invalid` },
      projects: { [ws]: { hasTrustDialogAccepted: true } },
    }));

    const start = await afx(a, ws, 'workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    await waitUntil(() => mintedSession(a, ws) !== null, 30_000, 'the architect stub to start in A');
    architectSession = mintedSession(a, ws)!;
    await waitUntil(() => fs.existsSync(path.join(conversationFolder(a, ws), `${architectSession}.jsonl`)), 10_000, "the architect's transcript in A");
    expect(query<{ session_id: string }>(a, 'SELECT session_id FROM architect WHERE workspace_path = ? AND id = ?', ws, 'main'))
      .toEqual([{ session_id: architectSession }]);

    for (const builder of BUILDERS) {
      const spawn = await afx(a, ws, 'spawn', builder.issue, '--resume');
      expect(spawn.code, spawn.output).toBe(0);
      const cwd = worktree(builder.dir);
      await waitUntil(() => mintedSession(a, cwd) !== null, 30_000, `builder ${builder.id}'s stub to start in A`);
      const session = mintedSession(a, cwd)!;
      await waitUntil(() => fs.existsSync(path.join(conversationFolder(a, cwd), `${session}.jsonl`)), 10_000, `${builder.id}'s transcript in A`);
      builderSessions.set(builder.id, session);
    }
    expect(query<{ id: string }>(a, 'SELECT id FROM builders WHERE workspace_path = ? ORDER BY id', ws))
      .toEqual(BUILDERS.map((builder) => ({ id: builder.id })));

    // A row of the cron task, with output that must not travel (X8).
    const db = new Database(a.dbPath);
    try {
      db.prepare(`INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, last_output, enabled)
        VALUES (?, ?, 'nightly', 1, 'success', ?, 1)
        ON CONFLICT(id) DO UPDATE SET last_output = excluded.last_output`).run(getTaskId(ws, 'nightly'), ws, CANARY.cronOutput);
    } finally {
      db.close();
    }
  }, 180_000);

  it('A: export while the workspace runs writes one archive and changes nothing (X1, X2, X4, X5, X6, X8)', async () => {
    sourceStatus = new Map([ws, ...BUILDERS.map((builder) => worktree(builder.dir))].map((dir) => [dir, git(dir, 'status', '--porcelain')]));
    const before = listing(ws);
    archive = path.join(carrier, 'repo.codev-workspace.tar.gz');

    const result = await afx(a, ws, 'workspace', 'export', '--output', archive);
    expect(result.code, result.output).toBe(0);
    exportOutput = result.output;

    // X6: the workspace is as it was (the archive was written outside it).
    expect(listing(ws)).toEqual(before);
    // X1: one file, readable only by its owner.
    expect(fs.statSync(archive).mode & 0o777).toBe(0o600);

    const reader = ArchiveReader.open(archive);
    try {
      validated = await reader.validate();
    } finally {
      reader.close();
    }
    expect(validated.manifest.workspacePath).toBe(ws);
    const names = new Set(validated.entries.map((e) => `${e.part}:${e.relPath}`));

    // X2: the folder with .git, the worktrees and gitignored state; never dependencies or secrets.
    for (const kept of ['README.md', '.git/HEAD', 'codev/state/notes.md', '.af-cron/nightly.yaml',
      '.builders/spir-42/.builder-prompt.txt', '.builders/spir-43/README.md']) {
      expect(names.has(`workspace:${kept}`), kept).toBe(true);
    }
    for (const left of ['.env', 'server.pem', 'node_modules/left-pad/index.js']) {
      expect(names.has(`workspace:${left}`), left).toBe(false);
    }
    expect(exportOutput).toContain('.env');
    expect(exportOutput).toContain('server.pem');
    expect(exportOutput).toContain('node_modules');

    // X5: each agent's own session travels, in its own folder, and the output says so per agent.
    expect(names.has(`conversations:${encodeClaudeProjectDir(ws)}/${architectSession}.jsonl`)
      || names.has(`conversations:claude/${encodeClaudeProjectDir(ws)}/${architectSession}.jsonl`)).toBe(true);
    for (const builder of BUILDERS) {
      const file = `${encodeClaudeProjectDir(worktree(builder.dir))}/${builderSessions.get(builder.id)}.jsonl`;
      expect(names.has(`conversations:${file}`) || names.has(`conversations:claude/${file}`), file).toBe(true);
    }
    expect(validated.manifest.agents.map((agent) => [agent.kind, agent.id, agent.carried, agent.sessions]).sort()).toEqual([
      ['architect', 'main', true, 1],
      ['builder', 'builder-spir-42', true, 1],
      ['builder', 'builder-spir-43', true, 1],
    ]);
    expect(exportOutput.match(/carried \(1 session/g)?.length).toBe(3);

    // X4: the four tables only, the architect with its session.
    const rows = validated.rows as Record<string, unknown>;
    expect(Object.keys(rows).sort()).toEqual(['architect', 'builders', 'cron_tasks', 'known_workspaces']);
    expect((rows.architect as Array<{ id: string; session_id: string | null }>).map((r) => [r.id, r.session_id]))
      .toEqual([['main', architectSession]]);

    // X8: the decompressed archive, rows.json and manifest.json included, holds no canary.
    const bytes = zlib.gunzipSync(fs.readFileSync(archive)).toString('latin1');
    for (const [where, canary] of Object.entries(CANARY)) expect(bytes.includes(canary), where).toBe(false);
  }, 120_000);

  it('B: a dry run writes nothing; the import puts the folder, the conversations and the rows in place (I5)', async () => {
    // A stops, and the folder leaves its path, which import requires free (I4).
    await deactivate(a);
    fs.rmSync(ws, { recursive: true, force: true });

    const dry = await afx(b, carrier, 'workspace', 'import', archive, '--dry-run');
    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toContain('nothing is written');
    expect(dry.output).toContain('Nothing refuses this import.');
    expect(fs.existsSync(ws)).toBe(false);
    expect(fs.existsSync(conversationFolder(b, ws))).toBe(false);
    expect(query(b, 'SELECT workspace_path FROM known_workspaces WHERE workspace_path = ?', ws)).toEqual([]);

    const imported = await afx(b, carrier, 'workspace', 'import', archive);
    expect(imported.code, imported.output).toBe(0);
    const source = validated.manifest.source;
    copyOf = { ...source, exportedAt: validated.manifest.exportedAt };
    expect(imported.output).toContain(`Imported ${ws} from `);
    // The next steps name the command that resumes each builder: `afx spawn` takes its issue.
    expect(imported.output).toContain(
      'Builders are registered and stopped; resume each with its command: `afx spawn 42 --resume` (builder-spir-42), `afx spawn 43 --resume` (builder-spir-43).',
    );

    expect(fs.readFileSync(path.join(ws, 'README.md'), 'utf8')).toBe('# repo\n');
    expect(fs.existsSync(path.join(ws, '.env'))).toBe(false);
    expect(fs.existsSync(path.join(ws, 'server.pem'))).toBe(false);
    expect(fs.existsSync(path.join(conversationFolder(b, ws), `${architectSession}.jsonl`))).toBe(true);
    for (const builder of BUILDERS) {
      expect(fs.existsSync(path.join(conversationFolder(b, worktree(builder.dir)), `${builderSessions.get(builder.id)}.jsonl`))).toBe(true);
    }

    expect(query<{ id: string; session_id: string; imported_from: string }>(
      b, 'SELECT id, session_id, imported_from FROM architect WHERE workspace_path = ?', ws,
    ).map((r) => [r.id, r.session_id, JSON.parse(r.imported_from)])).toEqual([['main', architectSession, copyOf]]);
    expect(query<{ id: string; terminal_id: string | null; imported_from: string }>(
      b, 'SELECT id, terminal_id, imported_from FROM builders WHERE workspace_path = ? ORDER BY id', ws,
    ).map((r) => [r.id, r.terminal_id, JSON.parse(r.imported_from)])).toEqual(BUILDERS.map((builder) => [builder.id, null, copyOf]));
    expect(query(b, 'SELECT workspace_path FROM workspace_imports')).toEqual([{ workspace_path: ws }]);

    // The worktrees work, and every git status reads as it did on the source.
    for (const builder of BUILDERS) {
      expect(git(worktree(builder.dir), 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(builder.branch);
    }
    const worktrees = git(ws, 'worktree', 'list', '--porcelain');
    for (const builder of BUILDERS) expect(worktrees).toContain(`worktree ${worktree(builder.dir)}\n`);
    for (const [dir, status] of sourceStatus) expect(git(dir, 'status', '--porcelain'), dir).toBe(status);
  }, 120_000);

  it('B: afx workspace start resumes the carried architect session; the copy is labelled and its cron task held', async () => {
    const start = await afx(b, ws, 'workspace', 'start', '--no-browser');
    expect(start.code, start.output).toBe(0);
    expect(start.output).toContain(`This workspace is a ${formatCopyNotice(copyOf)}. Its cron tasks are held.`);

    await waitUntil(() => readRuns(b).some((r) => r.cwd === ws), 30_000, 'the architect stub to start in B');
    const runs = readRuns(b).filter((r) => r.cwd === ws);
    expect(runs).toHaveLength(1);
    expect(runs[0].architect).toBe('main');
    expect(runs[0].args).toContain('--resume');
    expect(runs[0].args[runs[0].args.indexOf('--resume') + 1]).toBe(architectSession);
    expect(runs[0].args).not.toContain('--session-id');
    expect(query(b, 'SELECT session_id FROM architect WHERE workspace_path = ? AND id = ?', ws, 'main'))
      .toEqual([{ session_id: architectSession }]);

    // C3: its first message is queued for it, from import.
    const mail = query<{ to_agent: string; from_agent: string; body: string; status: string }>(
      b, 'SELECT to_agent, from_agent, body, status FROM mailbox WHERE workspace_path = ?', ws,
    );
    expect(mail.map((m) => [m.to_agent, m.from_agent, m.body])).toEqual([
      ['main', IMPORT_SENDER, firstMessageText({ architect: 'main', source: validated.manifest.source, exportedAt: copyOf.exportedAt, carried: true })],
    ]);

    // C1, C2: the address book labels it a copy, and its cron task is held.
    const list = await afx(b, ws, 'workspace', 'list', '--json');
    expect(list.code, list.output).toBe(0);
    const listed = (JSON.parse(list.stdout) as { workspaces: Array<{ path: string; copyOf: WorkspaceCopyOf | null }> })
      .workspaces.find((w) => w.path === ws);
    expect(listed?.copyOf).toEqual(copyOf);
    const cron = await afx(b, ws, 'cron', 'list');
    expect(cron.code, cron.output).toBe(0);
    expect(cron.output).toMatch(new RegExp(`nightly.*held: ${COPY_CRON_HOLD}`));
  }, 120_000);

  it("B: afx spawn --resume warns that the builder's original may still run (C4) and resumes its carried conversation", async () => {
    const builder = BUILDERS[0];
    const resume = await afx(b, ws, 'spawn', builder.issue, '--resume');
    expect(resume.code, resume.output).toBe(0);
    expect(resume.output.replace(/\s+/g, ' ')).toContain(resumeCopyWarningText(builder.id, { importedFrom: copyOf, issueNumber: builder.issue }));

    const cwd = worktree(builder.dir);
    await waitUntil(() => readRuns(b).some((r) => r.cwd === cwd), 30_000, `builder ${builder.id}'s stub to start in B`);
    const run = readRuns(b).find((r) => r.cwd === cwd)!;
    expect(run.args).toContain('--resume');
    expect(run.args[run.args.indexOf('--resume') + 1]).toBe(builderSessions.get(builder.id));
  }, 120_000);

  it('B: a send to the imported builder that stays stopped is refused, not held (C5)', async () => {
    const builder = BUILDERS[1];
    const send = await afx(b, ws, 'send', builder.id, 'are you there?');
    expect(send.code).toBe(1);
    expect(send.output.replace(/\s+/g, ' ')).toContain(stoppedImportedBuilderText(builder.id, { importedFrom: copyOf, issueNumber: builder.issue }));
    expect(query(b, 'SELECT id FROM mailbox WHERE workspace_path = ? AND to_agent = ?', ws, builder.id)).toEqual([]);
  }, 60_000);

  it('B: afx workspace cutover --yes clears the label and releases the cron task (C6)', async () => {
    const cutover = await afx(b, ws, 'workspace', 'cutover', '--yes');
    expect(cutover.code, cutover.output).toBe(0);
    expect(cutover.output).toContain(`${ws} is now the live workspace on this Tower`);
    expect(cutover.output).toContain('Its architect has a message saying so');

    const list = await afx(b, ws, 'workspace', 'list', '--json');
    const listed = (JSON.parse(list.stdout) as { workspaces: Array<{ path: string; copyOf: WorkspaceCopyOf | null }> })
      .workspaces.find((w) => w.path === ws);
    expect(listed?.copyOf).toBeNull();
    const cron = await afx(b, ws, 'cron', 'list');
    expect(cron.code, cron.output).toBe(0);
    expect(cron.output).toContain('nightly');
    expect(cron.output).not.toContain('held:');
  }, 60_000);
});
