/**
 * Spec 2045 (plan phase 2): the machine's open decisions, `GET /api/machine/decisions`'s read, over real
 * temporary workspaces and the real parse cache.
 *
 * - Running workspaces only, each with its Decisions file's facts; a stopped one is left out.
 * - Exactly the contract's fields; `filePath` equals the document's path whenever there is one.
 * - One workspace that cannot be read leaves the others' answers intact and carries its reason.
 * - The machine report's decisions fields: unruled items counted, ruled ones not.
 * - Spec 2269: a page's read carries each workspace's open requests, and both counts add those
 *   waiting on the owner where there is a count; another Tower's read stays plain.
 * - Budget: 50 known and 15 running workspaces, each read warm and timed (median of 5), with no
 *   process spawned and no network call made.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DECISIONS_API, type MachineDecisionsReport, type MachineDecisionsWorkspace, type MachineStatus, type StuckTerminal } from '@cluesmith/codev-types';
import { DecisionsParseCache, type DecisionsFileRead } from '../servers/decisions/parse-cache.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { recordAnswer, recordQuestion, recordRequest, recordRequestDone, recordRequestTracked } from '../db/attention-thread.js';
import { openFollowup } from '../db/attention-followups.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import {
  readMachineDecisions,
  machineWorkspaceDecisions,
  overviewAttention,
  unruledCount,
  withMachineStuck,
  withMachineThreads,
  withTerminalOverTunnel,
  type MachineDecisionsSources,
  type MachineDecisionsWorkspaceSource,
  NOTHING_ON_ICE,
} from '../servers/machine-decisions.js';
import { readMachineStatus, type MachineStatusSources } from '../servers/machine-status.js';

// Every way to start a process, watched (and still working), so a read that spawned one is seen.
const spawned = vi.hoisted(() => ({ calls: [] as string[] }));
async function watchedChildProcess(importOriginal: () => Promise<typeof import('node:child_process')>) {
  const actual = await importOriginal();
  const watch = <T extends (...args: never[]) => unknown>(name: string, fn: T) =>
    ((...args: Parameters<T>) => { spawned.calls.push(name); return fn(...args); }) as T;
  const watchedFns = {
    spawn: watch('spawn', actual.spawn),
    spawnSync: watch('spawnSync', actual.spawnSync),
    exec: watch('exec', actual.exec),
    execSync: watch('execSync', actual.execSync),
    execFile: watch('execFile', actual.execFile),
    execFileSync: watch('execFileSync', actual.execFileSync),
    fork: watch('fork', actual.fork),
  };
  return { ...actual, ...watchedFns, default: { ...actual, ...watchedFns } };
}
vi.mock('node:child_process', (importOriginal) => watchedChildProcess(importOriginal as never));
vi.mock('child_process', (importOriginal) => watchedChildProcess(importOriginal as never));

// The plain read, which another Tower is sent, carries no requests (Spec 2269) and no stuck terminals
// (Spec 2294): only a page's read does.
const REPORT_FIELDS = Object.keys({
  generatedAt: true, decisionsApi: true, workspaces: true,
} satisfies Record<Exclude<keyof MachineDecisionsReport, 'machineManagerStuck'>, true>).sort();
const WORKSPACE_FIELDS = Object.keys({
  path: true, name: true, hasFile: true, filePath: true, open: true, reason: true,
} satisfies Record<Exclude<keyof MachineDecisionsWorkspace, 'requests' | 'stuck'>, true>).sort();

const NOW = new Date('2026-12-02T12:00:00.000Z');

/** A workspace with no open request (Spec 2269), and those counts as the machine report gives them. */
const NONE = { waiting: 0, responding: 0 };
const noRequests = () => NONE;

const item = (id: string, ruling = ''): string =>
  `### ${id} · 2026-12-01 9:45 pm PT · Merge ${id}?\n\n- **Context:** the change for ${id}.\n- **Recommendation (main):** \`approve\`.\n\n` +
  `**Your word:** \`approve\` = merge it / \`hold\`\n${ruling ? `\n${ruling}\n` : ''}`;
