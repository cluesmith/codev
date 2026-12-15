/**
 * Spec 2041 (plan phase 8, test 18 on a real Tower): set up → stop → remove `--yes`, against an
 * isolated test Tower. Removal is refused while the workspace runs; after the stop, a dry run
 * deletes nothing, even after Tower was asked about the directory above it (as `afx status` run
 * there asks), which stays no workspace; `--yes` deletes the tree, and the workspace leaves
 * Recent and every record table, its held mail dismissed. The purge route refuses while the
 * directory exists.
 *
 * The workspace goes under `~/.agent-farm/test-workspaces/`, as other e2e tests' workspaces do:
 * Tower leaves a workspace under the temp directory out of `/api/workspaces`. Removal is given
 * the test Tower's agent-farm directory, which is the one it guards.
 *
 * On demand, after `npm run build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2041-workspace-remove.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { writeInertAgent } from './helpers/two-towers.js';
import { workspaceSetup } from '../commands/workspace-setup.js';
import { inspectRemoval, towerRemovalCall, workspaceRemove } from '../commands/workspace-remove.js';
import { enqueue } from '../db/mailbox.js';
import { putGrant } from '../peer/store.js';
import { FULL_GITIGNORE_CONTENT } from '../../lib/gitignore.js';

interface ListedWorkspace {
  path: string;
  active: boolean;
}

const RECORD_TABLES = ['known_workspaces', 'architect', 'builders', 'terminal_sessions', 'file_tabs', 'cron_tasks', 'peer_grants', 'workspace_imports'];

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd,
    stdio: 'ignore',
    env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' },
  });
}

describe.skipIf(process.platform === 'win32')('Spec 2041 — afx workspace remove on a test Tower', () => {
  let tower: TestTower;
  let fixtures: string;
  let parent: string;
  let workspace: string;

  const guarded = () => ({ agentFarmDir: tower.agentFarmDir, machineManagerHome: tower.machineManagerHome });

  function recordCounts(): Record<string, number> {
    return Object.fromEntries(RECORD_TABLES.map((table) => [
      table,
      tower.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_path = ?`, workspace)[0].n,
    ]));
  }

  async function listed(): Promise<ListedWorkspace | undefined> {
    const { workspaces } = await tower.json<{ workspaces: ListedWorkspace[] }>('/api/workspaces');
    return workspaces.find((w) => w.path === workspace);
  }

  beforeAll(async () => {
    fixtures = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-remove-e2e-')));
    const inert = writeInertAgent(fixtures);
    const source = path.join(fixtures, 'source');
    fs.mkdirSync(path.join(source, 'codev'), { recursive: true });
    fs.mkdirSync(path.join(source, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(source, 'codev', 'README.md'), 'already adopted\n');
    fs.writeFileSync(path.join(source, '.gitignore'), FULL_GITIGNORE_CONTENT);
    fs.writeFileSync(
      path.join(source, '.codev', 'config.json'),
      JSON.stringify({ shell: { architect: inert, builder: 'bash', shell: 'bash' } }),
    );
    git(source, 'init', '-q', '-b', 'main');
    git(source, 'add', 'codev/README.md', '.codev/config.json', '.gitignore');
    git(source, 'commit', '-q', '-m', 'initial');
    const bare = path.join(fixtures, 'remove-e2e.git');
    git(fixtures, 'clone', '-q', '--bare', source, bare);

    const testBase = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
    fs.mkdirSync(testBase, { recursive: true });
    parent = fs.realpathSync(fs.mkdtempSync(path.join(testBase, 'spec-2041-remove-')));
    workspace = path.join(parent, 'doomed');

    tower = await TestTower.create({ CODEV_TOWER_MACHINE_MANAGER: 'off' });
    await tower.start();
    await workspaceSetup({ repo: bare, dir: workspace, port: tower.port });
    await tower.waitUntil(async () => (await listed())?.active === true, 20_000, 'the set-up workspace to be running');
  }, 90_000);

  afterAll(async () => {
    if (tower && workspace && fs.existsSync(workspace)) {
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => {});
    }
    await tower?.destroy();
    for (const dir of [parent, fixtures]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('refuses while the workspace runs, naming what runs, and deletes nothing', async () => {
    const report = await inspectRemoval(workspace, { ...guarded(), tower: towerRemovalCall(tower.port) });
    expect(report.refusals.length).toBeGreaterThan(0);
    expect(report.refusals.every((r) => r.startsWith('still running: '))).toBe(true);
    expect(report.refusals.some((r) => r.startsWith('still running: live architect terminal main'))).toBe(true);
    await expect(workspaceRemove({ workspace, yes: true, port: tower.port }, guarded())).rejects.toThrow(/^Refused: \d+ checks? blocks? removing/);
    expect(fs.existsSync(path.join(workspace, 'codev', 'README.md'))).toBe(true);
  }, 60_000);

  it('after a stop, a dry run reports and deletes nothing, and the purge route refuses while the directory exists', async () => {
    await tower.post(`/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`);
    await tower.waitUntil(async () => (await listed())?.active === false, 20_000, 'the workspace to stop');

    // `afx status` run in the parent asks Tower about it, which leaves the parent a slot on the
    // terminal map. A path only asked about is no workspace: not a target, and not one that
    // holds this workspace.
    await tower.json(`/api/overview?workspace=${encodeURIComponent(parent)}`);
    const parentReport = await inspectRemoval(parent, { ...guarded(), tower: towerRemovalCall(tower.port) });
    expect(parentReport.refusals).toEqual([`${parent} is not a workspace Tower knows (see \`afx workspace list\` or \`afx machine\`)`]);

    // By its name, as `afx workspace list` prints it, from a directory where it is no path:
    // Tower looks the name up in its registry.
    const byName = await workspaceRemove({ workspace: path.basename(workspace), port: tower.port }, { ...guarded(), cwd: tower.home });
    expect(byName.report).toMatchObject({ target: workspace, resolvedBy: 'name', refusals: [], unsaved: [] });

    const dryRun = await workspaceRemove({ workspace, port: tower.port }, guarded());
    expect(dryRun.outcome).toBe('dry-run');
    expect(dryRun.report.refusals).toEqual([]);
    expect(dryRun.report.unsaved).toEqual([]);
    expect(fs.existsSync(workspace)).toBe(true);

    const purge = await fetch(`${tower.base}/api/workspaces/remove-records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspacePath: workspace }),
    });
    expect(purge.status).toBe(409);
    expect(await purge.json()).toMatchObject({ ok: false, code: 'DIRECTORY_EXISTS' });
    expect(recordCounts().known_workspaces).toBe(1);
  }, 60_000);

  it('with --yes deletes the tree; the workspace is no longer listed and leaves every record table, its held mail dismissed', async () => {
    // Records of every kind the purge removes, written as Tower would have.
    const db = new Database(tower.dbPath);
    try {
      db.prepare("INSERT INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, 'spir-1', 'spir-1', ?, 'builder/spir-1')")
        .run(workspace, path.join(workspace, '.builders', 'spir-1'));
      db.prepare('INSERT INTO file_tabs (id, workspace_path, file_path, created_at) VALUES (?, ?, ?, ?)')
        .run('tab-e2e', workspace, path.join(workspace, 'codev', 'README.md'), Date.now());
      db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES ('cron-e2e', ?, 'nightly')").run(workspace);
      putGrant(db, { peerTowerId: '01JDEVVM0000000000000000AA', scope: 'architects', workspacePath: workspace, architect: null, mode: 'deliver' }, Date.now());
      enqueue(db, { workspacePath: workspace, toAgent: 'architect', body: 'b', formattedMessage: 'f', reason: 'no-live-pty' });
    } finally {
      db.close();
    }
    const before = recordCounts();
    // The stop removed the terminal-session rows and kept the architect's record.
    expect(before).toMatchObject({ known_workspaces: 1, builders: 1, terminal_sessions: 0, file_tabs: 1, cron_tasks: 1, peer_grants: 1 });
    expect(before.architect).toBeGreaterThan(0);
    expect(await listed()).toMatchObject({ active: false });

    const result = await workspaceRemove({ workspace, yes: true, port: tower.port }, guarded());

    expect(result.outcome).toBe('removed');
    expect(fs.existsSync(workspace)).toBe(false);
    expect(await listed()).toBeUndefined();
    expect(recordCounts()).toEqual(Object.fromEntries(RECORD_TABLES.map((table) => [table, 0])));
    const mail = tower.query<{ status: string }>('SELECT status FROM mailbox WHERE workspace_path = ?', workspace);
    expect(mail.map((m) => m.status)).toEqual(['dismissed']);
    if (result.outcome !== 'removed') throw new Error('unreachable');
    expect(result.purged).toEqual({
      registry: 1,
      architects: before.architect,
      builders: 1,
      terminalSessions: 0,
      fileTabs: 1,
      cronTasks: 1,
      importRecords: 0,
      threadEntries: 0,
      requestsEnded: 0,
      trackRecords: 0,
      attentionSeen: 0,
      attentionChanges: 0,
      notifications: 0,
      peerGrants: 1,
      heldMailDismissed: 1,
      // Nothing it sent was waiting to leave (architect's ruling of 2 Dec: such mail is cancelled).
      cancelled: { peerMessages: 0, delayedSends: 0, peerMessagesInFlight: [] },
    });
  }, 60_000);
});
