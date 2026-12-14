/**
 * Spec 2136, phase 2: reading a session record (R3.3–R3.7, SC1.8's Tower half, SC1.17's reader
 * cases). Records are invented and written to a temporary directory; `fixtures/large-record.ts`
 * writes the 50 MB one at test time.
 */

import {
  appendFileSync, chmodSync, mkdirSync, mkdtempSync, promises as fsp, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONVERSATION_WINDOW_BYTES,
  CONVERSATION_WINDOW_ITEMS,
  ConversationItemCounter,
  type ConversationEntry,
} from '@cluesmith/codev-types';
import { allowEntry } from '../allowlist.js';
import { conversationCounters } from '../counters.js';
import {
  decodeCursor,
  encodeCursor,
  RecordNotContainedError,
  RecordReaderRegistry,
  type RecordEvent,
  type RecordReader,
  type RecordReaderLimits,
  type RecordWindow,
} from '../record-reader.js';
import { writeLargeRecord, type LargeRecord } from './fixtures/large-record.js';

const SESSION = '3a9e8d7c-2136-4f6e-8b5a-0000000000b2';

/**
 * A pass-through `openSync` and `closeSync`: a hook run just before `openSync` opens a file and one just
 * after (to swap the file under it), and the descriptors open now with when each was opened (`held`),
 * with how long each closed one was held, in microseconds (`heldUs`): a count that works on Windows too.
 */
const fsHooks = vi.hoisted(() => ({
  beforeOpen: null as null | ((path: string) => void),
  afterOpen: null as null | ((path: string) => void),
  held: new Map<number, { path: string; at: bigint }>(),
  heldUs: [] as number[],
}));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const openSync = ((...args: Parameters<typeof actual.openSync>) => {
    const before = fsHooks.beforeOpen;
    fsHooks.beforeOpen = null;
    before?.(String(args[0]));
    const fd = actual.openSync(...args);
    fsHooks.held.set(fd, { path: String(args[0]), at: process.hrtime.bigint() });
    const hook = fsHooks.afterOpen;
    fsHooks.afterOpen = null;
    hook?.(String(args[0]));
    return fd;
  }) as typeof actual.openSync;
  const closeSync = ((fd: number) => {
    actual.closeSync(fd);
    const opened = fsHooks.held.get(fd);
    if (opened === undefined) return;
    fsHooks.held.delete(fd);
    fsHooks.heldUs.push(Number(process.hrtime.bigint() - opened.at) / 1_000);
  }) as typeof actual.closeSync;
  return { ...actual, default: { ...actual, openSync, closeSync }, openSync, closeSync };
});

/** The record's descriptors open now, by the reader's synchronous reads. */
function recordHeld(): number {
  return [...fsHooks.held.values()].filter(opened => opened.path === path).length;
}

let dir: string;
/** The Claude home the records live under, and the project folder holding them (R3.1). */
let home: string;
let project: string;
let path: string;
let logs: string[];
let registry: RecordReaderRegistry;
/** Every registry a test made, stopped after it so no file is left open (Windows cannot remove an open file's folder). */
let registries: RecordReaderRegistry[] = [];

/** A race staged by renaming over the record while it is open: impossible on Windows, which refuses that rename. */
const posixOnly = process.platform === 'win32' ? it.skip : it;
const at = '2026-12-09T00:00:00.000Z';
const prompt = (n: number | string, extra: Record<string, unknown> = {}) => ({ type: 'user', uuid: `p-${n}`, timestamp: at, cwd: '/work', message: { role: 'user', content: `Prompt ${n}` }, ...extra });
const reply = (n: number | string) => ({ type: 'assistant', uuid: `r-${n}`, timestamp: at, message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text: `Reply ${n}` }] } });
const request = (n: number) => ({ type: 'api-request', uuid: `a-${n}`, timestamp: at, body: 'b'.repeat(200) });
const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const lines = (...entries: object[]) => entries.map(line).join('');

function registryFor(limits: Partial<RecordReaderLimits> = {}): RecordReaderRegistry {
  registry = new RecordReaderRegistry({ log: (level, message) => logs.push(`${level} ${message}`), claudeHome: home, limits });
  registries.push(registry);
  return registry;
}

function readerFor(limits: Partial<RecordReaderLimits> = {}): RecordReader {
  return registryFor(limits).acquire(path, SESSION).reader;
}

function uuids(entries: readonly ConversationEntry[]): string[] {
  return entries.map(entry => entry.uuid);
}

/** A listener that keeps what it hears. */
function recorder(): { events: RecordEvent[]; entries: () => string[]; listener: (event: RecordEvent) => void } {
  const events: RecordEvent[] = [];
  return {
    events,
    entries: () => events.flatMap(event => (event.type === 'entries' ? uuids(event.entries) : [])),
    listener: event => events.push(event),
  };
}

function joined(result: ReturnType<RecordReader['follow']>) {
  if (!('joined' in result)) throw new Error(`expected to join, got ${JSON.stringify(result)}`);
  return result.joined;
}

function windowOf(result: RecordWindow | { refused: string }): RecordWindow {
  if ('refused' in result) throw new Error(`expected a window, got ${JSON.stringify(result)}`);
  return result;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2136-reader-')));
  home = join(dir, 'claude-home');
  project = join(home, 'projects', '-work-project');
  mkdirSync(project, { recursive: true });
  path = join(project, `${SESSION}.jsonl`);
  logs = [];
});

