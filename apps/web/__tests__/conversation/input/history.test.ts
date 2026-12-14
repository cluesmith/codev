/**
 * Spec 2141 plan phase 8: the box's history and draft on the device (Spec 2136 R8.3, R8.4): the record,
 * its caps and expiry at their edges, the never-kept rules, two windows on one tab, both clear actions,
 * and storage that fails. Over a storage with a quota, on a controlled clock; the browser suite repeats
 * the main rows against real browser storage.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_RECORDS_MAX_UNITS,
  DRAFT_MAX_AGE_MS,
  HISTORY_ENTRY_MAX_CHARS,
  HISTORY_MAX_AGE_MS,
  HISTORY_MAX_ENTRIES,
  INPUT_STORAGE_PREFIX,
  RECORD_MAX_UNITS,
  TypingHistory,
  fitRecord,
  inputKey,
  parseRecord,
  resetHistoryPage,
  type InputRecord,
  type InputStorage,
} from '../../../src/conversation/input/history.js';

/** A storage holding at most `quota` UTF-16 code units of keys and values, as browsers count it. */
class QuotaStorage implements InputStorage {
  readonly items = new Map<string, string>();
  refuse = false;
  constructor(public quota = Infinity) {}

  get length(): number {
    return this.items.size;
  }

  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    if (this.refuse) throw new DOMException('refused', 'SecurityError');
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.refuse) throw new DOMException('refused', 'SecurityError');
    const used = this.used() - (this.items.has(key) ? key.length + this.items.get(key)!.length : 0);
    if (used + key.length + value.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.items.set(key, value);
  }

  removeItem(key: string): void {
    if (this.refuse) throw new DOMException('refused', 'SecurityError');
    this.items.delete(key);
  }

  used(): number {
    let total = 0;
    for (const [key, value] of this.items) total += key.length + value.length;
    return total;
  }

  record(key: string): InputRecord | null {
    return parseRecord(this.items.get(key) ?? null);
  }
}

