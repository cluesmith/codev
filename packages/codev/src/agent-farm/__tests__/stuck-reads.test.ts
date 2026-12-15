/**
 * Spec 2294, plan phase 2: the stuck terminals in the reads a page already makes, through Tower's own
 * request handler: the machine's decisions, a workspace's decisions document and its overview.
 *
 * SC3 (an item when messages reach the reporting time), SC12 (no decisions file is written), SC15 (one
 * query of the message store per read, and no process), and the document's `version`, which is how a
 * polling page learns that an item came or went.
 */

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Every way to start a process, watched, so a read that started one is seen.
const spawned = vi.hoisted(() => ({ calls: [] as string[] }));
async function watchedChildProcess(importOriginal: () => Promise<Record<string, unknown>>) {
  const actual = await importOriginal();
  const watched = Object.fromEntries(
    ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map((name) => {
      const run = actual[name] as (...args: unknown[]) => unknown;
      return [name, (...args: unknown[]) => { spawned.calls.push(name); return run(...args); }];
    }),
  );
  return { ...actual, ...watched, default: { ...actual, ...watched } };
}
vi.mock('node:child_process', (importOriginal) => watchedChildProcess(importOriginal as never));
vi.mock('child_process', (importOriginal) => watchedChildProcess(importOriginal as never));

