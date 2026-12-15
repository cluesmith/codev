/**
 * Spec 2296: the five notification routes, through Tower's real request handler behind a real HTTP server
 * and the real key and Host check (the local key mocked). The service is the real one on a real `global.db`
 * schema; the running workspaces and their Decisions files are the test's.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOWER_KEY_HEADER, type NotificationsResponse } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DecisionsFileRead } from '../servers/decisions/parse-cache.js';
import { parseDecisions, toDecisionsDocument } from '../servers/decisions/parse.js';
import type { RouteContext } from '../servers/tower-routes.js';
import { attentionItemCode } from '../utils/attention-item-code.js';

const TEST_KEY = 'a'.repeat(64);
vi.mock('@cluesmith/codev-core/auth', () => ({ ensureLocalKey: vi.fn(() => TEST_KEY), readLocalKey: vi.fn(() => TEST_KEY) }));

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { MAX_NOTIFICATION_BODY_BYTES } = await import('../servers/notification-routes.js');
const { NOTIFY_WAIT_MS, startNotifications, stopNotifications } = await import('../servers/notifications.js');

const SHOP = '/w/shop';
const CODE = attentionItemCode(SHOP, 'main-1');
const LAPTOP = 'laptop-0001';
const TAKE = { browser: LAPTOP, name: 'Chrome on Mac', as: 'browser-tab' };

const ctx = {
  log: vi.fn(),
  port: 4567,
  version: '9.8.7',
  startedAt: '2026-12-14T00:00:00.000Z',
  templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist',
  hasReactDashboard: false,
  getShellperManager: () => null,
  broadcastNotification: vi.fn(),
  addSseClient: vi.fn(() => true),
  removeSseClient: vi.fn(),
} as unknown as RouteContext;

let db: Database.Database;
let server: http.Server;
let port: number;
let open: DecisionsFileRead;

interface Answer { status: number; json: Record<string, unknown> | null }

function call(method: string, target: string, body?: unknown, opts: { headers?: Record<string, string>; keyed?: boolean } = {}): Promise<Answer> {
  const headers: Record<string, string> = { ...(opts.keyed === false ? {} : { [TOWER_KEY_HEADER]: TEST_KEY }), ...opts.headers };
  const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  if (payload !== undefined) headers['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json: Answer['json'] = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const refusal = (code: string, message: unknown = expect.any(String)) => ({ ok: false, code, message });
const turnOn = (browser = LAPTOP) => call('PUT', `/api/notifications/targets/${browser}`, { on: true, name: 'Chrome on Mac' });
/** Start a send; resolves once Tower has recorded it, with its answer still to come. */
async function sending(body: unknown): Promise<{ id: string; answer: Promise<Answer> }> {
  const answer = call('POST', '/api/notifications', body);
  for (;;) {
    const recent = ((await call('GET', '/api/notifications')).json as unknown as NotificationsResponse).recent;
    if (recent.length > 0) return { id: recent[0].id, answer };
  }
}

beforeAll(async () => {
  resetExpectedKeyCache();
  server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  vi.clearAllMocks();
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  const { ruledMarkdown: _ruled, ...document } = toDecisionsDocument(
    parseDecisions('# Decisions\n\n_Zone: PT_\n\n## Open\n\n### main-1 · 2026-12-14 9:45 am PT · Ship the cover?\n\n- **Context:** it is ready.\n\n**Your word:** `yes` / `no`\n\n## Ruled\n'),
    'decisions.md',
  );
  open = { hasFile: true, filePath: 'decisions.md', open: document, reason: null };
  startNotifications({
    db: () => db,
    now: () => Date.now(),
    running: () => [SHOP],
    decisions: async (paths) => paths.map(() => open),
    threads: (workspacePath) => ({ db, workspacePath, architects: () => ['main'], workspaceName: () => 'shop' }),
    stuck: async (paths) => paths.map(() => []),
    names: () => () => 'shop',
    managerState: () => 'running',
    setting: () => ({ on: true }),
    announce: (event) => ctx.broadcastNotification(event),
    log: (level, message) => ctx.log(level, message),
  });
});
afterEach(() => {
  stopNotifications();
  vi.useRealTimers();
  db.close();
});