afterEach(() => {
  for (const made of registries) made.stopAll();
  registries = [];
  fsHooks.beforeOpen = null;
  fsHooks.afterOpen = null;
  fsHooks.heldUs.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('cursors', () => {
  it('round-trip, and anything else is not a cursor', () => {
    const cursor = { sessionId: SESSION, identity: { dev: 16777234n, ino: 123456789012n }, offset: 4096 };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    const signedDevice = { ...cursor, identity: { dev: -2n, ino: 7n } };
    expect(decodeCursor(encodeCursor(signedDevice))).toEqual(signedDevice);
    expect(decodeCursor('not a cursor')).toBeNull();
    expect(decodeCursor(Buffer.from('{"v":2}').toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from(JSON.stringify({ v: 1, s: SESSION, d: '1', i: '2', o: -1 })).toString('base64url'))).toBeNull();
    expect(decodeCursor(Buffer.from(JSON.stringify({ v: 1, s: SESSION, d: 'x', i: '2', o: 0 })).toString('base64url'))).toBeNull();
  });
});

describe('windows', () => {
  it('reads the latest window from the end and pages back to the start', async () => {
    const all: object[] = [];
    for (let n = 1; n <= 50; n += 1) all.push(prompt(n), request(n));
    writeFileSync(path, lines(...all));
    const reader = readerFor({ windowItems: 10, chunkBytes: 1024 });

    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(Array.from({ length: 10 }, (_, i) => `p-${41 + i}`));
    expect(window.hasEarlier).toBe(true);

    const seen = [...uuids(window.entries)];
    let earliest = window.earliest;
    for (let page = 0; page < 10; page += 1) {
      const before = windowOf(await reader.before(earliest));
      seen.unshift(...uuids(before.entries));
      earliest = before.earliest;
      if (!before.hasEarlier) break;
    }
    expect(seen).toEqual(Array.from({ length: 50 }, (_, i) => `p-${i + 1}`));
    const start = windowOf(await reader.before(earliest));
    expect(start.entries).toEqual([]);
    expect(start.hasEarlier).toBe(false);
  });

  it('pages back at most the limit asked for, never more than a window', async () => {
    writeFileSync(path, lines(...Array.from({ length: 30 }, (_, n) => prompt(n + 1))));
    const reader = readerFor({ windowItems: 10 });
    const window = await reader.window();
    const page = windowOf(await reader.before(window.earliest, 4));
    expect(uuids(page.entries)).toEqual(['p-17', 'p-18', 'p-19', 'p-20']);
    expect(page.hasEarlier).toBe(true);
    expect(uuids(windowOf(await reader.before(page.earliest, 4)).entries)).toEqual(['p-13', 'p-14', 'p-15', 'p-16']);
    expect(windowOf(await reader.before(window.earliest, 50)).entries).toHaveLength(10);
    for (const limit of [0, -1, 2.5]) await expect(reader.before(window.earliest, limit)).rejects.toThrow(RangeError);
  });

  it('bounds a window by the bytes of its entries as sent', async () => {
    writeFileSync(path, lines(...Array.from({ length: 20 }, (_, n) => prompt(n))));
    const size = Buffer.byteLength(JSON.stringify(allowEntry(prompt(10), 'x')));
    const reader = readerFor({ windowBytes: size * 3 + 1 });
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-17', 'p-18', 'p-19']);
    expect(window.hasEarlier).toBe(true);
  });

  it('always sends the newest entry, even when it alone passes the bounds', async () => {
    const huge = 'z'.repeat(2 * 1024 * 1024);
    writeFileSync(path, lines(prompt(1), reply(1), prompt('huge', { message: { role: 'user', content: huge } })));
    const reader = readerFor();
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-huge']);
    expect(window.hasEarlier).toBe(true);
    expect(uuids(windowOf(await reader.before(window.earliest)).entries)).toEqual(['p-1', 'r-1']);
  });

  it('reads an empty record as an empty window, and a missing one as an error', async () => {
    writeFileSync(path, '');
    const window = await readerFor().window();
    expect(window).toMatchObject({ entries: [], hasEarlier: false });
    registry.stopAll();
    rmSync(path);
    await expect(readerFor().window()).rejects.toThrow(/ENOENT/);
  });

  it('leaves out a last line still being written', async () => {
    writeFileSync(path, lines(prompt(1)) + line(prompt(2)).slice(0, 20));
    const reader = readerFor();
    expect(uuids((await reader.window()).entries)).toEqual(['p-1']);
  });

  it('reads lines longer than a chunk', async () => {
    writeFileSync(path, lines(prompt(1, { pad: 'q'.repeat(5000) }), prompt(2, { pad: 'q'.repeat(9000) }), prompt(3)));
    const reader = readerFor({ chunkBytes: 1024 });
    expect(uuids((await reader.window()).entries)).toEqual(['p-1', 'p-2', 'p-3']);
  });
});

/**
 * Lines as long as the cap and longer. The bounds here are counts, never times: the bytes copied from
 * one buffer to another, the largest buffer made, the longest text parsed, and the reads.
 */
describe('a very long line', () => {
  const CHUNK = 1024;
  const CAP = 64 * 1024;
  const LIMITS = { chunkBytes: CHUNK, maxLineBytes: CAP };
  /** `entry` as a line of exactly `bytes` bytes, its newline not counted. */
  const lineOf = (entry: object, bytes: number): string => {
    const bare = JSON.stringify({ ...entry, pad: '' }).length;
    return line({ ...entry, pad: 'q'.repeat(bytes - bare) });
  };
  const TOO_LARGE = { type: 'unknown', reason: 'too-large' };
  const tooLarge = (offset: number) => ({ type: 'assistant', uuid: `too-large-${offset}`, timestamp: '', message: { role: 'assistant', content: [TOO_LARGE] } });

  /** What is copied, made and parsed from here on. */
  function meter(): { copied: number; largest: number; parsed: number } {
    const seen = { copied: 0, largest: 0, parsed: 0 };
    const concat = Buffer.concat.bind(Buffer);
    const from = Buffer.from.bind(Buffer) as (...args: unknown[]) => Buffer;
    const alloc = Buffer.alloc.bind(Buffer) as (...args: unknown[]) => Buffer;
    const parse = JSON.parse.bind(JSON);
    const made = (buffer: Buffer): Buffer => {
      seen.largest = Math.max(seen.largest, buffer.length);
      return buffer;
    };
    vi.spyOn(Buffer, 'concat').mockImplementation(((...args: Parameters<typeof concat>) => {
      const joinedUp = concat(...args);
      seen.copied += joinedUp.length;
      return made(joinedUp);
    }) as typeof Buffer.concat);
    vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args[0] instanceof Uint8Array) seen.copied += args[0].length;
      return from(...args);
    }) as typeof Buffer.from);
    vi.spyOn(Buffer, 'alloc').mockImplementation(((...args: unknown[]) => made(alloc(...args))) as typeof Buffer.alloc);
    vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      seen.parsed = Math.max(seen.parsed, text.length);
      return parse(text, reviver);
    });
    return seen;
  }

  it('the cap: a line of exactly it is read, and one a byte longer is said to be too large, whichever way it is read', async () => {
    const before = line(prompt(1));
    const atCap = lineOf(prompt(2), CAP);
    writeFileSync(path, before);
    const reader = readerFor(LIMITS);
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    appendFileSync(path, atCap + lineOf(prompt(3), CAP + 1) + line(prompt(4)));
    reader.pollNow();
    const expected = ['p-2', `too-large-${before.length + atCap.length}`, 'p-4'];
    // Forward (the tail), backward (a window), and forward again (a catch-up): the same entries, so the
    // page, which draws an entry it holds once, never draws one of these twice.
    expect(heard.entries()).toEqual(expected);
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-1', ...expected]);
    expect(window.entries[2]).toEqual(tooLarge(before.length + atCap.length));
    const caught = joined(reader.follow(encodeCursor({ ...decodeCursor(window.cursor)!, offset: before.length }), () => {}));
    expect(uuids(caught.entries)).toEqual(expected);
  });

  it('backward, one just under the cap costs its own length: read once, joined once', async () => {
    writeFileSync(path, lineOf(prompt(1), CAP - 1) + line(prompt(2)));
    const size = statSync(path).size;
    const reader = readerFor(LIMITS);
    reader.pollNow();
    const reads = conversationCounters.recordReads;
    const seen = meter();
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-1', 'p-2']);
    expect(conversationCounters.recordReads - reads).toBe(Math.ceil(size / CHUNK));
    expect(window.bytesRead).toBe(size);
    expect(seen.copied).toBeLessThanOrEqual(CAP);
  });

  it('backward, one several times the cap is never joined or parsed, and the lines either side of it are read', async () => {
    const before = line(prompt(1));
    writeFileSync(path, before + lineOf(prompt(2), 5 * CAP) + line(prompt(3)));
    const size = statSync(path).size;
    const reader = readerFor(LIMITS);
    reader.pollNow();
    const reads = conversationCounters.recordReads;
    const seen = meter();
    const window = await reader.window();
    expect(window.entries.map(entry => entry.uuid)).toEqual(['p-1', `too-large-${before.length}`, 'p-3']);
    expect(conversationCounters.recordReads - reads).toBe(Math.ceil(size / CHUNK));
    expect(seen.largest).toBeLessThanOrEqual(CHUNK);
    expect(seen.copied).toBeLessThanOrEqual(CHUNK);
    expect(seen.parsed).toBeLessThanOrEqual(CHUNK);
    // Paging back meets it where it is.
    const page = windowOf(await reader.before(window.cursor, 1));
    expect(uuids(page.entries)).toEqual(['p-3']);
    expect(uuids(windowOf(await reader.before(page.earliest, 1)).entries)).toEqual([`too-large-${before.length}`]);
  });

  it('forward, one just under the cap, written a piece at a time, costs its own length', async () => {
    writeFileSync(path, line(prompt(0)));
    const reader = readerFor(LIMITS);
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const text = lineOf(prompt(1), CAP - 1);
    const seen = meter();
    for (let at = 0; at < text.length; at += 100) {
      appendFileSync(path, text.slice(at, at + 100));
      reader.pollNow();
      if (at + 100 < text.length) expect(reader.heldBytes).toBe(at + 100);
    }
    expect(heard.entries()).toEqual(['p-1']);
    expect(reader.heldBytes).toBe(0);
    expect(seen.copied).toBeLessThanOrEqual(CAP);
  });

  it('forward, one several times the cap and still being written is stepped over: nothing of it kept, said once when it ends', async () => {
    const before = line(prompt(0));
    writeFileSync(path, before);
    const reader = readerFor(LIMITS);
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const text = lineOf(prompt(1), 5 * CAP);
    const seen = meter();
    for (let at = 0; at < text.length - 1; at += 500) {
      appendFileSync(path, text.slice(at, Math.min(at + 500, text.length - 1)));
      reader.pollNow();
      expect(reader.heldBytes).toBeLessThanOrEqual(CAP);
      if (at > CAP) expect(reader.heldBytes).toBe(0);
    }
    expect(heard.events).toEqual([]);
    // It ends in the same write as the next line, which is read as any other.
    appendFileSync(path, `\n${line(prompt(2))}`);
    reader.pollNow();
    expect(heard.events).toHaveLength(1);
    expect(heard.entries()).toEqual([`too-large-${before.length}`, 'p-2']);
    expect(seen.largest).toBeLessThanOrEqual(CHUNK);
    expect(seen.copied).toBeLessThanOrEqual(CHUNK);
    expect(seen.parsed).toBeLessThanOrEqual(CHUNK);
    appendFileSync(path, line(prompt(3)));
    reader.pollNow();
    expect(heard.entries()).toEqual([`too-large-${before.length}`, 'p-2', 'p-3']);
  });

  it('forward, one found whole by a single poll is read in pieces, never at once', async () => {
    const before = line(prompt(0));
    writeFileSync(path, before);
    const reader = readerFor(LIMITS);
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const seen = meter();
    appendFileSync(path, lineOf(prompt(1), 5 * CAP) + line(prompt(2)));
    reader.pollNow();
    expect(heard.entries()).toEqual([`too-large-${before.length}`, 'p-2']);
    expect(heard.events).toHaveLength(1);
    expect(seen.largest).toBeLessThanOrEqual(CHUNK);
    expect(seen.copied).toBeLessThanOrEqual(CHUNK);
  });

  it('a growth read in pieces whose later piece cannot be read: what the earlier ones held is told, once', async () => {
    writeFileSync(path, line(prompt(0)));
    const reader = readerFor(LIMITS);
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    // Two whole lines in the first piece, the third ending in the second; the record goes before that one is read.
    appendFileSync(path, line(prompt(1)) + line(prompt(2)) + lineOf(prompt(3), CHUNK) + line(prompt(4)));
    let opens = 0;
    const onOpen = (): void => {
      opens += 1;
      if (opens === 2) unlinkSync(path);
      fsHooks.beforeOpen = onOpen;
    };
    fsHooks.beforeOpen = onOpen;
    expect(() => reader.pollNow()).toThrow(/ENOENT/);
    fsHooks.beforeOpen = null;
    expect(opens).toBe(2);
    expect(heard.entries()).toEqual(['p-1', 'p-2']);
  });

  it('a record opened while one is being written at its end holds nothing of it, and says it once it ends', async () => {
    const before = line(prompt(0));
    const text = lineOf(prompt(1), 5 * CAP);
    writeFileSync(path, before + text.slice(0, 4 * CAP));
    const reader = readerFor(LIMITS);
    const heard = recorder();
    const seen = meter();
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-0']);
    expect(reader.heldBytes).toBe(0);
    joined(reader.follow(window.cursor, heard.listener));
    appendFileSync(path, text.slice(4 * CAP) + line(prompt(2)));
    reader.pollNow();
    expect(heard.entries()).toEqual([`too-large-${before.length}`, 'p-2']);
    expect(seen.largest).toBeLessThanOrEqual(CHUNK);
    expect(seen.parsed).toBeLessThanOrEqual(CHUNK);
  });

  // One case per chunk size, each with a time of its own: in one test of 41 sizes they ran past its time on a
  // busy machine, and the test went on writing to the record of the tests after it (#2277).
  const CHUNK_SIZES = [...Array.from({ length: 20 }, (_, n) => n + 1), ...Array.from({ length: 21 }, (_, n) => 33 + 13 * n)];
  it.each(CHUNK_SIZES)('reads the same entries both ways, wherever lines and chunks end: %i bytes at a time', async chunkBytes => {
    // Lines of every length around a small cap, an empty one, and one that is not JSON, met by chunks of every size.
    const CAP_SMALL = 170;
    let text = '';
    const expected: string[] = [];
    for (let n = 0; n < 40; n += 1) {
      const bytes = 150 + ((n * 7) % 45);
      const long = lineOf(prompt(n), bytes);
      expected.push(bytes > CAP_SMALL ? `too-large-${text.length}` : `p-${n}`);
      text += long;
      if (n % 9 === 4) text += '\n';
      if (n % 11 === 6) text += 'not json\n';
    }
    writeFileSync(path, '');
    const reader = readerFor({ chunkBytes, maxLineBytes: CAP_SMALL });
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    for (let at = 0; at < text.length; at += 97) {
      appendFileSync(path, text.slice(at, at + 97));
      reader.pollNow();
    }
    expect(heard.entries()).toEqual(expected);
    expect(uuids((await reader.window()).entries)).toEqual(expected);
  });
});

