/**
 * Spec 2178 (plan phase 2): an architect's launch record on its `architect` row.
 *
 * - A row written with a record reads back the same record (a command word with a space in it
 *   included), written in the row's own statement, so both are written or neither is.
 * - A later session-id write, a write without a record, or one carrying an unreadable record read
 *   back from the row leaves the stored record as it is; a write with a record replaces it.
 * - `afx workspace stop` (`clearRuntime`) keeps the row and its record; removing the architect
 *   removes both.
 * - Reading a row keeps three outcomes apart: no record (`profile` NULL), a record, and a recorded
 *   row that cannot be read (`launch: { unreadable }`), never taken for unrecorded.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { dbArchitectToArchitectState, type DbArchitect } from '../db/types.js';
import type { ArchitectState } from '../types.js';
import { checkedLaunchRecord, storedLaunchOf, type LaunchRecord } from '../utils/launch-profiles.js';

let dir: string;
let testDb: Database.Database | null = null;

// getDb() is the shared global.db; here it is a scratch file built from GLOBAL_SCHEMA.
vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!testDb) {
      testDb = new Database(join(dir, 'global.db'));
      testDb.pragma('journal_mode = WAL');
      testDb.exec(GLOBAL_SCHEMA);
    }
    return testDb;
  };
  const close = () => {
    testDb?.close();
    testDb = null;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: close, closeGlobalDb: close };
});

const state = await import('../state.js');
const { getDb } = await import('../db/index.js');

// Already in the form state.ts keys rows by on every platform (on Windows, a drive-letter path).
const WS = resolve('/work/profiles');

const CODEX_PROFILE: LaunchRecord = {
  profile: 'codex-high',
  command: ['/opt/stand-ins/codex', '-c', 'model_reasoning_effort=high', '--title', 'two words'],
  harness: 'codex',
};
const DEFAULT_NAMING_NONE: LaunchRecord = { profile: 'default', command: './bin/my-wrapper --fast', harness: null };

function architect(overrides: Partial<ArchitectState> = {}): ArchitectState {
  return {
    name: 'ops',
    cmd: 'claude',
    startedAt: '2026-12-10T10:00:00.000Z',
    terminalId: 'term-1',
    sessionId: '11111111-1111-4111-8111-111111111111',
    ...overrides,
  };
}

function columns(id: string): { profile: string | null; harness: string | null; command: string | null } | undefined {
  return getDb().prepare('SELECT profile, harness, command FROM architect WHERE workspace_path = ? AND id = ?')
    .get(WS, id) as { profile: string | null; harness: string | null; command: string | null } | undefined;
}

function row(overrides: Partial<DbArchitect>): DbArchitect {
  return {
    workspace_path: WS, id: 'ops', pid: 0, port: 0, cmd: 'claude', started_at: 's', terminal_id: null,
    session_id: null, imported_from: null, profile: null, harness: null, command: null, ...overrides,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'spec-2178-state-'));
});

afterEach(() => {
  state.closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe('Spec 2178 — writing and reading an architect launch record', () => {
  it('a row written with a profile record reads back the same record, a word with a space included', () => {
    state.setArchitectByName(WS, 'ops', architect({ launch: CODEX_PROFILE }));

    expect(state.getArchitectByName(WS, 'ops')?.launch).toEqual(CODEX_PROFILE);
    expect(columns('ops')).toEqual({ profile: 'codex-high', harness: 'codex', command: JSON.stringify(CODEX_PROFILE.command) });
  });

  it("main's row (setArchitect) and a default record naming no harness read back the same", () => {
    state.setArchitect(WS, architect({ name: 'main', launch: DEFAULT_NAMING_NONE }));

    expect(state.getArchitect(WS)?.launch).toEqual(DEFAULT_NAMING_NONE);
    expect(columns('main')).toEqual({ profile: 'default', harness: null, command: '"./bin/my-wrapper --fast"' });
  });

  it('a row written without a record is unrecorded: no launch key at all', () => {
    state.setArchitectByName(WS, 'ops', architect());

    expect(columns('ops')).toEqual({ profile: null, harness: null, command: null });
    expect(state.getArchitectByName(WS, 'ops')).not.toHaveProperty('launch');
  });

  it('a later session-id write leaves the record intact', () => {
    state.setArchitectByName(WS, 'ops', architect({ launch: CODEX_PROFILE }));

    state.setArchitectSessionId(WS, 'ops', '22222222-2222-4222-8222-222222222222');

    const read = state.getArchitectByName(WS, 'ops');
    expect(read?.sessionId).toBe('22222222-2222-4222-8222-222222222222');
    expect(read?.launch).toEqual(CODEX_PROFILE);
  });

  it('a later write without a record updates the row and leaves the record intact', () => {
    state.setArchitectByName(WS, 'ops', architect({ launch: CODEX_PROFILE }));

    state.setArchitectByName(WS, 'ops', architect({ cmd: 'codex', terminalId: 'term-2', sessionId: undefined }));

    const read = state.getArchitectByName(WS, 'ops');
    expect(read).toMatchObject({ cmd: 'codex', terminalId: 'term-2', launch: CODEX_PROFILE });
    expect(read?.sessionId).toBeUndefined();
  });

  it('writing back a row read with an unreadable record leaves the stored columns as they are', () => {
    state.setArchitectByName(WS, 'ops', architect());
    getDb().prepare(`UPDATE architect SET profile = 'codex-high', harness = 'codex', command = 'not json' WHERE id = 'ops'`).run();
    const read = state.getArchitectByName(WS, 'ops');
    expect(read?.launch).toEqual({ unreadable: expect.stringContaining('"command" is not JSON') });

    state.setArchitectByName(WS, 'ops', { ...read!, terminalId: 'term-9' });

    expect(columns('ops')).toEqual({ profile: 'codex-high', harness: 'codex', command: 'not json' });
    expect(state.getArchitectByName(WS, 'ops')?.terminalId).toBe('term-9');
  });

  it('a write with a record replaces the stored one', () => {
    state.setArchitect(WS, architect({ name: 'main', launch: DEFAULT_NAMING_NONE }));

    state.setArchitect(WS, architect({ name: 'main', launch: CODEX_PROFILE }));

    expect(state.getArchitect(WS)?.launch).toEqual(CODEX_PROFILE);
  });

  it('a write the row refuses writes no record either: one statement, both or neither', () => {
    expect(() => state.setArchitectByName(WS, 'ops', architect({ cmd: null as unknown as string, launch: CODEX_PROFILE })))
      .toThrow(/NOT NULL/);

    expect(columns('ops')).toBeUndefined();
  });

  it('afx workspace stop (clearRuntime) keeps the row and its record; removing the architect removes both', () => {
    state.setArchitect(WS, architect({ name: 'main', launch: CODEX_PROFILE }));
    state.setArchitectByName(WS, 'ops', architect({ launch: DEFAULT_NAMING_NONE }));

    state.clearRuntime(WS);

    expect(state.getArchitect(WS)?.launch).toEqual(CODEX_PROFILE);
    expect(state.getArchitectByName(WS, 'ops')?.launch).toEqual(DEFAULT_NAMING_NONE);

    state.removeArchitect(WS, 'ops');
    expect(columns('ops')).toBeUndefined();
  });
});

describe('Spec 2178 — the three outcomes of reading a row', () => {
  it('profile NULL is unrecorded, whatever the other two columns hold', () => {
    expect(dbArchitectToArchitectState(row({ harness: 'codex', command: '["codex"]' }))).not.toHaveProperty('launch');
  });

  it('a row from a table without the columns (a database before the migration) is unrecorded', () => {
    const { profile: _p, harness: _h, command: _c, ...older } = row({});
    expect(dbArchitectToArchitectState(older as DbArchitect)).not.toHaveProperty('launch');
  });

  it('a well-formed record is the record', () => {
    expect(dbArchitectToArchitectState(row({ profile: 'one-off', harness: 'agy', command: '["agy","--flag"]' })).launch)
      .toEqual({ profile: 'one-off', harness: 'agy', command: ['agy', '--flag'] });
  });

  it.each([
    ['its command is NULL', { profile: 'codex-high', harness: 'codex', command: null }, '"command" is NULL'],
    ['its command is not JSON', { profile: 'codex-high', harness: 'codex', command: '[codex' }, '"command" is not JSON'],
    ['a profile record names no harness', { profile: 'codex-high', harness: null, command: '["codex"]' }, 'only a default record may be'],
    ['a profile record has a string command', { profile: 'codex-high', harness: 'codex', command: '"codex"' }, 'not a non-empty array of words'],
    ['a profile record has no words', { profile: 'one-off', harness: 'codex', command: '[]' }, 'not a non-empty array of words'],
    ['a profile record has a word that is not text', { profile: 'one-off', harness: 'codex', command: '["codex",7]' }, 'not a non-empty array of words'],
    ['a profile record has an empty program', { profile: 'one-off', harness: 'codex', command: '["","x"]' }, 'not a non-empty array of words'],
    ['a default record has an array command', { profile: 'default', harness: 'claude', command: '["claude"]' }, 'not a non-blank string'],
    ['a default record has a blank command', { profile: 'default', harness: null, command: '"  "' }, 'not a non-blank string'],
    ['its harness is empty', { profile: 'default', harness: '', command: '"claude"' }, 'neither a non-empty string nor null'],
    ['its profile is empty', { profile: '', harness: 'claude', command: '"claude"' }, '"profile" is not a non-empty string'],
  ])('a recorded row is unreadable, never unrecorded, when %s', (_why, launch, reason) => {
    const read = dbArchitectToArchitectState(row(launch));
    expect(read.launch).toEqual({ unreadable: expect.stringContaining(reason) });
    expect((read.launch as { unreadable: string }).unreadable).toContain(`architect launch record of ops in ${WS}`);
  });

  it("an unreadable record's reason never repeats the command's words (R9)", () => {
    const read = dbArchitectToArchitectState(row({ profile: 'agy-pro', harness: null, command: '["agy","--secret-token=abc"]' }));
    expect((read.launch as { unreadable: string }).unreadable).not.toContain('secret-token');
  });
});

describe('Spec 2178 — checkedLaunchRecord and storedLaunchOf, the one reading of a stored record', () => {
  it('copies the command words, so the record does not share the parsed array', () => {
    const words = ['codex', '-m', 'x'];
    const record = checkedLaunchRecord({ profile: 'one-off', command: words, harness: 'codex' }, 'here');
    words.push('changed');
    expect(record.command).toEqual(['codex', '-m', 'x']);
  });

  it('names where the record came from in its refusal', () => {
    expect(() => checkedLaunchRecord({ profile: 7, command: 'claude', harness: null }, 'the file x'))
      .toThrow(/^the file x: "profile" is not a non-empty string$/);
  });

  it('reads no record when profile is absent or NULL', () => {
    expect(storedLaunchOf({}, 'here')).toBeUndefined();
    expect(storedLaunchOf({ profile: null, harness: 'codex', command: '["codex"]' }, 'here')).toBeUndefined();
  });
});