const decisionsFile = (items: string[], ruledLines = 1): string =>
  `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${items.join('\n')}\n## Ruled\n\n` +
  Array.from({ length: ruledLines }, (_, i) => `- **old-${i}** · ruled \`approve\` · relayed: merged\n`).join('');

let tmpDir: string;
let origHome: string | undefined;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'machine-decisions-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  spawned.calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env.HOME = origHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function workspace(name: string, running: boolean, text: string | null): MachineDecisionsWorkspaceSource {
  const root = path.join(tmpDir, name);
  fs.mkdirSync(path.join(root, path.dirname(DEFAULT_DECISIONS_FILE)), { recursive: true });
  if (text !== null) fs.writeFileSync(path.join(root, DEFAULT_DECISIONS_FILE), text);
  return { workspacePath: root, workspaceName: name, running };
}

function sources(list: MachineDecisionsWorkspaceSource[], cache = new DecisionsParseCache()): MachineDecisionsSources {
  return {
    workspaces: async () => list,
    decisions: (paths, known) => cache.readMany(paths, known),
    now: () => NOW,
  };
}

describe('Spec 2045 — the machine decisions read', () => {
  it("answers for each running workspace with exactly the contract's fields; a stopped one is left out", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1'), item('main-2', '`approve`')]));
    const b = workspace('b', true, null);
    const stopped = workspace('stopped', false, decisionsFile([item('main-9')]));

    const report = await readMachineDecisions(sources([a, stopped, b]));
    expect(Object.keys(report).sort()).toEqual(REPORT_FIELDS);
    expect(report.generatedAt).toBe(NOW.toISOString());
    expect(report.decisionsApi).toBe(DECISIONS_API);
    expect(report.workspaces.map((w) => w.name)).toEqual(['a', 'b']);
    for (const w of report.workspaces) expect(Object.keys(w).sort()).toEqual(WORKSPACE_FIELDS);

    const [withFile, withoutFile] = report.workspaces;
    expect(withFile).toMatchObject({ path: a.workspacePath, hasFile: true, filePath: DEFAULT_DECISIONS_FILE, reason: null });
    // Ruled items are served, so a held draft can be worded as the tab words it.
    expect(withFile.open!.items.map((i) => [i.id, i.currentRuling])).toEqual([['main-1', ''], ['main-2', '`approve`']]);
    expect(withFile.open).not.toHaveProperty('ruledMarkdown');
    expect(withFile.filePath).toBe(withFile.open!.path);
    expect(withoutFile).toEqual({ path: b.workspacePath, name: 'b', hasFile: false, filePath: DEFAULT_DECISIONS_FILE, open: null, reason: null });
  });

  it("a page's read carries each workspace's own questions (Spec 2209); the read it is made from, which the parse cache and another Tower share, does not", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const b = workspace('b', true, decisionsFile([item('main-1')]));
    const none = workspace('none', true, null);
    const db = new Database(':memory:');
    try {
      db.exec(GLOBAL_SCHEMA);
      recordQuestion(db, { workspacePath: b.workspacePath, itemId: 'main-1', to: 'main', text: 'Why?', requestId: 'p' }, () => {}, NOW.getTime());
      const read = sources([a, b, none]);
      const plain = await readMachineDecisions(read);
      const before = structuredClone(plain);
      const forPage = withMachineThreads(plain, (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => 'one' }));

      expect(forPage.workspaces.map((w) => w.open?.items[0].qa.map((e) => e.markdown))).toEqual([[], ['Why?'], undefined]);
      expect(forPage.workspaces[0].open!.items[0].questionTo).toBe('main');
      expect(plain).toEqual(before);
      expect(await readMachineDecisions(read)).toEqual(before);
    } finally {
      db.close();
    }
  });

  it('carries a full follow-up thread only on the local page report, independently of the request buckets', async () => {
    const ws = workspace('a', true, null);
    const db = new Database(':memory:');
    try {
      db.exec(GLOBAL_SCHEMA);
      const id = openFollowup(db, {
        workspacePath: ws.workspacePath, architect: 'main', title: 'Migration check',
        owes: 'An update', dueAt: null, firstText: 'Local thread text',
      });
      const plain = await readMachineDecisions(sources([ws]));
      const page = withMachineThreads(plain, (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => 'a' }));
      expect(plain.workspaces[0].followups).toBeUndefined();
      expect(page.workspaces[0]).toMatchObject({
        open: null, requests: { open: [], tracked: [] },
        followups: [{ id, posts: [{ markdown: 'Local thread text' }] }],
      });
      expect(page.workspaces[0].requests?.followups).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("a page's read carries each workspace's open requests, one with no file or an unreadable one included (Spec 2269); its open section and the plain read carry none", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const none = workspace('none', true, null);
    const quiet = workspace('quiet', true, decisionsFile([item('main-1')]));
    const db = new Database(':memory:');
    try {
      db.exec(GLOBAL_SCHEMA);
      const request = (ws: MachineDecisionsWorkspaceSource, text: string, at: number): string => {
        const made = recordRequest(db, { workspacePath: ws.workspacePath, to: 'main', text, requestId: text }, () => {}, { now: at });
        if (!made.recorded) throw new Error('not recorded');
        return made.id;
      };
      const asked = request(a, 'Look at the flaky test?', NOW.getTime());
      const answered = request(none, 'Is the release out?', NOW.getTime() + 1);
      const later = request(none, 'And the notes?', NOW.getTime() + 2);
      const ended = request(none, 'Never mind this one.', NOW.getTime() + 3);
      expect(recordAnswer(db, { workspacePath: none.workspacePath, itemId: answered, number: 1, from: 'main', text: 'Yes.' })).toBe('recorded');
      expect(recordRequestDone(db, none.workspacePath, ended).outcome).toBe('recorded');

      const plain = await readMachineDecisions(sources([a, none, quiet]));
      const before = structuredClone(plain);
      const names: Record<string, string> = { [a.workspacePath]: 'a', [none.workspacePath]: 'none', [quiet.workspacePath]: 'quiet' };
      const forPage = withMachineThreads(plain, (workspacePath) => ({
        db, workspacePath, architects: () => (workspacePath === quiet.workspacePath ? [] : ['main']), workspaceName: () => names[workspacePath],
      }));

      expect(forPage.workspaces.map((w) => [w.name, w.open === null, w.requests!.to, w.requests!.workspaceName])).toEqual([
        ['a', false, 'main', 'a'], ['none', true, 'main', 'none'], ['quiet', false, null, 'quiet'],
      ]);
      expect(forPage.workspaces.map((w) => w.requests!.open.map((r) => [r.id, r.waitingOn, r.qa.map((e) => e.markdown)]))).toEqual([
        [[asked, 'architect', ['Look at the flaky test?']]],
        [[answered, 'owner', ['Is the release out?', 'Yes.']], [later, 'architect', ['And the notes?']]],
        [],
      ]);
      expect(forPage.workspaces[0].open).not.toHaveProperty('requests');
      // The open section's version is the file's and its items' threads: the requests are beside it.
      const empty = new Database(':memory:');
      try {
        empty.exec(GLOBAL_SCHEMA);
        const withoutRequests = withMachineThreads(plain, (workspacePath) => ({ db: empty, workspacePath, architects: () => ['main'], workspaceName: () => 'a' }));
        expect(forPage.workspaces[0].open!.version).toBe(withoutRequests.workspaces[0].open!.version);
      } finally {
        empty.close();
      }
      expect(plain).toEqual(before);
      for (const w of plain.workspaces) expect(w).not.toHaveProperty('requests');
    } finally {
      db.close();
    }
  });

  it("a page's read carries each workspace's stuck terminals, with a file or without, and the Machine Manager's (Spec 2294); the read another Tower is sent carries none", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const none = workspace('none', true, null);
    const record = (kind: StuckTerminal['kind'], agent: string): StuckTerminal => ({
      id: `stuck.${kind}.${agent}`, kind, agent, cause: 'screen', since: NOW.toISOString(), why: 'Why.', action: 'Do.', heldMessages: 0, tabId: agent, terminalId: 't', harness: 'claude',
    });
    const plain = await readMachineDecisions(sources([a, none]));
    const before = structuredClone(plain);
    const asked: string[][] = [];
    const forPage = await withMachineStuck(plain, async (paths) => {
      asked.push(paths);
      return { stuck: [[], [record('builder', 'spir-1')]], machineManager: record('machine-manager', 'manager') };
    });
    expect(asked).toEqual([[a.workspacePath, none.workspacePath]]);
    expect(forPage.workspaces.map((w) => [w.name, w.open === null, w.stuck!.map(({ id }) => id)])).toEqual([
      ['a', false, []], ['none', true, ['stuck.builder.spir-1']],
    ]);
    expect(forPage.machineManagerStuck!.id).toBe('stuck.machine-manager.manager');
    expect(forPage.workspaces[0].open).not.toHaveProperty('stuck');
    expect(plain).toEqual(before);
    expect(plain).not.toHaveProperty('machineManagerStuck');
    for (const w of plain.workspaces) expect(w).not.toHaveProperty('stuck');
  });

  it("a page's read marks every workspace as taking its terminal sockets through the tunnel without the key (#2403); the read another Tower is sent does not", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const none = workspace('none', true, null);
    const plain = await readMachineDecisions(sources([a, none]));
    const before = structuredClone(plain);
    const forPage = withTerminalOverTunnel(plain);
    expect(forPage.workspaces.map((w) => [w.name, w.terminalOverTunnel])).toEqual([['a', true], ['none', true]]);
    expect(forPage.decisionsApi).toBe(plain.decisionsApi);
    expect(plain).toEqual(before);
    for (const w of plain.workspaces) expect(w).not.toHaveProperty('terminalOverTunnel');
  });

  it("a page's read carries each workspace's tracked requests apart from its open ones (Spec 2299)", async () => {
    const a = workspace('a', true, null);
    const b = workspace('b', true, null);
    const db = new Database(':memory:');
    try {
      db.exec(GLOBAL_SCHEMA);
      const ids = [a, b].map(({ workspacePath }) => {
        const made = recordRequest(db, { workspacePath, to: 'main', text: 'Look at the flaky test?', requestId: 'p' }, () => {}, { now: NOW.getTime() });
        if (!made.recorded) throw new Error('not recorded');
        return made.id;
      });
      expect(recordRequestTracked(db, { workspacePath: b.workspacePath, id: ids[1], answers: 0 }, () => {}, NOW.getTime())).toBe('recorded');
      const forPage = withMachineThreads(await readMachineDecisions(sources([a, b])), (workspacePath) => ({
        db, workspacePath, architects: () => ['main'], workspaceName: () => 'one',
      }));
      expect(forPage.workspaces.map((w) => [w.requests!.open.map((r) => r.id), w.requests!.tracked!.map((r) => [r.id, r.trackedAt])])).toEqual([
        [[ids[0]], []],
        [[], [[ids[1], NOW.toISOString()]]],
      ]);
    } finally {
      db.close();
    }
  });

  it("one workspace that cannot be read leaves the others' answers intact, with its own reason", async () => {
    const good = workspace('good', true, decisionsFile([item('main-1')]));
    const bad = workspace('bad', true, decisionsFile([item('main-1')]));
    fs.mkdirSync(path.join(bad.workspacePath, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(bad.workspacePath, '.codev', 'config.json'), JSON.stringify({ dashboard: { decisionsFile: '../../escape.md' } }));
    const remote = { workspacePath: 'remote:host/ws', workspaceName: 'remote', running: true };

    const report = await readMachineDecisions(sources([good, bad, remote]));
    expect(report.workspaces.map((w) => [w.name, w.hasFile, w.open?.items.length ?? null])).toEqual([
      ['good', true, 1],
      ['bad', null, null],
      ['remote', null, null],
    ]);
    expect(report.workspaces[1].reason).toMatch(/outside the workspace, so it was not read$/);
    expect(report.workspaces[2].reason).toBe('not a local path');
  });

  it('keeps parses only for known workspaces: a workspace that stops keeps its entry, one forgotten loses it', async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const b = workspace('b', true, decisionsFile([item('main-2')]));
    const cache = new DecisionsParseCache();
    const read = vi.spyOn(cache, 'readMany');

    await readMachineDecisions(sources([a, b], cache));
    await readMachineDecisions(sources([a, { ...b, running: false }], cache));
    expect(read.mock.calls.at(-1)).toEqual([[a.workspacePath], [a.workspacePath, b.workspacePath]]);
  });
});

