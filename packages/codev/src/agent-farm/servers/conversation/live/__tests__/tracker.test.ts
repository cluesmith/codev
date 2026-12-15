/**
 * The live card's tracker (Spec 2136, R6.1, R6.4, R6.8, R6.9) over hand-built screens: the rate of
 * events, the swap's prefix rule and its order on every stream, `not-recorded` 5 s after the turn's
 * end, a new card after a tool call, the open cards sent again on (re)connect, and no mark and no
 * mirror read with the setting off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { SessionScreen } from '../../../../../terminal/session-screen.js';
import { AGENT_LIFECYCLE_EVENT, AgentStateStore } from '../../../agent-state/store.js';
import { createConversationCounters, type ConversationCounters } from '../../counters.js';
import type { ConversationViewSettingStore } from '../../setting.js';
import { FALLBACK_GRACE_MS, LIVE_NOT_RECORDED_MS, LiveCards, type LiveAttachment, type LiveEvent, type LiveSink } from '../tracker.js';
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

function start(options: {
  extraction?: boolean;
  settingValue?: 'on' | 'off';
  logs?: string[];
  interrupted?: (terminalId: string, at: number) => void;
} = {}): void {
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
    log: (level, message) => options.logs?.push(`${level} ${message}`),
    extraction: options.extraction ?? true,
    newId: () => `card-${++ids}`,
    interrupted: options.interrupted,
  });
}

/** A page whose stream throws when sent an event matching `when`; the events it took are kept. */
function throwingPage(when: (event: LiveEvent) => boolean): Page {
  const p = page();
  const take = p.sink;
  p.sink = event => {
    if (when(event)) throw new Error('the page went away');
    take(event);
  };
  return p;
}

interface Page {
  events: Array<{ t: number; event: LiveEvent }>;
  sink: LiveSink;
}

function page(): Page {
  const events: Page['events'] = [];
  return { events, sink: event => events.push({ t: Date.now() - BASE_TIME, event }) };
}

/** The cards a page holds open after its events: each opens at its first `live`, and its `live-end` ends it. */
function openCards(p: Page, upTo = p.events.length): string[] {
  const open = new Set<string>();
  for (const { event } of p.events.slice(0, upTo)) {
    if (event.type === 'live') open.add(event.id);
    else open.delete(event.id);
  }
  return [...open];
}

/** The most cards a page held open at once. */
function mostOpen(p: Page): number {
  return Math.max(0, ...p.events.map((_, i) => openCards(p, i + 1).length));
}

function lives(p: Page): ConversationLiveEvent[] {
  return p.events.map(item => item.event).filter((event): event is ConversationLiveEvent => event.type === 'live');
}

