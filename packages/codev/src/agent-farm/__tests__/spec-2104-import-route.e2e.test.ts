/**
 * Spec 2104 (plan phase 5): the import route through a real, scratch Tower: its own state
 * directory, database and socket directory (`startTower`), and a scratch home holding the
 * conversation folders. Proves the route is registered behind the local key, reads a request
 * over Tower's usual 1 MiB limit, and writes what the unit tests (`spec-2104-import-route.test.ts`)
 * check function by function: a dry run that writes nothing, the import, a second import
 * refused, and the trust offer's answer.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMPORT_RECORDS_ROUTE, type ImportRecordsResponse, type WorkspaceRows } from '@cluesmith/codev-types';
import { startTower, type TowerHandle } from './helpers/tower-test-utils.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';

const onWindows = process.platform === 'win32';
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const SOURCE = { towerId: null, towerSlug: null, hostname: 'far.example.invalid' };
const EXPORTED_AT = '2026-12-08T01:15:00.000Z';

describe.skipIf(onWindows)('Spec 2104 import route on a scratch Tower', () => {
  let tower: TowerHandle;
  let scratch: string;
  let home: string;
  let ws: string;

  beforeAll(async () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-route-e2e-')));
    home = join(scratch, 'home');
    ws = join(scratch, 'work', 'repo');
    mkdirSync(home, { recursive: true });
    tower = await startTower(undefined, { HOME: home });
  });

  afterAll(async () => {
    await tower?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  function rows(): WorkspaceRows {
    return {
      known_workspaces: { workspace_path: ws, name: 'repo', address_name: null },
      architect: [{ id: 'main', session_id: MAIN_SESSION, cmd: 'claude', started_at: '2026-12-01T00:00:00.000Z' }],
      builders: [{
        workspace_path: ws, id: 'spir-7', name: 'Spec 7', status: 'implementing', phase: 'p'.repeat(20_000),
        worktree: join(ws, '.builders', 'spir-7'), branch: 'builder/spir-7', type: 'spec',
        // Over Tower's usual 1 MiB request limit with the rest of the request, within the row's.
        task_text: 'é'.repeat(520_000), protocol_name: 'spir', issue_number: '7', spawned_by_architect: 'main',
        started_at: '2026-12-01T01:00:00.000Z', updated_at: '2026-12-01T02:00:00.000Z',
      }],
      cron_tasks: [{ task_name: 'nightly', enabled: 1 }],
    };
  }

  async function post(body: Record<string, unknown>): Promise<{ status: number; body: ImportRecordsResponse }> {
    const response = await fetch(`http://localhost:${tower.port}${IMPORT_RECORDS_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as ImportRecordsResponse };
  }

  function towerDb(): Database.Database {
    return new Database(join(tower.agentFarmDir, `test-${tower.port}.db`), { readonly: true });
  }

  it('dry-runs, imports, refuses a second import, and records the trust answer', async () => {
    const own = join(home, '.claude', 'projects', encodeClaudeProjectDir(ws));
    const request = {
      workspacePath: ws,
      rows: rows(),
      source: SOURCE,
      exportedAt: EXPORTED_AT,
      archiveSha256: 'cd'.repeat(32),
      conversationFolders: [own],
      trustOffer: [ws],
    };
    expect(Buffer.byteLength(JSON.stringify(request))).toBeGreaterThan(1024 * 1024);

    // Before any file is written: a dry run, which writes nothing.
    // It names this Tower (A2) and holds no import record for the path yet.
    expect(await post({ ...request, dryRun: true })).toEqual({
      status: 200, body: { ok: true, dryRun: true, tower: { stateDir: tower.agentFarmDir }, imported: null },
    });

    // The CLI's file half, done here by hand: the folder and the conversation in place.
    mkdirSync(join(ws, '.builders', 'spir-7'), { recursive: true });
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, `${MAIN_SESSION}.jsonl`), '{}\n');

    expect(await post(request)).toEqual({
      status: 200,
      body: { ok: true, dryRun: false, workspacePath: ws, written: { architects: 1, builders: 1, cronTasks: 1, firstMessages: 1 } },
    });

    const db = towerDb();
    try {
      expect(db.prepare('SELECT session_id, pid, imported_from FROM architect WHERE workspace_path = ?').get(ws)).toEqual({
        session_id: MAIN_SESSION, pid: 0, imported_from: JSON.stringify({ ...SOURCE, exportedAt: EXPORTED_AT }),
      });
      expect((db.prepare('SELECT task_text FROM builders WHERE workspace_path = ?').get(ws) as { task_text: string }).task_text)
        .toBe(rows().builders[0].task_text);
      expect(db.prepare('SELECT conversation_folders, trust_offer, cutover_at FROM workspace_imports WHERE workspace_path = ?').get(ws))
        .toEqual({ conversation_folders: JSON.stringify([own]), trust_offer: JSON.stringify([ws]), cutover_at: null });
      expect(db.prepare("SELECT to_agent, status, reason FROM mailbox WHERE workspace_path = ? AND from_agent = 'af-import'").all(ws))
        .toEqual([{ to_agent: 'main', status: 'held', reason: 'no-live-pty' }]);
    } finally {
      db.close();
    }

    const again = await post(request);
    expect(again.status).toBe(409);
    expect(again.body.ok === false && again.body.refusals.map((r) => r.code)).toEqual(Array(5).fill('ROW_EXISTS'));

    expect(await post({ workspacePath: ws, answerTrust: { at: '2026-12-09T08:00:00.000Z' } }))
      .toEqual({ status: 200, body: { ok: true, trustAnswered: true } });
  });

  it('refuses a request without the local key', async () => {
    const response = await fetch(`http://localhost:${tower.port}${IMPORT_RECORDS_ROUTE}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'codev-tower-key': 'wrong' },
      body: '{}',
    });
    expect(response.status).toBe(401);
  });
});
