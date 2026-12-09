/**
 * Spec 2136, phase 4: record the live card's captures (SC1.10, SC1.11) from real Claude Code.
 *
 * A handful of `haiku` turns from invented prompts, on a scratch Tower (`lib/scratch-claude-tower.mts`)
 * running this package's build. Per turn it saves the screen as it stood before the turn (a
 * serialized snapshot of the visible rows, the prelude), every output frame after it with its time,
 * the agent's turn states as Tower's conversation stream reported them, and the recorded text of each
 * reply block (through the stream, so through the allowlist).
 *
 * Keys are sent only on a screen identified first: the empty composer, the folder-trust question for
 * this run's own scratch folder, or, in the permission turn, Claude Code's own permission dialog with
 * "Yes" selected. On any other screen (another account's session, an update prompt, a sign-in
 * screen, anything unrecognised) it sends nothing, stops the scratch Tower and exits non-zero.
 *
 * Privacy, three layers; any failure saves nothing:
 *   1. a neutral environment (the scratch module: a workspace under /tmp, a fresh neutral repository);
 *   2. a scan of every byte and of every row of every frame, replayed into an emulator, for this
 *      machine's user name, full name, host name, home path, the repository's path, the git
 *      identities configured on the machine, and the account, organisation and name Claude Code's
 *      start screen shows (replaced first, wherever they appear, by same-length placeholders), and for
 *      any e-mail-shaped string and any `/Users/` or `/home/` path. The values are read during the run
 *      and never written down or printed;
 *   3. every distinct rendered row is written to `<run folder>/rows-for-reading.txt`, which a person
 *      reads in full before the captures are committed.
 *
 * Usage (from packages/codev, after the build):
 *   pnpm claude-live-captures [--port 14338] [--out <dir>] [--only long-110,permission]
 *
 * The run folder is kept (it holds the rows to read); remove it afterwards.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';
import WebSocket from 'ws';
import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import type { ITerminalAddon, Terminal as HeadlessTerminal } from '@xterm/headless';
import { classifyBuffer } from '../dist/agent-farm/servers/render-gate.js';
import { CLAUDE_PROFILE } from '../dist/agent-farm/servers/gate-profiles.js';
import {
  checkModelKeyUnchanged,
  readModelKey,
  realClaudeHome,
  realHome,
  startScratchClaudeTower,
  type ScratchClaudeTower,
} from './lib/scratch-claude-tower.mts';

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;
const HERE = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- arguments

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const PORT = Number(arg('port', '14338'));
const OUT = resolve(arg('out', join(HERE, '../src/agent-farm/servers/conversation/live/__tests__/captures')));
const ONLY = arg('only', '').split(',').filter(Boolean);
const MODEL = 'haiku';

// ---------------------------------------------------------------- the turns

interface Scenario {
  name: string;
  cols: number;
  rows: number;
  prompt: string;
  /** Type a line at the terminal and deliver a message through `/api/send` while the reply streams. */
  queueAndMessage?: { line: string; message: string };
  /** Answer Claude Code's permission dialog with Yes, once identified. */
  answerPermission?: boolean;
}

const SCENARIOS: Scenario[] = [
  {
    name: 'long-110',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write about 1,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how lighthouses guided ships before satellite navigation.',
  },
  {
    name: 'table-code',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write a short markdown note about three sorting algorithms: one paragraph of introduction, a markdown table comparing them (columns: name, average time, extra memory, stable), a fenced TypeScript code block of about 15 lines implementing insertion sort, and a closing paragraph.',
  },
  {
    name: 'read-between',
    cols: 110,
    rows: 40,
    prompt: 'First write two sentences saying what you are about to do. Then use the Read tool to read src/fixture.ts. Then, with no further tool calls, write about 200 words explaining that file.',
  },
  {
    name: 'queued-and-message',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write about 700 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how bread dough rises.',
    queueAndMessage: {
      line: 'When you are done, reply with only the word done.',
      message: 'A note from a teammate: no reply is needed.',
    },
  },
  {
    name: 'permission',
    cols: 110,
    rows: 40,
    prompt: 'Write one short paragraph about what a greeting file is for. Then use the Bash tool to run exactly: echo hello > greeting.txt. Then write one short paragraph saying what happened.',
    answerPermission: true,
  },
  {
    name: 'long-40',
    cols: 40,
    rows: 40,
    prompt: 'Do not use any tools. Write about 1,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how canal locks move boats between different water levels.',
  },
];