/** A page's stream opens and has sent its window. */
function open(p: Page): LiveAttachment {
  const attachment = live.attach(claudeAgent(), p.sink);
  attachment.ready();
  return attachment;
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
    open(p);
    await startTurn();
    await wait(600);
    const first = lives(p)[0];
    expect(first).toMatchObject({ mode: 'fallback', activity: 'thinking', tokens: 20 });
    expect(first.text).toBeUndefined();
  });

  it('the fallback is sent at least every second, and never more than twice a second', async () => {
    start();
    const p = page();
    open(p);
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
    open(p);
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
    open(p);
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
    open(p);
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
    open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('text');
    return p;
  }

  it('a recorded text that does not start with the card\'s text does not end it', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachment.recorded([assistantText('Something else entirely.')], false);
    await wait(10);
    expect(p.events.some(item => item.event.type === 'live-end')).toBe(false);
  });

  it('a recorded text that starts with the card\'s first 200 normalised characters ends it, after that entry', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    // The record holds markdown; the screen shows what Claude Code drew from it.
    attachment.recorded([assistantText('The **sea** covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves. And more after.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a prompt reported while the turn is under way (a line queued mid-reply) keeps the turn: the card still takes its reply', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('text');
    // Claude Code 2.1.341 reports UserPromptSubmit for a line typed while it replies.
    report(store, 'turn-started');
    await wait(600);
    expect(p.events.some(item => item.event.type === 'live-end')).toBe(false);
    expect(new Set(lives(p).map(event => event.id))).toEqual(new Set(['card-1']));
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    // Once the turn has ended, the next prompt starts a new turn.
    report(store, 'turn-ended');
    await wait(10);
    draw(screen, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)'], 'and now the shore'));
    report(store, 'turn-started');
    await wait(600);
    expect(lives(p).at(-1)?.id).toBe('card-2');
  });

  it('every stream is sent the end only once it has sent the entry that replaces the card', async () => {
    start();
    const a = page();
    const b = page();
    const attachA = open(a);
    const attachB = open(b);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const entry = assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.');
    attachA.recorded([entry], false);
    expect(a.events.at(-1)?.event.type).toBe('live-end');
    expect(b.events.some(item => item.event.type === 'live-end')).toBe(false);
    attachB.recorded([assistantText('an unrelated entry')], false);
    expect(b.events.some(item => item.event.type === 'live-end')).toBe(false);
    attachB.recorded([entry], false);
    expect(b.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a card showing the fallback gives way to any text of the turn', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('fallback');
    attachment.recorded([assistantText('Done.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a reply recorded before any reading found it never becomes a card', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    await wait(600);
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], false);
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
    // Nothing read: the card stays after nothing of Tower's (the page keeps it where it is).
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: null });
  });

  it('an interrupt in the record ends the turn: not-recorded 5 s later', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const interrupt = userText('[Request interrupted by user]');
    attachment.recorded([interrupt], false);
    await wait(LIVE_NOT_RECORDED_MS + 100);
    // The card stays after the newest entry read when it froze.
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: interrupt.uuid });
  });

  it('an interrupt in the record of this turn tells the interrupt watch once, with its record time (Spec 2141 R7.5)', async () => {
    const interrupted = vi.fn();
    start({ interrupted });
    const p = page();
    const attachment = open(p);
    await wait(1_000);
    const earlier = userText('[Request interrupted by user]', Date.now() - 500);
    await startTurn();
    // An earlier turn's interrupt, and a prompt, are not this turn's.
    attachment.recorded([earlier, userText('a prompt')], false);
    expect(interrupted).not.toHaveBeenCalled();
    const at = Date.now();
    const interrupt = userText('[Request interrupted by user for tool use]', at);
    attachment.recorded([interrupt], false);
    attachment.recorded([interrupt], false);
    expect(interrupted.mock.calls).toEqual([['t-live', at]]);
  });

  it('a card never recorded stays before what was recorded after its turn ended: a prompt in the 5 s, a late entry of the turn read then', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const earlier = assistantText('An earlier reply.');
    attachment.recorded([earlier], false);
    await wait(100);
    report(store, 'turn-ended');
    const endedAt = Date.now();
    await wait(1_000);
    // Read after the end: an entry the turn recorded before it ended, then the person's next prompt.
    const late = userText('A tool result written just before the turn ended.', endedAt - 50);
    const next = userText('The next prompt, typed at once.');
    attachment.recorded([late, next], false);
    await wait(LIVE_NOT_RECORDED_MS);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: late.uuid });
  });

  it('a reply recorded within the 5 s still swaps', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(3_000);
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], false);
    await wait(LIVE_NOT_RECORDED_MS);
    expect(p.events.filter(item => item.event.type === 'live-end').map(item => item.event)).toEqual([
      { type: 'live-end', id: 'card-1', reason: 'recorded' },
    ]);
  });

  it('a card never recorded is sent again, frozen, to a stream that joins later, even once every stream has left', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const earlier = assistantText('An earlier reply.');
    attachment.recorded([earlier], false);
    // The page goes away; the turn ends and the card's 5 s run out while no stream is open: undecided.
    attachment.detach();
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    const last = lives(p).at(-1)!;
    // The page comes back (or another opens): its window, the whole record, holds no reply, so the card
    // was never recorded. The card, then its end, before anything else.
    const back = page();
    const attachBack = live.attach(claudeAgent(), back.sink);
    attachBack.recorded([earlier], true, false);
    attachBack.ready();
    expect(back.events.map(item => item.event)).toEqual([
      last,
      { type: 'live-end', id: 'card-1', reason: 'not-recorded', after: earlier.uuid },
    ]);
    // And again for the next.
    const another = page();
    open(another);
    expect(another.events.map(item => item.event)).toEqual(back.events.map(item => item.event));
  });

  it('a card that only ever showed the fallback ends for the streams open, and is never sent to one that joins', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('fallback');
    // The turn's work was tools only: everything is recorded, no text, and the turn ends.
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: null });
    attachment.detach();
    const back = page();
    open(back);
    expect(back.events.filter(item => item.event.id === 'card-1')).toEqual([]);
  });

  it('a new session forgets the frozen cards', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    attachment.detach();
    report(store, 'session-started', 'another-session');
    const next = page();
    open(next);
    expect(next.events).toEqual([]);
  });

  it('a report from another session forgets them too, though its start was never reported', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    attachment.detach();
    // The new session's first report is a tool's activity: no session-started, no turn-started.
    report(store, 'tool-activity', 'another-session');
    const next = page();
    open(next);
    expect(next.events.filter(item => item.event.id === 'card-1')).toEqual([]);
  });
});

/** A tool call's label as Claude Code 2.1.347 draws it: the bullet grey, the tool's name bold (issue #2340's capture). */
const toolLabel = (name: string, input = ''): string => `\x1b[38;5;246m⏺\x1b[39m \x1b[1m${name}\x1b[22m${input}`;
/** The same row in the frame its bullet is blinked off. */
const toolLabelOff = (name: string, input = ''): string => `  \x1b[1m${name}\x1b[22m${input}`;

