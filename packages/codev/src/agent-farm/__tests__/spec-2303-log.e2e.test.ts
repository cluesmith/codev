/**
 * Spec 2303, end to end on a real Tower (test scenarios 12 and 13): an item is filed, read by the page,
 * ruled through the Attention tab's route and reduced to one line, and the built `afx attention history`
 * and `afx attention show` still have it whole, with the word and the time. The same for an item ruled
 * before anything had read it, for a request that was ended, for one ended before the upgrade, after a
 * Tower restart, on a second Tower the workspace was moved to, and after the workspace was removed.
 *
 * The architect is a stand-in named `claude` that echoes its input; no real agent is run. An isolated
 * Tower on its own port, agent-farm directory, socket directory and HOME (`TestTower`). POSIX only, for
 * the stand-in. The tests run in order, each on what the one before it left.
 *
 * On demand, after `npm run build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts src/agent-farm/__tests__/spec-2303-log.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { AttentionHistoryEntry, AttentionHistoryExport, DecisionsRequestsResponse } from '@cluesmith/codev-types';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { listedWorkspaceDir } from './helpers/two-towers.js';
import { SETTLE_MS } from '../servers/decisions/recorder.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { parseDecisions } from '../servers/decisions/parse.js';

const AFX = path.resolve(import.meta.dirname, '../../../bin/afx.js');

/** The migration that adds the log's tables. */
const LOG_STEP = 34;
const LOG_TABLES = ['attention_item_ruling', 'attention_item_text', 'attention_item', 'attention_removed_workspace'];

/** A word in every text an owner or an architect writes here: Tower's own log may hold none of them. */
const PLANTED = 'zebrafinch';

const ITEM = [
  '### web-2 · 2026-12-14 09:00 UTC · Retry the sign-in, or sign the person out?', '',
  `- **Problem:** a session that expires during an edit loses the draft (${PLANTED}).`,
  '- **Testing:** 42 tests pass; naïve retries were tried too, with 日本語 drafts. 🙂', '',
  '| Word | What happens |', '|---|---|', '| `retry` | The draft stays |', '| `signout` | The draft is lost |', '',
  '**Your word:** `retry` / `signout`',
].join('\n');
const UNREAD = `### main-7 · Delete the old ${PLANTED} builds?\n\n- **Problem:** the disk is 90% full.\n\n**Your word:** \`delete\` / \`keep\``;
const STAYS = `### ops-3 · Pay for more ${PLANTED} storage?\n\n**Your word:** \`yes\` / \`no\``;
const CLOSED = `- **web-2** · 10:12 UTC · Retry the sign-in? → \`retry\` — "${PLANTED}, and say so in the notes"`;

const file = (items: string[], ruled: string[] = []) =>
  `# Decisions\n\n_Zone: UTC_\n\n## Open\n\n${items.map((item) => `${item}\n\n`).join('')}## Ruled\n\n${ruled.map((line) => `${line}\n`).join('')}`;
/** Text as `show` prints it, under its heading. */
const indented = (text: string) => text.split('\n').map((line) => `  ${line}`.trimEnd()).join('\n');

/** Where a command runs, and against which scratch Tower. */
interface RunOptions {
  cwd?: string;
  on?: TestTower;
}

