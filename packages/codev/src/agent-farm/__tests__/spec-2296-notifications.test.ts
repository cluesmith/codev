/**
 * Spec 2296: Tower's notifications to the person: the limit, which browser is given one and how often, what
 * still waits, and what became of each. The tables are the real ones, on a real `global.db` schema in a
 * temporary folder; the clock, the running workspaces and their Decisions files are the test's.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineManagerStateName, NotificationTakeRequest, NotificationTakeResponse, StuckTerminal } from '@cluesmith/codev-types';
import { recordAnswer, recordRequest, recordRequestDone, recordRequestTracked } from '../db/attention-thread.js';
import { NOTIFICATION_RETENTION_MS, NOTIFICATION_TAKE_MS, NOTIFICATION_WAIT_MS, recordNotification } from '../db/notifications.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbNotification, DbNotificationShow, DbNotificationTarget } from '../db/types.js';
import type { AttentionChangesSetting } from '../servers/attention/settings.js';
import type { DecisionsFileRead } from '../servers/decisions/parse-cache.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import { recordedRequests } from '../servers/decisions/thread.js';
import { NOTIFICATION_OFFER_AGAIN_MS, NOTIFICATION_PRUNE_MS, NOTIFY_WAIT_MS, NotificationService, type NotificationServiceDeps, type NotifyInput } from '../servers/notifications.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SHOP = '/w/shop';
const BOOKS = '/w/books';
const LAPTOP = 'laptop-0001';
const DESKTOP = 'desktop-0001';

let tmpDir: string;
let db: Database.Database;
const services: NotificationService[] = [];

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-notifications-')));
  db = openDb();
  db.exec(GLOBAL_SCHEMA);
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T18:00:00.000Z'));
});
afterEach(() => {
  for (const service of services.splice(0)) service.stop();
  vi.useRealTimers();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/**
 * WAL, as Tower opens `global.db` (`db/index.ts`). Each notification is its own commit, and two limit tests
 * make 90 to 100 of them. In SQLite's default rollback-journal mode every commit creates, flushes and deletes
 * a journal file; on Windows runners those two tests took 12 to 55 s against vitest's 30 s limit (runs of
 * 16 December 2026, one of them over it). In WAL mode a commit appends to one file that stays open: on
 * macOS the two went from about 83 ms to 14 ms each.
 */
const openDb = (): Database.Database => {
  const opened = new Database(path.join(tmpDir, 'global.db'));
  opened.pragma('journal_mode = WAL');
  return opened;
};
const later = (ms: number): void => void vi.setSystemTime(Date.now() + ms);

const fileWith = (...ids: string[]): DecisionsFileRead => {
  const blocks = ids.map((id) => `### ${id} · 2026-12-14 9:45 am PT · Ship ${id}?\n\n- **Context:** it is ready.\n\n**Your word:** \`yes\` / \`no\`\n`);
  const { ruledMarkdown: _ruled, ...open } = toDecisionsDocument(parseDecisions(`# Decisions\n\n_Zone: PT_\n\n## Open\n\n${blocks.join('\n')}\n\n## Ruled\n`), 'decisions.md');
  return { hasFile: true, filePath: 'decisions.md', open, reason: null };
};
const UNREADABLE: DecisionsFileRead = { hasFile: true, filePath: 'decisions.md', open: null, reason: 'EACCES' };
const NO_FILE: DecisionsFileRead = { hasFile: false, filePath: 'decisions.md', open: null, reason: null };

