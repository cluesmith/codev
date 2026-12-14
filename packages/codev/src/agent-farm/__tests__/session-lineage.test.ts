/**
 * Issue #2275 (taken into #2274): the chain of derived records from a session. Over real files in a
 * scratch project folder, with each record's last write set by hand, since file times narrow the walk.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_LINEAGE_STEPS, SessionLineage, derivedFromRecord } from '../utils/session-lineage.js';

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

/** Record `sessionId` in `folder`, last written at `minute` (minutes past a fixed time). */
function record(sessionId: string, minute: number, from: string[] = [], folder = dir): string {
  const file = path.join(folder, `${sessionId}.jsonl`);
  const lines: unknown[] = [{ type: 'mode', sessionId }];
  if (from.length > 0) lines.push(derived(sessionId, ...from));
  lines.push({ type: 'user', sessionId });
  writeFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
  const at = new Date(Date.UTC(2026, 11, 13, 5, minute));
  utimesSync(file, at, at);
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
