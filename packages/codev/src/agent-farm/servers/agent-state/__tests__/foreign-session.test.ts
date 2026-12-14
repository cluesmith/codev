/**
 * Issue #2274: a report's session is judged foreign only when that is positively known. Over real
 * files in a scratch Claude home, with the production checks (`acceptReportedRecord`,
 * `findSessionFile`) and a stubbed table of architect rows.
 */

import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceLaunchIdentity } from '@cluesmith/codev-types';
import { acceptReportedRecord } from '../../conversation/record-location.js';
import { claudeProjectDirNames, encodeClaudeProjectDir } from '../../../utils/claude-session-discovery.js';
import { ForeignSessions, lookupSessionInDirs, type FolderLookup } from '../foreign-session.js';
import { DERIVED_FROM_HEAD_BYTES, derivedFromIds, derivedFromRecord } from '../../../utils/session-lineage.js';

const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'bbbbbbbb-0000-0000-0000-000000000002';
const C = 'cccccccc-0000-0000-0000-000000000003';
const D = 'dddddddd-0000-0000-0000-000000000004';

let root: string;
let home: string;
let here: string;
let elsewhere: string;
let rows: Array<{ name: string; sessionId: string | null }>;
let judge: ForeignSessions;
let lookupSession: (folder: string, sessionId: string, claudeHome: string) => FolderLookup;
let readLineage: ReturnType<typeof vi.fn<(recordPath: string) => string[]>>;

function architect(workspacePath: string, name = 'main'): WorkspaceLaunchIdentity {
  return { kind: 'architect', workspacePath, name };
}

/** A record of `sessionId` as Claude Code writes it for a session started in `folder`. */
function record(folder: string, sessionId: string, lines: unknown[] = [{ type: 'user', sessionId }]): string {
  const dir = path.join(home, 'projects', encodeClaudeProjectDir(folder));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, lines.map(line => `${JSON.stringify(line)}\n`).join(''));
  return file;
}

