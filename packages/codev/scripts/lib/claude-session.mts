/**
 * Spec 2136: driving a real Claude Code session on a scratch Tower (`scratch-claude-tower.mts`), for
 * the live card's capture recording (phase 4, `claude-live-captures.mts`) and the release contract
 * check (phase 9, `claude-contract-check.mts`).
 *
 * The session is the scratch workspace's architect: its terminal is read over Tower's terminal socket
 * into a headless emulator of the same size, and its conversation stream is followed (every event kept,
 * with when it arrived). Keys are sent only by the caller, and only on a screen it identified first:
 * the predicates below (the empty composer, the folder-trust question for this run's own folder,
 * Claude Code's permission dialog) are the identifications.
 *
 * Spec 2141: the session also speaks the conversation view's own frames on the same socket
 * (`line-hello`, `line`, `key`), for the contract check's input and interrupt items. Those are decided by
 * Tower, from its settled reading of the screen, as for the page. Spec 2337: and an image is uploaded
 * through the page's own route, for a line to carry.
 */

import { StringDecoder } from 'node:string_decoder';
import WebSocket from 'ws';
import xtermHeadless from '@xterm/headless';
import xtermSerialize from '@xterm/addon-serialize';
import type { ITerminalAddon, Terminal as HeadlessTerminal } from '@xterm/headless';
import { classifyBuffer } from '../../dist/agent-farm/servers/render-gate.js';
import { CLAUDE_PROFILE } from '../../dist/agent-farm/servers/gate-profiles.js';
import { lineAnswerWaitMs } from '@cluesmith/codev-types';
import type { ScratchClaudeTower } from './scratch-claude-tower.mts';
import { notOurs } from './screen-notices.mts';

export { notOurs };

const { Terminal } = xtermHeadless;
const { SerializeAddon } = xtermSerialize;

export const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));

/** The run stops: something it waited for did not come, or a screen it did not recognise. */
export class Stopped extends Error {}

export interface Frame { t: number; d: string }
export interface StateEvent { t: number; activity: string | null; since: number | null }
export interface RecordedBlock { t: number; kind: 'text' | 'tool_use' | 'prompt'; text?: string; name?: string }
/** A conversation stream event, as sent, with when it arrived. */
export interface StreamEvent { t: number; event: Record<string, unknown> }
/** Tower's answer to a `line` or a `key` (Spec 2141), with when it arrived. */
export interface InputAnswer { t: number; id: number; status: string; refusal?: string; composerBusy?: boolean; handedBack?: boolean }

export class Screen {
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

export interface ClaudeSessionOptions {
  /** A `misfit` event stops the run (the captures) or is only kept (the contract check, which reports it). */
  misfit: 'stop' | 'keep';
}

/** The architect's terminal and conversation stream on a scratch Tower. */
export class ClaudeSession {
  readonly frames: Frame[] = [];
  readonly states: StateEvent[] = [];
  readonly blocks: RecordedBlock[] = [];
  readonly events: StreamEvent[] = [];
  /** Tower's `line-result` and `key-result` answers on this socket (Spec 2141). */
  readonly lineAnswers: InputAnswer[] = [];
  readonly keyAnswers: InputAnswer[] = [];
  /** When Tower answered `line-hello` with `input-ready`. */
  inputReadyAt: number | null = null;
  /** Whether that answer said Tower takes images on this terminal (Spec 2337 R2.3). */
  takesImages = false;
  /** Every cursor show (`h`) and hide (`l`) Claude Code sent, in order, with the frame it came in. */
  readonly cursor: Array<{ frame: number; shown: boolean }> = [];
  private nextLineId = 1;
  private nextKeyId = 1;
  readonly screen: Screen;
  version: string | undefined;
  /** Set when the conversation stream fails or reports something that stops the run; every wait checks it. */
  failure: Error | null = null;
  private ws!: WebSocket;
  private feeding: Promise<void> = Promise.resolve();
  private held: string[] | null = null;
  private lastData = Date.now();
  private readonly decoder = new StringDecoder('utf8');
  private readonly streamAbort = new AbortController();