// ---------------------------------------------------------------- small helpers

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);

class Stopped extends Error {}

/** Set when the conversation stream fails or reports something that stops the run; every wait checks it. */
let streamFailure: Error | null = null;

function checkStream(): void {
  if (streamFailure !== null) throw streamFailure;
}

async function waitFor<T>(what: string, ms: number, probe: () => T | false | null | undefined): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    checkStream();
    const value = probe();
    if (value) return value;
    if (Date.now() > end) throw new Stopped(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

// ---------------------------------------------------------------- the values never to save

interface Sensitive {
  /** Category → values (never printed). */
  values: Map<string, string[]>;
  /** Values replaced by placeholders before the scan: what Claude Code's start screen shows of the account. */
  replaced: string[];
}

const STOPWORDS = new Set(['organization', 'organisation', 'personal', 'team', 'inc', 'llc', 'ltd', 'the', 'and', 'account']);

function tokens(value: string): string[] {
  return value.split(/[\s'’.,@]+/).filter(token => token.length >= 4 && !STOPWORDS.has(token.toLowerCase()));
}

function tryRun(command: string, args: string[], cwd?: string): string {
  try {
    return execFileSync(command, args, { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function gatherSensitive(): Sensitive {
  const values = new Map<string, string[]>();
  const add = (category: string, ...found: string[]) => {
    const kept = found.map(value => value.trim()).filter(value => value.length >= 3);
    if (kept.length > 0) values.set(category, [...(values.get(category) ?? []), ...kept]);
  };
  const user = userInfo();
  add('user name', user.username);
  const fullName = tryRun('id', ['-F']);
  add('full name', fullName, ...tokens(fullName));
  const host = hostname();
  add('host name', host, host.split('.')[0], tryRun('scutil', ['--get', 'ComputerName']), tryRun('scutil', ['--get', 'LocalHostName']));
  add('home path', realHome());
  const top = tryRun('git', ['rev-parse', '--show-toplevel'], HERE);
  const common = tryRun('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], HERE);
  add('repository path', top, common ? dirname(common) : '');
  for (const key of ['user.name', 'user.email']) {
    for (const scope of ['--global', '--system']) {
      const found = tryRun('git', ['config', scope, '--get-all', key]).split('\n');
      add('git identity', ...found, ...found.flatMap(tokens));
    }
    const local = tryRun('git', ['config', '--get-all', key], HERE).split('\n');
    add('git identity', ...local, ...local.flatMap(tokens));
  }
  const replaced: string[] = [];
  const accountFile = join(realHome(), '.claude.json');
  if (existsSync(accountFile)) {
    const account = (JSON.parse(readFileSync(accountFile, 'utf8')) as { oauthAccount?: Record<string, unknown> }).oauthAccount ?? {};
    for (const field of ['emailAddress', 'organizationName', 'displayName']) {
      const value = account[field];
      if (typeof value !== 'string' || value.trim().length < 3) continue;
      add('account', value, ...tokens(value));
      replaced.push(value, ...tokens(value));
    }
  }
  replaced.sort((a, b) => b.length - a.length);
  return { values, replaced };
}

const EMAIL_SHAPED = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/;
const HOME_PATH = /\/(?:Users|home)\//;

/** Between two words of a value: a space, or the cursor-forward a serialized screen writes for one. */
const WORD_GAP = '(?: |\\x1b\\[\\d*C)';
const WORD_GAP_SPLIT = /( |\x1b\[\d*C)/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Each word of a match replaced by as many `x` as it has characters; the gaps between them kept. */
function placeholder(match: string): string {
  return match.split(WORD_GAP_SPLIT).map((part, i) => (i % 2 === 1 ? part : 'x'.repeat([...part].length))).join('');
}

/**
 * Same-length placeholders for the account's values, and any of their truncations Claude Code ends
 * with `…`. A value's words may be separated by a space or, in a serialized screen, by a cursor-forward.
 */
function replaceAccount(text: string, sensitive: Sensitive): string {
  let out = text;
  for (const value of sensitive.replaced) {
    const chars = [...value];
    const pattern = (head: string) => head.split(' ').map(escapeRegExp).join(WORD_GAP);
    out = out.replace(new RegExp(pattern(value), 'g'), placeholder);
    for (let k = chars.length - 1; k >= 4; k -= 1) {
      out = out.replace(new RegExp(`${pattern(chars.slice(0, k).join(''))}…`, 'g'), match => `${placeholder(match.slice(0, -1))}…`);
    }
  }
  return out;
}

/** The categories found in `text` (never the values). */
function findSensitive(text: string, sensitive: Sensitive): string[] {
  const hits: string[] = [];
  for (const [category, values] of sensitive.values) {
    if (values.some(value => text.includes(value))) hits.push(category);
  }
  if (EMAIL_SHAPED.test(text)) hits.push('e-mail-shaped string');
  if (HOME_PATH.test(text)) hits.push('home-directory path');
  return hits;
}

// ---------------------------------------------------------------- the terminal

interface Frame { t: number; d: string }
interface StateEvent { t: number; activity: string | null; since: number | null }
interface RecordedBlock { t: number; kind: 'text' | 'tool_use' | 'prompt'; text?: string; name?: string }

class Screen {
  readonly term: HeadlessTerminal;
  private readonly serializer = new SerializeAddon();
  cols: number;
  rows: number;
  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
    this.term.loadAddon(this.serializer as unknown as ITerminalAddon);
  }
  write(data: string): Promise<void> {
    return new Promise(done => this.term.write(data, done));
  }
  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.term.resize(cols, rows);
  }
  /** The visible rows, right-trimmed. */
  view(): string[] {
    const buf = this.term.buffer.active;
    const rows: string[] = [];
    for (let i = buf.viewportY; i < buf.viewportY + this.rows; i += 1) rows.push(buf.getLine(i)?.translateToString(true).trimEnd() ?? '');
    return rows;
  }
  /** The visible rows only, as a byte stream a fresh terminal of the same size replays. */
  snapshot(): string {
    return this.serializer.serialize({ scrollback: 0 });
  }
}

class Driver {
  readonly frames: Frame[] = [];
  readonly states: StateEvent[] = [];
  readonly blocks: RecordedBlock[] = [];
  readonly screen: Screen;
  version: string | undefined;
  private ws!: WebSocket;
  private feeding: Promise<void> = Promise.resolve();
  private held: string[] | null = null;
  private lastData = Date.now();
  private readonly decoder = new StringDecoder('utf8');
  private streamAbort = new AbortController();

  constructor(private readonly tower: ScratchClaudeTower, private readonly terminalId: string, cols: number, rows: number) {
    this.screen = new Screen(cols, rows);
  }

  private url(path: string): string {
    return `${this.tower.base}/workspace/${this.tower.encodedWorkspace}${path}`;
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(this.url(`/ws/terminal/${this.terminalId}`).replace(/^http/, 'ws'), this.tower.wsProtocols());
    this.ws.binaryType = 'nodebuffer';
    await new Promise<void>((done, fail) => {
      this.ws.once('open', () => done());
      this.ws.once('error', fail);
    });
    this.ws.on('message', (raw: Buffer) => {
      if (raw[0] !== 1) return;
      const data = this.decoder.write(raw.subarray(1));
      if (data.length === 0) return;
      this.lastData = Date.now();
      this.frames.push({ t: Date.now(), d: data });
      if (this.held !== null) this.held.push(data);
      else this.feeding = this.screen.write(data);
    });
    this.control({ type: 'resize', payload: { cols: this.screen.cols, rows: this.screen.rows } });
    this.followStream().catch((err: unknown) => {
      if ((err as Error).name !== 'AbortError') streamFailure = err instanceof Error ? err : new Error(String(err));
    });
  }

  private control(message: object): void {
    this.ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(message))]));
  }

  send(data: string): void {
    this.ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(data, 'utf8')]));
  }

  async resize(cols: number, rows: number): Promise<void> {
    await this.feeding;
    this.screen.resize(cols, rows);
    this.control({ type: 'resize', payload: { cols, rows } });
  }

  quietFor(ms: number): boolean {
    return Date.now() - this.lastData >= ms;
  }

  /** The screen as it stands, with every frame received so far parsed, and the index of the next frame. */
  async prelude(): Promise<{ at: number; index: number; snapshot: string }> {
    this.held = [];
    const index = this.frames.length;
    const at = Date.now();
    await this.feeding;
    const snapshot = this.screen.snapshot();
    const held = this.held;
    this.held = null;
    for (const data of held) this.feeding = this.screen.write(data);
    return { at, index, snapshot };
  }

  async settled(): Promise<string[]> {
    await this.feeding;
    return this.screen.view();
  }

  /** The conversation stream: the turn states and the recorded blocks, with when they arrived. */
  private async followStream(): Promise<void> {
    const res = await fetch(this.url(`/api/conversation/${this.terminalId}/stream`), { headers: this.tower.headers(), signal: this.streamAbort.signal });
    if (!res.ok || res.body === null) throw new Error(`conversation stream: HTTP ${res.status}`);
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
        if (data) this.streamEvent(JSON.parse(data) as Record<string, unknown>);
      }
    }
    if (!this.streamAbort.signal.aborted) throw new Stopped('the conversation stream ended');
  }

  private streamEvent(event: Record<string, unknown>): void {
    const t = Date.now();
    switch (event.type) {
      case 'hello':
        if (event.supported !== true) throw new Stopped(`the conversation stream is not supported here (${String(event.reason)})`);
        if (typeof event.version === 'string') this.version = event.version;
        return;
      case 'session':
        if (typeof event.version === 'string') this.version = event.version;
        return;
      case 'state':
        this.states.push({ t, activity: event.activity as string | null, since: event.since as number | null });
        return;
      case 'misfit':
        throw new Stopped(`the conversation stream reported a misfit (${String(event.reason)})`);
      case 'entries':
        if (event.initial === true) return;
        for (const entry of event.entries as Array<{ type: string; message?: { content?: Array<Record<string, unknown>> } }>) {
          const content = entry.message?.content ?? [];
          for (const block of content) {
            if (entry.type === 'assistant' && block.type === 'text') this.blocks.push({ t, kind: 'text', text: block.text as string });
            if (entry.type === 'assistant' && block.type === 'tool_use') this.blocks.push({ t, kind: 'tool_use', name: block.name as string });
            if (entry.type === 'user' && block.type === 'text') this.blocks.push({ t, kind: 'prompt', text: block.text as string });
          }
        }
        return;
      default:
    }
  }

  close(): void {
    this.streamAbort.abort();
    this.ws.close();
  }
}

