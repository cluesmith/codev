/**
 * Spec 2296: Tower's comparison of the running workspaces' Attention lists, on a real `global.db` schema,
 * with real Decisions files in a temporary folder, the page's own parse cache and thread reads, an injected
 * clock and an injected list of running workspaces.
 *
 * - A change is recorded once the file has been the same in two reads; a request's change at once.
 * - Nothing is lost while Tower is down, a workspace is stopped, or the comparison is off.
 * - With nothing changed, no file and no config is read and nothing is parsed, also for a file with a
 *   time-only stamp and after midnight.
 * - One workspace that fails leaves the others compared, and is logged once.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineManagerStateName, StuckTerminal } from '@cluesmith/codev-types';
import { recordAnswer, recordQuestion, recordRequest, recordRequestDone, recordRequestReply, recordRequestTracked } from '../db/attention-thread.js';
import { TOLD_CHANGE_RETENTION_MS } from '../db/attention-changes.js';
import { dismiss, enqueue } from '../db/mailbox.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbAttentionChange } from '../db/types.js';
import { ATTENTION_PRUNE_MS, ATTENTION_TICK_MS, AttentionComparer, STUCK_EVERY_TICKS, type AttentionComparerDeps } from '../servers/attention/comparer.js';
import type { WaitingNow } from '../servers/attention/message.js';
import type { UntoldTimes } from '../servers/attention/not-listening.js';
import { AttentionChangesSettingReader, type AttentionChangesSetting } from '../servers/attention/settings.js';
import { CONFIGURED_PATH_MEMO_MS, DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { DecisionsParseCache, type DecisionsParseCacheDeps } from '../servers/decisions/parse-cache.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';

let tmpDir: string;
let db: Database.Database;
let savedEnv: { HOME?: string; USERPROFILE?: string };

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-comparer-')));
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  // Windows reads the home directory from USERPROFILE.
  process.env.HOME = process.env.USERPROFILE = path.join(tmpDir, 'home');
  db = new Database(path.join(tmpDir, 'global.db'));
  db.exec(GLOBAL_SCHEMA);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T18:00:00.000Z')); // 10 am in the files' zone
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  for (const key of ['HOME', 'USERPROFILE'] as const) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const block = (id: string, { title = `Ship ${id}?`, stamp = '2026-12-14 9:45 am PT', word = '' } = {}): string =>
  `### ${id} · ${stamp} · ${title}\n\n- **Context:** it is ready.\n\n**Your word:** \`yes\` / \`no\`\n${word === '' ? '' : `\n${word}\n`}`;
const fileText = (...blocks: string[]): string => `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${blocks.join('\n')}\n\n## Ruled\n`;

function workspace(name: string, ...blocks: string[]): string {
  const root = path.join(tmpDir, name);
  fs.mkdirSync(path.dirname(decisionsFile(root)), { recursive: true });
  write(root, ...blocks);
  return root;
}
const decisionsFile = (root: string): string => path.join(root, DEFAULT_DECISIONS_FILE);
const write = (root: string, ...blocks: string[]): void => fs.writeFileSync(decisionsFile(root), fileText(...blocks));
/** A file time no write in these tests is stamped with, in seconds: the start of 2026. */
const DISTINCT_MTIME_S = Date.UTC(2026, 0, 1) / 1000;

