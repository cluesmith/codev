/**
 * Spec 2141, plan phase 9: the box's scenarios (`apps/web/playwright/conversation/input.scenarios.ts`,
 * written once against `InputDriver`) on a real scratch Tower, through the Codev Cloud prefix stand-in.
 * The stub Tower's driver runs them on every PR; this one runs them in the real-Tower suite
 * (`spec-2141-input.test.ts`).
 *
 * The page is the dashboard of one workspace (step 1's `TowerPaneDriver`): its main architect turned to
 * its conversation (the view's tab), a second architect left on its terminal, and a codex builder. Its
 * architects run the stand-in `claude` (`claude-stand-in.ts`), so Tower identifies them as Claude Code,
 * reads the stand-in's screen with its settled reading, and writes the page's lines and keys into it.
 *
 * What a scenario says a Tower holds and does is done as it happens for real:
 * - the record and the lifecycle reports are the driver's, as in step 1's drivers;
 * - the agent working is the stand-in drawing a turn (its status line and "esc to interrupt"), with
 *   output when the driver began the turn, so a Stop stops it after output began; a line the stand-in
 *   took at idle began a turn of its own, with no output, so a Stop then hands the line back;
 * - what Tower answers a line or a key is decided by Tower, from the stand-in's screen. A `LineScript`
 *   can only say what the network does: `resultDelayMs` (the stand-in proxy delays Tower's frames) and a
 *   `null` result (held until the connection drops). Any other status it names must be what the screen
 *   gives, or the scenario fails: the scenarios scripting refusals a screen cannot give here are run on
 *   the stub Tower only (`FIXTURE_ONLY` in the suite), and the real refusals have tests of their own;
 * - the connection dropping and Tower saying the session is gone are the stand-in proxy's doing, on the
 *   terminal's socket: a reset drop, and close code 4404.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import type { ConversationEntry } from '@cluesmith/codev-types';
import type {
  AgentState,
  InputDriver,
  LineScript,
  PaneTab,
  TerminalTraffic,
  Viewport,
} from '../../../../../../apps/web/playwright/conversation/driver.js';
import { breakStorage, coverBottom, deviceStorage, hideAndShow, putDeviceStorage } from '../../../../../../apps/web/playwright/conversation/device.js';
import { standInFiles, type StandInCommand, type StandInState } from './claude-stand-in.js';
import { TowerPaneDriver, type ConversationSite, type TowerCalls } from './conversation-tower-driver.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The view's tab, a Claude Code tab left on its terminal, and a codex tab: the dashboard's ids. */
export const INPUT_TABS = { view: 'architect', claude: 'second', codex: 'builder-codex' } as const;

/** The main architect's name: its stand-in's files are named for it. */
const VIEW_ARCHITECT = 'main';

/** Tower closes a socket to a session it no longer has with this code (#971). */
const SESSION_GONE = 4404;

/**
 * The stand-in `claude` for `site`'s workspaces, written once under its root: a program named `claude`
 * that runs `claude-stand-in.ts` with this Node and the repository's tsx.
 */
