/**
 * Spec 2136, plan phase 9: the conversation scenarios' drivers against a real Tower, through the Codev
 * Cloud prefix stand-in (`prefix-stand-in.ts`). The scenarios are apps/web's
 * (`apps/web/playwright/conversation/*.scenarios.ts`), written once against `ConversationDriver` and
 * `PaneDriver`; the stub Tower's drivers run them on every PR, these on a real scratch Tower nightly.
 *
 * What the scenarios say a Tower holds and does is done as it happens for real:
 * - an agent is a workspace's architect (or a builder) whose terminal runs an echo stub named for its
 *   harness (`claude`, `codex`), so Tower identifies its harness by the command, as it does a real one;
 * - its record is written into the scratch Tower's HOME, where Claude Code writes it
 *   (`conversation-record.ts`), and its session and state are lifecycle reports with the agent's
 *   launch identity, as the reporter posts them;
 * - a reply in progress is Claude Code's screen drawn into its terminal (`conversation-screen.ts`), for
 *   Tower's live card to read;
 * - the page is the dashboard, opened under `/t/<tower>/` through the stand-in, which drops a stream
 *   when the scenario says the network fails.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Locator, Page, WebSocket } from '@playwright/test';
import Database from 'better-sqlite3';
import type { ConversationEntry, TerminalViewersReport } from '@cluesmith/codev-types';
import {
  rememberFlipped,
  type AgentState,
  type ConversationDriver,
  type LiveCapture,
  type PaneDriver,
  type PaneTab,
  type Place,
  type StreamCounts,
  type TerminalTraffic,
  type Viewport,
} from '../../../../../../apps/web/playwright/conversation/driver.js';
import { SHOW_ALL_STORAGE } from '../../../../../../apps/web/__tests__/conversation/fixtures.js';
import { encodeClaudeProjectDir } from '../../utils/claude-session-discovery.js';
import type { PrefixStandIn } from './prefix-stand-in.js';
import { RecordFile } from './conversation-record.js';
import { ClaudeScreen, type StatusFacts } from './conversation-screen.js';

/** A scratch Tower the drivers run on, and the stand-in that serves its pages. */
export interface ConversationSite {
  /** Tower's own URL, for the test's direct calls. */
  url: string;
  /** Tower's local key (`<agent-farm>/local-key`). */
  key: string;
  /** Tower's HOME: Claude Code's records are under `<home>/.claude/projects`. */
  home: string;
  /** Tower's own state directory (`CODEV_AGENT_FARM_DIR`): the images it keeps are in its `paste-images`. */
  agentFarm: string;
  /** Where this run's workspaces and stubs are made. */
  root: string;
  /** Serves the page under `/t/one/` and `/t/two/`. */
  standIn: PrefixStandIn;
}

/** Tower's first reading after a turn starts, which sets its mark (`LIVE_READ_MS`), and a margin. */
const MARK_READING_MS = 1_500;

/** The stand-in's tower names: `one` is the base; `two` shares its origin (SC1.3). */
export const STAND_IN_TOWERS = { main: 'one', other: ['two'] } as const;

const MAIN_ARCHITECT = 'main';

/** The dashboard's id for that architect's tab. */
const MAIN_ARCHITECT_TAB = 'architect';

function encodeWorkspace(workspacePath: string): string {
  return Buffer.from(workspacePath).toString('base64url');
}

/** The echo stub an agent's terminal runs, named for its harness: what is written to it is drawn. */
export const STUB = [
  '#!/bin/sh',
  '# Spec 2136: an agent stub. What is written to its terminal is drawn, unchanged. It notes the',
  '# arguments it was launched with (Claude Code\'s `--session-id`) and its terminal\'s settings.',
  'notes=".claude-stub/${CODEV_ARCHITECT_NAME:-agent}"',
  'mkdir -p .claude-stub',
  'printf \'%s\\n\' "$@" > "$notes.args"',
  'stty raw -echo',
  'stty -a > "$notes.stty" 2>&1',
  '(sleep 2; stty -a < /dev/tty > "$notes.stty-later" 2>&1) &',
  'exec cat',
  '',
].join('\n');

function stubFor(site: ConversationSite, harness: 'claude' | 'codex' | 'agy'): string {
  const dir = path.join(site.root, 'bin');
  const stub = path.join(dir, harness);
  // Written once: a shell reading the script while it is rewritten could read it half written.
  if (!existsSync(stub)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(stub, STUB, { mode: 0o755 });
  }
  return stub;
}

/** Calls to the Tower, with its key. */
export class TowerCalls {
  constructor(readonly site: ConversationSite) {}