describe("Spec 2045 — the machine report's decisions fields", () => {
  const read = (over: Partial<DecisionsFileRead>): DecisionsFileRead => ({ hasFile: null, filePath: null, open: null, reason: null, ...over });

  it('counts the unruled items under ## Open; ruled ones are not counted', async () => {
    const a = workspace('a', true, decisionsFile([item('main-1'), item('main-2', '`hold`'), item('main-3')]));
    const fileRead = await new DecisionsParseCache().read(a.workspacePath);
    expect(unruledCount(fileRead.open!, new Set())).toBe(2);
    expect(machineWorkspaceDecisions(fileRead, noRequests, NOTHING_ON_ICE)).toEqual({ decisionsFile: true, openDecisions: 2, openRequests: NONE, decisionsReason: null });
  });

  it('Issue #2437: an item above ## Open is not counted, and its id is given beside the count', async () => {
    const hidden = workspace('h', true, `# Decisions\n\n${item('main-9')}\n` + decisionsFile([item('main-1')]).slice('# Decisions\n\n'.length));
    const fileRead = await new DecisionsParseCache().read(hidden.workspacePath);
    expect(machineWorkspaceDecisions(fileRead, noRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: true, openDecisions: 1, outsideOpen: ['main-9'], openRequests: NONE, decisionsReason: null,
    });
    const correct = workspace('c', true, decisionsFile([item('main-1')]));
    expect(machineWorkspaceDecisions(await new DecisionsParseCache().read(correct.workspacePath), noRequests, NOTHING_ON_ICE)).not.toHaveProperty('outsideOpen');
  });

  it('no file: false, no count, and why; cannot be told or read: the reason', () => {
    expect(machineWorkspaceDecisions(read({ hasFile: false, filePath: DEFAULT_DECISIONS_FILE }), noRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: false, openDecisions: null, openRequests: NONE, decisionsReason: `there is no Decisions file at ${DEFAULT_DECISIONS_FILE}`,
    });
    expect(machineWorkspaceDecisions(read({ hasFile: null, reason: 'not a local path' }), noRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: null, openDecisions: null, openRequests: NONE, decisionsReason: 'not a local path',
    });
    expect(machineWorkspaceDecisions(read({ hasFile: true, filePath: 'x.md', reason: 'x.md could not be read: EACCES' }), noRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: true, openDecisions: null, openRequests: NONE, decisionsReason: 'x.md could not be read: EACCES',
    });
  });
});