/** A Tower whose parts the test steers. */
function tower(files: Record<string, DecisionsFileRead> = {}, over: Partial<NotificationServiceDeps> = {}) {
  const state = {
    files,
    stopped: new Set<string>(),
    manager: 'running' as MachineManagerStateName | null,
    setting: { on: true } as AttentionChangesSetting,
    events: [] as Array<{ type: string; title: string; body: string }>,
    logs: [] as string[],
    read: [] as string[][],
    /** Each workspace's stuck terminals, as #2294 judges them. */
    stuck: {} as Record<string, StuckTerminal[]>,
  };
  const service = new NotificationService({
    db: () => db,
    now: () => Date.now(),
    running: () => Object.keys(state.files).filter((workspacePath) => !state.stopped.has(workspacePath)),
    decisions: async (paths) => {
      state.read.push([...paths]);
      return paths.map((workspacePath) => state.files[workspacePath]);
    },
    threads: (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => path.posix.basename(workspacePath) }),
    names: () => (workspacePath) => path.posix.basename(workspacePath),
    stuck: async (paths) => paths.map((workspacePath) => state.stuck[workspacePath] ?? []),
    managerState: () => state.manager,
    setting: () => state.setting,
    announce: (event) => void state.events.push(event),
    log: (level, message) => void state.logs.push(`${level} ${message}`),
    ...over,
  });
  services.push(service);

  const record = (input: Partial<NotifyInput> = { text: 'Look' }) => service.record({ from: 'manager', ...input });
  /** Record one that must be accepted; its id. */
  const sent = async (input?: Partial<NotifyInput>): Promise<string> => {
    const result = await record(input);
    if (!result.ok) throw new Error(result.message);
    return result.id;
  };
  const take = (browser = LAPTOP, as: NotificationTakeRequest['as'] = 'browser-tab') => service.take({ browser, name: `Chrome, ${browser}`, as });
  /** What a browser is given, as texts. */
  const given = async (...args: Parameters<typeof take>): Promise<string[]> => texts(await take(...args));
  const on = (...browsers: string[]): void => browsers.forEach((browser) => service.setTarget(browser, { on: true, name: `Chrome, ${browser}` }));
  const report = (id: string, what: 'shown' | 'failed' | 'pressed' | 'closed', browser = LAPTOP, reason?: string): boolean => service.report(id, { browser, state: what, reason });
  return { service, state, record, sent, take, given, on, report };
}

/** Spec 2294's record of a stuck builder. */
const stuckBuilder = (agent: string): StuckTerminal => ({
  id: `stuck.builder.${agent}`, kind: 'builder', agent, cause: 'screen', since: new Date().toISOString(),
  why: "At a dialog that needs a person's choice.", action: 'Open it and choose.', heldMessages: 0, tabId: agent,
  terminalId: `t-${agent}`, harness: 'claude',
});

const texts = (taken: NotificationTakeResponse | null): string[] => {
  if (taken === null) throw new Error('refused: this browser is not on');
  return taken.notifications.map((notification) => notification.text);
};
const rows = (): DbNotification[] => db.prepare('SELECT * FROM notifications ORDER BY at, rowid').all() as DbNotification[];
const shows = (): DbNotificationShow[] => db.prepare('SELECT * FROM notification_shows ORDER BY rowid').all() as DbNotificationShow[];
const targets = (): DbNotificationTarget[] => db.prepare('SELECT * FROM notification_targets ORDER BY rowid').all() as DbNotificationTarget[];
const askMain = (words: string): string => {
  const request = recordRequest(db, { workspacePath: SHOP, to: 'main', text: words, requestId: `press-${words}` }, () => {}, { now: Date.now() });
  if (!request.recorded) throw new Error('not recorded');
  return request.id;
};