  constructor(
    private readonly tower: ScratchClaudeTower,
    readonly terminalId: string,
    cols: number,
    rows: number,
    private readonly options: ClaudeSessionOptions = { misfit: 'stop' },
  ) {
    this.screen = new Screen(cols, rows);
  }

  url(path: string): string {
    return `${this.tower.base}/workspace/${this.tower.encodedWorkspace}${path}`;
  }

  /**
   * Whether the run may go on: the conversation stream has not failed, and the screen shows no notice a
   * script may not carry on past ({@link notOurs}). Every wait checks it on each read, and every key and
   * line this session sends checks it first; once it has stopped the run, it stops every later call too.
   */
  checkStream(): void {
    if (this.failure !== null) throw this.failure;
    const notice = notOurs(this.screen.view());
    if (notice !== null) {
      this.failure = new Stopped(`the screen shows ${notice}; no key sent`);
      throw this.failure;
    }
  }

  async waitFor<T>(what: string, ms: number, probe: () => T | false | null | undefined): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      this.checkStream();
      const value = probe();
      if (value) return value;
      if (Date.now() > end) throw new Stopped(`timed out waiting for ${what}`);
      await sleep(100);
    }
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(this.url(`/ws/terminal/${this.terminalId}`).replace(/^http/, 'ws'), this.tower.wsProtocols());
    this.ws.binaryType = 'nodebuffer';
    await new Promise<void>((done, fail) => {
      this.ws.once('open', () => done());
      this.ws.once('error', fail);
    });
    this.ws.on('message', (raw: Buffer) => {
      if (raw[0] === 0) {
        this.controlMessage(raw);
        return;
      }
      if (raw[0] !== 1) return;
      const data = this.decoder.write(raw.subarray(1));
      if (data.length === 0) return;
      this.lastData = Date.now();
      for (const match of data.matchAll(/\x1b\[\?25([hl])/g)) this.cursor.push({ frame: this.frames.length, shown: match[1] === 'h' });
      this.frames.push({ t: Date.now(), d: data });
      if (this.held !== null) this.held.push(data);
      else this.feeding = this.screen.write(data);
    });
    this.control({ type: 'resize', payload: { cols: this.screen.cols, rows: this.screen.rows } });
    this.followStream().catch((err: unknown) => {
      if ((err as Error).name !== 'AbortError') this.failure = err instanceof Error ? err : new Error(String(err));
    });
  }

