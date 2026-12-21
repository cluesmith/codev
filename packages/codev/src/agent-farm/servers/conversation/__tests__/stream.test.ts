/**
 * Spec 2136, phase 3: the conversation stream and the entries route (R3, R13.1, R13.2), in process.
 *
 * The routes are served by a local HTTP server and read with `fetch`, as the page reads them, over
 * the real agent-state store, setting store and record reader, with records invented and written to
 * a temporary Claude home. Only Tower's terminal table is a stub (`ConversationAgentDirectory`'s
 * deps). Covers each `hello`, the order of the first events, the tail, state, session following,
 * reconnecting by cursor (also while the record grows), reset on truncation and replacement, misfit
 * (and its one warning, without text), an unreadable record, the setting turned off mid-stream,
 * ping, the stream cap, a page that stops reading (the queue's bound), SC1.1's counters with the
 * setting off, and SC1.5 over the wire.
 *
 * Spec 2245: the same streams and entries route built over the Machine Manager's lookup and the
 * machine-scope store, served on their own route here (`/m/`), as Tower serves them at the root.
 */

import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  ConversationEntriesEvent,
  ConversationEntriesPage,
  ConversationLiveEndEvent,
  ConversationLiveEvent,
  ConversationStreamEvent,
} from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import { encodeClaudeProjectDir } from '../../../utils/claude-session-discovery.js';
import { SessionLineage } from '../../../utils/session-lineage.js';
import { MACHINE_SCOPE_KEY, MachineManagerAgentState } from '../../agent-state/machine-scope.js';
import { AGENT_LIFECYCLE_EVENT, AGENT_STATE_CHANGED, ASK_DRAWN_MS, AgentStateStore } from '../../agent-state/store.js';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { ConversationAgentDirectory, AGENT_MEMO_MS } from '../agents.js';
import { LiveCards } from '../live/tracker.js';
import { COLS, ROWS, draw, turnScreen } from '../live/__tests__/screens.js';
import { SessionScreen } from '../../../../terminal/session-screen.js';
import { createConversationCounters, type ConversationCounters } from '../counters.js';
import { handleConversationEntries } from '../entries-route.js';
import { MachineManagerAgentLookup } from '../machine-agent.js';
import { encodeCursor, RecordReaderRegistry } from '../record-reader.js';
import { followAgentSession } from '../session-record.js';
import { ConversationViewSettingStore } from '../setting.js';
import { CONVERSATION_STREAM_QUEUE_BYTES, ConversationStreams, RECORD_UNREADABLE, type ConversationDeps } from '../stream.js';
import { LIVE_TEXT_CAP_BYTES } from '../live/hold.js';

const WS = '/work/project';
const OTHER_WS = '/work/other';
const VERSION = '2.1.340';
const SESSION = '5e55a0b1-2136-4c3d-9e8f-000000000001';
const SESSION_2 = '5e55a0b1-2136-4c3d-9e8f-000000000002';
const BUILDER_SESSION = '5e55a0b1-2136-4c3d-9e8f-0000000000b1';
const BUILDER_SESSION_2 = '5e55a0b1-2136-4c3d-9e8f-0000000000b2';
const MARKER_SESSION = 'f1e2d3c4-2136-4a5b-8c7d-0000000005c1';
const BUILDER_CWD = `${WS}/.builders/spir-9`;

const at = '2026-12-09T00:00:00.000Z';
const prompt = (n: number | string) => ({ type: 'user', uuid: `p-${n}`, timestamp: at, version: VERSION, message: { role: 'user', content: `Prompt ${n}` } });
const reply = (n: number | string) => ({ type: 'assistant', uuid: `r-${n}`, timestamp: at, version: VERSION, message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text: `Reply ${n}` }] } });
/** A conversation entry that does not fit (its content is neither text nor blocks), carrying text that must never be logged. */
const misshapen = (n: number) => ({ type: 'user', uuid: `bad-${n}`, timestamp: at, version: VERSION, message: { role: 'user', content: { secret: `XMISFIT-${n}` } } });
const lines = (...entries: object[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');
/** Symbolic links need privileges on Windows. */
const links = process.platform === 'win32' ? it.skip : it;

let dir: string;
let home: string;
let logs: string[];
let db: Database.Database;
let setting: ConversationViewSettingStore;
let store: AgentStateStore;
let counters: ConversationCounters;
let registry: RecordReaderRegistry;
let deps: ConversationDeps;
let streams: ConversationStreams;
let server: http.Server;
let base: string;
let clock: number;
let directoryNow: number;
let files: Map<string, string>;
let opened: Stream[];
/** Each stream's response, as Tower writes it. */
let responses: http.ServerResponse[];
/** Set by a test to stand a road of its own between Tower and the page (issue #2508); before Tower writes. */
let shapeResponse: ((res: http.ServerResponse) => void) | null = null;
/** The Machine Manager's streams and their deps (Spec 2245), served under `/m/`; set by its own tests. */
let machineDeps: ConversationDeps | null = null;
let machineStreams: ConversationStreams | null = null;

/** The terminal table: each workspace's terminals, and each terminal's session and harness. */
const terminals: Record<string, WorkspaceTerminals> = {};
const sessions = new Map<string, { command: string; launchArgs: string[]; cwd: string; harness: string | null }>();

function projectDir(cwd: string): string {
  return join(home, 'projects', encodeClaudeProjectDir(cwd));
}

function recordPath(sessionId: string, cwd: string = WS): string {
  return join(projectDir(cwd), `${sessionId}.jsonl`);
}

function writeRecord(sessionId: string, text: string, cwd: string = WS): string {
  mkdirSync(projectDir(cwd), { recursive: true });
  const path = recordPath(sessionId, cwd);
  writeFileSync(path, text);
  return path;
}

/** A lifecycle report for an architect, with a hook time after every earlier one. */
function report(name: string, sessionId: string, event: 'session-started' | 'turn-started' | 'turn-ended', record?: string): void {
  clock += 1;
  store.apply(WS, name, {
    agent: { kind: 'architect', workspacePath: WS, name },
    sessionId,
    event,
    at: clock,
    ...(record === undefined ? {} : { record }),
  });
}

function buildDeps(overrides: Partial<ConversationDeps> = {}): ConversationDeps {
  const directory = new ConversationAgentDirectory({
    entryOf: workspacePath => terminals[workspacePath],
    workspaces: () => Object.keys(terminals),
    sessionOf: terminalId => sessions.get(terminalId),
    harnessOf: session => (session as unknown as { harness: string | null }).harness,
    architectSessionId: () => null,
    readFile: path => {
      const text = files.get(path);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    normalizeWorkspace: path => path,
    now: () => directoryNow,
  });
  return {
    setting,
    agents: directory,
    store,
    registry,
    claudeHome: home,
    counters,
    log: (level, message) => logs.push(`${level} ${message}`),
    pingMs: 60_000,
    sessionCheckMs: 50,
    ...overrides,
  };
}

/** Wait for `condition`, checking every 10 ms, at most `timeoutMs`. */
async function waitUntil(condition: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (condition()) return true;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return condition();
}

function serve(made: ConversationDeps): void {
  deps = made;
  streams?.stop();
  streams = new ConversationStreams(deps);
}

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2136-stream-')));
  home = join(dir, 'claude-home');
  mkdirSync(join(home, 'projects'), { recursive: true });
  logs = [];
  opened = [];
  responses = [];
  shapeResponse = null;
  files = new Map();
  clock = Date.now();
  directoryNow = 1_000_000;
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  setting = new ConversationViewSettingStore(() => db);
  setting.set('on');
  store = new AgentStateStore();
  counters = createConversationCounters();
  registry = new RecordReaderRegistry({
    log: (level, message) => logs.push(`${level} ${message}`),
    claudeHome: home,
    counters,
    limits: { pollMs: 20, idleStopMs: 100 },
  });

  terminals[WS] = {
    architects: new Map([['main', 't-main'], ['architect-2', 't-arch2']]),
    builders: new Map([['SPIR-9', 't-builder'], ['codex-1', 't-codex']]),
    shells: new Map([['shell-1', 't-shell']]),
    fileTabs: new Map(),
  };
  terminals[OTHER_WS] = {
    architects: new Map([['main', 't-other-main']]),
    builders: new Map(),
    shells: new Map(),
    fileTabs: new Map(),
  };
  sessions.clear();
  sessions.set('t-main', { command: 'claude', launchArgs: [], cwd: WS, harness: 'claude' });
  sessions.set('t-arch2', { command: 'claude', launchArgs: [], cwd: WS, harness: 'claude' });
  sessions.set('t-builder', { command: '', launchArgs: [], cwd: BUILDER_CWD, harness: 'claude' });
  sessions.set('t-codex', { command: 'codex', launchArgs: [], cwd: `${WS}/.builders/codex-1`, harness: 'codex' });
  sessions.set('t-shell', { command: 'bash', launchArgs: [], cwd: WS, harness: null });
  sessions.set('t-other-main', { command: 'claude', launchArgs: [], cwd: OTHER_WS, harness: 'claude' });

  serve(buildDeps());
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = url.pathname.match(/^\/(a|b|m)\/conversation\/([^/]+)\/(stream|entries)$/);
    if (match === null) {
      res.writeHead(404).end();
      return;
    }
    if (match[1] === 'm') {
      // The Machine Manager's route: its own streams and deps, given a scope that names no workspace.
      if (machineStreams === null || machineDeps === null) {
        res.writeHead(503).end();
        return;
      }
      if (match[3] === 'stream') {
        responses.push(res);
        void machineStreams.handle(req, res, MACHINE_SCOPE_KEY, match[2], url);
      }
      else void handleConversationEntries(req, res, machineDeps, MACHINE_SCOPE_KEY, match[2], url);
      return;
    }
    const workspacePath = match[1] === 'a' ? WS : OTHER_WS;
    if (match[3] === 'stream') {
      responses.push(res);
      shapeResponse?.(res);
      void streams.handle(req, res, workspacePath, match[2], url);
    }
    else void handleConversationEntries(req, res, deps, workspacePath, match[2], url);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const stream of opened) stream.close();
  streams.stop();
  registry.stopAll();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// --- reading a stream as the page does ---

interface Stream {
  status: number;
  contentType: string | null;
  events: ConversationStreamEvent[];
  /** Every byte received. */
  raw: string;
  ended: boolean;
  /** The next event not yet taken, waiting up to `timeoutMs` for it. */
  next(timeoutMs?: number): Promise<ConversationStreamEvent>;
  /** Take events until one matches; returns it. */
  until(match: (event: ConversationStreamEvent) => boolean, timeoutMs?: number): Promise<ConversationStreamEvent>;
  /** Wait for the stream to end. */
  end(timeoutMs?: number): Promise<void>;
  close(): void;
}

async function openStream(path: string): Promise<Stream> {
  const controller = new AbortController();
  const res = await fetch(`${base}${path}`, { signal: controller.signal });
  let taken = 0;
  let wake: (() => void) | null = null;
  const stream: Stream = {
    status: res.status,
    contentType: res.headers.get('content-type'),
    events: [],
    raw: '',
    ended: false,
    async next(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (taken >= stream.events.length) {
        if (stream.ended) throw new Error(`stream ended; events: ${JSON.stringify(stream.events.map(e => e.type))}`);
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`no event within ${timeoutMs} ms; events: ${JSON.stringify(stream.events.map(e => e.type))}`);
        await new Promise<void>(resolve => {
          wake = resolve;
          setTimeout(resolve, Math.min(left, 50));
        });
      }
      return stream.events[taken++];
    },
    async until(match, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const event = await stream.next(Math.max(1, deadline - Date.now()));
        if (match(event)) return event;
      }
    },
    async end(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (!stream.ended) {
        if (Date.now() > deadline) throw new Error('stream did not end');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    },
    close: () => controller.abort(),
  };
  opened.push(stream);
  if (res.body === null) {
    stream.ended = true;
    return stream;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        stream.raw += text;
        buffer += text;
        let split = buffer.indexOf('\n\n');
        while (split !== -1) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const data = frame.split('\n').find(line => line.startsWith('data: '));
          if (data !== undefined) stream.events.push(JSON.parse(data.slice('data: '.length)) as ConversationStreamEvent);
          split = buffer.indexOf('\n\n');
        }
        (wake as (() => void) | null)?.();
      }
    } catch {
      // aborted
    } finally {
      stream.ended = true;
    }
  })();
  return stream;
}