describe("Spec 2209 — the overview's attention: the one count", () => {
  const read = (over: Partial<DecisionsFileRead>): DecisionsFileRead => ({ hasFile: null, filePath: null, open: null, reason: null, ...over });

  it('a file: the items with nothing under their word, of every kind, a faulty one included', async () => {
    const kinded = (id: string, kind: string, word: string, ruling = '') =>
      `### ${id} · ${id}\n\n**Kind:** ${kind}\n\n**Your word:** ${word}\n${ruling ? `\n${ruling}\n` : ''}`;
    const a = workspace('a', true, decisionsFile([
      item('main-1'),
      kinded('main-2', 'task', '`done` / `cannot`'),
      kinded('main-3', 'information', '`seen`', 'seen'),
      kinded('main-4', 'operational', '`seen`'),
      kinded('main-5', 'weather', '`seen`'),
      '### main-6 · No word line\n',
    ]));
    const fileRead = await new DecisionsParseCache().read(a.workspacePath);
    expect(fileRead.open!.items.map((i) => i.problems.length > 0 || i.kind === 'unknown')).toEqual([false, false, false, false, true, true]);
    expect(overviewAttention(fileRead, noRequests, NOTHING_ON_ICE)).toEqual({ hasFile: true, waiting: 5, responding: 0 });
    // The Tower page's count of the same file is the same number.
    expect(machineWorkspaceDecisions(fileRead, noRequests, NOTHING_ON_ICE).openDecisions).toBe(5);
  });

  it('no file: none waiting; cannot be told, or read: null, never 0', () => {
    expect(overviewAttention(read({ hasFile: false, filePath: DEFAULT_DECISIONS_FILE }), noRequests, NOTHING_ON_ICE)).toEqual({ hasFile: false, waiting: 0 });
    expect(overviewAttention(read({ hasFile: null, reason: 'not a local path' }), noRequests, NOTHING_ON_ICE)).toBeNull();
    expect(overviewAttention(read({ hasFile: true, filePath: 'x.md', reason: 'x.md could not be read: EACCES' }), noRequests, NOTHING_ON_ICE)).toBeNull();
  });

  it("one workspace's read keeps the others' entries, and an unchanged file is not read again", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const b = workspace('b', true, decisionsFile([item('main-2'), item('main-3')]));
    const reads: string[] = [];
    const cache = new DecisionsParseCache({
      stat: (p) => fs.promises.stat(p, { bigint: true }),
      readFile: (p) => { reads.push(p); return fs.promises.readFile(p); },
      parse: (text, displayPath) => toDecisionsDocument(parseDecisions(text), displayPath),
    });
    await cache.readMany([a.workspacePath, b.workspacePath], [a.workspacePath, b.workspacePath]);
    expect(reads).toHaveLength(2);

    expect(overviewAttention(await cache.readOne(a.workspacePath), noRequests, NOTHING_ON_ICE)).toEqual({ hasFile: true, waiting: 1, responding: 0 });
    expect(overviewAttention(await cache.readOne(b.workspacePath), noRequests, NOTHING_ON_ICE)).toEqual({ hasFile: true, waiting: 2, responding: 0 });
    expect(reads).toHaveLength(2);

    fs.writeFileSync(path.join(a.workspacePath, DEFAULT_DECISIONS_FILE), decisionsFile([item('main-1'), item('main-4'), item('main-5')]));
    expect(overviewAttention(await cache.readOne(a.workspacePath), noRequests, NOTHING_ON_ICE)).toEqual({ hasFile: true, waiting: 3, responding: 0 });
    expect(reads).toHaveLength(3);
  });

  it('a read that throws is null, with the reason the machine read gives', async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const cache = new DecisionsParseCache({
      stat: (p) => fs.promises.stat(p, { bigint: true }),
      readFile: (p) => fs.promises.readFile(p),
      parse: () => { throw new Error('parser fell over'); },
    });
    const fileRead = await cache.readOne(a.workspacePath);
    expect(fileRead.reason).toBe('the Decisions file could not be read: parser fell over');
    expect(overviewAttention(fileRead, noRequests, NOTHING_ON_ICE)).toBeNull();
  });
});