describe('lines', () => {
  it('skips a complete line that is not a JSON object, counted and logged once without its text', async () => {
    writeFileSync(path, lines(prompt(1)) + 'not json at all\n[1,2]\n42\n"a string"\n\n' + lines(prompt(2)));
    const reader = readerFor();
    expect(uuids((await reader.window()).entries)).toEqual(['p-1', 'p-2']);
    expect(reader.counts.skippedLines).toBe(5);
    expect(logs.filter(entry => entry.includes('not a JSON object'))).toHaveLength(1);
    expect(logs.join('\n')).not.toContain('not json at all');
  });

  it('logs a line that is not a JSON object once per session, even after its reader stopped and was made again', async () => {
    writeFileSync(path, lines(prompt(1)) + 'not json\n');
    const made = registryFor();
    const first = made.acquire(path, SESSION);
    await first.reader.window();
    vi.useFakeTimers();
    first.release();
    vi.advanceTimersByTime(30_000);
    expect(made.size).toBe(0);
    const second = made.acquire(path, SESSION);
    expect(second.reader).not.toBe(first.reader);
    await second.reader.window();
    expect(second.reader.counts.skippedLines).toBe(1);
    expect(logs.filter(entry => entry.includes('not a JSON object'))).toEqual([
      `WARN conversation: skipped a line of 8 bytes that is not a JSON object in the record of session ${SESSION}`,
    ]);
    const otherSession = '9d8c7b6a-2136-4f00-8000-0000000000c3';
    const otherPath = join(project, `${otherSession}.jsonl`);
    writeFileSync(otherPath, 'not json either\n');
    await made.acquire(otherPath, otherSession).reader.window();
    expect(logs.filter(entry => entry.includes('not a JSON object'))).toHaveLength(2);
  });

  it('counts each line dropped by its reason', async () => {
    writeFileSync(path, lines(prompt(1), request(1), { type: 'zz-future', timestamp: at }, prompt(2, { isMeta: true })));
    const reader = readerFor();
    await reader.window();
    expect(Object.fromEntries(reader.counts.drops)).toEqual({ 'not-conversation': 1, 'unknown-type': 1, meta: 1 });
  });

  it('waits for the end of a line written in two parts', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const text = line(prompt(2));
    appendFileSync(path, text.slice(0, 15));
    reader.pollNow();
    expect(heard.events).toEqual([]);
    appendFileSync(path, text.slice(15));
    reader.pollNow();
    expect(heard.entries()).toEqual(['p-2']);
  });

  it('reports a misfit to its followers and logs it once per version and reason, without text', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const misfit = (n: number, version: string) => ({ type: 'user', uuid: `m-${n}`, timestamp: at, version, message: { role: 'user', content: 99 } });
    appendFileSync(path, lines(misfit(1, '2.1.340'), prompt(2), misfit(2, '2.1.340')));
    reader.pollNow();
    appendFileSync(path, lines(misfit(3, '2.1.341')));
    reader.pollNow();
    expect(heard.entries()).toEqual(['p-2']);
    expect(heard.events.filter(event => event.type === 'misfit')).toEqual([
      { type: 'misfit', misfit: { reason: 'message content is neither text nor a list of blocks', version: '2.1.340' } },
      { type: 'misfit', misfit: { reason: 'message content is neither text nor a list of blocks', version: '2.1.341' } },
    ]);
    expect(reader.counts.misfits).toBe(3);
    expect(logs.filter(entry => entry.includes('does not fit'))).toEqual([
      'WARN conversation: Claude Code 2.1.340 wrote an entry the view does not fit: message content is neither text nor a list of blocks',
      'WARN conversation: Claude Code 2.1.341 wrote an entry the view does not fit: message content is neither text nor a list of blocks',
    ]);
  });

  it('tells a window of a misfit it read, and of the newest version', async () => {
    writeFileSync(path, lines(prompt(1, { version: '2.1.339' }), { type: 'queue-operation', operation: 'shuffle', timestamp: at, version: '2.1.340' }, prompt(2, { version: '2.1.340' })));
    const reader = readerFor();
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-1', 'p-2']);
    expect(window.misfit).toEqual({ reason: 'unknown queue operation', version: '2.1.340' });
    expect(reader.version).toBe('2.1.340');
  });
});

