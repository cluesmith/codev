/**
 * The interface every conversation-view scenario is written against (Spec 2136, plan phase 6).
 *
 * A scenario is written once and run twice: against the stub Tower in apps/web's fixture browser
 * suite (`fixture-driver.ts`, every PR) and against a real scratch Tower through the Codev Cloud
 * prefix stand-in (phase 9's driver). So a scenario says only what the person's Tower holds and does
 * (entries in the record, the agent's state, a live card, a dropped stream), never how.
 */

import type { Browser, Page } from '@playwright/test';
import type { ConversationEntry, ConversationLiveEvent, ConversationStateEvent } from '@cluesmith/codev-types';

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
  /** Entries written to the record after it opened; resolves once the page holds them. */
  append(entries: readonly ConversationEntry[]): Promise<void>;
  /** The agent's turn state changes. */
  setState(state: AgentState): Promise<void>;
  /** A reply starts being written in the terminal. */
  startLive(capture: LiveCapture): Promise<void>;
  /** The reply in progress reaches the record as these entries. */
  recordReply(entries: readonly ConversationEntry[]): Promise<void>;
  /** The conversation stream drops, and the network refuses it for `ms`. */
  dropStream(ms: number): Promise<void>;
  /** Reload the page; the device's storage stays. */
  reload(): Promise<void>;
  close(): Promise<void>;
}

export type DriverFactory = (browser: Browser, viewport: Viewport) => Promise<ConversationDriver>;

/** A scenario, and the sizes it runs at (desktop alone unless it says). */
export interface Scenario {
  name: string;
  viewports?: readonly Viewport[];
  run(driver: ConversationDriver): Promise<void>;
}