describe('Spec 2269 — the counts add the requests waiting on the owner where there is a count; Issue #2295 — those being answered are counted apart', () => {
  const read = (over: Partial<DecisionsFileRead>): DecisionsFileRead => ({ hasFile: null, filePath: null, open: null, reason: null, ...over });
  const noFile = read({ hasFile: false, filePath: DEFAULT_DECISIONS_FILE });
  const cannotTell = read({ hasFile: null, reason: 'not a local path' });
  const unreadable = read({ hasFile: true, filePath: 'x.md', reason: 'x.md could not be read: EACCES' });
  const COUNTS = { waiting: 2, responding: 3 };
  const twoWaiting = vi.fn(() => COUNTS);
  const unreadableRequests = () => { throw new Error('database is locked'); };

  beforeEach(() => twoWaiting.mockClear());

  it("with a file: the overview's waiting and the open decisions are its unruled items and its waiting requests", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1'), item('main-2', '`hold`'), item('main-3')]));
    const fileRead = await new DecisionsParseCache().read(a.workspacePath);
    expect(overviewAttention(fileRead, twoWaiting, NOTHING_ON_ICE)).toEqual({ hasFile: true, waiting: 4, responding: 3 });
    expect(machineWorkspaceDecisions(fileRead, twoWaiting, NOTHING_ON_ICE)).toEqual({ decisionsFile: true, openDecisions: 4, openRequests: COUNTS, decisionsReason: null });
  });

  it("with no file, or one that cannot be told or read, the overview's and the open decisions stay as they were; the machine report still counts the requests", () => {
    expect(overviewAttention(noFile, twoWaiting, NOTHING_ON_ICE)).toEqual({ hasFile: false, waiting: 0 });
    expect(overviewAttention(cannotTell, twoWaiting, NOTHING_ON_ICE)).toBeNull();
    expect(overviewAttention(unreadable, twoWaiting, NOTHING_ON_ICE)).toBeNull();
    expect(twoWaiting).not.toHaveBeenCalled();
    expect(machineWorkspaceDecisions(noFile, twoWaiting, NOTHING_ON_ICE)).toMatchObject({ decisionsFile: false, openDecisions: null, openRequests: COUNTS });
    expect(machineWorkspaceDecisions(cannotTell, twoWaiting, NOTHING_ON_ICE)).toMatchObject({ decisionsFile: null, openDecisions: null, openRequests: COUNTS, decisionsReason: 'not a local path' });
    expect(machineWorkspaceDecisions(unreadable, twoWaiting, NOTHING_ON_ICE)).toMatchObject({ decisionsFile: true, openDecisions: null, openRequests: COUNTS });
  });

  it('requests that cannot be read make the count unknown, never a count without them', async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const fileRead = await new DecisionsParseCache().read(a.workspacePath);
    expect(overviewAttention(fileRead, unreadableRequests, NOTHING_ON_ICE)).toBeNull();
    expect(machineWorkspaceDecisions(fileRead, unreadableRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: true, openDecisions: null, openRequests: null, decisionsReason: 'its requests could not be read: database is locked',
    });
    // With no file there was no count to lose; the requests are still unknown, never none.
    expect(machineWorkspaceDecisions(noFile, unreadableRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: false, openDecisions: null, openRequests: null,
      decisionsReason: `there is no Decisions file at ${DEFAULT_DECISIONS_FILE}; its requests could not be read: database is locked`,
    });
    expect(machineWorkspaceDecisions(cannotTell, unreadableRequests, NOTHING_ON_ICE)).toEqual({
      decisionsFile: null, openDecisions: null, openRequests: null, decisionsReason: 'not a local path; its requests could not be read: database is locked',
    });
  });

  it("GET /api/machine takes each running workspace's requests from its source, and reads none of a stopped one's", async () => {
    const a = workspace('a', true, decisionsFile([item('main-1')]));
    const b = workspace('b', true, null);
    const off = workspace('off', false, decisionsFile([item('main-1')]));
    const asked: string[] = [];
    const status = await readMachineStatus({
      ...machine([a, b, off], new DecisionsParseCache()),
      requestCounts: (workspacePath) => { asked.push(workspacePath); return { waiting: 3, responding: 1 }; },
    });
    expect(status.workspaces.map((w) => [w.name, w.openDecisions, w.openRequests])).toEqual([
      ['a', 4, { waiting: 3, responding: 1 }], ['b', null, { waiting: 3, responding: 1 }], ['off', null, null],
    ]);
    expect(asked).toEqual([a.workspacePath, b.workspacePath]);
  });
});