describe('following the tail', () => {
  it('catches up from a cursor and joins the tail, with nothing lost or twice', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const window = await reader.window();

    appendFileSync(path, lines(prompt(2)));
    const first = recorder();
    const one = joined(reader.follow(window.cursor, first.listener));
    expect(uuids(one.entries)).toEqual(['p-2']);

    appendFileSync(path, lines(prompt(3)));
    const second = recorder();
    // The new follower's own poll tells the first of p-3; its catch-up from p-2's cursor holds p-3 too.
    const two = joined(reader.follow(one.cursor, second.listener));
    expect(first.entries()).toEqual(['p-3']);
    expect(uuids(two.entries)).toEqual(['p-3']);

    appendFileSync(path, lines(prompt(4), reply(4)));
    reader.pollNow();
    expect(first.entries()).toEqual(['p-3', 'p-4', 'r-4']);
    expect(second.entries()).toEqual(['p-4', 'r-4']);
    two.leave();
    appendFileSync(path, lines(prompt(5)));
    reader.pollNow();
    expect(second.entries()).toEqual(['p-4', 'r-4']);
    expect(first.entries()).toEqual(['p-3', 'p-4', 'r-4', 'p-5']);
  });

  it('delivers a queued line once across a reconnect between its enqueue and the line taken in', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const first = recorder();
    const window = await reader.window();
    const one = joined(reader.follow(window.cursor, first.listener));
    appendFileSync(path, lines({ type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'Also this.' }));
    reader.pollNow();
    const dropped = first.events.at(-1);
    if (dropped?.type !== 'entries') throw new Error('no entries');
    one.leave();

    // Reconnect, by the cursor of the last entries the page held.
    appendFileSync(path, lines(
      { type: 'queue-operation', operation: 'remove', timestamp: at, content: 'Also this.' },
      { type: 'attachment', uuid: 'q-1', timestamp: at, attachment: { type: 'queued_command', prompt: 'Also this.', origin: { kind: 'human' } } },
    ));
    const again = joined(reader.follow(dropped.cursor, recorder().listener));
    const held = [...window.entries, ...dropped.entries, ...again.entries];
    expect(held.map(entry => (entry.type === 'queue-operation' ? entry.operation : entry.uuid))).toEqual(['p-1', 'enqueue', 'remove', 'q-1']);
    expect(new Set(uuids(held)).size).toBe(held.length);
    const forward = new ConversationItemCounter('forward');
    for (const entry of held) forward.add(entry);
    expect(forward.count).toBe(2);
  });

  it('agrees with one read of the whole record, however reads and joins interleave', async () => {
    writeFileSync(path, '');
    const reader = readerFor({ chunkBytes: 64 });
    const followers: Array<{ heard: ReturnType<typeof recorder>; from: string[] }> = [];
    let cursor = (await reader.window()).cursor;
    const written: string[] = [];
    for (let step = 0; step < 30; step += 1) {
      const entry = step % 3 === 0 ? reply(step) : prompt(step);
      const text = line(entry);
      appendFileSync(path, text.slice(0, 10));
      if (step % 4 === 0) reader.pollNow();
      appendFileSync(path, text.slice(10));
      written.push(entry.uuid);
      if (step % 5 === 2) reader.pollNow();
      if (step % 7 === 3) {
        const heard = recorder();
        const result = joined(reader.follow(cursor, heard.listener));
        followers.push({ heard, from: [...uuids(result.entries)] });
        cursor = result.cursor;
      }
    }
    reader.pollNow();
    expect(followers.length).toBeGreaterThan(2);
    for (const { heard, from } of followers) {
      const all = [...from, ...heard.entries()];
      expect(new Set(all).size).toBe(all.length);
      expect(all).toEqual(written.slice(written.length - all.length));
    }
    expect(uuids((await reader.window()).entries)).toEqual(written);
  });

  it('answers too-far when more than a window lies after the cursor', async () => {
    writeFileSync(path, lines(prompt(0)));
    const reader = readerFor({ windowItems: 5 });
    const { cursor } = await reader.window();
    appendFileSync(path, lines(...Array.from({ length: 6 }, (_, n) => prompt(n + 1))));
    expect(reader.follow(cursor, () => {})).toEqual({ refused: 'too-far' });
    expect(reader.followerCount).toBe(0);

    const bytes = readerFor({ followMaxRecordBytes: 100 });
    const start = await bytes.window();
    appendFileSync(path, lines(prompt(7)));
    expect(bytes.follow(start.cursor, () => {})).toEqual({ refused: 'too-far' });
  });

  it('refuses a cursor for another session, file or place as stale, and anything else as invalid', async () => {
    writeFileSync(path, lines(prompt(1), prompt(2)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    const decoded = decodeCursor(cursor);
    if (decoded === null) throw new Error('no cursor');
    const stale = [
      encodeCursor({ ...decoded, sessionId: 'another-session' }),
      encodeCursor({ ...decoded, identity: { dev: decoded.identity.dev, ino: decoded.identity.ino + 1n } }),
      encodeCursor({ ...decoded, offset: decoded.offset + 10 }),
      encodeCursor({ ...decoded, offset: 5 }),
    ];
    for (const text of stale) {
      expect(reader.follow(text, () => {})).toEqual({ refused: 'stale' });
      expect(await reader.before(text)).toEqual({ refused: 'stale' });
    }
    expect(reader.follow('garbage', () => {})).toEqual({ refused: 'invalid' });
    expect(await reader.before('garbage')).toEqual({ refused: 'invalid' });
    expect(reader.followerCount).toBe(0);
  });
});