describe('a tool call\'s line is never a reply, whatever the tool\'s name (issue #2340)', () => {
  const SEARCHES = [
    'how deep is the Atlantic Ocean on average',
    'who invented the Fresnel lens for lighthouses',
    'how long is the river Danube from source to sea',
    'which lighthouse is the tallest in the world',
    'how fast does sound travel in sea water',
  ];

  it('five web searches in one turn: one card throughout, the fallback, which the reply replaces', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    const drawn: string[] = [];
    for (const query of SEARCHES) {
      draw(screen, turnScreen([...drawn, toolLabelOff('Web Search', `("${query}")`)]));
      await wait(600);
      draw(screen, turnScreen([...drawn, toolLabel('Web Search', `("${query}")`)]));
      await wait(600);
      drawn.push(toolLabel('Web Search', `("${query}")`), '  ⎿  Did 1 search in 4s', '');
    }
    expect(new Set(lives(p).map(event => event.id))).toEqual(new Set(['card-1']));
    expect(lives(p).every(event => event.mode === 'fallback' && event.text === undefined)).toBe(true);
    attachment.recorded([assistantText('The searches are done.')], false);
    await wait(100);
    expect(p.events.map(item => item.event).filter(event => event.type === 'live-end')).toMatchObject([{ id: 'card-1', reason: 'recorded' }]);
  });

  it('a label that is a bold name and nothing else (`Stop Task`) starts no card, with or without its result under it', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen([toolLabel('Stop Task')]));
    await wait(600);
    draw(screen, turnScreen([toolLabel('Stop Task'), '  ⎿  sh slow20.sh · stopped']));
    await wait(600);
    expect(lives(p).every(event => event.mode === 'fallback')).toBe(true);
  });

  it('a reply that opens with a bold heading gets its card once its text follows; one that opens with bold words, at once', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ \x1b[1mSummary\x1b[22m']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'fallback' });
    draw(screen, turnScreen(['⏺ \x1b[1mSummary\x1b[22m', '', '  The lamp is lit.']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-1', mode: 'text', text: 'Summary\n\nThe lamp is lit.' });
    draw(screen, turnScreen(['⏺ \x1b[1mSummary\x1b[22m', '', '  The lamp is lit.', '', '⏺ \x1b[1mNote\x1b[22m (a short one): the sea is calm.']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-2', mode: 'text', text: 'Note (a short one): the sea is calm.' });
  });

  it('a label under a reply, its bullet blinked off, is no part of the reply', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ I will look that up.', '', toolLabelOff('Web Search', '("how deep is the sea")')]));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: 'I will look that up.' });
    draw(screen, turnScreen(['⏺ I will look that up.', '', toolLabelOff('Stop Task')]));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: 'I will look that up.' });
  });
});

describe('one card being written at a time (issue #2340)', () => {
  const THINKING = '✻ Pondering… (1s · ↓ 20 tokens · thinking)';

  it('a compaction while the ended turn\'s card waits for its reply still ends that card (the reproduced sequence)', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    await wait(600);
    expect(openCards(p)).toEqual(['card-1']);
    report(store, 'turn-ended');
    await wait(1_000);
    // `/compact`, typed while the turn ran, goes in at its end: Claude Code starts the same session again.
    report(store, 'session-started');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    expect(p.events.filter(item => item.event.type === 'live-end').map(item => item.event))
      .toEqual([{ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: null }]);
    // The next prompt's card is the only one the page holds.
    draw(screen, turnScreen([THINKING], 'and now the shore'));
    report(store, 'turn-started');
    await wait(1_000);
    expect(openCards(p)).toEqual(['card-2']);
    expect(mostOpen(p)).toBe(1);
  });

  it('a compaction mid-turn ends the card before the turn goes on with a card of its own', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    report(store, 'tool-activity');
    await wait(3_000);
    // Claude Code compacts the context, then the turn goes on: no turn start is reported.
    report(store, 'session-started');
    await wait(2_000);
    report(store, 'tool-activity');
    await wait(1_000);
    expect(openCards(p)).toEqual(['card-2']);
    expect(mostOpen(p)).toBe(1);
  });

  it('a new turn\'s card ends the last turn\'s fallback at once, not when its 5 s run out', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    await wait(600);
    report(store, 'turn-ended');
    await wait(1_000);
    draw(screen, turnScreen([THINKING], 'and now the shore'));
    report(store, 'turn-started');
    await wait(600);
    expect(openCards(p)).toEqual(['card-2']);
    expect(mostOpen(p)).toBe(1);
  });

  it('a card with text from the last turn still waits for its reply', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(1_000);
    draw(screen, turnScreen([THINKING], 'and now the shore'));
    report(store, 'turn-started');
    await wait(600);
    expect(openCards(p)).toEqual(['card-1', 'card-2']);
    attachment.recorded([assistantText(PARAGRAPH.map(row => row.slice(2)).join(' '), Date.now() - 2_000)], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a new session ends every card a page holds, and sends each end it still owed', async () => {
    start();
    const first = page();
    const second = page();
    const firstAttachment = open(first);
    open(second);
    await startTurn();
    draw(screen, turnScreen(['⏺ The sea is calm.']));
    await wait(600);
    // The first stream has sent the reply's entry; the second has not yet, so its end waits.
    firstAttachment.recorded([assistantText('The sea is calm.')], false);
    expect(openCards(first)).toEqual([]);
    expect(openCards(second)).toEqual(['card-1']);
    await wait(FALLBACK_GRACE_MS + 600);
    expect(openCards(first)).toEqual(['card-2']);
    // The agent's next report is from another session.
    report(store, 'tool-activity', 'another-session');
    expect(openCards(first)).toEqual([]);
    expect(openCards(second)).toEqual([]);
  });

  it('a reply drawn again on another row after its swap is not taken by the next card', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ ok']));
    await wait(600);
    attachment.recorded([assistantText('ok')], false);
    await wait(FALLBACK_GRACE_MS + 600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-2', mode: 'fallback' });
    // A line typed while a command runs: Claude Code draws the turn again, two rows lower.
    draw(screen, ['', '', ...turnScreen(['⏺ ok', '', '⏺ Bash(sh slow20.sh)', '  ⎿  Running…'])]);
    await wait(1_200);
    expect(lives(p).filter(event => event.id === 'card-2').map(event => event.mode)).not.toContain('text');
    expect(lives(p).filter(event => event.id !== 'card-1').map(event => event.text)).not.toContain('ok');
  });

  it('a later reply that begins with a short earlier one still gets its card', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ ok']));
    await wait(600);
    attachment.recorded([assistantText('ok')], false);
    await wait(FALLBACK_GRACE_MS + 600);
    draw(screen, turnScreen(['⏺ ok', '', '⏺ ok, here is the plan.']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-2', mode: 'text', text: 'ok, here is the plan.' });
  });
});