describe('Spec 2296 — the limit', () => {
  it('the 11th in 10 minutes is refused, whoever sent them, and goes once the first is 10 minutes old', async () => {
    const t = tower();
    const start = Date.now();
    for (let i = 0; i < 10; i++) {
      await t.sent({ text: `n${i}`, from: (['manager', 'person', 'tower'] as const)[i % 3] });
      later(MINUTE / 2);
    }
    const refused = await t.record();
    expect(refused).toEqual({
      ok: false, code: 'rate-limited', retryAt: start + 10 * MINUTE,
      message: 'At most 10 notifications in 10 minutes may be sent, and that many were. The next may be sent in 5 minutes. Several changes fit in one notification.',
    });
    vi.setSystemTime(start + 10 * MINUTE - 1);
    expect(await t.record()).toMatchObject({ ok: false, code: 'rate-limited' });
    // A refused one is not recorded, so it does not count, and no page is told.
    expect(rows()).toHaveLength(10);
    expect(t.state.events).toHaveLength(10);
    vi.setSystemTime(start + 10 * MINUTE);
    expect(await t.record()).toMatchObject({ ok: true });
  });

  it('the 101st in 24 hours is refused, until the first is 24 hours old', async () => {
    const t = tower();
    const start = Date.now();
    for (let i = 0; i < 100; i++) {
      await t.sent();
      later(11 * MINUTE);
    }
    expect(await t.record()).toMatchObject({ ok: false, code: 'rate-limited', retryAt: start + DAY, message: expect.stringContaining('At most 100 notifications in 24 hours may be sent') });
    expect((await t.service.status()).remaining).toEqual({ tenMinutes: 10, day: 0 });
    vi.setSystemTime(start + DAY);
    expect(await t.record()).toMatchObject({ ok: true });
  });

  it('names the window that has room last', async () => {
    const t = tower();
    const start = Date.now();
    for (let i = 0; i < 90; i++) {
      await t.sent();
      later(11 * MINUTE);
    }
    for (let i = 0; i < 10; i++) await t.sent();
    expect(await t.record()).toMatchObject({ retryAt: start + DAY, message: expect.stringContaining('100 notifications in 24 hours') });
  });

  it('holds across a restart, on two connections to one file, and for two sent at once', async () => {
    const first = tower();
    for (let i = 0; i < 9; i++) await first.sent();
    first.service.stop();
    db.close();
    db = openDb();
    const t = tower();
    const both = await Promise.all([t.record(), t.record()]);
    expect(both.map((result) => result.ok)).toEqual([true, false]);

    const other = openDb();
    try {
      expect(recordNotification(other, { id: 'x', at: Date.now(), sender: 'person', workspace_path: null, item_id: null, title: 't', text: 'x' })).toMatchObject({ recorded: false, window: 'tenMinutes' });
    } finally {
      other.close();
    }
    expect(rows()).toHaveLength(10);
  });

  it('a clock that was a year ahead does not stop them for a year; one set back a minute still counts them', async () => {
    const t = tower();
    later(365 * DAY);
    for (let i = 0; i < 10; i++) await t.sent();
    later(-MINUTE);
    expect(await t.record()).toMatchObject({ ok: false });
    later(-364 * DAY);
    expect(await t.record()).toMatchObject({ ok: true });
  });
});