describe('a record that cannot be checked while it is followed', () => {
  it('a record removed: every follower is told it failed (ENOENT) and dropped, and one warning is logged', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    const first = recorder();
    const second = recorder();
    vi.useFakeTimers();
    joined(reader.follow(cursor, first.listener));
    joined(reader.follow(cursor, second.listener));
    unlinkSync(path);
    vi.advanceTimersByTime(600);
    for (const heard of [first, second]) {
      expect(heard.events.map(event => event.type)).toEqual(['failed']);
      expect((heard.events[0] as Extract<RecordEvent, { type: 'failed' }>).error).toMatchObject({ code: 'ENOENT' });
    }
    expect(reader.followerCount).toBe(0);
    // No follower left: nothing more is read or told.
    vi.advanceTimersByTime(600);
    expect(first.events).toHaveLength(1);
    expect(logs.filter(entry => entry.includes('cannot read the record'))).toEqual([
      `WARN conversation: cannot read the record of session ${SESSION} (ENOENT)`,
    ]);
  });

  const locked = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;
  locked('a record that can no longer be looked at: the follower is told it failed (EACCES)', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    const heard = recorder();
    vi.useFakeTimers();
    joined(reader.follow(cursor, heard.listener));
    chmodSync(project, 0o000);
    try {
      vi.advanceTimersByTime(600);
    } finally {
      chmodSync(project, 0o755);
    }
    expect(heard.events).toHaveLength(1);
    expect(heard.events[0]).toMatchObject({ type: 'failed', error: { code: 'EACCES' } });
    expect(reader.followerCount).toBe(0);
  });

  locked('a second failure after a follower joins again is warned about again: each episode once', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    vi.useFakeTimers();
    for (let episode = 0; episode < 2; episode += 1) {
      const heard = recorder();
      joined(reader.follow(cursor, heard.listener));
      chmodSync(project, 0o000);
      try {
        vi.advanceTimersByTime(600);
      } finally {
        chmodSync(project, 0o755);
      }
      expect(heard.events.map(event => event.type)).toEqual(['failed']);
    }
    expect(logs.filter(entry => entry.includes('cannot read the record'))).toEqual([
      `WARN conversation: cannot read the record of session ${SESSION} (EACCES)`,
      `WARN conversation: cannot read the record of session ${SESSION} (EACCES)`,
    ]);
  });

  it('learns the version as the record is opened, so a reader that only follows a cursor knows it', async () => {
    writeFileSync(path, lines(prompt(1, { version: '2.1.339' }), prompt(2, { version: '2.1.340' }), { type: 'x-unversioned', timestamp: at }));
    const cursor = (await readerFor().window()).cursor;
    const reader = readerFor();
    expect(reader.version).toBeUndefined();
    joined(reader.follow(cursor, () => {}));
    expect(reader.version).toBe('2.1.340');
  });

  it('learns it from whole lines only, when the newest that names one starts before the last chunk', async () => {
    const long = prompt(1, { version: '2.1.338' });
    writeFileSync(path, lines(long, { type: 'x', timestamp: at, pad: 'p'.repeat(40) }));
    const cursor = (await readerFor().window()).cursor;
    // A chunk that holds the last line and only the end of the first, whose version is not seen.
    const reader = readerFor({ chunkBytes: JSON.stringify({ type: 'x', timestamp: at, pad: 'p'.repeat(40) }).length + 20 });
    joined(reader.follow(cursor, () => {}));
    expect(reader.version).toBeUndefined();
  });
});

