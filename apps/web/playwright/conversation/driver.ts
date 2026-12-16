/**
 * The interface every conversation-view scenario is written against (Spec 2136, plan phase 6).
 *
 * A scenario is written once and run twice: against the stub Tower in apps/web's fixture browser
 * suite (`fixture-driver.ts`, every PR) and against a real scratch Tower through the Codev Cloud
 * prefix stand-in (phase 9's driver). So a scenario says only what the person's Tower holds and does
 * (entries in the record, the agent's state, a live card, a dropped stream), never how.
 */

import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import type { ConversationEntry, ConversationLiveEvent, ConversationStateEvent } from '@cluesmith/codev-types';
import { pagePlace, STORAGE_PREFIX, tabKey } from '../../src/conversation/storage.js';

/** The page's size, and whether it is used by touch (a phone). Set when the driver starts. */
export interface Viewport {
  name: string;
  width: number;
  height: number;
  touch: boolean;
}

export const DESKTOP: Viewport = { name: 'desktop 1280×800', width: 1280, height: 800, touch: false };
export const PHONE: Viewport = { name: 'phone 390×844', width: 390, height: 844, touch: true };

/** The agent's turn state, as Tower serves it (Spec 1595). */
export type AgentState = Omit<ConversationStateEvent, 'type'>;

/**
 * A reply in progress, for the live card (R6). The fixture driver sends `events` as Tower would; the
 * real-Tower driver replays the named PTY capture (`captures/<name>`) into the agent's terminal.
 */
export interface LiveCapture {
  name: string;
  events: Array<Omit<ConversationLiveEvent, 'type'>>;
}

export interface ConversationDriver {
  readonly page: Page;
  readonly viewport: Viewport;
  /** Open the view on a new agent whose record holds `entries`; resolves once the page holds them. */
  open(entries: readonly ConversationEntry[]): Promise<void>;
  /**
   * Open the view on a new agent whose session has no record yet (Claude Code at a trust or sign-in
   * screen, R3.9); resolves once the page has been told so.
   */
  openBeforeRecord(): Promise<void>;
  /** The record appears, holding `entries`; resolves once the page holds them. */
  recordStarts(entries: readonly ConversationEntry[]): Promise<void>;
  /** Entries written to the record after it opened; resolves once the page holds them. */
  append(entries: readonly ConversationEntry[]): Promise<void>;
  /** The agent's turn state changes. */
  setState(state: AgentState): Promise<void>;
  /** A reply starts being written in the terminal, or goes on being written (the card's next readings). */
  startLive(capture: LiveCapture): Promise<void>;
  /** The reply in progress (the oldest card still open) reaches the record as these entries. */
  recordReply(entries: readonly ConversationEntry[]): Promise<void>;
  /** The turn ends and the reply in progress never reaches the record (R6.9). */
  replyNotRecorded(): Promise<void>;
  /** The conversation stream drops, and the network refuses it for `ms`. */
  dropStream(ms: number): Promise<void>;
  /** Reload the page; the device's storage stays. */
  reload(): Promise<void>;
  /**
   * The page goes away (closed, or a phone ended it): every stream it held closes. Until `comeBack`,
   * `recordReply` and `replyNotRecorded` wait on no page.
   */
  leave(): Promise<void>;
  /** The view opened again where it was, a new page load; resolves once it holds the record's newest entry. */
  comeBack(): Promise<void>;
  /** The same view in a second page of this device; resolves once it holds what the first holds. */
  anotherPage(): Promise<Page>;
  /** How many times the view has asked to switch its tab to the terminal (Open terminal, the header's switch). */
  openTerminalCount(): Promise<number>;
  close(): Promise<void>;
}

export type DriverFactory = (browser: Browser, viewport: Viewport) => Promise<ConversationDriver>;

/** A scenario, and the sizes it runs at (desktop alone unless it says). */
export interface Scenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: ConversationDriver): Promise<void>;
}

/** One tab of the dashboard, for the view's scenarios (plan phase 7). */
export interface PaneTab {
  /** The tab's id, which is also its name in the tab list. */
  id: string;
  /** The harness Tower names for the agent; a shell has none. `agy`: one the view does not read. */
  harness: 'claude' | 'codex' | 'agy' | null;
  kind?: 'agent' | 'shell';
  pane: 'left' | 'right';
  /** What a Claude Code or Codex agent's record holds. */
  entries?: readonly ConversationEntry[];
  /** Spec 2410: the agent's session has no record yet (its start-up card). */
  recordFound?: boolean;
  /** Spec 2410: the program's version its record names, and whether it was checked (Claude Code's: 2.1.340, checked). */
  version?: string;
  verified?: boolean;
  /** This device's person flipped the tab to its conversation before the page opened. */
  flipped?: boolean;
}

/**
 * A device whose person flipped these tabs (the dashboard's ids) to their conversations before the
 * page at `url` opens: a tab shows its terminal until it is flipped (Issue #2226). What the person
 * flips after that stands.
 */
