/**
 * Spec 2410, R2 (SC-SEAM-1, SC-SEAM-2): the seam carries a third harness with no change to what is shared.
 *
 * A toy harness, defined here and nowhere else, is read by the same record reader, stream and entries
 * route as Claude Code, through one registry of each: its records in a folder of its own home, a head line
 * its lines are read in the light of, a line that gives two entries, lines it drops, and one it does not fit.
 * Claude Code's own frames are pinned byte for byte by `claude-frames-golden.test.ts`; this file pins what
 * only a harness unlike it exercises.
 */

import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { CONVERSATION_HARNESSES, ConversationItemCounter, conversationHarness, type ConversationEntry } from '@cluesmith/codev-types';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import { encodeClaudeProjectDir } from '../../../utils/claude-session-discovery.js';
import { AgentStateStore } from '../../agent-state/store.js';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { ConversationAgentDirectory, type ConversationAgentKind } from '../agents.js';
import { createConversationCounters, type ConversationCounters } from '../counters.js';
import { handleConversationEntries } from '../entries-route.js';
import { createClaudeHarness, createCodexHarness, HarnessRegistry, type HarnessDefinition, type HarnessLineResult } from '../harnesses/index.js';
import { RecordReaderRegistry, type RecordReaderLimits, type RecordWindow } from '../record-reader.js';
import { ConversationViewSettingStore } from '../setting.js';
import { ConversationStreams, type ConversationDeps } from '../stream.js';

const WS = '/work/seam';
const SESSION = '7c0ffee0-2410-4abc-8def-000000000001';
const CLAUDE_SESSION = '7c0ffee0-2410-4abc-8def-0000000000c1';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (uuid: string, role: 'user' | 'assistant', words: string): ConversationEntry =>
  ({ uuid, timestamp: '2026-12-16T00:00:00.000Z', type: role, message: { role, content: [{ type: 'text', text: words }] } }) as ConversationEntry;

/**
 * The toy harness: records at `<home>/records/<session>.log`; a first line `{"kind":"head","version":…}`;
 * then `say` lines (one entry), `pair` lines (a question and its answer, two entries), `noise` (dropped),
 * and anything else a misfit. Its version is its head's. Architects only.
 */
function toyHarness(home: string): HarnessDefinition {
  const records = join(home, 'records');
  return {
    id: 'toy',
    name: 'Toy',
    recordPlace: "the toy's records folder",
    kinds: new Set<ConversationAgentKind>(['architect']),
    home,
    launchSession: false,
    followsDerived: false,
    interruptWatch: false,
    asksReported: false,
    sessionFollow: false,
    remembersRecord: false,
    input: null,
    acceptRecord(path, sessionId) {
      let resolved: string;
      try {
        resolved = realpathSync.native(path);
      } catch {
        return { rejected: 'not-found' };
      }
      if (dirname(resolved) !== realpathSync.native(records)) return { rejected: 'outside-records' };
      if (basename(resolved) !== `${sessionId}.log`) return { rejected: 'another-session' };
      return { path: resolved };
    },
    readHead(first) {
      if (isObject(first) && first.kind === 'head' && typeof first.version === 'string') return { head: { version: first.version } };
      return { misfit: 'the record does not start with its head' };
    },
    allowLine(raw, offset): HarnessLineResult {
      if (raw.kind === 'head') return { drop: 'head' };
      if (raw.kind === 'noise') return { drop: 'noise' };
      if (raw.kind === 'say' && typeof raw.text === 'string') return { entry: text(`say-${offset}`, 'user', raw.text) };
      if (raw.kind === 'pair' && typeof raw.q === 'string' && typeof raw.a === 'string') {
        return { entries: [text(`q-${offset}`, 'user', raw.q), text(`a-${offset}`, 'assistant', raw.a)] };
      }
      return { misfit: 'a line of a kind the toy view does not know' };
    },
    versionOf(_raw, head) {
      return isObject(head) && typeof head.version === 'string' ? head.version : undefined;
    },
    isVerified: version => version === '1.0',
  };
}