  async fetch(method: string, route: string, body?: unknown): Promise<Response> {
    return fetch(`${this.site.url}${route}`, {
      method,
      headers: { 'codev-tower-key': this.site.key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async json<T>(method: string, route: string, body?: unknown): Promise<T> {
    const res = await this.fetch(method, route, body);
    const text = await res.text();
    if (!res.ok) throw new Error(`Tower ${method} ${route}: ${res.status} ${text}`);
    return (text === '' ? null : JSON.parse(text)) as T;
  }

  async setSetting(value: 'on' | 'off'): Promise<void> {
    await this.json('PUT', '/api/conversation-view/setting', { conversationView: value });
  }

  async terminal(terminalId: string): Promise<{ resizeCount: number; cols: number; rows: number }> {
    return this.json('GET', `/api/terminals/${encodeURIComponent(terminalId)}`);
  }

  /** The terminal's windows, what each fits, and which of them holds its size (Spec 2202). */
  async viewers(terminalId: string): Promise<TerminalViewersReport> {
    return this.json('GET', `/api/terminals/${encodeURIComponent(terminalId)}/viewers`);
  }

  async write(terminalId: string, data: string): Promise<void> {
    await this.json('POST', `/api/terminals/${encodeURIComponent(terminalId)}/write`, { data });
  }
}

interface WorkspaceState {
  architects?: Array<{ name?: string; terminalId?: string; harness?: string | null }>;
  builders?: Array<{ id: string; name?: string; terminalId?: string; harness?: string | null }>;
  utils?: Array<{ id: string; name?: string; terminalId?: string }>;
}

/** Tower answers at most this many activations a minute from one client (`tower-utils.ts`). */
const ACTIVATION_WINDOW_MS = 60_000;

/**
 * A workspace on the Tower: activated, its config naming the stubs (its architects' command, when
 * given, in place of the echo stub: Spec 2141's stand-in `claude`).
 */
export class Workspace {
  readonly enc: string;
  private constructor(readonly calls: TowerCalls, readonly path: string) {
    this.enc = encodeWorkspace(path);
  }

  /**
   * A new workspace, its folder named for the scenario's label and unique in the run (a worker started
   * again after a failure makes its own), activated: a refusal for activating too often is waited out.
   */
  static async make(calls: TowerCalls, label: string, architect?: string): Promise<Workspace> {
    mkdirSync(calls.site.root, { recursive: true });
    const dir = mkdtempSync(path.join(calls.site.root, `${label}-`));
    mkdirSync(path.join(dir, 'codev'), { recursive: true });
    mkdirSync(path.join(dir, '.codev'), { recursive: true });
    const claude = stubFor(calls.site, 'claude');
    writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({
      shell: { architect: architect ?? claude, architectHarness: 'claude', builder: claude, builderHarness: 'claude', shell: 'bash' },
    }));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const workspace = new Workspace(calls, realpathSync(dir));
    const deadline = Date.now() + ACTIVATION_WINDOW_MS + 15_000;
    for (;;) {
      const res = await calls.fetch('POST', `/api/workspaces/${workspace.enc}/activate`);
      if (res.ok) break;
      const body = await res.text();
      if (Date.now() > deadline) throw new Error(`could not activate ${workspace.path}: ${res.status} ${body}`);
      await new Promise(resolve => setTimeout(resolve, res.status === 429 ? 2_000 : 500));
    }
    return workspace;
  }

  /** Its terminals ended, so a run of many scenarios does not keep them all. */
  async deactivate(): Promise<void> {
    await this.calls.fetch('POST', `/api/workspaces/${this.enc}/deactivate`).catch(() => undefined);
  }

  async state(): Promise<WorkspaceState> {
    return this.calls.json('GET', `/workspace/${this.enc}/api/state`);
  }

  /** The terminal of architect `name`, once Tower has started it. */
  async architectTerminal(name: string): Promise<string> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const architect = (await this.state()).architects?.find(candidate => (candidate.name ?? MAIN_ARCHITECT) === name);
      if (architect?.terminalId) return architect.terminalId;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`architect ${name} of ${this.path} never got a terminal`);
  }

  /** The session Tower launched architect `name` with: its `--session-id`, from the stub's notes. */
  async launchSession(name: string): Promise<string> {
    const notes = path.join(this.path, '.claude-stub', `${name}.args`);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (existsSync(notes)) {
        const args = readFileSync(notes, 'utf-8').split('\n');
        const at = args.indexOf('--session-id');
        if (at !== -1 && args[at + 1]) return args[at + 1];
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`architect ${name} of ${this.path} was launched with no --session-id`);
  }

  /** The dashboard's URL for this workspace under the stand-in's tower `tower`. */
  pageUrl(tower: string): string {
    return `${this.calls.site.standIn.baseOf(tower)}workspace/${this.enc}/`;
  }
}

/** A Claude Code agent's session: its record, and its reports (architects only; a builder's comes from `.builder-session-id`). */
export class Session {
  private lastAt = 0;
  readonly record: RecordFile;

  constructor(
    private readonly calls: TowerCalls,
    readonly workspace: Workspace,
    readonly cwd: string,
    readonly architect: string | null,
    readonly sessionId: string = randomUUID(),
  ) {
    this.record = new RecordFile(
      path.join(calls.site.home, '.claude', 'projects', encodeClaudeProjectDir(cwd), `${sessionId}.jsonl`),
      sessionId,
      cwd,
    );
  }

  /** A report's time: as asked (when not before the last one), else now. */
  private at(wanted?: number | null): number {
    const at = Math.max(wanted ?? Date.now(), this.lastAt + 1);
    this.lastAt = at;
    return at;
  }

  async report(event: string, extra: { at?: number | null; record?: string; needsInput?: unknown } = {}): Promise<void> {
    // A builder (Spec 2410's Codex builder) is named by its worktree, as its launch names it.
    const agent = this.architect === null
      ? { kind: 'builder', worktreePath: this.cwd }
      : { kind: 'architect', workspacePath: this.workspace.path, name: this.architect };
    const body = {
      agent,
      sessionId: this.sessionId,
      event,
      at: this.at(extra.at),
      ...(extra.record === undefined ? {} : { record: extra.record }),
      ...(extra.needsInput === undefined ? {} : { needsInput: extra.needsInput }),
    };
    const res = await this.calls.fetch('POST', '/api/agent-lifecycle', body);
    if (res.status !== 204) throw new Error(`lifecycle ${event}: ${res.status} ${await res.text()}`);
  }

  /** The session starts, an hour ago by its report (so the scenario's own times are never stale). */
  async start(withRecord: boolean): Promise<void> {
    await this.report('session-started', { at: Date.now() - 3_600_000, ...(withRecord ? { record: this.record.path } : {}) });
  }
}

/** Requests each context made outside the stand-in's `/t/` prefix (none may be). */
const outside = new WeakMap<BrowserContext, string[]>();
/** Each context's content-policy violations, from every document its pages loaded. */
const violations = new WeakMap<BrowserContext, string[]>();

/** Every request `context` made outside the stand-in's prefix: `data:` and `blob:` URLs are the page's own. */
export function outsideIn(context: BrowserContext): string[] {
  return outside.get(context) ?? [];
}

/**
 * A browser context as the scenarios' fixture drivers make one, recording content-policy violations,
 * switches to the terminal, and any request outside the stand-in's prefix. Like theirs, it starts with
 * every "Also show" box ticked (Issue #2258).
 */
export async function newContext(browser: Browser, viewport: Viewport, site: ConversationSite): Promise<BrowserContext> {
  const prefix = new URL(site.standIn.base);
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [{ origin: prefix.origin, localStorage: [...SHOW_ALL_STORAGE] }] },
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.touch,
    ...(browser.browserType().name() === 'firefox' ? {} : { isMobile: viewport.touch }),
    locale: 'en-GB',
    timezoneId: 'UTC',
  });
  // Kept here, not in the page: a reload or a visit to another Tower path starts a new document,
  // and its violations add to the ones before it.
  const seen: string[] = [];
  violations.set(context, seen);
  await context.exposeBinding('__cspViolation', (_source, text: string) => {
    seen.push(text);
  });
  await context.addInitScript(() => {
    const store = window as unknown as { __terminalSwitches: number; __cspViolation?: (text: string) => Promise<void> };
    store.__terminalSwitches = 0;
    document.addEventListener('securitypolicyviolation', event => void store.__cspViolation?.(`${event.violatedDirective} ${event.blockedURI}`));
    new MutationObserver(records => {
      for (const record of records) {
        const target = record.target as Element;
        if (record.oldValue === 'conversation' && target.getAttribute('data-mode') === 'terminal') store.__terminalSwitches += 1;
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-mode'], attributeOldValue: true });
  });
  const away: string[] = [];
  outside.set(context, away);
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return;
    if (url.host !== prefix.host || !url.pathname.startsWith('/t/')) away.push(request.url());
  });
  return context;
}

