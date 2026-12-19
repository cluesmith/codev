/**
 * One connection's lines and keys (Spec 2141; R7.3, R8.7, R8.9, R13.7, details 3, 5 and 6; SC2.22,
 * SC2.25): `input-ready` at once, exactly one `line-result` per `line` in order, every refusal
 * `rejected` with nothing delivered, a delivery that throws answered once, and no line's text in any
 * log; each `key` answered once, with the last line written, and a Stop's hand-back as a second answer.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAFT_KEPT_MS, LINE_IMAGES_MAX, LINE_MAX_BYTES, type ControlMessage } from '@cluesmith/codev-types';
import { ownPasteImage, pasteImageDir, writePasteImage } from '../../../paste-images.js';
import type { BoxClock } from '../composer.js';
import type { DeliverLineOptions, DeliveredStatus, LineSession } from '../deliver-line.js';
import type { HandBack, KeyOutcome, LastLine, PressedKey, WatchHandBackOptions } from '../keys.js';
import type { DraftOutcome, TakeRequest } from '../draft.js';
import { LineChannel, isLineFrame, type LineChannelDeps, type LineFrameType } from '../line-channel.js';
import { CLAUDE_INPUT, CODEX_INPUT } from '../profiles.js';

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
    input: () => CLAUDE_INPUT,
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
  it('takes line-hello, line, key and draft, and nothing else', () => {
    expect(isLineFrame({ type: 'line-hello', payload: {} })).toBe(true);
    expect(isLineFrame({ type: 'line', payload: {} })).toBe(true);
    expect(isLineFrame({ type: 'key', payload: {} })).toBe(true);
    expect(isLineFrame({ type: 'draft', payload: {} })).toBe(true);
    for (const other of [{ type: 'ping', payload: {} }, { type: 'resize' }, { type: 'key-result', payload: {} }, { type: 'draft-result', payload: {} }, { type: 5 }, null, 'line', 7]) {
      expect(isLineFrame(other)).toBe(false);
    }
  });
});

describe('LineChannel', () => {
  it('answers line-hello with input-ready, saying it takes drafts and images, before take returns (R8.9, Issue #2260, Spec 2337 R2.3)', () => {
    const { channel, sent } = harness();
    channel.take(frame('line-hello', {}));
    expect(sent).toEqual([{ type: 'input-ready', payload: { drafts: true, images: true } }]);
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
    ['attachments that are not Tower\'s uploads', { id: 4, text: WORDS, attachments: ['pasted/a.png'] }, 4],
    ['attachments that are null', { id: 4, text: WORDS, attachments: null }, 4],
    ['attachments that are not a list', { id: 4, text: WORDS, attachments: 'a.png' }, 4],
  ])('%s: rejected, nothing delivered (detail 3)', async (_why, payload, id) => {
    const { channel, results, deliver, logs } = harness();
    channel.take(line(payload));
    await channel.settled();
    expect(results()).toEqual([{ id, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs.every(l => !l.message.includes(WORDS))).toBe(true);
  });

  it('a terminal with no input profile (a shell, an agent of a harness or kind that takes no input): rejected (detail 6)', async () => {
    const { channel, results, deliver } = harness({ input: () => null });
    channel.take(line({ id: 1, text: WORDS }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('an agent that cannot be identified: rejected, and said', async () => {
    const { channel, results, deliver, logs } = harness({
      input: () => {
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

describe("LineChannel: a line's images (Spec 2337 R2; SC5)", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
  /** Tower's state folder for the test, and its image folder: never `~/.agent-farm`. */
  let state: string;
  let dir: string;
  beforeEach(() => {
    state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2337-line-')));
    dir = pasteImageDir(state);
  });
  afterEach(() => {
    fs.rmSync(state, { recursive: true, force: true });
  });

  /** An upload through the route's own writer, into the test's folder; a document's with its own name (Issue #2460). */
  function upload(bytes: Buffer = PNG, name: string | null = null): string {
    const written = writePasteImage(bytes, dir, {}, name);
    if (!written.ok) throw new Error(written.error);
    return written.path;
  }

  /** A name as the route gives its files. */
  const routeName = (ext = 'png'): string => `paste-${randomUUID()}.${ext}`;

  /** The channel, checking attachments against the test's folder; a press records what it compares with. */
  function images(overrides: Partial<LineChannelDeps> = {}) {
    const lasts: Array<LastLine | null> = [];
    const press = vi.fn(async (_session: LineSession, _key: PressedKey, last: LastLine | null): Promise<KeyOutcome> => {
      lasts.push(last);
      return { status: 'written' };
    });
    return { ...harness({ ownImage: file => ownPasteImage(file, dir), press, ...overrides }), lasts };
  }

  /** No log names a path: not the folder, not a file in it. */
  const noPath = (logs: Array<{ message: string }>): boolean => logs.every(l => !l.message.includes(state) && !l.message.includes('paste-'));

  it('input-ready says nothing on a terminal with no input profile, nor when its agent cannot be identified (R2.3; Spec 2414 R8.1)', () => {
    const none = images({ input: () => null });
    none.channel.take(frame('line-hello', {}));
    const unknown = images({
      input: () => {
        throw new Error('no such terminal');
      },
    });
    unknown.channel.take(frame('line-hello', {}));
    expect([none.sent, unknown.sent]).toEqual([
      [{ type: 'input-ready', payload: {} }],
      [{ type: 'input-ready', payload: {} }],
    ]);
  });

  it('two of Tower\'s uploads: delivered with the line\'s text and the paths in order, logged with their number and no path; Press Enter compares with the line and both', async () => {
    const [a, b] = [upload(), upload(JPEG)];
    const { channel, pending, results, logs, lasts } = images();
    channel.take(line({ id: 1, text: 'what is\x1b in these', attachments: [b, a] }));
    expect(pending.map(p => [p.text, p.options.images])).toEqual([['what is in these', [b, a]]]);
    pending[0].resolve('written');
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'written' }]);
    expect(logs).toContainEqual({ level: 'INFO', message: expect.stringMatching(/^line 1 on term-1: written \(17 bytes removed=1 images=2, \d+ ms\)$/u) });
    expect(noPath(logs)).toBe(true);
    channel.take(frame('key', { id: 1, key: 'enter' }));
    await channel.settled();
    expect(lasts).toEqual([{ text: 'what is in these', pasted: false, images: 2 }]);
  });

  it('a line of images alone (no text; white space; control characters): taken with the text \'\', its images kept for Press Enter', async () => {
    for (const text of ['', '  \n\t ', '\x1b\x03']) {
      const a = upload();
      const { channel, pending, results, lasts } = images();
      channel.take(line({ id: 1, text, attachments: [a] }));
      expect(pending.map(p => [p.text, p.options.images])).toEqual([['', [a]]]);
      pending[0].resolve('written');
      await channel.settled();
      expect(results()).toEqual([{ id: 1, status: 'written' }]);
      channel.take(frame('key', { id: 1, key: 'enter' }));
      await channel.settled();
      expect(lasts).toEqual([{ text: '', pasted: false, images: 1 }]);
    }
  });

  it('Issue #2460: a document is no image: its path follows the text as "Attached: <path>", only the images are pasted, and Press Enter compares with what was written', async () => {
    const a = upload();
    const paper = upload(Buffer.from('%PDF-1.7\ninvented'), 'paper.pdf');
    const notes = upload(Buffer.from('# Notes\n'), 'notes.md');
    const { channel, pending, results, lasts, logs } = images();
    channel.take(line({ id: 1, text: 'read these', attachments: [paper, a, notes] }));
    const written = `read these\nAttached: ${paper}\nAttached: ${notes}`;
    expect(pending.map(p => [p.text, p.options.images])).toEqual([[written, [a]]]);
    pending[0].resolve('written');
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'written' }]);
    expect(noPath(logs)).toBe(true);
    channel.take(frame('key', { id: 1, key: 'enter' }));
    await channel.settled();
    expect(lasts).toEqual([{ text: written, pasted: false, images: 1 }]);
  });

  it('Issue #2460: a line that is exactly 64 KiB once its document\'s path follows it is taken; its images take nothing of the limit', async () => {
    const paper = upload(Buffer.from('%PDF-1.7\ninvented'), 'paper.pdf');
    const text = 'x'.repeat(LINE_MAX_BYTES - Buffer.byteLength(`\nAttached: ${paper}`));
    const { channel, pending } = images();
    channel.take(line({ id: 1, text, attachments: [paper, upload()] }));
    expect(pending.map(p => Buffer.byteLength(p.text))).toEqual([LINE_MAX_BYTES]);
  });

  it('Issue #2460: a line of a document alone is an ordinary line, "Attached: <path>", with no images to paste', async () => {
    const paper = upload(Buffer.from('%PDF-1.7\ninvented'), 'paper.pdf');
    const { channel, pending } = images();
    channel.take(line({ id: 1, text: '', attachments: [paper] }));
    expect(pending.map(p => p.text)).toEqual([`Attached: ${paper}`]);
    expect(pending[0].options).not.toHaveProperty('images');
  });

  it('a line without images is delivered as before: no images passed, and Press Enter compares with its text alone', async () => {
    const { channel, pending, lasts } = images();
    channel.take(line({ id: 1, text: 'plain', attachments: [] }));
    expect(pending[0].options).not.toHaveProperty('images');
    pending[0].resolve('written');
    await channel.settled();
    channel.take(frame('key', { id: 1, key: 'enter' }));
    await channel.settled();
    expect(lasts).toEqual([{ text: 'plain', pasted: false }]);
  });

  const REJECTED: Array<[string, () => { text?: string; attachments: unknown[] }]> = [
    ['a file of the route\'s name in another folder', () => {
      const other = fs.mkdtempSync(path.join(state, 'other-'));
      const file = path.join(other, routeName());
      fs.writeFileSync(file, PNG);
      return { attachments: [file] };
    }],
    ['a link in the folder, named as the route names its files, to an upload', () => {
      const link = path.join(dir, routeName());
      fs.symlinkSync(upload(), link);
      return { attachments: [link] };
    }],
    ['an image in the folder not named as the route names its files', () => {
      upload();
      fs.writeFileSync(path.join(dir, 'photo.png'), PNG);
      return { attachments: [path.join(dir, 'photo.png')] };
    }],
    ['an empty file named as the route\'s', () => {
      upload();
      const file = path.join(dir, routeName());
      fs.writeFileSync(file, '');
      return { attachments: [file] };
    }],
    ['a file named .png whose bytes are a JPEG', () => {
      const file = path.join(dir, routeName('png'));
      fs.renameSync(upload(JPEG), file);
      return { attachments: [file] };
    }],
    // From its state folder, not the working directory: on Windows the two may be on different drives,
    // where `path.relative` answers the absolute path.
    ['an upload named by a relative path', () => ({ attachments: [path.relative(state, upload())] })],
    [`${LINE_IMAGES_MAX + 1} uploads`, () => ({ attachments: Array.from({ length: LINE_IMAGES_MAX + 1 }, () => upload()) })],
    ['an entry that is not a string', () => ({ attachments: [upload(), 42] })],
    ['an upload on a command line', () => ({ text: ' /model foo', attachments: [upload()] })],
    // Issue #2460: the text is within the limit; written with its document's path after it, it is not.
    ['text the document\'s path takes past 64 KiB', () => ({ text: 'x'.repeat(LINE_MAX_BYTES - 10), attachments: [upload(Buffer.from('%PDF-1.7'), 'paper.pdf')] })],
    ['an upload not Tower\'s with one that is gone', () => {
      const gone = upload();
      fs.unlinkSync(gone);
      return { attachments: [gone, '/etc/hosts'] };
    }],
  ];

  it.each(REJECTED)('%s: rejected, nothing delivered, no path logged (R2.2)', async (_why, make) => {
    const { text = 'what is in this', attachments } = make();
    const { channel, results, deliver, logs } = images();
    channel.take(line({ id: 3, text, attachments }));
    await channel.settled();
    expect(results()).toEqual([{ id: 3, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs.map(l => l.level)).toEqual(['WARN']);
    expect(noPath(logs)).toBe(true);
  });

  it('a terminal with no input profile: a line with Tower\'s own upload is rejected', async () => {
    const { channel, results, deliver } = images({ input: () => null });
    channel.take(line({ id: 1, text: 'x', attachments: [upload()] }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('an upload of Tower\'s that is gone (removed; its folder gone): image-missing, nothing delivered, said without a path', async () => {
    const kept = upload();
    const gone = upload();
    fs.unlinkSync(gone);
    const { channel, results, deliver, logs } = images();
    channel.take(line({ id: 1, text: 'x', attachments: [kept, gone] }));
    await channel.settled();
    fs.rmSync(dir, { recursive: true });
    channel.take(line({ id: 2, text: 'x', attachments: [kept] }));
    await channel.settled();
    // Each answer names which of its images are gone, by position (R5.4).
    expect(results()).toEqual([
      { id: 1, status: 'image-missing', missing: [1] },
      { id: 2, status: 'image-missing', missing: [0] },
    ]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs.map(l => l.message)).toContain('line 1 on term-1 image-missing (1 bytes images=2): an image is no longer on Tower');
    expect(noPath(logs)).toBe(true);
  });

  it('a check of the attachments that throws: rejected, answered once, logged by its code alone', async () => {
    const { channel, results, deliver, logs } = images({
      ownImage: () => {
        throw Object.assign(new Error(`EACCES: permission denied, open '${state}/paste-images'`), { code: 'EACCES' });
      },
    });
    channel.take(line({ id: 1, text: 'x', attachments: [upload()] }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(deliver).not.toHaveBeenCalled();
    expect(logs.map(l => l.message)).toEqual(['line 1 on term-1 rejected (1 bytes images=1): its attachments could not be checked (EACCES)']);
  });
});

describe('LineChannel: keys (plan phase 6)', () => {
  interface Press {
    key: PressedKey;
    last: LastLine | null;
    resolve(outcome: KeyOutcome): void;
    reject(err: unknown): void;
  }
  interface Watch {
    last: LastLine | null;
    options: WatchHandBackOptions;
    resolve(back: HandBack | null): void;
  }

  function keyHarness(overrides: Partial<LineChannelDeps> = {}) {
    const presses: Press[] = [];
    const watches: Watch[] = [];
    const press = vi.fn(
      (_session: LineSession, key: PressedKey, last: LastLine | null) =>
        new Promise<KeyOutcome>((resolve, reject) => presses.push({ key, last, resolve, reject })),
    );
    const watch = vi.fn(
      (_session: LineSession, last: LastLine | null, options: WatchHandBackOptions) =>
        new Promise<HandBack | null>(resolve => watches.push({ last, options, resolve })),
    );
    const base = harness({ press, watch, ...overrides });
    const keyResults = (): unknown[] => base.sent.filter(m => m.type === 'key-result').map(m => m.payload);
    return { ...base, presses, watches, press, watch, keyResults };
  }
  const key = (payload: unknown) => frame('key', payload);

  it('presses the key and answers its outcome, a refusal with what refused it (detail 5)', async () => {
    const { channel, presses, keyResults, logs } = keyHarness();
    channel.take(key({ id: 1, key: 'enter' }));
    channel.take(key({ id: 2, key: 'clear-composer' }));
    expect(presses.map(p => p.key)).toEqual(['enter', 'clear-composer']);
    presses[1].resolve({ status: 'not-ready', refusal: 'box-empty' });
    presses[0].resolve({ status: 'written' });
    await channel.settled();
    // Each answered when done, by its id.
    expect(keyResults()).toEqual([
      { id: 2, status: 'not-ready', refusal: 'box-empty' },
      { id: 1, status: 'written' },
    ]);
    expect(logs).toContainEqual({ level: 'INFO', message: expect.stringMatching(/^key 2 \(clear-composer\) on term-1: not-ready box-empty \(\d+ ms\)$/) });
  });

  it('a key while a line is pending is pressed too: the lock, not the channel, orders them', async () => {
    const { channel, pending, presses, keyResults, results } = keyHarness();
    channel.take(line({ id: 1, text: WORDS }));
    channel.take(key({ id: 1, key: 'escape' }));
    expect(presses).toHaveLength(1);
    presses[0].resolve({ status: 'busy' });
    await flush();
    expect(keyResults()).toEqual([{ id: 1, status: 'busy' }]);
    pending[0].resolve('written');
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'written' }]);
  });

  it('the last line written, and only one written, is what Press Enter and the hand-back compare with', async () => {
    const { channel, pending, presses } = keyHarness();
    channel.take(key({ id: 1, key: 'enter' }));
    expect(presses[0].last).toBeNull();
    presses[0].resolve({ status: 'not-ready', refusal: 'not-the-line' });
    channel.take(line({ id: 1, text: 'typed\x1b line' }));
    pending[0].resolve('written');
    await channel.settled();
    channel.take(line({ id: 2, text: 'refused line' }));
    pending[1].resolve('composer-busy');
    await channel.settled();
    channel.take(key({ id: 2, key: 'enter' }));
    expect(presses[1].last).toEqual({ text: 'typed line', pasted: false });
    presses[1].resolve({ status: 'written' });
    channel.take(line({ id: 3, text: 'with\ta tab' }));
    pending[2].resolve('interrupted');
    await channel.settled();
    channel.take(key({ id: 3, key: 'enter' }));
    expect(presses[2].last).toEqual({ text: 'with\ta tab', pasted: true });
    presses[2].resolve({ status: 'written' });
    await channel.settled();
  });

  it('a Stop written: watched, and the box holding text answered again with the same id (R7.3)', async () => {
    const { channel, presses, watches, keyResults, logs } = keyHarness();
    channel.take(key({ id: 4, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    expect(keyResults()).toEqual([{ id: 4, status: 'written' }]);
    expect(watches).toHaveLength(1);
    watches[0].resolve({ composerBusy: true, handedBack: true });
    await channel.settled();
    expect(keyResults()).toEqual([
      { id: 4, status: 'written' },
      { id: 4, status: 'written', composerBusy: true, handedBack: true },
    ]);
    expect(logs).toContainEqual({ level: 'INFO', message: 'key 4 on term-1: the box holds text after Stop, the line handed back' });
  });

  it('a Stop whose box stays empty: one answer; a Stop refused, Press Enter and Clear it: never watched', async () => {
    const { channel, presses, watches, keyResults, watch } = keyHarness();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    watches[0].resolve(null);
    channel.take(key({ id: 2, key: 'escape' }));
    presses[1].resolve({ status: 'not-ready', refusal: 'not-working' });
    channel.take(key({ id: 3, key: 'enter' }));
    presses[2].resolve({ status: 'written' });
    channel.take(key({ id: 4, key: 'clear-composer' }));
    presses[3].resolve({ status: 'written' });
    await channel.settled();
    expect(watch).toHaveBeenCalledTimes(1);
    expect(keyResults()).toEqual([
      { id: 1, status: 'written' },
      { id: 2, status: 'not-ready', refusal: 'not-working' },
      { id: 3, status: 'written' },
      { id: 4, status: 'written' },
    ]);
  });

  // The real run (2.1.346): a Stop during text, then within the watch a line and a Stop that Claude Code
  // handed back. The first Stop's watch saw that hand-back too and answered it late, as the box holding
  // text after the first Stop, 23 ms after the right answer: the page's notice was replaced by the wrong one.
  it('a later Stop ends an earlier Stop\'s watch: the earlier is never answered again, the later is', async () => {
    const { channel, presses, watches, keyResults } = keyHarness();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    expect(watches[0].options.stopped?.()).toBe(false);
    channel.take(key({ id: 2, key: 'escape' }));
    presses[1].resolve({ status: 'written' });
    await flush();
    expect(watches[0].options.stopped?.()).toBe(true);
    expect(watches[1].options.stopped?.()).toBe(false);
    // The earlier watch's reading came in after the later Stop (both saw the same hand-back): dropped.
    watches[0].resolve({ composerBusy: true, handedBack: false });
    watches[1].resolve({ composerBusy: true, handedBack: true });
    await channel.settled();
    expect(keyResults()).toEqual([
      { id: 1, status: 'written' },
      { id: 2, status: 'written' },
      { id: 2, status: 'written', composerBusy: true, handedBack: true },
    ]);
  });

  it('a line delivered after a Stop ends the Stop\'s watch: the box\'s text is that line\'s, not a hand-back', async () => {
    const { channel, presses, watches, pending, keyResults } = keyHarness();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    channel.take(line({ id: 1, text: WORDS }));
    expect(watches[0].options.stopped?.()).toBe(true);
    watches[0].resolve({ composerBusy: true, handedBack: false });
    pending[0].resolve('written');
    await channel.settled();
    expect(keyResults()).toEqual([{ id: 1, status: 'written' }]);
  });

  it('a line refused before delivery leaves the Stop\'s watch running', async () => {
    const { channel, presses, watches, keyResults } = keyHarness();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    channel.take(line({ id: 1, text: '   ' }));
    expect(watches[0].options.stopped?.()).toBe(false);
    watches[0].resolve({ composerBusy: true, handedBack: true });
    await channel.settled();
    expect(keyResults()).toEqual([{ id: 1, status: 'written' }, { id: 1, status: 'written', composerBusy: true, handedBack: true }]);
  });

  it('another connection to the same terminal: its Stop, or its line, ends this connection\'s watch', async () => {
    const session = { id: 'term-1' } as LineSession;
    const first = keyHarness({ session });
    const second = keyHarness({ session });
    first.channel.take(key({ id: 1, key: 'escape' }));
    first.presses[0].resolve({ status: 'written' });
    await flush();
    second.channel.take(key({ id: 1, key: 'escape' }));
    second.presses[0].resolve({ status: 'written' });
    await flush();
    expect(first.watches[0].options.stopped?.()).toBe(true);
    expect(second.watches[0].options.stopped?.()).toBe(false);
    first.channel.take(line({ id: 1, text: WORDS }));
    expect(second.watches[0].options.stopped?.()).toBe(true);
    first.watches[0].resolve(null);
    second.watches[0].resolve(null);
    first.pending[0].resolve('written');
    await Promise.all([first.channel.settled(), second.channel.settled()]);
  });

  it('a Stop on another terminal leaves this one\'s watch running', async () => {
    const first = keyHarness({ session: { id: 'term-1' } as LineSession });
    const other = keyHarness({ session: { id: 'term-2' } as LineSession });
    first.channel.take(key({ id: 1, key: 'escape' }));
    first.presses[0].resolve({ status: 'written' });
    await flush();
    other.channel.take(key({ id: 1, key: 'escape' }));
    other.presses[0].resolve({ status: 'written' });
    await flush();
    expect(first.watches[0].options.stopped?.()).toBe(false);
    first.watches[0].resolve(null);
    other.watches[0].resolve(null);
    await Promise.all([first.channel.settled(), other.channel.settled()]);
  });

  it('the connection closed: the watch is told to stop', async () => {
    const { channel, presses, watches } = keyHarness();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    expect(watches[0].options.stopped?.()).toBe(false);
    channel.close();
    expect(watches[0].options.stopped?.()).toBe(true);
    watches[0].resolve(null);
    await channel.settled();
  });

  it.each([
    ['an id of 0', { id: 0, key: 'escape' }, 0],
    ['no id', { key: 'escape' }, 0],
    ['no payload', null, 0],
    ['a key that is not one', { id: 5, key: 'ctrl-c' }, 5],
    ['no key', { id: 5 }, 5],
    ['the mode key (step 3)', { id: 5, key: 'shift-tab' }, 5],
  ])('%s: rejected, nothing pressed', async (_why, payload, id) => {
    const { channel, keyResults, press } = keyHarness();
    channel.take(key(payload));
    await channel.settled();
    expect(keyResults()).toEqual([{ id, status: 'rejected' }]);
    expect(press).not.toHaveBeenCalled();
  });

  it('a terminal with no input profile, or an agent that cannot be identified: rejected (detail 6)', async () => {
    for (const input of [() => null, () => { throw new Error('unreadable'); }]) {
      const { channel, keyResults, press } = keyHarness({ input });
      channel.take(key({ id: 1, key: 'escape' }));
      await channel.settled();
      expect(keyResults()).toEqual([{ id: 1, status: 'rejected' }]);
      expect(press).not.toHaveBeenCalled();
    }
  });

  it('a press that throws: not-writable, never written, logged; nothing watched', async () => {
    const { channel, presses, keyResults, logs, watch } = keyHarness();
    channel.take(key({ id: 6, key: 'escape' }));
    presses[0].reject(new Error('the mirror is gone'));
    await channel.settled();
    expect(keyResults()).toEqual([{ id: 6, status: 'not-writable' }]);
    expect(logs).toContainEqual({ level: 'ERROR', message: 'key 6 (escape) on term-1 failed: the mirror is gone' });
    expect(watch).not.toHaveBeenCalled();
  });

  it('a watch that throws: logged, and the Stop\'s one answer stands', async () => {
    const { channel, presses, keyResults, logs } = keyHarness({
      watch: async () => {
        throw new Error('the mirror is gone');
      },
    });
    channel.take(key({ id: 9, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await channel.settled();
    expect(keyResults()).toEqual([{ id: 9, status: 'written' }]);
    expect(logs).toContainEqual({ level: 'WARN', message: 'key 9 on term-1: the watch after Stop failed: the mirror is gone' });
  });

  it('a Stop written arms the interrupt watch once, before its answer; a Stop not written and the other keys never do (R7.5)', async () => {
    const order: string[] = [];
    const interrupted = vi.fn(() => order.push('armed'));
    const { channel, presses, watches, sent } = keyHarness({ interrupted, send: message => order.push(message.type) && sent.push(message) });
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    watches[0].resolve(null);
    expect(order).toEqual(['armed', 'key-result']);
    for (const outcome of [{ status: 'not-ready', refusal: 'not-working' }, { status: 'busy' }, { status: 'not-writable' }] as KeyOutcome[]) {
      channel.take(key({ id: 2, key: 'escape' }));
      presses.at(-1)!.resolve(outcome);
    }
    channel.take(key({ id: 3, key: 'enter' }));
    presses.at(-1)!.resolve({ status: 'written' });
    channel.take(key({ id: 4, key: 'clear-composer' }));
    presses.at(-1)!.resolve({ status: 'written' });
    await channel.settled();
    expect(interrupted).toHaveBeenCalledTimes(1);
  });

  it('an interrupt watch that throws is logged; the Stop is still answered and watched for its hand-back', async () => {
    const { channel, presses, watches, keyResults, logs } = keyHarness({
      interrupted: () => {
        throw new Error('no watch');
      },
    });
    channel.take(key({ id: 5, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    expect(keyResults()).toEqual([{ id: 5, status: 'written' }]);
    expect(watches).toHaveLength(1);
    watches[0].resolve(null);
    await channel.settled();
    expect(logs).toContainEqual({ level: 'WARN', message: 'key 5 on term-1: the interrupt watch was not armed: no watch' });
  });

  it('never logs the last line\'s text', async () => {
    const { channel, pending, presses, watches, logs } = keyHarness();
    channel.take(line({ id: 1, text: WORDS }));
    pending[0].resolve('written');
    await channel.settled();
    channel.take(key({ id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    watches[0].resolve({ composerBusy: true, handedBack: true });
    await channel.settled();
    for (const { message } of logs) expect(message).not.toContain('words');
  });
});

describe('LineChannel drafts (Issue #2260)', () => {
  function drafts(overrides: Partial<LineChannelDeps> = {}) {
    const takes: Array<{ request: TakeRequest; resolve(outcome: DraftOutcome): void; reject(err: unknown): void }> = [];
    const puts: Array<{ text: string; resolve(outcome: DraftOutcome): void; reject(err: unknown): void }> = [];
    const made = harness({
      take: (_session, request) => new Promise<DraftOutcome>((resolve, reject) => takes.push({ request, resolve, reject })),
      put: (_session, text) => new Promise<DraftOutcome>((resolve, reject) => puts.push({ text, resolve, reject })),
      ...overrides,
    });
    const answers = (): unknown[] => made.sent.filter(m => m.type === 'draft-result').map(m => m.payload);
    return { ...made, takes, puts, answers };
  }
  const draft = (payload: unknown) => frame('draft', payload);

  it('a take: what the view holds and put goes to takeDraft, and its outcome is the one answer', async () => {
    const { channel, takes, answers } = drafts();
    channel.take(draft({ id: 1, op: 'take', text: 'mine', put: `put\x1bearlier`, discard: 'theirs' }));
    expect(takes.map(t => t.request)).toEqual([{ own: 'mine', put: 'putearlier', discard: 'theirs' }]);
    takes[0].resolve({ status: 'taken', text: 'mine' });
    await channel.settled();
    expect(answers()).toEqual([{ id: 1, status: 'taken', text: 'mine' }]);
  });

  it('a put: its text as cleanLine leaves it goes to putDraft, answered once', async () => {
    const { channel, puts, answers } = drafts();
    channel.take(draft({ id: 2, op: 'put', text: `a\x1bb\x03c` }));
    expect(puts.map(p => p.text)).toEqual(['abc']);
    puts[0].resolve({ status: 'put' });
    await channel.settled();
    expect(answers()).toEqual([{ id: 2, status: 'put' }]);
  });

  it('a draft while a Stop\'s watch for its hand-back runs: busy, nothing read or written, and the hand-back answered as before drafts', async () => {
    const presses: Array<{ resolve(outcome: KeyOutcome): void }> = [];
    const watches: Array<{ options: WatchHandBackOptions; resolve(back: HandBack | null): void }> = [];
    const { channel, takes, puts, answers, sent } = drafts({
      press: () => new Promise<KeyOutcome>(resolve => presses.push({ resolve })),
      watch: (_session, _last, options) => new Promise<HandBack | null>(resolve => watches.push({ options, resolve })),
    });
    channel.take(frame('key', { id: 1, key: 'escape' }));
    presses[0].resolve({ status: 'written' });
    await flush();
    channel.take(draft({ id: 1, op: 'take', text: '' }));
    await flush();
    channel.take(draft({ id: 2, op: 'put', text: 'mine' }));
    await flush();
    expect(takes).toHaveLength(0);
    expect(puts).toHaveLength(0);
    expect(answers()).toEqual([{ id: 1, status: 'busy' }, { id: 2, status: 'busy' }]);
    expect(watches[0].options.stopped?.()).toBe(false);
    watches[0].resolve({ composerBusy: true, handedBack: true });
    await channel.settled();
    expect(sent.filter(m => m.type === 'key-result').map(m => m.payload)).toEqual([
      { id: 1, status: 'written' },
      { id: 1, status: 'written', composerBusy: true, handedBack: true },
    ]);
    // The watch over: a take goes to the box again.
    channel.take(draft({ id: 3, op: 'take', text: 'the line' }));
    expect(takes.map(t => t.request)).toEqual([{ own: 'the line' }]);
    takes[0].resolve({ status: 'taken', text: 'the line' });
    await channel.settled();
    expect(answers().at(-1)).toEqual({ id: 3, status: 'taken', text: 'the line' });
  });

  it('one draft at a time per connection: a second while one is pending is rejected', async () => {
    const { channel, takes, answers } = drafts();
    channel.take(draft({ id: 1, op: 'take', text: '' }));
    channel.take(draft({ id: 2, op: 'put', text: 'mine' }));
    expect(answers()).toEqual([{ id: 2, status: 'rejected' }]);
    takes[0].resolve({ status: 'empty' });
    await channel.settled();
    channel.take(draft({ id: 3, op: 'take', text: '' }));
    expect(takes).toHaveLength(2);
  });

  it('every malformed draft is rejected, nothing taken or put', async () => {
    const { channel, takes, puts, answers } = drafts();
    const bad: unknown[] = [
      { op: 'take', text: '' },
      { id: 0, op: 'take', text: '' },
      { id: 1, op: 'swap', text: '' },
      { id: 2, op: 'take' },
      { id: 3, op: 'take', text: '', put: 7 },
      { id: 4, op: 'take', text: '', discard: null },
      { id: 5, op: 'put', text: 'x'.repeat(LINE_MAX_BYTES + 1) },
      { id: 6, op: 'put', text: ' \x1b\t ' },
      null,
    ];
    for (const payload of bad) channel.take(draft(payload));
    await channel.settled();
    expect(answers()).toEqual([
      { id: 0, status: 'rejected' },
      { id: 0, status: 'rejected' },
      { id: 1, status: 'rejected' },
      { id: 2, status: 'rejected' },
      { id: 3, status: 'rejected' },
      { id: 4, status: 'rejected' },
      { id: 5, status: 'rejected' },
      { id: 6, status: 'rejected' },
      { id: 0, status: 'rejected' },
    ]);
    expect([...takes, ...puts]).toEqual([]);
  });

  it('a claim with no token, or a token that is not one: rejected', async () => {
    const { channel, takes, answers } = drafts();
    channel.take(draft({ id: 1, op: 'claim', text: '' }));
    channel.take(draft({ id: 2, op: 'claim', text: '', token: 'a b' }));
    channel.take(draft({ id: 3, op: 'take', text: '', token: 'x'.repeat(65) }));
    channel.take(draft({ id: 4, op: 'take', text: '', token: 7 }));
    await channel.settled();
    expect(answers()).toEqual([1, 2, 3, 4].map(id => ({ id, status: 'rejected' })));
    expect(takes).toEqual([]);
  });

  it('a take that empties the box is kept by its token: a claim on the same terminal gets it once, from memory, the box untouched', async () => {
    const session = { id: 'term-1' } as LineSession;
    const first = drafts({ session });
    first.channel.take(draft({ id: 1, op: 'take', text: '', token: 'tok-1' }));
    first.takes[0].resolve({ status: 'taken', text: 'lost in a dead second' });
    await first.channel.settled();
    // The answer went out, but suppose it never arrived: the page, connected again, claims it.
    const second = drafts({ session });
    second.channel.take(draft({ id: 1, op: 'claim', text: '', token: 'tok-1' }));
    await second.channel.settled();
    second.channel.take(draft({ id: 2, op: 'claim', text: '', token: 'tok-1' }));
    await second.channel.settled();
    expect(second.answers()).toEqual([{ id: 1, status: 'taken', text: 'lost in a dead second' }, { id: 2, status: 'empty' }]);
    expect([...second.takes, ...second.puts]).toEqual([]);
    // Another terminal never has it.
    const elsewhere = drafts();
    elsewhere.channel.take(draft({ id: 1, op: 'take', text: '', token: 'tok-2' }));
    elsewhere.takes[0].resolve({ status: 'taken', text: 'mine' });
    await elsewhere.channel.settled();
    const other = drafts({ session });
    other.channel.take(draft({ id: 1, op: 'claim', text: '', token: 'tok-2' }));
    await other.channel.settled();
    expect(other.answers()).toEqual([{ id: 1, status: 'empty' }]);
    for (const { message } of [...first.logs, ...second.logs]) {
      expect(message).not.toContain('dead second');
      expect(message).not.toContain('tok-1');
    }
  });

  it('a claim while its take still runs waits for it, even on the same connection, and is not refused as pending', async () => {
    const { channel, takes, answers } = drafts();
    channel.take(draft({ id: 1, op: 'take', text: '', token: 'tok-1' }));
    channel.take(draft({ id: 2, op: 'claim', text: '', token: 'tok-1' }));
    await flush();
    expect(answers()).toEqual([]);
    takes[0].resolve({ status: 'taken', text: 'half a thought' });
    await channel.settled();
    expect(answers()).toEqual([
      { id: 1, status: 'taken', text: 'half a thought' },
      { id: 2, status: 'taken', text: 'half a thought' },
    ]);
  });

  it('only a take that emptied the box is kept; and a kept draft is dropped at its time limit', async () => {
    vi.useFakeTimers();
    try {
      const session = { id: 'term-1' } as LineSession;
      const { channel, takes, answers } = drafts({ session });
      channel.take(draft({ id: 1, op: 'take', text: '', token: 'differs' }));
      takes[0].resolve({ status: 'differs', text: 'theirs' });
      await channel.settled();
      channel.take(draft({ id: 2, op: 'take', text: '', token: 'late' }));
      takes[1].resolve({ status: 'taken', text: 'kept a while' });
      await channel.settled();
      await vi.advanceTimersByTimeAsync(DRAFT_KEPT_MS);
      channel.take(draft({ id: 3, op: 'claim', text: '', token: 'differs' }));
      channel.take(draft({ id: 4, op: 'claim', text: '', token: 'late' }));
      await channel.settled();
      expect(answers().slice(2)).toEqual([{ id: 3, status: 'empty' }, { id: 4, status: 'empty' }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a terminal with no input profile: rejected, its box untouched', async () => {
    const { channel, takes, puts, answers } = drafts({ input: () => null });
    channel.take(draft({ id: 1, op: 'take', text: '' }));
    channel.take(draft({ id: 2, op: 'put', text: 'mine' }));
    expect(answers()).toEqual([{ id: 1, status: 'rejected' }, { id: 2, status: 'rejected' }]);
    expect([...takes, ...puts]).toEqual([]);
  });

  it('a take that throws: busy; a put that throws: dropped; each answered once, and the next draft taken', async () => {
    const { channel, takes, puts, answers, logs } = drafts();
    channel.take(draft({ id: 1, op: 'take', text: '' }));
    takes[0].reject(new Error('boom'));
    await channel.settled();
    channel.take(draft({ id: 2, op: 'put', text: 'mine' }));
    puts[0].reject(new Error('boom'));
    await channel.settled();
    expect(answers()).toEqual([{ id: 1, status: 'busy' }, { id: 2, status: 'dropped' }]);
    expect(logs.filter(l => l.level === 'ERROR').map(l => l.message)).toEqual(['draft 1 (take) on term-1 failed: boom', 'draft 2 (put) on term-1 failed: boom']);
    channel.take(draft({ id: 3, op: 'take', text: '' }));
    expect(takes).toHaveLength(2);
  });

  it('no draft\'s text in any log: its id, op, status, length and time only', async () => {
    const { channel, takes, puts, logs } = drafts();
    channel.take(draft({ id: 1, op: 'take', text: WORDS, put: WORDS, discard: WORDS }));
    takes[0].resolve({ status: 'differs', text: WORDS });
    await channel.settled();
    channel.take(draft({ id: 2, op: 'put', text: WORDS }));
    puts[0].resolve({ status: 'put' });
    await channel.settled();
    channel.take(draft({ id: 3, op: 'put', text: `${WORDS}${'x'.repeat(LINE_MAX_BYTES)}` }));
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(logs.every(l => !l.message.includes(WORDS))).toBe(true);
    expect(logs.map(l => l.message.replace(/\d+ ms/u, 'N ms'))).toContain(`draft 2 (put) on term-1: put (${WORDS.length} bytes, N ms)`);
  });
});

describe('LineChannel on a Codex terminal (Spec 2414, R8.1)', () => {
  /** The channel with Codex's profile; every delivery, press, watch, take and put records the session's profile. */
  function codex(overrides: Partial<LineChannelDeps> = {}) {
    const profiles: Array<[string, unknown]> = [];
    const lasts: Array<LastLine | null> = [];
    const made = harness({
      input: () => CODEX_INPUT,
      deliver: async (session, _text) => {
        profiles.push(['deliver', session.input]);
        return 'written';
      },
      press: async (session, _key, last) => {
        profiles.push(['press', session.input]);
        lasts.push(last);
        return { status: 'written' };
      },
      watch: async session => {
        profiles.push(['watch', session.input]);
        return null;
      },
      take: async session => {
        profiles.push(['take', session.input]);
        return { status: 'empty' };
      },
      put: async session => {
        profiles.push(['put', session.input]);
        return { status: 'put' };
      },
      ...overrides,
    });
    const answers = (type: string): unknown[] => made.sent.filter(m => m.type === type).map(m => m.payload);
    return { ...made, profiles, lasts, answers };
  }

  it('input-ready says it takes drafts and images', () => {
    const { channel, sent } = codex();
    channel.take(frame('line-hello', {}));
    expect(sent).toEqual([{ type: 'input-ready', payload: { drafts: true, images: true } }]);
  });

  it("a line, a key and a draft reach the line path with Codex's profile", async () => {
    const { channel, profiles, answers } = codex();
    channel.take(line({ id: 1, text: 'hello codex' }));
    await channel.settled();
    channel.take(frame('key', { id: 2, key: 'enter' }));
    await channel.settled();
    channel.take(frame('draft', { id: 3, op: 'take', text: '' }));
    await channel.settled();
    channel.take(frame('draft', { id: 4, op: 'put', text: 'a draft' }));
    await channel.settled();
    expect(profiles).toEqual([['deliver', CODEX_INPUT], ['press', CODEX_INPUT], ['take', CODEX_INPUT], ['put', CODEX_INPUT]]);
    expect(answers('line-result')).toEqual([{ id: 1, status: 'written' }]);
    expect(answers('key-result')).toEqual([{ id: 2, status: 'written' }]);
  });

  it("Press Enter compares with the line as Codex may show it: its placeholder past 1,000 characters (R6.1), whatever Claude Code's rule says", async () => {
    const { channel, lasts } = codex();
    for (const [id, text] of [[1, 'x'.repeat(1_000)], [3, 'y'.repeat(1_001)]] as const) {
      channel.take(line({ id, text }));
      await channel.settled();
      channel.take(frame('key', { id: id + 1, key: 'enter' }));
      await channel.settled();
    }
    expect(lasts).toEqual([{ text: 'x'.repeat(1_000), pasted: false }, { text: 'y'.repeat(1_001), pasted: true }]);
  });

  it('a 1,000-character line ending in an @ word crosses the placeholder threshold after framing', async () => {
    const { channel, lasts } = codex();
    const text = 'x'.repeat(995) + ' @abc';
    expect(text).toHaveLength(1_000);
    channel.take(line({ id: 1, text }));
    await channel.settled();
    channel.take(frame('key', { id: 2, key: 'enter' }));
    await channel.settled();
    expect(lasts).toEqual([{ text, pasted: true }]);
  });

  it('a Stop that was written is answered once, and no hand-back is watched for: Codex puts nothing back (R5.5)', async () => {
    const interrupted = vi.fn();
    const { channel, profiles, answers } = codex({ interrupted });
    channel.take(frame('key', { id: 1, key: 'escape' }));
    await channel.settled();
    expect(answers('key-result')).toEqual([{ id: 1, status: 'written' }]);
    expect(profiles.map(([what]) => what)).toEqual(['press']);
    // Tower's own watch decides by the agent's harness: it acts on Claude Code's terminals only.
    expect(interrupted).toHaveBeenCalledTimes(1);
  });

  it("Claude Code's profile still watches for its hand-back after a Stop", async () => {
    const { channel, profiles } = codex({ input: () => CLAUDE_INPUT });
    channel.take(frame('key', { id: 1, key: 'escape' }));
    await channel.settled();
    expect(profiles).toEqual([['press', CLAUDE_INPUT], ['watch', CLAUDE_INPUT]]);
  });

  it('a terminal with no input profile: refused, the log saying its terminal is no agent of a program that takes input', async () => {
    const { channel, results, profiles, logs } = codex({ input: () => null });
    channel.take(line({ id: 1, text: 'hello' }));
    await channel.settled();
    expect(results()).toEqual([{ id: 1, status: 'rejected' }]);
    expect(profiles).toEqual([]);
    expect(logs).toContainEqual({ level: 'WARN', message: 'line 1 on term-1 rejected (5 bytes): its terminal is not an agent of a program that takes input from the view' });
  });
});
