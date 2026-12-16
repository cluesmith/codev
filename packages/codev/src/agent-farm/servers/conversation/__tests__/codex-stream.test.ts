/**
 * Spec 2410, R5 and R9 over the wire (SC-REC-4, SC-REC-5, SC-REC-6): a Codex agent's conversation stream,
 * served by a local HTTP server and read with `fetch` as the page reads it, over the real agent-state store
 * and record reader, with Codex records written to a temporary Codex home and reports applied to the store
 * as Tower applies them. Only Tower's terminal table is a stub.
 */

import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { ConversationEntriesEvent, ConversationStreamEvent } from '@cluesmith/codev-types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import { AgentStateStore } from '../../agent-state/store.js';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { ConversationAgentDirectory } from '../agents.js';
import { createConversationCounters } from '../counters.js';
import { HEAD_OTHER_SESSION } from '../harnesses/codex/head.js';
import { RecordReaderRegistry } from '../record-reader.js';
import { ConversationViewSettingStore } from '../setting.js';
import { ConversationStreams, RECORD_UNREADABLE, type ConversationDeps } from '../stream.js';

const WS = '/work/project';
const S1 = '019b2410-0000-7000-8000-0000000000a1';
const S2 = '019b2410-0000-7000-8000-0000000000a2';
const S3 = '019b2410-0000-7000-8000-0000000000a3';
const VERSION = '0.178.0';
const locked = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

