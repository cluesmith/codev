/**
 * A stub Tower for the conversation view's browser scenarios (Spec 2136, plan phases 6 and 7), served by
 * vite's dev server only when Playwright starts it (`CODEV_WEB_FIXTURES=1`), and never part of a
 * build. It answers before vite's own `/api` proxy, under the fixture pages' base
 * (`/playwright/fixture/`), where the pages' relative URLs resolve:
 *
 * - `GET api/events`: the dashboard's event stream: `connected`, then each change of the setting;
 * - `GET|PUT api/conversation-view/setting`: the setting (off until turned on, as Tower's is);
 * - `GET api/conversation/<id>/stream[?after=<cursor>]`: the conversation stream (R13.1): `hello`,
 *   `session`, the initial window (or the entries after the cursor), then whatever is pushed, and a
 *   `ping` every 15 s; with the setting off, `hello { supported: false, reason: 'setting-off' }`;
 * - `GET api/conversation/<id>/entries?before=<cursor>[&limit=<n>]`: a page back (R13.2).
 *
 * Each browser context is its own Tower: the setting, the event streams and the counts belong to the
 * `codev-stub-tower` cookie the fixture driver sets (two contexts given one cookie are two devices on
 * one Tower). A path under `t/<name>/workspace/<workspace>/` is served as if under the base: a Codev
 * Cloud Tower path and a workspace, for the per-tab key (R2.5) and the page's relative URLs.
 *
 * The scenarios' fixture driver controls it through `__stub/`:
 *
 * - `PUT __stub/conversation/<id>` `{ entries, sessionId? }`: a conversation whose record holds these;
 * - `POST __stub/conversation/<id>/events` `{ events }`: `entries` events append to the record and reach
 *   every open stream with their cursor; any other event reaches them as it is (`state` and `live` are
 *   also sent to streams that open later);
 * - `POST __stub/conversation/<id>/drop` `{ ms }`: end every open stream, and refuse new ones for `ms`;
 * - `GET __stub/streams`: `{ open, opened }`, the conversation streams this context holds open now, and
 *   the requests for one it has made.
 *
 * A cursor is the count of entries before its position.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import {
  CONVERSATION_PROTOCOL,
  CONVERSATION_WINDOW_BYTES,
  CONVERSATION_WINDOW_ITEMS,
  ConversationItemCounter,
  type ConversationEntriesPage,
  type ConversationEntry,
  type ConversationLiveEvent,
  type ConversationStateEvent,
  type ConversationStreamEvent,
  type ConversationViewSettingValue,
} from '@cluesmith/codev-types';

export const FIXTURE_BASE = '/playwright/fixture/';

interface StubConversation {
  sessionId: string;
  entries: ConversationEntry[];
  streams: Set<ServerResponse>;
  downUntil: number;
  state: ConversationStateEvent | null;
  live: ConversationLiveEvent | null;
}

const conversations = new Map<string, StubConversation>();

/** One browser context's Tower: its setting, its pages' event streams, its stream counts. */
interface StubTower {
  setting: ConversationViewSettingValue;
  events: Set<ServerResponse>;
  open: number;
  opened: number;
}

const towers = new Map<string, StubTower>();
const COOKIE = 'codev-stub-tower';
const PING_MS = 15_000;
const PREFIXED = /^\/t\/[^/]+\/workspace\/[^/]+\//;

function towerOf(req: IncomingMessage): StubTower {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '');
  const key = match === null ? '' : decodeURIComponent(match[1]);
  let tower = towers.get(key);
  if (tower === undefined) {
    tower = { setting: 'off', events: new Set(), open: 0, opened: 0 };
    towers.set(key, tower);
  }
  return tower;
}

/** Where the window or page ending at `end` starts: at most the items and bytes one window carries. */
function windowStart(entries: readonly ConversationEntry[], end: number, limit = CONVERSATION_WINDOW_ITEMS): number {
  const counter = new ConversationItemCounter('backward');
  let bytes = 0;
  let start = end;
  while (start > 0) {
    const entry = entries[start - 1];
    const size = Buffer.byteLength(JSON.stringify(entry));
    const over = counter.count + Math.max(0, counter.peek(entry)) > limit || bytes + size > CONVERSATION_WINDOW_BYTES;
    // The newest entry is always sent, as Tower's window does.
    if (over && start < end) break;
    counter.add(entry);
    bytes += size;
    start -= 1;
  }
  return start;
}

function send(res: ServerResponse, event: ConversationStreamEvent): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : JSON.parse(text);
}