describe('Spec 2296 — what is sent', () => {
  it('a text on one line, from the Machine Manager or not, about nothing on the page', async () => {
    const t = tower();
    await t.sent({ text: '  Two\nlines\u0007 and\ta tab ' });
    await t.sent({ text: 'From a shell', from: 'person' });
    expect(rows().map((row) => [row.sender, row.title, row.text, row.workspace_path, row.item_id])).toEqual([
      ['manager', 'Machine Manager', 'Two lines and a tab', null, null],
      ['person', 'Codev', 'From a shell', null, null],
    ]);
  });

  it('300 characters, counted as a reader does; not 301, not none', async () => {
    const t = tower();
    await t.sent({ text: '📦'.repeat(300) });
    expect(await t.record({ text: 'x'.repeat(301) })).toEqual({ ok: false, code: 'invalid', message: 'The text is 301 characters long; a notification takes at most 300.' });
    expect(await t.record({ text: ' \n\u0007 ', item: '0a1b2c3d' })).toEqual({ ok: false, code: 'invalid', message: 'The text has no words in it.' });
    expect(await t.record({})).toEqual({ ok: false, code: 'invalid', message: 'A notification needs a text, an item, or both.' });
    expect(rows()).toHaveLength(1);
  });

  it('an item by its code: its title names the workspace and the item, and with no text its own title is the text', async () => {
    const t = tower({ [SHOP]: fileWith('main-1'), [BOOKS]: fileWith('main-1') });
    const request = askMain('Look into the nightly failure\nand say why');
    await t.sent({ item: attentionItemCode(BOOKS, 'main-1') });
    await t.sent({ item: attentionItemCode(BOOKS, 'main-1'), text: 'The cover is wanted' });
    await t.sent({ item: attentionItemCode(SHOP, request) });
    await t.sent({ item: attentionItemCode(SHOP, request), text: 'main answered' });
    expect(rows().map((row) => [row.workspace_path, row.item_id, row.title, row.text])).toEqual([
      [BOOKS, 'main-1', 'books · main-1', 'Ship main-1?'],
      [BOOKS, 'main-1', 'books · main-1', 'The cover is wanted'],
      [SHOP, request, 'shop · request', 'Look into the nightly failure'],
      [SHOP, request, 'shop · request: Look into the nightly failure', 'main answered'],
    ]);
  });

  it('a request set aside in Tracking is still open, and named by its code (Spec 2299)', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    const request = askMain('Look into the nightly failure');
    recordAnswer(db, { workspacePath: SHOP, itemId: request, number: 1, from: 'main', text: 'A full disk.' });
    expect(recordRequestTracked(db, { workspacePath: SHOP, id: request }, () => {})).toBe('recorded');
    const reader = { db, workspacePath: SHOP, architects: () => ['main'], workspaceName: () => 'shop' };
    expect(recordedRequests(reader).tracked?.map((each) => each.id)).toEqual([request]);
    await t.sent({ item: attentionItemCode(SHOP, request), text: 'main answered' });
    expect(rows().map((row) => [row.item_id, row.title, row.text])).toEqual([[request, 'shop · request: Look into the nightly failure', 'main answered']]);
  });

  it('a Stuck item (Spec 2294) by its code: its title names its terminal, and with no text why it is stuck is the text', async () => {
    const t = tower({ [SHOP]: fileWith() });
    t.state.stuck[SHOP] = [stuckBuilder('spir-44')];
    await t.sent({ item: attentionItemCode(SHOP, 'stuck.builder.spir-44') });
    await t.sent({ item: attentionItemCode(SHOP, 'stuck.builder.spir-44'), text: 'spir-44 needs you' });
    expect(rows().map((row) => [row.workspace_path, row.item_id, row.title, row.text])).toEqual([
      [SHOP, 'stuck.builder.spir-44', 'shop · builder spir-44 is stuck', "At a dialog that needs a person's choice."],
      [SHOP, 'stuck.builder.spir-44', 'shop · builder spir-44 is stuck', 'spir-44 needs you'],
    ]);
  });

  it("the Machine Manager's own Stuck item has no code a notification can name", async () => {
    const t = tower({ [SHOP]: fileWith() });
    t.state.stuck[SHOP] = [{ ...stuckBuilder('manager'), id: 'stuck.manager', kind: 'machine-manager' }];
    expect(await t.record({ item: attentionItemCode(SHOP, 'stuck.manager') })).toMatchObject({ ok: false, code: 'item-not-open' });
  });

  it('an id that holds a colon, a space, a quote or `$( )` is named by its code like any other', async () => {
    const odd = `a:b "c" $(touch x)`;
    const read = fileWith('main-1');
    const t = tower({ [SHOP]: { ...read, open: { ...read.open!, items: [{ ...read.open!.items[0], id: odd }] } } });
    const code = attentionItemCode(SHOP, odd);
    expect(code).toMatch(/^[0-9a-f]{8}$/);
    await t.sent({ item: code });
    expect(rows()[0]).toMatchObject({ item_id: odd, title: `shop · ${odd}` });
  });

  it('a code that no open item has is refused, and says when a file it may be in cannot be read', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    const gone = attentionItemCode(SHOP, 'main-2');
    expect(await t.record({ item: gone })).toEqual({
      ok: false, code: 'item-not-open', message: `No item on the Attention page has the code ${gone}: it was dealt with, or its workspace is not running.`,
    });
    t.state.files[BOOKS] = UNREADABLE;
    expect(await t.record({ item: gone })).toMatchObject({ code: 'item-not-open', message: expect.stringContaining(' It may be in books, whose Decisions file cannot be read now.') });
    t.state.files[BOOKS] = NO_FILE;
    expect(await t.record({ item: gone })).toMatchObject({ message: expect.not.stringContaining('books') });
    t.state.stopped.add(SHOP);
    expect(await t.record({ item: attentionItemCode(SHOP, 'main-1') })).toMatchObject({ code: 'item-not-open' });
    for (const item of ['[3f9a2c1b]', 'main-1', '3F9A2C1B', '']) expect(await t.record({ item }), item).toMatchObject({ code: 'invalid' });
    expect(rows()).toEqual([]);
  });

  it('a code that two open items have is refused, naming both', async () => {
    // Searched over the path as Tower spells it, which is not `/w/shop` on Windows.
    const canonical = normalizeWorkspacePath(SHOP);
    const byCode = new Map<string, string>();
    let pair: [string, string] | null = null;
    for (let n = 1; pair === null; n++) {
      const id = `main-${n}`;
      const code = attentionItemCode(SHOP, id, () => canonical);
      const before = byCode.get(code);
      if (before !== undefined) pair = [before, id];
      byCode.set(code, id);
    }
    const t = tower({ [SHOP]: fileWith(...pair) });
    const code = attentionItemCode(SHOP, pair[0]);
    expect(await t.record({ item: code, text: 'Look' })).toEqual({
      ok: false, code: 'item-ambiguous', message: `The code ${code} names more than one open item: shop · ${pair[0]}, and shop · ${pair[1]}. Send the notification without it.`,
    });
  });

  it('neither the event nor the log has a word of it', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    const code = attentionItemCode(SHOP, 'main-1');
    const id = await t.sent({ item: code, text: 'Secret words' });
    await t.sent({ text: 'More secret words', from: 'person' });
    expect(t.state.events).toEqual(Array(2).fill({ type: 'notification-waiting', title: 'The Machine Manager has a notification', body: 'reload this page' }));
    expect(t.state.logs).toEqual([
      `INFO [notify] notification ${id} from manager, item ${code}`,
      expect.stringMatching(/^INFO \[notify\] notification \S+ from person, about no item$/),
    ]);
  });
});