describe('Spec 2296 — POST /api/notifications', () => {
  it('answers once a browser has shown it, well before 5 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await turnOn();
    const { id, answer } = await sending({ from: 'manager', item: CODE, text: 'The cover is ready' });
    await vi.advanceTimersByTimeAsync(1000);
    const taken = await call('POST', '/api/notifications/take', TAKE);
    expect(taken).toEqual({
      status: 200,
      json: { notifications: [{ id, at: expect.any(String), title: 'shop · main-1', text: 'The cover is ready', workspace: SHOP, item: 'main-1' }], manager: 'listening' },
    });
    expect(await call('POST', `/api/notifications/${id}/report`, { browser: LAPTOP, state: 'shown' })).toEqual({ status: 200, json: { ok: true } });
    expect(await answer).toEqual({ status: 200, json: { ok: true, id, state: 'shown', shown: [{ name: 'Chrome on Mac', channel: 'browser-tab' }], targets: 1 } });
  });

  it('answers "waiting" after 5 s with no report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { id, answer } = await sending({ from: 'person', text: 'Look' });
    await vi.advanceTimersByTimeAsync(NOTIFY_WAIT_MS);
    expect(await answer).toEqual({ status: 200, json: { ok: true, id, state: 'waiting', shown: [], targets: 0 } });
  });

  it('refuses what it cannot act on, in its own words, and records none of it', async () => {
    const refused: Array<[unknown, string]> = [
      [{ from: 'manager' }, 'A notification needs a text, an item, or both.'],
      [{ text: 'Look' }, '`from` must be one of: manager, person.'],
      [{ text: 'Look', from: 'tower' }, '`from` must be one of: manager, person.'],
      [{ text: 7, from: 'manager' }, '`text` must be a string.'],
      [{ item: 7, from: 'manager' }, '`item` must be a string.'],
      ['not json', 'The request body is not JSON.'],
      ['[]', 'The request body is not a JSON object.'],
      ['null', 'The request body is not a JSON object.'],
      [{ text: 'x'.repeat(MAX_NOTIFICATION_BODY_BYTES), from: 'manager' }, 'The request is larger than 64 KB.'],
    ];
    for (const [body, message] of refused) {
      expect(await call('POST', '/api/notifications', body), message).toEqual({ status: 400, json: refusal('invalid', message) });
    }
    expect(await call('POST', '/api/notifications', { from: 'manager', item: '00000000' })).toEqual({ status: 409, json: refusal('item-not-open') });
    expect(db.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });
    expect(ctx.broadcastNotification).not.toHaveBeenCalled();
  });

  it('refuses a code that two items share', async () => {
    const [item] = open.open!.items;
    // An item the file gives a request's id, and that request, are two under one code.
    db.prepare("INSERT INTO attention_thread (workspace_path, item_id, number, kind, agent, text, at, request_id, message_id) VALUES (?, 'request.0a1b2c3d', 1, 'question', 'main', 'Look', 1, 'p', 'm')").run(SHOP);
    open = { ...open, open: { ...open.open!, items: [{ ...item, id: 'request.0a1b2c3d' }] } };
    expect(await call('POST', '/api/notifications', { from: 'manager', item: attentionItemCode(SHOP, 'request.0a1b2c3d') })).toEqual({ status: 409, json: refusal('item-ambiguous') });
  });

  it('refuses the 11th, with when the next may be sent', async () => {
    const at = Date.now();
    const add = db.prepare("INSERT INTO notifications (id, at, sender, title, text) VALUES (?, ?, 'person', 't', 'x')");
    for (let i = 0; i < 10; i++) add.run(`n${i}`, at);
    expect(await call('POST', '/api/notifications', { from: 'manager', text: 'Look' })).toEqual({
      status: 429, json: { ...refusal('rate-limited', expect.stringContaining('The next may be sent in 10 minutes.')), retryAt: new Date(at + 10 * 60_000).toISOString() },
    });
  });

  it('is refused through the tunnel; the other four are served there', async () => {
    const tunnel = { headers: { [TUNNEL_PROXY_HEADER]: '1' } };
    expect(await call('POST', '/api/notifications', { from: 'person', text: 'Look' }, tunnel)).toEqual({
      status: 403, json: refusal('not-allowed', "Sending a notification is done on this Tower's own machine, not through Codev Cloud."),
    });
    expect((await call('GET', '/api/notifications', undefined, tunnel)).status).toBe(200);
    expect((await call('PUT', `/api/notifications/targets/${LAPTOP}`, { on: true, name: 'Chrome on Mac' }, tunnel)).status).toBe(200);
    expect((await call('POST', '/api/notifications/take', TAKE, tunnel)).status).toBe(200);
    expect((await call('POST', '/api/notifications/n1/report', { browser: LAPTOP, state: 'shown' }, tunnel)).json).toEqual(refusal('invalid', 'This browser was not given that notification.'));
  });

  it('has no words in the event or in the log', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { answer } = await sending({ from: 'manager', item: CODE, text: 'Secret words' });
    await vi.advanceTimersByTimeAsync(NOTIFY_WAIT_MS);
    await answer;
    expect(ctx.broadcastNotification).toHaveBeenCalledTimes(1);
    const said = JSON.stringify([vi.mocked(ctx.broadcastNotification).mock.calls, vi.mocked(ctx.log).mock.calls]);
    expect(said).toContain(CODE);
    expect(said).not.toContain('Secret');
    expect(said).not.toContain('cover');
  });
});