  private control(message: object): void {
    this.ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(message))]));
  }

  /** A control frame from Tower: the line channel's answers are kept; the rest are not read here. */
  private controlMessage(raw: Buffer): void {
    let message: { type?: unknown; payload?: unknown };
    try {
      message = JSON.parse(raw.subarray(1).toString('utf8')) as { type?: unknown; payload?: unknown };
    } catch {
      return;
    }
    const t = Date.now();
    if (message.type === 'input-ready') {
      this.inputReadyAt ??= t;
      this.takesImages = (message.payload as { images?: unknown } | undefined)?.images === true;
    }
    if ((message.type === 'line-result' || message.type === 'key-result') && typeof message.payload === 'object' && message.payload !== null) {
      (message.type === 'line-result' ? this.lineAnswers : this.keyAnswers).push({ t, ...(message.payload as Omit<InputAnswer, 't'>) });
    }
  }

  /** `line-hello`, as the page says it on every connection: resolves with Tower's `input-ready`. */
  async lineHello(): Promise<number> {
    const at = Date.now();
    this.control({ type: 'line-hello', payload: {} });
    return await this.waitFor('input-ready', 5_000, () => (this.inputReadyAt === null ? false : this.inputReadyAt - at + 1)) - 1;
  }

  /** An image, uploaded as the page uploads it (Spec 2337 R1): resolves with the path Tower kept it at. */
  async uploadImage(bytes: Buffer, type = 'image/png'): Promise<string> {
    const res = await fetch(this.url('/api/paste-image'), { method: 'POST', headers: { ...this.tower.headers(), 'content-type': type }, body: new Uint8Array(bytes) });
    const answer = (await res.json()) as { path?: unknown; error?: unknown };
    if (res.status !== 200 || typeof answer.path !== 'string') throw new Stopped(`the image upload was answered ${res.status} (${String(answer.error)})`);
    return answer.path;
  }

  /** How many events the stream has sent that name the file at `path`: none may name an upload (Spec 2136 R4.1). */
  eventsNaming(path: string): number {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return this.events.filter(({ event }) => JSON.stringify(event).includes(name)).length;
  }

  /**
   * A line, as the page sends it, with the uploaded images in `attachments`: resolves with Tower's one
   * answer, waited for 10 s longer than the page waits.
   */
  async line(text: string, attachments: readonly string[] = []): Promise<InputAnswer> {
    this.checkStream();
    const id = this.nextLineId;
    this.nextLineId += 1;
    this.control({ type: 'line', payload: { id, text, ...(attachments.length === 0 ? {} : { attachments }) } });
    return await this.waitFor(`line ${id}'s result`, lineAnswerWaitMs(attachments.length) + 10_000, () => this.lineAnswers.find(answer => answer.id === id));
  }

  /** A key, as the page sends it (Stop, Press Enter, Clear it): resolves with Tower's first answer. */
  async key(key: 'escape' | 'enter' | 'clear-composer', ms = 10_000): Promise<InputAnswer> {
    this.checkStream();
    const id = this.nextKeyId;
    this.nextKeyId += 1;
    this.control({ type: 'key', payload: { id, key } });
    return await this.waitFor(`key ${id}'s result`, ms, () => this.keyAnswers.find(answer => answer.id === id));
  }

  /** Whether the last cursor control Claude Code sent showed the cursor: it shows it when a frame is whole. */
  cursorShown(): boolean {
    return this.cursor.at(-1)?.shown ?? true;
  }

  send(data: string): void {
    this.checkStream();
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

  /** The conversation stream: every event, the turn states and the recorded blocks, with when they arrived. */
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
    this.events.push({ t, event });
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
        if (this.options.misfit === 'stop') throw new Stopped(`the conversation stream reported a misfit (${String(event.reason)})`);
        return;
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

export const joined = (rows: string[]) => rows.join('\n');

export function composerEmpty(session: ClaudeSession): boolean {
  const { term, cols, rows } = session.screen;
  return classifyBuffer(term, cols, rows, CLAUDE_PROFILE).clean;
}

/**
 * A dialog's footer (2.1.345: "↑/↓ to navigate · enter to select · esc to cancel", "Esc to cancel · Tab to
 * amend", "enter to confirm · esc to exit"). A screen showing one is never mistaken for a composer holding
 * text, whatever the classifier says of the rows a selection arrow (❯) marks.
 */
export const DIALOG_FOOTER = /esc to cancel|enter to select|enter to confirm|esc to exit/i;

/** Claude Code's input box holds typed text, and no dialog is on the screen: the only screen to clear. */
export function composerHoldsText(session: ClaudeSession): boolean {
  const { term, cols, rows } = session.screen;
  return classifyBuffer(term, cols, rows, CLAUDE_PROFILE).detail === 'user-text' && !DIALOG_FOOTER.test(joined(session.screen.view()));
}

/** The delivery gate's word for the screen as it is now (`GateVerdict.detail`). */
export function gateDetail(session: ClaudeSession): string {
  const { term, cols, rows } = session.screen;
  return classifyBuffer(term, cols, rows, CLAUDE_PROFILE).detail;
}

export function working(rows: string[]): boolean {
  return /esc to interrupt/i.test(joined(rows.slice(-12)));
}

/** The idle screen: an empty composer, no spinner, no dialog. */
export function idle(session: ClaudeSession, rows: string[]): boolean {
  return composerEmpty(session) && !working(rows) && !/Do you want to/.test(joined(rows));
}

/** The idle screen, quiet: before a line or a key that needs it. */
export async function idleScreen(session: ClaudeSession, what: string): Promise<void> {
  await session.waitFor(`${what}: the idle screen`, 120_000, () => session.quietFor(1500) && idle(session, session.screen.view()));
}

/**
 * Until the served state has gone back to idle after `from` and the screen is idle: a turn the caller
 * started is over. `each` is given every screen read meanwhile.
 */
export async function turnOver(session: ClaudeSession, what: string, from: number, maxMs = 240_000, each?: (rows: string[]) => void): Promise<void> {
  await session.waitFor(`${what}: the turn over`, maxMs, () => {
    const rows = session.screen.view();
    each?.(rows);
    const last = session.states.filter(event => event.t >= from).at(-1);
    return last?.activity === 'idle' && session.quietFor(2000) && idle(session, rows);
  });
}

/**
 * Claude Code's folder-trust question for this run's own scratch folder (2.1.340: "Accessing
 * workspace:", the folder's path on a row of its own, the question, then "No, exit" and "Yes, I trust
 * this folder"): which option is selected, or null when the screen is not that question.
 */
export function trustQuestion(rows: string[], tower: ScratchClaudeTower): 'no' | 'yes' | null {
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
export function permissionDialog(rows: string[]): boolean {
  return /Do you want to proceed\?/.test(joined(rows)) && rows.some(row => /^\s*❯\s*1\.\s*Yes\b/.test(row));
}

/** A row of the composer holding `text`'s start: the typed prompt is on the line. */
export function composerHolds(rows: string[], text: string): boolean {
  const head = text.slice(0, 24);
  return rows.some(row => /^[❯›>]/.test(row) && row.includes(head));
}

/** The scratch workspace's architect terminal, once Tower lists it. */
export async function waitForArchitect(tower: ScratchClaudeTower): Promise<string> {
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

export interface StartUpOptions {
  /** The screen as it may be printed when the run stops: rows with anything private hidden. */
  mask(rows: string[]): string;
  /** Called with the start screen once the empty composer is found. */
  onComposer?(rows: string[]): void;
  log(message: string): void;
  /**
   * The footer that marks the ready composer: "? for shortcuts" by default; under
   * `--dangerously-skip-permissions` Claude Code shows "bypass permissions on" there instead.
   */
  ready?: RegExp;
}

/** Claude Code's start: the folder-trust question for this scratch folder, then the empty composer; nothing else. */
export async function startUp(session: ClaudeSession, tower: ScratchClaudeTower, options: StartUpOptions): Promise<void> {
  const end = Date.now() + 90_000;
  let trusted = false;
  let downs = 0;
  while (Date.now() < end) {
    session.checkStream();
    const rows = await session.settled();
    if (session.quietFor(1500) && idle(session, rows) && (options.ready ?? /for shortcuts|\? for/).test(joined(rows))) {
      options.log('the empty composer');
      options.onComposer?.(rows);
      return;
    }
    const trust = trusted || !session.quietFor(800) ? null : trustQuestion(rows, tower);
    if (trust === 'no') {
      downs += 1;
      if (downs > 2) throw new Stopped('the folder-trust question did not move to "Yes" after two Downs; no further key sent');
      options.log('the folder-trust question for the scratch folder, "No, exit" selected: Down');
      session.send('\x1b[B');
      await sleep(600);
    } else if (trust === 'yes') {
      options.log('the folder-trust question for the scratch folder, "Yes, I trust this folder" selected: Enter');
      trusted = true;
      session.send('\r');
    }
    await sleep(200);
  }
  throw new Stopped(`a screen the driver does not recognise; no key sent:\n${options.mask(session.screen.view())}`);
}