const streamPath = (terminalId: string, after?: string, workspace: 'a' | 'b' | 'm' = 'a') =>
  `/${workspace}/conversation/${terminalId}/stream${after === undefined ? '' : `?after=${encodeURIComponent(after)}`}`;

async function page(terminalId: string, query: string, workspace: 'a' | 'b' | 'm' = 'a'): Promise<{ status: number; body: unknown; raw: string }> {
  const res = await fetch(`${base}/${workspace}/conversation/${terminalId}/entries${query}`);
  const raw = await res.text();
  return { status: res.status, body: raw === '' ? undefined : JSON.parse(raw), raw };
}

function uuids(event: ConversationStreamEvent | ConversationEntriesPage): string[] {
  return 'entries' in event ? event.entries.map(entry => entry.uuid) : [];
}

function isEntries(event: ConversationStreamEvent): event is ConversationEntriesEvent {
  return event.type === 'entries';
}

/** The first events of a stream of a supported agent: hello, session, and (with a record) its window. */
async function firstEvents(stream: Stream): Promise<{ hello: ConversationStreamEvent; session: ConversationStreamEvent; window?: ConversationEntriesEvent }> {
  const hello = await stream.next();
  const session = await stream.next();
  if (session.type !== 'session' || !session.recordFound) return { hello, session };
  const window = await stream.next();
  if (!isEntries(window)) throw new Error(`expected a window, got ${window.type}`);
  return { hello, session, window };
}

// --- the tests ---

describe('hello', () => {
  it('with the setting off says setting-off and ends, and Tower does no view work (SC1.1)', async () => {
    setting.set('off');
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    report('main', SESSION, 'turn-started', recordPath(SESSION));

    const stream = await openStream(streamPath('t-main'));
    expect(stream.status).toBe(200);
    expect(stream.contentType).toBe('text/event-stream');
    expect(await stream.next()).toEqual({ type: 'hello', protocol: 1, supported: false, reason: 'setting-off', verified: false });
    await stream.end();
    expect(stream.events).toHaveLength(1);

    const earlier = await page('t-main', `?before=${encodeCursor({ sessionId: SESSION, identity: { dev: 1n, ino: 1n }, offset: 0 })}`);
    expect(earlier.status).toBe(403);

    expect(counters).toEqual(createConversationCounters());
    expect(registry.size).toBe(0);
  });

  it('for a shell says not-an-agent and ends', async () => {
    const stream = await openStream(streamPath('t-shell'));
    expect(await stream.next()).toEqual({ type: 'hello', protocol: 1, supported: false, reason: 'not-an-agent', verified: false });
    await stream.end();
    expect(counters.streamsOpened).toBe(0);
  });

  it('for a Codex builder that has not reported: hello, then its session not known (Spec 2410, R2.4, R5.1)', async () => {
    const stream = await openStream(streamPath('t-codex'));
    expect(await stream.next()).toEqual({
      type: 'hello', protocol: 1, supported: true, agent: { kind: 'builder', id: 'codex-1' }, verified: false,
    });
    expect(await stream.next()).toEqual({ type: 'session', sessionId: null, recordFound: false });
  });

  it('is a 404 for a terminal of another workspace, or none', async () => {
    expect((await openStream(streamPath('t-other-main'))).status).toBe(404);
    expect((await openStream(streamPath('t-main', undefined, 'b'))).status).toBe(404);
    expect((await openStream(streamPath('t-nothing'))).status).toBe(404);
  });

  it('for a Claude Code agent names it, its version and whether the contract check passed it', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const unverified = await openStream(streamPath('t-main'));
    expect(await unverified.next()).toEqual({
      type: 'hello', protocol: 1, supported: true, agent: { kind: 'architect', id: 'main' }, verified: false, version: VERSION,
    });

    serve(buildDeps({ isVerified: version => version === VERSION }));
    const verified = await openStream(streamPath('t-main'));
    expect(await verified.next()).toMatchObject({ type: 'hello', supported: true, verified: true, version: VERSION });
  });
});