export function standInCommand(site: ConversationSite): string {
  const dir = path.join(site.root, 'stand-in');
  const command = path.join(dir, 'claude');
  if (!existsSync(command)) {
    const tsx = createRequire(import.meta.url).resolve('tsx/cli');
    const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(command, [
      '#!/bin/sh',
      '# Spec 2141: Claude Code\'s stand-in for the input suite (claude-stand-in.ts).',
      'export CODEV_CLAUDE_STAND_IN=1',
      `exec ${quote(process.execPath)} ${quote(tsx)} ${quote(path.join(HERE, 'claude-stand-in.ts'))} "$@"`,
      '',
    ].join('\n'), { mode: 0o755 });
  }
  return command;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The box over a real Tower's dashboard (`InputDriver`). */
export class TowerInputDriver implements InputDriver {
  private activity: AgentState['activity'] | 'none' = 'none';
  private turns = 0;

  private constructor(readonly pane: TowerPaneDriver, private readonly site: ConversationSite) {}

  static async create(browser: Browser, viewport: Viewport, site: ConversationSite): Promise<TowerInputDriver> {
    return new TowerInputDriver(await TowerPaneDriver.create(browser, viewport, site, { architect: standInCommand(site) }), site);
  }

  /** The tabs of {@link INPUT_TABS}, the view's record holding `entries`. */
  static tabs(entries: readonly ConversationEntry[]): PaneTab[] {
    return [
      { id: INPUT_TABS.view, harness: 'claude', pane: 'left', entries, flipped: true },
      { id: INPUT_TABS.claude, harness: 'claude', pane: 'left', entries: [] },
      { id: INPUT_TABS.codex, harness: 'codex', pane: 'right' },
    ];
  }

  get page(): Page {
    return this.pane.page;
  }

  get viewport(): Viewport {
    return this.pane.viewport;
  }

  /** Every device's context in this scenario: for the suite's checks. */
  get contexts(): BrowserContext[] {
    return this.pane.contexts;
  }

  get calls(): TowerCalls {
    return this.pane.calls;
  }

  get view(): Locator {
    return this.pane.tab(INPUT_TABS.view).locator('.cv-view');
  }

  get box(): Locator {
    return this.view.getByRole('textbox', { name: 'Type to the agent' });
  }

  get sendButton(): Locator {
    return this.view.getByRole('button', { name: 'Send', exact: true });
  }

  get stopButton(): Locator {
    return this.view.getByRole('button', { name: /^Stop/ });
  }

  /** The view's terminal on Tower. */
  get terminalId(): string {
    return this.pane.terminalIdOf(INPUT_TABS.view);
  }

  /** Until the view is drawn and its box can send. */
  private async ready(): Promise<void> {
    await this.view.waitFor();
    await this.pane.tab(INPUT_TABS.view).locator('.cv-view[data-lines="ready"]').waitFor();
  }

  async open(entries: readonly ConversationEntry[], script?: LineScript): Promise<void> {
    if (script?.takesLines === false) throw new Error('a real Tower of this version takes lines: an older Tower is the stub Tower\'s');
    await this.pane.setSetting('on');
    await this.pane.openPage(TowerInputDriver.tabs(entries));
    await this.ready();
    if (script !== undefined) await this.script(script);
  }

  async reload(): Promise<void> {
    await this.pane.reload();
    await this.ready();
  }

  async anotherWindow(): Promise<InputDriver> {
    const other = new TowerInputDriver(await this.pane.anotherWindow(), this.site);
    other.activity = this.activity;
    await other.ready();
    return other;
  }

  async deviceStorage(): Promise<{ [key: string]: string }> {
    return await deviceStorage(this.page);
  }

  async putDeviceStorage(items: { [key: string]: string }): Promise<void> {
    await putDeviceStorage(this.page, items);
  }

  async breakStorage(how: 'full' | 'refused'): Promise<void> {
    await breakStorage(this.page, how);
  }

  otherTab(which: 'claude' | 'codex'): Locator {
    return this.pane.tab(INPUT_TABS[which]);
  }

  async showTab(which: 'view' | 'claude' | 'codex'): Promise<void> {
    await this.pane.showTab(INPUT_TABS[which]);
  }

  /**
   * What the network does to the view's terminal from now on: Tower's frames delayed, or the next
   * line's result held until the connection drops. Every other status is Tower's, from the screen.
   */
  async script(script: LineScript): Promise<void> {
    const sockets = this.socketPath();
    this.site.standIn.delaySockets(sockets, script.resultDelayMs ?? 0);
    const sent = this.pane.socketRecord(INPUT_TABS.view).lines.length;
    (script.lineResults ?? []).forEach((status, index) => {
      if (status !== null) return;
      if (index !== sent) throw new Error(`a real Tower's driver holds only the next line's result (line ${sent + 1}), not line ${index + 1}'s`);
      this.site.standIn.delaySockets(sockets, Infinity);
    });
  }

  async setState(state: AgentState): Promise<void> {
    const session = this.pane.sessionOf(INPUT_TABS.view);
    if (state.activity === 'working') {
      if (this.activity !== 'working') {
        if ((await this.startedStandIn()).turn === null) {
          // The driver begins the turn: its output has begun, as an agent at work shows.
          this.turns += 1;
          await this.command({ op: 'begin', prompt: `An invented prompt, turn ${this.turns}` });
          await this.command({ op: 'reply', id: `turn-${this.turns}`, text: 'Working on it.' });
        }
        await session.report('turn-started', { at: state.turnStart ?? state.since });
      }
    } else if (state.activity === 'idle') {
      await this.command({ op: 'end' });
      await session.report('turn-ended', { at: state.since });
    } else {
      throw new Error(`the input scenarios set no ${String(state.activity)} state`);
    }
    this.activity = state.activity ?? 'none';
  }

  async append(entries: readonly ConversationEntry[]): Promise<void> {
    await this.pane.append(INPUT_TABS.view, entries);
  }

  async sentLines(): Promise<string[]> {
    return this.pane.socketRecord(INPUT_TABS.view).lines;
  }

  async sentKeys(): Promise<string[]> {
    return this.pane.socketRecord(INPUT_TABS.view).keys;
  }

  /** Tower's `key-result` frames to the view's socket, in order, with when each arrived. */
  keyResults(): Array<{ at: number; payload: Record<string, unknown> }> {
    return [...this.pane.socketRecord(INPUT_TABS.view).keyResults];
  }

  async resultAges(): Promise<{ [id: number]: number }> {
    const now = Date.now();
    return Object.fromEntries([...this.pane.socketRecord(INPUT_TABS.view).answeredAt].map(([id, at]) => [id, now - at]));
  }

  async traffic(): Promise<TerminalTraffic> {
    return await this.pane.terminalTraffic(INPUT_TABS.view);
  }

  async dropConnection(ms: number): Promise<void> {
    this.site.standIn.dropSockets(this.socketPath(), ms);
  }

  async giveUpConnection(): Promise<void> {
    this.site.standIn.closeSockets(this.socketPath(), SESSION_GONE);
  }

  async hideAndShow(): Promise<void> {
    await hideAndShow(this.page);
  }

  async coverBottom(px: number): Promise<void> {
    await coverBottom(this.page, px);
  }

  async close(): Promise<void> {
    await this.pane.closeAll();
  }

  // --- the stand-in, for the real Tower's own tests ---

  /** The stand-in's files: what the driver asks of it, and what it holds. */
  private files(): { commands: string; state: string } {
    return standInFiles(this.pane.workspaceOf(INPUT_TABS.view).path, VIEW_ARCHITECT);
  }

  /** What the view's stand-in holds now: its box, its turn, what it took and every key it was sent. */
  standInState(): StandInState {
    const { state } = this.files();
    if (!existsSync(state)) throw new Error('the view\'s stand-in has written no state: it has not started');
    return JSON.parse(readFileSync(state, 'utf8')) as StandInState;
  }

  /** The stand-in's state, once it has started (Tower starts it with the workspace; it starts under tsx). */
  private async startedStandIn(): Promise<StandInState> {
    const { state } = this.files();
    const deadline = Date.now() + 15_000;
    while (!existsSync(state)) {
      if (Date.now() > deadline) throw new Error('the view\'s stand-in did not start within 15 s');
      await sleep(50);
    }
    return this.standInState();
  }

  /** Ask the view's stand-in to do something, and wait until it has drawn it. */
  async command(command: StandInCommand): Promise<void> {
    const { commands } = this.files();
    await this.startedStandIn();
    appendFileSync(commands, `${JSON.stringify(command)}\n`);
    // Every window's driver writes to the one file: this command is its last line.
    const wanted = readFileSync(commands, 'utf8').split('\n').filter(line => line !== '').length;
    const deadline = Date.now() + 10_000;
    while (this.standInState().done < wanted) {
      if (Date.now() > deadline) throw new Error(`the stand-in did not carry out ${command.op} within 10 s`);
      await sleep(20);
    }
  }

  /** Keys typed into the view's terminal as a window on it would: Tower's terminal write route. */
  async typeAtTerminal(text: string): Promise<void> {
    await this.calls.write(this.terminalId, text);
  }

  /** The view's terminal's sockets, as the page's requests name them through the stand-in proxy. */
  private socketPath(): RegExp {
    return new RegExp(`/ws/terminal/${this.terminalId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[/?]|$)`);
  }

  /** For a failure's report: the view's terminal as Tower holds it, and its stand-in's state. */
  async diagnostics(): Promise<string> {
    const output = await this.calls.json<{ lines: string[] }>('GET', `/api/terminals/${encodeURIComponent(this.terminalId)}/output?lines=60`).catch(err => ({ lines: [String(err)] }));
    let state: string;
    try {
      state = JSON.stringify(this.standInState(), null, 1);
    } catch (err) {
      state = String(err);
    }
    return `terminal ${this.terminalId}\n${output.lines.join('\n')}\n\nstand-in\n${state}`;
  }
}