/** Every content-policy violation the pages of `context` saw, in every document they loaded. */
export async function violationsIn(context: BrowserContext): Promise<string[]> {
  // A round trip to each open page first, so a report still on its way arrives.
  for (const page of context.pages()) if (!page.isClosed()) await page.evaluate(() => 0).catch(() => 0);
  return [...(violations.get(context) ?? [])];
}

/** On a phone the dashboard shows one tab at a time: show the one labelled `label`. */
export async function showLabelledTab(page: Page, label: string): Promise<void> {
  await page.getByRole('tab').filter({ has: page.locator('.tab-label').getByText(label, { exact: true }) }).click();
}

function statusOf(event: LiveCapture['events'][number]): StatusFacts {
  return { thinking: event.activity === 'thinking', ...(event.tokens === undefined ? {} : { tokens: event.tokens }) };
}

/** The single view: one architect of a new workspace, in the dashboard. */
export class TowerDriver implements ConversationDriver {
  private session: Session | null = null;
  private screen: ClaudeScreen | null = null;
  private terminalId = '';
  /** The newest entry in the record, by the uuid Tower serves it with. */
  private newest: string | null = null;
  private activity: AgentState['activity'] | 'none' = 'none';
  private hadDetail = false;
  private cardsOpen = 0;
  private turns = 0;
  /** When the current turn's start was reported. */
  private turnBegunAt = 0;
  /** What the driver did when, for a failure's report. */
  private readonly timeline: string[] = [];
  /** The state the scenario last set. */
  private lastState: AgentState | null = null;
  /** Other devices' contexts opened on this agent (`anotherDeviceAt`). */
  private readonly devices: BrowserContext[] = [];
  /** The page has left (`leave`) and not come back. */
  private away = false;

  private constructor(
    private readonly calls: TowerCalls,
    readonly context: BrowserContext,
    readonly page: Page,
    readonly viewport: Viewport,
  ) {}

  static async create(browser: Browser, viewport: Viewport, site: ConversationSite): Promise<TowerDriver> {
    const calls = new TowerCalls(site);
    await calls.setSetting('on');
    const context = await newContext(browser, viewport, site);
    return new TowerDriver(calls, context, await context.newPage(), viewport);
  }

  /**
   * The agent's record, written where Claude Code writes its launch session's, and nothing reported:
   * Tower finds the record itself, as before a real agent's first hook, and its state is not known yet.
   */
  async open(entries: readonly ConversationEntry[]): Promise<void> {
    const session = await this.newAgent();
    this.newest = session.record.write(entries).at(-1) ?? null;
    await this.goto();
    await this.waitForNewest();
  }

  async openBeforeRecord(): Promise<void> {
    await this.newAgent();
    this.newest = null;
    await this.goto();
    await this.page.waitForFunction(() => document.querySelector('.cv-view')?.getAttribute('data-record-found') === 'false');
  }

  async recordStarts(entries: readonly ConversationEntry[]): Promise<void> {
    this.newest = this.agent().record.write(entries).at(-1) ?? this.newest;
    await this.waitForNewest();
  }

  async append(entries: readonly ConversationEntry[]): Promise<void> {
    this.newest = this.agent().record.write(entries).at(-1) ?? this.newest;
    await this.waitForNewest();
  }

  async setState(state: AgentState): Promise<void> {
    const session = this.agent();
    if (state.activity === 'working') {
      if (this.activity === 'needs-input') await session.report('tool-activity', { at: state.since });
      else if (this.activity !== 'working') await this.beginTurn(state.turnStart ?? state.since);
    } else if (state.activity === 'needs-input') {
      if (this.activity !== 'working' && this.activity !== 'needs-input') await this.beginTurn(state.turnStart ?? state.since);
      if (state.needsInput === null) {
        // A report with no detail keeps the episode's: a tool's activity ends that episode first.
        if (this.hadDetail) await session.report('tool-activity');
        await session.report('needs-input', { at: state.since });
        this.hadDetail = false;
      } else {
        await session.report('needs-input', { at: state.since, needsInput: state.needsInput });
        this.hadDetail = state.needsInput.tool !== undefined;
      }
    } else if (state.activity === 'idle') {
      await this.endTurn(state.since);
    }
    this.activity = state.activity ?? 'none';
    this.lastState = state;
  }

  /**
   * A reply in progress, drawn as Claude Code draws it. Tower reads the screen only while the agent
   * works: from a wait (a permission asked), the tool runs on, the card opens, and the same wait comes
   * back, as when a turn asks for permission after it began writing.
   */
  async startLive(capture: LiveCapture): Promise<void> {
    const waiting = this.activity === 'needs-input' ? this.lastState : null;
    for (const event of capture.events) {
      if (this.activity !== 'working') await this.setState({ activity: 'working', since: Date.now(), turnStart: Date.now(), needsInput: null });
      const screen = this.screenOf();
      if (event.mode === 'text' && event.text !== undefined) {
        await this.afterMarkReading();
        await screen.reply(event.id, event.text, statusOf(event));
        if (event.more === true) await screen.redrawLosingReply(statusOf(event));
      } else {
        await screen.status(statusOf(event));
      }
      this.cardsOpen = Math.max(this.cardsOpen, 1);
    }
    if (waiting !== null) {
      // A reading while it works opens the card; then the wait again.
      await new Promise(resolve => setTimeout(resolve, MARK_READING_MS));
      await this.setState({ ...waiting, since: Date.now() });
    }
  }