const KEY = inputKey('/t/box', 'L1VzZXJz', 'architect');
const OTHER = inputKey('/t/box', 'L1VzZXJz', 'builder-1');
const START = Date.UTC(2026, 11, 11, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

let now = START;
const clock = () => now;

function stored(storage: QuotaStorage, key: string, record: Omit<InputRecord, 'v'>): void {
  storage.items.set(key, JSON.stringify({ v: 1, ...record }));
}

beforeEach(() => {
  now = START;
  resetHistoryPage();
});

describe('the record (R8.3)', () => {
  it('is kept per tab under the prefix, with its Tower path and workspace', () => {
    expect(KEY).toBe('codev.conversationInput.v1:/t/box|L1VzZXJz|architect');
    expect(inputKey('', 'w1', 'architect')).toBe(`${INPUT_STORAGE_PREFIX}|w1|architect`);
  });

  it('holds the lines sent and the draft, with the time of each and of the last write', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.add('Look at the failing test');
    now += 1_000;
    history.saveDraft('and then');
    expect(storage.record(KEY)).toEqual({
      v: 1,
      w: START + 1_000,
      history: [{ t: START, text: 'Look at the failing test' }],
      draft: { t: START + 1_000, text: 'and then' },
    });
    expect(new TypingHistory(KEY, storage, clock).draft()).toBe('and then');
  });

  it('a record with no history and no draft is removed', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.saveDraft('half typed');
    expect(storage.items.has(KEY)).toBe(true);
    history.saveDraft('');
    expect(storage.items.has(KEY)).toBe(false);
  });

  it('a line equal to the newest entry is kept once; equal lines apart are both kept', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    for (const line of ['one', 'one', 'two', 'one']) history.add(line);
    expect(storage.record(KEY)!.history.map(entry => entry.text)).toEqual(['one', 'two', 'one']);
    expect(history.entries()).toEqual(['one', 'two', 'one']);
  });

  it('at most 200 entries: the 201st drops the oldest', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    for (let index = 1; index <= HISTORY_MAX_ENTRIES; index += 1) history.add(`line ${index}`);
    expect(storage.record(KEY)!.history).toHaveLength(200);
    history.add('line 201');
    const kept = storage.record(KEY)!.history.map(entry => entry.text);
    expect(kept).toHaveLength(200);
    expect(kept[0]).toBe('line 2');
    expect(kept.at(-1)).toBe('line 201');
  });

  it('a line of 8,000 characters is kept; one of 8,001 is walked in memory but not kept', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    const longest = 'x'.repeat(HISTORY_ENTRY_MAX_CHARS);
    const tooLong = 'y'.repeat(HISTORY_ENTRY_MAX_CHARS + 1);
    history.add(longest);
    now += 1;
    history.add(tooLong);
    expect(storage.record(KEY)!.history.map(entry => entry.text)).toEqual([longest]);
    expect(history.entries()).toEqual([longest, tooLong]);
    // Not after a reload: memory is the page's.
    expect(new TypingHistory(KEY, storage, clock).entries()).toEqual([longest]);
  });

  it('an entry of exactly 30 days is kept; a millisecond older, it goes', () => {
    const storage = new QuotaStorage();
    stored(storage, KEY, { w: START, history: [{ t: START, text: 'old' }, { t: START + 1, text: 'newer' }], draft: null });
    now = START + HISTORY_MAX_AGE_MS;
    expect(new TypingHistory(KEY, storage, clock).entries()).toEqual(['old', 'newer']);
    now += 1;
    expect(new TypingHistory(KEY, storage, clock).entries()).toEqual(['newer']);
  });

  it('a draft of exactly 7 days is kept; a millisecond older, it goes', () => {
    const storage = new QuotaStorage();
    stored(storage, KEY, { w: START, history: [], draft: { t: START, text: 'last week' } });
    now = START + DRAFT_MAX_AGE_MS;
    expect(new TypingHistory(KEY, storage, clock).draft()).toBe('last week');
    now += 1;
    expect(new TypingHistory(KEY, storage, clock).draft()).toBe('');
  });

  it('expired records go when the page loads, and only this feature\'s keys are touched', () => {
    const storage = new QuotaStorage();
    stored(storage, OTHER, { w: START, history: [{ t: START, text: 'old' }], draft: null });
    stored(storage, KEY, { w: START, history: [{ t: START + 20 * DAY, text: 'recent' }], draft: { t: START, text: 'stale draft' } });
    storage.items.set(`${INPUT_STORAGE_PREFIX}not a record`, '{');
    storage.items.set('codev.conversationView.v1.fold', 'expanded');
    storage.items.set('somebody.else', 'x');
    now = START + 31 * DAY;
    new TypingHistory(KEY, storage, clock);
    expect(storage.items.has(OTHER)).toBe(false);
    expect(storage.items.has(`${INPUT_STORAGE_PREFIX}not a record`)).toBe(false);
    expect(storage.record(KEY)).toEqual({ v: 1, w: START, history: [{ t: START + 20 * DAY, text: 'recent' }], draft: null });
    expect(storage.items.get('codev.conversationView.v1.fold')).toBe('expanded');
    expect(storage.items.get('somebody.else')).toBe('x');
  });

  it('expired records go whenever a record is written, not only at load', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    stored(storage, OTHER, { w: START, history: [{ t: START, text: 'old' }], draft: null });
    now = START + 31 * DAY;
    history.add('now');
    expect(storage.items.has(OTHER)).toBe(false);
  });

  it('one record holds at most 64 KiB, key included: its oldest entries go to fit', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    const line = (index: number) => `${index}:${'z'.repeat(HISTORY_ENTRY_MAX_CHARS - 10)}`;
    for (let index = 0; index < 12; index += 1) {
      history.add(line(index));
      now += 1;
    }
    const raw = storage.items.get(KEY)!;
    expect(KEY.length + raw.length).toBeLessThanOrEqual(RECORD_MAX_UNITS);
    const kept = storage.record(KEY)!.history.map(entry => entry.text);
    expect(kept.at(-1)).toBe(line(11));
    expect(kept.length).toBeLessThan(12);
    expect(kept[0]).toBe(line(12 - kept.length));
  });

  it('fitting drops entries before the draft, and the draft last', () => {
    const big = 'd'.repeat(RECORD_MAX_UNITS);
    const record: InputRecord = { v: 1, w: START, history: [{ t: START, text: 'kept?' }], draft: { t: START, text: big } };
    expect(fitRecord(KEY, record)).toBeNull();
    const small: InputRecord = { v: 1, w: START, history: [{ t: START, text: 'x'.repeat(RECORD_MAX_UNITS - 50) }], draft: { t: START, text: 'draft' } };
    expect(fitRecord(KEY, small)!.record).toEqual({ v: 1, w: START, history: [], draft: { t: START, text: 'draft' } });
  });

  it('all records hold at most 512 KiB: the records written longest ago go to fit', () => {
    const storage = new QuotaStorage();
    const keys: string[] = [];
    // Nine records of about 57 KiB each (each within its own 64 KiB), written in order.
    for (let index = 0; index < 9; index += 1) {
      const key = inputKey('', 'w1', `tab-${index}`);
      keys.push(key);
      stored(storage, key, { w: START + index, history: [{ t: START + index, text: 'h'.repeat(7_000) }], draft: { t: START + index, text: 'f'.repeat(50_000) } });
    }
    now = START + 100;
    new TypingHistory(KEY, storage, clock).saveDraft('g'.repeat(60_000));
    let total = 0;
    for (const [key, value] of storage.items) if (key.startsWith(INPUT_STORAGE_PREFIX)) total += key.length + value.length;
    expect(total).toBeLessThanOrEqual(ALL_RECORDS_MAX_UNITS);
    expect(storage.items.has(KEY)).toBe(true);
    // The oldest went, and only as many as the total needed: everything after them stayed.
    const left = keys.map(key => storage.items.has(key));
    const firstLeft = left.indexOf(true);
    expect(firstLeft).toBeGreaterThan(0);
    expect(left.slice(firstLeft).every(Boolean)).toBe(true);
    expect(total + 57_000).toBeGreaterThan(ALL_RECORDS_MAX_UNITS);
  });
});