/** A Tower whose parts the test steers. `tick` runs one comparison, an interval after the last. */
function tower(...running: string[]) {
  const disk = {
    stat: vi.fn((p: string) => fsp.stat(p, { bigint: true })),
    readFile: vi.fn((p: string) => fsp.readFile(p)),
    parse: vi.fn((text: string, displayPath: string) => toDecisionsDocument(parseDecisions(text), displayPath)),
  } satisfies DecisionsParseCacheDeps;
  const cache = new DecisionsParseCache(disk);
  const state = {
    running,
    manager: 'running' as MachineManagerStateName | null,
    setting: { on: true } as AttentionChangesSetting,
    logs: [] as string[],
    /** Each workspace's stuck terminals, as #2294 judges them. */
    stuck: {} as Record<string, StuckTerminal[]>,
  };
  const teller = {
    tell: vi.fn(async (_waitingNow: () => WaitingNow) => {}),
    untoldSince: vi.fn((): number | null => null),
    trackedUntoldSince: vi.fn((): number | null => null),
    withdraw: vi.fn(),
    stop: vi.fn(),
  };
  const notListening = { look: vi.fn(async (_untold: UntoldTimes) => {}) };
  const deps: AttentionComparerDeps = {
    db: () => db,
    now: () => Date.now(),
    running: () => state.running,
    decisions: (paths) => cache.readMany(paths, paths, { anyDay: true }),
    threads: (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => path.basename(workspacePath) }),
    stuck: vi.fn(async (paths: readonly string[]) => paths.map((workspacePath) => state.stuck[workspacePath] ?? [])),
    managerState: () => state.manager,
    setting: () => state.setting,
    teller,
    notListening,
    log: (level, message) => void state.logs.push(`${level} ${message}`),
  };
  const comparer = new AttentionComparer(deps);
  const tick = async (times = 1): Promise<void> => {
    for (let i = 0; i < times; i++) {
      vi.setSystemTime(Date.now() + ATTENTION_TICK_MS);
      await comparer.tick();
    }
  };
  return { state, deps, disk, cache, comparer, teller, notListening, tick };
}

const changes = (): DbAttentionChange[] => db.prepare('SELECT * FROM attention_changes ORDER BY id').all() as DbAttentionChange[];
/** The changes recorded since `told` last asked, as workspace, item, what and detail. */
function teller() {
  let last = 0;
  return () => {
    const rows = changes().filter((row) => row.id > last);
    last = rows.at(-1)?.id ?? last;
    return rows.map((row) => [path.basename(row.workspace_path), row.item_id, row.what, ...(row.detail === null ? [] : [row.detail])]);
  };
}
const first = (open: number, waiting: number) => ['', 'first', JSON.stringify({ open, waiting })];

