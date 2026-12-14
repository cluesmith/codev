/**
 * Replaying a recorded capture through the live card (Spec 2136, phase 4 tests).
 *
 * A capture (`captures/<name>.ptylog.gz`, recorded by `scripts/claude-live-captures.mts` on a scratch
 * Tower) is Claude Code's output for one turn, chunk by chunk with its time, after a prelude: the
 * serialized screen just before the turn. Its `expected.json` holds the turn's lifecycle states and the
 * record's blocks with the times the stream delivered them. `runCapture` feeds the chunks into a
 * `SessionScreen` at the recorded size and times (fake timers), reports the lifecycle states to a real
 * `AgentStateStore` at theirs, shows the recorded blocks to the live cards as a stream would, and
 * collects every event a page would have been sent.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import Database from 'better-sqlite3';
import { vi } from 'vitest';
import type { ConversationEntry, ConversationLiveEvent } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../../../../db/schema.js';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { AgentStateStore } from '../../../agent-state/store.js';
import type { ConversationAgentInfo } from '../../agents.js';
import { createConversationCounters, type ConversationCounters } from '../../counters.js';
import { ConversationViewSettingStore } from '../../setting.js';
import { LiveCards, type LiveEvent } from '../tracker.js';

export const CAPTURES = join(import.meta.dirname, 'captures');
export const CAPTURE_NAMES = ['long-110', 'long-40', 'table-code', 'read-between', 'queued-and-message', 'permission'] as const;

export interface ExpectedBlock {
  t: number;
  kind: 'text' | 'tool_use' | 'prompt';
  text?: string;
  name?: string;
}

export interface Expected {
  name: string;
  claudeCode: string;
  cols: number;
  rows: number;
  prompt: string;
  enterAt: number;
  endAt: number;
  states: Array<{ t: number; activity: 'working' | 'needs-input' | 'idle' }>;
  blocks: ExpectedBlock[];
  /** Spec 2141's captures: when Esc was sent. */
  escapeAt?: number;
  /** Spec 2141's captures: a line typed and sent while the reply streamed. */
  queuedLine?: string;
  /** Spec 2141's `draft-while-working`: the text typed into the box and cleared. */
  draft?: string;
  /** Spec 2141's captures: what Claude Code's box held from `t` on, seen at a quiet moment after the key named. */
  box?: Array<{ t: number; box: 'empty' | 'text'; after: string }>;
  /** Issue #2300's captures: the `afx send --interrupt` Tower was given at the permission prompt, and its answer. */
  interrupt?: { sentAt: number; answeredAt: number; delivered: boolean; note: string | null };
}

export interface Capture {
  name: string;
  cols: number;
  rows: number;
  prelude: string;
  frames: Array<{ t: number; d: string }>;
  expected: Expected;
}

export function loadCapture(name: string): Capture {
  const lines = gunzipSync(readFileSync(join(CAPTURES, `${name}.ptylog.gz`))).toString('utf8').trimEnd().split('\n');
  const records = lines.map(line => JSON.parse(line) as { kind?: string; cols?: number; rows?: number; t?: number; d?: string });
  const header = records.find(record => record.kind === 'header');
  if (header === undefined || typeof header.cols !== 'number' || typeof header.rows !== 'number') throw new Error(`${name}: no header`);
  const prelude = records.find(record => record.kind === 'prelude')?.d ?? '';
  const frames = records
    .filter(record => record.kind === undefined && typeof record.t === 'number' && typeof record.d === 'string')
    .map(record => ({ t: record.t as number, d: record.d as string }));
  const expected = JSON.parse(readFileSync(join(CAPTURES, `${name}.expected.json`), 'utf8')) as Expected;
  return { name, cols: header.cols, rows: header.rows, prelude, frames, expected };
}

/** What may sit between two characters of drawn text in the raw output: SGR and cursor moves. */
const BETWEEN = '(?:\\x1b\\[[0-9;?]*[A-Za-z])*';

function escapeChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The pattern of `word` as drawn in raw output: any escape sequences between its characters (colour
 * changes, cursor moves), and each space either drawn or skipped with a cursor move.
 */
