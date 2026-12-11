/**
 * SC1.12, Tower's half (Spec 2136, R6.6): with extraction switched off
 * (`CODEV_CONVERSATION_LIVE_EXTRACTION=off`), every card is the fallback: its elapsed time advances at
 * least every second, the token count is there when the status line parses and absent when it does
 * not. And a mirror seeded mid-turn (a reconnect's replay, #1361) gives the fallback too.
 */

import { describe, expect, it } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { LIVE_EXTRACTION_ENV, liveExtractionOn } from '../tracker.js';
import { loadCapture, runCapture, substitute, texts } from './harness.js';

function liveEvents(run: Awaited<ReturnType<typeof runCapture>>): Array<{ t: number; event: ConversationLiveEvent }> {
  return run.events.filter((item): item is { t: number; event: ConversationLiveEvent } => item.event.type === 'live');
}

describe('SC1.12: the fallback alone', () => {
  it('the switch is read from the environment: only "off" turns extraction off', () => {
    expect(liveExtractionOn({})).toBe(true);
    expect(liveExtractionOn({ [LIVE_EXTRACTION_ENV]: 'on' })).toBe(true);
    expect(liveExtractionOn({ [LIVE_EXTRACTION_ENV]: 'off' })).toBe(false);
  });

  for (const name of ['long-110', 'read-between', 'permission'] as const) {
    it(`${name}, extraction off: only the fallback, its time advancing, tokens while the status line shows them`, async () => {
      const capture = loadCapture(name);
      const run = await runCapture(capture, { extraction: false });
      const events = liveEvents(run);
      expect(events.length).toBeGreaterThan(2);
      for (const { event } of events) {
        expect(event.mode).toBe('fallback');
        expect(event.text).toBeUndefined();
      }
      // Updated at least every second while the turn runs and the card is open.
      for (const card of run.cards) {
        const times = card.events.map(item => item.t);
        for (let i = 1; i < times.length; i += 1) expect(times[i] - times[i - 1]).toBeLessThanOrEqual(1_000);
        const elapsed = card.events.map(item => item.event.elapsedMs);
        for (let i = 1; i < elapsed.length; i += 1) expect(elapsed[i]).toBeGreaterThan(elapsed[i - 1]);
      }
      expect(events.some(({ event }) => typeof event.tokens === 'number' && event.tokens > 0)).toBe(true);
      // Every card still gives way to the recorded reply.
      for (const card of run.cards) expect(card.end?.reason).toBe('recorded');
    });
  }

  it('long-110, extraction off, the status line altered: no token count at all', async () => {
    const run = await runCapture(substitute(loadCapture('long-110'), 'tokens', 'J'), { extraction: false });
    const events = liveEvents(run);
    expect(events.length).toBeGreaterThan(2);
    for (const { event } of events) expect(event.tokens).toBeUndefined();
  });

  it('long-110, a mirror seeded just after the turn\'s start: the fallback, never text', async () => {
    const capture = loadCapture('long-110');
    const run = await runCapture(capture, { seedAt: [capture.expected.states[0].t + 300] });
    const events = liveEvents(run);
    expect(events.length).toBeGreaterThan(2);
    for (const { event } of events) expect(event.mode).toBe('fallback');
    for (const card of run.cards) expect(card.end?.reason).toBe('recorded');
  });

  it('long-110, a mirror seeded mid-reply: the card keeps what it holds and closes', async () => {
    const capture = loadCapture('long-110');
    const seedAt = 8_000;
    const run = await runCapture(capture, { seedAt: [seedAt] });
    const card = run.cards.find(log => texts(log).length > 0);
    expect(card).toBeDefined();
    const before = card?.events.filter(item => item.t < seedAt) ?? [];
    const after = card?.events.filter(item => item.t >= seedAt) ?? [];
    expect(before.length).toBeGreaterThan(0);
    expect(after.length).toBe(1);
    expect(after[0].event.text).toBe(before.at(-1)?.event.text);
    expect(after[0].event.more).toBe(true);
  });
});
