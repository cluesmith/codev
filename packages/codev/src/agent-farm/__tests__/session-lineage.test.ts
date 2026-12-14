/**
 * Issue #2275 (taken into #2274): the chain of derived records from a session. Over real files in a
 * scratch project folder, with each record's last entry and last write set by hand: the entries decide
 * (issue #2314), and file times narrow the walk.
 */

import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAST_ENTRY_TAIL_BYTES, MAX_LINEAGE_STEPS, NOTHING_SAID, SessionLineage, derivedFromRecord, lastSaidInRecord,
} from '../utils/session-lineage.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const D = 'dddddddd-0000-4000-8000-000000000004';
const E = 'eeeeeeee-0000-4000-8000-000000000005';

let root: string;
let dir: string;
let other: string;

/** A `derived-from` line naming `from`, as Claude Code writes one at a fork's head. */
function derived(sessionId: string, ...from: string[]): unknown {
  return { type: 'derived-from', v: 1, sessionId, sessions: from.map(id => ({ type: 'claude_code_session', id, via: 'fork' })) };
}

const minuteMs = (minute: number): number => Date.UTC(2026, 11, 13, 5, minute);

/** Add `lines` to record file `file`, its last write then at `minute`. */
function append(file: string, minute: number, ...lines: unknown[]): void {
  appendFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
  const at = new Date(minuteMs(minute));
  utimesSync(file, at, at);
}

/** A conversation entry at `minute`. */
function entry(sessionId: string, minute: number, over: Record<string, unknown> = {}): unknown {
  return { type: 'user', sessionId, timestamp: new Date(minuteMs(minute)).toISOString(), message: { role: 'user', content: 'x' }, ...over };
}

/** The lines Claude Code adds to a record when its terminal is stopped: no timestamp, nothing said. */
function exitLines(sessionId: string): unknown[] {
  return [
    { type: 'last-prompt', lastPrompt: 'x', leafUuid: 'u', sessionId },
    { type: 'api-request-route', provider: 'p', credential: 'c', sessionId },
    { type: 'cost-state', sessionId, totalDuration: 1, startTime: 1 },
  ];
}

/** What a resume adds to the record it opens before anyone speaks: an entry of its own among them. */
function resumeLines(sessionId: string, minute: number): unknown[] {
  return [
    { type: 'tools-used', tools: [], sessionId },
    derived(sessionId, sessionId),
    entry(sessionId, minute, { type: 'assistant', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } }),
  ];
}

