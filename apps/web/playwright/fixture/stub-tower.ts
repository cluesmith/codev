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
 * - `GET api/conversation/<id>/entries?before=<cursor>[&limit=<n>]`: a page back (R13.2);
 * - `POST api/conversation-view/explain` (Spec 2289): the next scripted answer, or 500 when none is left;
 * - `POST api/paste-image` (Spec 2337): as Tower's route: a path for a PNG, JPEG, GIF or WebP by its bytes,
 *   415 for anything else, 413 over the limit; or the next scripted failure.
 *
 * Each browser context is its own Tower: the setting, the event streams and the counts belong to the
 * `codev-stub-tower` cookie the fixture driver sets (two contexts given one cookie are two devices on
 * one Tower). A path under `t/<name>/workspace/<workspace>/` is served as if under the base: a Codev
 * Cloud Tower path and a workspace, for the per-tab key (R2.5) and the page's relative URLs.
 *
 * The scenarios' fixture driver controls it through `__stub/`:
 *
 * - `PUT __stub/conversation/<id>` `{ entries, sessionId?, recordFound?, undetermined? }`: a conversation
 *   whose record holds these; `recordFound: false`, a session whose record is not there yet (R3.9);
 *   with `undetermined: true` too, one Tower cannot determine (Issue #2252);
 * - `POST __stub/conversation/<id>/events` `{ events }`: `entries` events append to the record and reach
 *   every open stream with their cursor; any other event reaches them as it is. As Tower does, a stream
 *   that opens later is sent the session's frozen cards (`live`, then their `live-end not-recorded`;
 *   never one that only showed the fallback),
 *   every open live card (after its window) and then the state; `live-end recorded` closes a card; `session` with `recordFound: true` makes the record found, and is followed by its
 *   window;
 * - `POST __stub/conversation/<id>/drop` `{ ms }`: end every open stream, and refuse new ones for `ms`;
 * - `GET __stub/streams`: `{ open, opened }`, the conversation streams this context holds open now, and
 *   the requests for one it has made;
 * - `PUT __stub/explain` `{ answers }`: Explain is offered (`hello` says so from now on), and its next answers
 *   are these, each `{ status, body, held? }`, after any left; `POST __stub/explain/release` gives those
 *   held; `GET __stub/explain`: `{ asked }`, the commands sent, in order;
 * - `GET __stub/paste-image`: `{ uploads }`, the uploads sent, in order, each `{ type, status, path, bytes }`;
 *   `PUT __stub/paste-image` `{ failures?, hold? }`: the next uploads fail so, each `{ status, reason? }` or
 *   `dropped` (the connection ended partway through the answer); with `hold: true` none is answered from now on, until
 *   `hold: false`.
 *
 * A cursor is the count of entries before its position.
 */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import {
  CONVERSATION_PROTOCOL,
  CONVERSATION_WINDOW_BYTES,
  CONVERSATION_WINDOW_ITEMS,
  ConversationItemCounter,
  PASTE_IMAGE_MAX_BYTES,
  type ConversationEntriesPage,
  type ConversationEntry,
  type ConversationExplainRequest,
  type ConversationLiveEvent,
  type ConversationStateEvent,
  type ConversationStreamEvent,
  type ConversationViewSettingValue,
} from '@cluesmith/codev-types';
import type { UploadFailure, UploadSeen } from '../conversation/driver.js';

export const FIXTURE_BASE = '/playwright/fixture/';

interface StubConversation {
  sessionId: string;
  entries: ConversationEntry[];
  streams: Set<ServerResponse>;
  downUntil: number;
  recordFound: boolean;
  /** Issue #2252: Tower cannot tell which conversation the agent is in; sent while the record is not found. */
  undetermined: boolean;
  state: ConversationStateEvent | null;
  /** The open live cards' last events, in the order they began. */
  live: Map<string, ConversationLiveEvent>;
  /** The cards never recorded (R6.9): their last `live`, then their end, sent to every stream that opens. */
  frozen: ConversationStreamEvent[][];
}

const conversations = new Map<string, StubConversation>();

/** One browser context's Tower: its setting, its pages' event streams, its stream counts. */
interface StubTower {
  setting: ConversationViewSettingValue;
  events: Set<ServerResponse>;
  open: number;
  opened: number;
  explain: StubExplain | null;
  uploads: StubUploads;
}