/** The other figures of the machine report, stood in for: only the decisions source is real. */
function machine(list: MachineDecisionsWorkspaceSource[], cache: DecisionsParseCache): MachineStatusSources {
  return {
    loadavg: () => [1, 1, 1],
    loadUnavailable: null,
    cpus: () => 8,
    totalmem: () => 1,
    freemem: () => 1,
    availableMemory: async () => ({ bytes: 1, basis: 'stand-in' }),
    availableMemoryBasis: 'stand-in',
    fleet: async () => ({ shellperPids: new Set(), fleetRssKb: 0, byWorkspaceKb: new Map() }),
    workspaces: async () => list.map((w) => ({ ...w, terminals: [] })),
    agentFarmDir: '/af',
    device: async () => '1',
    statfs: async () => ({ free: 1, total: 1 }),
    origin: async () => ({ url: null, reason: 'stand-in' }),
    decisions: (paths) => cache.readMany(paths, paths),
    requestCounts: noRequests,
    onIce: () => new Set(),
    builderOwners: () => new Map(),
    codevVersion: '9.9.9',
    harnesses: () => [],
    machineManager: () => ({ state: 'off', harness: null, reason: null, readinessKnown: true, address: 'manager', since: NOW.toISOString(), terminalId: null }),
  };
}