/** Record `sessionId` in `folder`, last spoken in and last written at `minute` (minutes past a fixed time). */
function record(sessionId: string, minute: number, from: string[] = [], folder = dir): string {
  const file = path.join(folder, `${sessionId}.jsonl`);
  const lines: unknown[] = [{ type: 'mode', sessionId }];
  if (from.length > 0) lines.push(derived(sessionId, ...from));
  lines.push(entry(sessionId, minute));
  writeFileSync(file, '');
  append(file, minute, ...lines);
  return file;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'lineage-2275-')));
  dir = path.join(root, 'projects', 'ws');
  other = path.join(root, 'projects', 'ws-real');
  mkdirSync(dir, { recursive: true });
  mkdirSync(other, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('SessionLineage.follow', () => {
  it('ends at the start when nothing derives from it', () => {
    record(A, 1);
    record(B, 2);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: A });
  });

  it('follows a newer record whose derived-from names the session (the daemon\'s move)', () => {
    record(A, 1);
    record(B, 2, [A]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: B });
  });

  it('follows the chain to its newest record', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [B]);
    expect(new SessionLineage().follow([dir], A).end).toBe(C);
    // From the middle of the chain too.
    expect(new SessionLineage().follow([dir], B).end).toBe(C);
  });

  it('does not follow a fork its parent outlived: the parent is where the conversation went on', () => {
    record(A, 5);
    record(B, 2, [A]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: A });
  });

  it('never decides from file times alone: a newer record that names nothing is not followed', () => {
    record(A, 1);
    record(B, 9);
    record(C, 9, [D]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: A });
  });

  it('stops at the record before a fork and names its children', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [B]);
    record(D, 4, [B]);
    const followed = new SessionLineage().follow([dir], A);
    expect(followed.end).toBe(B);
    expect(followed.fork?.at).toBe(B);
    expect([...(followed.fork?.children ?? [])].sort()).toEqual([C, D]);
  });

  it('takes a record that also names its parent\'s parent (a fork copies history) as its parent\'s child only', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [A, B]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: C });
  });

  it('does not reach past a branch its start outlived through a record that copied the start\'s id', () => {
    // A went on after B forked from it; C forked from B and copied A's id from B's history.
    record(A, 5);
    record(B, 2, [A]);
    record(C, 6, [A, B]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: A });
  });

  it('ignores a record naming its own session (a compaction kept in the same record)', () => {
    record(A, 1, [A]);
    record(B, 2, [A, B]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: B });
  });

  it('never enters an excluded session (a sibling architect\'s row)', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [B]);
    expect(new SessionLineage().follow([dir], A, new Set([B]))).toEqual({ end: A });
    expect(new SessionLineage().follow([dir], A, new Set([C]))).toEqual({ end: B });
  });

  it('reads both of an agent\'s project folders (the path as given and its real path)', () => {
    record(A, 1);
    record(B, 2, [A], other);
    expect(new SessionLineage().follow([dir, other], A)).toEqual({ end: B });
  });

  it('keeps the start when its record is not found', () => {
    record(B, 2, [A]);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: A });
  });

  it('does not loop on records that name each other', () => {
    record(A, 1, [B]);
    record(B, 1, [A]);
    expect(new SessionLineage().follow([dir], A).end).toBe(B);
  });

  it('stops after MAX_LINEAGE_STEPS records', () => {
    const ids = Array.from({ length: MAX_LINEAGE_STEPS + 5 }, (_, i) => `ffffffff-0000-4000-8000-${String(i).padStart(12, '0')}`);
    ids.forEach((id, i) => record(id, i, i === 0 ? [] : [ids[i - 1]]));
    expect(new SessionLineage().follow([dir], ids[0]).end).toBe(ids[MAX_LINEAGE_STEPS]);
  });

  it('throws when a folder cannot be read, so the caller keeps the start', () => {
    const lineage = new SessionLineage({ readDir: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } });
    expect(() => lineage.follow([dir], A)).toThrow('denied');
  });

  it('throws when a record that could be a child cannot be read, rather than take its lineage for none', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [A]);
    const lineage = new SessionLineage({
      derivedFrom: file => {
        if (file.endsWith(`${C}.jsonl`)) throw Object.assign(new Error('denied'), { code: 'EACCES' });
        return derivedFromRecord(file);
      },
    });
    // Skipping C would follow B and hide the fork.
    expect(() => lineage.follow([dir], A)).toThrow('denied');
  });

  const posixNonRoot = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;
  posixNonRoot('derivedFromRecord throws on a record it may not read, and gives none for one that is gone', () => {
    const file = record(B, 2, [A]);
    chmodSync(file, 0o000);
    try {
      expect(() => derivedFromRecord(file)).toThrow();
    } finally {
      chmodSync(file, 0o644);
    }
    expect(derivedFromRecord(path.join(dir, `${E}.jsonl`))).toEqual([]);
  });

  it('leaves out a record gone between the folder\'s listing and its stat', () => {
    record(A, 1);
    record(B, 2, [A]);
    record(C, 3, [B]);
    const lineage = new SessionLineage({
      stat: file => {
        if (file.endsWith(`${C}.jsonl`)) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return statSync(file);
      },
    });
    expect(lineage.follow([dir], A)).toEqual({ end: B });
  });

  it('reads a folder that does not exist as empty', () => {
    expect(new SessionLineage().follow([path.join(root, 'missing')], A)).toEqual({ end: A });
  });

  it('reads a record\'s head again only when its size changes', () => {
    record(A, 1);
    record(B, 2, [A]);
    const read = vi.fn(derivedFromRecord);
    const lineage = new SessionLineage({ derivedFrom: read });
    lineage.follow([dir], A);
    lineage.follow([dir], A);
    expect(read.mock.calls.filter(([file]) => file.endsWith(`${B}.jsonl`))).toHaveLength(1);
    record(C, 3, [B]);
    record(B, 2, [A, E]);
    expect(lineage.follow([dir], A).end).toBe(C);
    expect(read.mock.calls.filter(([file]) => file.endsWith(`${B}.jsonl`))).toHaveLength(2);
  });
});

