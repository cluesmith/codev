/**
 * Spec 2296: `afx notify`, through the real command line and SDK client to Tower's real notification routes
 * and service behind an HTTP server, so a refusal here is Tower's own. The `global.db` schema is the real one
 * in a temporary folder; the running workspace, its Decisions file and the open Tower page are the test's.
 *
 * - Who may run it, from the terminal it runs in.
 * - What reaches Tower: the words as given, from the command line or a file.
 * - What is printed, and the exit code, for each answer and refusal.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { MAX_NOTIFICATION_TEXT, type NotificationsResponse, type NotifyResponse } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbNotification } from '../db/types.js';
import type { DecisionsFileRead } from '../servers/decisions/parse-cache.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import type { RouteContext } from '../servers/tower-routes.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';

const TEST_KEY = 'a'.repeat(64);
const dbPath = vi.hoisted(() => ({ value: '' }));
vi.mock('@cluesmith/codev-core/auth', () => ({ ensureLocalKey: vi.fn(() => TEST_KEY), readLocalKey: vi.fn(() => TEST_KEY) }));
vi.mock('../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/index.js')>()),
  getGlobalDbPath: () => dbPath.value,
}));

const { runAgentFarm } = await import('../cli.js');
const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { notificationService, startNotifications, stopNotifications } = await import('../servers/notifications.js');

const SHOP = '/w/shop';
/** An id is a heading's first word, and nothing limits what that holds. */
const ODD_ID = `main:1'"$(id)`;
/**
 * The item's code, worked out in the test, after it has moved to its own folder, as Tower works it out. On
 * Windows a path with no drive, as `SHOP` is, takes the drive of the folder it is read in.
 */
const itemCode = (): string => attentionItemCode(SHOP, ODD_ID);
const NOT_YOURS = "Notifications are the Machine Manager's. Put what the person must see on the Attention page; the Machine Manager is told of it.";
const IDENTITY_ENV = ['CODEV_ARCHITECT_NAME', 'CODEV_MACHINE_MANAGER', 'CODEV_SITE_MANAGER', 'CODEV_BUILDER_WORKTREE'];

const ctx = {
  log: vi.fn(), port: 4567, version: '9.8.7', startedAt: '2026-12-14T00:00:00.000Z', templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist', hasReactDashboard: false,
  getShellperManager: () => null, broadcastNotification: vi.fn(), addSseClient: vi.fn(() => true), removeSseClient: vi.fn(),
} as unknown as RouteContext;

const origCwd = process.cwd();
const savedEnv = { ...process.env };
let tmpDir: string;
let db: Database.Database;
let server: http.Server;
/** What Tower answers with; a test can put another in its place. */
let answer: http.RequestListener;
/** What an open page does when it hears that one waits. */
let page: () => void;
let out: string[];
let err: string[];

const fileWith = (id: string): DecisionsFileRead => {
  const { ruledMarkdown: _ruled, ...open } = toDecisionsDocument(
    parseDecisions(`# Decisions\n\n_Zone: PT_\n\n## Open\n\n### ${id} · 2026-12-14 9:45 am PT · Ship the cover?\n\n- **Context:** it is ready.\n\n**Your word:** \`yes\` / \`no\`\n\n## Ruled\n`),
    'decisions.md',
  );
  return { hasFile: true, filePath: 'decisions.md', open, reason: null };
};

beforeAll(() => resetExpectedKeyCache());

/**
 * A Tower of its own for each test, reached at 127.0.0.1 and not `localhost`, as `machine-commands.test.ts`
 * does. With one Tower for the file and `localhost`, a loaded Windows runner reset (ECONNRESET) the first request
 * of six tests, each one that needed a new connection. A connection to `localhost` tries `::1` and then
 * `127.0.0.1`, each with a quarter of a second, on the one event loop that must also accept it. With a Tower per
 * test, a connection kept from an earlier test is never offered to this one either.
 */
