/**
 * Spec 2410, SC-SEAM-3: Claude Code's frames, byte for byte, recorded before the harness seam was made
 * and checked after it.
 *
 * Every frame a stream writes for a Claude Code agent (`hello`, `session`, `entries`, `state`, `reset`,
 * `misfit`) and every answer of the entries route, for the same records and reports, as raw text, in
 * `fixtures/golden/claude-frames.txt`. Two things in them change from run to run and are written in a
 * fixed form: a cursor's file identity (its device and inode, numbered by first appearance) and nothing
 * else; the reports' times come from a fixed clock. Pings and SSE comments are left out.
 *
 * Not here, on purpose: a Codex architect's or builder's refusal (it becomes the view in this spec, R2.4),
 * and anything that depends on the platform (links, file modes), so one file holds on every runner.
 */

import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import { encodeClaudeProjectDir } from '../../../utils/claude-session-discovery.js';
import { SessionLineage } from '../../../utils/session-lineage.js';
import { MACHINE_SCOPE_KEY, MachineManagerAgentState } from '../../agent-state/machine-scope.js';
import { AgentStateStore } from '../../agent-state/store.js';
import type { WorkspaceTerminals } from '../../tower-types.js';
import { ConversationAgentDirectory } from '../agents.js';
import { createConversationCounters, type ConversationCounters } from '../counters.js';
import { handleConversationEntries } from '../entries-route.js';
import { MachineManagerAgentLookup } from '../machine-agent.js';
import { decodeCursor, encodeCursor, RecordReaderRegistry, type RecordReaderLimits } from '../record-reader.js';
import { followAgentSession } from '../session-record.js';
import { ConversationViewSettingStore } from '../setting.js';
import { ConversationStreams, type ConversationDeps } from '../stream.js';

const WS = '/work/golden';
const MM_CWD = '/home/owner/machine-manager';
const BUILDER_CWD = `${WS}/.builders/spir-7`;
const VERIFIED = '2.1.341';
const UNVERIFIED = '2.1.340';
/** The rich record (`fixtures/marker-record.jsonl`): every kind of line Claude Code writes, and its session. */
const MARKER = join(__dirname, 'fixtures', 'marker-record.jsonl');
const MARKER_SESSION = 'f1e2d3c4-2136-4a5b-8c7d-0000000005c1';
const S1 = '9a1d0e5f-2410-4c3d-9e8f-000000000001';
const S2 = '9a1d0e5f-2410-4c3d-9e8f-000000000002';
const S3 = '9a1d0e5f-2410-4c3d-9e8f-000000000003';
const MOVED = '9a1d0e5f-2410-4c3d-9e8f-0000000000d1';
const BUILDER_SESSION = '9a1d0e5f-2410-4c3d-9e8f-0000000000b1';
const MM_SESSION = '9a1d0e5f-2410-4c3d-9e8f-0000000000a1';
const GOLDEN = './fixtures/golden/claude-frames.txt';