export async function rememberFlipped(context: BrowserContext, url: string, tabIds: readonly string[]): Promise<void> {
  if (tabIds.length === 0) return;
  const { towerPath, workspace } = pagePlace(new URL(url).pathname);
  await context.addInitScript(keys => {
    try {
      for (const key of keys) if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, 'conversation');
    } catch {
      // A page with no storage of its own (about:blank): nothing to remember there.
    }
  }, tabIds.map(id => STORAGE_PREFIX + tabKey(towerPath, workspace, id)));
}

/** Where the dashboard is served from: a Tower path (a Codev Cloud `/t/<name>`) and a workspace. */
export interface Place {
  tower: string;
  workspace: string;
}

/** What a terminal has sent Tower. */
export interface TerminalTraffic {
  resizes: number;
  size: { cols: number; rows: number } | null;
  frames: string[];
  connections: number;
  /** The type of every control frame its connections sent, in order (Spec 2141). */
  controls: string[];
}

/** The streams Tower holds for this device's pages: open now, and asked for in all. */
export interface StreamCounts {
  open: number;
  opened: number;
}

/**
 * The dashboard with several agents' tabs on one Tower, for the switch, the setting and the streams
 * (SC1.1–SC1.3, SC1.8, SC1.22). Written once, run against the stub Tower's pane fixture here and
 * against a real scratch Tower's dashboard in phase 9.
 */
export interface PaneDriver {
  readonly page: Page;
  readonly viewport: Viewport;
  /** Every request the page has made since the driver started or `clearRequests`: `<method> <path and query>`. */
  readonly requests: readonly string[];
  clearRequests(): void;
  /** The setting, as another page of this Tower turns it. */
  setSetting(value: 'on' | 'off'): Promise<void>;
  /** Open the dashboard on these tabs, served from `place`; resolves once every terminal is connected. */
  openPage(tabs: readonly PaneTab[], place?: Place): Promise<void>;
  /** The same tabs, served from another place (storage and records stay). */
  visit(place: Place): Promise<void>;
  reload(): Promise<void>;
  /** A tab's area: its terminal and, over it, its conversation view. */
  tab(id: string): Locator;
  /** Show a tab in its pane. */
  showTab(id: string): Promise<void>;
  /** Entries written to a tab's record. */
  append(id: string, entries: readonly ConversationEntry[]): Promise<void>;
  /** An entry the view cannot fit is written to a tab's record (R11.2): Tower sends `misfit`. */
  appendMisfit(id: string): Promise<void>;
  /** A tab's conversation stream drops, and the network refuses it for `ms`. */
  dropStream(id: string, ms: number): Promise<void>;
  streams(): Promise<StreamCounts>;
  /** Output written into a tab's terminal. */
  writeTerminal(id: string, text: string): Promise<void>;
  /**
   * What a tab's terminal has sent Tower: its resize frames and the size the last one set, its data
   * frames (keys), the connections it has opened, and its control frames' types.
   */
  terminalTraffic(id: string): Promise<TerminalTraffic>;
  /** The text on a tab's terminal screen. */
  terminalScreen(id: string): Promise<string>;
  /** This Tower's dashboard in a second browser context: another device, here on `place`. */
  anotherDevice(tabs: readonly PaneTab[], place: Place): Promise<PaneDriver>;
  close(): Promise<void>;
}

/** How the terminal's Tower answers the box (Spec 2141): every field defaults to a Tower that takes lines. */
export interface LineScript {
  /** Answers `line-hello` with `input-ready`. False: an older Tower. */
  takesLines?: boolean;
  /** Says it takes images (Spec 2337 R2.3). False: a Tower from before them, which says nothing of them. */
  takesImages?: boolean;
  /** Each `line`'s answer, in order; past the end, `written`. Null: never answered. */
  lineResults?: Array<string | LineAnswer | null>;
  /**
   * How long Claude Code takes to show each of a line's images attached, in ms (Spec 2337 R4.1): until
   * the last one, Stop cancels the line (R4.8).
   */
  attachMs?: number;
  /** How long each `line-result` takes to arrive, in ms. */
  resultDelayMs?: number;
  /** Each `key`'s answer, in order; past the end, `written`. Null: never answered. */
  keyResults?: Array<string | KeyScript | null>;
}

/** A line's answer with more than its status: the images no longer on Tower, by position (Spec 2337 R5.4). */
export interface LineAnswer {
  status: string;
  missing?: number[];
}

/**
 * A key's answer (plan phase 6): its status, with what refused it for `not-ready`; and, for a Stop
 * answered `written`, Claude Code's box coming to hold text `afterMs` later (R7.3), the page's line or not.
 */
export interface KeyScript {
  status: string;
  refusal?: string;
  handBack?: { handedBack: boolean; afterMs?: number };
}

