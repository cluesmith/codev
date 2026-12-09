/**
 * The live card's tracker (Spec 2136, R6.1, R6.4, R6.8, R6.9) over hand-built screens: the rate of
 * events, the swap's prefix rule and its order on every stream, `not-recorded` 5 s after the turn's
 * end, a new card after a tool call, the open cards sent again on (re)connect, and no mark and no
 * mirror read with the setting off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { AgentStateStore } from '../../../agent-state/store.js';
import { createConversationCounters, type ConversationCounters } from '../../counters.js';
import type { ConversationViewSettingStore } from '../../setting.js';
import { LIVE_NOT_RECORDED_MS, LiveCards, type LiveEvent, type LiveSink } from '../tracker.js';
import { assistantText, BASE_TIME, claudeAgent, report, settingStore, userText } from './harness.js';
import { COLS, ROWS, draw, scroll, turnScreen } from './screens.js';

const PARAGRAPH = [
  '⏺ The sea covers most of the planet and holds most of its',
  '  water. Its surface moves with tides, currents and waves.',
];

let setting: ConversationViewSettingStore;
let closeSetting: () => void;
let store: AgentStateStore;
let counters: ConversationCounters;
let screen: SessionScreen;
let live: LiveCards;

function start(options: { extraction?: boolean; settingValue?: 'on' | 'off' } = {}): void {
  ({ setting, close: closeSetting } = settingStore(options.settingValue ?? 'on'));
  store = new AgentStateStore(() => Date.now());
  counters = createConversationCounters();
  screen = new SessionScreen(COLS, ROWS);
  let ids = 0;
  live = new LiveCards({
    setting,
    store,
    agents: { findByStateKey: () => claudeAgent() },
    screenOf: () => screen,
    counters,
    log: () => {},
    extraction: options.extraction ?? true,
    newId: () => `card-${++ids}`,
  });
}

interface Page {
  events: Array<{ t: number; event: LiveEvent }>;
  sink: LiveSink;
}

function page(): Page {
  const events: Page['events'] = [];
  return { events, sink: event => events.push({ t: Date.now() - BASE_TIME, event }) };
}

function lives(p: Page): ConversationLiveEvent[] {
  return p.events.map(item => item.event).filter((event): event is ConversationLiveEvent => event.type === 'live');
}

async function wait(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** The turn starts with Claude Code thinking: the prompt and the spinner on screen. */
async function startTurn(): Promise<void> {
  draw(screen, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)']));
  await wait(5);
  report(store, 'turn-started');
  await wait(5);
}

beforeEach(() => {
  vi.useFakeTimers({ now: BASE_TIME });
});

afterEach(() => {
  live?.stop();
  closeSetting?.();
  vi.useRealTimers();
});

describe('the live card\'s events', () => {
  it('at the turn\'s start, the fallback: thinking, the token count, the elapsed time', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    await wait(600);
    const first = lives(p)[0];
    expect(first).toMatchObject({ mode: 'fallback', activity: 'thinking', tokens: 20 });
    expect(first.text).toBeUndefined();
  });

  it('the fallback is sent at least every second, and never more than twice a second', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    await wait(5_000);
    const times = p.events.map(item => item.t);
    expect(times.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < times.length; i += 1) expect(times[i] - times[i - 1]).toBeLessThanOrEqual(1_000);
    for (let i = 2; i < times.length; i += 1) expect(times[i] - times[i - 2]).toBeGreaterThanOrEqual(1_000);
  });

  it('a card with text is sent when its text changes, at most twice a second, and not while it stays the same', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen([PARAGRAPH[0]]));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-1', mode: 'text', text: PARAGRAPH[0].slice(2) });
    // Unchanged for five seconds: nothing more.
    const before = p.events.length;
    await wait(5_000);
    expect(p.events.length).toBe(before);
    // A row every 300 ms: one event per reading, readings 500 ms apart.
    const rows = [...PARAGRAPH];
    for (let i = 0; i < 8; i += 1) {
      rows.push(`  row ${i} of the reply, which goes on.`);
      draw(screen, turnScreen(rows));
      await wait(300);
    }
    const growing = p.events.slice(before);
    expect(growing.length).toBeGreaterThan(3);
    for (let i = 1; i < growing.length; i += 1) expect(growing[i].t - growing[i - 1].t).toBeGreaterThanOrEqual(500);
  });

  it('a reading inside a frame (the cursor hidden) is not used', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen([...PARAGRAPH, '  MIDFRAME']), { hidden: true });
    await wait(2_000);
    for (const event of lives(p)) expect(event.text ?? '').not.toContain('MIDFRAME');
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)?.text).toBe(`${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}`);
  });

  it('the mark follows the turn\'s prompt as the screen scrolls', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    // Output scrolls the screen by five rows; Claude Code redraws the turn where it now stands.
    scroll(screen, 5);
    draw(screen, turnScreen([...PARAGRAPH, '', '  A second paragraph.']).slice(5));
    await wait(600);
    expect(lives(p).at(-1)?.text).toBe(`${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}\n\nA second paragraph.`);
  });
});