beforeEach(async () => {
  server = http.createServer((req, res) => answer(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-notify-')));
  dbPath.value = path.join(tmpDir, 'global.db');
  db = new Database(dbPath.value);
  db.exec(GLOBAL_SCHEMA);
  for (const name of IDENTITY_ENV) delete process.env[name];
  process.env.CODEV_TOWER_PORT = String((server.address() as AddressInfo).port);
  process.env.BRIDGE_TOWER_HOST = '127.0.0.1';
  process.chdir(tmpDir);

  answer = (req, res) => void handleRequest(req, res, ctx);
  page = () => {};
  startNotifications({
    db: () => db,
    now: () => Date.now(),
    running: () => [SHOP],
    decisions: async (paths) => paths.map(() => fileWith(ODD_ID)),
    threads: (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => 'shop' }),
    stuck: async (paths) => paths.map(() => []),
    names: () => () => 'shop',
    managerState: () => 'running',
    setting: () => ({ on: true }),
    announce: () => page(),
    log: () => {},
  });

  out = [];
  err = [];
  const capture = (into: string[]) => ((chunk: unknown) => (into.push(String(chunk)), true)) as never;
  vi.spyOn(process.stdout, 'write').mockImplementation(capture(out));
  vi.spyOn(process.stderr, 'write').mockImplementation(capture(err));
  vi.spyOn(console, 'log').mockImplementation((...words: unknown[]) => void out.push(`${words.join(' ')}\n`));
  vi.spyOn(console, 'error').mockImplementation((...words: unknown[]) => void err.push(`${words.join(' ')}\n`));
  process.exitCode = undefined;
});

afterEach(() => {
  stopNotifications();
  vi.restoreAllMocks();
  process.chdir(origCwd);
  process.env = { ...savedEnv };
  process.exitCode = undefined;
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** No page is open: Tower answers at once, as it does after 5 seconds. */
const noPage = (): void => notificationService().stop();
/** A page open in `browser` that shows whatever it hears of, as its browser's own or inside the page. */
function openPage(browser: string, name: string, as: 'browser-tab' | 'page'): void {
  const service = notificationService();
  if (as === 'browser-tab') service.setTarget(browser, { on: true, name });
  const before = page;
  page = () => {
    before();
    void service.take({ browser, name, as }).then((taken) => {
      for (const { id } of taken?.notifications ?? []) service.report(id, { browser, state: 'shown' });
    });
  };
}
async function afx(...args: string[]): Promise<{ out: string; err: string; code: number }> {
  out.length = err.length = 0;
  process.exitCode = undefined;
  await runAgentFarm(['notify', ...args]);
  return { out: out.join(''), err: err.join(''), code: Number(process.exitCode ?? 0) };
}
const rows = (): DbNotification[] => db.prepare('SELECT * FROM notifications ORDER BY rowid').all() as DbNotification[];

describe('Spec 2296 — who may run afx notify', () => {
  const refusedWith = (message: string) => ({ out: '', err: expect.stringContaining(message), code: 1 });

  it('the Machine Manager, and the person from a plain shell; each is recorded as the sender', async () => {
    noPage();
    expect((await afx('From a shell')).code).toBe(0);
    process.env.CODEV_MACHINE_MANAGER = '1';
    expect((await afx('From the Machine Manager')).code).toBe(0);
    expect(rows().map(({ sender, text }) => [sender, text])).toEqual([['person', 'From a shell'], ['manager', 'From the Machine Manager']]);
  });

  it("not an architect's terminal", async () => {
    process.env.CODEV_ARCHITECT_NAME = 'review';
    expect(await afx('Look')).toEqual(refusedWith(NOT_YOURS));
    expect(await afx('--status')).toEqual(refusedWith(NOT_YOURS));
    expect(rows()).toEqual([]);
  });

  it("not a builder's, also with the Machine Manager's variable beside it", async () => {
    const workspace = path.join(tmpDir, 'workspace');
    const worktree = path.join(workspace, '.builders', 'spir-42');
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(path.join(workspace, '.git'));
    db.prepare(
      `INSERT INTO builders (workspace_path, id, name, worktree, branch, type, status, spawned_by_architect)
       VALUES (?, 'builder-spir-42', 'builder-spir-42', ?, 'builder/spir-42', 'spec', 'implementing', 'main')`,
    ).run(normalizeWorkspacePath(workspace), worktree);
    process.chdir(worktree);
    expect(await afx('Look')).toEqual(refusedWith(NOT_YOURS));
    process.env.CODEV_MACHINE_MANAGER = '1';
    expect(await afx('Look')).toEqual(refusedWith(NOT_YOURS));
    expect(rows()).toEqual([]);
  });

  it('an identity that cannot be settled is an error, never the person', async () => {
    process.env.CODEV_MACHINE_MANAGER = '1';
    process.env.CODEV_ARCHITECT_NAME = 'review';
    expect(await afx('Look')).toEqual(refusedWith('both CODEV_MACHINE_MANAGER and CODEV_ARCHITECT_NAME'));
    // A worktree that no builder is recorded for.
    for (const name of IDENTITY_ENV) delete process.env[name];
    const unknown = path.join(tmpDir, 'workspace', '.builders', 'spir-99');
    fs.mkdirSync(unknown, { recursive: true });
    process.chdir(unknown);
    const refused = await afx('Look', '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toEqual({ error: expect.any(String) });
    expect(rows()).toEqual([]);
  });
});

describe('Spec 2296 — what afx notify sends', () => {
  const WORDS = 'The "cover" is `ready`; $(rm -rf /) & \'done\' \\o/ é 🎉';

  it('the words as they were given, whatever they hold, on one line', async () => {
    noPage();
    expect((await afx(WORDS)).code).toBe(0);
    expect((await afx('two\nlines\x1b[31m')).code).toBe(0);
    expect(rows().map((row) => row.text)).toEqual([WORDS, expect.stringMatching(/^two lines/)]);
    expect(rows()[1].text).not.toContain('\x1b');
  });

  it('or from a file, so that they pass through no shell', async () => {
    noPage();
    const file = path.join(tmpDir, 'words.txt');
    fs.writeFileSync(file, `${WORDS}\n`);
    expect((await afx('--file', file, '--item', itemCode())).code).toBe(0);
    expect(rows()[0]).toMatchObject({ text: WORDS, workspace_path: SHOP, item_id: ODD_ID });
  });

  it("an item by its code, whatever its id holds; with no text, the item's own title", async () => {
    noPage();
    expect((await afx('--item', itemCode())).code).toBe(0);
    expect(rows()[0]).toMatchObject({ item_id: ODD_ID, title: `shop · ${ODD_ID}`, text: 'Ship the cover?' });
  });

  it('exactly the longest text, and nothing longer', async () => {
    noPage();
    expect((await afx('é'.repeat(MAX_NOTIFICATION_TEXT))).code).toBe(0);
    expect(await afx('é'.repeat(MAX_NOTIFICATION_TEXT + 1))).toMatchObject({ err: expect.stringContaining('The text is 301 characters long; a notification takes at most 300.'), code: 1 });
    expect(rows()).toHaveLength(1);
  });

  it.each<[string, () => string[], string]>([
    ['neither a text nor an item', () => [], 'A notification needs a text, an item, or both.'],
    ['a text and a file', () => ['Look', '--file', 'words.txt'], 'Give the text on the command line or with --file, not both.'],
    ['an empty text', () => [''], 'The text has no words in it.'],
    ['an item that is not open', () => ['--item', '00000000'], 'No item on the Attention page has the code 00000000'],
    ['something that is no code', () => ['--item', 'main-1'], 'An item is named by its code'],
    ['a file that is not there', () => ['--file', path.join(tmpDir, 'gone.txt')], 'The file could not be read: ENOENT'],
    ['a folder for a file', () => ['--file', tmpDir], 'The file could not be read: EISDIR'],
    ['a file that is not UTF-8', () => {
      fs.writeFileSync(path.join(tmpDir, 'utf16.txt'), Buffer.from('\uFEFFLook', 'utf16le'));
      return ['--file', path.join(tmpDir, 'utf16.txt')];
    }, 'The file is not UTF-8 text'],
    ['a file far too long', () => {
      fs.writeFileSync(path.join(tmpDir, 'long.txt'), 'x'.repeat(200_000));
      return ['--file', path.join(tmpDir, 'long.txt')];
    }, 'The text is over 16 KB; a notification takes at most 300 characters.'],
    ['--status with a text', () => ['Look', '--status'], '--status sends nothing'],
  ])('%s is refused, and nothing is recorded', async (_what, args, words) => {
    expect(await afx(...args())).toEqual({ out: '', err: expect.stringContaining(words), code: 1 });
    expect(rows()).toEqual([]);
  });

  it('words without quotes are refused, not cut to the first', async () => {
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    await expect(afx('The', 'cover', 'is', 'ready')).rejects.toThrow('exit 1');
    expect(err.join('')).toContain('too many arguments');
    expect(rows()).toEqual([]);
  });

  it("past the limit it says when the next may be sent; --json has Tower's code and the time", async () => {
    noPage();
    for (let i = 0; i < 10; i++) expect((await afx(`n${i}`)).code).toBe(0);
    expect(await afx('one more')).toEqual({ out: '', err: expect.stringContaining('The next may be sent in 10 minutes. Several changes fit in one notification.'), code: 1 });
    const refused = await afx('one more', '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toEqual({ error: expect.stringContaining('At most 10 notifications'), code: 'rate-limited', retryAt: new Date(rows()[0].at + 600_000).toISOString() });
    expect(rows()).toHaveLength(10);
  });
});

describe('Spec 2296 — what became of it', () => {
  it('shown: names each browser, and the one that showed it only inside the page', async () => {
    openPage('laptop-0001', 'Chrome on Mac', 'browser-tab');
    expect(await afx('Look')).toEqual({ out: 'Shown on: Chrome on Mac.\n', err: '', code: 0 });
    stopNotifications();
  });

  it('shown in the page only, with no browser on', async () => {
    openPage('phone-00001', 'Safari on iPhone', 'page');
    expect(await afx('Look')).toEqual({ out: 'Shown on: Safari on iPhone (in the page only).\n', err: '', code: 0 });
  });

  it('waiting, with a browser on', async () => {
    notificationService().setTarget('laptop-0001', { on: true, name: 'Chrome on Mac' });
    noPage();
    expect(await afx('Look')).toEqual({ out: 'Waiting: no open Tower page has shown it. It shows when one opens, for up to 24 hours.\n', err: '', code: 0 });
  });

  it('waiting, with none on: how to turn them on', async () => {
    noPage();
    expect(await afx('Look')).toEqual({
      out: 'Waiting, and no browser has notifications on. It shows inside the Tower page when that is opened. To turn them on: the Attention tab of the Tower page, "Turn on notifications in this browser".\n',
      err: '', code: 0,
    });
  });

  it("--json prints Tower's answer, one object", async () => {
    openPage('laptop-0001', 'Chrome on Mac', 'browser-tab');
    const { out: printed, code } = await afx('Look', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(printed)).toEqual({
      ok: true, id: rows()[0].id, state: 'shown', shown: [{ name: 'Chrome on Mac', channel: 'browser-tab' }], targets: 1,
    } satisfies NotifyResponse);
  });
});

describe('Spec 2296 — afx notify --status', () => {
  it('with nothing yet', async () => {
    expect(await afx('--status')).toEqual({
      out: [
        'No browser has notifications on. To turn them on: the Attention tab of the Tower page, "Turn on notifications in this browser".', '',
        'More may be sent now: 10. The limit is 10 in any 10 minutes and 100 in any 24 hours.', '',
        'No notification was sent in the last 30 days.', '',
      ].join('\n'),
      err: '', code: 0,
    });
  });

  it('the browsers, what may still be sent, and what became of each one, newest first', async () => {
    const service = notificationService();
    const minutesAgo = (n: number): number => Date.now() - n * 60_000;
    const add = db.prepare("INSERT INTO notifications (id, at, sender, workspace_path, item_id, title, text) VALUES (?, ?, ?, NULL, NULL, ?, ?)");
    const became = db.prepare('INSERT INTO notification_shows (notification_id, browser, name, channel, state, at, reason) VALUES (?, ?, ?, ?, ?, ?, ?)');
    service.setTarget('laptop-0001', { on: true, name: 'Chrome on Mac' });
    db.prepare('UPDATE notification_targets SET added_at = ?, last_seen_at = ?').run(minutesAgo(3 * 24 * 60), minutesAgo(2));
    add.run('n1', minutesAgo(25 * 60), 'person', 'Codev', 'Never seen');
    add.run('n2', minutesAgo(8), 'manager', 'shop · main-1', 'Pressed in one, only in the page of the other');
    became.run('n2', 'laptop-0001', 'Chrome on Mac', 'browser-tab', 'pressed', minutesAgo(7), null);
    became.run('n2', 'phone-00001', 'Safari on iPhone', 'page', 'closed', minutesAgo(6), null);
    add.run('n3', minutesAgo(5), 'manager', 'Machine Manager', 'Failed in one, on its way in the other');
    became.run('n3', 'laptop-0001', 'Chrome on Mac', 'browser-tab', 'failed', minutesAgo(5), 'no permission');
    became.run('n3', 'desktop-001', 'Firefox on Linux', 'browser-tab', 'taken', minutesAgo(4), null);
    add.run('n4', minutesAgo(1), 'tower', 'Codev', 'Nobody listens');

    expect((await afx('--status')).out.split('\n')).toEqual([
      'Browsers with notifications on:',
      '  Chrome on Mac: turned on 3d ago, last seen 2m ago',
      '',
      'More may be sent now: 7. The limit is 10 in any 10 minutes and 100 in any 24 hours.',
      '',
      'The last notifications, newest first:',
      '  1m ago, from Tower: Codev', '    Nobody listens', '    waiting for a Tower page to show it',
      '  5m ago, from the Machine Manager: Machine Manager', '    Failed in one, on its way in the other',
      '    waiting for a Tower page to show it; Chrome on Mac could not show it: no permission; given to Firefox on Linux 4m ago, which has not said whether it showed it',
      '  8m ago, from the Machine Manager: shop · main-1', '    Pressed in one, only in the page of the other',
      '    pressed on Chrome on Mac 7m ago; closed on Safari on iPhone (in the page only) 6m ago',
      '  1d ago, from the person: Codev', '    Never seen', '    not shown, and no longer waiting',
      '',
    ]);

    const { out: json, code } = await afx('--status', '--json');
    expect(code).toBe(0);
    const status = JSON.parse(json) as NotificationsResponse;
    expect(status).toMatchObject({ targets: [{ name: 'Chrome on Mac' }], remaining: { tenMinutes: 7, day: 97 } });
    expect(status.recent.map(({ id, state }) => [id, state])).toEqual([['n4', 'waiting'], ['n3', 'waiting'], ['n2', 'shown'], ['n1', 'not-shown']]);
  });
});

describe('Spec 2296 — a Tower that cannot answer afx notify', () => {
  it('an older one is named, for both', async () => {
    answer = (_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    };
    for (const args of [['Look'], ['--status']]) {
      expect(await afx(...args)).toEqual({ out: '', err: expect.stringContaining('this Tower is older: its Codev has no /api/notifications. Update it, then restart Tower'), code: 1 });
    }
  });

  it('one that took the request and did not answer: it may have been sent', async () => {
    answer = (req) => void req.socket.destroy();
    expect(await afx('Look')).toEqual({ out: '', err: expect.stringContaining('so the notification may or may not have been sent. `afx notify --status` lists it if it was.'), code: 1 });
    expect((await afx('--status')).err).toContain('Tower did not answer');
  });

  it('one that is not running: nothing was sent', async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    process.env.CODEV_TOWER_PORT = String((closed.address() as AddressInfo).port);
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const { err: said, code } = await afx('Look');
    expect(code).toBe(1);
    expect(said).toContain('is it running? Start it with `afx tower start`');
    expect(said).not.toContain('may or may not');
  });

  it('one that fails says so, and is not taken for an older one', async () => {
    answer = (_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'the database is locked' }));
    };
    expect(await afx('Look')).toEqual({ out: '', err: expect.stringContaining('Tower refused: the database is locked'), code: 1 });
  });
});