function drawnPattern(word: string): RegExp {
  const parts = [...word].map(ch => (ch === ' ' ? '(?: |(?=\\x1b))' : escapeChar(ch)));
  return new RegExp(parts.join(BETWEEN), 'g');
}

/**
 * Same-length substitution (SC1.11): every drawing of `word` in the raw output (the prelude and every
 * chunk, each on its own) has each of its characters but spaces replaced by `marker`, whatever escape
 * sequences Claude Code wrote between them.
 */
export function substitute(capture: Capture, word: string, marker: string): Capture {
  const pattern = drawnPattern(word);
  const replace = (data: string): string => data.replace(pattern, match => {
    let out = '';
    for (let i = 0; i < match.length;) {
      const escape = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(match.slice(i));
      if (escape !== null) {
        out += escape[0];
        i += escape[0].length;
        continue;
      }
      const ch = String.fromCodePoint(match.codePointAt(i) as number);
      out += ch === ' ' ? ' ' : marker;
      i += ch.length;
    }
    return out;
  });
  return {
    ...capture,
    name: `${capture.name}+${marker}`,
    prelude: replace(capture.prelude),
    frames: capture.frames.map(frame => ({ t: frame.t, d: replace(frame.d) })),
  };
}

/** How often `word` is drawn in the capture's raw output (the substitution's own check). */
export function drawnCount(capture: Capture, word: string): number {
  const pattern = drawnPattern(word);
  let n = (capture.prelude.match(pattern) ?? []).length;
  for (const frame of capture.frames) n += (frame.d.match(pattern) ?? []).length;
  return n;
}

/** The capture with `data` written at time `t` (after every chunk of that time). */
export function insertAt(capture: Capture, t: number, data: string): Capture {
  const frames = [...capture.frames];
  const at = frames.findIndex(frame => frame.t > t);
  frames.splice(at === -1 ? frames.length : at, 0, { t, d: data });
  return { ...capture, name: `${capture.name}+insert@${t}`, frames };
}

export const WS = '/workspace/sample';
export const SESSION = '00000000-0000-4000-8000-000000000001';
export const BASE_TIME = Date.UTC(2026, 11, 9, 8, 0, 0);

export function claudeAgent(terminalId = 't-live'): ConversationAgentInfo {
  return {
    kind: 'architect',
    id: 'main',
    terminalId,
    stateKey: { workspacePath: WS, agentId: 'main' },
    harness: 'claude',
    cwd: WS,
    launchSessionId: () => SESSION,
  };
}

/** A setting store over an in-memory database, set to `value`. */
export function settingStore(value: 'on' | 'off' = 'on'): { setting: ConversationViewSettingStore; close(): void } {
  const db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  const setting = new ConversationViewSettingStore(() => db);
  if (value === 'on') setting.set('on');
  return { setting, close: () => db.close() };
}

/** Report one lifecycle event for the test agent, at the (fake) current time. */
export function report(
  store: AgentStateStore,
  event: 'turn-started' | 'turn-ended' | 'needs-input' | 'tool-activity' | 'session-started',
  sessionId: string = SESSION,
): void {
  store.apply(WS, 'main', {
    agent: { kind: 'architect', workspacePath: WS, name: 'main' },
    sessionId,
    event,
    at: Date.now(),
    ...(event === 'needs-input' ? { needsInput: { kind: 'permission' as const, tool: 'Bash' } } : {}),
  });
}

let entrySeq = 0;

/** A recorded assistant text entry, written now. */
export function assistantText(text: string, at = Date.now()): ConversationEntry {
  entrySeq += 1;
  return {
    type: 'assistant',
    uuid: `entry-${entrySeq}`,
    timestamp: new Date(at).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  };
}

/** A recorded user entry, written now. */
export function userText(text: string, at = Date.now()): ConversationEntry {
  entrySeq += 1;
  return {
    type: 'user',
    uuid: `entry-${entrySeq}`,
    timestamp: new Date(at).toISOString(),
    message: { role: 'user', content: [{ type: 'text', text }] },
  };
}