// ---------------------------------------------------------------- identifying screens

const joined = (rows: string[]) => rows.join('\n');

function composerEmpty(driver: Driver): boolean {
  const { term, cols, rows } = driver.screen;
  return classifyBuffer(term, cols, rows, CLAUDE_PROFILE).clean;
}

function working(rows: string[]): boolean {
  return /esc to interrupt/i.test(joined(rows.slice(-12)));
}

/** The idle screen: an empty composer, no spinner, no dialog. */
function idle(driver: Driver, rows: string[]): boolean {
  return composerEmpty(driver) && !working(rows) && !/Do you want to/.test(joined(rows));
}

/**
 * Claude Code's folder-trust question for this run's own scratch folder (2.1.340: "Accessing
 * workspace:", the folder's path on a row of its own, the question, then "No, exit" and "Yes, I trust
 * this folder"): which option is selected, or null when the screen is not that question.
 */
function trustQuestion(rows: string[], tower: ScratchClaudeTower): 'no' | 'yes' | null {
  const text = joined(rows);
  const identified = /Accessing workspace:/.test(text)
    && rows.some(row => row.trim() === tower.workspace)
    && /Is this a project you created or one you trust\?/.test(text)
    && rows.some(row => /^\s*(?:❯\s*)?No, exit$/.test(row))
    && rows.some(row => /^\s*(?:❯\s*)?Yes, I trust this folder$/.test(row));
  if (!identified) return null;
  if (rows.some(row => /^\s*❯\s*Yes, I trust this folder$/.test(row))) return 'yes';
  if (rows.some(row => /^\s*❯\s*No, exit$/.test(row))) return 'no';
  return null;
}