describe('a record that shrinks or is replaced (R3.5)', () => {
  it('raises reset when the file shrinks, drops its followers, and starts again from its end', async () => {
    writeFileSync(path, lines(prompt(1), prompt(2), prompt(3)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    joined(reader.follow(cursor, heard.listener));
    writeFileSync(path, lines(prompt('a')));
    reader.pollNow();
    expect(heard.events).toEqual([{ type: 'reset', reason: 'shrunk' }]);
    expect(reader.followerCount).toBe(0);
    expect(uuids((await reader.window()).entries)).toEqual(['p-a']);
    expect(reader.follow(cursor, () => {})).toEqual({ refused: 'stale' });
  });

  it('raises reset when the file is replaced, and reads the new one', async () => {
    writeFileSync(path, lines(prompt(1), prompt(2)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    joined(reader.follow(cursor, heard.listener));
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt('x'), prompt('y'), prompt('z')));
    renameSync(next, path);
    reader.pollNow();
    expect(heard.events).toEqual([{ type: 'reset', reason: 'replaced' }]);
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-x', 'p-y', 'p-z']);
    expect(reader.follow(cursor, () => {})).toEqual({ refused: 'stale' });
    expect(await reader.before(cursor)).toEqual({ refused: 'stale' });
    const after = recorder();
    joined(reader.follow(window.cursor, after.listener));
    appendFileSync(path, lines(prompt('w')));
    reader.pollNow();
    expect(after.entries()).toEqual(['p-w']);
  });

  /** The process's open file descriptors: counted where the system lists them (not on Windows). */
  const descriptors = process.platform === 'win32' ? it.skip : it;
  descriptors('settles on the new file before telling its followers, so one that reads again at once leaks nothing', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    const open = () => readdirSync(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd').length;
    const before = open();
    let again: Promise<RecordWindow> | undefined;
    joined(reader.follow(cursor, event => {
      if (event.type === 'reset') again = reader.window();
    }));
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt('x')));
    renameSync(next, path);
    reader.pollNow();
    if (again === undefined) throw new Error('no reset heard');
    expect(uuids((await again).entries)).toEqual(['p-x']);
    expect(open()).toBe(before);
  });

  // On Windows a file held open cannot be replaced by a rename (the replacement tests above failed with
  // EPERM there while the reader kept a handle): a reader following its record holds none between reads.
  descriptors('holds the record open only while it reads, never between reads', async () => {
    writeFileSync(path, lines(prompt(1)));
    const open = () => readdirSync(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd').length;
    const before = open();
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    expect(open()).toBe(before);
    joined(reader.follow(cursor, heard.listener));
    appendFileSync(path, lines(prompt(2)));
    reader.pollNow();
    expect(heard.entries()).toEqual(['p-2']);
    expect(open()).toBe(before);
    expect(uuids(windowOf(await reader.before(cursor)).entries)).toEqual(['p-1']);
    expect(open()).toBe(before);
  });

  // The same on every platform, Windows included (the test above reads /dev/fd), and how long each read
  // holds the record: the window a writer replacing it by rename could meet on Windows. The times go in
  // the test's `meta`, which the JSON report keeps (the Windows workflow uploads it).
  it('opens the record only for a read that finds it grown, and closes it before the poll returns', async ({ task }) => {
    writeFileSync(path, lines(prompt(0)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    joined(reader.follow(cursor, heard.listener));
    fsHooks.heldUs.length = 0;
    const openedBefore = conversationCounters.recordsOpened;
    const entry = (n: number) => line({ ...reply(n), message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text: `Reply ${n}. ${'word '.repeat(380)}` }] } });
    for (let n = 1; n <= 200; n += 1) {
      appendFileSync(path, entry(n));
      reader.pollNow();
      expect(recordHeld()).toBe(0);
    }
    expect(heard.entries()).toHaveLength(200);
    const grown = [...fsHooks.heldUs].sort((a, b) => a - b);
    expect(grown).toHaveLength(200);
    // One open per read that found the record grown, counted (SC1.1), and none for an idle poll.
    expect(conversationCounters.recordsOpened - openedBefore).toBe(200);
    for (let n = 0; n < 200; n += 1) reader.pollNow();
    expect(fsHooks.heldUs).toHaveLength(200);
    expect(conversationCounters.recordsOpened - openedBefore).toBe(200);
    const at = (q: number) => Math.round(grown[Math.min(grown.length - 1, Math.floor(q * grown.length))]);
    (task.meta as Record<string, unknown>).recordHeldUs = { platform: process.platform, reads: grown.length, median: at(0.5), p99: at(0.99), max: at(1) };

    // A window holds its own handle across its chunks, for the whole read: once per stream opening,
    // reset or page back, not each poll. Timed here over a record of about 400 KiB: an upper bound on
    // the hold, which is inside it. (That it is closed after is the descriptor test's, above.)
    const windowMs: number[] = [];
    for (let n = 0; n < 20; n += 1) {
      const started = performance.now();
      const window = await reader.window();
      windowMs.push(performance.now() - started);
      expect(window.entries.length).toBeGreaterThan(0);
    }
    windowMs.sort((a, b) => a - b);
    (task.meta as Record<string, unknown>).windowReadMs = { platform: process.platform, bytes: statSync(path).size, reads: windowMs.length, median: Number(windowMs[10].toFixed(2)), max: Number(windowMs[19].toFixed(2)) };
  });

  // The race the other way: Tower's read loses to a replacement made between its look and its read. No
  // handle is open then, so a rename over the record succeeds on Windows too.
  it('a poll that loses the race to a replacement made between its look and its read reads neither file, and the next poll resets onto the new one', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    joined(reader.follow(cursor, heard.listener));
    appendFileSync(path, lines(prompt(2)));
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt('x'), prompt('y')));
    fsHooks.beforeOpen = () => renameSync(next, path);
    reader.pollNow();
    expect(heard.events).toEqual([]);
    expect(recordHeld()).toBe(0);
    reader.pollNow();
    expect(heard.events).toEqual([{ type: 'reset', reason: 'replaced' }]);
    expect(uuids((await reader.window()).entries)).toEqual(['p-x', 'p-y']);
  });

  it('learns the version from a window, never from a page back', async () => {
    writeFileSync(path, lines(prompt(1, { version: '2.1.339' }), prompt(2, { version: '2.1.340' })));
    const reader = readerFor({ windowItems: 1 });
    const window = await reader.window();
    expect(reader.version).toBe('2.1.340');
    // As after a reset: nothing known, and a page back is the first read. Its newest entry is not the record's.
    reader.version = undefined;
    expect(uuids(windowOf(await reader.before(window.earliest)).entries)).toEqual(['p-1']);
    expect(reader.version).toBeUndefined();
    await reader.window();
    expect(reader.version).toBe('2.1.340');
  });

  it('learns the Claude Code version again after a reset', async () => {
    writeFileSync(path, lines(prompt(1, { version: '2.1.340' })));
    const reader = readerFor();
    await reader.window();
    expect(reader.version).toBe('2.1.340');
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt(2, { version: '2.1.341' })));
    renameSync(next, path);
    reader.pollNow();
    expect(reader.version).toBeUndefined();
    await reader.window();
    expect(reader.version).toBe('2.1.341');
    writeFileSync(path, lines({ type: 'api-request', timestamp: at, version: '2.1.342' }));
    reader.pollNow();
    await reader.window();
    expect(reader.version).toBe('2.1.342');
  });

  // Windows refuses to rename over a file that is open, so a replacement while a window holds the
  // record open cannot happen there: this race is POSIX's alone (the Windows run, 2026-12-10, EPERM).
  posixOnly('a window read from a file replaced meanwhile carries that file\'s identity, so its cursor is stale', async () => {
    writeFileSync(path, lines(prompt(1), prompt(2)));
    const reader = readerFor();
    const next = join(dir, 'next.jsonl');
    // The new file starts with the same lines, so the old window's end is a line boundary in it too.
    writeFileSync(next, lines(prompt(1), prompt(2), prompt(3)));
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      renameSync(next, path);
      reader.pollNow();
      return handle;
    });
    const window = await reader.window();
    expect(uuids(window.entries)).toEqual(['p-1', 'p-2']);
    expect(reader.follow(window.cursor, () => {})).toEqual({ refused: 'stale' });
    expect(await reader.before(window.earliest)).toEqual({ refused: 'stale' });
  });

  it('a window raced by a truncation reads what is there', async () => {
    writeFileSync(path, lines(prompt(1), prompt(2), prompt(3)));
    const reader = readerFor();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args: Parameters<typeof fsp.open>) => {
      writeFileSync(path, lines(prompt('t')));
      return open(...args);
    });
    expect(uuids((await reader.window()).entries)).toEqual(['p-t']);
  });

  it('gives up on a window, saying so, when the file keeps changing under it', async () => {
    writeFileSync(path, lines(prompt(1)));
    const elsewhere = join(dir, 'elsewhere.jsonl');
    writeFileSync(elsewhere, lines(prompt('e')));
    const reader = readerFor();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async () => open(elsewhere, 'r'));
    await expect(reader.window()).rejects.toThrow(`record of session ${SESSION} kept changing while its window was read`);
  });

  it('a window raced by a replacement reads the file that is there', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    await reader.window();
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt('n')));
    renameSync(next, path);
    expect(uuids((await reader.window()).entries)).toEqual(['p-n']);
  });
});