describe('the first events, and the tail', () => {
  it('sends hello, session, the latest window, then state, then new entries as they are written', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1), prompt(2), reply(2)));
    report('main', SESSION, 'session-started', recordPath(SESSION));

    const stream = await openStream(streamPath('t-main'));
    const { hello, session, window } = await firstEvents(stream);
    expect(hello.type).toBe('hello');
    expect(session).toEqual({ type: 'session', sessionId: SESSION, recordFound: true, verified: false, version: VERSION });
    expect(window).toMatchObject({ type: 'entries', sessionId: SESSION, initial: true, hasEarlier: false });
    expect(uuids(window!)).toEqual(['p-1', 'r-1', 'p-2', 'r-2']);
    expect(typeof window!.cursor).toBe('string');
    expect(typeof window!.earliest).toBe('string');
    expect(await stream.next()).toEqual({ type: 'state', activity: 'idle', since: clock, turnStart: null, turnBegan: null, needsInput: null });
    expect(counters.streamsOpened).toBe(1);

    appendFileSync(recordPath(SESSION), lines(prompt(3)));
    const tail = await stream.until(isEntries);
    expect(tail).toMatchObject({ type: 'entries', sessionId: SESSION, initial: false, hasEarlier: false });
    expect(uuids(tail)).toEqual(['p-3']);
    expect((tail as ConversationEntriesEvent).cursor).not.toBe(window!.cursor);
  });

  it('a line written in two parts is sent once it is whole', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    const whole = lines(prompt(2));
    appendFileSync(recordPath(SESSION), whole.slice(0, 20));
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(stream.events.filter(isEntries)).toHaveLength(1);
    appendFileSync(recordPath(SESSION), whole.slice(20));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-2']);
  });

  it('sends state whenever the agent\'s stored activity changes, and not when nothing served moved', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.next()).toMatchObject({ type: 'state', activity: 'idle' });

    report('main', SESSION, 'turn-started');
    const working = clock;
    expect(await stream.until(event => event.type === 'state')).toEqual({ type: 'state', activity: 'working', since: working, turnStart: working, turnBegan: working, needsInput: null });
    clock += 1;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'needs-input', at: clock, needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } });
    expect(await stream.until(event => event.type === 'state')).toEqual({
      type: 'state', activity: 'needs-input', since: clock, turnStart: working, turnBegan: working, needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' },
    });
    // A tool call while already working moves only the report time: no state event.
    report('main', SESSION, 'turn-started');
    const resumed = clock;
    clock += 1;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'tool-activity', at: clock });
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'working', since: resumed });
    await new Promise(resolve => setTimeout(resolve, 100));
    // idle at connect, working, needs-input, working again; the tool call added none.
    expect(stream.events.filter(event => event.type === 'state').map(event => (event as { activity: string }).activity))
      .toEqual(['idle', 'working', 'needs-input', 'working']);
  });

  it('sends idle, with the background work beside it, for a turn that ended leaving a task running (Issue #2336)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'turn-started', recordPath(SESSION));
    clock += 1;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'turn-ended', backgroundWork: true, at: clock });
    const ended = clock;
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.next()).toEqual({ type: 'state', activity: 'idle', since: ended, turnStart: null, turnBegan: null, needsInput: null, backgroundWork: true });
  });

  it('sends an ask its screen shows to be past as working, then idle, and the ask again when its prompt is seen (Spec 2294)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    report('main', SESSION, 'turn-started');
    const turn = clock;
    clock += 1;
    const asked = clock;
    const needsInput = { kind: 'permission', tool: 'Bash', summary: 'ls' } as const;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'needs-input', at: asked, needsInput });
    const ask = { type: 'state', activity: 'needs-input', since: asked, turnStart: turn, turnBegan: turn, needsInput };
    expect(await stream.until(event => event.type === 'state' && event.activity === 'needs-input')).toEqual(ask);

    const drawn = asked + ASK_DRAWN_MS;
    for (const at of [drawn, drawn + 1_000]) store.inputBoxRead(WS, 'main', { back: true, idle: false }, at);
    expect(await stream.until(event => event.type === 'state')).toEqual({ type: 'state', activity: 'working', since: drawn, turnStart: turn, turnBegan: turn, needsInput: null });
    for (const at of [drawn + 2_000, drawn + 3_000]) store.inputBoxRead(WS, 'main', { back: true, idle: true }, at);
    expect(await stream.until(event => event.type === 'state')).toEqual({ type: 'state', activity: 'idle', since: drawn + 2_000, turnStart: null, turnBegan: null, needsInput: null });
    store.inputBoxRead(WS, 'main', { back: false }, drawn + 4_000);
    expect(await stream.until(event => event.type === 'state')).toEqual(ask);
  });

  it('carries the turn\'s start through a needs-input episode, and drops it when the turn ends (R7.1)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.next()).toMatchObject({ type: 'state', activity: 'idle', turnStart: null });

    report('main', SESSION, 'turn-started');
    const turn = clock;
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'working', since: turn, turnStart: turn });
    clock += 1;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'needs-input', at: clock, needsInput: { kind: 'permission', tool: 'Bash', summary: 'ls' } });
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'needs-input', turnStart: turn });
    // Answered: working again from a new time, in the same turn.
    clock += 1;
    const again = clock;
    store.apply(WS, 'main', { agent: { kind: 'architect', workspacePath: WS, name: 'main' }, sessionId: SESSION, event: 'tool-activity', at: clock });
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'working', since: again, turnStart: turn });
    clock += 1;
    report('main', SESSION, 'turn-ended');
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'idle', turnStart: null });
  });

  it('keeps when the turn began when a line typed while the agent works is reported as a prompt (issue #2340)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.next()).toMatchObject({ type: 'state', activity: 'idle', turnStart: null, turnBegan: null });

    report('main', SESSION, 'turn-started');
    const turn = clock;
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'working', since: turn, turnStart: turn, turnBegan: turn });
    // A line typed while Claude Code works: it reports the line's submission, and the turn goes on.
    // `turnStart` moves (the page reads that as the line going in); the state line's `turnBegan` stays.
    report('main', SESSION, 'turn-started');
    const typed = clock;
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'working', since: turn, turnStart: typed, turnBegan: turn });
    report('main', SESSION, 'turn-ended');
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'idle', turnStart: null, turnBegan: null });
  });

  it('pings', async () => {
    serve(buildDeps({ pingMs: 40 }));
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    expect(await stream.until(event => event.type === 'ping', 1000)).toEqual({ type: 'ping' });
  });

  it('a reply recorded while no page was open is never sent as a card to the page that opens next (R6.8)', async () => {
    const screen = new SessionScreen(COLS, ROWS);
    const live = new LiveCards({
      setting, store, counters, extraction: true, readMs: 50,
      agents: {
        findByStateKey: () => {
          const lookup = deps.agents.lookup(WS, 't-main');
          return lookup.found ? lookup.agent : null;
        },
      },
      screenOf: () => screen,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    try {
      serve(buildDeps({ live }));
      writeRecord(SESSION, lines(prompt(1)));
      report('main', SESSION, 'session-started', recordPath(SESSION));
      draw(screen, turnScreen(['✻ Pondering…']));
      report('main', SESSION, 'turn-started');
      const a = await openStream(streamPath('t-main'));
      await firstEvents(a);
      draw(screen, turnScreen(['⏺ The sea covers most of the planet and holds most of its', '  water. Its surface moves with tides, currents and waves.']));
      const card = await a.until(event => event.type === 'live' && event.mode === 'text') as ConversationLiveEvent;
      a.close();
      await new Promise(resolve => setTimeout(resolve, 200));
      const recorded = {
        type: 'assistant', uuid: 'r-live', timestamp: new Date().toISOString(), version: VERSION,
        message: { id: 'msg_live', role: 'assistant', content: [{ type: 'text', text: 'The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.' }] },
      };
      appendFileSync(recordPath(SESSION), lines(recorded));
      const b = await openStream(streamPath('t-main'));
      const { window } = await firstEvents(b);
      expect(uuids(window!)).toContain('r-live');
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(b.events.some(event => (event.type === 'live' || event.type === 'live-end') && event.id === card.id)).toBe(false);
    } finally {
      live.stop();
    }
  });

  it('carries the live card: the window shown to the cards first, open cards after it, every entry sent, and a detach on close (R6)', async () => {
    const card: ConversationStreamEvent = { type: 'live', id: 'card-1', mode: 'fallback', activity: 'writing', elapsedMs: 1200 };
    const shown: string[][] = [];
    let sink: ((event: ConversationLiveEvent | ConversationLiveEndEvent) => void) | null = null;
    let detached = 0;
    serve(buildDeps({
      live: {
        attach: (agent, send) => {
          expect(agent).toMatchObject({ kind: 'architect', id: 'main', terminalId: 't-main' });
          sink = send;
          return {
            recorded: (entries, window) => shown.push([...entries.map(entry => entry.uuid), `window:${window}`]),
            // The open cards are sent once the window is out.
            ready: () => {
              expect(shown).toEqual([['p-1', 'r-1', 'window:true']]);
              send(card as ConversationLiveEvent);
            },
            detach: () => { detached += 1; },
          };
        },
      },
    }));
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    expect(uuids(window!)).toEqual(['p-1', 'r-1']);
    // The card sent at attach comes after the window, never before it.
    expect(await stream.next()).toEqual(card);
    expect(shown).toEqual([['p-1', 'r-1', 'window:true']]);
    appendFileSync(recordPath(SESSION), lines(reply(2)));
    await stream.until(isEntries);
    expect(shown).toEqual([['p-1', 'r-1', 'window:true'], ['r-2', 'window:false']]);
    (sink as unknown as (event: ConversationLiveEndEvent) => void)({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    expect(await stream.until(event => event.type === 'live-end')).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    stream.close();
    expect(await waitUntil(() => detached === 1)).toBe(true);
  });
});

describe('the response head', () => {
  it('asks a proxy between Tower and the browser neither to compress nor to hold the stream', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const controller = new AbortController();
    const res = await fetch(`${base}${streamPath('t-main')}`, { signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    controller.abort();
  });
});

describe('frames in one tick', () => {
  it('a card\'s end written as its entry goes out leaves in the same network write as the entry (WebKit holds a small frame sent right behind a large one)', async () => {
    let sink: ((event: ConversationLiveEvent | ConversationLiveEndEvent) => void) | null = null;
    const corkedAtEnd: number[] = [];
    serve(buildDeps({
      live: {
        attach: (_agent, send) => {
          sink = send;
          return {
            // As the screen mirror does: the card the entry replaces ends at once, in the same tick.
            recorded: (entries, window) => {
              if (window || !entries.some(entry => entry.uuid === 'r-2')) return;
              corkedAtEnd.push(responses[responses.length - 1].writableCorked);
              sink?.({ type: 'live-end', id: 'card-1', reason: 'recorded' });
            },
            ready: () => {},
            detach: () => {},
          };
        },
      },
    }));
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    appendFileSync(recordPath(SESSION), lines(reply(2)));
    const entries = await stream.until(isEntries);
    expect(uuids(entries)).toEqual(['r-2']);
    expect(await stream.next()).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    // The entry had not left when the card's end was written: the two go out together.
    expect(corkedAtEnd).toHaveLength(1);
    expect(corkedAtEnd[0]).toBeGreaterThan(0);
    // And the response is uncorked once the tick is over, so a later frame is not held.
    expect(await waitUntil(() => responses[responses.length - 1].writableCorked === 0)).toBe(true);
    stream.close();
  });

  it('a comment follows each burst of frames within the nudge time, for WebKit, which holds the newest bytes until more arrive', async () => {
    serve(buildDeps({ nudgeMs: 30 }));
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    const endsWithComment = () => stream.raw.endsWith('\n\n:\n\n');
    expect(await waitUntil(endsWithComment, 1000)).toBe(true);
    // A later burst is followed by its own comment.
    appendFileSync(recordPath(SESSION), lines(reply(2)));
    await stream.until(isEntries);
    expect(await waitUntil(endsWithComment, 1000)).toBe(true);
    // A comment per burst, not per frame.
    expect(stream.raw.match(/^:$/gm)!.length).toBeLessThan(stream.raw.match(/^data: /gm)!.length);
    stream.close();
  });

  it('the comment comes the whole nudge time after the last frame, however late in a burst that frame is', async () => {
    const NUDGE = 200;
    let sink: ((event: ConversationLiveEvent | ConversationLiveEndEvent) => void) | null = null;
    serve(buildDeps({
      nudgeMs: NUDGE,
      live: {
        attach: (_agent, send) => {
          sink = send;
          return { recorded: () => {}, ready: () => {}, detach: () => {} };
        },
      },
    }));
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await waitUntil(() => stream.raw.endsWith('\n\n:\n\n'), 2000)).toBe(true);

    // What Tower writes from here, and when.
    const writes: { at: number; comment: boolean }[] = [];
    const response = responses[responses.length - 1];
    const write = response.write.bind(response) as (chunk: string) => boolean;
    response.write = ((chunk: string) => {
      writes.push({ at: performance.now(), comment: chunk === ':\n\n' });
      return write(chunk);
    }) as typeof response.write;

    sink!({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    await new Promise(resolve => setTimeout(resolve, NUDGE - 50));
    sink!({ type: 'live-end', id: 'card-2', reason: 'recorded' });
    expect(await waitUntil(() => writes.at(-1)!.comment, 2000)).toBe(true);

    expect(writes.filter(each => !each.comment)).toHaveLength(2);
    writes.forEach((each, n) => {
      // A timer may be a millisecond early by this clock.
      if (each.comment) expect(each.at - writes[n - 1].at).toBeGreaterThanOrEqual(NUDGE - 2);
    });
    stream.close();
  });
});

describe('the session', () => {
  it('without a record says so, looks every check, and sends the window once the record is written (R3.9)', async () => {
    report('architect-2', SESSION_2, 'session-started');
    const stream = await openStream(streamPath('t-arch2'));
    const hello = await stream.next();
    expect(hello).toEqual({ type: 'hello', protocol: 1, supported: true, agent: { kind: 'architect', id: 'architect-2' }, verified: false });
    expect(await stream.next()).toEqual({ type: 'session', sessionId: SESSION_2, recordFound: false });
    expect(await stream.next()).toMatchObject({ type: 'state', activity: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(stream.events.filter(event => event.type === 'session')).toHaveLength(1);

    writeRecord(SESSION_2, lines(prompt(1)));
    expect(await stream.until(event => event.type === 'session')).toEqual({
      type: 'session', sessionId: SESSION_2, recordFound: true, verified: false, version: VERSION,
    });
    const window = await stream.next();
    expect(window).toMatchObject({ type: 'entries', initial: true });
    expect(uuids(window)).toEqual(['p-1']);
  });

  it('with no session known at all says so', async () => {
    const stream = await openStream(streamPath('t-main'));
    await stream.next();
    expect(await stream.next()).toEqual({ type: 'session', sessionId: null, recordFound: false });
  });

  it('follows a new session within 2 s of its session-started report (R3.2, SC1.9\'s mechanism)', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);

    writeRecord(SESSION_2, lines(prompt('new')));
    const started = Date.now();
    report('main', SESSION_2, 'session-started', recordPath(SESSION_2));
    expect(await stream.until(event => event.type === 'session', 2000)).toMatchObject({ type: 'session', sessionId: SESSION_2, recordFound: true });
    const window = await stream.until(isEntries, 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(window).toMatchObject({ sessionId: SESSION_2, initial: true });
    expect(uuids(window)).toEqual(['p-new']);

    // The old session's record is no longer followed.
    appendFileSync(recordPath(SESSION), lines(prompt('old')));
    appendFileSync(recordPath(SESSION_2), lines(prompt('next')));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-next']);
    expect(stream.events.flatMap(event => (isEntries(event) ? uuids(event) : []))).not.toContain('p-old');
  });

  it('follows a builder\'s launch session when no report names one, and a changed launch session', async () => {
    files.set(join(BUILDER_CWD, '.builder-session-id'), `${BUILDER_SESSION}\n`);
    writeRecord(BUILDER_SESSION, lines(prompt('b1')), BUILDER_CWD);
    const stream = await openStream(streamPath('t-builder'));
    const { hello, session, window } = await firstEvents(stream);
    expect(hello).toMatchObject({ agent: { kind: 'builder', id: 'SPIR-9' } });
    expect(session).toMatchObject({ sessionId: BUILDER_SESSION, recordFound: true });
    expect(uuids(window!)).toEqual(['p-b1']);

    writeRecord(BUILDER_SESSION_2, lines(prompt('b2')), BUILDER_CWD);
    files.set(join(BUILDER_CWD, '.builder-session-id'), BUILDER_SESSION_2);
    // Remembered for AGENT_MEMO_MS: not seen until then.
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(stream.events.filter(event => event.type === 'session')).toHaveLength(1);
    directoryNow += AGENT_MEMO_MS + 1;
    expect(await stream.until(event => event.type === 'session')).toMatchObject({ sessionId: BUILDER_SESSION_2, recordFound: true });
    expect(uuids(await stream.until(isEntries))).toEqual(['p-b2']);
  });

  it('ignores and counts a reported record outside Claude Code\'s projects, and finds the record where resume looks (SC1.17)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    const outside = join(dir, 'elsewhere');
    mkdirSync(outside);
    writeFileSync(join(outside, `${SESSION}.jsonl`), lines(prompt('outside')));
    report('main', SESSION, 'session-started', join(outside, `${SESSION}.jsonl`));

    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    expect(uuids(window!)).toEqual(['p-1']);
    expect(counters.recordsRejected.get('outside-projects')).toBe(1);
  });

  it('ends a stream whose terminal goes', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    terminals[WS].architects.delete('main');
    await stream.end();
    expect(streams.size).toBe(0);
  });
});

describe('Issue #2275: a conversation moved to a record derived from it', () => {
  const MOVED = '5e55a0b1-2136-4c3d-9e8f-0000000000d1';
  const derivedFrom = (from: string) => ({ type: 'derived-from', v: 1, sessionId: MOVED, sessions: [{ type: 'claude_code_session', id: from, via: 'fork' }] });
  let siblings: string[];

  beforeEach(() => {
    siblings = [];
    const lineage = new SessionLineage();
    serve(buildDeps({ follow: (agent, sessionId) => followAgentSession(lineage, home, agent, sessionId, () => siblings) }));
  });

  it('follows the newer derived record, shows no activity stored for the old session, and a line sent there arrives', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { session } = await firstEvents(stream);
    expect(session).toMatchObject({ sessionId: SESSION, recordFound: true });
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: 'idle' });

    // The background daemon moves the conversation: a newer record, derived from it, sends no reports.
    writeRecord(MOVED, lines(derivedFrom(SESSION), prompt('moved')));
    expect(await stream.until(event => event.type === 'session')).toMatchObject({ sessionId: MOVED, recordFound: true });
    expect(uuids(await stream.until(isEntries))).toEqual(['p-moved']);
    expect(await stream.until(event => event.type === 'state')).toMatchObject({ activity: null });

    appendFileSync(recordPath(MOVED), lines(prompt('sent')));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-sent']);

    // The entries route pages the followed session.
    const window = stream.events.find(event => isEntries(event) && event.sessionId === MOVED && event.initial) as ConversationEntriesEvent;
    const { status, body } = await page('t-main', `?before=${encodeURIComponent(window.earliest!)}`);
    // 200, not 409: a cursor is honoured only for the session the view now follows.
    expect(status).toBe(200);
    expect((body as ConversationEntriesPage).hasEarlier).toBe(false);
  });

  it('never enters a record a sibling architect\'s row names', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    writeRecord(MOVED, lines(derivedFrom(SESSION), prompt('moved')));
    siblings = [MOVED];
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { session, window } = await firstEvents(stream);
    expect(session).toMatchObject({ sessionId: SESSION });
    expect(uuids(window!)).toEqual(['p-1']);
  });
});