describe('the draft saved alone, at each change typed (Issue #2256)', () => {
  it('writes this tab\'s record without sweeping the others; the next ordinary write sweeps', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    // After the page's load sweep: a record expired since.
    stored(storage, OTHER, { w: START - 30 * DAY, history: [], draft: { t: START - 30 * DAY, text: 'expired' } });
    expect(history.saveDraft('half a thought', true)).toBe(false);
    expect(storage.record(KEY)!.draft).toEqual({ t: START, text: 'half a thought' });
    expect(storage.items.has(OTHER)).toBe(true);
    now += 1_000;
    history.saveDraft('half a thought, more');
    expect(storage.items.has(OTHER)).toBe(false);
  });

  it('refused for want of room: tried again with the sweep, which makes it, before memory', () => {
    const others: string[] = [];
    const storage = new QuotaStorage(0);
    for (let index = 0; index < 3; index += 1) {
      const key = inputKey('', 'w1', `tab-${index}`);
      others.push(key);
      stored(storage, key, { w: START + index, history: [{ t: START + index, text: 'h'.repeat(1_000) }], draft: null });
    }
    storage.quota = storage.used() + 200;
    const history = new TypingHistory(KEY, storage, clock);
    expect(history.saveDraft('d'.repeat(500), true)).toBe(false);
    expect(storage.record(KEY)!.draft!.text).toBe('d'.repeat(500));
    expect(others.map(key => storage.items.has(key))).toEqual([false, true, true]);
  });
});

describe('never kept (R8.4)', () => {
  const key = ['s', 'k-', 'a'.repeat(30)].join('');

  it('a line shaped like a credential is walked in memory and never stored', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.add('first');
    now += 1;
    history.add(`export KEY=${key}`);
    expect(storage.record(KEY)!.history.map(entry => entry.text)).toEqual(['first']);
    expect(history.entries()).toEqual(['first', `export KEY=${key}`]);
    expect(new TypingHistory(KEY, storage, clock).entries()).toEqual(['first']);
  });

  it('a line starting with a space is walked in memory and never stored', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.add(' quietly');
    expect(storage.items.has(KEY)).toBe(false);
    expect(history.entries()).toEqual([' quietly']);
  });

  it('a draft that becomes a credential takes the kept draft away', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.saveDraft('the key is');
    expect(storage.record(KEY)!.draft?.text).toBe('the key is');
    history.saveDraft(`the key is ${key}`);
    expect(storage.items.has(KEY)).toBe(false);
    history.saveDraft(' a leading space');
    expect(storage.items.has(KEY)).toBe(false);
  });

  it('a record written elsewhere with a never-kept entry is not walked from storage', () => {
    const storage = new QuotaStorage();
    stored(storage, KEY, { w: START, history: [{ t: START, text: key }, { t: START, text: 'fine' }], draft: null });
    expect(new TypingHistory(KEY, storage, clock).entries()).toEqual(['fine']);
  });
});

describe('two windows on one tab (R8.3)', () => {
  it('each reads fresh before every write, so neither loses the other\'s lines', () => {
    const storage = new QuotaStorage();
    const first = new TypingHistory(KEY, storage, clock);
    const second = new TypingHistory(KEY, storage, clock);
    first.add('from the first');
    now += 1;
    second.add('from the second');
    now += 1;
    first.add('first again');
    expect(storage.record(KEY)!.history.map(entry => entry.text)).toEqual(['from the first', 'from the second', 'first again']);
    expect(second.entries()).toEqual(['from the first', 'from the second', 'first again']);
  });

  it('a draft saved by one keeps the other\'s history', () => {
    const storage = new QuotaStorage();
    const first = new TypingHistory(KEY, storage, clock);
    const second = new TypingHistory(KEY, storage, clock);
    first.add('sent');
    second.saveDraft('typing');
    expect(storage.record(KEY)).toMatchObject({ history: [{ text: 'sent' }], draft: { text: 'typing' } });
  });
});