/** A file the person picks, pastes or drops (Spec 2337). */
export interface InputFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** An upload the page asked of Tower's image route (Spec 2337 R1). */
export interface UploadSeen {
  /** The `Content-Type` it was sent with. */
  type: string;
  /** Tower's status; null while unanswered; 0 when no answer reached the page (abandoned, or the network). */
  status: number | null;
  /** The path Tower answered, when it kept the image. */
  path: string | null;
  /** How many bytes Tower kept, when it kept the image. */
  bytes: number | null;
}

/**
 * An upload that fails: an error status, with Tower's reason when it gives one; or `dropped`, when the
 * network fails before the answer is whole.
 */
export type UploadFailure = { status: number; reason?: string } | 'dropped';

/**
 * The box at the bottom of the conversation view (Spec 2141, plan phase 5): one Claude Code tab turned
 * to its conversation, and beside it a Claude Code tab left on its terminal and a codex tab, all on the
 * same Tower. Written once, run against the stub Tower's pane fixture here and against a real scratch
 * Tower's dashboard in phase 9.
 */
export interface InputDriver {
  readonly page: Page;
  readonly viewport: Viewport;
  /** Open the dashboard with the view's record holding `entries`; resolves once the box can send. */
  open(entries: readonly ConversationEntry[], script?: LineScript): Promise<void>;
  /** The conversation view, its box, and the box's Send and Stop. */
  readonly view: Locator;
  readonly box: Locator;
  readonly sendButton: Locator;
  readonly stopButton: Locator;
  /** The button that attaches an image (Spec 2337). */
  readonly attachButton: Locator;
  /** The tab left on its terminal (`claude`) and the codex tab. */
  otherTab(which: 'claude' | 'codex'): Locator;
  showTab(which: 'view' | 'claude' | 'codex'): Promise<void>;
  /** How the view's Tower answers the lines sent from now on. */
  script(script: LineScript): Promise<void>;
  setState(state: AgentState): Promise<void>;
  /** Entries written to the view's record. */
  append(entries: readonly ConversationEntry[]): Promise<void>;
  /** The lines the view's terminal connection carried, in order. */
  sentLines(): Promise<string[]>;
  /** The images each of those lines carried, as the paths it named; none for a line without (Spec 2337). */
  sentAttachments(): Promise<string[][]>;
  /** The keys it carried (Stop, Press Enter, Clear it), in order. */
  sentKeys(): Promise<string[]>;
  /** Press the attach button, and choose these files in the picker it opens. */
  attach(files: readonly InputFile[]): Promise<void>;
  /** Paste these files into the box, with `text` beside them when the clipboard holds some. */
  pasteImages(files: readonly InputFile[], text?: string): Promise<void>;
  /** Drop these files on the box. */
  dropImages(files: readonly InputFile[]): Promise<void>;
  /** The uploads this page asked for since the driver started, in order. */
  uploads(): Promise<UploadSeen[]>;
  /** The next uploads fail, in this order; those after them are kept. */
  failUploads(...failures: UploadFailure[]): Promise<void>;
  /** From now on no upload is answered until the function this resolves with is called. */
  holdUploads(): Promise<() => Promise<void>>;
  /** How long ago (ms) the page received each line's result, by line id. */
  resultAges(): Promise<{ [id: number]: number }>;
  /** What the view's terminal has sent its Tower. */
  traffic(): Promise<TerminalTraffic>;
  /** The terminal's connection drops, and the network refuses it for `ms`. */
  dropConnection(ms: number): Promise<void>;
  /** Tower says the session is gone: the terminal gives up once its grace has passed. */
  giveUpConnection(): Promise<void>;
  /** The page is hidden, then shown again. */
  hideAndShow(): Promise<void>;
  /** The on-screen keyboard covers this much of the page's bottom (the visual viewport shrinks). */
  coverBottom(px: number): Promise<void>;
  /** Reload the page; the device's storage stays. Resolves once the box can send again. */
  reload(): Promise<void>;
  /** A second window of this device on the same tab; resolves once its box can send. */
  anotherWindow(): Promise<InputDriver>;
  /** Every key and value in this device's storage for the dashboard's origin. */
  deviceStorage(): Promise<{ [key: string]: string }>;
  /** Keys written into this device's storage by something else: another feature, another tab. */
  putDeviceStorage(items: { [key: string]: string }): Promise<void>;
  /**
   * This device's storage stops keeping anything new: `full` (every unit the browser will take, taken
   * by other keys) or `refused` (every access throws, as where the person blocked site data).
   */
  breakStorage(how: 'full' | 'refused'): Promise<void>;
  close(): Promise<void>;
}

export type InputDriverFactory = (browser: Browser, viewport: Viewport) => Promise<InputDriver>;

export interface InputScenario {
  name: string;
  viewports?: readonly Viewport[];
  /** Only where the browser offers what it drives (Chromium's CDP for an IME). */
  browsers?: readonly string[];
  /** Tower refuses an upload in it, 415, as the scenario means it to (Spec 2337 R1.2). */
  uploadRefused?: boolean;
  run(driver: InputDriver): Promise<void>;
}