describe('reconnecting by cursor (R3.7, SC1.22\'s Tower half)', () => {
  it('sends exactly the entries after the cursor, then the tail', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const first = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(first);
    first.close();

    appendFileSync(recordPath(SESSION), lines(prompt(2), reply(2)));
    const again = await openStream(streamPath('t-main', window!.cursor));
    expect(await again.next()).toMatchObject({ type: 'hello', supported: true });
    expect(await again.next()).toMatchObject({ type: 'session', sessionId: SESSION, recordFound: true });
    const caughtUp = await again.next();
    expect(caughtUp).toMatchObject({ type: 'entries', initial: false });
    expect(uuids(caughtUp)).toEqual(['p-2', 'r-2']);
    expect(again.events.some(event => event.type === 'reset')).toBe(false);

    appendFileSync(recordPath(SESSION), lines(prompt(3)));
    expect(uuids(await again.until(isEntries))).toEqual(['p-3']);
  });

  it('loses nothing and sends nothing twice while entries are being appended', async () => {
    writeRecord(SESSION, lines(prompt(0)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const total = 60;
    let written = 0;
    const appender = setInterval(() => {
      if (written >= total) return;
      written += 1;
      appendFileSync(recordPath(SESSION), lines(prompt(written)));
    }, 3);
    try {
      const first = await openStream(streamPath('t-main'));
      const { window } = await firstEvents(first);
      await new Promise(resolve => setTimeout(resolve, 40));
      first.close();
      const seen = first.events.filter(isEntries);
      const cursor = seen.length > 0 ? seen[seen.length - 1].cursor : window!.cursor;
      const before = seen.flatMap(uuids);

      const again = await openStream(streamPath('t-main', cursor));
      const deadline = Date.now() + 5000;
      const after = (): string[] => again.events.filter(isEntries).flatMap(uuids);
      while ((written < total || !after().includes(`p-${total}`)) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      const all = [...before, ...after()];
      expect(all).toEqual(Array.from({ length: total + 1 }, (_, n) => `p-${n}`));
      expect(again.events.some(event => event.type === 'reset')).toBe(false);
    } finally {
      clearInterval(appender);
    }
  });

  it('a cursor for another session, or not a cursor at all, gets reset and a new window', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    for (const after of [encodeCursor({ sessionId: SESSION_2, identity: { dev: 1n, ino: 2n }, offset: 0 }), 'not-a-cursor']) {
      const stream = await openStream(streamPath('t-main', after));
      await stream.next();
      expect(await stream.next()).toMatchObject({ type: 'session', sessionId: SESSION });
      expect(await stream.next()).toEqual({ type: 'reset', sessionId: SESSION, reason: 'cursor-stale' });
      const window = await stream.next();
      expect(window).toMatchObject({ type: 'entries', initial: true });
      expect(uuids(window)).toEqual(['p-1']);
      stream.close();
    }
  });
});

describe('a record that shrinks or is replaced (R3.5, SC1.17)', () => {
  it('truncated: reset and a new window with no item twice', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1), prompt(2), reply(2)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);

    writeFileSync(recordPath(SESSION), lines(prompt(1)));
    expect(await stream.until(event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: SESSION, reason: 'shrunk' });
    const window = await stream.next();
    expect(window).toMatchObject({ type: 'entries', initial: true });
    expect(uuids(window)).toEqual(['p-1']);

    appendFileSync(recordPath(SESSION), lines(prompt(5)));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-5']);
  });

  it('replaced: reset and the new file\'s window', async () => {
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);

    const fresh = join(projectDir(WS), 'fresh.tmp');
    writeFileSync(fresh, lines(prompt('a'), reply('a'), prompt('b')));
    renameSync(fresh, recordPath(SESSION));
    expect(await stream.until(event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: SESSION, reason: 'replaced' });
    const window = await stream.next();
    expect(uuids(window)).toEqual(['p-a', 'r-a', 'p-b']);
    expect(new Set(uuids(window)).size).toBe(3);
  });

  links('replaced by a link leading outside: misfit record-unreadable, a warning, and the end', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);

    const outside = join(dir, 'outside.jsonl');
    writeFileSync(outside, lines(prompt('XOUTSIDE')));
    rmSync(recordPath(SESSION));
    symlinkSync(outside, recordPath(SESSION));
    expect(await stream.until(event => event.type === 'misfit')).toEqual({ type: 'misfit', reason: RECORD_UNREADABLE, version: VERSION });
    await stream.end();
    expect(stream.raw).not.toContain('XOUTSIDE');
    expect(logs.some(line => line.startsWith('WARN conversation: cannot follow session'))).toBe(true);
    expect(streams.size).toBe(0);
  });
});