/** Claude Code's permission dialog, with Yes selected. */
function permissionDialog(rows: string[]): boolean {
  return /Do you want to proceed\?/.test(joined(rows)) && rows.some(row => /^\s*❯\s*1\.\s*Yes\b/.test(row));
}

/** A row of the composer holding `text`'s start: the typed prompt is on the line. */
function composerHolds(rows: string[], text: string): boolean {
  const head = text.slice(0, 24);
  return rows.some(row => /^[❯›>]/.test(row) && row.includes(head));
}

/** A screen for the console when the run stops: any row with something to keep private is hidden. */
function masked(rows: string[], sensitive: Sensitive): string {
  return rows.map(row => (/rganization|rganisation/.test(row) || findSensitive(row, sensitive).length > 0 ? '[row hidden]' : row)).join('\n');
}

// ---------------------------------------------------------------- one turn

interface Capture {
  scenario: Scenario;
  prelude: { at: number; snapshot: string };
  frames: Frame[];
  enterAt: number;
  endAt: number;
  states: StateEvent[];
  blocks: RecordedBlock[];
}

async function runTurn(driver: Driver, tower: ScratchClaudeTower, scenario: Scenario, sensitive: Sensitive): Promise<Capture> {
  if (driver.screen.cols !== scenario.cols || driver.screen.rows !== scenario.rows) {
    await driver.resize(scenario.cols, scenario.rows);
    await waitFor('the redraw after resizing', 20_000, () => driver.quietFor(2000));
  }
  await waitFor('the empty composer', 30_000, () => driver.quietFor(1000) && idle(driver, driver.screen.view()));
  const prelude = await driver.prelude();
  const framesFrom = prelude.index;
  const statesFrom = driver.states.length;
  const blocksFrom = driver.blocks.length;

  log(`${scenario.name}: typing the prompt`);
  driver.send(scenario.prompt);
  await waitFor('the prompt on the composer', 5_000, () => composerHolds(driver.screen.view(), scenario.prompt));
  await sleep(300);
  const enterAt = Date.now();
  driver.send('\r');

  let queued = false;
  let answered = false;
  const turnDone = (): boolean => {
    const states = driver.states.slice(statesFrom);
    const worked = states.some(state => state.activity === 'working');
    const last = states.at(-1);
    return worked && last?.activity === 'idle' && Date.now() - last.t > 4000 && driver.quietFor(2000) && idle(driver, driver.screen.view());
  };
  const deadline = Date.now() + 300_000;
  while (!turnDone()) {
    checkStream();
    if (Date.now() > deadline) throw new Stopped(`${scenario.name}: the turn did not end within 300 s`);
    const rows = await driver.settled();
    if (scenario.answerPermission && !answered && permissionDialog(rows)) {
      log(`${scenario.name}: the permission dialog, Yes selected: Enter`);
      answered = true;
      driver.send('\r');
    } else if (/Do you want to/.test(joined(rows)) && !(scenario.answerPermission && permissionDialog(rows))) {
      throw new Stopped(`${scenario.name}: a dialog this turn does not expect:\n${masked(rows, sensitive)}`);
    }
    if (scenario.queueAndMessage && !queued) {
      // This turn's reply: the rows under its bullet, below this turn's own prompt on the screen.
      const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.includes(scenario.prompt.slice(0, 24)));
      const below = echo === -1 ? [] : rows.slice(echo + 1);
      const bullet = below.findIndex(row => row.startsWith('⏺ '));
      const replyRows = bullet === -1 ? 0 : below.slice(bullet + 1).filter(row => /^ {2}\S/.test(row)).length;
      if (replyRows >= 8 && composerEmpty(driver)) {
        queued = true;
        log(`${scenario.name}: typing a line mid-reply`);
        driver.send(scenario.queueAndMessage.line);
        await waitFor('the line on the composer', 5_000, () => composerHolds(driver.screen.view(), scenario.queueAndMessage!.line));
        driver.send('\r');
        await sleep(500);
        log(`${scenario.name}: delivering a message through /api/send`);
        const res = await fetch(`${tower.base}/api/send`, {
          method: 'POST',
          headers: tower.headers(),
          body: JSON.stringify({ to: 'architect', message: scenario.queueAndMessage.message, workspace: tower.workspace }),
        });
        log(`${scenario.name}: /api/send answered ${res.status} ${await res.text()}`);
      }
    }
    await sleep(100);
  }
  if (scenario.answerPermission && !answered) throw new Stopped(`${scenario.name}: no permission dialog was shown`);
  if (scenario.queueAndMessage && !queued) throw new Stopped(`${scenario.name}: the reply ended before a line could be queued`);
  await sleep(1000);
  await driver.settled();
  const endAt = Date.now();
  log(`${scenario.name}: done, ${driver.frames.length - framesFrom} frames`);
  return {
    scenario,
    prelude: { at: prelude.at, snapshot: prelude.snapshot },
    frames: driver.frames.slice(framesFrom).filter(frame => frame.t <= endAt),
    enterAt,
    endAt,
    states: driver.states.slice(statesFrom),
    blocks: driver.blocks.slice(blocksFrom),
  };
}

