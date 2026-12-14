/**
 * The box's history and draft, kept on the device (Spec 2136 R8.3, R8.4; Spec 2141 plan phase 8).
 *
 * In the browser's storage under `codev.conversationInput.v1:<tower path>|<workspace>|<tab id>` (the
 * key parts of the per-tab switch, R2.5), one record per tab:
 * `{ "v": 1, "w": <last write>, "history": [{ "t", "text" }], "draft": { "t", "text" } | null }`.
 *
 * - History: at most 200 entries of at most 8,000 characters (a longer line is sent, and walked in
 *   memory, but not kept); a line equal to the newest entry is kept once; entries older than 30 days go.
 * - Draft: saved as it changes (the box debounces it); gone after 7 days.
 * - One record at most 64 KiB, and all of this feature's records at most 512 KiB, in UTF-16 code units
 *   (a string's `length`), its key included. A record over its size loses its oldest entries, then its
 *   draft; over the total, the records written longest ago go.
 * - Expired entries and records go when the page loads and whenever a record is written. A record with
 *   no history and no draft is removed. A record that cannot be read is not this feature's to keep.
 * - Never kept (R8.4, `neverKept.ts`): such a line is walked in memory for the page's life, and no more.
 * - Two windows on one tab share the record: every write reads it fresh first, so neither loses the
 *   other's lines. A walk reads it fresh when it starts.
 * - Storage that fails a write is tried once more after the oldest records are dropped; then the box
 *   works from memory for the page's life, and says so once.
 *
 * Both clear actions touch only keys with this prefix.
 */

import { neverKept } from './neverKept.js';

export const INPUT_STORAGE_PREFIX = 'codev.conversationInput.v1:';

export const HISTORY_MAX_ENTRIES = 200;
export const HISTORY_ENTRY_MAX_CHARS = 8_000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const HISTORY_MAX_AGE_MS = 30 * DAY_MS;
export const DRAFT_MAX_AGE_MS = 7 * DAY_MS;
/** One record's size, key and value, in UTF-16 code units. */
export const RECORD_MAX_UNITS = 64 * 1024;
/** All of this feature's records together, keys and values, in UTF-16 code units. */
export const ALL_RECORDS_MAX_UNITS = 512 * 1024;

/** The part of `Storage` the history uses. */
export type InputStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export interface Kept {
  /** When it was written, in epoch ms. */
  t: number;
  text: string;
}

export interface InputRecord {
  v: 1;
  /** The record's last write, in epoch ms. */
  w: number;
  history: Kept[];
  draft: Kept | null;
}

/** This tab's key (R8.3). */
export function inputKey(towerPath: string, workspace: string, tabId: string): string {
  return `${INPUT_STORAGE_PREFIX}${towerPath}|${workspace}|${tabId}`;
}

/** The page's local storage, or null where the browser will not give it (it can throw on access). */
export function localInputStorage(): InputStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isKept(value: unknown): value is Kept {
  if (typeof value !== 'object' || value === null) return false;
  const { t, text } = value as Partial<Kept>;
  return typeof t === 'number' && Number.isFinite(t) && typeof text === 'string';
}

/** A record as stored, or null when the value is not one (absent, or not this shape). */
export function parseRecord(raw: string | null): InputRecord | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { v, w, history, draft } = value as Partial<InputRecord>;
  if (v !== 1 || typeof w !== 'number' || !Array.isArray(history) || !history.every(isKept)) return null;
  if (draft !== null && !isKept(draft)) return null;
  return { v: 1, w, history, draft };
}

/** Whether a line may be kept as a history entry. */
function mayKeep(text: string): boolean {
  return text.length <= HISTORY_ENTRY_MAX_CHARS && neverKept(text) === null && text.trim() !== '';
}

/**
 * The record with what has expired or may not be kept taken out: entries past 30 days, a draft past 7,
 * anything never kept, consecutive duplicates, and all but the newest 200 entries. Null when nothing is
 * left: the record is removed.
 */
export function pruneRecord(record: InputRecord, now: number): InputRecord | null {
  const history: Kept[] = [];
  for (const entry of record.history) {
    if (now - entry.t > HISTORY_MAX_AGE_MS || !mayKeep(entry.text)) continue;
    if (history.at(-1)?.text === entry.text) history[history.length - 1] = entry;
    else history.push(entry);
  }
  const draft = record.draft !== null && now - record.draft.t <= DRAFT_MAX_AGE_MS && draftMayBeKept(record.draft.text)
    ? record.draft
    : null;
  if (history.length === 0 && draft === null) return null;
  return { v: 1, w: record.w, history: history.slice(-HISTORY_MAX_ENTRIES), draft };
}

function draftMayBeKept(text: string): boolean {
  return text.trim() !== '' && neverKept(text) === null;
}

/** A record's size under its key, in UTF-16 code units. */
function sizeOf(key: string, value: string): number {
  return key.length + value.length;
}

/**
 * The record as it fits in 64 KiB under its key: its oldest entries dropped first, then its draft.
 * Null when nothing of it fits.
 */