  /** As Claude Code: the reply recorded, then (its last) the turn's end. */
  async recordReply(entries: readonly ConversationEntry[]): Promise<void> {
    this.newest = this.agent().record.write(entries).at(-1) ?? this.newest;
    if (!this.away) await this.waitForNewest();
    this.cardsOpen = Math.max(0, this.cardsOpen - 1);
    if (this.cardsOpen === 0) await this.endTurn(Date.now());
  }

  async replyNotRecorded(): Promise<void> {
    this.cardsOpen = 0;
    await this.endTurn(Date.now());
  }

  async dropStream(ms: number): Promise<void> {
    this.calls.site.standIn.dropAll(new RegExp(`/api/conversation/${encodeURIComponent(this.terminalId)}/stream`), ms);
  }

  /** The page's stream stops being read on the way, the page still connected (`stallAll`). */
  stallStream(): { stalled: number; resume(): void } {
    return this.calls.site.standIn.stallAll(new RegExp(`/api/conversation/${encodeURIComponent(this.terminalId)}/stream`));
  }

  /** The stand-in's requests for this agent's stream so far. */
  streamRequests(): number {
    const stream = `/api/conversation/${encodeURIComponent(this.terminalId)}/stream`;
    return this.calls.site.standIn.requests.filter(request => request.path.includes(stream)).length;
  }

  /** Entries written to the record without waiting for the page to draw them (a stalled stream's). */
  writeUnseen(entries: readonly ConversationEntry[]): void {
    this.newest = this.agent().record.write(entries).at(-1) ?? this.newest;
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.showAgent(this.page);
    await this.waitForNewest();
  }

  async leave(): Promise<void> {
    this.away = true;
    await this.page.goto('about:blank');
    this.timeline.push(`${new Date().toISOString()} page left`);
  }

  async comeBack(): Promise<void> {
    if (!this.away) throw new Error('the page has not left');
    this.away = false;
    this.timeline.push(`${new Date().toISOString()} page back`);
    await this.goto();
    await this.waitForNewest();
  }

  async anotherPage(): Promise<Page> {
    const page = await this.context.newPage();
    await page.goto(this.page.url());
    await this.showAgent(page);
    await this.waitForNewest(page);
    return page;
  }

  async openTerminalCount(): Promise<number> {
    return this.page.evaluate(() => (window as unknown as { __terminalSwitches?: number }).__terminalSwitches ?? 0);
  }

  /** Every device's context: this page's, then each `anotherDeviceAt`'s. */
  get contexts(): BrowserContext[] {
    return [this.context, ...this.devices];
  }

  /** The agent's view on another device of `viewport`, its own context; resolves once it holds what this page holds. */
  async anotherDeviceAt(viewport: Viewport): Promise<Page> {
    const browser = this.context.browser();
    if (browser === null) throw new Error('no browser for another device');
    const context = await newContext(browser, viewport, this.calls.site);
    this.devices.push(context);
    await rememberFlipped(context, this.page.url(), [MAIN_ARCHITECT_TAB]);
    const page = await context.newPage();
    await page.goto(this.page.url());
    await this.showAgent(page, viewport);
    await this.waitForNewest(page);
    return page;
  }

  /** Tower's view of the agent's terminal: its size, and how many times it was resized. */
  async terminalInfo(): Promise<{ resizeCount: number; cols: number; rows: number }> {
    return this.calls.terminal(this.terminalId);
  }

  /** The agent's terminal's windows, and which of them holds its size (Spec 2202). */
  async terminalViewers(): Promise<TerminalViewersReport> {
    return this.calls.viewers(this.terminalId);
  }

  /** For a failure's report: the agent's terminal as Tower holds it, and its served state. */
  async diagnostics(): Promise<string> {
    if (this.session === null) return 'no agent';
    const output = await this.calls.json<{ lines: string[] }>('GET', `/api/terminals/${encodeURIComponent(this.terminalId)}/output?lines=200`).catch(err => ({ lines: [String(err)] }));
    const state = await this.session.workspace.state().catch(err => String(err));
    const notesDir = path.join(this.session.workspace.path, '.claude-stub');
    const notes = existsSync(notesDir)
      ? readdirSync(notesDir).map(name => `--- ${name}\n${readFileSync(path.join(notesDir, name), 'utf-8')}`).join('\n')
      : 'no stub notes';
    // What the stream sends a new page, for two seconds.
    let stream = '';
    try {
      const res = await this.calls.fetch('GET', `/workspace/${this.session.workspace.enc}/api/conversation/${encodeURIComponent(this.terminalId)}/stream`);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const until = Date.now() + 2_000;
      while (Date.now() < until) {
        const next = await Promise.race([reader.read(), new Promise<null>(resolve => setTimeout(() => resolve(null), until - Date.now()))]);
        if (next === null || next.done) break;
        stream += decoder.decode(next.value);
      }
      await reader.cancel();
    } catch (err) {
      stream += String(err);
    }
    const info = await this.calls.terminal(this.terminalId).catch(() => null);
    const timeline = [...this.timeline, `${new Date().toISOString()} now ${info?.cols}x${info?.rows} resizes=${info?.resizeCount}`].join('\n');
    return `timeline\n${timeline}\n\nterminal ${this.terminalId}\n${output.lines.join('\n')}\n\nstate\n${JSON.stringify(state, null, 1)}\n\nstream\n${stream}\n\n${notes}`;
  }

  async close(): Promise<void> {
    for (const context of this.contexts) await context.close().catch(() => undefined);
    await this.session?.workspace.deactivate();
  }

  // --- the agent ---

  private agent(): Session {
    if (this.session === null) throw new Error('no agent open');
    return this.session;
  }

  private async newAgent(): Promise<Session> {
    await this.session?.workspace.deactivate();
    const workspace = await Workspace.make(this.calls, 'single');
    this.terminalId = await workspace.architectTerminal(MAIN_ARCHITECT);
    this.session = new Session(this.calls, workspace, workspace.path, MAIN_ARCHITECT, await workspace.launchSession(MAIN_ARCHITECT));
    this.screen = null;
    this.activity = 'none';
    this.lastState = null;
    this.hadDetail = false;
    this.cardsOpen = 0;
    return this.session;
  }