describe('Issue #2314: what was said decides, not the file\'s last write', () => {
  it('follows the derived record when only the stop\'s exit lines made its parent the newer file', () => {
    const stored = record(A, 1);
    record(B, 30, [A]);
    append(stored, 31, ...exitLines(A));
    expect(statSync(stored).mtimeMs).toBeGreaterThan(statSync(path.join(dir, `${B}.jsonl`)).mtimeMs);
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: B });
  });

  it('follows it still after a resume wrote to the parent, until someone speaks there', () => {
    const stored = record(A, 1);
    const moved = record(B, 30, [A]);
    append(stored, 32, ...exitLines(A), ...resumeLines(A, 32));
    const lineage = new SessionLineage();
    expect(lineage.follow([dir], A)).toEqual({ end: B });
    // Spoken in since: the conversation now went on in the parent.
    append(stored, 40, entry(A, 40));
    expect(lineage.follow([dir], A)).toEqual({ end: A });
    // Spoken in the derived record after that: it went on there again.
    append(moved, 50, entry(B, 50));
    append(stored, 51, ...exitLines(A));
    expect(lineage.follow([dir], A)).toEqual({ end: B });
  });

  it('follows a record a compaction wrote, its summary the only thing in it yet', () => {
    record(A, 1);
    const file = path.join(dir, `${B}.jsonl`);
    append(file, 2,
      { type: 'derived-from', v: 1, sessionId: B, sessions: [{ type: 'claude_code_session', id: A, via: 'compact' }] },
      { type: 'system', subtype: 'compact_boundary', timestamp: new Date(minuteMs(2)).toISOString(), sessionId: B },
      entry(B, 2, { isCompactSummary: true, isVisibleInTranscriptOnly: true, isSidechain: false }),
    );
    expect(new SessionLineage().follow([dir], A)).toEqual({ end: B });
  });

  it('does not follow a record a `claude -p` the agent ran left (via subprocess)', () => {
    record(A, 1);
    const file = record(B, 2);
    writeFileSync(file, '');
    append(file, 2, { type: 'derived-from', v: 1, sessionId: B, sessions: [{ type: 'claude_code_session', id: A, via: 'subprocess' }] }, entry(B, 2));
    const lineage = new SessionLineage();
    expect(lineage.follow([dir], A)).toEqual({ end: A });
    expect(lineage.laterDerived([dir], A)).toBeUndefined();
    // The report check (#2274) still reads it as derived.
    expect(derivedFromRecord(file)).toEqual([A]);
  });

  it('throws when a record\'s last entry cannot be read, so the caller keeps the start', () => {
    record(A, 1);
    record(B, 2, [A]);
    const lineage = new SessionLineage({ lastSaid: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } });
    expect(() => lineage.follow([dir], A)).toThrow('denied');
    expect(() => lineage.laterDerived([dir], A)).toThrow('denied');
  });

  it('reads a record\'s last entry again only when its size changes', () => {
    const stored = record(A, 1);
    record(B, 2, [A]);
    const read = vi.fn(lastSaidInRecord);
    const lineage = new SessionLineage({ lastSaid: read });
    lineage.follow([dir], A);
    lineage.follow([dir], A);
    expect(read.mock.calls.filter(([file]) => file === stored)).toHaveLength(1);
    append(stored, 3, entry(A, 3));
    expect(lineage.follow([dir], A).end).toBe(A);
    expect(read.mock.calls.filter(([file]) => file === stored)).toHaveLength(2);
  });
});

describe('lastSaidInRecord', () => {
  it('is the last user or assistant entry, not a line of Claude Code\'s own', () => {
    const file = record(A, 1);
    append(file, 9,
      entry(A, 3, { type: 'assistant', message: { role: 'assistant', model: 'm', content: [] } }),
      entry(A, 4, { isMeta: true }),
      entry(A, 5, { isSidechain: true }),
      entry(A, 6, { type: 'system', subtype: 'away_summary' }),
      entry(A, 7, { type: 'attachment' }),
      { type: 'continued-in', timestamp: new Date(minuteMs(8)).toISOString(), sessionId: A, continuedInSessionId: B },
      ...resumeLines(A, 9),
      ...exitLines(A),
    );
    expect(lastSaidInRecord(file)).toBe(minuteMs(3));
  });

  it('finds an entry far from the end, longer than what is read at first', () => {
    const file = record(A, 1);
    append(file, 2, entry(A, 2, { message: { role: 'user', content: 'x'.repeat(LAST_ENTRY_TAIL_BYTES * 2) } }));
    append(file, 3, ...Array.from({ length: 3_000 }, () => ({ type: 'cost-state', sessionId: A, pad: 'y'.repeat(100) })));
    expect(lastSaidInRecord(file)).toBe(minuteMs(2));
  });

  it('skips a last line still being written', () => {
    const file = record(A, 1);
    appendFileSync(file, '{"type":"user","timestamp":"2026-12-13T05:09');
    expect(lastSaidInRecord(file)).toBe(minuteMs(1));
  });

  it('is NOTHING_SAID for a record with no entry, an empty one and one that is gone', () => {
    const file = path.join(dir, `${A}.jsonl`);
    writeFileSync(file, '');
    expect(lastSaidInRecord(file)).toBe(NOTHING_SAID);
    append(file, 1, { type: 'mode', sessionId: A }, ...exitLines(A));
    expect(lastSaidInRecord(file)).toBe(NOTHING_SAID);
    expect(lastSaidInRecord(path.join(dir, `${E}.jsonl`))).toBe(NOTHING_SAID);
  });
});

describe('SessionLineage.laterDerived (issue #2314)', () => {
  it('is the derived record spoken in last, when that is later than the session itself', () => {
    record(A, 1);
    record(B, 5, [A]);
    record(C, 9, [A]);
    expect(new SessionLineage().laterDerived([dir], A)).toEqual({ id: C, said: minuteMs(9), fromSaid: minuteMs(1) });
  });

  it('reaches a record derived through another', () => {
    record(A, 5);
    record(B, 2, [A]);
    record(C, 9, [B]);
    expect(new SessionLineage().laterDerived([dir], A)?.id).toBe(C);
  });

  it('is undefined when nothing derived was spoken in later, or the session has no record', () => {
    record(A, 5);
    record(B, 5, [A]);
    record(C, 9);
    expect(new SessionLineage().laterDerived([dir], A)).toBeUndefined();
    expect(new SessionLineage().laterDerived([dir], E)).toBeUndefined();
  });

  it('does not loop on records that name each other', () => {
    record(B, 2, [C]);
    record(C, 3, [B]);
    record(A, 1);
    expect(new SessionLineage().laterDerived([dir], A)).toBeUndefined();
  });
});