/** Spec 2337: the images this Tower was sent, and how it answers the next ones. */
interface StubUploads {
  seen: UploadSeen[];
  failures: UploadFailure[];
  /** While held: what lets each waiting upload's answer go. */
  held: Array<() => void> | null;
}

/** Spec 2289: what this Tower answers a command with, and what it was asked. Null: no model to ask. */
interface StubExplain {
  answers: Array<{ status: number; body: unknown; held?: boolean }>;
  held: Array<() => void>;
  asked: string[];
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
    tower = { setting: 'off', events: new Set(), open: 0, opened: 0, explain: null, uploads: { seen: [], failures: [], held: null } };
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

/** As Tower's `CONVERSATION_NUDGE_MS`. */
const NUDGE_MS = 50;
const nudges = new Map<ServerResponse, ReturnType<typeof setTimeout>>();

/**
 * As Tower writes a stream (Spec 2136 plan phase 8): every frame of one tick in one network write
 * (uncorked before the response ends), and a comment `NUDGE_MS` after the last, since WebKit holds the
 * newest bytes of a fetched stream until more arrive.
 */
function send(res: ServerResponse, event: ConversationStreamEvent): void {
  if (res.writableCorked === 0) {
    res.cork();
    process.nextTick(() => uncork(res));
  }
  res.write(`data: ${JSON.stringify(event)}\n\n`);
  const nudge = nudges.get(res);
  if (nudge !== undefined) {
    nudge.refresh();
  } else {
    nudges.set(res, setTimeout(() => {
      nudges.delete(res);
      if (!res.writableEnded && !res.destroyed) res.write(':\n\n');
    }, NUDGE_MS));
  }
}

function uncork(res: ServerResponse): void {
  while (res.writableCorked > 0) res.uncork();
}

function endStream(res: ServerResponse): void {
  uncork(res);
  res.end();
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const text = (await readBody(req)).toString('utf8');
  return text === '' ? {} : JSON.parse(text);
}

/** What the bytes are, as Tower's route reads them (Spec 2337 R1.2): the file's extension, or null. */
function imageKind(bytes: Buffer): string | null {
  const head = bytes.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (/^GIF8[79]a/.test(head)) return 'gif';
  return /^RIFF[^]{4}WEBP/.test(head) ? 'webp' : null;
}

/** `POST api/paste-image`: kept, refused as Tower refuses, or failed as scripted; held while told to. */
async function takeUpload(uploads: StubUploads, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const upload: UploadSeen = { type: req.headers['content-type'] ?? '', status: null, path: null, bytes: null };
  uploads.seen.push(upload);
  const failure = uploads.failures.shift();
  // The page abandoned it: no answer of ours reaches it.
  res.on('close', () => {
    upload.status ??= 0;
  });
  const body = await readBody(req);
  if (uploads.held !== null) await new Promise<void>(go => uploads.held!.push(go));
  if (res.destroyed) return;
  if (failure === 'dropped') {
    // Cut partway through the answer: a connection ended before any answer makes a browser send the request
    // again by itself when it had used that connection before.
    upload.status = 0;
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{', () => res.destroy());
    return;
  }
  const answer = (status: number, said: object) => {
    upload.status = status;
    json(res, status, said);
  };
  if (failure !== undefined) {
    answer(failure.status, failure.reason === undefined ? {} : { error: failure.reason });
    return;
  }
  const kind = imageKind(body);
  if (body.length > PASTE_IMAGE_MAX_BYTES) answer(413, { error: 'Image too large' });
  else if (kind === null) answer(415, { error: 'Not an image: PNG, JPEG, GIF or WebP only' });
  else {
    upload.path = `/stub-tower/paste-images/paste-${randomUUID()}.${kind}`;
    upload.bytes = body.length;
    answer(200, { path: upload.path });
  }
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
  send(res, {
    type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: true, agent: { kind: 'builder', id }, verified: true, version: '2.1.340',
    ...(tower.explain === null ? {} : { explainCommands: true as const }),
  });
  send(res, {
    type: 'session', sessionId: conversation.sessionId, recordFound: conversation.recordFound,
    ...(conversation.undetermined && !conversation.recordFound ? { undetermined: true as const } : {}),
  });
  if (conversation.recordFound) sendWindow(res, conversation, after);
  // As Tower: the frozen cards, every open card after the window, then the state (`stream.ts`'s start).
  for (const card of conversation.frozen) for (const event of card) send(res, event);
  for (const card of conversation.live.values()) send(res, card);
  send(res, conversation.state ?? { type: 'state', activity: null, since: null, turnStart: null, needsInput: null });
  conversation.streams.add(res);
  res.on('close', () => conversation.streams.delete(res));
}

function sendWindow(res: ServerResponse, conversation: StubConversation, after: string | null): void {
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
}

function pushEvents(conversation: StubConversation, events: readonly ConversationStreamEvent[]): void {
  for (const event of events) {
    if (event.type === 'entries') {
      conversation.entries.push(...event.entries);
      const forwarded: ConversationStreamEvent = { ...event, sessionId: conversation.sessionId, initial: false, cursor: String(conversation.entries.length) };
      for (const res of conversation.streams) send(res, forwarded);
      continue;
    }
    if (event.type === 'session' && event.recordFound && !conversation.recordFound) {
      // The record appears: its window follows the session event, as Tower sends it.
      conversation.recordFound = true;
      for (const res of conversation.streams) {
        send(res, { type: 'session', sessionId: conversation.sessionId, recordFound: true });
        sendWindow(res, conversation, null);
      }
      continue;
    }
    if (event.type === 'state') conversation.state = event;
    if (event.type === 'live') conversation.live.set(event.id, event);
    if (event.type === 'live-end') {
      const last = conversation.live.get(event.id);
      // As Tower: a card that only ever showed the fallback held no reply, and is not kept (R6.9).
      if (last !== undefined && event.reason === 'not-recorded' && last.mode !== 'fallback') conversation.frozen.push([last, event]);
      conversation.live.delete(event.id);
    }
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

  if (path === 'api/conversation-view/explain' && method === 'POST') {
    const { command } = await readJson(req) as ConversationExplainRequest;
    tower.explain?.asked.push(command);
    const answer = tower.explain?.answers.shift();
    if (tower.explain === null || answer === undefined) {
      json(res, 500, { error: 'no answer scripted' });
      return true;
    }
    const give = () => json(res, answer.status, answer.body);
    if (answer.held === true) tower.explain.held.push(give);
    else give();
    return true;
  }

  if (path === 'api/paste-image' && method === 'POST') {
    await takeUpload(tower.uploads, req, res);
    return true;
  }

  if (path === '__stub/paste-image') {
    const { uploads } = tower;
    if (method === 'PUT') {
      const { failures, hold } = await readJson(req) as { failures?: UploadFailure[]; hold?: boolean };
      uploads.failures.push(...(failures ?? []));
      if (hold === true) uploads.held ??= [];
      if (hold === false) {
        const waiting = uploads.held ?? [];
        uploads.held = null;
        for (const go of waiting) go();
      }
    }
    json(res, 200, { uploads: uploads.seen });
    return true;
  }

  if (path === '__stub/explain') {
    if (method === 'PUT') {
      const { answers } = await readJson(req) as Pick<StubExplain, 'answers'>;
      tower.explain ??= { answers: [], held: [], asked: [] };
      tower.explain.answers.push(...answers);
    }
    json(res, 200, { asked: tower.explain?.asked ?? [] });
    return true;
  }

  if (path === '__stub/explain/release' && method === 'POST') {
    for (const give of tower.explain?.held.splice(0) ?? []) give();
    json(res, 200, { ok: true });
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
        endStream(res);
        return true;
      }
      if (conversation === undefined) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        send(res, { type: 'hello', protocol: CONVERSATION_PROTOCOL, supported: false, reason: 'not-an-agent', verified: false });
        endStream(res);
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
    const body = await readJson(req) as {
      entries?: ConversationEntry[];
      sessionId?: string;
      recordFound?: boolean;
      undetermined?: boolean;
      events?: ConversationStreamEvent[];
      ms?: number;
    };
    if (control[2] === undefined && method === 'PUT') {
      const previous = conversations.get(id);
      for (const stream of previous?.streams ?? []) endStream(stream);
      conversations.set(id, {
        sessionId: body.sessionId ?? `session-${id}`,
        entries: [...(body.entries ?? [])],
        streams: new Set(),
        downUntil: 0,
        recordFound: body.recordFound ?? true,
        undetermined: body.undetermined === true,
        state: null,
        live: new Map(),
        frozen: [],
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