function derivedFrom(from: string, via = 'compact'): unknown {
  return { type: 'derived-from', v: 1, sessionId: 'x', sessions: [{ type: 'claude_code_session', id: from, via }] };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'foreign-2274-')));
  home = path.join(root, 'claude');
  here = path.join(root, 'ws-here');
  elsewhere = path.join(root, 'ws-elsewhere');
  for (const dir of [path.join(home, 'projects'), here, elsewhere]) mkdirSync(dir, { recursive: true });
  rows = [{ name: 'main', sessionId: A }, { name: 'second', sessionId: C }];
  // The production lookup, which a test may replace.
  lookupSession = (folder, sessionId, claudeHome) => lookupSessionInDirs(claudeHome, claudeProjectDirNames(folder), sessionId);
  judge = new ForeignSessions({
    claudeHome: () => home,
    acceptRecord: acceptReportedRecord,
    projectDirNames: claudeProjectDirNames,
    lookupSession: (folder, sessionId, claudeHome) => lookupSession(folder, sessionId, claudeHome),
    derivedFrom: (readLineage = vi.fn(derivedFromRecord)),
    architectRows: vi.fn(() => rows),
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('ForeignSessions (Issue #2274)', () => {
  it('positively foreign: the record exists, in another project folder than the named agent\'s (Claude Code\'s daemon)', () => {
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
  });

  it('the agent\'s own: the record is where its resume looks', () => {
    const file = record(here, B);
    expect(judge.judge(architect(here), B, file)).toBe('own');
    expect(judge.judge({ kind: 'builder', worktreePath: elsewhere }, B, record(elsewhere, B))).toBe('own');
  });

  it('a lookup that fails never makes a report foreign: the record in another folder, the agent\'s own unreadable', () => {
    const file = record(elsewhere, B);
    lookupSession = () => 'unreadable';
    expect(judge.judge(architect(here), B, file)).toBe('unknown');
    // A record in the agent's own folder is its own without a lookup.
    lookupSession = () => { throw new Error('not looked up'); };
    expect(judge.judge(architect(here), D, record(here, D))).toBe('own');
  });

  it('a session\'s first report, before Claude Code writes its record: not judged, applied as today', () => {
    expect(judge.judge(architect(here), B, path.join(home, 'projects', encodeClaudeProjectDir(elsewhere), `${B}.jsonl`))).toBe('unknown');
    // Written later, in another folder: then it is known.
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
  });

  it('a harness with no such folder (a record outside Claude Code\'s projects folder), or no record at all: not judged', () => {
    const outside = path.join(root, 'other-home', `${B}.jsonl`);
    mkdirSync(path.dirname(outside), { recursive: true });
    writeFileSync(outside, '{}\n');
    expect(judge.judge(architect(here), B, outside)).toBe('unknown');
    expect(judge.judge(architect(here), B, undefined)).toBe('unknown');
  });

  it('a foreign verdict is kept: a later report of the same session with no record is refused too', () => {
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
    expect(judge.judge(architect(here), B, undefined)).toBe('foreign');
    // Per agent: another agent's verdict on the same session is its own.
    expect(judge.judge({ kind: 'builder', worktreePath: elsewhere }, B, undefined)).toBe('unknown');
  });

  it('a report carrying its record is judged afresh: a foreign verdict whose fact has passed is lifted', () => {
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
    // The agent's own folder now holds the session too.
    record(here, B);
    expect(judge.judge(architect(here), B, file)).toBe('own');
    expect(judge.judge(architect(here), B, undefined)).toBe('unknown');
  });

  it('a check that throws (the rows cannot be read) judges nothing', () => {
    const file = record(here, B, [derivedFrom(C), { type: 'user', sessionId: B }]);
    const throwing = new ForeignSessions({
      claudeHome: () => home,
      acceptRecord: acceptReportedRecord,
      projectDirNames: claudeProjectDirNames,
      lookupSession: (folder, sessionId, claudeHome) => lookupSessionInDirs(claudeHome, claudeProjectDirNames(folder), sessionId),
      derivedFrom: derivedFromRecord,
      architectRows: () => { throw new Error('database is locked'); },
    });
    expect(throwing.judge(architect(here, 'main'), B, file)).toBe('unknown');
  });

  it('a report carrying its record is never refused on a kept verdict when its own check throws', () => {
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
    lookupSession = () => { throw new Error('EIO'); };
    expect(judge.judge(architect(here), B, file)).toBe('unknown');
  });

  it('a verdict of the agent\'s own is not kept: a sibling\'s lineage written after the first report makes it foreign', () => {
    const file = record(here, B);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    expect(judge.judge(architect(here, 'main'), B, undefined)).toBe('unknown');
    appendFileSync(file, `${JSON.stringify(derivedFrom(C))}\n`);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('foreign');
  });

  it('a sibling architect of the same workspace: a record derived from a session the sibling\'s row names is foreign', () => {
    // 'second' is in C; Claude Code's daemon, started by 'main', now hosts that conversation as B.
    const file = record(here, B, [derivedFrom(C), { type: 'user', sessionId: B }]);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('foreign');
  });

  it('a sibling architect\'s own session, reported under this architect, is foreign', () => {
    // 'second' is in C; a report of C itself names 'main'.
    expect(judge.judge(architect(here, 'main'), C, record(here, C))).toBe('foreign');
    expect(judge.judge(architect(here, 'second'), C, record(here, C))).toBe('own');
  });

  it('a record\'s lineage is read again only when its size has changed', () => {
    const file = record(here, B, [derivedFrom(A), { type: 'user', sessionId: B }]);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    expect(readLineage).toHaveBeenCalledTimes(1);
    appendFileSync(file, `${JSON.stringify({ type: 'assistant', sessionId: B })}\n`);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    expect(readLineage).toHaveBeenCalledTimes(2);
  });

  it('a record past the head that is read has its lineage read once, however it grows', () => {
    const file = record(here, B, [derivedFrom(A), { type: 'user', text: 'x'.repeat(DERIVED_FROM_HEAD_BYTES) }]);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    appendFileSync(file, `${JSON.stringify({ type: 'assistant', sessionId: B })}\n`);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
    expect(readLineage).toHaveBeenCalledTimes(1);
  });

  it('an architect\'s own compaction (derived from its own row\'s session) stays its own', () => {
    const file = record(here, B, [derivedFrom(A), { type: 'user', sessionId: B }]);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('own');
  });

  it('a builder\'s record is never judged by architect rows', () => {
    const file = record(elsewhere, B, [derivedFrom(C)]);
    expect(judge.judge({ kind: 'builder', worktreePath: elsewhere }, B, file)).toBe('own');
  });
});

describe('lookupSessionInDirs', () => {
  it('found, or positively absent when the folder or the file does not exist', () => {
    record(here, B);
    expect(lookupSessionInDirs(home, claudeProjectDirNames(here), B)).toBe('found');
    expect(lookupSessionInDirs(home, claudeProjectDirNames(here), C)).toBe('absent');
    expect(lookupSessionInDirs(home, claudeProjectDirNames(elsewhere), B)).toBe('absent');
  });

  // POSIX-only: a folder made unreadable by its mode (NTFS carries none, and root reads anything).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('unreadable when the folder cannot be read, never absent', () => {
    record(here, B);
    const dir = path.join(home, 'projects', encodeClaudeProjectDir(here));
    chmodSync(dir, 0o000);
    try {
      expect(lookupSessionInDirs(home, claudeProjectDirNames(here), C)).toBe('unreadable');
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});

describe('derivedFromIds', () => {
  it('reads every derived-from line\'s session ids, and never a line the read cut short', () => {
    const head = [
      JSON.stringify({ type: 'user', text: 'mentions "derived-from" in passing' }),
      JSON.stringify({ type: 'derived-from', v: 1, sessionId: B, sessions: [{ type: 'claude_code_session', id: A, via: 'compact' }, { type: 'claude_code_session', id: C, via: 'fork' }] }),
      'not json "derived-from"',
      JSON.stringify({ type: 'derived-from', v: 1, sessionId: B, sessions: [{ type: 'claude_code_session', id: 'cut', via: 'resume' }] }).slice(0, 60),
    ].join('\n');
    expect(derivedFromIds(head)).toEqual([A, C]);
  });

  it('reads only the record\'s head', () => {
    const file = path.join(root, 'big.jsonl');
    writeFileSync(file, `${'x'.repeat(DERIVED_FROM_HEAD_BYTES)}\n${JSON.stringify(derivedFrom(A))}\n`);
    expect(derivedFromRecord(file)).toEqual([]);
    expect(derivedFromRecord(path.join(root, 'missing.jsonl'))).toEqual([]);
  });
});