export function fitRecord(key: string, record: InputRecord): { record: InputRecord; value: string } | null {
  let history = record.history;
  let draft = record.draft;
  for (;;) {
    if (history.length === 0 && draft === null) return null;
    const fitted: InputRecord = { v: 1, w: record.w, history, draft };
    const value = JSON.stringify(fitted);
    let excess = sizeOf(key, value) - RECORD_MAX_UNITS;
    if (excess <= 0) return { record: fitted, value };
    if (history.length === 0) {
      draft = null;
      continue;
    }
    // Drop as many of the oldest as the excess needs (each entry and its comma), then measure again.
    let drop = 0;
    while (drop < history.length && excess > 0) {
      excess -= JSON.stringify(history[drop]).length + 1;
      drop += 1;
    }
    history = history.slice(drop);
  }
}

/** Every key this feature holds in `storage`. */
function inputKeys(storage: InputStorage): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && key.startsWith(INPUT_STORAGE_PREFIX)) keys.push(key);
  }
  return keys;
}

/** This tab's record as stored now, expired parts taken out; null when there is none. Throws when storage does. */
function readRecord(storage: InputStorage, key: string, now: number): InputRecord | null {
  const record = parseRecord(storage.getItem(key));
  return record === null ? null : pruneRecord(record, now);
}

/**
 * Take out what has expired in every record of this feature but `except`, removing records with nothing
 * left and those that are not records. Returns the others' sizes and last writes, for the total. Throws
 * when storage does.
 */
function sweepOthers(storage: InputStorage, now: number, except: string | null): Array<{ key: string; size: number; w: number }> {
  const others: Array<{ key: string; size: number; w: number }> = [];
  for (const key of inputKeys(storage)) {
    if (key === except) continue;
    const raw = storage.getItem(key);
    const record = parseRecord(raw);
    const pruned = record === null ? null : pruneRecord(record, now);
    if (pruned === null) {
      storage.removeItem(key);
      continue;
    }
    let value = raw!;
    if (pruned.history.length !== record!.history.length || pruned.draft !== record!.draft) {
      const fitted = fitRecord(key, pruned);
      if (fitted === null) {
        storage.removeItem(key);
        continue;
      }
      value = fitted.value;
      try {
        storage.setItem(key, value);
      } catch {
        // Smaller than what it replaces; if even that is refused, the next write tries again.
        value = raw!;
      }
    }
    others.push({ key, size: sizeOf(key, value), w: pruned.w });
  }
  return others;
}

/** Take out what has expired in every record of this feature (the page's load). Storage failing changes nothing. */
export function sweepExpired(storage: InputStorage | null, now: number): void {
  if (storage === null) return;
  try {
    sweepOthers(storage, now, null);
  } catch {
    // Storage that cannot be read keeps nothing to sweep.
  }
}

/**
 * Write this tab's record (null: remove it), after sweeping every other, within the 512 KiB total (the
 * records written longest ago dropped to fit). A refused write is tried once more after dropping the
 * oldest records, as many as free the record's size. Whether it was stored.
 *
 * `sweep: false` writes this tab's record alone: the box saves its draft so at each change typed (Issue
 * #2256), where reading and parsing every tab's record each time would cost too much. A later write
 * sweeps.
 */
export function writeRecord(storage: InputStorage, key: string, record: InputRecord | null, now: number, sweep = true): boolean {
  try {
    const others = sweep ? sweepOthers(storage, now, key).sort((a, b) => a.w - b.w) : [];
    const fitted = record === null ? null : fitRecord(key, record);
    if (fitted === null) {
      storage.removeItem(key);
      return true;
    }
    const size = sizeOf(key, fitted.value);
    let total = others.reduce((sum, other) => sum + other.size, 0) + size;
    while (total > ALL_RECORDS_MAX_UNITS && others.length > 0) {
      const oldest = others.shift()!;
      storage.removeItem(oldest.key);
      total -= oldest.size;
    }
    try {
      storage.setItem(key, fitted.value);
      return true;
    } catch {
      let freed = 0;
      while (freed < size && others.length > 0) {
        const oldest = others.shift()!;
        storage.removeItem(oldest.key);
        freed += oldest.size;
      }
      storage.setItem(key, fitted.value);
      return true;
    }
  } catch {
    return false;
  }
}

/** The histories alive in this page, so clearing every tab's clears what each holds in memory. */
const alive = new Set<TypingHistory>();
/** The page's load has swept expired records once. */
let swept = false;

/**
 * One tab's history and draft, for its box. Kept entries are read from storage; entries never kept
 * (R8.4) are walked from memory for the page's life. Once storage fails, everything is in memory.
 */
export class TypingHistory {
  /** Lines walked but not kept: never kept, too long to keep, oldest first. */
  private inMemory: Kept[] = [];
  /** Everything, once storage has failed: the box works from memory. */
  private memory: InputRecord | null = null;
  private told = false;
  /** The draft as last written, so an unchanged one is not written again. */
  private lastDraft: string | null = null;
  /** The record as last read: what storage held, should it stop answering. */
  private lastRead: InputRecord | null = null;

