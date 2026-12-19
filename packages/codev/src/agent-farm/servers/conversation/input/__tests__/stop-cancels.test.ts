/**
 * A page's Stop while its own line is attaching its images (Spec 2337 R4.8, E6; SC14, Tower's half): the
 * line channel, the real delivery and the real keys together, over Claude Code's box as `ImageBox` draws
 * it, on a controlled clock. `deliver-line.test.ts` has the delivery's own cases.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ControlMessage } from '@cluesmith/codev-types';
import { LINE_LOCK_WAIT_MS, resetSubmissionChains, submitToSession } from '../../../session-submit.js';
import { clearKeys } from '../clear-box.js';
import { framePath, type LineSession } from '../deliver-line.js';
import { watchHandBack } from '../keys.js';
import { LineChannel, type LineFrameType } from '../line-channel.js';
import { ImageBox, type ImageBoxOptions } from './image-box.js';
import { CLAUDE_INPUT } from '../profiles.js';

const ESC = '\x1b';
const WORDS = 'the words of a line that no log carries';
const IMAGE = (n: number): string => `/state/paste-images/paste-${String(n).padStart(8, '0')}-0000-4000-8000-000000000000.png`;
const pastes = (...paths: string[]): string[] => paths.flatMap(framePath);

const boxes: ImageBox[] = [];
afterEach(() => {
  vi.useRealTimers();
  resetSubmissionChains();
  for (const box of boxes.splice(0)) box.dispose();
});

let terminals = 0;

/** An agent's terminal: Claude Code's box, and what was written to it. Drawn on real timers; the clock is controlled from here on. */
async function terminal(options: Partial<ImageBoxOptions> = {}) {
  const box = await ImageBox.open({ cols: 110, rows: 30, attachMs: () => 20, turns: true, ...options });
  boxes.push(box);
  vi.useFakeTimers();
  const writes: string[] = [];
  const session: LineSession = {
    id: `stop-cancels-${++terminals}`,
    gateScreen: box.screen,
    lastInputAt: -1e12,
    lastResizeAt: 0,
    input: CLAUDE_INPUT,
    writable: true,
    write(data: string): boolean {
      (session as { lastInputAt: number }).lastInputAt = Date.now();
      writes.push(data);
      box.take(data);
      return true;
    },
    lineTyped: vi.fn(),
  };
  return { box, session, writes };
}

/** One page's connection to it: the answers it got, in order, with Tower's interrupt and hand-back watches seen. */
function page(session: LineSession) {
  const sent: ControlMessage[] = [];
  const logs: string[] = [];
  const interrupted = vi.fn();
  const watch = vi.fn(watchHandBack);
  const channel = new LineChannel({
    session,
    input: () => CLAUDE_INPUT,
    send: message => sent.push(message),
    log: (_level, message) => logs.push(message),
    ownImage: () => 'own',
    interrupted,
    watch,
  });
  const take = (type: LineFrameType, payload: unknown): void => channel.take({ type, payload } as ControlMessage & { type: LineFrameType });
  const answers = (): unknown[] => sent.map(message => [message.type, message.payload]);
  return { channel, take, answers, logs, interrupted, watch };
}