  private screenOf(): ClaudeScreen {
    if (this.screen === null) {
      const terminalId = this.terminalId;
      this.screen = new ClaudeScreen(
        data => this.calls.write(terminalId, data),
        async () => {
          const info = await this.calls.terminal(terminalId);
          this.timeline.push(`${new Date().toISOString()} draw ${info.cols}x${info.rows} resizes=${info.resizeCount}`);
          return info;
        },
      );
    }
    return this.screen;
  }

  /** A turn starts: its prompt on the screen, then its start reported. */
  private async beginTurn(at: number | null): Promise<void> {
    this.turns += 1;
    await this.screenOf().beginTurn(`An invented prompt, turn ${this.turns}`, { thinking: true });
    await this.agent().report('turn-started', { at });
    this.turnBegunAt = Date.now();
    this.timeline.push(`${new Date().toISOString()} turn-started`);
    this.activity = 'working';
  }

  /**
   * Tower sets the turn's mark on its next reading of the screen, on the prompt, which must still be the
   * last thing above the status line then. Claude Code's reply begins only once the model answers: a
   * reply is drawn no sooner than that reading.
   */
  private async afterMarkReading(): Promise<void> {
    const due = this.turnBegunAt + MARK_READING_MS - Date.now();
    if (due > 0) await new Promise(resolve => setTimeout(resolve, due));
  }

  private async endTurn(at: number | null): Promise<void> {
    if (this.activity === 'working' || this.activity === 'needs-input') await this.screenOf().status(null);
    await this.agent().report('turn-ended', { at });
    this.activity = 'idle';
  }

  // --- the page ---

  private async goto(): Promise<void> {
    const url = this.agent().workspace.pageUrl(STAND_IN_TOWERS.main);
    await rememberFlipped(this.context, url, [MAIN_ARCHITECT_TAB]);
    await this.page.goto(url);
    await this.showAgent(this.page);
  }

  /** On a phone, the architect's tab is shown; on a desktop it is the left pane. */
  private async showAgent(page: Page, viewport: Viewport = this.viewport): Promise<void> {
    if (viewport.touch) await showLabelledTab(page, 'Architect');
    await page.locator('.cv-view').first().waitFor({ state: 'visible' });
  }

  /** Until the page holds the record's newest entry, or an empty record's window. */
  private async waitForNewest(page: Page = this.page): Promise<void> {
    if (this.newest === null) {
      await page.waitForFunction(() => {
        const view = document.querySelector('.cv-view');
        return view?.getAttribute('data-entries') === '0' && view.getAttribute('data-record-found') !== null && document.querySelector('.cv-stream-status')?.textContent === '';
      });
      return;
    }
    await page.waitForFunction(wanted => document.querySelector('.cv-view')?.getAttribute('data-newest') === wanted, this.newest);
  }
}

// --- the dashboard with several tabs ---

interface OpenedTab extends PaneTab {
  terminalId: string;
  /** The dashboard's id for the tab, and its label in the tab bar. */
  tabId: string;
  /**
   * Issue #2357: the `tab=` that names it on a fullscreen page, where the bare `architect` is main:
   * another architect is `architect:<name>` even while it is the first and has the id `architect`.
   */
  link: string;
  label: string;
  session: Session | null;
}

/** The workspaces of one scenario, shared by its devices: by the scenario's name for each. */
class PaneWorld {
  readonly workspaces = new Map<string, { workspace: Workspace; tabs: OpenedTab[] }>();
  readonly drivers: TowerPaneDriver[] = [];
  /** `architect`: the command the workspaces' architects run, in place of the echo stub. */
  constructor(readonly calls: TowerCalls, readonly architect?: string) {}
}

/** What a page's sockets to one terminal carried (Spec 2141's frames included), counted per page load. */
interface SocketRecord {
  connections: number;
  /** Data frames: the keys typed into the terminal. */
  frames: string[];
  received: number;
  /** Every control frame's type, in order. */
  controls: string[];
  /** The text of every `line`, the paths of the images each carried (Spec 2337), and every `key`'s key, in order. */
  lines: string[];
  attachments: string[][];
  keys: string[];
  /** When each `line-result` arrived (`Date.now()`), by its line's id. */
  answeredAt: Map<number, number>;
  /** Every `key-result` Tower sent, in order, with when it arrived (a Stop's hand-back is a second one). */
  keyResults: Array<{ at: number; payload: Record<string, unknown> }>;
}

/** A control frame's message (`0x00` then JSON), or null for anything else. */
function controlOf(payload: string | Buffer): { type?: unknown; payload?: Record<string, unknown> } | null {
  const bytes = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  if (bytes[0] !== 0x00) return null;
  try {
    return JSON.parse(bytes.subarray(1).toString('utf8')) as { type?: unknown; payload?: Record<string, unknown> };
  } catch {
    return null;
  }
}

/** The dashboard of one workspace on a real Tower, its tabs the scenario's. */
export class TowerPaneDriver implements PaneDriver {
  private tabs: OpenedTab[] = [];
  private place: Place = { tower: STAND_IN_TOWERS.main, workspace: 'w1' };
  private seen: string[] = [];
  private streamsOpen = 0;
  private streamsOpened = 0;
  private readonly sockets = new Map<string, SocketRecord>();