const lines = (...values: object[]) => values.map(value => `${JSON.stringify(value)}\n`).join('');
const HEAD = { kind: 'head', version: '1.0' };
const say = (words: string) => ({ kind: 'say', text: words });
const pair = (q: string, a: string) => ({ kind: 'pair', q, a });
const words = (window: RecordWindow) => window.entries.map(entry => ('message' in entry ? (entry.message.content[0] as { text: string }).text : entry.type));

let dir: string;
let toyHome: string;
let claudeHome: string;
let toy: HarnessDefinition;
let counters: ConversationCounters;
let logged: string[];
let registries: RecordReaderRegistry[];

function toyRecord(text: string, sessionId: string = SESSION): string {
  mkdirSync(join(toyHome, 'records'), { recursive: true });
  const path = join(toyHome, 'records', `${sessionId}.log`);
  writeFileSync(path, text);
  return path;
}

function registry(limits: Partial<RecordReaderLimits> = {}, withClaude = false): RecordReaderRegistry {
  const made = new RecordReaderRegistry({
    log: (level, message) => logged.push(`${level} ${message}`),
    counters,
    limits: { pollMs: 20, idleStopMs: 100, ...limits },
    ...(withClaude ? { claudeHome } : {}),
  });
  registries.push(made);
  return made;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-seam-')));
  toyHome = join(dir, 'toy-home');
  claudeHome = join(dir, 'claude-home');
  mkdirSync(join(toyHome, 'records'), { recursive: true });
  mkdirSync(join(claudeHome, 'projects'), { recursive: true });
  toy = toyHarness(toyHome);
  counters = createConversationCounters();
  logged = [];
  registries = [];
});

afterEach(() => {
  for (const made of registries) made.stopAll();
  rmSync(dir, { recursive: true, force: true });
});