describe('Spec 2296 — what a comparison records', () => {
  it('a first line for each workspace, then each change, with when it was found and the title', async () => {
    const shop = workspace('shop', block('main-1'), block('main-2'));
    const books = workspace('books');
    const told = teller();
    const t = tower(shop, books);
    await t.tick();
    expect(told()).toEqual([]);
    await t.tick();
    expect(told()).toEqual([['shop', ...first(2, 2)]]); // nothing is open in books, so nothing is told

    write(books, block('main-7', { title: 'Which cover to print' }));
    await t.tick();
    expect(told()).toEqual([]); // read once
    await t.tick();
    expect(told()).toEqual([['books', 'main-7', 'filed']]);
    expect(changes().at(-1)).toMatchObject({ at: Date.now(), workspace_path: books, kind: 'item', item_kind: 'decision', title: 'Which cover to print', message_id: null, told_at: null });
    await t.tick(3);
    expect(told()).toEqual([]);
    expect(t.state.logs).toEqual([]);
  });

  it('a word typed into the file by hand, and an item closed', async () => {
    const shop = workspace('shop', block('main-1'), block('main-2'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    write(shop, block('main-1', { word: '`yes`' }), block('main-2'));
    await t.tick(2);
    expect(told()).toEqual([['shop', 'main-1', 'ruled', 'yes']]);
    write(shop, block('main-2'));
    await t.tick(2);
    expect(told()).toEqual([['shop', 'main-1', 'closed']]);
  });

  it("questions, answers and requests in Tower's records, at the next tick", async () => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    const save = () => {};
    recordQuestion(db, { workspacePath: shop, itemId: 'main-1', to: 'main', text: 'Why?', requestId: 'p1' }, save);
    const sent = recordRequest(db, { workspacePath: shop, to: 'main', text: 'Look into the nightly failure', requestId: 'p2' }, save);
    if (!sent.recorded) throw new Error('unreachable');
    await t.tick();
    expect(told()).toEqual([['shop', 'main-1', 'asked'], ['shop', sent.id, 'sent']]);
    recordAnswer(db, { workspacePath: shop, itemId: 'main-1', number: 1, from: 'main', text: 'Because.' });
    recordAnswer(db, { workspacePath: shop, itemId: sent.id, number: 1, from: 'main', text: 'A full disk.' });
    await t.tick();
    expect(told()).toEqual([['shop', 'main-1', 'answered', 'main'], ['shop', sent.id, 'answered', 'main']]);
    recordRequestReply(db, { workspacePath: shop, itemId: sent.id, to: 'main', text: 'Thanks.', requestId: 'p3' }, save);
    await t.tick();
    expect(told()).toEqual([['shop', sent.id, 'replied']]);
    recordRequestDone(db, shop, sent.id);
    await t.tick();
    expect(told()).toEqual([['shop', sent.id, 'ended']]);
    expect(changes().at(-1)!.title).toBe('Look into the nightly failure');
  });

  it('a request the person tracks: told as tracked, compared while set aside, in no count, and its end says so (Spec 2299)', async () => {
    const shop = workspace('shop');
    const told = teller();
    const t = tower(shop);
    const save = () => {};
    const sent = recordRequest(db, { workspacePath: shop, to: 'main', text: 'Look into the nightly failure', requestId: 'p1' }, save);
    if (!sent.recorded) throw new Error('unreachable');
    recordAnswer(db, { workspacePath: shop, itemId: sent.id, number: 1, from: 'main', text: 'A full disk.' });
    await t.tick(2);
    told();
    expect(recordRequestTracked(db, { workspacePath: shop, id: sent.id }, save, Date.now())).toBe('recorded');
    await t.tick();
    expect(told()).toEqual([['shop', sent.id, 'tracked']]);
    expect(t.teller.tell.mock.calls.at(-1)![0]()).toEqual({ count: 0, unreadable: [] });
    recordRequestReply(db, { workspacePath: shop, itemId: sent.id, to: 'main', text: 'And the cause?', requestId: 'p2' }, save);
    await t.tick();
    expect(told()).toEqual([['shop', sent.id, 'replied']]);
    recordRequestDone(db, shop, sent.id);
    await t.tick();
    expect(told()).toEqual([['shop', sent.id, 'ended', 'tracked']]);
  });

  it('a file caught half-written tells nothing; one saved again and again is told once the saving pauses', async () => {
    const shop = workspace('shop', block('main-1'), block('main-2'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    const whole = fs.readFileSync(decisionsFile(shop), 'utf8');
    fs.writeFileSync(decisionsFile(shop), whole.slice(0, whole.indexOf('### main-2')));
    await t.tick();
    fs.writeFileSync(decisionsFile(shop), whole);
    await t.tick(3);
    expect(told()).toEqual([]);

    // 'One?' and 'Two?' are the same size, and back-to-back writes often share an mtimeNs where the
    // file system's clock is coarse; the parse cache, keyed by mtimeNs, size and inode, then serves the
    // previous read (a miss its header accepts). Each write is given its own mtime, so the cache sees
    // every save and the case tests the settling, not the clock.
    for (const [i, title] of ['One?', 'Two?', 'Three?'].entries()) {
      write(shop, block('main-1', { title }), block('main-2'));
      fs.utimesSync(decisionsFile(shop), DISTINCT_MTIME_S + i, DISTINCT_MTIME_S + i);
      await t.tick();
      expect(told()).toEqual([]);
    }
    await t.tick();
    expect(told()).toEqual([['shop', 'main-1', 'edited']]);
    expect(changes().at(-1)!.title).toBe('Three?');
  });

  it('a file that cannot be read, and readable again: one line each, with what changed meanwhile', async () => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    const real = t.disk.readFile.getMockImplementation()!;
    t.disk.readFile.mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    write(shop, block('main-1'), block('main-2'));
    await t.tick(4);
    expect(told()).toEqual([['shop', '', 'unreadable', `${DEFAULT_DECISIONS_FILE} could not be read: EACCES: permission denied`]]);
    t.disk.readFile.mockImplementation(real);
    await t.tick(2);
    expect(told()).toEqual([['shop', '', 'readable'], ['shop', 'main-2', 'filed']]);
  });

  it('a workspace that stops and runs again with nothing changed tells nothing, and what changed meanwhile is told', async () => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    t.state.running = [];
    await t.tick(3);
    const statsWhileStopped = t.disk.stat.mock.calls.length;
    await t.tick();
    expect(t.disk.stat).toHaveBeenCalledTimes(statsWhileStopped);
    t.state.running = [shop];
    await t.tick(3);
    expect(told()).toEqual([]);

    t.state.running = [];
    write(shop, block('main-1'), block('main-2'));
    await t.tick(2);
    expect(told()).toEqual([]);
    t.state.running = [shop];
    await t.tick(2);
    expect(told()).toEqual([['shop', 'main-2', 'filed']]);
  });

  it('changes made while Tower was down are told once by the next one', async () => {
    const shop = workspace('shop', block('main-1'), block('main-2'));
    const told = teller();
    const before = tower(shop);
    await before.tick(2);
    told();
    before.comparer.stop();
    write(shop, block('main-2', { word: 'no' }), block('main-3'));
    const after = tower(shop);
    await after.tick(4);
    expect(told()).toEqual([['shop', 'main-2', 'ruled', 'no'], ['shop', 'main-3', 'filed'], ['shop', 'main-1', 'closed']]);
  });
});

/** Spec 2294's record of a stuck builder, stuck since `since` (epoch ms). */
const stuckBuilder = (agent: string, since: number, over: Partial<StuckTerminal> = {}): StuckTerminal => ({
  id: `stuck.builder.${agent}`, kind: 'builder', agent, cause: 'screen', since: new Date(since).toISOString(),
  why: "At a dialog that needs a person's choice.", action: 'Open it and choose.', heldMessages: 0, tabId: agent,
  terminalId: `t-${agent}`, harness: 'claude', ...over,
});

describe('Spec 2296 — Stuck items (Spec 2294)', () => {
  it('read at the first tick and every third after it, for the workspaces compared: appeared, then cleared', async () => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    const since = Date.now();
    t.state.stuck[shop] = [stuckBuilder('spir-44', since)];
    await t.tick();
    expect(t.deps.stuck).toHaveBeenCalledWith([shop]);
    expect(told()).toEqual([['shop', 'stuck.builder.spir-44', 'appeared', JSON.stringify({ since, why: "At a dialog that needs a person's choice." })]]);
    expect(changes().at(-1)).toMatchObject({ kind: 'stuck', title: 'builder spir-44' });
    t.state.stuck[shop] = [];
    await t.tick(STUCK_EVERY_TICKS - 1);
    expect(t.deps.stuck).toHaveBeenCalledTimes(1);
    expect(told()).toEqual([['shop', ...first(1, 1)]]);
    await t.tick();
    expect(t.deps.stuck).toHaveBeenCalledTimes(2);
    expect(told()).toEqual([['shop', 'stuck.builder.spir-44', 'cleared', JSON.stringify({ since })]]);
  });

  it('in a workspace already compared, each told by itself; a stopped workspace is not read, and its Stuck rows wait for it', async () => {
    const shop = workspace('shop', block('main-1'));
    const books = workspace('books');
    const told = teller();
    const t = tower(shop, books);
    await t.tick(STUCK_EVERY_TICKS);
    told();
    const since = Date.now();
    t.state.stuck[shop] = [stuckBuilder('spir-44', since), stuckBuilder('spir-45', since)];
    t.state.stuck[books] = [stuckBuilder('spir-46', since)];
    t.state.running = [shop];
    await t.tick();
    expect(t.deps.stuck).toHaveBeenLastCalledWith([shop]);
    expect(told().map((row) => row.slice(0, 3))).toEqual([['shop', 'stuck.builder.spir-44', 'appeared'], ['shop', 'stuck.builder.spir-45', 'appeared']]);
    t.state.running = [shop, books];
    await t.tick(STUCK_EVERY_TICKS);
    expect(told().map((row) => row.slice(0, 3))).toEqual([['books', 'stuck.builder.spir-46', 'appeared']]);
  });

  it('a read that fails is logged once, and the lists are still compared and told', async () => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    vi.mocked(t.deps.stuck).mockRejectedValue(new Error('no terminals'));
    await t.tick(STUCK_EVERY_TICKS + 1);
    expect(told()).toEqual([['shop', ...first(1, 1)]]);
    expect(t.teller.tell).toHaveBeenCalledTimes(STUCK_EVERY_TICKS + 1);
    expect(t.state.logs).toEqual(['ERROR [attention] the Stuck items could not be read: no terminals']);
  });
});