function openStream(tower: StubTower, conversation: StubConversation, id: string, after: string | null, res: ServerResponse): void {
  if (Date.now() < conversation.downUntil) {
    json(res, 503, { error: 'dropped' });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  tower.open += 1;
  const ping = setInterval(() => send(res, { type: 'ping' }), PING_MS);
  res.on('close', () => {
    tower.open -= 1;
    clearInterval(ping);
  });
  send(res, { type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: true, agent: { kind: 'builder', id }, verified: true, version: '2.1.340' });
  send(res, { type: 'session', sessionId: conversation.sessionId, recordFound: true });
  const total = conversation.entries.length;
  const from = after === null ? null : Number(after);
  if (from !== null && Number.isInteger(from) && from >= 0 && from <= total) {
    send(res, { type: 'entries', sessionId: conversation.sessionId, entries: conversation.entries.slice(from), initial: false, cursor: String(total), hasEarlier: from > 0 });
  } else {
    const start = windowStart(conversation.entries, total);
    send(res, {
      type: 'entries',
      sessionId: conversation.sessionId,
      entries: conversation.entries.slice(start),
      initial: true,
      cursor: String(total),
      earliest: String(start),
      hasEarlier: start > 0,
    });
  }
  if (conversation.state !== null) send(res, conversation.state);
  if (conversation.live !== null) send(res, conversation.live);
  conversation.streams.add(res);
  res.on('close', () => conversation.streams.delete(res));
}

function pushEvents(conversation: StubConversation, events: readonly ConversationStreamEvent[]): void {
  for (const event of events) {
    if (event.type === 'entries') {
      conversation.entries.push(...event.entries);
      const forwarded: ConversationStreamEvent = { ...event, sessionId: conversation.sessionId, initial: false, cursor: String(conversation.entries.length) };
      for (const res of conversation.streams) send(res, forwarded);
      continue;
    }
    if (event.type === 'state') conversation.state = event;
    if (event.type === 'live') conversation.live = event;
    if (event.type === 'live-end') conversation.live = null;
    for (const res of conversation.streams) send(res, event);
  }
}

let eventId = 0;

function broadcast(tower: StubTower, value: ConversationViewSettingValue): void {
  eventId += 1;
  const event = { type: 'conversation-view-setting', title: 'Conversation view', body: JSON.stringify({ conversationView: value }), id: eventId };
  for (const res of tower.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://stub');
  if (!url.pathname.startsWith(FIXTURE_BASE)) return false;
  let path = url.pathname.slice(FIXTURE_BASE.length - 1);
  // A Codev Cloud Tower path and a workspace: served as the base itself, pages and modules alike.
  if (PREFIXED.test(path)) {
    path = path.replace(PREFIXED, '/');
    req.url = `${FIXTURE_BASE}${path.slice(1)}${url.search}`;
  }
  path = path.slice(1);
  const method = req.method ?? 'GET';
  const tower = towerOf(req);

  if (path === 'api/events' && method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    eventId += 1;
    res.write(`data: ${JSON.stringify({ type: 'connected', id: eventId })}\n\n`);
    tower.events.add(res);
    res.on('close', () => tower.events.delete(res));
    return true;
  }

  if (path === 'api/conversation-view/setting') {
    if (method === 'PUT') {
      const body = await readJson(req) as { conversationView?: string };
      if (body.conversationView !== 'on' && body.conversationView !== 'off') {
        json(res, 400, { error: 'conversationView must be on or off' });
        return true;
      }
      if (body.conversationView !== tower.setting) {
        tower.setting = body.conversationView;
        broadcast(tower, tower.setting);
      }
    }
    json(res, 200, { conversationView: tower.setting });
    return true;
  }

  if (path === '__stub/streams' && method === 'GET') {
    json(res, 200, { open: tower.open, opened: tower.opened });
    return true;
  }

  const api = /^api\/conversation\/([^/]+)\/(stream|entries)$/.exec(path);
  if (api !== null && method === 'GET') {
    const id = decodeURIComponent(api[1]);
    const conversation = conversations.get(id);
    if (api[2] === 'stream') {
      tower.opened += 1;
      if (tower.setting === 'off') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        send(res, { type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: false, reason: 'setting-off', verified: false });
        res.end();
        return true;
      }
      if (conversation === undefined) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        send(res, { type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: false, reason: 'not-an-agent', verified: false });
        res.end();
        return true;
      }
      openStream(tower, conversation, id, url.searchParams.get('after'), res);
      return true;
    }
    if (conversation === undefined) {
      json(res, 404, { error: 'no such conversation' });
      return true;
    }
    const before = Number(url.searchParams.get('before'));
    if (!Number.isInteger(before) || before < 0 || before > conversation.entries.length) {
      json(res, 409, { error: 'cursor-stale' });
      return true;
    }
    const limit = Number(url.searchParams.get('limit') ?? CONVERSATION_WINDOW_ITEMS);
    const start = windowStart(conversation.entries, before, Math.min(limit, CONVERSATION_WINDOW_ITEMS));
    const page: ConversationEntriesPage = { entries: conversation.entries.slice(start, before), cursor: String(start), hasEarlier: start > 0 };
    json(res, 200, page);
    return true;
  }

  const control = /^__stub\/conversation\/([^/]+)(?:\/(events|drop))?$/.exec(path);
  if (control !== null) {
    const id = decodeURIComponent(control[1]);
    const body = await readJson(req) as { entries?: ConversationEntry[]; sessionId?: string; events?: ConversationStreamEvent[]; ms?: number };
    if (control[2] === undefined && method === 'PUT') {
      const previous = conversations.get(id);
      for (const stream of previous?.streams ?? []) stream.end();
      conversations.set(id, {
        sessionId: body.sessionId ?? `session-${id}`,
        entries: [...(body.entries ?? [])],
        streams: new Set(),
        downUntil: 0,
        state: null,
        live: null,
      });
      json(res, 200, { ok: true });
      return true;
    }
    const conversation = conversations.get(id);
    if (conversation === undefined) {
      json(res, 404, { error: 'no such conversation' });
      return true;
    }
    if (control[2] === 'events' && method === 'POST') {
      pushEvents(conversation, body.events ?? []);
      json(res, 200, { ok: true, cursor: String(conversation.entries.length) });
      return true;
    }
    if (control[2] === 'drop' && method === 'POST') {
      conversation.downUntil = Date.now() + (body.ms ?? 0);
      for (const stream of conversation.streams) stream.destroy();
      conversation.streams.clear();
      json(res, 200, { ok: true });
      return true;
    }
  }
  return false;
}

/** The stub as a vite plugin: a middleware registered before vite's own, so it answers first. */
export function stubTowerPlugin(): Plugin {
  return {
    name: 'codev-stub-tower',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        handle(req, res).then(
          handled => {
            if (!handled) next();
          },
          (error: unknown) => {
            if (!res.headersSent) json(res, 500, { error: error instanceof Error ? error.message : String(error) });
            else res.end();
          },
        );
      });
    },
  };
}