describe('the record reader, for a harness unlike Claude Code', () => {
  it("reads lines in the light of the record's head: entries, both of a pair, drops counted by the harness's reasons", async () => {
    const path = toyRecord(lines(HEAD, say('hello'), { kind: 'noise' }, pair('why?', 'because'), say('bye')));
    const lease = registry().acquire(path, SESSION, toy);
    const window = await lease.reader.window();
    expect(words(window)).toEqual(['hello', 'why?', 'because', 'bye']);
    expect(window.entries.map(entry => entry.type)).toEqual(['user', 'user', 'assistant', 'user']);
    expect(window.hasEarlier).toBe(false);
    expect(window.misfit).toBeUndefined();
    expect(lease.reader.version).toBe('1.0');
    expect(Object.fromEntries(lease.reader.counts.drops)).toEqual({ head: 1, noise: 1 });
  });

  it('never splits the entries of one line between two windows', async () => {
    const path = toyRecord(lines(HEAD, say('first'), pair('q', 'a'), say('last')));
    const reader = registry({ windowItems: 2 }).acquire(path, SESSION, toy).reader;
    const latest = await reader.window();
    // Two items fit: the last line, and not the pair, whose two would make three.
    expect(words(latest)).toEqual(['last']);
    expect(latest.hasEarlier).toBe(true);
    const earlier = await reader.before(latest.earliest, 2);
    expect('refused' in earlier).toBe(false);
    expect(words(earlier as RecordWindow)).toEqual(['q', 'a']);
    const earliest = await reader.before((earlier as RecordWindow).earliest, 2);
    expect(words(earliest as RecordWindow)).toEqual(['first']);
    expect((earliest as RecordWindow).hasEarlier).toBe(false);
  });

  it('follows the tail, a pair line included, with the version the head gave', async () => {
    const path = toyRecord(lines(HEAD, say('one')));
    const reader = registry().acquire(path, SESSION, toy).reader;
    const window = await reader.window();
    const heard: ConversationEntry[] = [];
    const joined = reader.follow(window.cursor, event => {
      if (event.type === 'entries') heard.push(...event.entries);
    });
    expect('joined' in joined).toBe(true);
    appendFileSync(path, lines(pair('more?', 'yes')));
    reader.pollNow();
    expect(heard.map(entry => ('message' in entry ? (entry.message.content[0] as { text: string }).text : entry.type))).toEqual(['more?', 'yes']);
    expect(reader.version).toBe('1.0');
  });

  it('waits for a first line not yet complete, then reads in its light', async () => {
    const path = toyRecord('{"kind":"head","ver');
    const reader = registry().acquire(path, SESSION, toy).reader;
    const empty = await reader.window();
    expect(empty.entries).toEqual([]);
    expect(empty.misfit).toBeUndefined();
    appendFileSync(path, `sion":"1.0"}\n${lines(say('now'))}`);
    const window = await reader.window();
    expect(words(window)).toEqual(['now']);
    expect(reader.version).toBe('1.0');
  });

  it('makes every line a misfit when the head does not fit, and logs it once by harness, version and reason', async () => {
    const path = toyRecord(lines(say('no head'), say('still none')));
    const reader = registry().acquire(path, SESSION, toy).reader;
    const window = await reader.window();
    expect(window.entries).toEqual([]);
    expect(window.misfit).toEqual({ reason: 'the record does not start with its head', version: 'unknown' });
    expect(reader.counts.misfits).toBe(2);
    expect(logged.filter(line => line.includes('does not fit'))).toEqual([
      'WARN conversation: Toy unknown wrote an entry the view does not fit: the record does not start with its head',
    ]);
  });

  it('makes a head longer than a line may be a misfit', async () => {
    const path = toyRecord(lines({ ...HEAD, padding: 'x'.repeat(5000) }, say('after')));
    const reader = registry({ maxLineBytes: 4096 }).acquire(path, SESSION, toy).reader;
    const window = await reader.window();
    expect(window.misfit?.reason).toBe("the record's first line is too large to read");
  });

  it("names the harness's own place when a record is not where its harness keeps them", async () => {
    mkdirSync(join(dir, 'elsewhere'), { recursive: true });
    const path = join(dir, 'elsewhere', `${SESSION}.log`);
    writeFileSync(path, lines(HEAD, say('hidden')));
    const reader = registry().acquire(path, SESSION, toy).reader;
    await expect(reader.window()).rejects.toThrow(`the record of session ${SESSION} is not inside the toy's records folder (outside-records)`);
  });

  it("serves Claude Code's records and the toy's from one registry, and refuses one path as both", async () => {
    const claude = createClaudeHarness({ home: claudeHome });
    const projects = join(claudeHome, 'projects', encodeClaudeProjectDir(WS));
    mkdirSync(projects, { recursive: true });
    const claudePath = join(projects, `${CLAUDE_SESSION}.jsonl`);
    writeFileSync(claudePath, lines({ type: 'user', uuid: 'u-1', timestamp: '2026-12-16T00:00:00.000Z', version: '2.1.341', message: { role: 'user', content: 'from Claude Code' } }));
    const toyPath = toyRecord(lines(HEAD, say('from the toy')));
    const shared = registry({}, true);
    const claudeWindow = await shared.acquire(claudePath, CLAUDE_SESSION).reader.window();
    const toyWindow = await shared.acquire(toyPath, SESSION, toy).reader.window();
    expect(words(claudeWindow)).toEqual(['from Claude Code']);
    expect(words(toyWindow)).toEqual(['from the toy']);
    expect(shared.size).toBe(2);
    expect(() => shared.acquire(toyPath, SESSION, claude)).toThrow("record reader of a Toy record asked for as Claude Code's");
  });

  it('a registry without a Claude Code home reads only what is named with its harness', () => {
    const path = toyRecord(lines(HEAD));
    expect(() => registry().acquire(path, SESSION)).toThrow();
  });
});