describe('Spec 2296 — when it compares', () => {
  it.each([
    ['attentionChanges is false', (t: ReturnType<typeof tower>) => { t.state.setting = { on: false }; }, (t: ReturnType<typeof tower>) => { t.state.setting = { on: true }; }],
    ['the Machine Manager is off', (t: ReturnType<typeof tower>) => { t.state.manager = 'off'; }, (t: ReturnType<typeof tower>) => { t.state.manager = 'running'; }],
    ['this Tower has no Machine Manager', (t: ReturnType<typeof tower>) => { t.state.manager = null; }, (t: ReturnType<typeof tower>) => { t.state.manager = 'starting'; }],
  ])('not while %s: no file is looked at, and the first comparison after it tells what differs', async (_when, off, on) => {
    const shop = workspace('shop', block('main-1'));
    const told = teller();
    const t = tower(shop);
    await t.tick(2);
    told();
    off(t);
    const looked = t.disk.stat.mock.calls.length;
    write(shop, block('main-1'), block('main-2'));
    await t.tick(3);
    expect(told()).toEqual([]);
    expect(t.disk.stat).toHaveBeenCalledTimes(looked);
    on(t);
    await t.tick(2);
    expect(told()).toEqual([['shop', 'main-2', 'filed']]);
  });

  it.each(['starting', 'running', 'not-ready', 'not-signed-in', 'stopped', 'failed'] as const)(
    'while the Machine Manager is %s, whatever machineManager.enabled says',
    async (state) => {
      const told = teller();
      const t = tower(workspace('shop', block('main-1')));
      t.state.manager = state;
      await t.tick(2);
      expect(told()).toEqual([['shop', ...first(1, 1)]]);
    },
  );

  it('a machine config that cannot be read pauses it, named once, and once more after it was read again', async () => {
    const t = tower(workspace('shop', block('main-1')));
    const broken = { error: 'machineManager.attentionChanges in ~/.codev/config.json must be true or false, got "no"' };
    t.state.setting = broken;
    await t.tick(3);
    const line = `WARN [attention] changes are not being compared, since the machine config cannot be read: ${broken.error}`;
    expect(t.state.logs).toEqual([line]);
    expect(changes()).toEqual([]);
    t.state.setting = { on: true };
    await t.tick(2);
    expect(changes()).toHaveLength(1);
    t.state.setting = broken;
    await t.tick(2);
    expect(t.state.logs).toEqual([line, line]);
  });

  it('one that fails leaves the others compared, and is logged once for each different reason', async () => {
    const bad = workspace('bad', block('main-1'));
    const good = workspace('good', block('main-1'));
    const told = teller();
    const t = tower(bad, good);
    const threads = t.deps.threads;
    let reason = 'the records are locked';
    t.deps.threads = (workspacePath) => {
      if (workspacePath === bad) throw new Error(reason);
      return threads(workspacePath);
    };
    await t.tick(3);
    expect(told()).toEqual([['good', ...first(1, 1)]]);
    reason = 'another reason';
    await t.tick(2);
    // Its Stuck items, read on the first tick and the fourth, fail with it.
    expect(t.state.logs).toEqual([
      `ERROR [attention] the Attention list of ${bad} could not be compared: the records are locked`,
      `ERROR [attention] the Stuck items of ${bad} could not be compared: the records are locked`,
      `ERROR [attention] the Attention list of ${bad} could not be compared: another reason`,
      `ERROR [attention] the Stuck items of ${bad} could not be compared: another reason`,
    ]);
    t.deps.threads = threads;
    await t.tick();
    expect(told()).toEqual([['bad', ...first(1, 1)]]);
  });

  it('a tick that fails whole is logged once, and the next one runs', async () => {
    const t = tower(workspace('shop', block('main-1')));
    const running = t.deps.running;
    t.deps.running = () => { throw new Error('no terminals'); };
    await t.tick(2);
    expect(t.state.logs).toEqual(['ERROR [attention] the Attention lists could not be compared, or their changes told: no terminals']);
    t.deps.running = running;
    await t.tick(2);
    expect(changes()).toHaveLength(1);
  });

  it('two ticks never run at once, and one under way when it stops, or when its workspace is removed, writes nothing', async () => {
    const shop = workspace('shop', block('main-1'));
    const t = tower(shop);
    await t.tick();
    const decisions = t.deps.decisions;
    let release = (): void => {};
    let reads = 0;
    t.deps.decisions = async (paths) => {
      reads += 1;
      await new Promise<void>((resolve) => { release = resolve; });
      return decisions(paths);
    };
    const held = t.comparer.tick();
    await t.comparer.tick();
    expect(reads).toBe(1);
    t.state.running = [];
    release();
    await held;
    expect(changes()).toEqual([]);

    t.state.running = [shop];
    const another = t.comparer.tick();
    t.comparer.stop();
    release();
    await another;
    expect(changes()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM attention_seen').get()).toEqual({ n: 0 });
    await t.comparer.tick();
    expect(reads).toBe(2);
  });

  it('the timer runs every interval and does not hold the process open', () => {
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    try {
      const { comparer } = tower();
      comparer.start();
      comparer.start();
      expect(set).toHaveBeenCalledTimes(1);
      expect(set).toHaveBeenCalledWith(expect.any(Function), 5_000);
      const timer = set.mock.results[0].value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
      comparer.stop();
      expect(clear).toHaveBeenCalledWith(timer);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });
});

describe('Spec 2296 — what a comparison with nothing changed costs', () => {
  it.each([
    ['dated stamps', '2026-12-14 9:45 am PT'],
    ['a time-only stamp', '9:45 am'],
  ])('a look at each file and no read, no parse and no write, for a file with %s, through midnight', async (_kind, stamp) => {
    const shop = workspace('shop', block('main-1', { stamp }));
    const books = workspace('books', block('main-1', { stamp }));
    const t = tower(shop, books);
    const told = teller();
    await t.tick(2);
    told();
    const counts = () => [t.disk.readFile.mock.calls.length, t.disk.parse.mock.calls.length];
    expect(counts()).toEqual([2, 2]);
    const writes = db.prepare('SELECT total_changes() AS n');
    const written = writes.get();

    const looked = t.disk.stat.mock.calls.length;
    await t.tick(5);
    vi.setSystemTime(new Date('2026-12-15T18:00:00.000Z')); // the next day
    await t.tick(5);
    expect(counts()).toEqual([2, 2]);
    expect(t.disk.stat).toHaveBeenCalledTimes(looked + 20);
    expect(writes.get()).toEqual(written);
    expect(told()).toEqual([]);
  });

  it("a page's read between two ticks, which parses a file with a time-only stamp again, tells nothing", async () => {
    const shop = workspace('shop', block('main-1', { stamp: '9:45 am' }));
    const t = tower(shop);
    const told = teller();
    await t.tick(2);
    told();
    vi.setSystemTime(new Date('2026-12-15T18:00:00.000Z'));
    await t.cache.readMany([shop], [shop]);
    await t.tick(2);
    expect(told()).toEqual([]);
    expect(t.disk.parse).toHaveBeenCalledTimes(2);
  });

  it("an unchanged workspace config is not read again, however long it runs", async () => {
    const shop = workspace('shop', block('main-1'));
    const config = path.join(shop, '.codev', 'config.json');
    fs.mkdirSync(path.dirname(config));
    const writeConfig = (file: string, seconds: number): void => {
      fs.writeFileSync(config, JSON.stringify({ dashboard: { decisionsFile: file } }));
      fs.utimesSync(config, seconds, seconds);
    };
    fs.writeFileSync(path.join(shop, 'a.md'), fileText(block('main-1')));
    fs.writeFileSync(path.join(shop, 'b.md'), fileText(block('main-1'), block('main-2')));
    writeConfig('a.md', 1_000_000);
    const t = tower(shop);
    const told = teller();
    await t.tick(2);
    told();
    // Another file named under the same date and size shows whether the config was read: it was not.
    writeConfig('b.md', 1_000_000);
    vi.setSystemTime(Date.now() + 10 * CONFIGURED_PATH_MEMO_MS);
    await t.tick(4);
    expect(told()).toEqual([]);
    writeConfig('b.md', 1_000_001);
    await t.tick(3);
    expect(told()).toEqual([['shop', 'main-2', 'filed']]);
  });

  it('the machine config is read again only when a file of it changes', () => {
    let stamp = 's1';
    const load = vi.fn(() => true);
    const reader = new AttentionChangesSettingReader({ stamp: () => stamp, load });
    expect([reader.read(), reader.read(), reader.read()]).toEqual([{ on: true }, { on: true }, { on: true }]);
    expect(load).toHaveBeenCalledTimes(1);

    // An error is kept too: a broken file is not read again until it changes.
    stamp = 's2';
    load.mockImplementation(() => { throw new Error('broken'); });
    expect([reader.read(), reader.read()]).toEqual([{ error: 'broken' }, { error: 'broken' }]);
    expect(load).toHaveBeenCalledTimes(2);
    stamp = 's3';
    load.mockReturnValue(false);
    expect(reader.read()).toEqual({ on: false });
  });

  it('reads machineManager.attentionChanges from the real machine config, on by default', () => {
    const config = path.join(process.env.HOME!, '.codev', 'config.json');
    const reader = new AttentionChangesSettingReader();
    expect(reader.read()).toEqual({ on: true });
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ machineManager: { attentionChanges: false } }));
    expect(reader.read()).toEqual({ on: false });
    fs.writeFileSync(config, JSON.stringify({ machineManager: { attentionChanges: true, enabled: false } }));
    expect(reader.read()).toEqual({ on: true });
    fs.writeFileSync(config, JSON.stringify({ machineManager: { attentionChanges: 1 } }));
    expect(reader.read()).toEqual({ error: 'machineManager.attentionChanges in ~/.codev/config.json must be true or false, got 1' });
    fs.rmSync(config);
    expect(reader.read()).toEqual({ on: true });
  });
});