export interface CardLog {
  id: string;
  events: Array<{ t: number; event: ConversationLiveEvent }>;
  end?: { t: number; reason: 'recorded' | 'not-recorded' };
}

export interface LiveRun {
  events: Array<{ t: number; event: LiveEvent }>;
  cards: CardLog[];
  counters: ConversationCounters;
  screen: SessionScreen;
}

export interface RunOptions {
  scrollback?: number;
  extraction?: boolean;
  /** Feed the record's blocks to the cards (default true). */
  recorded?: boolean;
  /** Capture times at which the mirror is marked as seeded. */
  seedAt?: number[];
  /** Called at each of these capture times, with the screen (tests' own probes). */
  probes?: Array<{ t: number; probe: (screen: SessionScreen) => void | Promise<void> }>;
  /** How long to run after the last chunk (default 7 s: past the not-recorded wait). */
  tailMs?: number;
}

/** Replay `capture` through the live cards, a page streaming the agent from the start. */
export async function runCapture(capture: Capture, options: RunOptions = {}): Promise<LiveRun> {
  vi.useFakeTimers({ now: BASE_TIME });
  const { setting, close } = settingStore('on');
  const store = new AgentStateStore(() => Date.now());
  const counters = createConversationCounters();
  const screen = new SessionScreen(capture.cols, capture.rows, options.scrollback);
  let ids = 0;
  const live = new LiveCards({
    setting,
    store,
    agents: { findByStateKey: () => claudeAgent() },
    screenOf: () => screen,
    counters,
    log: () => {},
    extraction: options.extraction ?? true,
    newId: () => `card-${++ids}`,
  });
  const run: LiveRun = { events: [], cards: [], counters, screen };
  const at = (): number => Date.now() - BASE_TIME;
  const attachment = live.attach(claudeAgent(), event => {
    run.events.push({ t: at(), event });
    let card = run.cards.find(log => log.id === event.id);
    if (card === undefined) {
      card = { id: event.id, events: [] };
      run.cards.push(card);
    }
    if (event.type === 'live') card.events.push({ t: at(), event });
    else card.end = { t: at(), reason: event.reason };
  });
  attachment.ready();
  try {
    screen.feed(capture.prelude);
    type Step = { t: number; order: number; run: () => void | Promise<void> };
    const steps: Step[] = [];
    capture.frames.forEach((frame, i) => steps.push({ t: frame.t, order: i, run: () => screen.feed(frame.d) }));
    let working = false;
    for (const state of capture.expected.states) {
      steps.push({
        t: state.t,
        order: -1,
        run: () => {
          if (state.activity === 'working') report(store, working ? 'tool-activity' : 'turn-started');
          else if (state.activity === 'needs-input') report(store, 'needs-input');
          else report(store, 'turn-ended');
          working = true;
        },
      });
    }
    if (options.recorded ?? true) {
      for (const block of capture.expected.blocks) {
        if (block.kind === 'tool_use') continue;
        const text = block.text ?? '';
        steps.push({ t: block.t, order: 1e9, run: () => attachment.recorded([block.kind === 'text' ? assistantText(text) : userText(text)], false) });
      }
    }
    for (const seed of options.seedAt ?? []) steps.push({ t: seed, order: 1e9, run: () => screen.markSeeded() });
    for (const probe of options.probes ?? []) steps.push({ t: probe.t, order: 2e9, run: () => probe.probe(screen) });
    steps.sort((a, b) => a.t - b.t || a.order - b.order);
    for (const step of steps) {
      const wait = step.t - at();
      if (wait > 0) await vi.advanceTimersByTimeAsync(wait);
      await step.run();
    }
    await vi.advanceTimersByTimeAsync(options.tailMs ?? 7_000);
    return run;
  } finally {
    attachment.detach();
    live.stop();
    close();
    vi.useRealTimers();
  }
}

/** Every text a card was sent, in order. */
export function texts(card: CardLog): string[] {
  return card.events.map(item => item.event.text).filter((text): text is string => text !== undefined);
}
