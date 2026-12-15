/**
 * Issue #2362: `afx workspace remove <workspace> --records-only`. Tower forgets an entry at a
 * protected place (recorded before #2343 refused those places, so it can be neither started nor
 * deleted) and nothing on disk is touched.
 *
 * - Tower's route: `recordsOnly` purges the same records while the directory stays, for an entry
 *   at a protected place only, which Tower checks for itself; any other workspace is refused there.
 *   What runs is the ordinary check, counting only what is of the workspace itself: what belongs to
 *   another recorded workspace inside it, or to a machine-scope session (the Machine Manager, a
 *   machine shell), is set aside; anything else in its tree, and an unreadable process table, counts.
 *   Another workspace recorded inside it keeps every record.
 * - The command, against the real route over an in-memory database: the dry run, the refusals (an
 *   ordinary workspace, pointed at `afx workspace remove`; a running one; `--yes` without
 *   `--a-human-explicitly-approved-this`), and the forget, which leaves the directory as it was.
 *   The ordinary removal's refusal for a protected place names this form.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue } from '../db/mailbox.js';
import { recordRequest } from '../db/attention-thread.js';
import { putGrant } from '../peer/store.js';
import { getRegisteredWorkspaces } from '../state.js';
import { shellWord } from '../../lib/shell-quote.js';
import { findRegisteredWorkspace } from '../utils/workspace-address.js';
import type { ProtectedPlaces } from '../lib/workspace-places.js';
import type { RemoveRecordsRequest, RemoveRecordsResponse } from '../lib/workspace-removal-contract.js';
import {
  answerRemoveRecords,
  type LiveTerminal,
  type TowerShellper,
  type WorkspaceRemovalDeps,
} from '../servers/workspace-removal.js';

vi.mock('../utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger.js')>();
  const silent = Object.fromEntries(Object.keys(actual.logger).map((k) => [k, vi.fn()]));
  return { ...actual, logger: silent };
});

const { workspaceRemove } = await import('../commands/workspace-remove.js');
const { runAgentFarm } = await import('../cli.js');
const { logger } = await import('../utils/logger.js');

const T0 = Date.UTC(2026, 11, 15, 12, 0, 0, 0);
const PEER = '01JDEVVM0000000000000000AA';
const HUMAN = '--a-human-explicitly-approved-this';

/** Every record table the purge clears, and the held mail and grants of a workspace. */
function recordsOf(db: Database.Database, workspacePath: string): Record<string, number> {
  const count = (sql: string) => (db.prepare(sql).get(workspacePath) as { n: number }).n;
  return {
    registry: count('SELECT COUNT(*) AS n FROM known_workspaces WHERE workspace_path = ?'),
    architects: count('SELECT COUNT(*) AS n FROM architect WHERE workspace_path = ?'),
    builders: count('SELECT COUNT(*) AS n FROM builders WHERE workspace_path = ?'),
    terminalSessions: count('SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path = ?'),
    fileTabs: count('SELECT COUNT(*) AS n FROM file_tabs WHERE workspace_path = ?'),
    cronTasks: count('SELECT COUNT(*) AS n FROM cron_tasks WHERE workspace_path = ?'),
    peerGrants: count('SELECT COUNT(*) AS n FROM peer_grants WHERE workspace_path = ?'),
    heldMail: count("SELECT COUNT(*) AS n FROM mailbox WHERE workspace_path = ? AND status = 'held'"),
  };
}

const ALL_ONE = { registry: 1, architects: 1, builders: 1, terminalSessions: 0, fileTabs: 1, cronTasks: 1, peerGrants: 1, heldMail: 1 };
const NONE = { registry: 0, architects: 0, builders: 0, terminalSessions: 0, fileTabs: 0, cronTasks: 0, peerGrants: 0, heldMail: 0 };

