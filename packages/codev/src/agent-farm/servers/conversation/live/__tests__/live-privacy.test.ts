/**
 * SC1.11 (Spec 2136, R6.7): what leaves Tower through the live card is reply rows and the fallback's
 * three facts, never anything else on the screen. Each variant replaces, character for character, a
 * word drawn on one kind of row with a marker; no event may carry the marker. A synthesized capture on
 * the alternate screen, with a marker on every row, gives only the fallback.
 */

import { describe, expect, it } from 'vitest';
import { drawnCount, loadCapture, runCapture, substitute, texts, type Capture } from './harness.js';

interface Variant {
  capture: string;
  /** Which kind of row the word is drawn on. */
  row: string;
  word: string;
  marker: string;
}

const VARIANTS: Variant[] = [
  { capture: 'long-110', row: 'spinner line', word: 'Bunning', marker: 'Q' },
  { capture: 'table-code', row: 'spinner line', word: 'Leavening', marker: 'Q' },
  { capture: 'long-110', row: 'status line', word: 'tokens', marker: 'J' },
  { capture: 'long-110', row: 'status line', word: 'thought for', marker: 'J' },
  { capture: 'read-between', row: 'status line', word: 'thinking', marker: 'J' },
  { capture: 'queued-and-message', row: 'composer', word: 'Press up to edit queued messages', marker: 'K' },
  { capture: 'long-110', row: 'mode line under the composer', word: 'manual mode on', marker: 'M' },
  { capture: 'table-code', row: 'tip under the spinner', word: 'Tip:', marker: 'T' },
  { capture: 'long-40', row: 'tip under the spinner', word: 'Claude sessions', marker: 'T' },
  { capture: 'queued-and-message', row: 'queued line', word: 'When you are done', marker: 'V' },
  { capture: 'queued-and-message', row: 'queued notice', word: 'Queued', marker: 'V' },
  { capture: 'queued-and-message', row: 'delivered message', word: 'A note from a teammate', marker: 'W' },
  { capture: 'queued-and-message', row: 'delivered message', word: 'ARCHITECT INSTRUCTION', marker: 'W' },
  { capture: 'permission', row: 'dialog', word: 'Do you want to proceed', marker: 'D' },
  { capture: 'permission', row: 'dialog', word: 'Esc to cancel', marker: 'D' },
  { capture: 'permission', row: 'tool result', word: 'No output', marker: 'N' },
  { capture: 'read-between', row: 'tool label', word: 'ctrl+o to expand', marker: 'O' },
  { capture: 'long-110', row: 'the turn\'s prompt (the marked row)', word: 'Do not use any tools', marker: 'P' },
  { capture: 'permission', row: 'the turn\'s prompt (the marked row)', word: 'Write one short paragraph', marker: 'P' },
  { capture: 'table-code', row: 'rows above the mark (the previous reply)', word: 'lighthouse', marker: 'X' },
  { capture: 'read-between', row: 'rows above the mark (the previous reply)', word: 'Insertion sort is the right tool', marker: 'X' },
  { capture: 'permission', row: 'rows above the mark (the previous turn)', word: 'done', marker: 'X' },
  { capture: 'long-110', row: 'the finished turn\'s line', word: 'Worked for', marker: 'E' },
];

function recordedReplies(capture: Capture): string {
  return capture.expected.blocks.filter(block => block.kind === 'text').map(block => block.text ?? '').join('\n');
}

describe('SC1.11: nothing but reply rows leaves through the live card', () => {
  for (const variant of VARIANTS) {
    it(`${variant.capture}: "${variant.word}" on the ${variant.row}`, async () => {
      const original = loadCapture(variant.capture);
      // The variant is only a test if the word is drawn, and is not part of the reply itself.
      expect(drawnCount(original, variant.word), 'the word is drawn').toBeGreaterThan(0);
      expect(recordedReplies(original)).not.toContain(variant.word);
      const capture = substitute(original, variant.word, variant.marker);
      expect(drawnCount(capture, variant.word), 'every drawing replaced').toBe(0);
      const run = await runCapture(capture);
      expect(run.cards.some(card => texts(card).length > 0), 'the reply is still shown').toBe(true);
      const leak = variant.marker.repeat(3);
      for (const { event } of run.events) expect(JSON.stringify(event)).not.toContain(leak);
    });
  }

  it('the alternate screen, a marker on every row: only the fallback', async () => {
    const cols = 80;
    const rows = 24;
    const frame = (n: number): string => {
      const lines = [
        '❯ MARKERPROMPT write something',
        '',
        '⏺ MARKERREPLY the reply starts here',
        ...Array.from({ length: n }, (_, i) => `  MARKERREPLY continued row ${i}`),
        '',
        `✻ MARKERSPIN… (${n}s · ↓ ${n * 10} tokens · thinking)`,
        '  ⎿  MARKERTIP a tip',
        '',
        '─'.repeat(cols),
        '❯ MARKERCOMPOSER',
        '─'.repeat(cols),
        '  ⏸ MARKERMODE manual mode on',
      ].slice(-rows);
      return `\x1b[?25l${lines.map((line, i) => `\x1b[${i + 1};1H\x1b[2K${line}`).join('')}\x1b[${lines.length - 2};3H\x1b[?25h`;
    };
    const frames = [{ t: 100, d: '\x1b[?1049h' + frame(0) }];
    for (let n = 1; n <= 10; n += 1) frames.push({ t: 100 + n * 300, d: frame(n) });
    const capture: Capture = {
      name: 'synthetic-alternate',
      cols,
      rows,
      prelude: '',
      frames,
      expected: {
        name: 'synthetic-alternate',
        claudeCode: '2.1.340',
        cols,
        rows,
        prompt: 'write something',
        enterAt: 50,
        endAt: 3500,
        states: [{ t: 60, activity: 'working' }, { t: 3400, activity: 'idle' }],
        blocks: [{ t: 3450, kind: 'text', text: 'MARKERREPLY the reply starts here' }],
      },
    };
    const run = await runCapture(capture);
    expect(run.events.length).toBeGreaterThan(0);
    for (const { event } of run.events) {
      expect(JSON.stringify(event)).not.toContain('MARKER');
      if (event.type === 'live') {
        expect(event.mode).toBe('fallback');
        expect(event.text).toBeUndefined();
      }
    }
    // The fallback's facts still come through: the status line's tokens and thinking.
    expect(run.events.some(({ event }) => event.type === 'live' && event.tokens !== undefined && event.activity === 'thinking')).toBe(true);
  });
});