const at = (n: number) => `2026-12-16T10:00:${String(n).padStart(2, '0')}.000Z`;
const head = (sessionId: string) => ({ timestamp: at(0), type: 'session_meta', payload: { id: sessionId, cwd: '/home/owner/SECRET', cli_version: VERSION, history_mode: 'paginated' } });
const said = (n: number, words: string) => ({
  timestamp: at(n), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: `a-${n}`, content: [{ type: 'Text', text: words }] } },
});
const asked = (n: number, words: string) => ({
  timestamp: at(n), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: `u-${n}`, content: [{ type: 'text', text: words }] } },
});
const secretLine = { timestamp: at(1), type: 'turn_context', payload: { cwd: '/home/owner/SECRET', model: 'SECRET-MODEL' } };
const lines = (...entries: object[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

let dir: string;
let codexHome: string;
let day: string;
let logs: string[];
let db: Database.Database;
let store: AgentStateStore;
let registry: RecordReaderRegistry;
let streams: ConversationStreams;
let server: http.Server;
let base: string;
let clock: number;
let opened: AbortController[];

const terminals: Record<string, WorkspaceTerminals> = {};
const sessions = new Map<string, { command: string; launchArgs: string[]; cwd: string; harness: string | null }>();

/** The record of `sessionId` in today's folder; `second` names Codex's second form (`_<id>`). */
function recordPath(sessionId: string, second?: string): string {
  return join(day, `rollout-2026-12-16T10-00-00-${sessionId}${second === undefined ? '' : `_${second}`}.jsonl`);
}

function writeRecord(path: string, text: string): string {
  const beside = `${path}.writing`;
  writeFileSync(beside, text);
  renameSync(beside, path);
  return path;
}

/** A lifecycle report for a Codex architect, with a hook time after every earlier one. */
function report(name: string, sessionId: string, event: 'session-started' | 'turn-started' | 'turn-ended', record?: string): void {
  clock += 1;
  store.apply(WS, name, { agent: { kind: 'architect', workspacePath: WS, name }, sessionId, event, at: clock, ...(record === undefined ? {} : { record }) });
}

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-codex-stream-')));
  codexHome = join(dir, 'codex-home');
  day = join(codexHome, 'sessions', '2026', '12', '16');
  mkdirSync(day, { recursive: true });
  mkdirSync(join(dir, 'claude-home', 'projects'), { recursive: true });
  logs = [];
  opened = [];
  clock = Date.now();
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  const setting = new ConversationViewSettingStore(() => db);
  setting.set('on');
  store = new AgentStateStore();
  const counters = createConversationCounters();
  const log = (level: 'INFO' | 'WARN' | 'ERROR', message: string): void => {
    logs.push(`${level} ${message}`);
  };
  registry = new RecordReaderRegistry({ log, counters, limits: { pollMs: 20, idleStopMs: 100 } });

  terminals[WS] = {
    architects: new Map([['cx-a', 't-a'], ['cx-b', 't-b']]),
    builders: new Map(),
    shells: new Map(),
    fileTabs: new Map(),
  };
  sessions.clear();
  sessions.set('t-a', { command: 'codex', launchArgs: [], cwd: WS, harness: 'codex' });
  sessions.set('t-b', { command: 'codex', launchArgs: [], cwd: WS, harness: 'codex' });

  const agents = new ConversationAgentDirectory({
    entryOf: workspacePath => terminals[workspacePath],
    workspaces: () => Object.keys(terminals),
    sessionOf: terminalId => sessions.get(terminalId),
    harnessOf: session => (session as unknown as { harness: string | null }).harness,
    architectSessionId: () => null,
    readFile: () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    normalizeWorkspace: path => path,
    now: () => 0,
  });
  const deps: ConversationDeps = {
    setting, agents, store, registry, counters, log,
    claudeHome: join(dir, 'claude-home'),
    codexHome,
    pingMs: 60_000,
    sessionCheckMs: 50,
  };
  streams = new ConversationStreams(deps);
  server = http.createServer((req, res) => {
    const match = new URL(req.url ?? '/', 'http://localhost').pathname.match(/^\/conversation\/([^/]+)\/stream$/);
    if (match === null) {
      res.writeHead(404).end();
      return;
    }
    void streams.handle(req, res, WS, match[1], new URL(req.url ?? '/', 'http://localhost'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const controller of opened) controller.abort();
  streams.stop();
  registry.stopAll();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Stream {
  events: ConversationStreamEvent[];
  raw: string;
  ended: boolean;
  next(timeoutMs?: number): Promise<ConversationStreamEvent>;
  until(match: (event: ConversationStreamEvent) => boolean, timeoutMs?: number): Promise<ConversationStreamEvent>;
  end(timeoutMs?: number): Promise<void>;
}

async function openStream(terminalId: string, after?: string): Promise<Stream> {
  const controller = new AbortController();
  opened.push(controller);
  const res = await fetch(`${base}/conversation/${terminalId}/stream${after === undefined ? '' : `?after=${encodeURIComponent(after)}`}`, { signal: controller.signal });
  let taken = 0;
  const stream: Stream = {
    events: [],
    raw: '',
    ended: false,
    async next(timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      while (taken >= stream.events.length) {
        if (stream.ended) throw new Error(`stream ended; events: ${JSON.stringify(stream.events.map(e => e.type))}`);
        if (Date.now() > deadline) throw new Error(`no event within ${timeoutMs} ms; events: ${JSON.stringify(stream.events.map(e => e.type))}`);
        await new Promise(resolve => setTimeout(resolve, 10));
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
  };
  const reader = res.body!.getReader();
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
          const data = buffer.slice(0, split).split('\n').find(line => line.startsWith('data: '));
          buffer = buffer.slice(split + 2);
          if (data !== undefined) stream.events.push(JSON.parse(data.slice('data: '.length)) as ConversationStreamEvent);
          split = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // aborted
    } finally {
      stream.ended = true;
    }
  })();
  return stream;
}

const isEntries = (event: ConversationStreamEvent): event is ConversationEntriesEvent => event.type === 'entries';
const texts = (event: ConversationStreamEvent): string[] =>
  isEntries(event)
    ? event.entries.flatMap(entry => ('message' in entry ? entry.message.content : []).flatMap(block => (block.type === 'text' ? [block.text] : [])))
    : [];

describe('a Codex agent with no record (SC-REC-6)', () => {
  it('no report: hello, then its session not known', async () => {
    const stream = await openStream('t-a');
    expect(await stream.next()).toEqual({ type: 'hello', protocol: 1, supported: true, agent: { kind: 'architect', id: 'cx-a' }, verified: false });
    expect(await stream.next()).toEqual({ type: 'session', sessionId: null, recordFound: false });
  });

  it('a report naming no record, and one naming a record Codex keeps elsewhere: no record found', async () => {
    report('cx-a', S1, 'session-started');
    const stream = await openStream('t-a');
    await stream.next();
    expect(await stream.next()).toEqual({ type: 'session', sessionId: S1, recordFound: false });

    const archived = join(codexHome, 'archived_sessions');
    mkdirSync(archived);
    const elsewhere = writeRecord(join(archived, `rollout-2026-12-16T10-00-00-${S2}.jsonl`), lines(head(S2), said(2, 'archived')));
    report('cx-a', S2, 'session-started', elsewhere);
    expect(await stream.until(event => event.type === 'session')).toEqual({ type: 'session', sessionId: S2, recordFound: false });
    expect(stream.raw).not.toContain('archived');
  });

  locked('an unreadable record: misfit record-unreadable, and the end', async () => {
    const path = writeRecord(recordPath(S1), lines(head(S1), said(2, 'hello')));
    chmodSync(path, 0o000);
    try {
      report('cx-a', S1, 'session-started', path);
      const stream = await openStream('t-a');
      await stream.next();
      expect(await stream.until(event => event.type === 'misfit')).toMatchObject({ type: 'misfit', reason: RECORD_UNREADABLE });
      await stream.end();
    } finally {
      chmodSync(path, 0o644);
    }
  });
});

describe('following a Codex session (SC-REC-4)', () => {
  it('its record, then a new session named by a report, within 2 s', async () => {
    writeRecord(recordPath(S1), lines(head(S1), secretLine, asked(1, 'first ask'), said(2, 'first answer')));
    report('cx-a', S1, 'session-started', recordPath(S1));
    const stream = await openStream('t-a');
    await stream.next();
    expect(await stream.next()).toEqual({ type: 'session', sessionId: S1, recordFound: true, verified: false, version: VERSION });
    expect(texts(await stream.next())).toEqual(['first ask', 'first answer']);

    appendFileSync(recordPath(S1), lines(said(3, 'more')));
    expect(texts(await stream.until(isEntries))).toEqual(['more']);

    writeRecord(recordPath(S2), lines(head(S2), said(4, 'second session')));
    const reported = Date.now();
    report('cx-a', S2, 'session-started', recordPath(S2));
    expect(await stream.until(event => event.type === 'session', 2000)).toMatchObject({ sessionId: S2, recordFound: true });
    expect(Date.now() - reported).toBeLessThan(2000);
    expect(texts(await stream.until(isEntries))).toEqual(['second session']);
    expect(stream.raw).not.toMatch(/SECRET/);
  });

  it('a report naming a new record for the same session: reset replaced, and the new record from a window (R5.3)', async () => {
    writeRecord(recordPath(S1), lines(head(S1), asked(1, 'before the edit'), said(2, 'old answer')));
    report('cx-a', S1, 'session-started', recordPath(S1));
    const stream = await openStream('t-a');
    await stream.next();
    await stream.next();
    expect(texts(await stream.next())).toEqual(['before the edit', 'old answer']);

    const edited = writeRecord(recordPath(S1, '019b2410-0000-7000-8000-0000000000e1'), lines(head(S1), asked(1, 'the edited ask'), said(2, 'new answer')));
    report('cx-a', S1, 'turn-started', edited);
    expect(await stream.until(event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: S1, reason: 'replaced' });
    expect(texts(await stream.next())).toEqual(['the edited ask', 'new answer']);

    // The old file is no longer followed.
    appendFileSync(recordPath(S1), lines(said(5, 'old file grew')));
    appendFileSync(edited, lines(said(6, 'new file grew')));
    expect(texts(await stream.until(isEntries))).toEqual(['new file grew']);
    expect(stream.raw).not.toContain('old file grew');

    // A report naming the same record again changes nothing.
    report('cx-a', S1, 'turn-ended', edited);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(stream.events.filter(event => event.type === 'reset')).toHaveLength(1);
  });

  it('a report naming a record that is not accepted, for the same session: no record found', async () => {
    writeRecord(recordPath(S1), lines(head(S1), said(2, 'shown')));
    report('cx-a', S1, 'session-started', recordPath(S1));
    const stream = await openStream('t-a');
    await stream.next();
    await stream.next();
    await stream.next();
    report('cx-a', S1, 'turn-started', join(dir, 'nowhere.jsonl'));
    expect(await stream.until(event => event.type === 'session')).toEqual({ type: 'session', sessionId: S1, recordFound: false });
  });

  it('a record that shrinks or is replaced: reset with that reason, and a new window', async () => {
    const path = writeRecord(recordPath(S1), lines(head(S1), said(1, 'one'), said(2, 'two')));
    report('cx-a', S1, 'session-started', path);
    const stream = await openStream('t-a');
    await stream.next();
    await stream.next();
    await stream.next();

    truncateSync(path, Buffer.byteLength(lines(head(S1), said(1, 'one'))));
    expect(await stream.until(event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: S1, reason: 'shrunk' });
    expect(texts(await stream.next())).toEqual(['one']);

    writeRecord(path, lines(head(S1), said(1, 'rewritten')));
    expect(await stream.until(event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: S1, reason: 'replaced' });
    expect(texts(await stream.next())).toEqual(['rewritten']);
  });

  it('reconnecting by cursor loses and repeats nothing', async () => {
    const path = writeRecord(recordPath(S1), lines(head(S1), said(1, 'one'), said(2, 'two')));
    report('cx-a', S1, 'session-started', path);
    const first = await openStream('t-a');
    await first.next();
    await first.next();
    const window = await first.next() as ConversationEntriesEvent;
    expect(texts(window)).toEqual(['one', 'two']);

    appendFileSync(path, lines(said(3, 'three')));
    const resumed = await openStream('t-a', window.cursor);
    await resumed.next();
    expect(await resumed.next()).toMatchObject({ type: 'session', sessionId: S1, recordFound: true });
    expect(texts(await resumed.until(isEntries))).toEqual(['three']);
    appendFileSync(path, lines(said(4, 'four')));
    expect(texts(await resumed.until(isEntries))).toEqual(['four']);
  });

  it("a head that does not fit: misfit with Codex's version, logged once without text", async () => {
    const path = writeRecord(recordPath(S1), lines(head(S3), said(1, 'XNEVERLOGGED')));
    report('cx-a', S1, 'session-started', path);
    const stream = await openStream('t-a');
    await stream.next();
    expect(await stream.next()).toMatchObject({ type: 'session', sessionId: S1, recordFound: true, version: VERSION });
    expect(await stream.until(event => event.type === 'misfit')).toEqual({ type: 'misfit', reason: HEAD_OTHER_SESSION, version: VERSION });
    expect(logs.filter(line => line.includes('does not fit'))).toEqual([
      `WARN conversation: Codex ${VERSION} wrote an entry the view does not fit: ${HEAD_OTHER_SESSION}`,
    ]);
    expect(logs.join('\n')).not.toContain('XNEVERLOGGED');
    expect(stream.raw).not.toContain('XNEVERLOGGED');
  });
});

describe('two Codex agents in one directory (SC-REC-5)', () => {
  it('each gets only its own record, their reports interleaved', async () => {
    writeRecord(recordPath(S1), lines(head(S1), said(1, 'agent a')));
    writeRecord(recordPath(S2), lines(head(S2), said(1, 'agent b')));
    report('cx-a', S1, 'session-started', recordPath(S1));
    report('cx-b', S2, 'session-started', recordPath(S2));
    report('cx-a', S1, 'turn-started', recordPath(S1));
    report('cx-b', S2, 'turn-started', recordPath(S2));
    const a = await openStream('t-a');
    const b = await openStream('t-b');
    await a.next();
    await b.next();
    expect(await a.next()).toMatchObject({ sessionId: S1 });
    expect(await b.next()).toMatchObject({ sessionId: S2 });
    expect(texts(await a.next())).toEqual(['agent a']);
    expect(texts(await b.next())).toEqual(['agent b']);

    appendFileSync(recordPath(S2), lines(said(2, 'b again')));
    appendFileSync(recordPath(S1), lines(said(2, 'a again')));
    report('cx-b', S2, 'turn-ended', recordPath(S2));
    report('cx-a', S1, 'turn-ended', recordPath(S1));
    expect(texts(await a.until(isEntries))).toEqual(['a again']);
    expect(texts(await b.until(isEntries))).toEqual(['b again']);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(a.raw).not.toContain('agent b');
    expect(a.raw).not.toContain('b again');
    expect(b.raw).not.toContain('agent a');
    expect(b.raw).not.toContain('a again');
  });
});