describe('cards of a turn', () => {
  it('a new reply after a tool call starts a new card; the first stops changing', async () => {
    start();
    const p = page();
    open(p);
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
    open(p);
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
    open(a);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const b = page();
    const attachB = open(b);
    expect(b.events.map(item => item.event)).toEqual([lives(a).at(-1)]);
    attachB.detach();
    const c = page();
    open(c);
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
    open(p);
    await wait(600);
    // A page opened mid-turn still anchors on the mark set at the turn's start.
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: `${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}` });
  });

  it('while the agent waits for an answer (needs-input), no reading', async () => {
    start();
    const p = page();
    open(p);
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
    open(p);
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
    open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(2_000);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
  });
});

describe('reading the mirror (R6.1)', () => {
  it('one reading per agent at most every 500 ms: the mark, a page opening during it, readings inside a frame', async () => {
    start();
    const reads: number[] = [];
    const read = screen.read.bind(screen);
    vi.spyOn(screen, 'read').mockImplementation(() => {
      reads.push(Date.now());
      return read();
    });
    // The turn starts while a frame is being drawn: the mark waits for a whole one.
    draw(screen, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)']), { hidden: true });
    report(store, 'turn-started');
    const p = page();
    await wait(10);
    open(p);
    await wait(1_000);
    draw(screen, turnScreen(['✻ Pondering… (2s · ↓ 40 tokens · thinking)']));
    await wait(1_000);
    draw(screen, turnScreen(PARAGRAPH), { hidden: true });
    await wait(1_000);
    draw(screen, turnScreen(PARAGRAPH));
    await wait(2_000);
    expect(reads.length).toBe(counters.mirrorReads);
    expect(reads.length).toBeGreaterThanOrEqual(9);
    for (let i = 1; i < reads.length; i += 1) expect(reads[i] - reads[i - 1]).toBeGreaterThanOrEqual(500);
    // The mark was set from a whole frame, and the reply became a card.
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: `${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}` });
  });

  it('the mark is tried a few times, then the turn shows the fallback', async () => {
    start();
    const p = page();
    open(p);
    draw(screen, ['$ no input box here']);
    report(store, 'turn-started');
    await wait(3_000);
    const reads = counters.mirrorReads;
    draw(screen, turnScreen(PARAGRAPH));
    await wait(2_000);
    expect(counters.mirrorReads).toBeGreaterThan(reads);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
  });
});

describe('an unfamiliar tool\'s label (R6.7)', () => {
  const LABELS = [
    'my_lookup_tool(query: "XTOOLINPUT")',
    'lookup.v2(query: "XTOOLINPUT")',
    'claude-in-chrome - navigate (MCP)(url: "XTOOLINPUT")',
  ];
  for (const label of LABELS) {
    for (const [state, bullet] of [['on', '⏺'], ['off', ' ']] as const) {
      it(`${label.split('(')[0]}, its bullet ${state}: never shown as the reply's text`, async () => {
        start();
        const p = page();
        open(p);
        await startTurn();
        draw(screen, turnScreen(['⏺ I will look it up.', '', `${bullet} ${label}`, '  XTOOLINPUT goes on here', '  ⎿  XTOOLOUTPUT']));
        await wait(600);
        draw(screen, turnScreen(['⏺ I will look it up.', '', `${bullet} ${label}`, '  XTOOLINPUT goes on here', '  ⎿  XTOOLOUTPUT', '', '⏺ Found it.']));
        await wait(600);
        expect(JSON.stringify(p.events)).not.toMatch(/XTOOL/);
        const texts = new Map(lives(p).filter(event => event.mode === 'text').map(event => [event.id, event.text]));
        expect([...texts.values()]).toEqual(['I will look it up.', 'Found it.']);
      });
    }
  }

  it('alone after the prompt, its bullet on: the fallback, never its input', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ my_lookup_tool(query: "XTOOLINPUT")', '  ⎿  XTOOLOUTPUT']));
    await wait(1_200);
    expect(JSON.stringify(p.events)).not.toMatch(/XTOOL/);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
  });
});