describe('clearing (R8.4)', () => {
  it('"Clear this tab\'s history and draft" removes this tab\'s key and what it holds in memory, nothing else', () => {
    const storage = new QuotaStorage();
    stored(storage, OTHER, { w: START, history: [{ t: START, text: 'other tab' }], draft: null });
    storage.items.set('codev.conversationView.v1.hideMessages', 'true');
    const history = new TypingHistory(KEY, storage, clock);
    history.add('mine');
    history.add(' not kept');
    history.saveDraft('draft');
    history.clear();
    expect(storage.items.has(KEY)).toBe(false);
    expect(history.entries()).toEqual([]);
    expect(storage.record(OTHER)!.history[0]!.text).toBe('other tab');
    expect(storage.items.get('codev.conversationView.v1.hideMessages')).toBe('true');
  });

  it('"Clear all typing history on this device" removes every key with the prefix, and every box\'s memory here', () => {
    const storage = new QuotaStorage();
    storage.items.set('codev.conversationView.v1.fold', 'collapsed');
    storage.items.set('elsewhere', 'kept');
    const mine = new TypingHistory(KEY, storage, clock);
    const other = new TypingHistory(OTHER, storage, clock);
    const detach = other.attach();
    mine.add('mine');
    other.add('theirs');
    other.add(' theirs, never kept');
    mine.clearAllTabs();
    expect([...storage.items.keys()].filter(key => key.startsWith(INPUT_STORAGE_PREFIX))).toEqual([]);
    expect(other.entries()).toEqual([]);
    expect(storage.items.get('codev.conversationView.v1.fold')).toBe('collapsed');
    expect(storage.items.get('elsewhere')).toBe('kept');
    detach();
  });

  it('clearing removes what was kept before storage failed, too', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.add('kept first');
    storage.quota = storage.used();
    expect(history.add('then not')).toBe(true);
    history.clear();
    expect(storage.items.has(KEY)).toBe(false);
    expect(history.entries()).toEqual([]);
  });
});

describe('storage that fails (R8.4)', () => {
  it('a full storage drops the records written longest ago, and the write is tried once more', () => {
    const storage = new QuotaStorage();
    stored(storage, OTHER, { w: START - 10, history: [{ t: START - 10, text: 'o'.repeat(2_000) }], draft: null });
    storage.items.set('somebody.else', 'x'.repeat(5_000));
    storage.quota = storage.used() + 10;
    const history = new TypingHistory(KEY, storage, clock);
    expect(history.add('a line that needs room')).toBe(false);
    expect(storage.items.has(OTHER)).toBe(false);
    expect(storage.record(KEY)!.history[0]!.text).toBe('a line that needs room');
    expect(storage.items.has('somebody.else')).toBe(true);
  });

  it('still refused after that: memory from then on, said once, and every line still walked', () => {
    const storage = new QuotaStorage();
    storage.items.set('somebody.else', 'x'.repeat(5_000));
    storage.quota = storage.used() + 10;
    const history = new TypingHistory(KEY, storage, clock);
    expect(history.add('first')).toBe(true);
    now += 1;
    expect(history.add('second')).toBe(false);
    expect(history.saveDraft('a draft')).toBe(false);
    expect(history.entries()).toEqual(['first', 'second']);
    expect(storage.items.has(KEY)).toBe(false);
  });

  it('storage that refuses every access works from memory and says so once', () => {
    const storage = new QuotaStorage();
    storage.refuse = true;
    const history = new TypingHistory(KEY, storage, clock);
    expect(history.draft()).toBe('');
    expect(history.saveDraft('typing')).toBe(true);
    expect(history.add('sent')).toBe(false);
    expect(history.entries()).toEqual(['sent']);
  });

  it('storage that stops answering mid-visit: the lines kept until then are still walked', () => {
    const storage = new QuotaStorage();
    const history = new TypingHistory(KEY, storage, clock);
    history.add('kept');
    storage.refuse = true;
    now += 1;
    expect(history.add('after')).toBe(true);
    expect(history.entries()).toEqual(['kept', 'after']);
  });

  it('no storage at all: the same', () => {
    const history = new TypingHistory(KEY, null, clock);
    expect(history.add('sent')).toBe(true);
    expect(history.add('again')).toBe(false);
    expect(history.entries()).toEqual(['sent', 'again']);
  });
});