describe('the harness registry', () => {
  it('finds a definition by harness and the kinds it serves, and refuses two of one id', () => {
    const harnesses = new HarnessRegistry([createClaudeHarness({ home: claudeHome }), toy]);
    expect(harnesses.forAgent({ harness: 'toy', kind: 'architect' })?.id).toBe('toy');
    expect(harnesses.forAgent({ harness: 'toy', kind: 'builder' })).toBeNull();
    expect(harnesses.forAgent({ harness: 'claude', kind: 'machine-manager' })?.id).toBe('claude');
    expect(harnesses.forAgent({ harness: 'agy', kind: 'architect' })).toBeNull();
    expect(harnesses.forAgent({ harness: null, kind: 'architect' })).toBeNull();
    expect(() => new HarnessRegistry([toy, toyHarness(toyHome)])).toThrow("two harness definitions for 'toy'");
  });

  it("Spec 2414, R8.1: each of Tower's definitions has an input profile exactly when its row in the table says it takes input", () => {
    // The definitions Tower reads with (`conversation/tower.ts`), one per row of the table the page reads.
    const definitions = [createClaudeHarness({ home: claudeHome }), createCodexHarness({ home: join(dir, 'codex-home') })];
    expect(definitions.map(definition => definition.id).sort()).toEqual(Object.keys(CONVERSATION_HARNESSES).sort());
    for (const definition of definitions) {
      const row = conversationHarness(definition.id);
      expect(row, definition.id).not.toBeNull();
      expect(definition.input !== null, definition.id).toBe(row!.capabilities.input);
    }
  });
});

describe('the item counter, cloned', () => {
  it('counts on apart from the counter it was cloned from', () => {
    const counter = new ConversationItemCounter('backward');
    counter.add(text('a', 'user', 'one'));
    const copy = counter.clone();
    expect(copy.add(text('b', 'assistant', 'two'))).toBe(1);
    expect(copy.count).toBe(2);
    expect(counter.count).toBe(1);
  });
});