/** Symbolic links need a privilege on Windows; those cases run on POSIX. */
const links = process.platform === 'win32' ? it.skip : it;

describe('containment, every time the record is opened (R3.1)', () => {
  function outsideRecord(): string {
    const outside = join(dir, 'outside');
    mkdirSync(outside, { recursive: true });
    const target = join(outside, `${SESSION}.jsonl`);
    writeFileSync(target, lines(prompt('outside'), reply('outside')));
    return outside;
  }

  links('never reads a record replaced by a link that leads outside, and reads it again once it is back', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    const swap = join(project, 'swap.jsonl');
    symlinkSync(join(outsideRecord(), `${SESSION}.jsonl`), swap);
    renameSync(swap, path);
    expect(() => reader.pollNow()).toThrow(RecordNotContainedError);
    expect(heard.events).toEqual([{ type: 'reset', reason: 'replaced' }]);
    await expect(reader.window()).rejects.toThrow('is not inside Claude Code\'s projects directory (outside-projects)');
    expect(JSON.stringify(heard.events)).not.toContain('outside');

    const back = join(dir, 'back.jsonl');
    writeFileSync(back, lines(prompt('back')));
    renameSync(back, path);
    expect(uuids((await reader.window()).entries)).toEqual(['p-back']);
  });

  links('never reads a record whose project folder is replaced by a link that leads outside', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    joined(reader.follow((await reader.window()).cursor, heard.listener));
    renameSync(project, `${project}-old`);
    symlinkSync(outsideRecord(), project);
    expect(() => reader.pollNow()).toThrow(RecordNotContainedError);
    await expect(reader.window()).rejects.toThrow(RecordNotContainedError);
    expect(JSON.stringify(heard.events)).not.toContain('outside');
  });

  links('logs a tail that finds the record outside once, by its kind, and reads nothing', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    vi.useFakeTimers();
    joined(reader.follow(cursor, heard.listener));
    const swap = join(project, 'swap.jsonl');
    symlinkSync(join(outsideRecord(), `${SESSION}.jsonl`), swap);
    renameSync(swap, path);
    vi.advanceTimersByTime(600);
    expect(logs.filter(entry => entry.includes('cannot read the record'))).toEqual([
      `WARN conversation: cannot read the record of session ${SESSION} (RecordNotContained)`,
    ]);
    expect(JSON.stringify(heard.events)).not.toContain('outside');
  });

  links('never reads a record replaced by a link to another file inside, since its path no longer leads to itself', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    await reader.window();
    const otherProject = join(home, 'projects', '-other-project');
    mkdirSync(otherProject);
    writeFileSync(join(otherProject, `${SESSION}.jsonl`), lines(prompt('other')));
    const swap = join(project, 'swap.jsonl');
    symlinkSync(join(otherProject, `${SESSION}.jsonl`), swap);
    renameSync(swap, path);
    expect(() => reader.pollNow()).toThrow('(its path now leads elsewhere)');
  });

  // As above: on Windows no file can be swapped in while the reader holds the record open.
  posixOnly('never reads a file swapped in between its opening and the check', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    await reader.window();
    const next = join(dir, 'next.jsonl');
    writeFileSync(next, lines(prompt('n')));
    renameSync(next, path);
    const late = join(dir, 'late.jsonl');
    writeFileSync(late, lines(prompt('late')));
    fsHooks.afterOpen = () => renameSync(late, path);
    expect(() => reader.pollNow()).toThrow('(it changed while it was opened)');
    expect(uuids((await reader.window()).entries)).toEqual(['p-late']);
  });

  it('reads nothing from a path that is not inside the Claude home it was given', async () => {
    const outside = join(outsideRecord(), `${SESSION}.jsonl`);
    const made = registryFor();
    await expect(made.acquire(outside, SESSION).reader.window()).rejects.toThrow('(outside-projects)');
  });
});