describe('the swap', () => {
  async function cardWithText(): Promise<Page> {
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('text');
    return p;
  }

  it('a recorded text that does not start with the card\'s text does not end it', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachment.recorded([assistantText('Something else entirely.')]);
    await wait(10);
    expect(p.events.some(item => item.event.type === 'live-end')).toBe(false);
  });

  it('a recorded text that starts with the card\'s first 200 normalised characters ends it, after that entry', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    // The record holds markdown; the screen shows what Claude Code drew from it.
    attachment.recorded([assistantText('The **sea** covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves. And more after.')]);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('every stream is sent the end only once it has sent the entry that replaces the card', async () => {
    start();
    const a = page();
    const b = page();
    const attachA = live.attach(claudeAgent(), a.sink);
    const attachB = live.attach(claudeAgent(), b.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const entry = assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.');
    attachA.recorded([entry]);
    expect(a.events.at(-1)?.event.type).toBe('live-end');
    expect(b.events.some(item => item.event.type === 'live-end')).toBe(false);
    attachB.recorded([assistantText('an unrelated entry')]);
    expect(b.events.some(item => item.event.type === 'live-end')).toBe(false);
    attachB.recorded([entry]);
    expect(b.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a card showing the fallback gives way to any text of the turn', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('fallback');
    attachment.recorded([assistantText('Done.')]);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a reply recorded before any reading found it never becomes a card', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    await wait(600);
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')]);
    draw(screen, turnScreen(PARAGRAPH));
    await wait(3_000);
    expect(lives(p).every(event => event.mode === 'fallback')).toBe(true);
  });

  it('not-recorded 5 s after the turn ends with no matching reply', async () => {
    start();
    const p = await cardWithText();
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS - 100);
    expect(p.events.some(item => item.event.type === 'live-end')).toBe(false);
    await wait(200);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded' });
  });

  it('an interrupt in the record ends the turn: not-recorded 5 s later', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachment.recorded([userText('[Request interrupted by user]')]);
    await wait(LIVE_NOT_RECORDED_MS + 100);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded' });
  });

  it('a reply recorded within the 5 s still swaps', async () => {
    start();
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(3_000);
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')]);
    await wait(LIVE_NOT_RECORDED_MS);
    expect(p.events.filter(item => item.event.type === 'live-end').map(item => item.event)).toEqual([
      { type: 'live-end', id: 'card-1', reason: 'recorded' },
    ]);
  });
});

describe('cards of a turn', () => {
  it('a new reply after a tool call starts a new card; the first stops changing', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(['⏺ I will read the file first.']));
    await wait(600);
    draw(screen, turnScreen(['⏺ I will read the file first.', '', '⏺ Read(src/sea.ts)', '  ⎿  Read 12 lines']));
    await wait(600);
    draw(screen, turnScreen(['⏺ I will read the file first.', '', '⏺ Read(src/sea.ts)', '  ⎿  Read 12 lines', '', '⏺ The file defines the sea.']));
    await wait(600);
    draw(screen, turnScreen(['⏺ I will read the file first.', '', '⏺ Read(src/sea.ts)', '  ⎿  Read 12 lines', '', '⏺ The file defines the sea.', '  It also defines the tide.']));
    await wait(600);
    const byCard = new Map<string, string[]>();
    for (const event of lives(p)) byCard.set(event.id, [...(byCard.get(event.id) ?? []), event.text ?? '']);
    expect(byCard.get('card-1')?.at(-1)).toBe('I will read the file first.');
    expect(byCard.get('card-2')?.at(-1)).toBe('The file defines the sea.\nIt also defines the tide.');
    // No tool row ever joins a card.
    for (const event of lives(p)) expect(event.text ?? '').not.toMatch(/Read\(|⎿|12 lines/);
  });

  it('a tool label drawn with its bullet off ends the reply above it', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(['⏺ I will run it.', '', '  Bash(echo hello)', '  ⎿  Running…']));
    await wait(600);
    draw(screen, turnScreen(['⏺ I will run it.', '', '  Read 1 file (ctrl+o to expand)']));
    await wait(600);
    for (const event of lives(p)) if (event.mode === 'text') expect(event.text).toBe('I will run it.');
  });

  it('a stream that (re)connects is sent every open card whole, at once', async () => {
    start();
    const a = page();
    live.attach(claudeAgent(), a.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const b = page();
    const attachB = live.attach(claudeAgent(), b.sink);
    expect(b.events.map(item => item.event)).toEqual([lives(a).at(-1)]);
    attachB.detach();
    const c = page();
    live.attach(claudeAgent(), c.sink);
    expect(c.events.map(item => item.event)).toEqual([lives(a).at(-1)]);
  });

  it('no stream open: the mark is set, but the mirror is not read again until one opens', async () => {
    start();
    await startTurn();
    await wait(50);
    expect(counters.mirrorReads).toBe(1);
    await wait(3_000);
    expect(counters.mirrorReads).toBe(1);
    draw(screen, turnScreen(PARAGRAPH));
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await wait(600);
    // A page opened mid-turn still anchors on the mark set at the turn's start.
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: `${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}` });
  });

  it('while the agent waits for an answer (needs-input), no reading', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    await wait(600);
    report(store, 'needs-input');
    const reads = counters.mirrorReads;
    await wait(3_000);
    expect(counters.mirrorReads).toBe(reads);
    report(store, 'tool-activity');
    await wait(600);
    expect(counters.mirrorReads).toBeGreaterThan(reads);
  });
});

describe('with the setting off', () => {
  it('no mark is set and the mirror is never read', async () => {
    start({ settingValue: 'off' });
    const p = page();
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(3_000);
    report(store, 'turn-ended');
    await wait(6_000);
    expect(counters.mirrorReads).toBe(0);
    expect(live.size).toBe(0);
    expect(p.events).toEqual([]);
  });

  it('turned off mid-turn: the mark goes, reading stops, nothing more is sent', async () => {
    start();
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    setting.set('off');
    const reads = counters.mirrorReads;
    const sent = p.events.length;
    await wait(3_000);
    expect(counters.mirrorReads).toBe(reads);
    expect(p.events.length).toBe(sent);
    expect(live.size).toBe(0);
  });

  it('extraction off: no mark, the fallback only', async () => {
    start({ extraction: false });
    const p = page();
    live.attach(claudeAgent(), p.sink);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(2_000);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
  });
});
