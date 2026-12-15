/**
 * SC1.10 (Spec 2136): every real capture replayed through the live card. At every `live` event (one
 * reading of a whole frame every 500 ms of capture time at most), the card's text, normalised, is a
 * start of the reply the record then delivers; wrapped rows are joined and kept breaks kept; a reply
 * longer than the scrollback keeps its start; the table is kept; a forced redraw adds nothing and
 * closes the card. And the blink case: a running tool's bullet, on and off, never changes the reply's
 * rows (architect, 2026-12-09: a rule that depends on a blinking character gets a test from a real
 * capture in both states).
 */

import { describe, expect, it } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { bufferLines } from '../../../render-gate.js';
import { REPLY_BULLET, REPLY_INDENT, TOOL_LABEL, isReplyBullet } from '../contract.js';
import { replyAt, replyBullets } from '../extract.js';
import { markTurn, mirrorBold, type TurnMark } from '../mark.js';
import { normalizeForSwap } from '../normalize.js';
import { CAPTURE_NAMES, insertAt, loadCapture, runCapture, texts, type Capture, type CardLog, type LiveRun } from './harness.js';

function recordedTexts(capture: Capture): string[] {
  return capture.expected.blocks.filter(block => block.kind === 'text').map(block => block.text ?? '');
}

/** The recorded reply every text of `card` is a start of, or null. */
function replyOf(card: CardLog, capture: Capture): string | null {
  const shown = texts(card).map(normalizeForSwap);
  if (shown.length === 0) return null;
  return recordedTexts(capture).find(text => shown.every(prefix => normalizeForSwap(text).startsWith(prefix))) ?? null;
}

function describeRun(run: LiveRun): string {
  return run.cards.map(card => {
    const last = card.events[card.events.length - 1]?.event;
    return `${card.id}: ${card.events.length} events, last ${last?.mode} more=${last?.more ?? false} text=${JSON.stringify((last?.text ?? '').slice(0, 80))}…${JSON.stringify((last?.text ?? '').slice(-60))} end=${card.end?.reason}`;
  }).join('\n');
}

/** Paragraphs, whitespace collapsed: joins and kept breaks compare exactly. */
function paragraphs(text: string): string[] {
  return text.split(/\n\s*\n/).map(paragraph => paragraph.replace(/\s+/g, ' ').trim()).filter(paragraph => paragraph !== '');
}

describe('SC1.10: the live card over every capture', () => {
  for (const name of CAPTURE_NAMES) {
    it(`${name}: every text shown is a start of the recorded reply, and every card is swapped for it`, async () => {
      const capture = loadCapture(name);
      const run = await runCapture(capture);
      const textCards = run.cards.filter(card => texts(card).length > 0);
      expect(textCards.length, describeRun(run)).toBeGreaterThan(0);
      for (const card of textCards) {
        expect(replyOf(card, capture), `${name} ${card.id}\n${describeRun(run)}`).not.toBeNull();
        expect(card.end?.reason, describeRun(run)).toBe('recorded');
      }
      for (const card of run.cards) expect(card.end, describeRun(run)).toBeDefined();
      // At most two events a second per card, and each one different from the one before.
      for (const card of run.cards) {
        for (let i = 1; i < card.events.length; i += 1) {
          expect(JSON.stringify(card.events[i].event)).not.toBe(JSON.stringify(card.events[i - 1].event));
        }
        for (let i = 2; i < card.events.length; i += 1) {
          expect(card.events[i].t - card.events[i - 2].t, `${name} ${card.id} rate`).toBeGreaterThanOrEqual(1000 - 100);
        }
      }
    });
  }

  for (const name of ['long-110', 'long-40', 'queued-and-message'] as const) {
    it(`${name}: wrapped rows are joined and paragraph breaks kept`, async () => {
      const capture = loadCapture(name);
      const run = await runCapture(capture);
      const card = run.cards.find(log => texts(log).length > 0);
      expect(card, describeRun(run)).toBeDefined();
      const last = texts(card as CardLog).at(-1) ?? '';
      // Prose: every wrapped row joined, so no line break is left inside a paragraph.
      for (const paragraph of last.split(/\n\s*\n/)) expect(paragraph.trim(), `a break kept inside: ${paragraph}`).not.toContain('\n');
      const shown = paragraphs(last);
      const recorded = paragraphs(recordedTexts(capture)[0]);
      expect(shown.length).toBeGreaterThan(1);
      // Every paragraph but the last shown equals the recorded one; the last is a start of it.
      shown.slice(0, -1).forEach((paragraph, i) => expect(paragraph).toBe(recorded[i]));
      expect(recorded[shown.length - 1].startsWith(shown[shown.length - 1])).toBe(true);
      // Nothing of the next turn, the queued line or the delivered message.
      expect(texts(card as CardLog).join('\n')).not.toMatch(/When you are done|ARCHITECT INSTRUCTION|teammate/);
    });
  }

  it('table-code: the table is kept as drawn', async () => {
    const run = await runCapture(loadCapture('table-code'));
    const shown = run.cards.flatMap(texts).at(-1) ?? '';
    expect(shown).toMatch(/┌─+┬/);
    expect(shown).toMatch(/│ Insertion sort │/);
  });

  it('long-40: a reply longer than the scrollback keeps its start', async () => {
    const capture = loadCapture('long-40');
    const run = await runCapture(capture, { scrollback: 100 });
    const card = run.cards.find(log => texts(log).length > 0) as CardLog;
    const last = card.events.at(-1)?.event as ConversationLiveEvent;
    const recorded = normalizeForSwap(recordedTexts(capture)[0]);
    const shown = normalizeForSwap(last.text ?? '');
    expect(recorded.startsWith(shown), describeRun(run)).toBe(true);
    // Far more than the mirror holds (40 rows + 100 of scrollback, at most 140 × 38 characters), from
    // the reply's first word, and still growing (no closing line).
    expect(shown.length, describeRun(run)).toBeGreaterThan(140 * 38);
    expect(shown.length).toBeGreaterThan(0.9 * recorded.length);
    expect(last.more, describeRun(run)).toBeUndefined();
    expect(shown.startsWith(normalizeForSwap(recordedTexts(capture)[0]).slice(0, 200))).toBe(true);
  });

  it('long-110 with a forced redraw mid-reply: nothing is added after it, and the card closes', async () => {
    const capture = loadCapture('long-110');
    const textAt = capture.expected.blocks.find(block => block.kind === 'text')?.t ?? 0;
    const firstText = capture.frames.find(frame => frame.d.includes('Long'))?.t ?? 0;
    const redrawAt = Math.round(firstText + (textAt - firstText) / 2);
    const run = await runCapture(insertAt(capture, redrawAt, '\x1b[2J\x1b[3J\x1b[H'));
    const card = run.cards.find(log => texts(log).length > 0) as CardLog;
    const before = card.events.filter(item => item.t <= redrawAt);
    const after = card.events.filter(item => item.t > redrawAt);
    expect(before.length).toBeGreaterThan(0);
    expect(after.length).toBeGreaterThan(0);
    const held = before.at(-1)?.event.text ?? '';
    for (const item of after) {
      expect(item.event.text).toBe(held);
      expect(item.event.more).toBe(true);
    }
    expect(replyOf(card, capture)).not.toBeNull();
  });
});

