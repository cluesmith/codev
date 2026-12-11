/**
 * One connection's lines (Spec 2141; R8.7, R8.9, R13.7, details 3 and 6; SC2.22, SC2.25): `input-ready`
 * at once, exactly one `line-result` per `line` in order, every refusal `rejected` with nothing
 * delivered, a delivery that throws answered once, and no line's text in any log.
 */

import { describe, expect, it, vi } from 'vitest';
import { LINE_MAX_BYTES, type ControlMessage } from '@cluesmith/codev-types';
import type { BoxClock } from '../composer.js';
import type { DeliverLineOptions, DeliveredStatus, LineSession } from '../deliver-line.js';
import { LineChannel, isLineFrame, type LineChannelDeps, type LineFrameType } from '../line-channel.js';

/** A line's words, which no log may carry. */
const WORDS = 'the words of a line that no log carries';

interface Pending {
  text: string;
  options: DeliverLineOptions;
  resolve(status: DeliveredStatus): void;
  reject(err: unknown): void;
}

function harness(overrides: Partial<LineChannelDeps> = {}) {
  const sent: ControlMessage[] = [];
  const logs: Array<{ level: string; message: string }> = [];
  const pending: Pending[] = [];
  const deliver = vi.fn(
    (_session: LineSession, text: string, options: DeliverLineOptions) =>
      new Promise<DeliveredStatus>((resolve, reject) => pending.push({ text, options, resolve, reject })),
  );
  const channel = new LineChannel({
    session: { id: 'term-1' } as LineSession,
    isClaudeCode: () => true,
    send: message => sent.push(message),
    log: (level, message) => logs.push({ level, message }),
    deliver,
    ...overrides,
  });
  const results = (): unknown[] => sent.filter(m => m.type === 'line-result').map(m => m.payload);
  return { channel, sent, logs, pending, deliver, results };
}

const frame = (type: LineFrameType, payload: unknown): ControlMessage & { type: LineFrameType } =>
  ({ type, payload }) as ControlMessage & { type: LineFrameType };
const line = (payload: unknown) => frame('line', payload);