describe('the stream and the entries route, for a harness unlike Claude Code', () => {
  let db: Database.Database;
  let store: AgentStateStore;
  let streams: ConversationStreams;
  let deps: ConversationDeps;
  let server: http.Server;
  let base: string;
  let opened: AbortController[];
  const terminals: Record<string, WorkspaceTerminals> = {};
  const sessions = new Map<string, { command: string; launchArgs: string[]; cwd: string; harness: string | null }>();

  beforeEach(async () => {
    opened = [];
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    const setting = new ConversationViewSettingStore(() => db);
    setting.set('on');
    store = new AgentStateStore();
    terminals[WS] = {
      architects: new Map([['toy-arch', 't-toy'], ['claude-arch', 't-claude']]),
      builders: new Map([['TOY-1', 't-toy-builder']]),
      shells: new Map(),
      fileTabs: new Map(),
    };
    sessions.clear();
    sessions.set('t-toy', { command: 'toy', launchArgs: [], cwd: WS, harness: 'toy' });
    sessions.set('t-claude', { command: 'claude', launchArgs: [], cwd: WS, harness: 'claude' });
    sessions.set('t-toy-builder', { command: 'toy', launchArgs: [], cwd: `${WS}/.builders/toy-1`, harness: 'toy' });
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
    });
    deps = {
      setting,
      agents,
      store,
      registry: registry(),
      harnesses: new HarnessRegistry([createClaudeHarness({ home: claudeHome }), toy]),
      counters,
      log: () => {},
      pingMs: 60_000,
      sessionCheckMs: 50,
      nudgeMs: 60_000,
    };
    streams = new ConversationStreams(deps);
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const match = url.pathname.match(/^\/conversation\/([^/]+)\/(stream|entries)$/);
      if (match === null) {
        res.writeHead(404).end();
        return;
      }
      if (match[2] === 'stream') void streams.handle(req, res, WS, match[1], url);
      else void handleConversationEntries(req, res, deps, WS, match[1], url);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    for (const controller of opened) controller.abort();
    streams.stop();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  });

  /** The stream's frames until `count` have come, or it ends. */
  async function frames(path: string, count: number): Promise<Array<Record<string, unknown>>> {
    const controller = new AbortController();
    opened.push(controller);
    const res = await fetch(`${base}${path}`, { signal: controller.signal });
    const got: Array<Record<string, unknown>> = [];
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const deadline = Date.now() + 3000;
    while (got.length < count && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let split = buffer.indexOf('\n\n'); split !== -1; split = buffer.indexOf('\n\n')) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        if (!frame.startsWith('data: ')) continue;
        const parsed = JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>;
        if (parsed.type !== 'ping') got.push(parsed);
      }
    }
    controller.abort();
    return got;
  }

  function report(name: string, sessionId: string, record?: string): void {
    store.apply(WS, name, { agent: { kind: 'architect', workspacePath: WS, name }, sessionId, event: 'session-started', at: Date.now(), ...(record === undefined ? {} : { record }) });
  }

  it("streams a toy architect's conversation by its record as reported, verified by the toy's own check", async () => {
    const path = toyRecord(lines(HEAD, say('hello'), pair('why?', 'because')));
    report('toy-arch', SESSION, path);
    const got = await frames('/conversation/t-toy/stream', 3);
    expect(got[0]).toMatchObject({ type: 'hello', supported: true, agent: { kind: 'architect', id: 'toy-arch' }, verified: true, version: '1.0' });
    expect(got[1]).toMatchObject({ type: 'session', sessionId: SESSION, recordFound: true, verified: true, version: '1.0' });
    expect(got[2]).toMatchObject({ type: 'entries', sessionId: SESSION });
    expect((got[2].entries as ConversationEntry[]).map(entry => entry.uuid)).toEqual([
      expect.stringMatching(/^say-/), expect.stringMatching(/^q-/), expect.stringMatching(/^a-/),
    ]);
  });

  it('has no session for a toy agent that has not reported: the toy names no launch session', async () => {
    const got = await frames('/conversation/t-toy/stream', 2);
    expect(got[0]).toMatchObject({ type: 'hello', supported: true, verified: false });
    expect(got[1]).toMatchObject({ type: 'session', sessionId: null, recordFound: false });
  });

  it('refuses a toy builder (a kind the toy does not serve) as an agent the view does not read', async () => {
    const got = await frames('/conversation/t-toy-builder/stream', 1);
    expect(got[0]).toMatchObject({ type: 'hello', supported: false, reason: 'not-claude-code', agent: { kind: 'builder', id: 'TOY-1' } });
    const page = await fetch(`${base}/conversation/t-toy-builder/entries?before=x&limit=1`);
    expect(page.status).toBe(404);
    expect(await page.json()).toEqual({ error: 'NOT_CLAUDE_CODE' });
  });

  it("ignores and counts a reported path outside the toy's records, and looks nowhere else for it", async () => {
    mkdirSync(join(dir, 'elsewhere'), { recursive: true });
    const outside = join(dir, 'elsewhere', `${SESSION}.log`);
    writeFileSync(outside, lines(HEAD, say('hidden')));
    report('toy-arch', SESSION, outside);
    const got = await frames('/conversation/t-toy/stream', 2);
    expect(got[1]).toMatchObject({ type: 'session', sessionId: SESSION, recordFound: false });
    expect(Object.fromEntries(counters.recordsRejected)).toEqual({ 'outside-records': 1 });
  });

  it("pages back through a toy record with the entries route, a pair's two entries together", async () => {
    const path = toyRecord(lines(HEAD, say('first'), pair('q', 'a'), say('last')));
    report('toy-arch', SESSION, path);
    const got = await frames('/conversation/t-toy/stream', 3);
    const end = got[2].cursor as string;
    const page = async (before: string) => {
      const res = await fetch(`${base}/conversation/t-toy/entries?before=${encodeURIComponent(before)}&limit=2`);
      expect(res.status).toBe(200);
      return await res.json() as { entries: ConversationEntry[]; cursor: string; hasEarlier: boolean };
    };
    const said = (entries: ConversationEntry[]) => entries.map(entry => ('message' in entry ? (entry.message.content[0] as { text: string }).text : entry.type));
    const latest = await page(end);
    // Two items fit: the last line, and not the pair, whose two would make three.
    expect(said(latest.entries)).toEqual(['last']);
    expect(latest.hasEarlier).toBe(true);
    const earlier = await page(latest.cursor);
    expect(said(earlier.entries)).toEqual(['q', 'a']);
    const earliest = await page(earlier.cursor);
    expect(said(earliest.entries)).toEqual(['first']);
    expect(earliest.hasEarlier).toBe(false);
  });
});