describe('sharing and stopping (R3.3)', () => {
  it('shares one reader between two leases, and both hear the tail', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const other = registry.acquire(path, SESSION);
    expect(other.reader).toBe(reader);
    expect(registry.size).toBe(1);
    const { cursor } = await reader.window();
    const a = recorder();
    const b = recorder();
    joined(reader.follow(cursor, a.listener));
    joined(other.reader.follow(cursor, b.listener));
    appendFileSync(path, lines(prompt(2)));
    reader.pollNow();
    expect(a.entries()).toEqual(['p-2']);
    expect(b.entries()).toEqual(['p-2']);
    expect(() => registry.acquire(path, 'another-session')).toThrow(/another-session/);
  });

  it('keeps telling the others when one listener throws, and logs it without text', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const { cursor } = await reader.window();
    const heard = recorder();
    joined(reader.follow(cursor, () => { throw new TypeError('Prompt 2 broke me'); }));
    joined(reader.follow(cursor, heard.listener));
    appendFileSync(path, lines(prompt(2)));
    reader.pollNow();
    expect(heard.entries()).toEqual(['p-2']);
    expect(logs).toContain(`WARN conversation: a record listener of session ${SESSION} failed: TypeError`);
    expect(logs.join('\n')).not.toContain('Prompt 2');
  });

  it('checks the file every 150 ms while it has followers, and not after the last leaves', async () => {
    writeFileSync(path, lines(prompt(1)));
    const reader = readerFor();
    const heard = recorder();
    const { cursor } = await reader.window();
    vi.useFakeTimers();
    const follower = joined(reader.follow(cursor, heard.listener));
    appendFileSync(path, lines(prompt(2)));
    vi.advanceTimersByTime(149);
    expect(heard.entries()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(heard.entries()).toEqual(['p-2']);
    follower.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops 30 s after the last lease is released, unless leased again', () => {
    vi.useFakeTimers();
    writeFileSync(path, lines(prompt(1)));
    registryFor();
    const first = registry.acquire(path, SESSION);
    const second = registry.acquire(path, SESSION);
    first.release();
    first.release();
    vi.advanceTimersByTime(60_000);
    expect(registry.size).toBe(1);
    second.release();
    vi.advanceTimersByTime(29_999);
    expect(registry.size).toBe(1);
    const third = registry.acquire(path, SESSION);
    vi.advanceTimersByTime(60_000);
    expect(registry.size).toBe(1);
    expect(third.reader).toBe(first.reader);
    third.release();
    vi.advanceTimersByTime(30_000);
    expect(registry.size).toBe(0);
    expect(() => third.reader.pollNow()).toThrow(/stopped/);
    expect(registry.acquire(path, SESSION).reader).not.toBe(first.reader);
  });

});

describe('the 50 MB record (SC1.8, Tower half)', () => {
  let large: LargeRecord;

  beforeEach(() => {
    large = writeLargeRecord();
    home = large.home;
    path = large.path;
  });

  afterEach(() => {
    large.remove();
  });

  it('reads the latest window from the end, within its bounds, quickly', { timeout: 60_000 }, async ({ task }) => {
    registryFor();
    const reader = registry.acquire(path, large.sessionId).reader;
    const started = performance.now();
    const window = await reader.window();
    const elapsed = performance.now() - started;

    // Everything the record holds, read independently, forward.
    const all: ConversationEntry[] = [];
    let offset = 0;
    for (const text of readFileSync(path, 'utf8').split('\n')) {
      if (text !== '') {
        const result = allowEntry(JSON.parse(text) as Record<string, unknown>, `queue-${offset}`);
        if ('entry' in result) all.push(result.entry);
      }
      offset += Buffer.byteLength(text, 'utf8') + 1;
    }

    const counter = new ConversationItemCounter('backward');
    let bytes = 0;
    for (const entry of [...window.entries].reverse()) {
      counter.add(entry);
      bytes += Buffer.byteLength(JSON.stringify(entry), 'utf8');
    }
    expect(window.entries).toEqual(all.slice(all.length - window.entries.length));
    expect(counter.count).toBeLessThanOrEqual(CONVERSATION_WINDOW_ITEMS);
    expect(bytes).toBeLessThanOrEqual(CONVERSATION_WINDOW_BYTES);
    // The entry before the window would have passed a bound.
    const previous = all[all.length - window.entries.length - 1];
    expect(counter.count + counter.peek(previous) > CONVERSATION_WINDOW_ITEMS
      || bytes + Buffer.byteLength(JSON.stringify(previous), 'utf8') > CONVERSATION_WINDOW_BYTES).toBe(true);
    expect(window.hasEarlier).toBe(true);
    // The guard against reading the record forward is `bytesRead`. The time is SC1.8's: the whole page
    // opens within 2 s, so the window's read gets half of that. 200 ms was tighter than a shared
    // Windows runner holds (329 ms in run 48487633115); the time is reported either way.
    expect(window.bytesRead).toBeLessThan(large.bytes / 5);
    (task.meta as Record<string, unknown>).largeRecordWindowMs = { platform: process.platform, bytes: large.bytes, bytesRead: window.bytesRead, ms: Math.round(elapsed) };
    expect(elapsed).toBeLessThan(1000);

    // Paging back by cursor reaches the start, with no entry twice or missing.
    const paged = [...window.entries];
    let earliest = window.earliest;
    for (;;) {
      const page = windowOf(await reader.before(earliest));
      paged.unshift(...page.entries);
      earliest = page.earliest;
      if (!page.hasEarlier) break;
    }
    expect(paged).toEqual(all);

    // Catching up from the window's start gives the window; from further back, too far.
    const caught = joined(reader.follow(window.earliest, () => {}));
    expect(caught.entries).toEqual(window.entries);
    expect(caught.cursor).toBe(window.cursor);
    expect(reader.follow(windowOf(await reader.before(window.earliest)).earliest, () => {})).toEqual({ refused: 'too-far' });
  });
});