describe.skipIf(process.platform === 'win32')('Spec 2303 — the kept log, on a scratch Tower', () => {
  let tower: TestTower;
  let bin: string;
  let parent: string;
  let workspace: string;
  let guardedPath: string;
  const decisionsFile = () => path.join(workspace, DEFAULT_DECISIONS_FILE);
  const encoded = () => encodeWorkspacePath(workspace);

  /** The built `afx`, in `cwd` (the workspace unless said), against one scratch Tower only (`tower` unless said). */
  function afx(args: string[], { cwd = workspace, on = tower }: RunOptions = {}): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd,
        env: {
          PATH: guardedPath,
          HOME: on.home,
          TMPDIR: os.tmpdir(),
          NODE_ENV: 'test',
          AF_TEST_DB: `test-${on.port}.db`,
          CODEV_AGENT_FARM_DIR: on.agentFarmDir,
          CODEV_TOWER_PORT: String(on.port),
          CODEV_ARCHITECT_NAME: 'main',
          FORCE_COLOR: '0',
        },
        timeout: 60_000,
      }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr });
      });
    });
  }

  /** What a command that must succeed printed. */
  async function printed(args: string[], options?: RunOptions): Promise<string> {
    const run = await afx(args, options);
    expect(run.code, `${run.stdout}${run.stderr}`).toBe(0);
    return run.stdout;
  }

  async function exportedFrom(on: TestTower, ...args: string[]): Promise<AttentionHistoryEntry[]> {
    const out = JSON.parse(await printed(['attention', 'history', '--json', ...args], { cwd: on.home, on })) as AttentionHistoryExport;
    expect(out).toMatchObject({ format: 'codev-attention-history', version: 1 });
    return out.entries;
  }
  const exported = (...args: string[]) => exportedFrom(tower, ...args);

  async function post<T>(route: string, body: unknown): Promise<T> {
    const res = await fetch(`${tower.base}/workspace/${encoded()}/api/decisions${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as T;
  }

  /** The owner's word, as the page sends it for the item it shows. */
  const rule = (id: string, word: string, comment?: string) => post('/rule', {
    id,
    word,
    comment,
    fingerprint: parseDecisions(fs.readFileSync(decisionsFile(), 'utf8')).items.find((item) => item.id === id)!.fingerprint,
  });

  /** What an open page does: it reads the list, and reads it again once the file has stood for a second. */
  async function pageReads(): Promise<void> {
    await tower.json(`/workspace/${encoded()}/api/decisions`);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS + 200));
    await tower.json(`/workspace/${encoded()}/api/decisions`);
  }

  async function running(): Promise<boolean> {
    const res = await fetch(`${tower.base}/api/workspaces/${encoded()}/status`);
    if (res.status !== 200) return false;
    return ((await res.json()) as TowerWorkspaceStatus).terminals.some((t) => t.type === 'architect' && t.architectName === 'main');
  }

  async function startWorkspace(): Promise<void> {
    await tower.post(`/api/workspaces/${encoded()}/activate`);
    await tower.waitUntil(running, 30_000, 'the architect main');
  }

  async function stopWorkspace(): Promise<void> {
    await tower.post(`/api/workspaces/${encoded()}/deactivate`);
    await tower.waitUntil(async () => !(await running()), 20_000, 'the workspace to stop');
  }

  const scratchTower = () => TestTower.create({ CODEV_TOWER_MACHINE_MANAGER: 'off', CODEV_TOWER_HARNESS_PATH: guardedPath, PATH: guardedPath });

  function makeWorkspace(text: string): void {
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.mkdirSync(path.dirname(decisionsFile()), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: path.join(bin, 'claude'), builder: 'bash', shell: 'bash' } }));
    fs.writeFileSync(decisionsFile(), text);
    execFileSync('git', ['init', '-q'], { cwd: workspace, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  }

  beforeAll(async () => {
    bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2303-bin-')));
    fs.writeFileSync(
      path.join(bin, 'claude'),
      '#!/bin/sh\n# A sign-in or version check gets no answer; anything else echoes what is typed.\n'
        + 'case "$1" in auth|--version) exit 1;; esac\nstty raw -echo\nprintf ready\nexec cat\n',
      { mode: 0o755 },
    );
    guardedPath = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
    // No lookup through that PATH reaches a real claude.
    expect(execFileSync('/bin/sh', ['-c', 'command -v claude'], { env: { PATH: guardedPath }, encoding: 'utf8' }).trim()).toBe(path.join(bin, 'claude'));

    parent = listedWorkspaceDir('spec-2303-');
    workspace = path.join(parent, 'shop');
    makeWorkspace(file([]));
    tower = await scratchTower();
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && workspace) {
      // An architect's shellper outlives Tower: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encoded()}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    for (const dir of [bin, parent]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('an upgrade adds the tables and changes no other, and a request ended before it is listed', async () => {
    await tower.start();
    await tower.stop();
    const db = new Database(tower.dbPath);
    const others = () => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
      .map(({ name }) => name)
      .filter((name) => !LOG_TABLES.includes(name) && name !== '_migrations');
    const rows = () => others().map((name) => [name, db.prepare(`SELECT * FROM ${name}`).all()]);
    let before: unknown;
    try {
      // The database as the version before this one left it, with a request that was asked, answered and ended.
      for (const table of LOG_TABLES) db.exec(`DROP TABLE ${table}`);
      db.prepare('DELETE FROM _migrations WHERE version = ?').run(LOG_STEP);
      db.prepare('INSERT INTO known_workspaces (workspace_path, name) VALUES (?, ?)').run(workspace, 'shop');
      const thread = db.prepare('INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)');
      thread.run(workspace, 'request.0a1b2c3d', 'question', 'main', `Is a ${PLANTED} log kept?`, Date.UTC(2026, 10, 1, 8), 'press-old', 'message-old');
      thread.run(workspace, 'request.0a1b2c3d', 'answer', 'main', 'Not yet.', Date.UTC(2026, 10, 1, 9), null, null);
      db.prepare('INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, ?, ?)').run(workspace, 'request.0a1b2c3d', Date.UTC(2026, 10, 1, 10));
      before = rows();
    } finally {
      db.close();
    }

    await tower.start();
    const upgraded = new Database(tower.dbPath, { readonly: true });
    try {
      for (const table of LOG_TABLES) expect(upgraded.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
      for (const [name, held] of before as Array<[string, unknown[]]>) {
        // Tower writes its own settings as it starts; what a person or an agent wrote is as it was.
        if (/^(attention_|known_workspaces|architect|builders|mailbox|owner_settings)/.test(name)) expect(upgraded.prepare(`SELECT * FROM ${name}`).all(), name).toEqual(held);
      }
    } finally {
      upgraded.close();
    }
    expect(await printed(['attention', 'history'], { cwd: tower.home })).toBe(`2026-11-01 10:00 UTC · shop · request.0a1b2c3d · ended · Is a ${PLANTED} log kept?\n`);
    expect(await exported()).toMatchObject([{ id: 'request.0a1b2c3d', outcome: 'ended', qa: [{ kind: 'asked', number: 1 }, { kind: 'answer', markdown: 'Not yet.' }] }]);
  }, 180_000);

  it('filed, read, ruled on the page and reduced to one line: listed with its word, and printed as it was', async () => {
    await startWorkspace();
    fs.writeFileSync(decisionsFile(), file([ITEM, STAYS]));
    await pageReads();
    await post('/ask', { id: 'web-2', question: `What does a ${PLANTED} cost?`, requestId: 'press-ask' });
    const ruledFrom = Date.now();
    await rule('web-2', 'retry', `${PLANTED}, and say so in the notes`);
    const ruledBy = Date.now();
    // It has its word and is still on the page: not listed yet.
    expect(await printed(['attention', 'history', '--since', '2026-12-01'])).not.toContain('web-2');

    fs.writeFileSync(decisionsFile(), file([STAYS], [CLOSED]));
    await pageReads();
    expect(fs.readFileSync(decisionsFile(), 'utf8')).not.toContain('loses the draft');

    const [entry] = await exported('--workspace', 'shop');
    const at = Date.parse(entry.at);
    expect(at).toBeGreaterThanOrEqual(ruledFrom);
    expect(at).toBeLessThanOrEqual(ruledBy);
    const stamp = `${entry.at.slice(0, 10)} ${entry.at.slice(11, 16)} UTC`;
    expect((await printed(['attention', 'history'])).split('\n')[0]).toBe(`${stamp} · shop · web-2 · retry · Retry the sign-in, or sign the person out?`);

    const show = await printed(['attention', 'show', 'web-2']);
    expect(show.split('\n')[0]).toBe('web-2 (closed)');
    expect(show).toContain(`Ruling on the Attention page, ${stamp}:\n  retry\n\n  ${PLANTED}, and say so in the notes\n`);
    expect(show).toContain(`Text:\n${indented(ITEM)}\n`);
    expect(show).toContain(`Closing line:\n  ${CLOSED}\n`);
    expect(show).toContain(`What does a ${PLANTED} cost?`);
  }, 120_000);

  it('the same for an item ruled before anything had read it', async () => {
    fs.writeFileSync(decisionsFile(), file([UNREAD, STAYS], [CLOSED]));
    await rule('main-7', 'keep');
    fs.writeFileSync(decisionsFile(), file([STAYS], [CLOSED]));
    await pageReads();
    expect((await printed(['attention', 'history'])).split('\n')[0]).toMatch(/ · shop · main-7 · keep · Delete the old zebrafinch builds\?$/);
    const show = await printed(['attention', 'show', 'main-7']);
    expect(show).toContain(`Text:\n${indented(UNREAD)}\n`);
    expect(show).not.toContain('Closing line:');
  }, 60_000);

  it('a request the owner ended is listed, with its whole thread in the export', async () => {
    const { id } = await post<{ id: string }>('/requests', { text: `Why did the ${PLANTED} backup fail?`, requestId: 'press-request' });
    await printed(['attention', 'answer', id, '1', `The network dropped ${PLANTED} packets.`]);
    await post('/requests/done', { id });
    expect((await printed(['attention', 'history'])).split('\n')[0]).toMatch(new RegExp(` · shop · ${id.replace('.', '\\.')} · ended · Why did the zebrafinch backup fail\\?$`));
    const entry = (await exported()).find((e) => e.id === id)!;
    expect(entry.qa).toMatchObject([
      { kind: 'asked', number: 1, markdown: `Why did the ${PLANTED} backup fail?` },
      { kind: 'answer', number: 1, name: 'main', markdown: `The network dropped ${PLANTED} packets.` },
    ]);
    // One that stays open, for the removal below.
    await post('/requests', { text: `Look at the ${PLANTED} alerts`, requestId: 'press-open' });
  }, 60_000);

  it('--json equals the database, row by row', async () => {
    const entries = await exported();
    const items = entries.filter((e) => e.type === 'item');
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
    const stored = tower.query<{ id: number; item_id: string; first_seen_at: number; left_at: number | null; closing_line: string | null }>('SELECT * FROM attention_item');
    expect(items.map((e) => e.id).sort()).toEqual(stored.map((row) => row.item_id).sort());
    expect(items.map((e) => e.id).sort()).toEqual(['main-7', 'ops-3', 'web-2']);
    for (const row of stored) {
      const entry = items.find((e) => e.id === row.item_id)!;
      expect([entry.startedAt, entry.endedAt, entry.closingLine]).toEqual([iso(row.first_seen_at), iso(row.left_at), row.closing_line]);
      expect(entry.texts).toEqual(tower.query<{ at: number; text: string }>('SELECT at, text FROM attention_item_text WHERE item = ? ORDER BY id', row.id)
        .map(({ at, text }) => ({ at: iso(at), text })));
      expect(entry.rulings).toEqual(tower.query<{ at: number; route: string; word: string; text: string; lifted_at: number | null }>('SELECT * FROM attention_item_ruling WHERE item = ? ORDER BY id', row.id)
        .map(({ at, route, word, text, lifted_at }) => ({ at: iso(at), route, word, text, liftedAt: iso(lifted_at) })));
    }
    expect(entries.filter((e) => e.type === 'request')).toHaveLength(3);
  }, 60_000);

  it('is the same after a Tower restart, with the workspace stopped', async () => {
    // Why a question still waits is the inbox's to say, not the log's, and it changes as the workspace stops.
    const logged = async () => (await exported()).map((e) => ({ ...e, qa: e.qa.map((entry) => ({ ...entry, deliveryReason: undefined })) }));
    const before = await logged();
    const listed = await printed(['attention', 'history'], { cwd: tower.home });
    await stopWorkspace();
    await tower.restart();
    expect(await running()).toBe(false);
    expect(await logged()).toEqual(before);
    expect(await printed(['attention', 'history'], { cwd: tower.home })).toBe(listed);
    expect(await printed(['attention', 'show', 'web-2', '--workspace', 'shop'], { cwd: tower.home })).toContain(`Text:\n${indented(ITEM)}\n`);
  }, 120_000);

  it('is the same, entry for entry, on a second Tower the workspace is exported to and imported on', async () => {
    const archive = path.join(parent, 'shop.tar.gz');
    const aside = path.join(parent, 'shop-on-the-first-machine');
    const out = await afx(['workspace', 'export', '--output', archive]);
    expect(out.code, `${out.stdout}${out.stderr}`).toBe(0);
    expect(`${out.stdout}${out.stderr}`).toContain('Attention history: 3 items and 3 requests. Importing this archive needs a Codev with Attention history');

    // An import puts the folder at the path it had, which has to be free.
    const second = await scratchTower();
    fs.renameSync(workspace, aside);
    try {
      await second.start();
      const into = await afx(['workspace', 'import', archive], { cwd: parent, on: second });
      expect(into.code, `${into.stdout}${into.stderr}`).toBe(0);
      expect(`${into.stdout}${into.stderr}`).toContain('Tower also wrote its Attention history, 3 items and 3 requests.');

      // Messages do not travel, so whether a question reached its architect is not known there.
      const moved = (entries: AttentionHistoryEntry[]) =>
        entries.map((e) => ({ ...e, qa: e.qa.map((entry) => ({ ...entry, delivery: undefined, deliveryReason: undefined })) }));
      const there = await exportedFrom(second);
      expect(there).toHaveLength(6);
      expect(moved(there)).toEqual(moved(await exported()));
      expect(await printed(['attention', 'history'], { cwd: second.home, on: second })).toBe(await printed(['attention', 'history'], { cwd: tower.home }));
      expect(await printed(['attention', 'show', 'web-2', '--workspace', 'shop'], { cwd: second.home, on: second })).toContain(`Text:\n${indented(ITEM)}\n`);
      expect(second.log()).not.toContain(PLANTED);
    } finally {
      await second.destroy();
      fs.rmSync(workspace, { recursive: true, force: true });
      fs.renameSync(aside, workspace);
    }
  }, 180_000);

  it('removing the workspace keeps its log, says so, and a new one at the same path has none of it', async () => {
    const kept = 'Kept: its Attention history, 3 items and 3 requests. It is not deleted. Read it with: afx attention history --workspace shop';
    const dryRun = await afx(['workspace', 'remove', workspace, '--force', '-p', String(tower.port)], { cwd: tower.home });
    expect(`${dryRun.stdout}${dryRun.stderr}`).toContain(kept);
    expect(fs.existsSync(workspace)).toBe(true);
    const removal = await afx(['workspace', 'remove', workspace, '--yes', '--force', '-p', String(tower.port)], { cwd: tower.home });
    expect(removal.code, `${removal.stdout}${removal.stderr}`).toBe(0);
    expect(`${removal.stdout}${removal.stderr}`).toContain(kept);
    expect(fs.existsSync(workspace)).toBe(false);

    const outcomes = async () => (await exported('--workspace', 'shop')).map((e) => [e.id.split('.')[0], e.outcome, e.word]).sort();
    const all = [
      ['main-7', 'ruled', 'keep'],
      ['ops-3', 'workspace-removed', null],
      ['request', 'ended', null],
      ['request', 'ended', null],
      ['request', 'workspace-removed', null],
      ['web-2', 'ruled', 'retry'],
    ];
    expect(await outcomes()).toEqual(all);
    expect(await printed(['attention', 'history', '--workspace', 'shop'], { cwd: tower.home })).toContain(' · shop (removed) · web-2 · retry · ');
    expect(await printed(['attention', 'show', 'web-2', '--workspace', 'shop'], { cwd: tower.home })).toContain(`Text:\n${indented(ITEM)}\n`);

    makeWorkspace(file([STAYS]));
    await startWorkspace();
    await pageReads();
    const { requests } = await tower.json<Extract<DecisionsRequestsResponse, { ok: true }>>(`/workspace/${encoded()}/api/decisions/requests`);
    expect(requests.open).toEqual([]);
    expect(tower.query('SELECT item_id, left_at FROM attention_item WHERE workspace_path = ?', workspace)).toEqual([{ item_id: 'ops-3', left_at: null }]);
    const gone = await afx(['attention', 'show', 'web-2']);
    expect(gone.code).toBe(1);
    expect(`${gone.stdout}${gone.stderr}`).not.toContain(PLANTED);
    // The removed one's entries are as they were, beside the new one's.
    expect(await outcomes()).toEqual([...all, ['ops-3', 'open', null]].sort());
  }, 120_000);

  it("no word of an item, a ruling, a question or a request is in Tower's log", () => {
    expect(tower.log()).toContain('Attention ruling written for web-2');
    expect(tower.log()).not.toContain(PLANTED);
  });
});