async function medianOfFive(run: () => Promise<unknown>): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    await run();
    times.push(performance.now() - started);
  }
  return times.sort((x, y) => x - y)[2];
}

describe('Spec 2045 — budget: 50 known and 15 running workspaces', () => {
  it('each warm read answers well under the 2 s poll, spawning no process and making no network call', async () => {
    const items = Array.from({ length: 8 }, (_, i) => item(`main-${i}`, i % 3 === 0 ? '`approve`' : ''));
    const list = Array.from({ length: 50 }, (_, i) => workspace(`ws-${String(i).padStart(2, '0')}`, i < 15, decisionsFile(items, 200)));
    const connect = vi.spyOn(net.Socket.prototype, 'connect');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const cache = new DecisionsParseCache();

    let started = performance.now();
    const decisions = await readMachineDecisions(sources(list, cache)); // cold: every running file read and parsed
    const decisionsColdMs = performance.now() - started;
    expect(decisions.workspaces).toHaveLength(15);
    expect(decisions.workspaces.every((w) => w.open?.items.length === 8)).toBe(true);
    // Cold for the 15 running, as the first `/api/machine` after a Tower restart is; the 35 stopped
    // are listed and not read (Issue #2156).
    started = performance.now();
    const status: MachineStatus = await readMachineStatus(machine(list, new DecisionsParseCache()));
    const machineColdMs = performance.now() - started;
    expect(status.workspaces).toHaveLength(50);
    expect(status.workspaces.filter((w) => w.running).every((w) => w.decisionsFile === true && w.openDecisions === 5)).toBe(true);
    expect(status.workspaces.filter((w) => !w.running).every((w) => w.decisionsFile === null && w.openDecisions === null)).toBe(true);

    const decisionsMs = await medianOfFive(() => readMachineDecisions(sources(list, cache)));
    const machineMs = await medianOfFive(() => readMachineStatus(machine(list, cache)));
    if (process.env.SPEC_2045_TIMINGS) {
      console.info(`Spec 2045 budget: /api/machine/decisions cold ${decisionsColdMs.toFixed(1)} ms, warm ${decisionsMs.toFixed(1)} ms; ` +
        `/api/machine with R12 cold ${machineColdMs.toFixed(1)} ms, warm ${machineMs.toFixed(1)} ms (warm: median of 5)`);
    }
    // A generous ceiling, under the 2 s poll, so a loaded machine does not make it flaky.
    expect(decisionsMs).toBeLessThan(1_000);
    expect(machineMs).toBeLessThan(1_000);

    expect(spawned.calls).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  }, 30_000);
});

describe('Spec 2045 — a decisions source that answers for the wrong number of workspaces', () => {
  it('fails both reads loudly rather than serving a workspace with no answer', async () => {
    const list = [workspace('a', true, null), workspace('b', true, null)];
    const short = async () => [{ hasFile: false, filePath: DEFAULT_DECISIONS_FILE, open: null, reason: null }];
    await expect(readMachineDecisions({ ...sources(list), decisions: short })).rejects.toThrow(
      'the decisions source answered for 1 workspaces, not the 2 asked about',
    );
    await expect(readMachineStatus({ ...machine(list, new DecisionsParseCache()), decisions: short })).rejects.toThrow(
      'the decisions source answered for 1 workspaces, not the 2 asked about',
    );
  });
});