  constructor(
    private readonly key: string,
    private readonly storage: InputStorage | null = localInputStorage(),
    private readonly clock: () => number = Date.now,
  ) {
    if (!swept) {
      swept = true;
      sweepExpired(storage, clock());
    }
  }

  /** Track this history while its box is mounted (clearing every tab's reaches it). */
  attach(): () => void {
    alive.add(this);
    return () => alive.delete(this);
  }

  /** This tab's draft when the box opens: '' when there is none. */
  draft(): string {
    const text = this.read()?.draft?.text ?? '';
    this.lastDraft = text;
    return text;
  }

  /** The lines to walk with Up and Down, oldest first: the kept ones read fresh, with those only in memory. */
  entries(): string[] {
    const kept = this.read()?.history ?? [];
    const merged = [...kept, ...this.inMemory].sort((a, b) => a.t - b.t);
    const texts: string[] = [];
    for (const entry of merged) if (texts.at(-1) !== entry.text) texts.push(entry.text);
    return texts.slice(-HISTORY_MAX_ENTRIES);
  }

  /**
   * A line sent, or one that came back into the history (R8.8). True when storage failed just now and
   * the box works from memory from here on: the box says so, once.
   */
  add(text: string): boolean {
    const now = this.clock();
    if (!mayKeep(text)) {
      if (text.trim() === '') return false;
      if (this.inMemory.at(-1)?.text === text) this.inMemory[this.inMemory.length - 1] = { t: now, text };
      else this.inMemory.push({ t: now, text });
      this.inMemory = this.inMemory.slice(-HISTORY_MAX_ENTRIES);
      return false;
    }
    return this.change(now, record => ({ ...record, history: [...record.history, { t: now, text }] }));
  }

  /**
   * The box's text as it stands, when it is the draft (the box debounces). A draft that may not be kept
   * (R8.4) removes the one kept. True as for `add`. `alone`: this tab's record is written alone
   * (`writeRecord`'s `sweep: false`, Issue #2256).
   */
  saveDraft(text: string, alone = false): boolean {
    const keep = draftMayBeKept(text) ? text : '';
    if (keep === this.lastDraft) return false;
    this.lastDraft = keep;
    const now = this.clock();
    return this.change(now, record => ({ ...record, draft: keep === '' ? null : { t: now, text: keep } }), !alone);
  }

  /** "Clear this tab's history and draft": this tab's key, and what it holds in memory. */
  clear(): void {
    this.forget();
    // Also when working from memory: what was kept before storage failed goes too.
    if (this.storage === null) return;
    try {
      this.storage.removeItem(this.key);
    } catch {
      // Storage that cannot be written holds nothing this page wrote.
    }
  }

  /** "Clear all typing history on this device", from this tab's box. */
  clearAllTabs(): void {
    TypingHistory.clearAll(this.storage);
  }

  /** What this history holds in memory, gone. */
  private forget(): void {
    this.inMemory = [];
    this.lastDraft = '';
    this.lastRead = null;
    if (this.memory !== null) this.memory = { v: 1, w: this.clock(), history: [], draft: null };
  }

  /**
   * The record as it stands: storage's, read fresh, or memory's once storage failed. Storage that stops
   * answering gives what it held when last read, so the lines kept until then are still walked.
   */
  private read(): InputRecord | null {
    if (this.memory !== null) return pruneRecord(this.memory, this.clock());
    if (this.storage === null) return null;
    try {
      this.lastRead = readRecord(this.storage, this.key, this.clock());
    } catch {
      this.lastRead = this.lastRead === null ? null : pruneRecord(this.lastRead, this.clock());
    }
    return this.lastRead;
  }

  /** Read fresh, change, write (sweeping the other records unless `sweep` is false). On a failed write, memory from then on: true the first time. */
  private change(now: number, edit: (record: InputRecord) => InputRecord, sweep = true): boolean {
    const base = this.read() ?? { v: 1, w: now, history: [], draft: null };
    const next = pruneRecord({ ...edit(base), w: now }, now);
    // A write alone that storage refuses is tried with the sweep, which makes room, before memory.
    const write = (storage: InputStorage): boolean =>
      writeRecord(storage, this.key, next, now, sweep) || (!sweep && writeRecord(storage, this.key, next, now, true));
    if (this.memory === null && this.storage !== null && write(this.storage)) {
      this.lastRead = next;
      return false;
    }
    this.memory = next ?? { v: 1, w: now, history: [], draft: null };
    if (this.told) return false;
    this.told = true;
    return true;
  }

  /** "Clear all typing history on this device": every key with this prefix, and what each box here holds in memory. */
  static clearAll(storage: InputStorage | null = localInputStorage()): void {
    for (const history of alive) history.forget();
    if (storage === null) return;
    try {
      for (const key of inputKeys(storage)) storage.removeItem(key);
    } catch {
      // Storage that cannot be read holds nothing this page could clear.
    }
  }
}

/** For tests: the next history made sweeps again, as on a new page load. */
export function resetHistoryPage(): void {
  swept = false;
  alive.clear();
}