describe('misfits (R11.2, SC1.17)', () => {
  it('a misshapen entry gives misfit, and Tower logs one warning for it, without its text', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);

    appendFileSync(recordPath(SESSION), lines(misshapen(1), prompt(2)));
    const misfit = await stream.until(event => event.type === 'misfit');
    expect(misfit).toMatchObject({ type: 'misfit', version: VERSION });
    appendFileSync(recordPath(SESSION), lines(misshapen(2)));
    await stream.until(event => event.type === 'misfit');

    const warnings = logs.filter(line => line.includes('does not fit'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(VERSION);
    expect(logs.join('\n')).not.toContain('XMISFIT');
    expect(stream.raw).not.toContain('XMISFIT');
    expect(stream.events.filter(isEntries).flatMap(uuids)).toContain('p-2');
  });

  it('a misfit inside the first window follows it', async () => {
    writeRecord(SESSION, lines(prompt(1), misshapen(1), prompt(2)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    expect(uuids(window!)).toEqual(['p-1', 'p-2']);
    expect(await stream.next()).toMatchObject({ type: 'misfit', version: VERSION });
  });
});

describe('the setting turned off mid-stream', () => {
  it('ends every open stream with hello setting-off', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    report('architect-2', SESSION_2, 'session-started');
    const one = await openStream(streamPath('t-main'));
    const two = await openStream(streamPath('t-arch2'));
    await firstEvents(one);
    await firstEvents(two);

    setting.set('off');
    for (const stream of [one, two]) {
      expect(await stream.until(event => event.type === 'hello')).toEqual({ type: 'hello', protocol: 1, supported: false, reason: 'setting-off', verified: false });
      await stream.end();
    }
    expect(streams.size).toBe(0);
  });
});

describe('the stream cap', () => {
  it('refuses a stream past the cap with 503, before any event', async () => {
    serve(buildDeps({ streamCap: 2 }));
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    await firstEvents(await openStream(streamPath('t-main')));
    await firstEvents(await openStream(streamPath('t-main')));
    const refused = await openStream(streamPath('t-main'));
    expect(refused.status).toBe(503);
    expect(streams.size).toBe(2);
    // Both streams share one reader.
    expect(registry.size).toBe(1);
  });
});

describe('a page that stops reading (CONVERSATION_STREAM_QUEUE_BYTES)', () => {
  /**
   * A page that sends its request, reads the opening (up to its `state`), then reads nothing more: a
   * raw socket, paused, as a frozen tab or a half-open tunnel leaves Tower's side.
   */
  async function stalledPage(
    path: string,
    readUntil: (received: string) => boolean = received => received.includes('"type":"state"'),
  ): Promise<{ socket: net.Socket; opening: string }> {
    const socket = net.connect((server.address() as AddressInfo).port, '127.0.0.1');
    socket.on('error', () => {});
    let opening = '';
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no opening: ${opening.slice(0, 300)}`)), 10_000);
      socket.on('data', (chunk: Buffer) => {
        opening += chunk.toString('utf8');
        if (readUntil(opening)) {
          clearTimeout(timer);
          resolve();
        }
      });
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`);
    });
    socket.pause();
    return { socket, opening };
  }

  /** The largest live card, its text at the cap, numbered so each differs. */
  const largestCard = (n: number): ConversationLiveEvent => ({
    type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: n * 500,
    text: `${String(n).padStart(6, '0')} ${'w'.repeat(LIVE_TEXT_CAP_BYTES - 8)}`,
  });

  /** A recorded reply of 64 KiB, numbered (reply text is not cut). */
  const bigReply = (n: number) => ({ ...reply(`big-${n}`), message: { id: `msg_big_${n}`, role: 'assistant', content: [{ type: 'text', text: `${String(n).padStart(6, '0')} ${'e'.repeat(64 * 1024)}` }] } });

  /**
   * Record a 64 KiB reply every 25 ms (the reader polls every 20 ms here, so each goes as one frame), and
   * send the largest card with each, until Tower ends the stream. Issue #2508: cards no longer fill the
   * queue of a page that has stopped reading (only a card's newest version is held for it), so what fills
   * it here is what the record holds, as for a page behind on a busy agent. How many were recorded.
   */
  async function entriesUntilEnded(res: http.ServerResponse, sink?: (n: number) => void): Promise<number> {
    let n = 0;
    while (!res.destroyed && n < 400) {
      appendFileSync(recordPath(SESSION), lines(bigReply(n)));
      sink?.(n);
      n += 1;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return n;
  }
  const bigFrame = (n: number) => Buffer.byteLength(`data: ${JSON.stringify({ type: 'entries', sessionId: SESSION, entries: [bigReply(n)], initial: false, cursor: 'x'.repeat(120), hasEarlier: false })}\n\n`);

  it('is ended once its page leaves 1 MiB unread: never queued past that, logged once, its place under the cap released, and back by cursor with the card whole and nothing twice', async ({ task }) => {
    let sink: ((event: ConversationLiveEvent | ConversationLiveEndEvent) => void) | null = null;
    let latest: ConversationLiveEvent | null = null;
    serve(buildDeps({
      streamCap: 1,
      live: {
        attach: (_agent, send) => {
          sink = event => {
            if (event.type === 'live') latest = event;
            send(event);
          };
          // As the live cards do: a stream that joins is sent the open card whole.
          return { recorded: () => {}, ready: () => { if (latest !== null) send(latest); }, detach: () => {} };
        },
      },
    }));
    writeRecord(SESSION, lines(prompt(1), reply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const page = await stalledPage(streamPath('t-main'));
    const cursor = /"cursor":"([^"]+)"/.exec(page.opening)![1];
    const res = responses[0];

    // What Tower holds queued for the page: before each tick's first write, and its most after any write.
    const beforeTick: number[] = [];
    let most = 0;
    const write = res.write.bind(res) as (...args: unknown[]) => boolean;
    (res as unknown as { write: (...args: unknown[]) => boolean }).write = (...args: unknown[]) => {
      if (res.writableCorked === 0) beforeTick.push(res.writableLength);
      const written = write(...args);
      most = Math.max(most, res.writableLength);
      return written;
    };

    // While the page reads nothing, replies are recorded and the largest card is sent with each.
    appendFileSync(recordPath(SESSION), lines(reply(2)));
    expect(await waitUntil(() => beforeTick.length > 0)).toBe(true);
    const sent = await entriesUntilEnded(res, n => sink!(largestCard(n)));
    expect(res.destroyed).toBe(true);

    // Ended once, with its numbers and no text: the page read its opening, so the bound is 1 MiB.
    const ended = logs.filter(line => line.includes('ended a stream'));
    expect(ended).toHaveLength(1);
    const [, queued, bound, allowance] = /left (\d+) bytes unread, past (\d+) \(1 MiB, plus (\d+) for a window still queued\)/.exec(ended[0])!.map(Number);
    expect(ended[0]).not.toMatch(/www|Prompt|Reply/);
    expect(allowance).toBe(0);
    expect(bound).toBe(CONVERSATION_STREAM_QUEUE_BYTES);
    expect(queued).toBeGreaterThan(bound);
    // Never queued past the bound before a tick's writes, and never more than one frame (an entry, or a
    // card written once the queue was empty) past it after.
    const cardFrame = Buffer.byteLength(`data: ${JSON.stringify(largestCard(sent))}\n\n`);
    expect(Math.max(...beforeTick)).toBeLessThanOrEqual(bound);
    expect(most).toBeLessThanOrEqual(bound + Math.max(bigFrame(sent), cardFrame));
    expect(counters.streamsEndedUnread).toBe(1);
    // For the review's costs, in the JSON report: what it took to end it here.
    (task.meta as Record<string, unknown>).streamEndedUnread = { platform: process.platform, queued, bound, most, entries: sent, frame: bigFrame(sent) };

    // Its place under the cap (1 here) is released, and its reader's lease with it.
    expect(streams.size).toBe(0);
    page.socket.destroy();

    // The page reconnects by cursor: what was recorded meanwhile (past a window's worth: `reset`, then the
    // newest window), each entry once and up to the last, then the card whole, the latest, then state.
    const back = await openStream(streamPath('t-main', cursor));
    expect(back.status).toBe(200);
    expect((await back.next()).type).toBe('hello');
    expect((await back.next()).type).toBe('session');
    const state = await back.until(event => event.type === 'state', 10_000);
    const sentBack = back.events.slice(0, back.events.indexOf(state));
    const entryUuids = sentBack.filter(isEntries).flatMap(uuids);
    expect(entryUuids.at(-1)).toBe(`r-big-${sent - 1}`);
    expect(new Set(entryUuids).size).toBe(entryUuids.length);
    expect(sentBack.at(-1)).toEqual(latest);
    back.close();
  });

  /** A record whose window is one reply of `mib` MiB (reply text is not cut, and an entry is never split). */
  function bigWindow(mib: number): void {
    const big = { ...reply(1), message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'r'.repeat(mib * 1024 * 1024) }] } };
    writeRecord(SESSION, lines(prompt(1), big));
    report('main', SESSION, 'session-started', recordPath(SESSION));
  }

  /** The live cards' sink of the stream the test opens. */
  function cardSink(): { send: (event: ConversationLiveEvent) => void } {
    const holder = { send: (_event: ConversationLiveEvent) => { throw new Error('no stream attached'); } };
    serve(buildDeps({ live: { attach: (_agent, send) => { holder.send = send; return { recorded: () => {}, ready: () => {}, detach: () => {} }; } } }));
    return holder;
  }

  /**
   * Issue #2485: every length of `res`'s queue Tower reads from now on, so a test can tell whether the
   * window was still queued at each of Tower's checks. How much of a window the operating system's
   * socket buffers take from the queue, and when, depends on the machine and its load; what Tower
   * saw does not.
   */
  function queueReadings(res: http.ServerResponse): number[] {
    const readings: number[] = [];
    let proto: object | null = Object.getPrototypeOf(res);
    let getter: (() => number) | undefined;
    while (proto !== null && getter === undefined) {
      getter = Object.getOwnPropertyDescriptor(proto, 'writableLength')?.get as (() => number) | undefined;
      proto = Object.getPrototypeOf(proto);
    }
    if (getter === undefined) throw new Error('writableLength has no getter on the response');
    const read = getter;
    Object.defineProperty(res, 'writableLength', {
      configurable: true,
      get(this: http.ServerResponse) {
        const length = read.call(this);
        readings.push(length);
        return length;
      },
    });
    return readings;
  }

  /**
   * Issue #2485: every length of `res`'s queue Tower reads from now on, so a test can tell whether the
   * window was still queued at each of Tower's checks. How much of a window the operating system's
   * socket buffers take from the queue, and when, depends on the machine and its load; what Tower
   * saw does not.
   */
  function queueReadings(res: http.ServerResponse): number[] {
    const readings: number[] = [];
    let proto: object | null = Object.getPrototypeOf(res);
    let getter: (() => number) | undefined;
    while (proto !== null && getter === undefined) {
      getter = Object.getOwnPropertyDescriptor(proto, 'writableLength')?.get as (() => number) | undefined;
      proto = Object.getPrototypeOf(proto);
    }
    if (getter === undefined) throw new Error('writableLength has no getter on the response');
    const read = getter;
    Object.defineProperty(res, 'writableLength', {
      configurable: true,
      get(this: http.ServerResponse) {
        const length = read.call(this);
        readings.push(length);
        return length;
      },
    });
    return readings;
  }

  /**
   * Issue #2485: every length of `res`'s queue Tower reads from now on, so a test can tell whether the
   * window was still queued at each of Tower's checks. How much of a window the operating system's
   * socket buffers take from the queue, and when, depends on the machine and its load; what Tower
   * saw does not.
   */
  function queueReadings(res: http.ServerResponse): number[] {
    const readings: number[] = [];
    let proto: object | null = Object.getPrototypeOf(res);
    let getter: (() => number) | undefined;
    while (proto !== null && getter === undefined) {
      getter = Object.getOwnPropertyDescriptor(proto, 'writableLength')?.get as (() => number) | undefined;
      proto = Object.getPrototypeOf(proto);
    }
    if (getter === undefined) throw new Error('writableLength has no getter on the response');
    const read = getter;
    Object.defineProperty(res, 'writableLength', {
      configurable: true,
      get(this: http.ServerResponse) {
        const length = read.call(this);
        readings.push(length);
        return length;
      },
    });
    return readings;
  }

  /** The numbers in Tower's one line for the stream it ended. */
  function endedNumbers(): { queued: number; bound: number; allowance: number } {
    const ended = logs.filter(line => line.includes('ended a stream'));
    expect(ended).toHaveLength(1);
    const [, queued, bound, allowance] = /left (\d+) bytes unread, past (\d+) \(1 MiB, plus (\d+) for a window still queued\)/.exec(ended[0])!.map(Number);
    return { queued, bound, allowance };
  }

  // The architect's second integration review: the window's allowance must not outlive the window.
  it('a page that read a large window and stops later is ended at 1 MiB, not at the window plus 1 MiB', async ({ task }) => {
    const sink = cardSink();
    bigWindow(4);
    // The page reads its whole opening, the 4 MiB window included, then nothing.
    const page = await stalledPage(streamPath('t-main'));
    const res = responses[0];
    const recorded = await entriesUntilEnded(res, n => sink.send(largestCard(n)));
    expect(res.destroyed).toBe(true);
    const { queued, bound, allowance } = endedNumbers();
    expect(allowance).toBe(0);
    expect(bound).toBe(CONVERSATION_STREAM_QUEUE_BYTES);
    expect(queued).toBeGreaterThan(bound);
    expect(queued).toBeLessThanOrEqual(bound + Math.max(bigFrame(recorded), Buffer.byteLength(`data: ${JSON.stringify(largestCard(recorded))}\n\n`)));
    (task.meta as Record<string, unknown>).streamEndedAfterWindow = { platform: process.platform, queued, bound, entries: recorded };
    page.socket.destroy();
  });

  it('a page that stops in the middle of a large window is not ended for the window alone; what it leaves unread beyond the window is held to 1 MiB', async ({ task }) => {
    const sink = cardSink();
    bigWindow(6);
    // The page reads the start of its opening, 64 KiB, then nothing.
    const page = await stalledPage(streamPath('t-main'), received => received.length >= 64 * 1024);
    const res = responses[0];
    // Where the rest of the window waits is the platform's: on macOS and Linux most of it stays in
    // Tower's queue, the case the allowance is for. On Windows Tower's queue was seen holding none of
    // it past 1 MiB (run 48483732072), so there is nothing to allow for; the numbers go to the report.
    const windowQueued = await waitUntil(() => res.writableLength > CONVERSATION_STREAM_QUEUE_BYTES, 1000);
    const queuedAfterWindow = res.writableLength;
    if (process.platform !== 'win32') expect(windowQueued).toBe(true);
    // From here, every reading of the queue (Tower's checks included): the window keeps its allowance
    // only while none of them found the queue within 1 MiB.
    const readings = queueReadings(res);
    // Small writes on top of the window: the stream stays.
    for (let n = 0; n < 50; n += 1) {
      sink.send({ type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: n * 500, text: `A short line ${n}.` });
      await new Promise(resolve => setImmediate(resolve));
    }
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(res.destroyed).toBe(false);
    expect(logs.filter(line => line.includes('ended a stream'))).toEqual([]);
    // 1 MiB more on top of the window ends it: recorded entries (cards are held, newest only).
    const cards = await entriesUntilEnded(res, n => sink.send(largestCard(n)));
    expect(res.destroyed).toBe(true);
    const { queued, bound, allowance } = endedNumbers();
    // The window's allowance while the window is in the queue; none once a check found it drained.
    const windowDrained = !windowQueued || readings.some(length => length <= CONVERSATION_STREAM_QUEUE_BYTES);
    if (windowDrained) expect(allowance).toBe(0);
    else expect(allowance).toBeGreaterThan(6 * 1024 * 1024);
    expect(bound).toBe(CONVERSATION_STREAM_QUEUE_BYTES + allowance);
    expect(queued).toBeGreaterThan(bound);
    (task.meta as Record<string, unknown>).streamStalledInWindow = {
      platform: process.platform, received: page.opening.length, windowQueued, windowDrained, queuedAfterWindow, cards, queued, bound, allowance,
    };
    page.socket.destroy();
  });

  it('a page that reads keeps its stream however much is sent, and a window passing the bound is sent whole', async () => {
    let sink: ((event: ConversationLiveEvent | ConversationLiveEndEvent) => void) | null = null;
    serve(buildDeps({ live: { attach: (_agent, send) => { sink = send; return { recorded: () => {}, ready: () => {}, detach: () => {} }; } } }));
    // A window of 2 MiB: one reply of 2 MiB (reply text is not cut, and an entry is never split).
    const big = { ...reply(1), message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'r'.repeat(2 * 1024 * 1024) }] } };
    writeRecord(SESSION, lines(prompt(1), big));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    expect(uuids(window!)).toContain('r-1');
    // 4 MiB of the largest card, 200 a second (a hundred times a card's pace), to a page that reads.
    for (let n = 0; n < 64; n += 1) {
      sink!(largestCard(n));
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await stream.until(event => event.type === 'live' && event.elapsedMs === 63 * 500, 5000);
    expect(logs.filter(line => line.includes('ended a stream'))).toEqual([]);
    expect(counters.streamsEndedUnread).toBe(0);
    stream.close();
  });
});