describe('Stop while this page\'s line attaches its images', () => {
  it('cancels the line: its result first, then the key\'s, cancelled; no text, no Enter, no Esc, and neither watch after it', async () => {
    const { box, session, writes } = await terminal({ attachMs: index => (index === 0 ? 20 : null) });
    const { take, answers, logs, interrupted, watch } = page(session);
    take('line', { id: 1, text: WORDS, attachments: [IMAGE(1), IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(800);
    expect(writes).toEqual(pastes(IMAGE(1), IMAGE(2)));
    take('key', { id: 1, key: 'escape' });
    expect(answers()).toEqual([]);
    // Answered well inside the page's wait for a key.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'cancelled' }],
      ['key-result', { id: 1, status: 'written', cancelled: true }],
    ]);
    expect(writes).toEqual([...pastes(IMAGE(1), IMAGE(2)), ...clearKeys(1, CLAUDE_INPUT)]);
    expect(box.text()).toBe('');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(answers()).toHaveLength(2);
    expect(writes).not.toContain(ESC);
    expect(interrupted).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
    expect(logs).toContainEqual(expect.stringMatching(/^key 1 \(escape\) on stop-cancels-\d+: cancelled line 1 rather than pressed \(\d+ ms\)$/u));
    for (const log of logs) expect(log).not.toMatch(/words|paste-/u);
  });

  it('cancels it while it waits behind a message being written: nothing written by the line', async () => {
    const { session, writes } = await terminal();
    const { take, answers } = page(session);
    const mail = submitToSession(session.id, () => 700, undefined, { kind: 'delivery-write' });
    take('line', { id: 1, text: WORDS, attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(100);
    take('key', { id: 1, key: 'escape' });
    await vi.advanceTimersByTimeAsync(1_000);
    await mail;
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'cancelled' }],
      ['key-result', { id: 1, status: 'written', cancelled: true }],
    ]);
    expect(writes).toEqual([]);
  });

  it('pressed twice: one cancel, both answered so, never an Esc; and the next line goes', async () => {
    const { box, session, writes } = await terminal({ attachMs: index => (index === 0 ? null : 20) });
    const { take, answers } = page(session);
    take('line', { id: 1, text: WORDS, attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(500);
    take('key', { id: 1, key: 'escape' });
    take('key', { id: 2, key: 'escape' });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'cancelled' }],
      ['key-result', { id: 1, status: 'written', cancelled: true }],
      ['key-result', { id: 2, status: 'written', cancelled: true }],
    ]);
    take('line', { id: 2, text: 'again', attachments: [IMAGE(2)] });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(answers().at(-1)).toEqual(['line-result', { id: 2, status: 'written' }]);
    expect(writes).not.toContain(ESC);
    expect(box.taken).toEqual(['[Image #1] again']);
  });

  it('whose box cannot be seen empty: the line dropped, the key still the cancel it was', async () => {
    const { session, writes } = await terminal({ attachMs: () => null, ignoresClear: true });
    const { take, answers, interrupted } = page(session);
    take('line', { id: 1, text: WORDS, attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(500);
    take('key', { id: 1, key: 'escape' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'dropped' }],
      ['key-result', { id: 1, status: 'written', cancelled: true }],
    ]);
    expect(writes).not.toContain(ESC);
    expect(interrupted).not.toHaveBeenCalled();
  });
});

describe('a Stop that is not a cancel is as it was', () => {
  it('once the line\'s Enter is being written, before its answer: an ordinary Stop, behind the line, which is written', async () => {
    const { box, session, writes } = await terminal();
    const { take, answers, interrupted, watch } = page(session);
    // The moment itself: the Stop arrives as Enter's bytes go out, the line not yet answered.
    const write = session.write.bind(session);
    session.write = (data: string): boolean => {
      if (data === '\r') {
        expect(answers()).toEqual([]);
        take('key', { id: 1, key: 'escape' });
      }
      return write(data);
    };
    take('line', { id: 1, text: 'sent', attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'written' }],
      ['key-result', { id: 1, status: 'written' }],
    ]);
    expect(writes).toEqual([...pastes(IMAGE(1)), 'sent', '\r', ESC]);
    expect(box.taken).toEqual(['[Image #1] sent']);
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it('from another page: busy after the lock\'s wait, and the line goes on to its Enter', async () => {
    const { box, session, writes } = await terminal({ attachMs: () => 3_000 });
    const mine = page(session);
    const other = page(session);
    mine.take('line', { id: 1, text: 'mine', attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(500);
    other.take('key', { id: 1, key: 'escape' });
    await vi.advanceTimersByTimeAsync(LINE_LOCK_WAIT_MS - 1);
    expect(other.answers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(other.answers()).toEqual([['key-result', { id: 1, status: 'busy' }]]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mine.answers()).toEqual([['line-result', { id: 1, status: 'written' }]]);
    expect(box.taken).toEqual(['[Image #1] mine']);
    expect(writes).not.toContain(ESC);
  });

  it('while this page\'s line without images is written: pressed behind it, the line untouched', async () => {
    const { box, session, writes } = await terminal();
    const { take, answers } = page(session);
    take('line', { id: 1, text: 'plain' });
    take('key', { id: 1, key: 'escape' });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(answers()).toEqual([
      ['line-result', { id: 1, status: 'written' }],
      ['key-result', { id: 1, status: 'written' }],
    ]);
    expect(writes).toEqual(['plain', '\r', ESC]);
    expect(box.taken).toEqual(['plain']);
  });

  it('Press Enter and Clear it while the line attaches do not cancel it: they wait for the lock', async () => {
    const { box, session } = await terminal({ attachMs: () => 3_000 });
    const { take, answers } = page(session);
    take('line', { id: 1, text: 'kept', attachments: [IMAGE(1)] });
    await vi.advanceTimersByTimeAsync(500);
    take('key', { id: 1, key: 'enter' });
    take('key', { id: 2, key: 'clear-composer' });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(answers()).toEqual([
      ['key-result', { id: 1, status: 'busy' }],
      ['key-result', { id: 2, status: 'busy' }],
      ['line-result', { id: 1, status: 'written' }],
    ]);
    expect(box.taken).toEqual(['[Image #1] kept']);
  });
});