const at = (second: number) => `2026-12-16T00:00:${String(second).padStart(2, '0')}.000Z`;
const prompt = (n: number | string, version = VERIFIED) => ({ type: 'user', uuid: `p-${n}`, timestamp: at(1), version, message: { role: 'user', content: `Prompt ${n}` } });
const reply = (n: number | string, version = VERIFIED) => ({
  type: 'assistant', uuid: `r-${n}`, timestamp: at(2), version,
  message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text: `Reply ${n}` }, { type: 'tool_use', id: `tu-${n}`, name: 'Bash', input: { command: `echo ${n}` } }] },
});
const result = (n: number | string, version = VERIFIED) => ({
  type: 'user', uuid: `t-${n}`, timestamp: at(3), version,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${n}`, content: `out ${n}` }] },
});
const misshapen = (n: number, version = VERIFIED) => ({ type: 'user', uuid: `bad-${n}`, timestamp: at(4), version, message: { role: 'user', content: { not: 'blocks' } } });
const derivedFrom = (from: string) => ({ type: 'derived-from', v: 1, sessionId: MOVED, sessions: [{ type: 'claude_code_session', id: from, via: 'fork' }] });
const lines = (...entries: object[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

let dir: string;
let home: string;
let db: Database.Database;
let setting: ConversationViewSettingStore;
let store: AgentStateStore;
let machine: MachineManagerAgentState;
let counters: ConversationCounters;
let registries: RecordReaderRegistry[];
let streams: ConversationStreams[];
let workspaceDeps: ConversationDeps;
let workspaceStreams: ConversationStreams;
let machineDeps: ConversationDeps;
let machineStreams: ConversationStreams;
let server: http.Server;
let base: string;
let clock: number;
let files: Map<string, string>;
let machineUndetermined: boolean;
let machineRecordSession: string | null;
let opened: AbortController[];

const terminals: Record<string, WorkspaceTerminals> = {};
const sessions = new Map<string, { command: string; launchArgs: string[]; cwd: string; harness: string | null }>();

function projectDir(cwd: string): string {
  return join(home, 'projects', encodeClaudeProjectDir(cwd));
}

function recordPath(sessionId: string, cwd: string = WS): string {
  return join(projectDir(cwd), `${sessionId}.jsonl`);
}

let kept = 0;

/**
 * Keep the file at `path`, about to be replaced, linked outside Claude Code's home until the test ends. The
 * golden numbers a cursor's file by its device and inode, and Linux hands a freed inode to the next file
 * made: a later record would take an earlier one's number, and every number after it would shift.
 */
function keepInode(path: string): void {
  if (!existsSync(path)) return;
  mkdirSync(join(dir, 'kept'), { recursive: true });
  linkSync(path, join(dir, 'kept', String(++kept)));
}

/** Write a record whole: written beside it and renamed into place, so no reader ever sees it part-written. */
function writeRecord(sessionId: string, text: string, cwd: string = WS): string {
  mkdirSync(projectDir(cwd), { recursive: true });
  const path = recordPath(sessionId, cwd);
  const beside = join(dir, `${sessionId}.writing`);
  writeFileSync(beside, text);
  keepInode(path);
  renameSync(beside, path);
  return path;
}

function report(name: string, sessionId: string, event: 'session-started' | 'turn-started' | 'turn-ended', record?: string): void {
  clock += 1_000;
  store.apply(WS, name, { agent: { kind: 'architect', workspacePath: WS, name }, sessionId, event, at: clock, ...(record === undefined ? {} : { record }) });
}

function machineReport(sessionId: string, event: 'session-started' | 'turn-started' | 'turn-ended', record?: string): void {
  clock += 1_000;
  machine.apply({ agent: { kind: 'machine-manager' }, sessionId, event, at: clock, ...(record === undefined ? {} : { record }) });
}

function makeRegistry(limits: Partial<RecordReaderLimits> = {}): RecordReaderRegistry {
  const made = new RecordReaderRegistry({ log: () => {}, claudeHome: home, counters, limits: { pollMs: 20, idleStopMs: 100, ...limits } });
  registries.push(made);
  return made;
}

function directory(): ConversationAgentDirectory {
  return new ConversationAgentDirectory({
    entryOf: workspacePath => terminals[workspacePath],
    workspaces: () => Object.keys(terminals),
    sessionOf: terminalId => sessions.get(terminalId),
    harnessOf: session => (session as unknown as { harness: string | null }).harness,
    architectSessionId: () => null,
    readFile: path => {
      const text = files.get(path);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      if (text === 'EACCES') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return text;
    },
    normalizeWorkspace: path => path,
  });
}

function buildDeps(overrides: Partial<ConversationDeps> = {}): ConversationDeps {
  return {
    setting,
    agents: directory(),
    store,
    registry: makeRegistry(),
    claudeHome: home,
    counters,
    log: () => {},
    pingMs: 60_000,
    sessionCheckMs: 50,
    nudgeMs: 60_000,
    ...overrides,
  };
}

function serveWorkspace(deps: ConversationDeps): void {
  workspaceDeps = deps;
  workspaceStreams = new ConversationStreams(deps);
  streams.push(workspaceStreams);
}

function serveMachine(): void {
  const lookup = new MachineManagerAgentLookup({
    liveTerminalId: () => 't-mm',
    sessionOf: terminalId => sessions.get(terminalId),
    harnessOf: session => (session as unknown as { harness: string | null }).harness,
    recordSessionId: () => machineRecordSession,
    conversationUndetermined: () => machineUndetermined,
  });
  machineDeps = { ...buildDeps(), agents: lookup, store: machine.store, registry: workspaceDeps.registry };
  machineStreams = new ConversationStreams(machineDeps);
  streams.push(machineStreams);
}

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-golden-')));
  home = join(dir, 'claude-home');
  mkdirSync(join(home, 'projects'), { recursive: true });
  files = new Map();
  opened = [];
  registries = [];
  streams = [];
  // A fixed clock, in the past, so the reported times in `state` are the same on every run.
  clock = Date.UTC(2026, 4, 1);
  machineUndetermined = false;
  machineRecordSession = null;
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  setting = new ConversationViewSettingStore(() => db);
  setting.set('on');
  store = new AgentStateStore();
  machine = new MachineManagerAgentState();
  counters = createConversationCounters();

  terminals[WS] = {
    architects: new Map([['main', 't-main'], ['second', 't-second'], ['agy-arch', 't-agy']]),
    builders: new Map([['SPIR-7', 't-builder']]),
    shells: new Map([['shell-1', 't-shell']]),
    fileTabs: new Map(),
  };
  sessions.clear();
  sessions.set('t-main', { command: 'claude', launchArgs: [], cwd: WS, harness: 'claude' });
  sessions.set('t-second', { command: 'claude', launchArgs: [], cwd: WS, harness: 'claude' });
  sessions.set('t-agy', { command: 'agy', launchArgs: [], cwd: WS, harness: 'agy' });
  sessions.set('t-builder', { command: '', launchArgs: [], cwd: BUILDER_CWD, harness: 'claude' });
  sessions.set('t-shell', { command: 'bash', launchArgs: [], cwd: WS, harness: null });
  sessions.set('t-mm', { command: 'claude', launchArgs: [], cwd: MM_CWD, harness: 'claude' });

  serveWorkspace(buildDeps());
  serveMachine();
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = url.pathname.match(/^\/(a|m)\/conversation\/([^/]+)\/(stream|entries)$/);
    if (match === null) {
      res.writeHead(404).end();
      return;
    }
    const machineRoute = match[1] === 'm';
    const scope = machineRoute ? MACHINE_SCOPE_KEY : WS;
    if (match[3] === 'stream') void (machineRoute ? machineStreams : workspaceStreams).handle(req, res, scope, match[2], url);
    else void handleConversationEntries(req, res, machineRoute ? machineDeps : workspaceDeps, scope, match[2], url);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const controller of opened) controller.abort();
  for (const made of streams) made.stop();
  for (const made of registries) made.stopAll();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// --- frames as written ---

/** One stream as the page reads it, keeping each `data` frame's raw text. */
interface RawStream {
  /** Every `data` frame so far, as written (without `data: ` and the blank line). */
  frames: string[];
  ended: boolean;
  /** Wait until a frame not yet waited for matches; returns its text. */
  until(match: (frame: { type: string } & Record<string, unknown>) => boolean, timeoutMs?: number): Promise<string>;
  /** Wait until the stream ends. */
  end(timeoutMs?: number): Promise<void>;
}

async function openRaw(path: string): Promise<RawStream> {
  const controller = new AbortController();
  opened.push(controller);
  const res = await fetch(`${base}${path}`, { signal: controller.signal });
  let waited = 0;
  const stream: RawStream = {
    frames: [],
    ended: false,
    async until(match, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        while (waited < stream.frames.length) {
          const text = stream.frames[waited];
          waited += 1;
          if (match(JSON.parse(text) as { type: string })) return text;
        }
        if (stream.ended) throw new Error(`stream ended; frames: ${stream.frames.join(' | ')}`);
        if (Date.now() > deadline) throw new Error(`no matching frame within ${timeoutMs} ms; frames: ${stream.frames.join(' | ')}`);
        await new Promise(resolve => setTimeout(resolve, 10));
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
        buffer += decoder.decode(value, { stream: true });
        for (let split = buffer.indexOf('\n\n'); split !== -1; split = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          if (!frame.startsWith('data: ')) continue;
          const text = frame.slice('data: '.length);
          if ((JSON.parse(text) as { type: string }).type !== 'ping') stream.frames.push(text);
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

const streamPath = (terminalId: string, after?: string, route: 'a' | 'm' = 'a') =>
  `/${route}/conversation/${terminalId}/stream${after === undefined ? '' : `?after=${encodeURIComponent(after)}`}`;

/** The entries route's answer: its status and its body as written. */
async function pageRaw(terminalId: string, query: string, route: 'a' | 'm' = 'a', method = 'GET'): Promise<string> {
  const res = await fetch(`${base}/${route}/conversation/${terminalId}/entries${query}`, { method });
  return `${res.status} ${await res.text()}`;
}

type Frame = { type: string } & Record<string, unknown>;
const ofType = (type: string) => (frame: Frame) => frame.type === type;
const initialWindow = (frame: Frame) => frame.type === 'entries' && frame.initial === true;

/** A cursor in a frame, as the page would send it back. */
function cursorIn(frameText: string, field: 'cursor' | 'earliest' = 'cursor'): string {
  return (JSON.parse(frameText) as Record<string, string>)[field];
}

/**
 * The record, the golden file's sections: each named, then its frames and answers one per line, with
 * each cursor's file identity numbered by first appearance across the whole file.
 */
class Golden {
  private readonly out: string[] = [];
  private readonly identities = new Map<string, number>();

  section(name: string, texts: string[]): void {
    this.out.push(`## ${name}`, ...texts.map(text => this.fixed(text)), '');
  }

  text(): string {
    return this.out.join('\n');
  }

  private fixed(text: string): string {
    return text.replace(/"(cursor|earliest)":"([A-Za-z0-9_-]+)"/g, (whole, field: string, value: string) => {
      const cursor = decodeCursor(value);
      if (cursor === null) return whole;
      const key = `${cursor.identity.dev}:${cursor.identity.ino}`;
      if (!this.identities.has(key)) this.identities.set(key, this.identities.size + 1);
      return `"${field}":"<cursor ${cursor.sessionId} file#${this.identities.get(key)} @${cursor.offset}>"`;
    });
  }
}