describe('issue #2508: a slow road, cards held to their newest version, and a road that has stopped', () => {
  /**
   * A road between Tower and the page that takes `rate()` bytes a second from Tower's queue, in 10 ms
   * steps, as a busy tunnel does: Tower's queue (`writableLength`) is what the road has not taken yet.
   * What it took is parsed as the page parses it. Nothing reaches the socket: the road is the page.
   */
  interface Road { frames: ConversationStreamEvent[]; queued(): number; destroyed(): boolean }
  function road(res: http.ServerResponse, rate: () => number): Road {
    const queue: Buffer[] = [];
    let queued = 0;
    let taken = '';
    const frames: ConversationStreamEvent[] = [];
    (res as unknown as { write: (chunk: string | Buffer) => boolean }).write = chunk => {
      const bytes = Buffer.from(chunk);
      queue.push(bytes);
      queued += bytes.length;
      return true;
    };
    Object.defineProperty(res, 'writableLength', { configurable: true, get: () => queued });
    const timer = setInterval(() => {
      let budget = Math.floor(rate() / 100);
      while (budget > 0 && queue.length > 0) {
        const head = queue[0];
        const part = head.subarray(0, budget);
        if (part.length === head.length) queue.shift();
        else queue[0] = head.subarray(part.length);
        queued -= part.length;
        budget -= part.length;
        taken += part.toString('utf8');
      }
      let split = taken.indexOf('\n\n');
      while (split !== -1) {
        const data = taken.slice(0, split).split('\n').find(line => line.startsWith('data: '));
        if (data !== undefined) frames.push(JSON.parse(data.slice(6)) as ConversationStreamEvent);
        taken = taken.slice(split + 2);
        split = taken.indexOf('\n\n');
      }
    }, 10);
    res.on('close', () => clearInterval(timer));
    return { frames, queued: () => queued, destroyed: () => res.destroyed };
  }

  /** The largest live card, its text at the cap. */
  const largest = (n: number): ConversationLiveEvent => ({
    type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: n * 50,
    text: `${String(n).padStart(6, '0')} ${'w'.repeat(LIVE_TEXT_CAP_BYTES - 8)}`,
  });
  /** A reply of about 2 KiB: 300 of them make a window at its byte bound, as the reporter's agent's did. */
  const longReply = (n: number | string) => ({ ...reply(n), message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text: `Reply ${n} ${'r'.repeat(2200)}` }] } });

  function cardStreams(extra: { nudgeMs?: number } = {}): { send: (event: ConversationLiveEvent | ConversationLiveEndEvent) => void } {
    const sinks = new Set<(event: ConversationLiveEvent | ConversationLiveEndEvent) => void>();
    serve(buildDeps({ ...extra, live: { attach: (_agent, send) => { sinks.add(send); return { recorded: () => {}, ready: () => {}, detach: () => { sinks.delete(send); } }; } } }));
    return { send: event => { for (const sink of sinks) sink(event); } };
  }

  it('a road slower than the cards still gets each window whole: the page reaches the record\'s end, its cursor moving', async () => {
    const cards = cardStreams();
    const start: object[] = [];
    for (let n = 0; n < 400; n += 1) start.push(prompt(n), longReply(n));
    writeRecord(SESSION, lines(...start));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    // The page: reconnects by cursor 50 ms after Tower ends a stream, as the page does (it backs off more).
    const RATE = 400 * 1024;
    let cursor: string | undefined;
    let held: string[] = [];
    const cursors: Array<string | undefined> = [];
    let roadOf: Road | null = null;
    let consumed = 0;
    let stopped = false;
    const connect = (): void => {
      if (stopped) return;
      cursors.push(cursor);
      shapeResponse = res => {
        roadOf = road(res, () => RATE);
        consumed = 0;
        res.on('close', () => setTimeout(connect, 50));
      };
      http.get(`${base}${streamPath('t-main', cursor)}`, answer => answer.resume()).on('error', () => {});
    };
    const readPage = setInterval(() => {
      const frames = roadOf?.frames ?? [];
      for (; consumed < frames.length; consumed += 1) {
        const event = frames[consumed];
        if (event.type !== 'entries') continue;
        if (event.initial) held = [];
        held.push(...uuids(event));
        cursor = event.cursor;
      }
    }, 10);
    connect();
    // The agent writes: the largest card every 50 ms (about 1.3 MB/s, past what the road takes), and a
    // reply every 200 ms. Before the fix C·W/R = 1.3 MB/s × 640 KB / 400 KB/s, past 1 MiB: every window
    // was cut before it was out, and the page never had one.
    let n = 0;
    const cardTimer = setInterval(() => cards.send(largest(n++)), 50);
    for (let k = 0; k < 15; k += 1) {
      await new Promise(resolve => setTimeout(resolve, 200));
      appendFileSync(recordPath(SESSION), lines(prompt(`late-${k}`), longReply(`late-${k}`)));
    }
    // The cards go on while the page catches up, as they did for the reporter's agent.
    const reached = await waitUntil(() => held.at(-1) === 'r-late-14', 10_000);
    clearInterval(cardTimer);
    stopped = true;
    clearInterval(readPage);
    expect(reached).toBe(true);
    expect(cursor).toBeDefined();
    // Not ended for the cards: at most for what was recorded, and never with no window taken.
    expect(cursors.length).toBeLessThanOrEqual(2);
  }, 30_000);

  it('a card held while the queue is not empty: only its newest version goes, and it goes just before the card\'s end', async () => {
    const cards = cardStreams();
    writeRecord(SESSION, lines(prompt(1), longReply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    let rate = 0;
    let roadOf: Road | null = null;
    shapeResponse = res => { roadOf = road(res, () => rate); };
    http.get(`${base}${streamPath('t-main')}`, answer => answer.resume()).on('error', () => {});
    expect(await waitUntil(() => roadOf !== null && roadOf.queued() > 0)).toBe(true);
    // The road has taken nothing: the opening is queued, and every card's version after it is held.
    for (let k = 0; k < 5; k += 1) {
      cards.send({ type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: k, text: `version ${k}` });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    cards.send({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: 'r-1' } as ConversationLiveEndEvent);
    rate = 10 * 1024 * 1024;
    expect(await waitUntil(() => roadOf!.frames.some(event => event.type === 'live-end'))).toBe(true);
    const cardEvents = roadOf!.frames.filter(event => event.type === 'live' || event.type === 'live-end');
    expect(cardEvents).toEqual([
      { type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: 4, text: 'version 4' },
      { type: 'live-end', id: 'card-1', reason: 'not-recorded', after: 'r-1' },
    ]);
  });

  it('a held card whose queue empties before Tower looks again: its next version is written once, the held one never', async () => {
    // Tower looks at the queue only every nudge; here never, so the queue empties between two looks.
    const cards = cardStreams({ nudgeMs: 60_000 });
    writeRecord(SESSION, lines(prompt(1), longReply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    let rate = 0;
    let roadOf: Road | null = null;
    shapeResponse = res => { roadOf = road(res, () => rate); };
    http.get(`${base}${streamPath('t-main')}`, answer => answer.resume()).on('error', () => {});
    expect(await waitUntil(() => roadOf !== null && roadOf.queued() > 0)).toBe(true);
    cards.send({ type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: 1, text: 'held version' });
    rate = 10 * 1024 * 1024;
    expect(await waitUntil(() => roadOf!.queued() === 0)).toBe(true);
    cards.send({ type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: 2, text: 'next version' });
    expect(await waitUntil(() => roadOf!.frames.some(event => event.type === 'live'))).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(roadOf!.frames.filter(event => event.type === 'live')).toEqual([
      { type: 'live', id: 'card-1', mode: 'text', activity: 'writing', elapsedMs: 2, text: 'next version' },
    ]);
  });

  it(`a road that takes no byte for the stall time is ended (CONVERSATION_STREAM_STALL_MS); a slow one that moves is not`, async () => {
    serve(buildDeps({ stallMs: 400 }));
    writeRecord(SESSION, lines(prompt(1), longReply(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    // A slow road: 2 KB a second, so the opening takes seconds; it moves, so it stays.
    let slow: Road | null = null;
    shapeResponse = res => { slow = road(res, () => 2 * 1024); };
    http.get(`${base}${streamPath('t-main')}`, answer => answer.resume()).on('error', () => {});
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(slow!.queued()).toBeGreaterThan(0);
    expect(slow!.destroyed()).toBe(false);
    // A stopped road: nothing taken at all. Ended within the stall time and a check, said without text.
    let stopped: Road | null = null;
    shapeResponse = res => { stopped = road(res, () => 0); };
    http.get(`${base}${streamPath('t-main', undefined)}`, answer => answer.resume()).on('error', () => {});
    expect(await waitUntil(() => stopped?.destroyed() === true, 2000)).toBe(true);
    const ended = logs.filter(line => line.includes('took none'));
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatch(/its page took none of the \d+ bytes queued for \d+ s; the page reconnects by cursor/);
    expect(ended[0]).not.toMatch(/Reply|Prompt|rrr/);
    expect(slow!.destroyed()).toBe(false);
  });
});

describe('the entries route (R13.2)', () => {
  function longRecord(count: number): void {
    const entries: object[] = [];
    for (let n = 1; n <= count; n += 1) entries.push(prompt(n), reply(n));
    writeRecord(SESSION, lines(...entries));
    report('main', SESSION, 'session-started', recordPath(SESSION));
  }

  it('pages back from the window to the start, oldest first, with nothing twice', async () => {
    longRecord(400);
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    expect(window!.hasEarlier).toBe(true);
    let collected = uuids(window!);
    let cursor = window!.earliest!;
    for (let pages = 0; pages < 10; pages += 1) {
      const { status, body } = await page('t-main', `?before=${encodeURIComponent(cursor)}&limit=150`);
      expect(status).toBe(200);
      const got = body as ConversationEntriesPage;
      collected = [...uuids(got), ...collected];
      cursor = got.cursor;
      if (!got.hasEarlier) break;
    }
    const expected: string[] = [];
    for (let n = 1; n <= 400; n += 1) expected.push(`p-${n}`, `r-${n}`);
    expect(collected).toEqual(expected);
  });

  it('honours limit, and refuses a bad one or a missing cursor with 400', async () => {
    longRecord(10);
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    const { body } = await page('t-main', `?before=${encodeURIComponent(window!.cursor)}&limit=3`);
    expect(uuids(body as ConversationEntriesPage)).toEqual(['r-9', 'p-10', 'r-10']);
    expect((body as ConversationEntriesPage).hasEarlier).toBe(true);
    for (const limit of ['0', '301', 'abc', '-1', '2.5']) {
      expect((await page('t-main', `?before=${encodeURIComponent(window!.cursor)}&limit=${limit}`)).status).toBe(400);
    }
    expect((await page('t-main', '')).status).toBe(400);
    expect((await page('t-main', '?before=garbage')).status).toBe(400);
  });

  it('answers 409 for a cursor of another session or file, or no longer on a line boundary', async () => {
    longRecord(5);
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    const other = encodeCursor({ sessionId: SESSION_2, identity: { dev: 1n, ino: 2n }, offset: 0 });
    expect(await page('t-main', `?before=${encodeURIComponent(other)}`)).toMatchObject({ status: 409, body: { error: 'CURSOR_STALE' } });
    const decoded = JSON.parse(Buffer.from(window!.cursor, 'base64url').toString('utf8')) as { d: string; i: string; o: number };
    const otherFile = encodeCursor({ sessionId: SESSION, identity: { dev: BigInt(decoded.d), ino: BigInt(decoded.i) + 1n }, offset: decoded.o });
    expect((await page('t-main', `?before=${encodeURIComponent(otherFile)}`)).status).toBe(409);
    const midLine = encodeCursor({ sessionId: SESSION, identity: { dev: BigInt(decoded.d), ino: BigInt(decoded.i) }, offset: 5 });
    expect((await page('t-main', `?before=${encodeURIComponent(midLine)}`)).status).toBe(409);
  });

  it('reports a misfit beside the page', async () => {
    const older: object[] = [prompt(1), misshapen(1)];
    for (let n = 2; n <= 400; n += 1) older.push(prompt(n));
    writeRecord(SESSION, lines(...older));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    const { body } = await page('t-main', `?before=${encodeURIComponent(window!.earliest!)}`);
    expect((body as ConversationEntriesPage).misfit).toEqual({ reason: expect.any(String), version: VERSION });
    expect(uuids(body as ConversationEntriesPage)).toContain('p-1');
  });

  it('is a 404 for a shell or another workspace\'s terminal; stale for a Codex agent with no session yet', async () => {
    const cursor = encodeURIComponent(encodeCursor({ sessionId: SESSION, identity: { dev: 1n, ino: 1n }, offset: 0 }));
    expect(await page('t-shell', `?before=${cursor}`)).toMatchObject({ status: 404, body: { error: 'NOT_AN_AGENT' } });
    expect(await page('t-codex', `?before=${cursor}`)).toMatchObject({ status: 409, body: { error: 'CURSOR_STALE' } });
    expect(await page('t-other-main', `?before=${cursor}`)).toMatchObject({ status: 404, body: { error: 'NOT_FOUND' } });
  });
});

describe('nothing beyond the allowlist leaves Tower (SC1.5 over the wire)', () => {
  it('the marker record, streamed and paged in full, sends no dropped marker and every kept one', async () => {
    const fixture = join(__dirname, 'fixtures', 'marker-record.jsonl');
    mkdirSync(projectDir(WS), { recursive: true });
    copyFileSync(fixture, recordPath(MARKER_SESSION));
    report('main', MARKER_SESSION, 'session-started', recordPath(MARKER_SESSION));

    const stream = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(stream);
    let sent = stream.raw;
    let cursor = window!.earliest!;
    let hasEarlier = window!.hasEarlier;
    while (hasEarlier) {
      const { status, body, raw } = await page('t-main', `?before=${encodeURIComponent(cursor)}`);
      expect(status).toBe(200);
      sent += raw;
      cursor = (body as ConversationEntriesPage).cursor;
      hasEarlier = (body as ConversationEntriesPage).hasEarlier;
    }
    const text = readFileSync(fixture, 'utf8');
    expect(text).toContain('XDROP-');
    expect(sent.match(/XDROP-[A-Za-z0-9_-]*/g)).toBeNull();
    const kept = new Set(text.match(/XKEEP-[A-Za-z0-9_-]+/g));
    expect(kept.size).toBeGreaterThan(0);
    for (const marker of kept) expect(sent).toContain(marker);
  });
});

// --- error paths a real record cannot be made to take on cue: a reader that fails as told ---

/** A registry whose one reader fails as `fail` says, for the paths below. */
function failingRegistry(fail: { window?: Error; before?: Error; resetAfterJoin?: boolean }): RecordReaderRegistry {
  let listener: ((event: { type: 'reset'; reason: 'replaced' }) => void) | null = null;
  let windows = 0;
  const reader = {
    version: VERSION,
    async window() {
      windows += 1;
      if (fail.window !== undefined && (!fail.resetAfterJoin || windows > 1)) throw fail.window;
      return { entries: [], earliest: 'e', cursor: 'c', hasEarlier: false, bytesRead: 0 };
    },
    follow(_cursor: string, heard: typeof listener) {
      listener = heard;
      if (fail.resetAfterJoin) setTimeout(() => listener?.({ type: 'reset', reason: 'replaced' }), 20);
      return { joined: { entries: [], cursor: 'c', leave: () => { listener = null; } } };
    },
    async before() {
      if (fail.before !== undefined) throw fail.before;
      return { refused: 'stale' as const };
    },
  };
  return {
    size: 1,
    acquire: () => ({ reader, release: () => {} }),
    stopAll: () => {},
  } as unknown as RecordReaderRegistry;
}

const gone = (): Error => Object.assign(new Error('gone'), { code: 'ENOENT' });
const denied = (): Error => Object.assign(new Error('denied XSECRET'), { code: 'EACCES' });

describe('error paths', () => {
  it('the stream answers 405 to anything but GET', async () => {
    const res = await fetch(`${base}${streamPath('t-main')}`, { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET');
  });

  it('the entries route answers 405 to anything but GET', async () => {
    const res = await fetch(`${base}/a/conversation/t-main/entries?before=x`, { method: 'DELETE' });
    expect(res.status).toBe(405);
  });

  it('an agent that cannot be identified is a 500 on both routes, logged without text', async () => {
    serve(buildDeps({
      agents: { lookup: () => { throw Object.assign(new Error('XSECRET'), { code: 'EIO' }); } },
    }));
    expect((await openStream(streamPath('t-main'))).status).toBe(500);
    expect(await page('t-main', '?before=x')).toMatchObject({ status: 500, body: { error: 'AGENT_UNREADABLE' } });
    expect(logs.filter(line => line.includes('cannot identify the agent'))).toHaveLength(2);
    expect(logs.join('\n')).not.toContain('XSECRET');
  });

  it('a launch session that cannot be read ends the stream with hello and misfit record-unreadable', async () => {
    const directory = deps.agents as ConversationAgentDirectory;
    serve(buildDeps({
      agents: {
        lookup: (workspacePath, terminalId) => {
          const found = directory.lookup(workspacePath, terminalId);
          if (!found.found || found.agent === null) return found;
          return { found: true, agent: { ...found.agent, launchSessionId: () => { throw denied(); } } };
        },
      },
    }));
    const stream = await openStream(streamPath('t-main'));
    expect(await stream.next()).toMatchObject({ type: 'hello', supported: true, agent: { kind: 'architect', id: 'main' } });
    expect(await stream.next()).toEqual({ type: 'misfit', reason: RECORD_UNREADABLE, version: 'unknown' });
    await stream.end();
    expect(logs.some(line => line.includes('cannot follow session (none) of architect main (EACCES)'))).toBe(true);
    expect(logs.join('\n')).not.toContain('XSECRET');
  });

  it('a record gone between finding and reading it is no record yet, on the stream', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    serve(buildDeps({ registry: failingRegistry({ window: gone() }) }));
    const stream = await openStream(streamPath('t-main'));
    await stream.next();
    expect(await stream.next()).toEqual({ type: 'session', sessionId: SESSION, recordFound: false });
  });

  it('a record gone while it is read again after a replacement is announced as no record', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    serve(buildDeps({ registry: failingRegistry({ window: gone(), resetAfterJoin: true }) }));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.until(event => event.type === 'session')).toEqual({ type: 'session', sessionId: SESSION, recordFound: false });
    expect(stream.events.some(event => event.type === 'reset')).toBe(false);
  });

  it('a record that cannot be read when read again after a replacement ends the stream with misfit', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    serve(buildDeps({ registry: failingRegistry({ window: denied(), resetAfterJoin: true }) }));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    expect(await stream.until(event => event.type === 'misfit')).toEqual({ type: 'misfit', reason: RECORD_UNREADABLE, version: VERSION });
    await stream.end();
  });

  it('the entries route answers 409 while the session has no record', async () => {
    report('architect-2', SESSION_2, 'session-started');
    const cursor = encodeURIComponent(encodeCursor({ sessionId: SESSION_2, identity: { dev: 1n, ino: 1n }, offset: 0 }));
    expect(await page('t-arch2', `?before=${cursor}`)).toMatchObject({ status: 409, body: { error: 'CURSOR_STALE' } });
  });

  it('the entries route answers 409 for a record gone before it was read, and 500 for one that cannot be read', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const cursor = encodeURIComponent(encodeCursor({ sessionId: SESSION, identity: { dev: 1n, ino: 1n }, offset: 0 }));
    serve(buildDeps({ registry: failingRegistry({ before: gone() }) }));
    expect(await page('t-main', `?before=${cursor}`)).toMatchObject({ status: 409, body: { error: 'CURSOR_STALE' } });
    serve(buildDeps({ registry: failingRegistry({ before: denied() }) }));
    expect(await page('t-main', `?before=${cursor}`)).toMatchObject({ status: 500, body: { error: 'RECORD_UNREADABLE' } });
    expect(logs.some(line => line.includes(`cannot read the record of session ${SESSION} for architect main (EACCES)`))).toBe(true);
    expect(logs.join('\n')).not.toContain('XSECRET');
  });

  it('a session switch forgets the old session\'s version', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    let broken = false;
    const directory = deps.agents;
    serve(buildDeps({
      agents: { lookup: (workspacePath, terminalId) => { if (broken) throw denied(); return directory.lookup(workspacePath, terminalId); } },
    }));
    const stream = await openStream(streamPath('t-main'));
    const { hello } = await firstEvents(stream);
    expect(hello).toMatchObject({ version: VERSION });
    report('main', SESSION_2, 'session-started');
    expect(await stream.until(event => event.type === 'session')).toEqual({ type: 'session', sessionId: SESSION_2, recordFound: false });
    broken = true;
    expect(await stream.until(event => event.type === 'misfit')).toEqual({ type: 'misfit', reason: RECORD_UNREADABLE, version: 'unknown' });
  });
});

describe('a record that cannot be checked while it is followed (review, phase 3)', () => {
  it('removed: session recordFound false, and found again with a new window when it returns (R3.9)', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    rmSync(recordPath(SESSION));
    expect(await stream.until(event => event.type === 'session')).toEqual({ type: 'session', sessionId: SESSION, recordFound: false });

    writeRecord(SESSION, lines(prompt(2)));
    const found = await stream.until(event => event.type === 'session' && event.recordFound);
    expect(found).toMatchObject({ sessionId: SESSION, version: VERSION });
    const window = await stream.until(isEntries);
    expect(window).toMatchObject({ initial: true });
    expect(uuids(window)).toEqual(['p-2']);
    appendFileSync(recordPath(SESSION), lines(prompt(3)));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-3']);
    expect(stream.events.some(event => event.type === 'misfit')).toBe(false);
  });

  const locked = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;
  locked('no longer readable: misfit record-unreadable with the version, a warning without text, and the end', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const stream = await openStream(streamPath('t-main'));
    await firstEvents(stream);
    chmodSync(projectDir(WS), 0o000);
    try {
      expect(await stream.until(event => event.type === 'misfit')).toEqual({ type: 'misfit', reason: RECORD_UNREADABLE, version: VERSION });
      await stream.end();
    } finally {
      chmodSync(projectDir(WS), 0o755);
    }
    expect(logs.some(line => line.includes(`cannot follow session ${SESSION} of architect main (EACCES)`))).toBe(true);
    expect(streams.size).toBe(0);
  });

  it('a reconnect served by a new reader still names the record\'s version', async () => {
    serve(buildDeps({ isVerified: version => version === VERSION }));
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const first = await openStream(streamPath('t-main'));
    const { window } = await firstEvents(first);
    first.close();
    // The reader stops once no lease holds it; the reconnect gets a new one.
    expect(await waitUntil(() => registry.size === 0)).toBe(true);
    const again = await openStream(streamPath('t-main', window!.cursor));
    expect(await again.next()).toMatchObject({ type: 'hello', verified: true, version: VERSION });
    expect(await again.next()).toMatchObject({ type: 'session', sessionId: SESSION, recordFound: true, verified: true, version: VERSION });
  });

  it('holds one listener pair on the store however many streams are open', async () => {
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const before = [store.listenerCount(AGENT_STATE_CHANGED), store.listenerCount(AGENT_LIFECYCLE_EVENT)];
    const many = await Promise.all(Array.from({ length: 12 }, () => openStream(streamPath('t-main'))));
    for (const stream of many) await firstEvents(stream);
    expect([store.listenerCount(AGENT_STATE_CHANGED), store.listenerCount(AGENT_LIFECYCLE_EVENT)]).toEqual(before);
    // And each still hears its agent: a turn's start reaches all twelve.
    report('main', SESSION, 'turn-started');
    for (const stream of many) expect(await stream.until(event => event.type === 'state' && event.activity === 'working')).toBeTruthy();
    streams.stop();
    expect([store.listenerCount(AGENT_STATE_CHANGED), store.listenerCount(AGENT_LIFECYCLE_EVENT)]).toEqual([before[0] - 1, before[1] - 1]);
  });
});

