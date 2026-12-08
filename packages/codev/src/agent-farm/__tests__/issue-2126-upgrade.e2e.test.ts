/**
 * Issue #2126: upgrading to this version, on real test Towers running the stub harness, from
 * global.db as each earlier release left it (that release's own schema, `fixtures/global-db/`).
 *
 * - From 4.0.0 with its Site Manager running: the Machine Manager is started, Tower stopped (its
 *   shellper lives on, as across an upgrade) and global.db rewritten as 4.0.0 holds the same state.
 *   Migration v25 renames the row and moves the identity record, and Tower reconnects that same
 *   Machine Manager (terminal, shellper, process and conversation) and starts no second one:
 *   adopted, not doubled (#2109).
 * - From 3.3.8, which had no Machine Manager: the chain runs v20 to the newest step and exactly one starts.
 *   (Its workspace sessions are carried by the migration, issue-2126-migration-v25.test.ts; Tower
 *   never reconnects a workspace under a temp directory, which is where a test's must live.)
 *
 * Every Tower here is a throwaway on its own port, agent-farm directory, socket directory and
 * HOME; none is the live one. A real 4.0.0 Tower's harness would carry CODEV_SITE_MANAGER in its
 * environment; what this version does with that is tested in issue-2126-retired-names-adoption.
 */

import { describe, it, expect, afterEach } from 'vitest';
import type { MachineManagerState } from '@cluesmith/codev-types';
import { TestTower, alive } from './helpers/machine-manager-test-tower.js';
import { createReleaseDb, rewriteAsRelease } from './helpers/release-global-db.js';
import { GLOBAL_CURRENT_VERSION } from '../db/migrations.js';

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.platform === 'win32')('Issue #2126 — upgrading with sessions running', () => {
  let tower: TestTower | null = null;

  afterEach(async () => {
    await tower?.destroy();
    tower = null;
  }, 60_000);

  it('from 4.0.0: the running Site Manager is adopted as the Machine Manager, not doubled', async () => {
    tower = await TestTower.create();
    const t = tower;
    await t.start();
    await t.waitUntil(() => t.machineManagerRows().length === 1 && t.runs().length === 1, 30_000, 'the Machine Manager to start');
    await t.waitUntil(() => t.identity()?.session_id != null, 10_000, 'its conversation to be recorded');
    const [before] = t.machineManagerRows();
    const identity = t.identity();
    const stubPid = t.runs()[0].pid;

    await t.stop();
    expect(alive(before.shellper_pid!)).toBe(true);
    rewriteAsRelease(t.dbPath, '4.0.0', {
      tables: { site_manager: 'machine_manager' },
      map: (table, row) => (table === 'terminal_sessions' && row.type === 'machine-manager' ? { ...row, type: 'site-manager' } : row),
    });
    expect(t.query("SELECT name FROM sqlite_master WHERE name IN ('site_manager', 'machine_manager')")).toEqual([{ name: 'site_manager' }]);
    expect(t.query("SELECT id FROM terminal_sessions WHERE type = 'site-manager'")).toEqual([{ id: before.id }]);

    await t.start();
    expect(t.log()).toContain('Renamed the Site Manager to the Machine Manager');
    expect(t.log()).toContain(`Reconnected the Machine Manager → ${before.id}`);
    const rows = t.machineManagerRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: before.id, shellper_pid: before.shellper_pid, workspace_path: null, type: 'machine-manager' });
    expect(alive(before.shellper_pid!)).toBe(true);
    expect(alive(stubPid)).toBe(true);
    expect(t.identity()).toEqual(identity);
    expect(t.query("SELECT name FROM sqlite_master WHERE name = 'site_manager'")).toEqual([]);
    expect(t.query('SELECT MAX(version) AS v FROM _migrations')).toEqual([{ v: GLOBAL_CURRENT_VERSION }]);

    // Nothing started a second one, then or a moment later (Tower's own start runs after boot).
    await settle(1_500);
    expect(t.runs()).toHaveLength(1);
    expect(t.machineManagerRows()).toHaveLength(1);
    const state = await t.json<MachineManagerState>('/api/machine-manager');
    expect(state).toMatchObject({ terminalId: before.id, address: 'manager' });
    expect(state.state).not.toBe('stopped');
  }, 120_000);

  it('from 3.3.8, which had no Machine Manager: the chain runs to the newest step and exactly one starts', async () => {
    tower = await TestTower.create();
    const t = tower;
    createReleaseDb(t.dbPath, '3.3.8').close();

    await t.start();
    await t.waitUntil(() => t.machineManagerRows().length === 1 && t.runs().length === 1, 30_000, 'the Machine Manager to start');
    expect(t.query('SELECT version FROM _migrations WHERE version >= 19 ORDER BY version')).toEqual(
      Array.from({ length: GLOBAL_CURRENT_VERSION - 18 }, (_, i) => ({ version: 19 + i })),
    );
    expect(t.query("SELECT name FROM sqlite_master WHERE name IN ('site_manager', 'machine_manager')")).toEqual([{ name: 'machine_manager' }]);
    expect(t.machineManagerRows()[0]).toMatchObject({ workspace_path: null, type: 'machine-manager' });

    await settle(1_500);
    expect(t.runs()).toHaveLength(1);
    expect(t.machineManagerRows()).toHaveLength(1);
  }, 120_000);
});
