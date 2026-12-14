/**
 * Spec 2303: when a decisions file's list is stored in the Attention log. An injected clock and a
 * stand-in store; what is stored is `spec-2303-attention-log.test.ts`'s.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import type { RecordListOptions } from '../db/attention-log.js';
import type { LoggedList } from '../servers/decisions/logged-list.js';
import { AttentionRecorder, NO_FILE_VERSION, SETTLE_MS } from '../servers/decisions/recorder.js';

const WS = '/w/shop';

let now: number;
let stored: Array<{ ws: string; ids: string[]; options: RecordListOptions }>;
let warnings: string[];
let failure: Error | null;
let recorder: AttentionRecorder;

beforeEach(() => {
  now = 10_000;
  stored = [];
  warnings = [];
  failure = null;
  recorder = new AttentionRecorder({
    store: (ws: string, list: LoggedList, options: RecordListOptions) => {
      if (failure !== null) throw failure;
      stored.push({ ws, ids: list.items.map((item) => item.id), options });
    },
    now: () => now,
    warn: (message) => warnings.push(message),
  });
});

const file = (...ids: string[]) => `## Open\n\n${ids.map((id) => `### ${id} · PLANTED-WORDS?\n\n**Your word:** \`yes\``).join('\n\n')}\n`;

/** Read the file `after` ms on. */
function read(text: string | null, after = 0, ws = WS): void {
  now += after;
  recorder.seen(ws, text === null ? NO_FILE_VERSION : `sha:${text}`, text);
}

describe('Spec 2303 — a list is stored once the file has read the same for a second', () => {
  it('not at the first read, nor before the second is up; then once', () => {
    read(file('a-1'));
    read(file('a-1'), SETTLE_MS - 1);
    expect(stored).toEqual([]);
    read(file('a-1'), 1);
    expect(stored).toEqual([{ ws: WS, ids: ['a-1'], options: { now } }]);
    read(file('a-1'), 60_000);
    expect(stored).toHaveLength(1);
  });

  it('a half-written file starts the second again, and is never stored', () => {
    read(file('a-1', 'a-2'));
    read(file('a-1', 'a-2'), 2000);
    read(file('a-1'), 2000);
    read(file('a-1', 'a-2'), 500);
    read(file('a-1', 'a-2'), 999);
    expect(stored.map((s) => s.ids)).toEqual([['a-1', 'a-2']]);
    read(file('a-1', 'a-2'), 1);
    expect(stored.map((s) => s.ids)).toEqual([['a-1', 'a-2'], ['a-1', 'a-2']]);
  });

  it('two readers count as one, and each workspace for itself', () => {
    read(file('a-1'));
    read(file('b-1'), 0, '/w/other');
    read(file('a-1'), 500);
    read(file('a-1'), 500);
    expect(stored.map((s) => s.ws)).toEqual([WS]);
    read(file('b-1'), 0, '/w/other');
    expect(stored.map((s) => s.ws)).toEqual([WS, '/w/other']);
  });

  it('a missing file is an empty list, stored by the same rule', () => {
    read(null);
    read(null, SETTLE_MS);
    expect(stored).toEqual([{ ws: WS, ids: [], options: { now } }]);
  });

  it('a clock set back delays it by a second, not until the clock catches up', () => {
    read(file('a-1'));
    read(file('a-1'), -3_600_000);
    expect(stored).toEqual([]);
    read(file('a-1'), SETTLE_MS);
    expect(stored).toHaveLength(1);
  });
});

describe('Spec 2303 — a ruling is stored at once', () => {
  it('with its item named, and not again at the reads after it', () => {
    recorder.ruled(WS, `sha:${file('a-1')}`, file('a-1'), 'a-1');
    expect(stored).toEqual([{ ws: WS, ids: ['a-1'], options: { now, tabRuling: 'a-1' } }]);
    read(file('a-1'), 2000);
    expect(stored).toHaveLength(1);
  });

  it('is not undone by a read that began before it', () => {
    const before = file('a-1');
    const after = `${file('a-1')}yes\n`;
    read(before);
    read(before, 2000);
    recorder.ruled(WS, `sha:${after}`, after, 'a-1');
    read(before, 5);
    read(after, 2000);
    read(after, 2000);
    // The list before the ruling, the ruling, and the ruled file again: never the older one after it.
    expect(stored).toHaveLength(3);
    expect(stored.map((s) => s.options.tabRuling)).toEqual([undefined, 'a-1', undefined]);
  });
});

describe('Spec 2303 — a store that fails', () => {
  it('is said once, with nothing of an item, and tried at each read until it works', () => {
    failure = new Error('database or disk is full');
    read(file('a-1'));
    read(file('a-1'), SETTLE_MS);
    read(file('a-1'), 2000);
    expect(warnings).toEqual([`The Attention log of ${WS} could not be updated (database or disk is full); it is tried again at each read`]);
    failure = null;
    read(file('a-1'), 2000);
    expect(stored.map((s) => s.ids)).toEqual([['a-1']]);

    failure = new Error('database is locked');
    read(file('a-2'), 2000);
    read(file('a-2'), 2000);
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).not.toMatch(/PLANTED|a-1|a-2/);
  });

  it('at a ruling does not throw, and the next read stores it', () => {
    failure = new Error('database is locked');
    expect(() => recorder.ruled(WS, 'v1', file('a-1'), 'a-1')).not.toThrow();
    failure = null;
    recorder.seen(WS, 'v1', file('a-1'));
    expect(stored).toEqual([]);
    now += SETTLE_MS;
    recorder.seen(WS, 'v1', file('a-1'));
    expect(stored).toEqual([{ ws: WS, ids: ['a-1'], options: { now } }]);
  });
});

describe('Spec 2303 — a removed workspace', () => {
  it('is forgotten, so one made again at its path with the same file is stored', () => {
    read(file('a-1'));
    read(file('a-1'), SETTLE_MS);
    recorder.forget(WS);
    read(file('a-1'), 2000);
    read(file('a-1'), SETTLE_MS);
    expect(stored).toHaveLength(2);
  });
});