describe('the Machine Manager\'s conversation, in machine scope (Spec 2245)', () => {
  const MM_CWD = '/home/owner/machine-manager';
  const MM_SESSION = '5e55a0b1-2245-4c3d-9e8f-0000000000a1';
  let machine: MachineManagerAgentState;
  let machineTerminal: string | null;
  let machineRecordSession: string | null;
  /** Issue #2252: whether Tower cannot tell which conversation the Machine Manager is in. */
  let machineUndetermined: boolean;

  function buildMachineDeps(): ConversationDeps {
    const lookup = new MachineManagerAgentLookup({
      liveTerminalId: () => machineTerminal,
      sessionOf: terminalId => sessions.get(terminalId),
      harnessOf: session => (session as unknown as { harness: string | null }).harness,
      recordSessionId: () => machineRecordSession,
      conversationUndetermined: () => machineUndetermined,
      now: () => directoryNow,
    });
    return { ...buildDeps(), agents: lookup, store: machine.store };
  }

  function serveMachine(): void {
    machineStreams?.stop();
    machineDeps = buildMachineDeps();
    machineStreams = new ConversationStreams(machineDeps);
  }

  /** A Machine Manager report, with a hook time after every earlier one. */
  function machineReport(sessionId: string, event: 'session-started' | 'turn-started' | 'turn-ended', record?: string): void {
    clock += 1;
    machine.apply({ agent: { kind: 'machine-manager' }, sessionId, event, at: clock, ...(record === undefined ? {} : { record }) });
  }

  /** A Machine Manager with a run, its record written, and a session-started report naming it. */
  function startedMachineManager(): void {
    machine.beginRun(clock);
    writeRecord(MM_SESSION, lines(prompt(1), reply(1), prompt(2), reply(2)), MM_CWD);
    machineReport(MM_SESSION, 'session-started', recordPath(MM_SESSION, MM_CWD));
  }

  /** Events that arrive within `ms`: what a stream was sent that it should not have been. */
  async function quietFor(stream: Stream, ms = 150): Promise<ConversationStreamEvent[]> {
    const before = stream.events.length;
    await new Promise(resolve => setTimeout(resolve, ms));
    return stream.events.slice(before);
  }

  beforeEach(() => {
    machine = new MachineManagerAgentState();
    machineTerminal = 't-mm';
    machineRecordSession = null;
    machineUndetermined = false;
    sessions.set('t-mm', { command: 'claude', launchArgs: [], cwd: MM_CWD, harness: 'claude' });
    serveMachine();
  });

  afterEach(() => {
    machineStreams?.stop();
    machineStreams = null;
    machineDeps = null;
  });

  it('streams its conversation: hello names the Machine Manager, then session, the window, state and the tail', async () => {
    startedMachineManager();
    const stream = await openStream(streamPath('t-mm', undefined, 'm'));
    const { hello, session, window } = await firstEvents(stream);
    expect(hello).toEqual({
      type: 'hello', protocol: 1, supported: true, agent: { kind: 'machine-manager', id: 'machine-manager' }, verified: false, version: VERSION,
    });
    expect(session).toEqual({ type: 'session', sessionId: MM_SESSION, recordFound: true, verified: false, version: VERSION });
    expect(uuids(window!)).toEqual(['p-1', 'r-1', 'p-2', 'r-2']);
    expect(await stream.next()).toEqual({ type: 'state', activity: 'idle', since: clock, turnStart: null, turnBegan: null, needsInput: null });

    appendFileSync(recordPath(MM_SESSION, MM_CWD), lines(prompt(3)));
    expect(uuids(await stream.until(isEntries))).toEqual(['p-3']);
  });

  it('hears changes on the machine-scope store only, and a workspace stream hears none of them', async () => {
    startedMachineManager();
    writeRecord(SESSION, lines(prompt(1)));
    report('main', SESSION, 'session-started', recordPath(SESSION));
    const mm = await openStream(streamPath('t-mm', undefined, 'm'));
    const main = await openStream(streamPath('t-main'));
    await firstEvents(mm);
    await firstEvents(main);
    expect(await mm.next()).toMatchObject({ type: 'state', activity: 'idle' });
    expect(await main.next()).toMatchObject({ type: 'state', activity: 'idle' });

    machineReport(MM_SESSION, 'turn-started');
    expect(await mm.next()).toMatchObject({ type: 'state', activity: 'working' });
    expect(await quietFor(main)).toEqual([]);

    report('main', SESSION, 'turn-started');
    expect(await main.next()).toMatchObject({ type: 'state', activity: 'working' });
    expect(await quietFor(mm)).toEqual([]);

    // Neither store holds the other's agent.
    expect(store.get(MACHINE_SCOPE_KEY, MACHINE_SCOPE_KEY)).toBeUndefined();
    expect(machine.store.get(WS, 'main')).toBeUndefined();
  });

  it('with no report at all (SC9), shows its launch session\'s window and state with no activity', async () => {
    // A Machine Manager started before this version: a run, its record's session, and no reporter.
    machine.beginRun(clock);
    machineRecordSession = MM_SESSION;
    writeRecord(MM_SESSION, lines(prompt(1), reply(1)), MM_CWD);
    const stream = await openStream(streamPath('t-mm', undefined, 'm'));
    const { hello, session, window } = await firstEvents(stream);
    expect(hello).toMatchObject({ type: 'hello', supported: true, agent: { kind: 'machine-manager', id: 'machine-manager' } });
    expect(session).toMatchObject({ type: 'session', sessionId: MM_SESSION, recordFound: true });
    expect(uuids(window!)).toEqual(['p-1', 'r-1']);
    expect(await stream.next()).toEqual({ type: 'state', activity: null, since: null, turnStart: null, turnBegan: null, needsInput: null });
  });

  it('a new run (a relaunch of its harness) sends state with no activity to an open stream', async () => {
    startedMachineManager();
    machineReport(MM_SESSION, 'turn-started');
    const stream = await openStream(streamPath('t-mm', undefined, 'm'));
    await firstEvents(stream);
    expect(await stream.next()).toMatchObject({ type: 'state', activity: 'working' });
    machine.beginRun(clock + 1);
    expect(await stream.next()).toEqual({ type: 'state', activity: null, since: null, turnStart: null, turnBegan: null, needsInput: null });
  });

  describe('Issue #2252: a conversation Tower cannot determine', () => {
    const LIVE = '5e55a0b1-2252-4c3d-9e8f-0000000000c1';

    it('with its record\'s session not found and no report, the session says undetermined, not begun', async () => {
      machine.beginRun(clock);
      machineRecordSession = MM_SESSION;
      machineUndetermined = true;
      const stream = await openStream(streamPath('t-mm', undefined, 'm'));
      const { session } = await firstEvents(stream);
      expect(session).toEqual({ type: 'session', sessionId: MM_SESSION, recordFound: false, undetermined: true });
    });

    it('a session Tower can tell, still without a record, is not begun: no undetermined', async () => {
      machine.beginRun(clock);
      machineRecordSession = MM_SESSION;
      const stream = await openStream(streamPath('t-mm', undefined, 'm'));
      const { session } = await firstEvents(stream);
      expect(session).toEqual({ type: 'session', sessionId: MM_SESSION, recordFound: false });
    });

    it('a report naming its session: the stream follows it, with its record and no undetermined', async () => {
      machine.beginRun(clock);
      machineRecordSession = MM_SESSION;
      machineUndetermined = true;
      const stream = await openStream(streamPath('t-mm', undefined, 'm'));
      await firstEvents(stream);
      writeRecord(LIVE, lines(prompt(1), reply(1)), MM_CWD);
      machineReport(LIVE, 'turn-started', recordPath(LIVE, MM_CWD));
      const session = await stream.until(event => event.type === 'session');
      expect(session).toEqual({ type: 'session', sessionId: LIVE, recordFound: true, verified: false, version: VERSION });
      expect(uuids(await stream.until(isEntries))).toEqual(['p-1', 'r-1']);
    });

    it('the mark lifted with the session unchanged (a relaunch): the session is said again, not begun', async () => {
      machine.beginRun(clock);
      machineRecordSession = MM_SESSION;
      machineUndetermined = true;
      const stream = await openStream(streamPath('t-mm', undefined, 'm'));
      await firstEvents(stream);
      machineUndetermined = false;
      const session = await stream.until(event => event.type === 'session');
      expect(session).toEqual({ type: 'session', sessionId: MM_SESSION, recordFound: false });
    });
  });

  it('pages its earlier entries through the entries route', async () => {
    startedMachineManager();
    const stream = await openStream(streamPath('t-mm', undefined, 'm'));
    const { window } = await firstEvents(stream);
    const earlier = await page('t-mm', `?before=${encodeURIComponent(window!.cursor)}&limit=2`, 'm');
    expect(earlier.status).toBe(200);
    expect(uuids(earlier.body as ConversationEntriesPage)).toEqual(['p-2', 'r-2']);
  });

  it('finds no other terminal, and no workspace route finds the Machine Manager (SC6)', async () => {
    startedMachineManager();
    const cursor = `?before=${encodeCursor({ sessionId: MM_SESSION, identity: { dev: 1n, ino: 1n }, offset: 0 })}`;
    // A workspace's architect, shell and agent on another harness by the machine's route.
    for (const terminalId of ['t-main', 't-shell', 't-codex', 't-nothing']) {
      expect((await openStream(streamPath(terminalId, undefined, 'm'))).status).toBe(404);
      expect((await page(terminalId, cursor, 'm')).status).toBe(404);
    }
    // The Machine Manager by either workspace's route.
    for (const workspace of ['a', 'b'] as const) {
      expect((await openStream(streamPath('t-mm', undefined, workspace))).status).toBe(404);
      expect((await page('t-mm', cursor, workspace)).status).toBe(404);
    }
    // An exited Machine Manager's terminal: no live one.
    machineTerminal = null;
    expect((await openStream(streamPath('t-mm', undefined, 'm'))).status).toBe(404);
    expect(counters.streamsOpened).toBe(0);
  });

  it('on another harness says not-claude-code, naming it; with the setting off, setting-off and 403; 405 to anything but GET', async () => {
    startedMachineManager();
    sessions.set('t-mm', { command: 'codex', launchArgs: [], cwd: MM_CWD, harness: 'codex' });
    serveMachine();
    const codex = await openStream(streamPath('t-mm', undefined, 'm'));
    expect(await codex.next()).toEqual({
      type: 'hello', protocol: 1, supported: false, reason: 'not-claude-code', agent: { kind: 'machine-manager', id: 'machine-manager' }, verified: false,
    });
    await codex.end();
    expect((await page('t-mm', `?before=${encodeURIComponent('x')}`, 'm')).body).toEqual({ error: 'NOT_CLAUDE_CODE' });

    setting.set('off');
    const off = await openStream(streamPath('t-mm', undefined, 'm'));
    expect(await off.next()).toEqual({ type: 'hello', protocol: 1, supported: false, reason: 'setting-off', verified: false });
    await off.end();
    expect((await page('t-mm', '?before=x', 'm')).status).toBe(403);

    for (const path of ['/m/conversation/t-mm/stream', '/m/conversation/t-mm/entries?before=x']) {
      const res = await fetch(`${base}${path}`, { method: 'POST' });
      expect(res.status).toBe(405);
      await res.text();
    }
  });
});