describe('Spec 2296 — the page\'s routes', () => {
  it('turn a browser on and off; only then is it given the browser\'s own', async () => {
    expect(await call('POST', '/api/notifications/take', TAKE)).toEqual({ status: 409, json: refusal('target-off', 'This browser does not have notifications on.') });
    expect(await turnOn()).toEqual({ status: 200, json: { ok: true, on: true } });
    expect(await call('POST', '/api/notifications/take', TAKE)).toEqual({ status: 200, json: { notifications: [], manager: 'listening' } });
    expect((await call('GET', '/api/notifications')).json).toEqual({
      targets: [{ name: 'Chrome on Mac', channel: 'browser-tab', addedAt: expect.any(String), lastSeenAt: expect.any(String) }],
      recent: [],
      remaining: { tenMinutes: 10, day: 100 },
    });
    // A page turns off a browser without saying its name; one that is off already stays so.
    for (let i = 0; i < 2; i++) expect(await call('PUT', `/api/notifications/targets/${LAPTOP}`, { on: false })).toEqual({ status: 200, json: { ok: true, on: false } });
    expect((await call('POST', '/api/notifications/take', TAKE)).status).toBe(409);
    expect((await call('POST', '/api/notifications/take', { ...TAKE, as: 'page' })).status).toBe(200);
  });

  it('refuse what they cannot act on', async () => {
    const refused: Array<[string, string, unknown, string]> = [
      ['PUT', '/api/notifications/targets/short', { on: true, name: 'Chrome' }, "A browser's id is 8 to 64 letters, digits and dashes."],
      ['PUT', `/api/notifications/targets/${LAPTOP}`, { on: 'yes', name: 'Chrome' }, '`on` must be true or false.'],
      ['PUT', `/api/notifications/targets/${LAPTOP}`, { on: true }, '`name` must say which browser this is.'],
      ['POST', '/api/notifications/take', { ...TAKE, browser: undefined }, "A browser's id is 8 to 64 letters, digits and dashes."],
      ['POST', '/api/notifications/take', { ...TAKE, name: ' \n' }, '`name` must say which browser this is.'],
      ['POST', '/api/notifications/take', { ...TAKE, as: 'phone' }, '`as` must be one of: browser-tab, page.'],
      ['POST', '/api/notifications/n1/report', { browser: LAPTOP, state: 'taken' }, '`state` must be one of: shown, failed, pressed, closed.'],
      ['POST', '/api/notifications/n1/report', { browser: LAPTOP, state: 'failed', reason: 7 }, '`reason` must be a string.'],
    ];
    for (const [method, target, body, message] of refused) {
      expect(await call(method, target, body), `${target} ${message}`).toEqual({ status: 400, json: refusal('invalid', message) });
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM notification_targets').get()).toEqual({ n: 0 });
  });

  it('are all behind the local key', async () => {
    const all: Array<[string, string]> = [
      ['GET', '/api/notifications'], ['POST', '/api/notifications'], ['POST', '/api/notifications/take'],
      ['PUT', `/api/notifications/targets/${LAPTOP}`], ['POST', '/api/notifications/n1/report'],
    ];
    for (const [method, target] of all) expect((await call(method, target, method === 'GET' ? undefined : {}, { keyed: false })).status, target).toBe(401);
  });

  it('answer 500, not an empty list, when what waits cannot be read', async () => {
    await turnOn();
    db.exec('DROP TABLE notifications');
    expect((await call('POST', '/api/notifications/take', TAKE)).status).toBe(500);
    expect((await call('GET', '/api/notifications')).status).toBe(500);
  });
});

describe('Spec 2296 — POST /api/notify', () => {
  it('answers and broadcasts as before, and records nothing', async () => {
    expect(await call('POST', '/api/notify', { type: 'info', title: 'A title', body: 'Words', workspace: SHOP })).toEqual({ status: 200, json: { success: true } });
    expect(ctx.broadcastNotification).toHaveBeenCalledWith({ type: 'info', title: 'A title', body: 'Words', workspace: SHOP });
    expect(db.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 0 });
  });
});