/** Let queued answers go out. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe('isLineFrame', () => {
  it('takes line-hello and line, and nothing else', () => {
    expect(isLineFrame({ type: 'line-hello', payload: {} })).toBe(true);
    expect(isLineFrame({ type: 'line', payload: {} })).toBe(true);
    for (const other of [{ type: 'ping', payload: {} }, { type: 'resize' }, { type: 'key', payload: {} }, { type: 5 }, null, 'line', 7]) {
      expect(isLineFrame(other)).toBe(false);
    }
  });
});

describe('LineChannel', () => {
  it('answers line-hello with input-ready before take returns (R8.9)', () => {
    const { channel, sent } = harness();
    channel.take(frame('line-hello', {}));
    expect(sent).toEqual([{ type: 'input-ready', payload: {} }]);
  });

  it('delivers a line with its control characters removed, and answers its status', async () => {
    const { channel, pending, results, logs } = harness();
    channel.take(line({ id: 1, text: `a\x1bb\x03c\r\nd` }));
    expect(pending.map(p => p.text)).toEqual(['ab' + 'c\nd']);
    pending[0].resolve('written');
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'written' }]);
    expect(logs.find(l => l.level === 'INFO')?.message).toMatch(/^line 1 on term-1: written \(8 bytes removed=2, \d+ ms\)$/);
  });

  it('a line of exactly 64 KiB, and one with no attachments, are taken', async () => {
    const { channel, pending, results } = harness();
    channel.take(line({ id: 1, text: 'x'.repeat(LINE_MAX_BYTES), attachments: [] }));
    pending[0].resolve('written');
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'written' }]);
  });

  it('one result per line, in order: a second line while one is pending is rejected, after the first\'s answer (R8.7)', async () => {
    const { channel, pending, results, deliver } = harness();
    channel.take(line({ id: 1, text: 'first' }));
    channel.take(line({ id: 2, text: 'second' }));
    await flush();
    expect(results()).toEqual([]);
    expect(channel.busy).toBe(true);
    pending[0].resolve('composer-busy');
    await channel.settled();
    expect(results()).toEqual([
      { id: 1, status: 'composer-busy' },
      { id: 2, status: 'rejected' },
    ]);
    expect(deliver).toHaveBeenCalledTimes(1);
    // Answered, the next line is taken.
    expect(channel.busy).toBe(false);
    channel.take(line({ id: 3, text: 'third' }));
    pending[1].resolve('written');
    await channel.settled();
    expect(results().at(-1)).toEqual({ id: 3, status: 'written' });
  });

  it.each([
    ['an id of 0', { id: 0, text: WORDS }, 0],
    ['a negative id', { id: -1, text: WORDS }, 0],
    ['an id that is not whole', { id: 1.5, text: WORDS }, 0],
    ['an id that is a string', { id: '1', text: WORDS }, 0],
    ['no id', { text: WORDS }, 0],
    ['no payload', null, 0],
    ['a payload that is not an object', WORDS, 0],
    ['text that is not a string', { id: 4, text: 42 }, 4],
    ['no text', { id: 4 }, 4],
    ['text over 64 KiB', { id: 4, text: 'x'.repeat(LINE_MAX_BYTES + 1) }, 4],
    ['control characters alone', { id: 4, text: '\x1b\x03\x7f' }, 4],
    ['white space alone', { id: 4, text: '  \n\t \r\n' }, 4],
    ['attachments (step 3)', { id: 4, text: WORDS, attachments: ['pasted/a.png'] }, 4],
    ['attachments that are not a list', { id: 4, text: WORDS, attachments: 'a.png' }, 4],
  ])('%s: rejected, nothing delivered (detail 3)', async (_why, payload, id) => {
    const { channel, results, deliver, logs } = harness();
    channel.take(line(payload));
    await channel.settled();
    expect(results()).toEqual([{ id, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs.every(l => !l.message.includes(WORDS))).toBe(true);
  });

  it('a terminal Tower does not identify as Claude Code\'s (a shell, a codex agent): rejected (detail 6)', async () => {
    const { channel, results, deliver } = harness({ isClaudeCode: () => false });
    channel.take(line({ id: 1, text: WORDS }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('an agent that cannot be identified: rejected, and said', async () => {
    const { channel, results, deliver, logs } = harness({
      isClaudeCode: () => {
        throw new Error('the launch script could not be read');
      },
    });
    channel.take(line({ id: 1, text: WORDS }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs).toContainEqual({ level: 'WARN', message: expect.stringContaining('could not be identified: the launch script could not be read') });
  });

  it('a delivery that throws before its first byte: rejected, once, logged with its id', async () => {
    const { channel, pending, results, logs } = harness();
    channel.take(line({ id: 7, text: WORDS }));
    pending[0].reject(new Error('the mirror is gone'));
    await channel.settled();
    expect(results()).toEqual([{ id: 7, status: 'rejected' }]);
    expect(logs).toContainEqual({ level: 'ERROR', message: expect.stringMatching(/^line 7 on term-1 failed before its first byte, answered rejected: the mirror is gone$/) });
    expect(channel.busy).toBe(false);
  });

  it('a delivery that throws after its first byte: dropped, once', async () => {
    const { channel, pending, results, logs } = harness();
    channel.take(line({ id: 8, text: WORDS }));
    pending[0].options.progress!.wrote = true;
    pending[0].reject(new Error('the socket closed'));
    await channel.settled();
    expect(results()).toEqual([{ id: 8, status: 'dropped' }]);
    expect(logs.some(l => l.level === 'ERROR' && l.message.startsWith('line 8 on term-1 failed after its first byte, answered dropped'))).toBe(true);
  });

  it('a send that throws is logged, and later lines are still answered', async () => {
    let fail = true;
    const sent: ControlMessage[] = [];
    const { channel, pending, logs } = harness({
      send: message => {
        if (fail) {
          fail = false;
          throw new Error('the socket is closing');
        }
        sent.push(message);
      },
    });
    channel.take(line({ id: 1, text: WORDS }));
    pending[0].resolve('written');
    await channel.settled();
    expect(logs).toContainEqual({ level: 'WARN', message: 'line channel on term-1 could not send line-result: the socket is closing' });
    channel.take(line({ id: 2, text: WORDS }));
    pending[1].resolve('written');
    await channel.settled();
    expect(sent).toEqual([{ type: 'line-result', payload: { id: 2, status: 'written' } }]);
  });

  it('passes its clock to the delivery, and times the line on it', async () => {
    let now = 1_000;
    const clock: BoxClock = { now: () => now, sleep: async () => undefined };
    const { channel, pending, logs } = harness({ clock });
    channel.take(line({ id: 1, text: 'timed' }));
    expect(pending[0].options.clock).toBe(clock);
    now = 1_250;
    pending[0].resolve('written');
    await channel.settled();
    expect(logs).toContainEqual({ level: 'INFO', message: 'line 1 on term-1: written (5 bytes, 250 ms)' });
  });

  it('never logs a line\'s text, taken, refused or failed', async () => {
    const { channel, pending, logs } = harness();
    channel.take(line({ id: 1, text: WORDS }));
    channel.take(line({ id: 2, text: WORDS }));
    pending[0].reject(new Error('fault'));
    await channel.settled();
    channel.take(line({ id: 3, text: `${WORDS}\x1b` }));
    pending[1].resolve('written');
    await channel.settled();
    expect(logs.length).toBeGreaterThan(2);
    for (const { message } of logs) expect(message).not.toContain('words');
  });
});
