/**
 * Spec 2104 (plan phase 6): `afx workspace import` against a real, scratch Tower (`startTower`:
 * its own state directory, database and socket directory, and HOME set to the same scratch home
 * the command writes the conversations into). Proves the command's Tower calls: the liveness
 * check, the dry run, the import over HTTP, and a refusal read from Tower's error body. The
 * unit tests (`spec-2104-import.test.ts`) cover the command's logic with the route called
 * directly.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTower, type TowerHandle } from './helpers/tower-test-utils.js';
import { craftArchive } from './helpers/workspace-archive-craft.js';
import { ImportRefusedError, workspaceImport, type WorkspaceImportDeps } from '../commands/workspace-import.js';
import type { ManifestFields } from '../lib/workspace-archive/manifest.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';

const onWindows = process.platform === 'win32';
const MAIN_SESSION = '11111111-1111-4111-8111-111111111111';
const EXPORTED_AT = '2026-12-08T01:15:00.000Z';

describe.skipIf(onWindows)('Spec 2104 afx workspace import on a scratch Tower', () => {
  let tower: TowerHandle;
  let scratch: string;
  let home: string;
  let ws: string;
  let archive: string;
  const transcript = (cwd: string) => `${JSON.stringify({ type: 'user', sessionId: MAIN_SESSION, cwd })}\n`;

  beforeAll(async () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-import-e2e-')));
    home = join(scratch, 'home');
    ws = join(scratch, 'work', 'repo');
    archive = join(scratch, 'repo.codev-workspace.tar.gz');
    mkdirSync(home, { recursive: true });
    const fields: ManifestFields = {
      codevVersion: '4.0.0-test', exportedAt: EXPORTED_AT, platform: 'linux', workspacePath: ws, workspaceName: 'repo',
      source: { towerId: null, towerSlug: 'far', hostname: 'far.example.invalid' }, harnessVersions: { claude: '2.1.400' },
      includesEnv: false, trust: [{ harness: 'claude', path: ws, trusted: true }], trustNotRead: null,
      excluded: { credentialFiles: [], envFiles: [], folders: [], special: [] },
      conversations: [{ harness: 'claude', folder: encodeClaudeProjectDir(ws), cwd: ws, sessions: 1 }],
      agents: [{ kind: 'architect', id: 'main', harness: 'claude', carried: true, sessions: 1, reason: null }],
    };
    const rows = {
      known_workspaces: { workspace_path: ws, name: 'repo', address_name: null },
      architect: [{ id: 'main', session_id: MAIN_SESSION, cmd: 'claude', started_at: '2026-12-01T00:00:00.000Z' }],
      builders: [],
      cron_tasks: [{ task_name: 'nightly', enabled: 1 }],
    };
    await craftArchive(archive, [
      { name: 'workspace/README.md', body: '# repo\n' },
      { name: `conversations/claude/${encodeClaudeProjectDir(ws)}/${MAIN_SESSION}.jsonl`, body: transcript(ws) },
    ], { fields, rows });
    tower = await startTower(undefined, { HOME: home });
  });

  afterAll(async () => {
    await tower?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  function deps(lines: string[]): WorkspaceImportDeps {
    return {
      cwd: scratch,
      homeDir: home,
      checkHarness: async (name) => ({ name, installed: true, signedIn: true, plan: null, reason: null }),
      claudeVersion: () => '2.1.500',
      workspaceCommands: () => ({ architect: 'claude', builder: 'claude' }),
      print: (line) => lines.push(line),
    };
  }

  it('imports through Tower: the files, then the rows over HTTP', async () => {
    const lines: string[] = [];
    const result = await workspaceImport({ archive, port: tower.port }, deps(lines));
    expect(result).toMatchObject({ outcome: 'imported', written: { architects: 1, builders: 0, cronTasks: 1, firstMessages: 1 } });
    expect(readFileSync(join(ws, 'README.md'), 'utf8')).toBe('# repo\n');
    expect(existsSync(join(home, '.claude', 'projects', encodeClaudeProjectDir(ws), `${MAIN_SESSION}.jsonl`))).toBe(true);
    // First the Tower it writes to (A2), as Tower itself names its state directory.
    expect(lines[0]).toBe(`Tower: port ${tower.port}, from --port; its state directory is ${tower.agentFarmDir}`);
    expect(lines).toContain(`Imported ${ws} from far (exported ${EXPORTED_AT}): copy of far · not cut over.`);

    const db = new Database(join(tower.agentFarmDir, `test-${tower.port}.db`), { readonly: true });
    try {
      expect(db.prepare('SELECT id, session_id FROM architect WHERE workspace_path = ?').all(ws)).toEqual([{ id: 'main', session_id: MAIN_SESSION }]);
      expect(db.prepare('SELECT workspace_path FROM workspace_imports').all()).toEqual([{ workspace_path: ws }]);
    } finally {
      db.close();
    }
  });

  it("refuses a second import, with Tower's refusal read from its error body", async () => {
    const err = await workspaceImport({ archive, port: tower.port, dryRun: true }, deps([])).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ImportRefusedError);
    const refusals = (err as ImportRefusedError).refusals;
    expect(refusals.some((r) => r.startsWith(`${ws} already exists`))).toBe(true);
    expect(refusals.some((r) => r.startsWith('Tower: ') && r.includes('known_workspaces'))).toBe(true);
  });
});