/** One of each record the purge clears, and a held message. */
function seedWorkspace(db: Database.Database, workspacePath: string): void {
  db.prepare('INSERT INTO known_workspaces (workspace_path, name) VALUES (?, ?)').run(workspacePath, path.basename(workspacePath));
  db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd) VALUES (?, 'main', 0, 0, 'claude')").run(workspacePath);
  db.prepare("INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'spir-1', 'spir-1', ?, 'builder/spir-1')")
    .run(workspacePath, path.join(workspacePath, '.builders', 'spir-1'));
  db.prepare('INSERT INTO file_tabs (id, workspace_path, file_path, created_at) VALUES (?, ?, ?, ?)')
    .run(`tab-${workspacePath}`, workspacePath, path.join(workspacePath, 'README.md'), T0);
  db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES (?, ?, 'nightly')").run(`cron-${workspacePath}`, workspacePath);
  putGrant(db, { peerTowerId: PEER, scope: 'architects', workspacePath, architect: null, mode: 'deliver' }, T0);
  enqueue(db, { workspacePath, toAgent: 'architect', body: 'b', formattedMessage: 'f', reason: 'busy' }, T0);
}

/** A terminal-session row: under a workspace, or in machine scope (`null`), with its shellper. */
function sessionRow(db: Database.Database, id: string, workspacePath: string | null, type: string, shellperPid: number, cwd: string): void {
  db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type, role_id, shellper_pid, cwd) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, workspacePath, type, type === 'shell' ? id : null, shellperPid, cwd);
}

function routeDeps(db: Database.Database, places: ProtectedPlaces, overrides: Partial<WorkspaceRemovalDeps> = {}): WorkspaceRemovalDeps {
  return {
    db: () => db,
    knownWorkspaces: () => (db.prepare('SELECT workspace_path FROM known_workspaces').all() as Array<{ workspace_path: string }>).map((r) => r.workspace_path),
    lookupName: (written) => findRegisteredWorkspace(written, getRegisteredWorkspaces(db)),
    liveTerminals: () => [],
    towerShellpers: async () => [],
    // The directory always exists: a records-only purge must not depend on it being gone.
    exists: () => true,
    now: () => T0 + 1000,
    peerOutbox: { heldFrom: () => [], dismiss: () => 'not-held' },
    protectedPlaces: places,
    ...overrides,
  };
}