describe('Spec 2296 — once in each browser', () => {
  it('two tabs that ask together: one is given it, the other nothing; another browser is given its own', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    await t.sent({ text: 'one' });
    later(1000);
    await t.sent({ text: 'two' });
    const tabs = await Promise.all([t.given(), t.given(), t.given()]);
    expect(tabs).toEqual([['one', 'two'], [], []]);
    expect(await t.given(DESKTOP)).toEqual(['one', 'two']);
    expect(await t.given(DESKTOP)).toEqual([]);
  });

  it('what it is given is what there is to show and to open', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    t.on(LAPTOP);
    const id = await t.sent({ item: attentionItemCode(SHOP, 'main-1') });
    expect(await t.take()).toEqual({
      notifications: [{ id, at: '2026-12-14T18:00:00.000Z', title: 'shop · main-1', text: 'Ship main-1?', workspace: SHOP, item: 'main-1' }],
      manager: 'listening',
    });
  });

  it('pressed in one browser, it waits for no other; closed or shown there, it still does', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    const ids = [await t.sent({ text: 'shown' }), await t.sent({ text: 'closed' }), await t.sent({ text: 'pressed' })];
    await t.given();
    t.report(ids[0], 'shown');
    t.report(ids[1], 'closed');
    t.report(ids[2], 'pressed');
    expect(await t.given(DESKTOP)).toEqual(['shown', 'closed']);
  });

  it('a browser that is not on is refused the browser\'s own, and is given them for the page, which turns nothing on', async () => {
    const t = tower();
    await t.sent({ text: 'one' });
    expect(await t.take()).toBeNull();
    expect(shows()).toEqual([]);
    expect(await t.given(LAPTOP, 'page')).toEqual(['one']);
    expect(shows()).toMatchObject([{ browser: LAPTOP, name: `Chrome, ${LAPTOP}`, channel: 'page', state: 'taken' }]);
    expect(targets()).toEqual([]);
    expect(await t.take()).toBeNull();

    // Turned on, it is not given again what it showed in the page.
    t.report(rows()[0].id, 'shown');
    t.on(LAPTOP);
    expect(await t.given()).toEqual([]);
    t.service.setTarget(LAPTOP, { on: false });
    expect(await t.take()).toBeNull();
  });

  it('one the browser failed to show waits for the page\'s own message alone, with the reason kept', async () => {
    const t = tower();
    t.on(LAPTOP);
    const id = await t.sent({ text: 'one' });
    await t.given();
    t.report(id, 'failed', LAPTOP, 'no\npermission');
    expect(shows()).toMatchObject([{ state: 'failed', reason: 'no permission' }]);
    later(HOUR);
    expect(await t.given()).toEqual([]);
    expect(await t.given(LAPTOP, 'page')).toEqual(['one']);
    t.report(id, 'shown');
    expect(shows()).toMatchObject([{ channel: 'page', state: 'shown', reason: 'no permission' }]);
    // Failed in the page as well, there is nowhere left to show it.
    const other = await t.sent({ text: 'two' });
    await t.given(LAPTOP, 'page');
    t.report(other, 'failed');
    later(HOUR);
    expect(await t.given(LAPTOP, 'page')).toEqual([]);
  });

  it('a report never takes back a later one, and one for what was never given is refused', async () => {
    const t = tower();
    t.on(LAPTOP);
    const id = await t.sent();
    expect(t.report(id, 'shown')).toBe(false);
    await t.given();
    expect(t.report(id, 'shown', DESKTOP)).toBe(false);
    expect(t.report('no-such', 'shown')).toBe(false);
    for (const state of ['shown', 'failed', 'pressed', 'closed', 'shown'] as const) expect(t.report(id, state)).toBe(true);
    expect(shows()).toMatchObject([{ state: 'pressed', reason: null }]);
  });
});