// ---------------------------------------------------------------- saving

interface Prepared {
  name: string;
  ptylog: string;
  expected: object;
  replay: { cols: number; rows: number; chunks: string[] };
  bytes: string[];
}

function prepare(capture: Capture, sensitive: Sensitive, version: string | undefined): Prepared {
  const { scenario } = capture;
  const at = (t: number) => t - capture.prelude.at;
  const prelude = replaceAccount(capture.prelude.snapshot, sensitive);
  const frames = capture.frames.map(frame => ({ t: at(frame.t), d: replaceAccount(frame.d, sensitive) }));
  const blocks = capture.blocks.map(block => ({ ...block, t: at(block.t), ...(block.text === undefined ? {} : { text: replaceAccount(block.text, sensitive) }) }));
  const lines = [
    JSON.stringify({ kind: 'header', format: 1, cols: scenario.cols, rows: scenario.rows }),
    JSON.stringify({ kind: 'prelude', t: 0, d: prelude }),
    ...frames.map(frame => JSON.stringify(frame)),
  ];
  const expected = {
    name: scenario.name,
    claudeCode: version ?? null,
    model: MODEL,
    cols: scenario.cols,
    rows: scenario.rows,
    prompt: scenario.prompt,
    ...(scenario.queueAndMessage ? { queuedLine: scenario.queueAndMessage.line, message: scenario.queueAndMessage.message } : {}),
    enterAt: at(capture.enterAt),
    endAt: at(capture.endAt),
    states: capture.states.map(state => ({ t: at(state.t), activity: state.activity })),
    blocks,
  };
  return {
    name: scenario.name,
    ptylog: `${lines.join('\n')}\n`,
    expected,
    replay: { cols: scenario.cols, rows: scenario.rows, chunks: [prelude, ...frames.map(frame => frame.d)] },
    bytes: [prelude, ...frames.map(frame => frame.d), JSON.stringify(expected)],
  };
}