describe('the blink: a running tool\'s bullet, on and off, leaves the reply\'s rows alone', () => {
  /**
   * Replays `name` frame by frame; at every whole frame after the turn's mark, finds the row of the
   * label `label` with its bullet on (`⏺ `) and off (two spaces), and reads the reply above it.
   */
  async function readingsAroundLabel(name: string, label: string): Promise<{ on: string[][]; off: string[][] }> {
    const { SessionScreen } = await import('../../../../../terminal/session-screen.js');
    const capture = loadCapture(name);
    const screen = new SessionScreen(capture.cols, capture.rows);
    screen.feed(capture.prelude);
    const turnAt = capture.expected.states[0].t;
    let mark: TurnMark | null = null;
    const on: string[][] = [];
    const off: string[][] = [];
    for (const frame of capture.frames) {
      if (mark === null && frame.t >= turnAt) {
        const view = await screen.read();
        const result = markTurn(screen, view);
        if (typeof result !== 'string') mark = result;
      }
      screen.feed(frame.d);
      if (mark === null) continue;
      const view = await screen.read();
      if (screen.cursorHidden !== false) continue;
      const rows = bufferLines(view.term);
      const labelRow = rows.findIndex(row => row.slice(2).startsWith(label));
      if (labelRow === -1) continue;
      const bullets = replyBullets(rows, mark.marker.line).filter(line => line < labelRow);
      if (bullets.length === 0) continue;
      const reading = replyAt(rows, bullets[bullets.length - 1]).rows;
      if (rows[labelRow].startsWith('⏺ ')) on.push(reading);
      else if (rows[labelRow].startsWith('  ')) off.push(reading);
    }
    return { on, off };
  }

  for (const [name, label] of [['read-between', 'Reading 1 file'], ['permission', 'Bash(echo hello > greeting.txt)']] as const) {
    it(`${name}: "${label}" drawn with its bullet on and off`, async () => {
      const { on, off } = await readingsAroundLabel(name, label);
      expect(on.length, 'frames with the bullet on').toBeGreaterThan(0);
      expect(off.length, 'frames with the bullet off').toBeGreaterThan(0);
      const expected = on[on.length - 1];
      for (const reading of [...on, ...off]) {
        expect(reading).toEqual(expected);
        for (const row of reading) {
          expect(row).not.toMatch(/⎿|ctrl\+o|^Reading|^Read \d|^Bash\(|Waiting…|Running…/);
          expect(isReplyBullet(row)).toBe(false);
        }
      }
    });
  }
});

describe('a tool\'s name is drawn bold (issue #2340)', () => {
  it('in every capture that shows a tool call: each label is told by its bold name alone, and no reply row is', async () => {
    const { SessionScreen } = await import('../../../../../terminal/session-screen.js');
    const labels: Record<string, string[]> = {};
    for (const name of CAPTURE_NAMES) {
      const capture = loadCapture(name);
      const screen = new SessionScreen(capture.cols, capture.rows);
      screen.feed(capture.prelude);
      const seen = new Set<string>();
      for (const frame of capture.frames) {
        screen.feed(frame.d);
        const view = await screen.read();
        if (screen.cursorHidden !== false) continue;
        const rows = bufferLines(view.term);
        const boldAt = mirrorBold(view);
        rows.forEach((row, i) => {
          if (!REPLY_BULLET.test(row)) return;
          const boldName = boldAt(i) !== '' && row.startsWith(`${boldAt(i)}(`, REPLY_INDENT);
          expect(boldName, `${name}: ${row}`).toBe(TOOL_LABEL.test(row));
          if (boldName) seen.add(boldAt(i));
        });
      }
      screen.dispose();
      if (seen.size > 0) labels[name] = [...seen];
    }
    // Only two captures show a tool's own label, both Bash (2.1.340). 2.1.347's `Web Search`, `Fetch`, `Bash`
    // and `Stop Task` were read from a real session; their rows, as drawn, are in `tracker.test.ts`.
    expect(labels).toEqual({ 'long-40': ['Bash'], permission: ['Bash'] });
  });
});