describe('after a swap', () => {
  it('the fallback returns only after 2 s with no new reply', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachment.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    await wait(1_500);
    expect(lives(p).some(event => event.id !== 'card-1')).toBe(false);
    await wait(1_000);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-2', mode: 'fallback' });
  });

  it('a stream\'s new window sends every end still waiting for it', async () => {
    start();
    const a = page();
    const b = page();
    const attachA = open(a);
    const attachB = open(b);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachA.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], false);
    expect(b.events.some(item => item.event.type === 'live-end')).toBe(false);
    // B's record was replaced (`reset`): its new window ends the cards whose entries it may never send.
    attachB.recorded([assistantText('a later reply')], true);
    expect(b.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });
});

describe('a stream that opens', () => {
  it('is sent nothing until its window is out; a card that window replaced is never sent', async () => {
    start();
    const a = page();
    const attachA = open(a);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    attachA.detach();
    const b = page();
    const attachB = live.attach(claudeAgent(), b.sink);
    expect(b.events).toEqual([]);
    attachB.recorded([assistantText('The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.')], true);
    attachB.ready();
    await wait(1_000);
    expect(b.events.some(item => item.event.id === 'card-1')).toBe(false);
  });
});

// Only a stream reads the record for the swap. A card whose 5 s ran out with no page open was read
// against nothing, so Tower says nothing then: the next stream's first entries settle it (R6.9).
describe('a card whose 5 s run out with no page open', () => {
  const SEA = 'The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.';

  /** A page shows the card, then leaves mid-turn; the turn ends; its 5 s run out with no page open. */
  async function leftMidTurn(recordWhileAway: boolean): Promise<{ earlier: ReturnType<typeof userText>; reply: ReturnType<typeof assistantText> | null }> {
    start();
    const earlier = userText('An earlier prompt', Date.now() - 60_000);
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-1', mode: 'text' });
    attachment.detach();
    const reply = recordWhileAway ? assistantText(SEA) : null;
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    return { earlier, reply };
  }

  /** A stream joins: `first` its first entries (or none), then ready. */
  function join(first: { entries: Parameters<LiveAttachment['recorded']>[0]; window: boolean; hasEarlier: boolean } | null): Page {
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    if (first !== null) attachment.recorded(first.entries, first.window, first.hasEarlier);
    attachment.ready();
    return p;
  }

  const ofCard = (p: Page) => p.events.map(item => item.event).filter(event => event.id === 'card-1');

  it('its reply recorded while away: the next page gets the reply and never the card, nor does any page after it', async () => {
    const { earlier, reply } = await leftMidTurn(true);
    const back = join({ entries: [earlier, reply!], window: true, hasEarlier: true });
    await wait(1_000);
    expect(ofCard(back)).toEqual([]);
    const later = join(null);
    await wait(1_000);
    expect(ofCard(later)).toEqual([]);
  });

  it('never recorded: the next page whose window reaches back to the card is sent it frozen, and so is every page after it', async () => {
    const { earlier } = await leftMidTurn(false);
    const back = join({ entries: [earlier], window: true, hasEarlier: true });
    const end = { type: 'live-end', id: 'card-1', reason: 'not-recorded', after: earlier.uuid };
    expect(ofCard(back).map(event => event.type)).toEqual(['live', 'live-end']);
    expect(ofCard(back).at(-1)).toEqual(end);
    const later = join(null);
    expect(ofCard(later).at(-1)).toEqual(end);
  });

  it('a window with nothing earlier reaches back to it, as does a resume with nothing new since its cursor', async () => {
    const { earlier } = await leftMidTurn(false);
    const whole = join({ entries: [earlier], window: true, hasEarlier: false });
    expect(ofCard(whole).at(-1)).toMatchObject({ type: 'live-end', reason: 'not-recorded' });

    const { reply: none } = await leftMidTurn(false);
    expect(none).toBeNull();
    const resumed = join({ entries: [], window: false, hasEarlier: false });
    expect(ofCard(resumed).at(-1)).toMatchObject({ type: 'live-end', reason: 'not-recorded' });
  });

  it('a window that starts after the card cannot settle it: it goes, sent to no page', async () => {
    await leftMidTurn(false);
    const back = join({ entries: [assistantText('A much later reply.')], window: true, hasEarlier: true });
    await wait(1_000);
    expect(ofCard(back)).toEqual([]);
    expect(ofCard(join(null))).toEqual([]);
  });

  it('a stream with no record to read cannot settle it either', async () => {
    await leftMidTurn(false);
    expect(ofCard(join(null))).toEqual([]);
    expect(ofCard(join({ entries: [], window: true, hasEarlier: false }))).toEqual([]);
  });

  it('a page open when the 5 s run out still freezes the card then', async () => {
    start();
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    expect(p.events.at(-1)?.event).toMatchObject({ type: 'live-end', id: 'card-1', reason: 'not-recorded' });
  });

  it('waits no longer than its session, and no card starts while no page is open', async () => {
    await leftMidTurn(false);
    // The next turn runs with no page open: nothing reads the screen, so it makes no card.
    draw(screen, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)'], 'and now the shore'));
    report(store, 'turn-started');
    await wait(600);
    draw(screen, turnScreen(PARAGRAPH, 'and now the shore'));
    await wait(600);
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    // A new session forgets the card left undecided.
    report(store, 'session-started', 'another-session');
    const next = join({ entries: [], window: true, hasEarlier: false });
    expect(next.events.filter(item => item.event.type === 'live' || item.event.type === 'live-end')).toEqual([]);
  });
});