describe('Spec 2296 — a tab that dies holding one', () => {
  it('after 31 s without a report it is announced again, and another tab is given it', async () => {
    const t = tower();
    t.on(LAPTOP);
    await t.sent({ text: 'one' });
    await t.given();
    await vi.advanceTimersByTimeAsync(NOTIFICATION_TAKE_MS - 1);
    expect(await t.given()).toEqual([]);
    expect(t.state.events).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(NOTIFICATION_OFFER_AGAIN_MS - NOTIFICATION_TAKE_MS + 1);
    expect(t.state.events).toHaveLength(2);
    expect(await t.given()).toEqual(['one']);
  });

  it('reported, it is not announced again; nor once Tower has stopped', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    const id = await t.sent();
    await t.given();
    t.report(id, 'shown');
    await vi.advanceTimersByTimeAsync(NOTIFICATION_OFFER_AGAIN_MS);
    expect(t.state.events).toHaveLength(1);
    await t.given(DESKTOP);
    t.service.stop();
    await vi.advanceTimersByTimeAsync(NOTIFICATION_OFFER_AGAIN_MS);
    expect(t.state.events).toHaveLength(1);
  });

  it('after a restart it waits again by the clock alone', async () => {
    const first = tower();
    first.on(LAPTOP);
    await first.sent({ text: 'one' });
    await first.given();
    first.service.stop();
    const t = tower();
    later(NOTIFICATION_TAKE_MS);
    expect(await t.given()).toEqual(['one']);
  });

  it('a clock set back does not leave it with the tab that died', async () => {
    const t = tower();
    t.on(LAPTOP);
    await t.sent({ text: 'one' });
    later(MINUTE);
    await t.given();
    later(-MINUTE / 2);
    expect(await t.given()).toEqual(['one']);
  });
});

describe('Spec 2296 — what still waits', () => {
  it('for 24 hours', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    await t.sent({ text: 'one' });
    later(NOTIFICATION_WAIT_MS - 1);
    expect(await t.given()).toEqual(['one']);
    later(HOUR);
    expect(await t.given(DESKTOP)).toEqual([]);
  });

  it('until its item has closed: out of the file, the file gone, or a request ended', async () => {
    const t = tower({ [SHOP]: fileWith('main-1', 'main-2'), [BOOKS]: fileWith('main-1') });
    t.on(LAPTOP);
    const request = askMain('Look into it');
    for (const [workspacePath, id] of [[SHOP, 'main-1'], [SHOP, 'main-2'], [BOOKS, 'main-1'], [SHOP, request]]) {
      await t.sent({ item: attentionItemCode(workspacePath, id), text: `${path.posix.basename(workspacePath)} ${id}` });
    }
    t.state.files[SHOP] = fileWith('main-2');
    t.state.files[BOOKS] = NO_FILE;
    recordRequestDone(db, SHOP, request);
    expect(await t.given()).toEqual(['shop main-2']);
  });

  it('about a Stuck item, until it has cleared; while its workspace is stopped, still (Spec 2294)', async () => {
    const t = tower({ [SHOP]: fileWith(), [BOOKS]: fileWith() });
    t.on(LAPTOP, DESKTOP);
    t.state.stuck[SHOP] = [stuckBuilder('spir-44')];
    t.state.stuck[BOOKS] = [stuckBuilder('spir-45')];
    await t.sent({ item: attentionItemCode(SHOP, 'stuck.builder.spir-44'), text: 'shop' });
    await t.sent({ item: attentionItemCode(BOOKS, 'stuck.builder.spir-45'), text: 'books' });
    t.state.stopped.add(BOOKS);
    t.state.stuck[BOOKS] = [];
    t.state.read = [];
    expect(await t.given()).toEqual(['shop', 'books']);
    // Neither file is read for a Stuck item.
    expect(t.state.read).toEqual([]);
    t.state.stuck[SHOP] = [];
    expect(await t.given(DESKTOP)).toEqual(['books']);
  });

  it('while its workspace is stopped or its file cannot be read, which close nothing', async () => {
    const t = tower({ [SHOP]: fileWith('main-1'), [BOOKS]: fileWith('main-1') });
    t.on(LAPTOP);
    await t.sent({ item: attentionItemCode(SHOP, 'main-1'), text: 'shop' });
    await t.sent({ item: attentionItemCode(BOOKS, 'main-1'), text: 'books' });
    t.state.stopped.add(SHOP);
    t.state.files[SHOP] = fileWith();
    t.state.files[BOOKS] = UNREADABLE;
    expect(await t.given()).toEqual(['shop', 'books']);
  });

  it('an item judged closed is judged again by the next read, so a half-written file loses nothing', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    t.on(LAPTOP);
    await t.sent({ item: attentionItemCode(SHOP, 'main-1'), text: 'shop' });
    t.state.files[SHOP] = fileWith();
    expect(await t.given()).toEqual([]);
    t.state.files[SHOP] = fileWith('main-1');
    expect(await t.given()).toEqual(['shop']);
  });

  it('not once it has ended', async () => {
    const t = tower();
    t.on(LAPTOP);
    await t.sent({ text: 'one', from: 'tower' });
    db.prepare('UPDATE notifications SET ended_at = ?').run(Date.now());
    expect(await t.given()).toEqual([]);
  });

  it('reads only the workspaces of those that wait, and none for those about no item', async () => {
    const t = tower({ [SHOP]: fileWith('main-1'), [BOOKS]: fileWith('main-1') });
    t.on(LAPTOP);
    await t.sent();
    t.state.read = [];
    await t.given();
    expect(t.state.read).toEqual([]);
    await t.sent({ item: attentionItemCode(BOOKS, 'main-1') });
    t.state.read = [];
    await t.given();
    expect(t.state.read).toEqual([[BOOKS]]);
  });
});