/** Every distinct row of every frame, replayed into an emulator at the capture's size. */
async function renderedRows(replay: Prepared['replay']): Promise<Set<string>> {
  const term = new Terminal({ cols: replay.cols, rows: replay.rows, scrollback: 1000, allowProposedApi: true });
  const rows = new Set<string>();
  for (const chunk of replay.chunks) {
    await new Promise<void>(done => term.write(chunk, done));
    const buf = term.buffer.active;
    for (let i = 0; i < buf.length; i += 1) rows.add(buf.getLine(i)?.translateToString(true).trimEnd() ?? '');
  }
  term.dispose();
  return rows;
}

// ---------------------------------------------------------------- the run

async function main(): Promise<void> {
  const scenarios = ONLY.length > 0 ? SCENARIOS.filter(scenario => ONLY.includes(scenario.name)) : SCENARIOS;
  if (scenarios.length === 0) throw new Error(`no scenario named ${ONLY.join(',')}`);
  const sensitive = gatherSensitive();
  const modelBefore = readModelKey();
  log(`~/.claude/settings.json model key before the run: ${String(modelBefore)}`);
  log(`Claude Code reads its records from ${realClaudeHome() === join(realHome(), '.claude') ? '~/.claude' : 'elsewhere'}`);

  const tower = await startScratchClaudeTower({ port: PORT, model: MODEL, thinking: true, log });
  const captures: Capture[] = [];
  let driver: Driver | null = null;
  let failure: unknown = null;
  try {
    const setting = await fetch(`${tower.base}/api/conversation-view/setting`, {
      method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }),
    });
    if (setting.status !== 200) throw new Error(`setting the view on: HTTP ${setting.status}`);
    const state = await waitForArchitect(tower);
    driver = new Driver(tower, state, scenarios[0].cols, scenarios[0].rows);
    await driver.connect();
    await startUp(driver, tower, sensitive);
    for (const scenario of scenarios) captures.push(await runTurn(driver, tower, scenario, sensitive));
  } catch (err) {
    failure = err;
  } finally {
    if (failure !== null) log(`stopped: ${(failure as Error).message}`);
    driver?.close();
    await tower.stop();
    checkModelKeyUnchanged(modelBefore);
    log(`~/.claude/settings.json model key after the run: unchanged (${String(modelBefore)})`);
  }
  if (failure !== null) {
    log(`nothing saved; run folder kept at ${tower.runDir}`);
    process.exitCode = 1;
    return;
  }

  const version = /^(\d+\.\d+\.\d+)/.exec(tryRun('claude', ['--version']))?.[1] ?? driver?.version;
  const prepared = captures.map(capture => prepare(capture, sensitive, version));
  const allRows = new Set<string>();
  const hits = new Map<string, number>();
  const count = (where: string, found: string[]) => {
    for (const category of found) hits.set(`${where}: ${category}`, (hits.get(`${where}: ${category}`) ?? 0) + 1);
  };
  for (const capture of prepared) {
    for (const bytes of capture.bytes) count(`${capture.name} bytes`, findSensitive(bytes, sensitive));
    const rows = await renderedRows(capture.replay);
    for (const row of rows) {
      count(`${capture.name} rows`, findSensitive(row, sensitive));
      allRows.add(row);
    }
  }
  const rowsFile = join(tower.runDir, 'rows-for-reading.txt');
  writeFileSync(rowsFile, `${[...allRows].filter(row => row.length > 0).join('\n')}\n`);
  if (hits.size > 0) {
    for (const [what, n] of hits) log(`privacy scan: ${what} (${n})`);
    log(`nothing saved. Rows written for reading: ${rowsFile}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(OUT, { recursive: true });
  for (const capture of prepared) {
    writeFileSync(join(OUT, `${capture.name}.ptylog.gz`), gzipSync(capture.ptylog, { level: 9 }));
    writeFileSync(join(OUT, `${capture.name}.expected.json`), `${JSON.stringify(capture.expected, null, 2)}\n`);
  }
  log(`privacy scan clean; ${prepared.length} captures saved to ${OUT}`);
  log(`READ IN FULL before committing: ${rowsFile} (${allRows.size} distinct rows)`);
}

async function waitForArchitect(tower: ScratchClaudeTower): Promise<string> {
  for (let i = 0; i < 80; i += 1) {
    const res = await fetch(`${tower.base}/workspace/${tower.encodedWorkspace}/api/state`, { headers: tower.headers() });
    if (res.ok) {
      const body = (await res.json()) as { architects?: Array<{ terminalId?: string }> };
      const id = body.architects?.[0]?.terminalId;
      if (id) return id;
    }
    await sleep(250);
  }
  throw new Stopped('no architect terminal on the scratch Tower');
}

/** Claude Code's start: the folder-trust question for this scratch folder, then the empty composer; nothing else. */
async function startUp(driver: Driver, tower: ScratchClaudeTower, sensitive: Sensitive): Promise<void> {
  const end = Date.now() + 90_000;
  let trusted = false;
  let downs = 0;
  while (Date.now() < end) {
    checkStream();
    const rows = await driver.settled();
    if (driver.quietFor(1500) && idle(driver, rows) && /for shortcuts|\? for/.test(joined(rows))) {
      log('the empty composer');
      // The start screen names the model and, after it, the account's plan ("Haiku 5.5 · <plan>"):
      // an account fact, replaced like the account's own values.
      for (const row of rows) {
        const plan = /\b(?:Haiku|Sonnet|Opus|Fable)\b[^·]*·\s*(.+?)\s*$/.exec(row)?.[1];
        if (plan !== undefined && plan.length >= 3) {
          sensitive.replaced.push(plan);
          sensitive.replaced.sort((a, b) => b.length - a.length);
          sensitive.values.set('account', [...(sensitive.values.get('account') ?? []), plan]);
        }
      }
      return;
    }
    const trust = trusted || !driver.quietFor(800) ? null : trustQuestion(rows, tower);
    if (trust === 'no') {
      downs += 1;
      if (downs > 2) throw new Stopped('the folder-trust question did not move to "Yes" after two Downs; no further key sent');
      log('the folder-trust question for the scratch folder, "No, exit" selected: Down');
      driver.send('\x1b[B');
      await sleep(600);
    } else if (trust === 'yes') {
      log('the folder-trust question for the scratch folder, "Yes, I trust this folder" selected: Enter');
      trusted = true;
      driver.send('\r');
    }
    await sleep(200);
  }
  throw new Stopped(`a screen the driver does not recognise; no key sent:\n${masked(driver.screen.view(), sensitive)}`);
}

await main();
