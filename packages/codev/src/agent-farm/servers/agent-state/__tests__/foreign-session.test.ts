/**
 * Issue #2274: a report's session is judged foreign only when that is positively known. Over real
 * files in a scratch Claude home, with the production checks (`acceptReportedRecord`,
 * `findSessionFile`) and a stubbed table of architect rows.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceLaunchIdentity } from '@cluesmith/codev-types';
import { acceptReportedRecord } from '../../conversation/record-location.js';
import { claudeProjectDirNames, encodeClaudeProjectDir, findSessionFile } from '../../../utils/claude-session-discovery.js';
import { DERIVED_FROM_HEAD_BYTES, ForeignSessions, derivedFromIds, derivedFromRecord } from '../foreign-session.js';

const A = 'aaaaaaaa-0000-0000-0000-000000000001';
const B = 'bbbbbbbb-0000-0000-0000-000000000002';
const C = 'cccccccc-0000-0000-0000-000000000003';

let root: string;
let home: string;
let here: string;
let elsewhere: string;
let rows: Array<{ name: string; sessionId: string | null }>;
let judge: ForeignSessions;
let findFromFolder: (folder: string, sessionId: string, claudeHome: string) => string | null;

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
  findFromFolder = (folder, sessionId, claudeHome) => findSessionFile(folder, sessionId, { claudeDir: claudeHome });
  judge = new ForeignSessions({
    claudeHome: () => home,
    acceptRecord: acceptReportedRecord,
    findFromFolder: (folder, sessionId, claudeHome) => findFromFolder(folder, sessionId, claudeHome),
    projectDirNames: claudeProjectDirNames,
    derivedFrom: derivedFromRecord,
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

  it('a resume lookup that fails never makes a report foreign: the record in the agent\'s own project folder is its own', () => {
    const file = record(here, B);
    // As when the agent's folder cannot be read: the lookup finds nothing.
    findFromFolder = () => null;
    expect(judge.judge(architect(here), B, file)).toBe('own');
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

  it('a verdict reached is kept: a later report of the same session with no record is judged the same', () => {
    const file = record(elsewhere, B);
    expect(judge.judge(architect(here), B, file)).toBe('foreign');
    expect(judge.judge(architect(here), B, undefined)).toBe('foreign');
    // Per agent: another agent's verdict on the same session is its own.
    expect(judge.judge({ kind: 'builder', worktreePath: elsewhere }, B, undefined)).toBe('unknown');
  });

  it('a sibling architect of the same workspace: a record derived from a session the sibling\'s row names is foreign', () => {
    // 'second' is in C; Claude Code's daemon, started by 'main', now hosts that conversation as B.
    const file = record(here, B, [derivedFrom(C), { type: 'user', sessionId: B }]);
    expect(judge.judge(architect(here, 'main'), B, file)).toBe('foreign');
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