describe('Spec 2296 — what the sender is told', () => {
  it('shown, as soon as one browser says so', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    const sending = t.service.send({ from: 'manager', text: 'one' });
    await vi.advanceTimersByTimeAsync(1000);
    const answered = vi.fn();
    void sending.then(answered);
    await t.given();
    const id = rows()[0].id;
    t.report(id, 'failed', LAPTOP, 'blocked');
    await vi.advanceTimersByTimeAsync(1000);
    expect(answered).not.toHaveBeenCalled();
    await t.given(DESKTOP);
    t.report(id, 'shown', DESKTOP);
    expect(await sending).toEqual({ ok: true, id, state: 'shown', shown: [{ name: `Chrome, ${DESKTOP}`, channel: 'browser-tab' }], targets: 2 });
    expect(Date.now()).toBe(Date.parse('2026-12-14T18:00:02.000Z'));
  });

  it('waiting, after 5 s with none, and how many browsers are on', async () => {
    const t = tower();
    const sending = t.service.send({ from: 'person', text: 'one' });
    const answered = vi.fn();
    void sending.then(answered);
    await vi.advanceTimersByTimeAsync(NOTIFY_WAIT_MS - 1);
    expect(answered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await sending).toEqual({ ok: true, id: rows()[0].id, state: 'waiting', shown: [], targets: 0 });
  });

  it('at once when Tower stops', async () => {
    const t = tower();
    const sending = t.service.send({ from: 'manager', text: 'one' });
    await vi.advanceTimersByTimeAsync(10);
    t.service.stop();
    expect(await sending).toMatchObject({ ok: true, state: 'waiting' });
  });
});