describe('Spec 2296 — how long a change is kept', () => {
  it('a told one goes after 30 days, checked once an hour; an untold one stays', async () => {
    const t = tower();
    const now = Date.now();
    const insert = db.prepare("INSERT INTO attention_changes (at, workspace_path, kind, item_id, what, title, told_at) VALUES (1, '/w', 'item', ?, 'filed', 't', ?)");
    insert.run('old', now - TOLD_CHANGE_RETENTION_MS);
    insert.run('recent', now - TOLD_CHANGE_RETENTION_MS + ATTENTION_PRUNE_MS / 2);
    insert.run('untold', null);
    const left = () => changes().map((row) => row.item_id);
    await t.tick();
    expect(left()).toEqual(['recent', 'untold']);
    vi.setSystemTime(now + ATTENTION_PRUNE_MS / 2);
    await t.comparer.tick();
    expect(left()).toEqual(['recent', 'untold']);
    vi.setSystemTime(now + 2 * ATTENTION_PRUNE_MS);
    await t.comparer.tick();
    expect(left()).toEqual(['untold']);
  });
});

describe('Spec 2296 — when the Machine Manager is told', () => {
  it('after each comparison, with what waits on the person: items with no word, answered requests, and files left out', async () => {
    const shop = workspace('shop', block('main-1'), block('main-2', { word: '`yes`' }));
    const books = workspace('books', block('main-7'));
    const maps = workspace('maps');
    fs.rmSync(decisionsFile(maps));
    const sent = recordRequest(db, { workspacePath: books, to: 'main', text: 'Look into it', requestId: 'p1' }, () => {});
    if (!sent.recorded) throw new Error('unreachable');
    const t = tower(shop, books, maps);
    await t.tick();
    expect(t.teller.tell).toHaveBeenCalledTimes(1);
    expect(t.teller.tell.mock.calls[0][0]()).toEqual({ count: 2, unreadable: [] }); // main-1 and main-7
    recordAnswer(db, { workspacePath: books, itemId: sent.id, number: 1, from: 'main', text: 'Done so.' });
    expect(t.teller.tell.mock.calls[0][0]()).toEqual({ count: 3, unreadable: [] });

    t.disk.readFile.mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }));
    write(shop, block('main-1'), block('main-2'), block('main-3'));
    await t.tick();
    expect(t.teller.tell.mock.calls[1][0]()).toEqual({ count: 2, unreadable: [shop] });
    expect(t.teller.withdraw).not.toHaveBeenCalled();
  });

  it('a request whose message was dismissed waits on the person in the count and in its row, and is told as no change (Issue #2295)', async () => {
    const books = workspace('books');
    let messageId = '';
    const sent = recordRequest(db, { workspacePath: books, to: 'main', text: 'Look into it', requestId: 'p1' }, (_id, message) => {
      messageId = message;
      enqueue(db, { id: message, workspacePath: books, toAgent: 'main', body: 'b', formattedMessage: 'f', fromAgent: 'decisions-tab', fromWorkspace: books });
    });
    if (!sent.recorded) throw new Error('unreachable');
    const t = tower(books);
    const row = () => JSON.parse((db.prepare('SELECT state FROM attention_seen WHERE item_id = ?').get(sent.id) as { state: string }).state);
    await t.tick(2);
    expect(t.teller.tell.mock.calls[1][0]().count).toBe(0);
    expect(row().waits).toBe(false);
    const before = changes().length;
    dismiss(db, messageId);
    await t.tick();
    expect(t.teller.tell.mock.calls[2][0]().count).toBe(1);
    expect(row().waits).toBe(true);
    expect(changes()).toHaveLength(before);
  });

  it('off in the config, the Machine Manager off, or none: what is held is withdrawn, and nothing told', async () => {
    const t = tower(workspace('shop'));
    t.state.setting = { on: false };
    await t.tick();
    t.state.setting = { on: true };
    t.state.manager = 'off';
    await t.tick();
    t.state.manager = null;
    await t.tick();
    expect(t.teller.withdraw).toHaveBeenCalledTimes(3);
    expect(t.teller.tell).not.toHaveBeenCalled();
    t.state.manager = 'stopped'; // not off: it is told once it starts
    await t.tick();
    expect(t.teller.tell).toHaveBeenCalledTimes(1);
  });

  it('then it looks whether the Machine Manager is listening, by what is still untold; never while that is off', async () => {
    const t = tower(workspace('shop'));
    t.teller.untoldSince.mockReturnValue(42);
    t.teller.tell.mockImplementation(async () => void expect(t.teller.untoldSince).not.toHaveBeenCalled());
    await t.tick();
    expect(t.notListening.look.mock.calls).toEqual([[{ since: 42, trackedSince: expect.any(Function) }]]);
    t.teller.trackedUntoldSince.mockReturnValue(41);
    expect(t.notListening.look.mock.calls[0][0].trackedSince()).toBe(41);
    t.state.manager = 'off';
    await t.tick();
    t.state.manager = 'stopped';
    t.state.setting = { on: false };
    await t.tick();
    t.state.setting = { error: 'not JSON' };
    await t.tick();
    expect(t.notListening.look).toHaveBeenCalledTimes(1);
    expect(t.state.logs).toEqual([expect.stringContaining('not JSON')]);
  });

  it('a config that cannot be read is neither on nor off: a held message stays', async () => {
    const t = tower(workspace('shop'));
    t.state.setting = { error: 'not JSON' };
    await t.tick(2);
    expect(t.teller.withdraw).not.toHaveBeenCalled();
    expect(t.teller.tell).not.toHaveBeenCalled();
  });

  it('stopping stops the teller, also while the files are read; a failure to tell is logged once and ends nothing', async () => {
    const t = tower(workspace('shop'));
    t.teller.tell.mockRejectedValue(new Error('database is locked'));
    await t.tick(2);
    expect(t.state.logs).toEqual(['ERROR [attention] the changes could not be told to the Machine Manager: database is locked']);
    // What it leaves untold is still looked at, so the person hears that the Machine Manager is not being told.
    expect(t.notListening.look).toHaveBeenCalledTimes(2);
    t.teller.tell.mockClear();
    const under = t.tick();
    t.comparer.stop();
    await under;
    expect(t.teller.stop).toHaveBeenCalledTimes(1);
    expect(t.teller.tell).not.toHaveBeenCalled();
  });
});