vi.mock('../db/index.js', async () => (await import('./helpers/stuck-fakes.js')).dbModule());
vi.mock('../servers/agent-state/liveness.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).livenessModule(importActual));
vi.mock('../servers/tower-terminals.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).terminalsModule(importActual));
vi.mock('../servers/tower-instances.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).instancesModule(importActual));
// The overview's forge lists, empty: nothing here is about a PR or an issue.
vi.mock('../../lib/github.js', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/github.js')>()),
  overviewBackend: () => 'gh',
  overviewPlan: () => ({
    mode: 'four-call', cause: { kind: 'bundle-disabled' }, runnable: ['pr-list', 'issue-list', 'recently-closed', 'recently-merged'],
  }),
  fetchForOverview: async () => ({ data: [], error: null }),
}));
vi.mock('../utils/server-utils.js', async (importActual) => ({
  ...(await importActual<typeof import('../utils/server-utils.js')>()),
  isRequestAllowed: () => true,
}));

import type { DecisionsDocument, MachineDecisionsReport, OverviewData } from '@cluesmith/codev-types';
import { redrawn, SCREENS, START, StuckStage, WHOLE_FRAME } from './helpers/stuck-stage.js';
import { fakes } from './helpers/stuck-fakes.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { handleRequest, type RouteContext } from '../servers/tower-routes.js';

const MINUTE = 60_000;
const B = 'builder-bugfix-7';

let stage: StuckStage;

beforeEach(() => {
  stage = new StuckStage();
  spawned.calls.length = 0;
});

afterEach(() => stage.close());

const FILE = [
  '# Decisions', '', '## Open', '', '### main-1 · 2026-12-01 01:00 UTC · Ship it?', '', '- **Impact:** it ships.', '', '**Your word:** `yes` = ship / `no` = wait', '',
  '## Ruled', '',
].join('\n');

function decisionsFile(root: string): string {
  const file = path.join(root, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, FILE);
  return file;
}

async function request(method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  const req = Object.assign(new EventEmitter(), {
    method, url, headers: { host: 'localhost:4100' }, socket: { remoteAddress: '127.0.0.1' }, resume: () => {}, destroy: () => {},
  }) as unknown as http.IncomingMessage;
  let status = 200;
  const chunks: string[] = [];
  const res = {
    headersSent: false,
    writeHead: (code: number) => { status = code; },
    setHeader: () => {},
    write: (data: string) => { chunks.push(String(data)); },
    end: (data?: string | Buffer) => { if (data !== undefined) chunks.push(String(data)); },
  } as unknown as http.ServerResponse;
  const ctx = {
    log: () => {}, port: 4100, version: '0.0.0', startedAt: new Date(START).toISOString(), templatePath: null, reactDashboardPath: '', hasReactDashboard: false,
    getShellperManager: () => null, broadcastNotification: () => {}, addSseClient: () => true, removeSseClient: () => {},
  } as unknown as RouteContext;
  const answered = handleRequest(req, res, ctx);
  if (body !== undefined) {
    // The handler reads the body once it has looked the workspace up.
    await vi.waitFor(() => expect(req.listenerCount('end')).toBeGreaterThan(0));
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  }
  await answered;
  return { status, body: JSON.parse(chunks.join('')) };
}

const at = (root: string, route: string): string => `/workspace/${Buffer.from(root).toString('base64url')}/api/${route}`;
const machine = async (): Promise<MachineDecisionsReport> => (await request('GET', '/api/machine/decisions')).body;
const overview = async (root: string): Promise<OverviewData> => (await request('GET', `/api/overview?workspace=${encodeURIComponent(root)}`)).body;
async function page(root: string): Promise<DecisionsDocument> {
  const { status, body } = await request('GET', at(root, 'decisions'));
  expect(status).toBe(200);
  return body.document;
}

describe('where the records are', () => {
  it("the machine's read: on each running workspace, with a decisions file or without (scenario 11), and the Machine Manager's beside them", async () => {
    const heron = stage.workspace('heron');
    const wren = stage.workspace('wren');
    const quiet = stage.workspace('quiet');
    const stopped = stage.workspace('stopped', false);
    decisionsFile(heron);
    await stage.builder(heron, 'bugfix-7', { screen: SCREENS.accountDialog });
    await stage.architect(wren, 'main', { screen: SCREENS.folderTrust });
    await stage.architect(quiet, 'main');
    await stage.builder(stopped, 'bugfix-9', { screen: SCREENS.accountDialog });
    await stage.machineManager({ screen: SCREENS.signIn });

    const report = await machine();
    expect(report.workspaces.map((w) => [w.name, w.hasFile, w.stuck!.map(({ id }) => id)])).toEqual([
      ['heron', true, [`stuck.builder.${B}`]],
      ['wren', false, ['stuck.architect.main']],
      ['quiet', false, []],
    ]);
    expect(report.workspaces[0].open).not.toHaveProperty('stuck');
    expect(report.machineManagerStuck).toMatchObject({ id: 'stuck.manager', cause: 'screen' });
    // Nothing of the stopped workspace was read.
    expect(fakes.terminalsRead).not.toContain(stopped);
  });

  it("a workspace's document and its overview: the same records as the machine's read", async () => {
    const heron = stage.workspace('heron');
    decisionsFile(heron);
    await stage.builder(heron, 'bugfix-7', { screen: SCREENS.accountDialog });
    await stage.architect(heron, 'main', { screen: SCREENS.folderTrust });
    const { stuck } = (await machine()).workspaces[0];
    expect(stuck).toHaveLength(2);
    expect((await page(heron)).stuck).toEqual(stuck);
    expect(await overview(heron)).toMatchObject({ stuck: 2, attention: { hasFile: true, waiting: 1 } });
  });

  it('nothing stuck: an empty list, null and 0, and not left out', async () => {
    const heron = stage.workspace('heron');
    decisionsFile(heron);
    await stage.architect(heron, 'main');
    const report = await machine();
    expect(report.workspaces[0].stuck).toEqual([]);
    expect(report.machineManagerStuck).toBeNull();
    expect((await page(heron)).stuck).toEqual([]);
    expect((await overview(heron)).stuck).toBe(0);
  });

  it("a stopped workspace's overview has no number", async () => {
    const stopped = stage.workspace('stopped', false);
    await stage.builder(stopped, 'bugfix-9', { screen: SCREENS.accountDialog });
    expect(await overview(stopped)).not.toHaveProperty('stuck');
  });

  it("the overview's number is judged at each request, also while its cached build is reused", async () => {
    const heron = stage.workspace('heron');
    const agent = await stage.builder(heron, 'bugfix-7', { screen: SCREENS.accountDialog });
    expect((await overview(heron)).stuck).toBe(1);
    await agent.show(SCREENS.emptyBox, WHOLE_FRAME);
    expect((await overview(heron)).stuck).toBe(0);
  });

  it('every answer that carries the document carries them: a ruling, a question and an answer too', async () => {
    const heron = stage.workspace('heron');
    decisionsFile(heron);
    await stage.architect(heron, 'main', { screen: SCREENS.folderTrust });
    const { stuck, items: [item] } = await page(heron);
    expect(stuck).toHaveLength(1);

    const asked = await request('POST', at(heron, 'decisions/ask'), { id: 'main-1', question: 'Why now?', requestId: 'p-1' });
    expect(asked).toMatchObject({ status: 200, body: { ok: true, document: { stuck: [{ id: 'stuck.architect.main', cause: 'screen' }] } } });
    const answered = await request('POST', at(heron, 'decisions/answer'), { id: 'main-1', number: 1, answer: 'Because.', from: 'main' });
    expect(answered).toMatchObject({ status: 200, body: { ok: true, document: { stuck: [{ id: 'stuck.architect.main' }] } } });
    const ruled = await request('POST', at(heron, 'decisions/rule'), { id: 'main-1', word: 'yes', fingerprint: item.fingerprint });
    expect(ruled).toMatchObject({ status: 200, body: { ok: true, document: { stuck: [{ id: 'stuck.architect.main' }] } } });
  });
});

describe("the document's version", () => {
  it('changes when an item appears, changes cause, counts another message or clears; not between two equal reads, nor as time passes', async () => {
    const heron = stage.workspace('heron');
    decisionsFile(heron);
    stage.absentArchitect(heron, 'main');
    const agent = await stage.builder(heron, 'bugfix-7', { screen: SCREENS.draft });
    const versions = [(await page(heron)).version];
    /** The version after something happened, which no earlier read had. */
    const changed = async (): Promise<void> => {
      const { version } = await page(heron);
      expect(versions).not.toContain(version);
      versions.push(version);
    };
    const same = async (): Promise<void> => expect((await page(heron)).version).toBe(versions.at(-1));

    await same();
    stage.hold(heron, B, { reason: 'busy', detail: 'user-text' });
    await same(); // held, and not yet for long
    stage.at(3 * MINUTE);
    await changed(); // it appears
    stage.at(30 * MINUTE);
    await same();
    stage.hold(heron, B, { reason: 'busy', detail: 'user-text' });
    await changed(); // one more message waits
    await agent.show(SCREENS.accountDialog);
    await changed(); // its cause changes
    stage.at(60 * MINUTE);
    await agent.draw(redrawn(SCREENS.accountDialog));
    await same();
    await agent.show(SCREENS.draft);
    await page(heron);
    stage.at(60 * MINUTE + 1_000);
    expect((await page(heron)).version).toBe(versions[2]); // back to the messages
    fakes.db!.prepare("UPDATE mailbox SET status = 'dismissed' WHERE to_agent = ?").run(B);
    expect((await page(heron)).version).toBe(versions[0]); // nothing is stuck
  });
});

describe('SC3: messages held past the reporting time', () => {
  it('are an item in the first read after it, and not before', async () => {
    const heron = stage.workspace('heron');
    await stage.builder(heron, 'bugfix-7', { screen: SCREENS.draft });
    stage.hold(heron, B, { reason: 'busy', detail: 'user-text' });
    stage.at(3 * MINUTE - 1);
    expect((await machine()).workspaces[0].stuck).toEqual([]);
    stage.at(3 * MINUTE);
    expect((await machine()).workspaces[0].stuck).toMatchObject([{ cause: 'messages-held', since: new Date(START).toISOString(), heldMessages: 1 }]);
  });
});

describe('SC12: no decisions file is written', () => {
  it('by any read, whatever is stuck', async () => {
    const heron = stage.workspace('heron');
    const file = decisionsFile(heron);
    const before = fs.statSync(file, { bigint: true });
    const agent = await stage.builder(heron, 'bugfix-7', { screen: SCREENS.accountDialog });
    for (const read of [machine, () => page(heron), () => overview(heron)]) await read();
    await agent.show(SCREENS.emptyBox, WHOLE_FRAME);
    for (const read of [machine, () => page(heron), () => overview(heron)]) await read();
    expect(fs.readFileSync(file, 'utf8')).toBe(FILE);
    expect(fs.statSync(file, { bigint: true }).mtimeNs).toBe(before.mtimeNs);
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  });
});

describe('SC15: the cost of a read', () => {
  const heldMailQueries = (): number => fakes.prepared.filter((sql) => /FROM mailbox/.test(sql) && /AS stuckSince/.test(sql)).length;

  it('40 terminals in four workspaces, stuck in every way: one query of the message store, and no process', async () => {
    const roots = ['heron', 'wren', 'crane', 'swift'].map((name) => stage.workspace(name));
    for (const root of roots) {
      await stage.architect(root, 'main');
      await stage.shell(root, 'shell-1');
      for (let i = 1; i <= 8; i++) {
        const screen = i === 1 ? SCREENS.accountDialog : i === 2 || i === 4 ? SCREENS.draft : SCREENS.emptyBox;
        await stage.builder(root, `bugfix-${i}`, { screen });
      }
      stage.hold(root, 'builder-bugfix-2', { at: START - 4 * MINUTE, reason: 'busy', detail: 'user-text' });
      stage.hold(root, 'shell-1', { at: START - 4 * MINUTE, reason: 'no-profile' });
      stage.hold(root, 'builder-bugfix-4', { reason: 'busy', detail: 'user-text' });
      stage.report(root, 'builder-bugfix-3', { event: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } });
    }
    await machine();

    const reading = async (read: () => Promise<unknown>): Promise<{ queries: number; processes: number }> => {
      fakes.prepared.length = 0;
      spawned.calls.length = 0;
      await read();
      return { queries: heldMailQueries(), processes: spawned.calls.length };
    };
    let report: MachineDecisionsReport | undefined;
    expect(await reading(async () => { report = await machine(); })).toEqual({ queries: 1, processes: 0 });
    expect(report!.workspaces.map((w) => w.stuck!.map(({ cause }) => cause).sort())).toEqual(roots.map(() => ['asks', 'messages-held', 'messages-held', 'screen']));

    // The other reads that serve a state word: one query for the overview's number, none for the rest.
    await overview(roots[0]);
    expect((await reading(() => overview(roots[0]))).queries).toBe(1);
    expect(await reading(() => request('GET', at(roots[0], 'state')))).toMatchObject({ queries: 0 });
    expect(await reading(() => request('GET', '/api/machine/agents'))).toMatchObject({ queries: 0 });
  });

  it("a workspace's builders are read from disk only when one of them has a cause", async () => {
    const heron = stage.workspace('heron');
    const agent = await stage.builder(heron, 'bugfix-7');
    const readdir = vi.spyOn(fs, 'readdirSync');
    const builderReads = (): number => readdir.mock.calls.filter(([dir]) => String(dir).endsWith('.builders')).length;
    await stage.read();
    expect(builderReads()).toBe(0);
    await agent.show(SCREENS.accountDialog);
    await stage.read();
    expect(builderReads()).toBe(1);
    readdir.mockRestore();
  });
});