describe("Issue #2362 — Tower's route: recordsOnly", () => {
  // Paths that are never read from disk: the route compares them in key form.
  const HOME = '/work/home';
  const PLACES: ProtectedPlaces = { homeDir: HOME, agentFarmDir: `${HOME}/.agent-farm`, machineManagerHome: `${HOME}/.agent-farm/site-manager` };
  const NESTED = `${HOME}/projects/alpha`;
  const ORDINARY = '/work/beta';

  function setup(overrides: Partial<WorkspaceRemovalDeps> = {}) {
    const db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    for (const ws of [HOME, NESTED, ORDINARY]) seedWorkspace(db, ws);
    return { db, deps: routeDeps(db, PLACES, overrides) };
  }

  it('forgets an entry at a protected place while its directory exists: the same records as a removal', async () => {
    const { db, deps } = setup();
    expect(recordsOf(db, HOME)).toEqual(ALL_ONE);
    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, deps);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      ok: true,
      dryRun: false,
      workspacePath: HOME,
      purged: { registry: 1, architects: 1, builders: 1, terminalSessions: 0, fileTabs: 1, cronTasks: 1, peerGrants: 1, heldMailDismissed: 1 },
    });
    expect(recordsOf(db, HOME)).toEqual(NONE);
  });

  it('the agent-farm directory recorded as a workspace is forgotten too', async () => {
    const { db, deps } = setup();
    seedWorkspace(db, PLACES.agentFarmDir);
    const answer = await answerRemoveRecords({ workspacePath: PLACES.agentFarmDir, recordsOnly: true }, deps);
    expect(answer.status).toBe(200);
    expect(recordsOf(db, PLACES.agentFarmDir)).toEqual(NONE);
  });

  it('refuses an ordinary workspace sent with recordsOnly, whatever the command said, and keeps every record', async () => {
    const { db, deps } = setup();
    const answer = await answerRemoveRecords({ workspacePath: ORDINARY, recordsOnly: true }, deps);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ ok: false, code: 'NOT_PROTECTED' });
    expect((answer.body as { error: string }).error).toContain('`afx workspace remove`');
    expect(recordsOf(db, ORDINARY)).toEqual(ALL_ONE);
  });

  it('a recordsOnly dry run for an ordinary workspace counts all that runs in its tree, as the ordinary check does', async () => {
    const inner = `${ORDINARY}/inner`;
    const live: LiveTerminal[] = [{ workspacePath: inner, kind: 'architect', name: 'main', terminalId: 't-inner', pid: 4300 }];
    const { db, deps } = setup({ liveTerminals: () => live });
    seedWorkspace(db, inner);
    const dryRun = await answerRemoveRecords({ workspacePath: ORDINARY, dryRun: true, recordsOnly: true }, deps);
    expect(dryRun.body).toMatchObject({
      ok: true,
      dryRun: true,
      check: { workspacePath: ORDINARY, remains: ['live architect terminal main (terminal t-inner, pid 4300)'] },
    });
  });

  it('without recordsOnly, a protected place whose directory exists is still refused', async () => {
    const { db, deps } = setup();
    const answer = await answerRemoveRecords({ workspacePath: HOME }, deps);
    expect(answer.body).toMatchObject({ ok: false, code: 'DIRECTORY_EXISTS' });
    expect(recordsOf(db, HOME)).toEqual(ALL_ONE);
  });

  it('refuses a recordsOnly that is not a boolean', async () => {
    const { deps } = setup();
    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: 'yes' }, deps);
    expect(answer).toMatchObject({ status: 400, body: { ok: false, code: 'BAD_REQUEST' } });
  });

  it('another workspace recorded inside the target keeps every record, held mail and grants included, and what runs of it is its own', async () => {
    const live: LiveTerminal[] = [{ workspacePath: NESTED, kind: 'architect', name: 'main', terminalId: 't-nested', pid: 4100 }];
    const shellpers: TowerShellper[] = [{ pid: 600, cwd: NESTED }, { pid: 601, cwd: path.posix.join(NESTED, '.builders', 'spir-1') }];
    const { db, deps } = setup({ liveTerminals: () => live, towerShellpers: async () => shellpers });
    sessionRow(db, 't-nested', NESTED, 'architect', 600, NESTED);
    const nestedBefore = recordsOf(db, NESTED);

    // The ordinary check, unchanged, counts all of it as running in the target's tree.
    const ordinary = await answerRemoveRecords({ workspacePath: HOME, dryRun: true }, deps);
    expect(ordinary.body).toMatchObject({ ok: true, dryRun: true });
    expect((ordinary.body as { check: { remains: string[] } }).check.remains).toHaveLength(4);
    const ownOnly = await answerRemoveRecords({ workspacePath: HOME, dryRun: true, recordsOnly: true }, deps);
    expect(ownOnly.body).toMatchObject({ ok: true, dryRun: true, check: { workspacePath: HOME, remains: [] } });

    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, deps);
    expect(answer.status).toBe(200);
    expect(recordsOf(db, NESTED)).toEqual(nestedBefore);
    expect(recordsOf(db, NESTED)).toEqual({ ...ALL_ONE, terminalSessions: 1 });
    expect(recordsOf(db, ORDINARY)).toEqual(ALL_ONE);
    expect(recordsOf(db, HOME)).toEqual(NONE);
  });

  it("the Machine Manager's and a machine shell's sessions never match: they do not block it and their rows stay", async () => {
    const shellpers: TowerShellper[] = [{ pid: 501, cwd: PLACES.machineManagerHome }, { pid: 502, cwd: HOME }];
    const { db, deps } = setup({ towerShellpers: async () => shellpers });
    sessionRow(db, 'mm', null, 'machine-manager', 501, PLACES.machineManagerHome);
    sessionRow(db, 'machine-shell-1', null, 'shell', 502, HOME);

    const dryRun = await answerRemoveRecords({ workspacePath: HOME, dryRun: true, recordsOnly: true }, deps);
    expect(dryRun.body).toMatchObject({ ok: true, dryRun: true, check: { workspacePath: HOME, remains: [] } });
    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, deps);
    expect(answer.status).toBe(200);
    expect(db.prepare('SELECT id FROM terminal_sessions WHERE workspace_path IS NULL ORDER BY id').all()).toEqual([{ id: 'machine-shell-1' }, { id: 'mm' }]);
  });

  it('a shellper in its tree that is neither of another recorded workspace nor of machine scope counts as running', async () => {
    const stray = path.posix.join(HOME, 'scratch');
    const { db, deps } = setup({ towerShellpers: async () => [{ pid: 700, cwd: stray }] });
    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, deps);
    expect(answer.status).toBe(409);
    expect(answer.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect((answer.body as { error: string }).error).toContain(`shellper process 700 running in ${stray}`);
    expect(recordsOf(db, HOME)).toEqual(ALL_ONE);
  });

  it('an unreadable process table counts as running', async () => {
    const { db, deps } = setup({ towerShellpers: async () => { throw new Error('ps failed'); } });
    const answer = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, deps);
    expect(answer.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect((answer.body as { error: string }).error).toContain('Tower could not read the process table');
    expect(recordsOf(db, HOME)).toEqual(ALL_ONE);
  });

  it('a live terminal or session row recorded under the target itself counts, wherever its process works', async () => {
    const live: LiveTerminal[] = [{ workspacePath: HOME, kind: 'architect', name: 'main', terminalId: 't-home', pid: 4200 }];
    const own = setup({ liveTerminals: () => live, towerShellpers: async () => [{ pid: 800, cwd: NESTED }] });
    const byTerminal = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, own.deps);
    expect(byTerminal.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect((byTerminal.body as { error: string }).error).toContain('live architect terminal main (terminal t-home, pid 4200)');
    expect(recordsOf(own.db, HOME)).toEqual(ALL_ONE);

    const row = setup();
    sessionRow(row.db, 't-home-shell', HOME, 'shell', 900, NESTED);
    const byRow = await answerRemoveRecords({ workspacePath: HOME, recordsOnly: true }, row.deps);
    expect(byRow.body).toMatchObject({ ok: false, code: 'RUNNING' });
    expect((byRow.body as { error: string }).error).toContain('terminal-session record for shell t-home-shell');
    expect(recordsOf(row.db, HOME)).toMatchObject({ registry: 1, architects: 1 });
  });
});