  private constructor(
    private readonly world: PaneWorld,
    readonly context: BrowserContext,
    readonly page: Page,
    readonly viewport: Viewport,
    private readonly browser: Browser,
  ) {
    world.drivers.push(this);
    page.on('request', request => {
      const url = new URL(request.url());
      this.seen.push(`${request.method()} ${url.pathname}${url.search}`);
      if (/\/api\/conversation\/[^/]+\/stream$/.test(url.pathname)) {
        this.streamsOpened += 1;
        this.streamsOpen += 1;
      }
    });
    const ended = (request: { url(): string }) => {
      if (/\/api\/conversation\/[^/]+\/stream$/.test(new URL(request.url()).pathname)) this.streamsOpen -= 1;
    };
    page.on('requestfinished', ended);
    page.on('requestfailed', ended);
    page.on('websocket', socket => this.watchSocket(socket));
    // A terminal's sockets are counted per page load, as the stub's page counts them.
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) this.sockets.clear();
    });
  }

  /** `options.architect`: the command its workspaces' architects run, in place of the echo stub. */
  static async create(browser: Browser, viewport: Viewport, site: ConversationSite, options: { architect?: string } = {}): Promise<TowerPaneDriver> {
    return TowerPaneDriver.inWorld(browser, viewport, new PaneWorld(new TowerCalls(site), options.architect));
  }

  private static async inWorld(browser: Browser, viewport: Viewport, world: PaneWorld): Promise<TowerPaneDriver> {
    const context = await newContext(browser, viewport, world.calls.site);
    return new TowerPaneDriver(world, context, await context.newPage(), viewport, browser);
  }

  /** A second window of this device: a new page in the same context, on the same tabs and place. */
  async anotherWindow(): Promise<TowerPaneDriver> {
    const other = new TowerPaneDriver(this.world, this.context, await this.context.newPage(), this.viewport, this.browser);
    other.tabs = this.tabs;
    await other.visit(this.place);
    return other;
  }

  /** Tower's calls, with its key. */
  get calls(): TowerCalls {
    return this.world.calls;
  }

  /** Every page of every device of this scenario: for the content-policy check. */
  get contexts(): BrowserContext[] {
    return this.world.drivers.map(driver => driver.context);
  }

  get requests(): readonly string[] {
    return this.seen;
  }

  clearRequests(): void {
    this.seen = [];
  }

  async setSetting(value: 'on' | 'off'): Promise<void> {
    await this.world.calls.setSetting(value);
  }

  async openPage(tabs: readonly PaneTab[], place?: Place): Promise<void> {
    const where = place ?? this.place;
    this.tabs = await this.make(tabs, where.workspace);
    const flipped = this.tabs.filter(opened => tabs.find(tab => tab.id === opened.id)?.flipped === true).map(tab => tab.tabId);
    await rememberFlipped(this.context, this.world.workspaces.get(where.workspace)!.workspace.pageUrl(where.tower), flipped);
    await this.visit(where);
  }

  /**
   * Issue #2354: the dashboard's fullscreen page on one of these tabs (`?tab=<its link>&fullscreen=1`),
   * `extra` appended to the address; resolves once that tab's terminal is connected. No other tab is
   * shown, so no other terminal is mounted: `terminalTraffic` says what each one's sockets did.
   */
  async openFullscreen(tabs: readonly PaneTab[], id: string, extra = '', place: Place = this.place): Promise<void> {
    this.place = place;
    this.tabs = await this.make(tabs, place.workspace);
    const url = this.world.workspaces.get(place.workspace)!.workspace.pageUrl(place.tower);
    const flipped = this.tabs.filter(opened => tabs.find(tab => tab.id === opened.id)?.flipped === true).map(tab => tab.tabId);
    await rememberFlipped(this.context, url, flipped);
    const tab = this.tabOf(id);
    await this.page.goto(`${url}?tab=${encodeURIComponent(tab.link)}&fullscreen=1${extra}`);
    await this.waitForSocket(tab.terminalId);
  }

  /**
   * Issue #2357: the fullscreen page reloaded, at the address it has now; resolves once that tab's
   * terminal is connected again. (`reload` walks the ordinary layout's tabs, which this page has not.)
   */
  async reloadFullscreen(id: string): Promise<void> {
    await this.page.reload();
    await this.waitForSocket(this.tabOf(id).terminalId);
  }

  async visit(place: Place): Promise<void> {
    this.place = place;
    const opened = this.world.workspaces.get(place.workspace);
    if (opened === undefined) throw new Error(`no workspace ${place.workspace} opened`);
    await this.page.goto(opened.workspace.pageUrl(place.tower));
    await this.mountTabs();
  }

  async reload(): Promise<void> {
    await this.page.reload();
    await this.mountTabs();
  }

  tab(id: string): Locator {
    const tab = this.tabOf(id);
    if (tab.pane === 'left' && !this.viewport.touch && this.tabs.filter(candidate => candidate.pane === 'left').length === 1) {
      return this.page.locator('.split-left .agent-pane');
    }
    return this.page.locator(`.terminal-tab-pane[data-tab-id="${tab.tabId}"]`);
  }

  async showTab(id: string): Promise<void> {
    const tab = this.tabOf(id);
    if (tab.pane === 'left' && !this.viewport.touch && this.tabs.filter(candidate => candidate.pane === 'left').length === 1) return;
    await showLabelledTab(this.page, tab.label);
  }

  /** `showTab` for the driver's own mounting: the tab's click handler runs, and the focus stays where it is. */
  private async selectTabQuietly(id: string): Promise<void> {
    const tab = this.tabOf(id);
    if (tab.pane === 'left' && !this.viewport.touch && this.tabs.filter(candidate => candidate.pane === 'left').length === 1) return;
    await this.page.getByRole('tab').filter({ has: this.page.locator('.tab-label').getByText(tab.label, { exact: true }) }).dispatchEvent('click');
  }

  async append(id: string, entries: readonly ConversationEntry[]): Promise<void> {
    this.sessionOf(id).record.write(entries);
  }

  async appendMisfit(id: string): Promise<void> {
    this.sessionOf(id).record.writeMisfit();
  }

  async dropStream(id: string, ms: number): Promise<void> {
    this.world.calls.site.standIn.dropAll(new RegExp(`/api/conversation/${encodeURIComponent(this.tabOf(id).terminalId)}/stream`), ms);
  }

  async streams(): Promise<StreamCounts> {
    return { open: this.streamsOpen, opened: this.streamsOpened };
  }

  async writeTerminal(id: string, text: string): Promise<void> {
    await this.world.calls.write(this.tabOf(id).terminalId, text);
  }

  async terminalTraffic(id: string): Promise<TerminalTraffic> {
    const { terminalId } = this.tabOf(id);
    const info = await this.world.calls.terminal(terminalId);
    const socket = this.sockets.get(terminalId);
    return {
      resizes: info.resizeCount,
      size: { cols: info.cols, rows: info.rows },
      frames: [...(socket?.frames ?? [])],
      connections: socket?.connections ?? 0,
      controls: [...(socket?.controls ?? [])],
    };
  }

  /** What this page load's sockets to a tab's terminal carried: its lines, keys, when each line's result came, and Tower's key answers (Spec 2141). */
  socketRecord(id: string): Pick<SocketRecord, 'lines' | 'attachments' | 'keys' | 'answeredAt' | 'keyResults'> {
    const socket = this.sockets.get(this.tabOf(id).terminalId);
    return {
      lines: [...(socket?.lines ?? [])],
      attachments: [...(socket?.attachments ?? [])],
      keys: [...(socket?.keys ?? [])],
      answeredAt: new Map(socket?.answeredAt ?? []),
      keyResults: [...(socket?.keyResults ?? [])],
    };
  }

  /** A tab's terminal id on Tower. */
  terminalIdOf(id: string): string {
    return this.tabOf(id).terminalId;
  }

  /** The workspace a tab of this page is in. */
  workspaceOf(id: string): Workspace {
    const tab = this.tabOf(id);
    for (const { workspace, tabs } of this.world.workspaces.values()) if (tabs.some(candidate => candidate.terminalId === tab.terminalId)) return workspace;
    throw new Error(`tab ${id} is in no workspace of this scenario`);
  }

  /** What Tower holds of the terminal's output: the screen the page's terminal draws. */
  async terminalScreen(id: string): Promise<string> {
    const output = await this.world.calls.json<{ lines: string[] }>('GET', `/api/terminals/${encodeURIComponent(this.tabOf(id).terminalId)}/output?lines=10000`);
    return output.lines.join('\n');
  }

  /** `viewport`: the other device's size, when not this one's (Spec 2141's SC2.17: a desktop beside a phone). */
  async anotherDevice(tabs: readonly PaneTab[], place: Place, viewport: Viewport = this.viewport): Promise<TowerPaneDriver> {
    const other = await TowerPaneDriver.inWorld(this.browser, viewport, this.world);
    await other.openPage(tabs, place);
    return other;
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  /** The end of the scenario: every device's page closed, and its workspaces' terminals ended. */
  async closeAll(): Promise<void> {
    for (const driver of this.world.drivers) await driver.context.close().catch(() => undefined);
    for (const { workspace } of this.world.workspaces.values()) await workspace.deactivate();
  }

  // --- making the tabs ---

  private async make(tabs: readonly PaneTab[], name: string): Promise<OpenedTab[]> {
    let opened = this.world.workspaces.get(name);
    if (opened === undefined) {
      opened = { workspace: await Workspace.make(this.world.calls, `pane-${name}`, this.world.architect), tabs: [] };
      this.world.workspaces.set(name, opened);
    }
    const { workspace } = opened;
    const calls = this.world.calls;
    const left = tabs.filter(tab => tab.pane === 'left');
    for (const tab of tabs) {
      if (opened.tabs.some(existing => existing.id === tab.id)) continue;
      let terminalId: string;
      let session: Session | null = null;
      if (tab.pane === 'left') {
        if (tab.harness !== 'claude') throw new Error('a left-pane tab here is a Claude Code architect');
        const name = left.indexOf(tab) === 0 ? MAIN_ARCHITECT : tab.id;
        if (name !== MAIN_ARCHITECT) await calls.json('POST', `/api/workspaces/${workspace.enc}/architects`, { name });
        terminalId = await workspace.architectTerminal(name);
        session = new Session(calls, workspace, workspace.path, name);
        session.record.write(tab.entries ?? []);
        await session.start(true);
      } else if (tab.kind === 'shell') {
        const shell = await calls.json<{ id: string; terminalId?: string }>('POST', `/workspace/${workspace.enc}/api/tabs/shell`, {});
        terminalId = shell.terminalId ?? (await workspace.state()).utils?.find(util => util.id === shell.id)?.terminalId ?? '';
      } else {
        const cwd = path.join(workspace.path, '.builders', tab.id);
        mkdirSync(cwd, { recursive: true });
        if (tab.harness === 'claude') {
          session = new Session(calls, workspace, cwd, null);
          writeFileSync(path.join(cwd, '.builder-session-id'), `${session.sessionId}\n`);
          session.record.write(tab.entries ?? []);
        }
        const created = await calls.json<{ id: string }>('POST', '/api/terminals', {
          command: stubFor(calls.site, tab.harness === 'codex' || tab.harness === 'agy' ? tab.harness : 'claude'), args: [], cwd, cols: 100, rows: 30,
          workspacePath: workspace.path, type: 'builder', roleId: tab.id, persistent: true,
        });
        terminalId = created.id;
      }
      if (terminalId === '') throw new Error(`no terminal for tab ${tab.id}`);
      opened.tabs.push({ ...tab, terminalId, tabId: '', link: '', label: '', session });
    }
    // The dashboard's id and label for each, from the workspace's state.
    const state = await workspace.state();
    const architects = state.architects ?? [];
    for (const tab of opened.tabs) {
      const index = architects.findIndex(architect => architect.terminalId === tab.terminalId);
      if (index !== -1) {
        const name = architects[index].name ?? MAIN_ARCHITECT;
        tab.tabId = index === 0 ? MAIN_ARCHITECT_TAB : `architect:${name}`;
        tab.link = name === MAIN_ARCHITECT ? MAIN_ARCHITECT_TAB : `architect:${name}`;
        tab.label = architects.length === 1 ? 'Architect' : name;
        continue;
      }
      const builder = state.builders?.find(candidate => candidate.terminalId === tab.terminalId);
      if (builder !== undefined) {
        tab.tabId = builder.id;
        tab.link = builder.id;
        tab.label = builder.name || builder.id;
        continue;
      }
      const util = state.utils?.find(candidate => candidate.terminalId === tab.terminalId);
      if (util === undefined) throw new Error(`tab ${tab.id} is not in the workspace's state`);
      tab.tabId = util.id;
      tab.link = util.id;
      tab.label = util.name || `Shell ${util.id}`;
    }
    return tabs.map(tab => opened.tabs.find(existing => existing.id === tab.id)!);
  }

  /**
   * Show each tab once, so every terminal is mounted and connected as on the stub's page (the dashboard
   * mounts a tab when it is first shown), then the first tab of each pane as the stub's page shows it.
   */
  private async mountTabs(): Promise<void> {
    await this.page.locator('.app, .mobile-layout').first().waitFor();
    const shown = this.viewport.touch ? this.tabs : this.tabs.filter(tab => tab.pane === 'right');
    // Showing a tab mounts its terminal: the driver's doing, no scenario's. So the tab is selected with a
    // click event alone, which runs the tab's handler but moves no focus: R8.1 reads the focus the page
    // gives on opening, and a real click would leave it on the tab's button. (Putting the focus back after
    // real clicks raced the view taking it while they ran, which a Linux runner's timing hit.)
    for (const tab of [...shown].reverse()) await this.selectTabQuietly(tab.id);
    for (const tab of this.tabs) await this.waitForSocket(tab.terminalId);
    // The streams the mounting opened and closed again are the driver's, not the page's: counted
    // from here, as the stub's page counts from its load, only those still open are opened.
    let open = this.streamsOpen;
    for (let settled = 0; settled < 5; settled += 1) {
      await this.page.waitForTimeout(100);
      if (this.streamsOpen !== open) {
        open = this.streamsOpen;
        settled = -1;
      }
    }
    this.streamsOpened = this.streamsOpen;
  }

  private async waitForSocket(terminalId: string): Promise<void> {
    const deadline = Date.now() + 15_000;
    while ((this.sockets.get(terminalId)?.received ?? 0) === 0) {
      if (Date.now() > deadline) throw new Error(`terminal ${terminalId}: the page's socket never connected`);
      await this.page.waitForTimeout(100);
    }
  }

  private watchSocket(socket: WebSocket): void {
    const match = /\/ws\/terminal\/([^/?]+)/.exec(new URL(socket.url()).pathname);
    if (match === null) return;
    const terminalId = decodeURIComponent(match[1]);
    const record: SocketRecord = this.sockets.get(terminalId) ?? { connections: 0, frames: [], received: 0, controls: [], lines: [], attachments: [], keys: [], answeredAt: new Map(), keyResults: [] };
    record.connections += 1;
    this.sockets.set(terminalId, record);
    socket.on('framereceived', ({ payload }) => {
      record.received += 1;
      const control = controlOf(payload);
      if (control?.type === 'line-result' && typeof control.payload?.id === 'number') record.answeredAt.set(control.payload.id, Date.now());
      if (control?.type === 'key-result' && control.payload !== undefined) record.keyResults.push({ at: Date.now(), payload: control.payload });
    });
    socket.on('framesent', ({ payload }) => {
      const bytes = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
      // A data frame: 0x01 then the keys; 0x00 is a control frame (a resize, a line, a key).
      if (bytes[0] === 0x01) record.frames.push(bytes.subarray(1).toString('utf8'));
      const control = controlOf(bytes);
      if (control === null || typeof control.type !== 'string') return;
      record.controls.push(control.type);
      if (control.type === 'line' && typeof control.payload?.text === 'string') {
        record.lines.push(control.payload.text);
        record.attachments.push((control.payload.attachments ?? []) as string[]);
      }
      if (control.type === 'key' && typeof control.payload?.key === 'string') record.keys.push(control.payload.key);
    });
  }

  private tabOf(id: string): OpenedTab {
    const tab = this.tabs.find(candidate => candidate.id === id);
    if (tab === undefined) throw new Error(`no tab ${id} on the page`);
    return tab;
  }

  sessionOf(id: string): Session {
    const session = this.tabOf(id).session;
    if (session === null) throw new Error(`tab ${id} has no Claude Code record`);
    return session;
  }

  /**
   * Spec 2410 (SC-PAGE-4): Codex builder `id` begins a session whose record holds `items` (Codex's
   * `item_completed` items, as `{ type: 'UserMessage' | 'AgentMessage', text }`): its rollout file under
   * the scratch HOME's `.codex`, where Tower looks for Codex's records, then its report naming it, as
   * Codex's reporter posts it. Returns the session id.
   */
  async codexSession(id: string, items: ReadonlyArray<{ type: 'UserMessage' | 'AgentMessage'; text: string }>): Promise<string> {
    const tab = this.tabOf(id);
    if (tab.harness !== 'codex' || tab.pane !== 'right') throw new Error(`tab ${id} is not a Codex builder`);
    const { workspace } = this.world.workspaces.get(this.place.workspace)!;
    const cwd = path.join(workspace.path, '.builders', tab.id);
    const session = new Session(this.world.calls, workspace, cwd, null);
    const day = path.join(this.world.calls.site.home, '.codex', 'sessions', '2026', '12', '16');
    mkdirSync(day, { recursive: true });
    const record = path.join(day, `rollout-2026-12-16T10-00-00-${session.sessionId}.jsonl`);
    const at = (n: number) => new Date(Date.UTC(2026, 11, 16, 10, 0, n)).toISOString();
    const lines = [
      { timestamp: at(0), type: 'session_meta', payload: { id: session.sessionId, cwd, cli_version: '0.178.0', history_mode: 'paginated' } },
      ...items.map((item, n) => ({
        timestamp: at(n + 1),
        type: 'event_msg',
        payload: { type: 'item_completed', item: { type: item.type, id: `i-${n}`, content: [{ type: item.type === 'UserMessage' ? 'text' : 'Text', text: item.text }] } },
      })),
    ];
    writeFileSync(record, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
    // Tower knows a builder by its row in `builders`, which `afx spawn` writes; this one's terminal came by
    // `POST /api/terminals`, so its row is written here, as spawn would have, before its first report.
    const dbFile = path.join(this.world.calls.site.agentFarm, 'global.db');
    if (!existsSync(dbFile)) throw new Error(`no global.db in the scratch Tower's ${this.world.calls.site.agentFarm} (under NODE_ENV=test it opens test.db: run Playwright without it)`);
    const db = new Database(dbFile);
    try {
      db.prepare('INSERT OR IGNORE INTO builders (workspace_path, id, name, worktree, branch) VALUES (?, ?, ?, ?, ?)')
        .run(workspace.path, tab.id, tab.id, cwd, `builder/${tab.id}`);
    } finally {
      db.close();
    }
    await session.report('session-started', { record });
    return session.sessionId;
  }
}