describe('Claude Code\'s frames (SC-SEAM-3)', () => {
  it('are byte-identical to those recorded before the seam', async () => {
    const golden = new Golden();

    // --- hello for what the view does not read ---
    const shell = await openRaw(streamPath('t-shell'));
    await shell.end();
    golden.section('hello: a shell', shell.frames);

    const agy = await openRaw(streamPath('t-agy'));
    await agy.end();
    golden.section('hello: an architect on another harness', agy.frames);

    setting.set('off');
    const off = await openRaw(streamPath('t-main'));
    await off.end();
    golden.section('hello: the setting off', [...off.frames, await pageRaw('t-main', '?before=x')]);
    setting.set('on');

    // --- the rich record: every kind of line, its window and a page back ---
    const marker = readFileSync(MARKER, 'utf8');
    writeRecord(MARKER_SESSION, marker);
    report('main', MARKER_SESSION, 'session-started', recordPath(MARKER_SESSION));
    const rich = await openRaw(streamPath('t-main'));
    const richWindow = await rich.until(initialWindow);
    await rich.until(ofType('state'));
    golden.section('stream: the rich record', rich.frames);
    golden.section('entries route: the rich record, three items back from its end', [
      await pageRaw('t-main', `?before=${encodeURIComponent(cursorIn(richWindow))}&limit=3`),
      await pageRaw('t-main', `?before=${encodeURIComponent(cursorIn(richWindow, 'earliest'))}`),
    ]);

    // --- a verified record followed: tail, state, misfit, shrink, replace, new session ---
    writeRecord(S1, lines(prompt(1), reply(1), result(1)));
    report('second', S1, 'session-started', recordPath(S1));
    const live = await openRaw(streamPath('t-second'));
    await live.until(ofType('state'));
    appendFileSync(recordPath(S1), lines(prompt(2), reply(2)));
    await live.until(ofType('entries'));
    report('second', S1, 'turn-started', recordPath(S1));
    await live.until(ofType('state'));
    appendFileSync(recordPath(S1), lines(misshapen(1)));
    await live.until(ofType('misfit'));
    appendFileSync(recordPath(S1), lines(result(2)));
    await live.until(ofType('entries'));
    report('second', S1, 'turn-ended', recordPath(S1));
    await live.until(ofType('state'));
    // Cut to its first line in one step: the same file, shorter.
    truncateSync(recordPath(S1), Buffer.byteLength(lines(prompt(1))));
    await live.until(ofType('reset'));
    await live.until(initialWindow);
    const replacement = join(dir, 'replacement.jsonl');
    writeFileSync(replacement, lines(prompt('new'), reply('new')));
    keepInode(recordPath(S1));
    renameSync(replacement, recordPath(S1));
    await live.until(ofType('reset'));
    await live.until(initialWindow);
    writeRecord(S2, lines(prompt('s2', UNVERIFIED)));
    report('second', S2, 'session-started', recordPath(S2));
    await live.until(ofType('session'));
    await live.until(initialWindow);
    await live.until(ofType('state'));
    golden.section('stream: tail, state, misfit, shrunk, replaced, a new session', live.frames);

    // --- reconnecting by cursor: a usable one, and one for another session ---
    const windowFrame = live.frames.filter(text => initialWindow(JSON.parse(text) as Frame)).at(-1) as string;
    appendFileSync(recordPath(S2), lines(reply('s2', UNVERIFIED)));
    await live.until(ofType('entries'));
    const resumed = await openRaw(streamPath('t-second', cursorIn(windowFrame)));
    await resumed.until(ofType('state'));
    golden.section('stream: reconnected by a usable cursor', resumed.frames);
    const stale = await openRaw(streamPath('t-second', encodeCursor({ sessionId: S1, identity: { dev: 1n, ino: 1n }, offset: 0 })));
    await stale.until(ofType('state'));
    golden.section('stream: reconnected by a cursor for another session', stale.frames);

    // --- no record yet, then one ---
    report('main', S3, 'session-started', recordPath(S3));
    const waiting = await openRaw(streamPath('t-main'));
    await waiting.until(ofType('state'));
    writeRecord(S3, lines(prompt('late')));
    await waiting.until(initialWindow);
    golden.section('stream: no record yet, then its record', waiting.frames);

    // --- a builder's launch session, its record found where resume looks ---
    files.set(join(BUILDER_CWD, '.builder-session-id'), `${BUILDER_SESSION}\n`);
    writeRecord(BUILDER_SESSION, lines(prompt('b'), reply('b')), BUILDER_CWD);
    const builder = await openRaw(streamPath('t-builder'));
    await builder.until(ofType('state'));
    golden.section('stream: a builder\'s launch session, its record discovered', builder.frames);

    // --- a launch session that cannot be read ---
    files.set(join(BUILDER_CWD, '.builder-session-id'), 'EACCES');
    serveWorkspace(buildDeps());
    const unreadable = await openRaw(streamPath('t-builder'));
    await unreadable.end();
    golden.section('stream: a launch session that cannot be read', unreadable.frames);

    // --- a line too large to read ---
    writeRecord(S1, lines(prompt('big'), { ...reply('big'), message: { id: 'msg_big', role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(5000) }] } }, reply('after')));
    report('second', S1, 'session-started', recordPath(S1));
    serveWorkspace(buildDeps({ registry: makeRegistry({ maxLineBytes: 4096 }) }));
    const large = await openRaw(streamPath('t-second'));
    await large.until(ofType('state'));
    golden.section('stream: a line too large to read', large.frames);

    // --- the derived record of issue #2275, followed ---
    serveWorkspace(buildDeps({ follow: (agent, sessionId) => followAgentSession(new SessionLineage(), home, agent, sessionId, () => []) }));
    writeRecord(MOVED, lines(derivedFrom(S3), prompt('moved')));
    const moved = await openRaw(streamPath('t-main'));
    const movedWindow = await moved.until(initialWindow);
    await moved.until(ofType('state'));
    golden.section('stream: a derived record followed', [...moved.frames, await pageRaw('t-main', `?before=${encodeURIComponent(cursorIn(movedWindow, 'earliest'))}`)]);
    serveWorkspace(buildDeps());

    // --- the entries route's refusals ---
    const someCursor = encodeURIComponent(encodeCursor({ sessionId: S3, identity: { dev: 1n, ino: 1n }, offset: 0 }));
    golden.section('entries route: refusals', [
      await pageRaw('t-main', '?before=x', 'a', 'POST'),
      await pageRaw('t-nothing', `?before=${someCursor}`),
      await pageRaw('t-shell', `?before=${someCursor}`),
      await pageRaw('t-agy', `?before=${someCursor}`),
      await pageRaw('t-main', ''),
      await pageRaw('t-main', '?before=not-a-cursor'),
      await pageRaw('t-main', `?before=${someCursor}&limit=0`),
      await pageRaw('t-main', `?before=${someCursor}&limit=301`),
      await pageRaw('t-main', `?before=${encodeURIComponent(encodeCursor({ sessionId: S1, identity: { dev: 1n, ino: 1n }, offset: 0 }))}`),
      await pageRaw('t-main', `?before=${someCursor}`),
    ]);

    // --- the Machine Manager, in machine scope ---
    writeRecord(MM_SESSION, lines(prompt('mm'), reply('mm'), prompt('mm2')), MM_CWD);
    machine.beginRun(clock);
    machineReport(MM_SESSION, 'session-started', recordPath(MM_SESSION, MM_CWD));
    const mm = await openRaw(streamPath('t-mm', undefined, 'm'));
    const mmWindow = await mm.until(initialWindow);
    await mm.until(ofType('state'));
    golden.section('machine: the Machine Manager\'s stream and a page back', [
      ...mm.frames,
      await pageRaw('t-mm', `?before=${encodeURIComponent(cursorIn(mmWindow))}&limit=1`, 'm'),
      await pageRaw('t-main', `?before=${someCursor}`, 'm'),
    ]);

    machine = new MachineManagerAgentState();
    machine.beginRun(clock);
    machineRecordSession = S2.replace('000000000002', '0000000000a2');
    machineUndetermined = true;
    serveMachine();
    const undetermined = await openRaw(streamPath('t-mm', undefined, 'm'));
    await undetermined.until(ofType('state'));
    golden.section('machine: a conversation Tower cannot determine (#2252)', undetermined.frames);

    sessions.set('t-mm', { command: 'codex', launchArgs: [], cwd: MM_CWD, harness: 'codex' });
    serveMachine();
    const codexMachine = await openRaw(streamPath('t-mm', undefined, 'm'));
    await codexMachine.end();
    golden.section('machine: a Machine Manager on Codex (SC-SEAM-4)', [...codexMachine.frames, await pageRaw('t-mm', `?before=${someCursor}`, 'm')]);

    await expect(golden.text()).toMatchFileSnapshot(GOLDEN);
  });
});