describe('Issue #2362 — afx workspace remove --records-only', () => {
  let root: string;
  let home: string;
  let places: ProtectedPlaces;
  let db: Database.Database;
  let calls: RemoveRecordsRequest[];
  let lines: string[];

  /** The real route over the in-memory database, as the command's Tower; every request kept. */
  function tower(overrides: Partial<WorkspaceRemovalDeps> = {}) {
    const deps = routeDeps(db, places, overrides);
    return async (request: RemoveRecordsRequest): Promise<RemoveRecordsResponse> => {
      calls.push(request);
      return (await answerRemoveRecords(request as unknown as Record<string, unknown>, deps)).body;
    };
  }

  function commandDeps(overrides: Partial<WorkspaceRemovalDeps> = {}) {
    return { tower: tower(overrides), homeDir: places.homeDir, agentFarmDir: places.agentFarmDir, machineManagerHome: places.machineManagerHome, cwd: root };
  }

  /** Every file under a directory, with its contents: what "untouched" is checked against. */
  function snapshot(dir: string): Record<string, string> {
    const files: Record<string, string> = {};
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(dir, full)] = entry.isFile() ? fs.readFileSync(full, 'utf8') : '<dir>';
    }
    return files;
  }

  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'air-2362-')));
    home = path.join(root, 'home');
    places = { homeDir: home, agentFarmDir: path.join(home, '.agent-farm'), machineManagerHome: path.join(home, '.agent-farm', 'site-manager') };
    fs.mkdirSync(places.machineManagerHome, { recursive: true });
    fs.writeFileSync(path.join(home, 'notes.txt'), 'kept\n');
    fs.mkdirSync(path.join(home, 'codev'));
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    seedWorkspace(db, home);
    calls = [];
    lines = [];
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { lines.push(String(line)); });
    for (const fn of Object.values(logger)) vi.mocked(fn).mockClear();
  });

  afterEach(() => {
    vi.mocked(console.log).mockRestore();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the dry run says what it would forget and that nothing on disk is touched, and changes nothing', async () => {
    const before = snapshot(home);
    const result = await workspaceRemove({ workspace: home, recordsOnly: true }, commandDeps());
    expect(result.outcome).toBe('dry-run');
    expect(lines).toEqual([
      `Path: ${home}`,
      'It is at a protected place, so Tower neither starts it nor deletes it: '
        + `${home} is the home directory; ${home} holds the Machine Manager's home (${places.machineManagerHome}); `
        + `${home} holds the agent-farm directory (${places.agentFarmDir}).`,
      "Would remove only Tower's records of it: its registry entry (it is no longer listed), architect and builder records, "
        + 'file tabs, cron state and peer grants; messages still held for its agents are dismissed.',
      `Nothing on disk is touched: not ${home}, nothing under it, no conversation folder.`,
    ]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(`Dry run: nothing was changed. A person forgets it with --yes ${HUMAN}; every check runs again then.`);
    expect(calls).toEqual([{ workspacePath: home, dryRun: true, recordsOnly: true }]);
    expect(recordsOf(db, home)).toEqual(ALL_ONE);
    expect(snapshot(home)).toEqual(before);
  });

  it('the dry run names the unsent mail it cancels and the Attention history it keeps', async () => {
    const other = path.join(root, 'ws', 'beta');
    enqueue(db, {
      workspacePath: other, toAgent: 'architect', body: 'b', formattedMessage: 'f', reason: null,
      fromAgent: 'architect', fromWorkspace: home, notBefore: T0 + 60_000,
    }, T0);
    const request = recordRequest(db, { workspacePath: home, to: 'main', text: 'Why?', requestId: 'press-1' }, () => {}, { now: T0 });
    expect(request.recorded).toBe(true);
    await workspaceRemove({ workspace: home, recordsOnly: true }, commandDeps());
    expect(lines).toContain('Messages its agents sent that have not left yet are cancelled (dismissed, kept as history, never sent): 1 delayed send not yet due.');
    expect(lines).toContain('Kept: its Attention history, 0 items and 1 request. It is not deleted. Read it with: afx attention history --workspace home');
  });

  it(`with --yes and ${HUMAN}: Tower forgets it, and its directory is untouched`, async () => {
    const before = snapshot(home);
    const result = await workspaceRemove({ workspace: home, recordsOnly: true, yes: true, humanApproved: true }, commandDeps());
    expect(result.outcome).toBe('forgotten');
    expect(calls.at(-1)).toEqual({ workspacePath: home, recordsOnly: true });
    expect(recordsOf(db, home)).toEqual(NONE);
    expect(snapshot(home)).toEqual(before);
    expect(vi.mocked(logger.success)).toHaveBeenCalledWith(`Tower forgot ${home}; nothing on disk was touched.`);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "Tower's records removed: registry 1, architects 1, builders 1, terminal sessions 0, file tabs 1, cron tasks 1, peer grants 1; held messages dismissed 1.",
    );
  });

  it('a workspace recorded inside it is not a refusal, and keeps its records', async () => {
    const nested = path.join(home, 'projects', 'alpha');
    fs.mkdirSync(nested, { recursive: true });
    seedWorkspace(db, nested);
    const result = await workspaceRemove({ workspace: home, recordsOnly: true, yes: true, humanApproved: true }, commandDeps());
    expect(result.outcome).toBe('forgotten');
    expect(recordsOf(db, nested)).toEqual(ALL_ONE);
    expect(fs.existsSync(nested)).toBe(true);
  });

  it(`--yes without ${HUMAN} is refused before Tower is asked, and says why`, async () => {
    await expect(workspaceRemove({ workspace: home, recordsOnly: true, yes: true }, commandDeps())).rejects.toThrow(
      `Refused: forgetting a workspace's records is a person's act, so --records-only --yes also needs ${HUMAN}, `
      + 'which a person adds; an agent never runs it on its own initiative. Nothing was changed.',
    );
    expect(calls).toEqual([]);
    expect(recordsOf(db, home)).toEqual(ALL_ONE);
  });

  it('an ordinary workspace is refused and pointed at `afx workspace remove`; Tower is never asked to purge', async () => {
    const ordinary = path.join(root, 'ws', 'beta');
    fs.mkdirSync(ordinary, { recursive: true });
    seedWorkspace(db, ordinary);
    await expect(workspaceRemove({ workspace: ordinary, recordsOnly: true, yes: true, humanApproved: true }, commandDeps()))
      .rejects.toThrow(`Refused: 1 check blocks forgetting ${ordinary}, listed above. Nothing was changed.`);
    expect(lines).toEqual([
      `Path: ${ordinary}`,
      'Refused (no flag overrides these):',
      `  - ${ordinary} is not at a protected place, and --records-only forgets only an entry at one: `
        // The command as a person pastes it: on Windows the path is quoted.
        + `\`afx workspace remove ${shellWord(ordinary)}\` removes any other workspace, its directory first`,
      'Nothing under it was inspected.',
    ]);
    expect(calls).toEqual([]);
    expect(recordsOf(db, ordinary)).toEqual(ALL_ONE);
    expect(fs.existsSync(ordinary)).toBe(true);
  });

  it('refused while anything of it runs, naming what runs', async () => {
    const stray = path.join(home, 'scratch');
    await expect(workspaceRemove(
      { workspace: home, recordsOnly: true, yes: true, humanApproved: true },
      commandDeps({ towerShellpers: async () => [{ pid: 700, cwd: stray }] }),
    )).rejects.toThrow(`Refused: 1 check blocks forgetting ${home}, listed above. Nothing was changed.`);
    expect(lines).toContain(`  - still running: shellper process 700 running in ${stray}`);
    expect(calls.every((call) => call.dryRun === true)).toBe(true);
    expect(recordsOf(db, home)).toEqual(ALL_ONE);
  });

  it('a workspace Tower does not know is refused', async () => {
    db.prepare('DELETE FROM known_workspaces').run();
    await expect(workspaceRemove({ workspace: home, recordsOnly: true }, commandDeps())).rejects.toThrow(/1 check blocks forgetting/);
    expect(lines).toContain(`  - ${home} is not a workspace Tower knows (see \`afx workspace list\` or \`afx machine\`)`);
  });

  it(`--force does not apply, and ${HUMAN} is refused without --records-only`, async () => {
    await expect(workspaceRemove({ workspace: home, recordsOnly: true, force: true }, commandDeps()))
      .rejects.toThrow('--force does not apply to --records-only, which deletes nothing on disk. Nothing was changed.');
    await expect(workspaceRemove({ workspace: home, humanApproved: true }, commandDeps()))
      .rejects.toThrow(`${HUMAN} is for --records-only; removing a workspace with its directory does not take it. Nothing was deleted.`);
    expect(calls).toEqual([]);
  });

  it(`the CLI passes --records-only and ${HUMAN} through: without the flag refused before Tower, with it Tower is asked`, async () => {
    // The CLI guards this machine's places; in tests the agent-farm directory is pinned to a scratch one.
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    try {
      await expect(runAgentFarm(['workspace', 'remove', home, '--records-only', '--yes', '--port', String(port)])).rejects.toThrow('exit 1');
      expect(vi.mocked(logger.error).mock.calls[0][0]).toMatch(/^Refused: forgetting a workspace's records is a person's act/);
      await expect(runAgentFarm(['workspace', 'remove', AGENT_FARM_DIR, '--records-only', '--yes', HUMAN, '--port', String(port)])).rejects.toThrow('exit 1');
      expect(vi.mocked(logger.error).mock.calls[1][0]).toMatch(/^Tower is not answering/);
    } finally {
      exit.mockRestore();
    }
    expect(snapshot(home)).toHaveProperty('notes.txt', 'kept\n');
  });

  it("the ordinary removal's refusal for a protected place names --records-only", async () => {
    await expect(workspaceRemove({ workspace: home }, commandDeps())).rejects.toThrow(`Refused: 3 checks block removing ${home}, listed above. Nothing was deleted.`);
    expect(lines).toContain(`  - ${home} is the home directory`);
    expect(lines).toContain(
      `If Tower lists it as a workspace, recorded before Tower refused these places, \`afx workspace remove ${shellWord(home)} --records-only\` `
      + 'makes Tower forget it and touches nothing on disk.',
    );
    expect(recordsOf(db, home)).toEqual(ALL_ONE);
  });
});