describe('Spec 2296 — the status', () => {
  it('the browsers that are on, the last 20 with what became of each, and how many more may be sent', async () => {
    const t = tower({ [SHOP]: fileWith('main-1') });
    t.on(LAPTOP);
    for (let i = 0; i < 18; i++) {
      await t.sent({ text: `old ${i}` });
      later(11 * MINUTE);
    }
    const shown = await t.sent({ text: 'shown' });
    await t.given();
    t.report(shown, 'shown');
    const closed = await t.sent({ item: attentionItemCode(SHOP, 'main-1') });
    const waiting = await t.sent({ text: 'waiting', from: 'person' });
    t.state.files[SHOP] = fileWith();

    const { targets: on, recent, remaining } = await t.service.status();
    expect(on).toEqual([{ name: `Chrome, ${LAPTOP}`, channel: 'browser-tab', addedAt: '2026-12-14T18:00:00.000Z', lastSeenAt: new Date().toISOString() }]);
    expect(remaining).toEqual({ tenMinutes: 7, day: 79 });
    expect(recent).toHaveLength(20);
    expect(recent.slice(0, 3)).toEqual([
      { id: waiting, at: new Date().toISOString(), from: 'person', title: 'Codev', text: 'waiting', workspace: null, item: null, state: 'waiting', shows: [] },
      { id: closed, at: new Date().toISOString(), from: 'manager', title: 'shop · main-1', text: 'Ship main-1?', workspace: SHOP, item: 'main-1', state: 'not-shown', shows: [] },
      {
        id: shown, at: new Date().toISOString(), from: 'manager', title: 'Machine Manager', text: 'shown', workspace: null, item: null, state: 'shown',
        shows: [{ name: `Chrome, ${LAPTOP}`, channel: 'browser-tab', state: 'shown', at: new Date().toISOString(), reason: null }],
      },
    ]);
    later(DAY);
    expect((await t.service.status()).recent[0]).toMatchObject({ id: waiting, state: 'not-shown' });
  });

  it.each<[MachineManagerStateName | null, AttentionChangesSetting, string]>([
    ['running', { on: true }, 'listening'],
    ['starting', { on: true }, 'listening'],
    ['running', { on: false }, 'not-told'],
    ['running', { error: 'bad JSON' }, 'not-listening'],
    ['not-ready', { on: true }, 'not-listening'],
    ['not-signed-in', { on: true }, 'not-listening'],
    ['stopped', { on: false }, 'not-listening'],
    ['failed', { on: true }, 'not-listening'],
    ['off', { on: true }, 'off'],
    [null, { on: true }, 'off'],
  ])('a Machine Manager that is %s, told %j, is %s', async (manager, setting, said) => {
    const t = tower();
    Object.assign(t.state, { manager, setting });
    expect((await t.take(LAPTOP, 'page'))?.manager).toBe(said);
  });
});

describe('Spec 2296 — what is kept', () => {
  it('a browser is seen each time it asks, though nothing waits; one unseen for 30 days goes', async () => {
    const t = tower();
    t.on(LAPTOP, DESKTOP);
    later(9 * DAY);
    await t.given(DESKTOP);
    later(31 * DAY - HOUR);
    await t.given(LAPTOP); // added 40 days ago, seen an hour ago; the other was last seen 31 days ago
    later(HOUR);
    t.service.start();
    expect(targets().map((target) => target.browser)).toEqual([LAPTOP]);
    expect(targets()[0].added_at).toBe(Date.parse('2026-12-14T18:00:00.000Z'));
    // Turned on again, it keeps when it was added.
    t.on(LAPTOP);
    expect(targets()[0]).toMatchObject({ added_at: Date.parse('2026-12-14T18:00:00.000Z'), last_seen_at: Date.now() });
  });

  it('a notification goes after 30 days with what became of it, while Tower runs', async () => {
    const t = tower();
    t.on(LAPTOP);
    t.service.start();
    const old = await t.sent();
    await t.given();
    t.report(old, 'shown');
    later(HOUR);
    const newer = await t.sent();
    await t.given();
    later(NOTIFICATION_RETENTION_MS - HOUR - NOTIFICATION_PRUNE_MS);
    await vi.advanceTimersByTimeAsync(NOTIFICATION_PRUNE_MS);
    expect(rows().map((row) => row.id)).toEqual([newer]);
    expect(shows().map((show) => show.notification_id)).toEqual([newer]);
  });

  it('a delete that fails is logged, and the next one is tried', async () => {
    const t = tower();
    db.exec('ALTER TABLE notification_targets RENAME TO elsewhere');
    t.service.start();
    expect(t.state.logs).toEqual([expect.stringMatching(/^ERROR \[notify\] old notifications could not be deleted: .*notification_targets/)]);
    db.exec('ALTER TABLE elsewhere RENAME TO notification_targets');
    db.prepare("INSERT INTO notification_targets VALUES ('b', 'Chrome', 'browser-tab', 1, 1)").run();
    await vi.advanceTimersByTimeAsync(NOTIFICATION_PRUNE_MS);
    expect(targets()).toEqual([]);
  });
});