describe('a page whose stream throws', () => {
  const SEA = 'The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.';

  it('is logged once; every other page keeps its text, and so does the next event to that page', async () => {
    const logs: string[] = [];
    start({ logs });
    const bad = throwingPage(event => event.type === 'live' && event.mode === 'text' && !event.text?.includes('second'));
    const good = page();
    open(bad);
    open(good);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    draw(screen, turnScreen([...PARAGRAPH, '', '  A second paragraph.']));
    await wait(600);
    expect(logs).toEqual(['ERROR conversation: sending the live card to a page failed: Error']);
    expect(logs.join('\n')).not.toMatch(/sea/);
    expect(lives(good).at(-1)?.text).toContain('A second paragraph.');
    expect(lives(bad).at(-1)?.text).toContain('A second paragraph.');
  });

  it('on the swap\'s end: logged, and the others are still sent it', async () => {
    const logs: string[] = [];
    start({ logs });
    const bad = throwingPage(event => event.type === 'live-end');
    const good = page();
    const attachBad = open(bad);
    const attachGood = open(good);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const entry = assistantText(SEA);
    expect(() => attachBad.recorded([entry], false)).not.toThrow();
    expect(logs).toEqual([expect.stringMatching(/^ERROR conversation: sending the live card to a page failed/)]);
    attachGood.recorded([entry], false);
    expect(good.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('on not-recorded, when the give-up timer fires: logged, and the others are still sent it', async () => {
    const logs: string[] = [];
    start({ logs });
    const good = page();
    open(throwingPage(event => event.type === 'live-end'));
    open(good);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    report(store, 'turn-ended');
    await wait(LIVE_NOT_RECORDED_MS + 100);
    expect(logs).toEqual([expect.stringMatching(/^ERROR conversation: sending the live card to a page failed/)]);
    expect(good.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'not-recorded', after: null });
  });

  it('when sent the open cards as it opens: logged, and the others carry on', async () => {
    const logs: string[] = [];
    start({ logs });
    const good = page();
    open(good);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    const sent = good.events.length;
    expect(() => open(throwingPage(() => true))).not.toThrow();
    expect(logs).toEqual([expect.stringMatching(/^ERROR conversation: sending the live card to a page failed/)]);
    draw(screen, turnScreen([...PARAGRAPH, '', '  More.']));
    await wait(600);
    expect(good.events.length).toBeGreaterThan(sent);
    expect(lives(good).at(-1)?.mode).toBe('text');
  });
});

describe('what a failure\'s log line says (R4.6)', () => {
  const SEA = 'The sea covers most of the planet and holds most of its water. Its surface moves with tides, currents and waves.';

  it('never the error\'s message, which may carry the reply or the screen: its class, and a plain code', async () => {
    const logs: string[] = [];
    start({ logs });
    const p = page();
    open(p);
    const carrying = page();
    carrying.sink = event => {
      throw new TypeError(`cannot write ${JSON.stringify(event)}`);
    };
    open(carrying);
    const coded = page();
    coded.sink = () => {
      throw Object.assign(new Error(`write after end: ${SEA}`), { code: 'ERR_STREAM_WRITE_AFTER_END' });
    };
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)?.text).toContain('The sea covers');
    open(coded);
    expect(logs).toEqual(['ERROR conversation: sending the live card to a page failed: TypeError']);
    // Each place logs once: a second place's line, with its code.
    const second = new LiveCards({
      setting, store, counters, extraction: true,
      agents: { findByStateKey: () => { throw Object.assign(new Error(`agent ${SEA}`), { code: 'ENOENT' }); } },
      screenOf: () => null,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    report(store, 'turn-started');
    second.stop();
    expect(logs.at(-1)).toBe('ERROR conversation: the live card\'s lifecycle listener failed: Error ENOENT');
    expect(logs.join('\n')).not.toMatch(/sea|planet|tides|cannot write/i);
  });

  it('a code that is not a plain identifier is left out', async () => {
    const logs: string[] = [];
    ({ setting, close: closeSetting } = settingStore('on'));
    store = new AgentStateStore(() => Date.now());
    counters = createConversationCounters();
    live = new LiveCards({
      setting, store, counters, extraction: true,
      agents: { findByStateKey: () => { throw Object.assign(new Error('x'), { code: 'the sea is deep' }); } },
      screenOf: () => null,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    report(store, 'turn-started');
    expect(logs).toEqual(['ERROR conversation: the live card\'s lifecycle listener failed: Error']);
  });
});

describe('a failure inside the live card', () => {
  it('in a reading: logged without screen text, and this agent\'s cards show the fallback; Tower carries on', async () => {
    const logs: string[] = [];
    ({ setting, close: closeSetting } = settingStore('on'));
    store = new AgentStateStore(() => Date.now());
    counters = createConversationCounters();
    screen = new SessionScreen(COLS, ROWS);
    let calls = 0;
    let ids = 0;
    live = new LiveCards({
      setting, store, counters, extraction: true,
      agents: { findByStateKey: () => claudeAgent() },
      screenOf: () => {
        calls += 1;
        if (calls === 3) throw new Error('the terminal table is being rebuilt');
        return screen;
      },
      log: (level, message) => logs.push(`${level} ${message}`),
      newId: () => `card-${++ids}`,
    });
    const p = page();
    open(p);
    await startTurn();
    draw(screen, turnScreen(PARAGRAPH));
    await wait(1_100);
    expect(logs).toEqual(['ERROR conversation: the live card\'s reading failed, showing the fallback for this agent: Error']);
    draw(screen, turnScreen([...PARAGRAPH, '', '  A second paragraph.']));
    await wait(2_000);
    for (const event of lives(p)) expect(event.text ?? '').not.toContain('second paragraph');
    expect(lives(p).at(-1)).toMatchObject({ more: true });
  });

  it('in the swap (an entry of an unexpected shape): logged, never thrown into the stream', async () => {
    const logs: string[] = [];
    start({ logs });
    const p = page();
    const attachment = open(p);
    await startTurn();
    const odd = { ...userText('x'), message: { role: 'user', content: null } } as unknown as Parameters<LiveAttachment['recorded']>[0][number];
    expect(() => attachment.recorded([odd], false)).not.toThrow();
    expect(logs).toEqual([expect.stringMatching(/^ERROR conversation: the live card's swap failed/)]);
  });

  it('in the lifecycle listener: logged, and the store\'s other listeners still hear the notice', async () => {
    const logs: string[] = [];
    ({ setting, close: closeSetting } = settingStore('on'));
    store = new AgentStateStore(() => Date.now());
    counters = createConversationCounters();
    live = new LiveCards({
      setting, store, counters, extraction: true,
      agents: { findByStateKey: () => { throw new Error('the launch script cannot be read'); } },
      screenOf: () => null,
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    const heard: string[] = [];
    store.on(AGENT_LIFECYCLE_EVENT, (notice: { event: string }) => heard.push(notice.event));
    report(store, 'turn-started');
    expect(heard).toEqual(['turn-started']);
    expect(logs).toEqual([expect.stringMatching(/^ERROR conversation: the live card's lifecycle listener failed/)]);
  });
});

describe('the turn\'s mark', () => {
  it('a terminal that has drawn nothing when the turn\'s start is reported (no mirror yet) is read again for the mark', async () => {
    ({ setting, close: closeSetting } = settingStore('on'));
    store = new AgentStateStore(() => Date.now());
    counters = createConversationCounters();
    screen = new SessionScreen(COLS, ROWS);
    let drawn = false;
    let ids = 0;
    live = new LiveCards({
      setting, store, counters, extraction: true,
      agents: { findByStateKey: () => claudeAgent() },
      // Tower makes a terminal's mirror on its first byte of output.
      screenOf: () => (drawn ? screen : null),
      log: () => {},
      newId: () => `card-${++ids}`,
    });
    const p = page();
    open(p);
    report(store, 'turn-started');
    await wait(5);
    // The prompt's first bytes reach Tower just after the report.
    draw(screen, turnScreen(['✻ Pondering… (1s · ↓ 20 tokens · thinking)']));
    drawn = true;
    await wait(600);
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text' });
  });

  it('waits for the turn\'s prompt when the first reading still shows the turn before', async () => {
    start();
    const p = page();
    open(p);
    // The turn before, finished: its prompt has a reply below it, so it is never marked.
    draw(screen, ['❯ an earlier prompt', '', '⏺ An earlier reply, finished.', '', '✻ Worked for 3s', '', '─'.repeat(COLS), '❯ ', '─'.repeat(COLS)]);
    report(store, 'turn-started');
    await wait(100);
    draw(screen, turnScreen(['✻ Pondering…']));
    await wait(600);
    draw(screen, turnScreen(PARAGRAPH));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: `${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}` });
    for (const event of lives(p)) expect(event.text ?? '').not.toContain('earlier');
  });
});

describe('the swap key grows with the card (R6.8)', () => {
  const LONG = [
    '⏺ I think the sea is a large body of salt water that covers',
    '  most of the planet. Its surface moves with tides, currents',
    '  and waves, and its depths hold mountains, trenches and',
    '  plains that no light reaches. Sailors have crossed it for',
    '  thousands of years, and it still surprises them.',
  ];
  const LONG_TEXT = LONG.map(row => row.slice(2)).join(' ');

  it('a short first reading: a block matching only its start does not end the card; its own reply does', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ I']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-1', mode: 'text', text: 'I' });
    draw(screen, turnScreen(LONG));
    await wait(600);
    expect(LONG_TEXT.length).toBeGreaterThan(200);
    attachment.recorded([assistantText('I will read the file first.')], false);
    expect(p.events.some(item => item.event.type === 'live-end')).toBe(false);
    attachment.recorded([assistantText(`${LONG_TEXT} More after.`)], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a reply after one that a text card took is a card, however short its first reading', async () => {
    start();
    const p = page();
    const attachment = open(p);
    await startTurn();
    draw(screen, turnScreen(['⏺ I will read the file first.']));
    await wait(600);
    attachment.recorded([assistantText('I will read the file first.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
    draw(screen, turnScreen(['⏺ I will read the file first.', '', '⏺ Read(src/sea.ts)', '  ⎿  Read 12 lines', '', '⏺ I']));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ id: 'card-2', mode: 'text', text: 'I' });
  });
});

describe('a turn whose start Tower did not see (R6.2, R6.3)', () => {
  it('the setting turned on mid-turn: the page opened then gets the fallback, never text; the next turn is read', async () => {
    start({ settingValue: 'off' });
    draw(screen, turnScreen(['✻ Pondering… (4s · ↓ 120 tokens · thinking)']));
    report(store, 'turn-started');
    await wait(2_000);
    expect(live.size).toBe(0);
    setting.set('on');
    draw(screen, turnScreen(PARAGRAPH));
    const p = page();
    open(p);
    await wait(2_000);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
    expect(JSON.stringify(p.events)).not.toMatch(/sea/);
    // The elapsed time counts from when the agent began working, not from when the page opened.
    expect(lives(p)[0].elapsedMs).toBeGreaterThanOrEqual(2_000);
    report(store, 'turn-ended');
    draw(screen, turnScreen(['✻ Pondering…'], 'the next prompt'));
    report(store, 'turn-started');
    await wait(600);
    draw(screen, turnScreen(PARAGRAPH, 'the next prompt'));
    await wait(600);
    expect(lives(p).at(-1)).toMatchObject({ mode: 'text', text: `${PARAGRAPH[0].slice(2)} ${PARAGRAPH[1].slice(2)}` });
  });

  it('Tower restarted mid-turn: the first report is a tool call; the open page gets the fallback, and its reply takes its place', async () => {
    start();
    const p = page();
    const attachment = open(p);
    draw(screen, turnScreen(PARAGRAPH));
    await wait(1_000);
    expect(p.events).toEqual([]);
    report(store, 'tool-activity');
    await wait(1_000);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
    expect(counters.mirrorReads).toBeGreaterThan(0);
    attachment.recorded([assistantText('Anything at all.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a page opened after the unseen turn recorded a reply: that reply counts, the fallback waits the grace, and only a later reply takes its place', async () => {
    start();
    report(store, 'tool-activity');
    await wait(1_000);
    const reply = assistantText('Recorded before the page opened.');
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    // The stream sends its window, holding that reply, before it is ready.
    attachment.recorded([reply], true);
    attachment.ready();
    await wait(FALLBACK_GRACE_MS - 500);
    expect(p.events).toEqual([]);
    await wait(1_000);
    expect(lives(p).length).toBeGreaterThan(0);
    for (const event of lives(p)) expect(event.mode).toBe('fallback');
    attachment.recorded([reply], false);
    expect(p.events.at(-1)?.event.type).toBe('live');
    attachment.recorded([assistantText('A later reply.')], false);
    expect(p.events.at(-1)?.event).toEqual({ type: 'live-end', id: 'card-1', reason: 'recorded' });
  });

  it('a reply recorded before the agent began working does not count for the unseen turn', async () => {
    start();
    const earlier = assistantText('From the turn before.');
    await wait(1_000);
    report(store, 'tool-activity');
    const p = page();
    const attachment = live.attach(claudeAgent(), p.sink);
    attachment.recorded([earlier], true);
    attachment.ready();
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('fallback');
  });

  it('a page opened while the agent waits for an answer: nothing until it works again', async () => {
    start();
    report(store, 'needs-input');
    const p = page();
    open(p);
    await wait(1_500);
    expect(p.events).toEqual([]);
    report(store, 'tool-activity');
    await wait(600);
    expect(lives(p).at(-1)?.mode).toBe('fallback');
  });
});
