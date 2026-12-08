/**
 * Issue #2113: opt-in reporting of the owner's time to Codev Cloud.
 *
 * The reporter over a scratch `owner_input_blocks` (GLOBAL_SCHEMA in memory), a fake clock, a fake
 * fetch answering as the contract says, and stubs for the setting, the connection and the workspace
 * names; the record's sent mark and retention through the real recorder and store; migration v24;
 * and the settings through the machine config in a scratch home. Workspace names, paths and counts
 * are made up.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadMachineConfig } from '../../lib/config.js';
import { runGlobalMigrations } from '../db/migrations.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { USAGE_BLOCK_MS, blockStartOf } from '../lib/usage-window.js';
import {
  OWNER_INPUT_RETENTION_MS,
  OWNER_INPUT_UNSENT_RETENTION_MS,
  OwnerInputRecorder,
  sqliteOwnerInputStore,
} from '../servers/owner-time.js';
import {
  ABSENT,
  ACCOUNT_FULL,
  CLOCK_AHEAD,
  CLOCK_AHEAD_PASSES,
  DEFECT,
  INSECURE,
  KEY_REFUSED,
  MAX_REASON_CODE_LENGTH,
  NOT_CONNECTED,
  SEND_LESS,
  TIME_REPORT_ABSENT_WAIT_MS,
  TIME_REPORT_CALL_TIMEOUT_MS,
  TIME_REPORT_MAX_ROWS,
  TIME_REPORT_PASS_DELAY_MS,
  TimeReporter,
  UNNAMED_WAITING,
  machineTimeReportSettings,
  machineUnsentKeeping,
  reasonCode,
  retryAfterMs,
  sqliteTimeReportStore,
  unsentKeeping,
  type TimeReportConnection,
  type TimeReportSettings,
  type WorkspaceNames,
} from '../servers/time-report.js';

const B = USAGE_BLOCK_MS;
/** Two minutes into a block. */
const T0 = blockStartOf(Date.UTC(2026, 11, 5, 10, 0)) + 2 * 60_000;
/** The block `i` blocks before the one in progress at T0. */
const ago = (i: number) => blockStartOf(T0) - i * B;

const ALPHA = '/w/alpha';
const BETA = '/w/beta';
const SERVER = 'https://cloud.example.test';
const KEY = 'ctk_made_up_key';
const CONNECTION: TimeReportConnection = { serverUrl: SERVER, apiKey: KEY, sessionId: 'session-1' };

/** Each made-up path's names: its directory name, which is also its address name unless set here. */
function namesFrom(addressNames: Record<string, string | null> = {}) {
  return (workspacePath: string): WorkspaceNames => {
    const directoryName = path.basename(workspacePath).toLowerCase();
    return { addressName: workspacePath in addressNames ? addressNames[workspacePath] : directoryName, directoryName };
  };
}

interface Call {
  url: string;
  headers: Record<string, string>;
  rows: Array<{ blockStart: number; workspace: string | null; inputs: number }>;
}

type Reply = { status: number; body?: unknown; retryAfter?: string } | 'no-answer';

describe('Issue #2113 — TimeReporter', () => {
  let db: Database.Database;
  let clock: number;
  let settings: TimeReportSettings | Error;
  let connection: TimeReportConnection | null;
  let names: (workspacePath: string) => WorkspaceNames;
  let calls: Call[];
  let replies: Array<Reply | ((call: Call) => Reply)>;
  let logs: string[];
  let timers: Array<{ fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }>;
  let hangingFetch: boolean;
  let markFails: boolean;

  function reporter(): TimeReporter {
    const store = sqliteTimeReportStore(() => db);
    return new TimeReporter({
      store: {
        ...store,
        mark: (rows, sentAt) => {
          if (markFails) throw new Error('attempt to write a readonly database');
          store.mark(rows, sentAt);
        },
      },
      settings: () => {
        if (settings instanceof Error) throw settings;
        return settings;
      },
      connection: () => connection,
      namer: () => names,
      now: () => clock,
      log: (level, message) => logs.push(`${level} ${message}`),
      setTimer: (fn, ms) => {
        const timer = { fn, ms, unref: vi.fn() };
        timers.push(timer);
        return timer;
      },
      clearTimer: () => {},
      fetch: async (url, init) => {
        if (hangingFetch) {
          // No answer until the call's timeout aborts it.
          return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        }
        const headers = init.headers as Record<string, string>;
        const call: Call = { url, headers, rows: (JSON.parse(init.body as string) as { rows: Call['rows'] }).rows };
        calls.push(call);
        const next = replies.shift() ?? { status: 200, body: { accepted: call.rows.length } };
        const reply = typeof next === 'function' ? next(call) : next;
        if (reply === 'no-answer') throw new Error('fetch failed');
        return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
          status: reply.status,
          headers: reply.retryAfter === undefined ? {} : { 'retry-after': reply.retryAfter },
        });
      },
    });
  }

  const insert = (blockStart: number, workspacePath: string | null, inputs: number, sentAt: number | null = null) =>
    db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs, sent_at) VALUES (?, ?, ?, ?)').run(blockStart, workspacePath, inputs, sentAt);

  const marks = () =>
    db.prepare('SELECT block_start AS blockStart, workspace_path AS workspacePath, inputs, sent_at AS sentAt FROM owner_input_blocks WHERE inputs > 0 ORDER BY block_start, workspace_path').all();

  const sentRows = () => calls.flatMap((call) => call.rows);

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    clock = T0;
    settings = { on: true, exclude: new Set() };
    connection = CONNECTION;
    names = namesFrom();
    calls = [];
    replies = [];
    logs = [];
    timers = [];
    hangingFetch = false;
    markFails = false;
  });

  afterEach(() => {
    // R8: log lines carry errors, never a count, a workspace name or a path.
    for (const line of logs) {
      expect(line).not.toMatch(/alpha|beta|gamma|\/w\//);
      expect(line).not.toContain(KEY);
    }
    db.close();
  });

  it('is off unless the setting is on: no call, and no status', async () => {
    settings = { on: false, exclude: new Set() };
    insert(ago(1), ALPHA, 3);
    const r = reporter();
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()).toBeNull();
  });

  it('sends nothing while the Tower is not connected, and says so with what is owed', async () => {
    connection = null;
    insert(ago(1), ALPHA, 3);
    insert(ago(2), BETA, 1);
    const r = reporter();
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()).toEqual({ lastSentAt: null, owedBlocks: 2, problem: NOT_CONNECTED, nextTryAt: null });
    expect(logs).toEqual([]);
  });

  it('sends the closed blocks\' rows with input, by address name, with the key, and marks them sent', async () => {
    insert(ago(2), null, 0);
    insert(ago(2), ALPHA, 3);
    insert(ago(2), null, 2);
    insert(ago(1), null, 0);
    insert(ago(1), BETA, 4);
    // The block in progress is not sent.
    insert(ago(0), ALPHA, 9);
    const r = reporter();
    await r.pass();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${SERVER}/api/towers/time`);
    expect(calls[0].headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'content-type': 'application/json' });
    expect(calls[0].rows).toEqual([
      { blockStart: ago(2), workspace: 'alpha', inputs: 3 },
      { blockStart: ago(2), workspace: null, inputs: 2 },
      { blockStart: ago(1), workspace: 'beta', inputs: 4 },
    ]);
    expect(marks()).toEqual([
      { blockStart: ago(2), workspacePath: null, inputs: 2, sentAt: T0 },
      { blockStart: ago(2), workspacePath: ALPHA, inputs: 3, sentAt: T0 },
      { blockStart: ago(1), workspacePath: BETA, inputs: 4, sentAt: T0 },
      { blockStart: ago(0), workspacePath: ALPHA, inputs: 9, sentAt: null },
    ]);
    expect(r.status()).toEqual({ lastSentAt: new Date(T0).toISOString(), owedBlocks: 0, problem: null, nextTryAt: null });

    // Nothing is sent twice.
    await r.pass();
    expect(calls).toHaveLength(1);
  });

  it('two workspaces with one address name in a block are one row, their counts summed', async () => {
    names = namesFrom({ '/x/alpha': 'alpha' });
    insert(ago(1), ALPHA, 2);
    insert(ago(1), '/x/alpha', 5);
    const r = reporter();
    await r.pass();
    expect(sentRows()).toEqual([{ blockStart: ago(1), workspace: 'alpha', inputs: 7 }]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([T0, T0]);

    // One of them changes: the resend carries the whole sum, since the service keeps the later row.
    const store = sqliteOwnerInputStore(() => db);
    store.write([{ blockStart: ago(1), counts: new Map([[ALPHA, 3], ['/x/alpha', 5]]) }], { before: T0 - OWNER_INPUT_RETENTION_MS, keepUnsentSince: null });
    clock += 1000;
    await r.pass();
    expect(calls[1].rows).toEqual([{ blockStart: ago(1), workspace: 'alpha', inputs: 8 }]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([T0 + 1000, T0]);
    expect(r.status()?.owedBlocks).toBe(0);
  });

  it('never sends a listed workspace, by its address name or its directory name', async () => {
    names = namesFrom({ [BETA]: 'renamed' });
    insert(ago(1), ALPHA, 2);
    insert(ago(1), BETA, 3);
    insert(ago(1), '/w/gamma', 4);
    settings = { on: true, exclude: new Set(['alpha', 'beta']) };
    const r = reporter();
    await r.pass();
    expect(sentRows()).toEqual([{ blockStart: ago(1), workspace: 'gamma', inputs: 4 }]);
    // A listed workspace's blocks are not owed.
    expect(r.status()?.owedBlocks).toBe(0);
  });

  it('taking a workspace off the list sends at most the last 25 h, never the listed period', async () => {
    const twoDaysAgo = blockStartOf(T0 - 2 * 24 * 60 * 60 * 1000);
    insert(twoDaysAgo, ALPHA, 3);
    insert(twoDaysAgo, BETA, 4);
    insert(ago(1), BETA, 2);
    settings = { on: true, exclude: new Set(['beta']) };
    // The record's flush at start prunes, by the list as it then stands.
    new OwnerInputRecorder({
      store: sqliteOwnerInputStore(() => db),
      workspaceOfTerminal: () => null,
      keepUnsent: () => unsentKeeping(() => settings as TimeReportSettings, () => names),
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    }).start();
    const r = reporter();
    await r.pass();
    // An unlisted workspace's unsent row is kept and sent; a listed one's is neither kept nor owed.
    expect(sentRows()).toEqual([{ blockStart: twoDaysAgo, workspace: 'alpha', inputs: 3 }]);
    expect(r.status()?.owedBlocks).toBe(0);

    settings = { on: true, exclude: new Set() };
    clock += 1000;
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(calls[1].rows).toEqual([{ blockStart: ago(1), workspace: 'beta', inputs: 2 }]);
  });

  it('a block sent before its workspace was listed is not sent again when its count changes; others are', async () => {
    const recorderStore = sqliteOwnerInputStore(() => db);
    const keep = { before: T0 - OWNER_INPUT_RETENTION_MS, keepUnsentSince: T0 - OWNER_INPUT_UNSENT_RETENTION_MS };
    recorderStore.write([{ blockStart: ago(1), counts: new Map([[ALPHA, 2], [BETA, 3]]) }], keep);
    const r = reporter();
    await r.pass();
    expect(calls).toHaveLength(1);

    settings = { on: true, exclude: new Set(['alpha']) };
    recorderStore.write([{ blockStart: ago(1), counts: new Map([[ALPHA, 5], [BETA, 6]]) }], keep);
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(calls[1].rows).toEqual([{ blockStart: ago(1), workspace: 'beta', inputs: 6 }]);
  });

  it('a workspace with no address name the service can take waits for one, and is owed', async () => {
    names = namesFrom({ [ALPHA]: null, [BETA]: 'b'.repeat(256), '/w/gamma': 'gam\u0007ma' });
    insert(ago(3), ALPHA, 1);
    insert(ago(2), BETA, 1);
    insert(ago(1), '/w/gamma', 1);
    insert(ago(1), null, 2);
    const r = reporter();
    await r.pass();
    expect(sentRows()).toEqual([{ blockStart: ago(1), workspace: null, inputs: 2 }]);
    expect(r.status()).toMatchObject({ owedBlocks: 3, problem: UNNAMED_WAITING });

    names = namesFrom({ [BETA]: 'b'.repeat(255), '/w/gamma': 'gamma' });
    await r.pass();
    expect(calls[1].rows.map((row) => row.workspace)).toEqual(['alpha', 'b'.repeat(255), 'gamma']);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
  });

  it('carries at most 500 rows a call', async () => {
    for (let i = 1; i <= TIME_REPORT_MAX_ROWS + 1; i++) insert(ago(i), ALPHA, 1);
    await reporter().pass();
    expect(calls.map((call) => call.rows.length)).toEqual([500, 1]);
  });

  it('bad-row too-old: drops that row and sends the rest', async () => {
    insert(ago(3), ALPHA, 1);
    insert(ago(2), ALPHA, 2);
    insert(ago(1), ALPHA, 3);
    replies = [{ status: 400, body: { error: 'bad-row', index: 0, reason: 'too-old' } }];
    const r = reporter();
    await r.pass();
    expect(calls.map((call) => call.rows.map((row) => row.inputs))).toEqual([[1, 2, 3], [2, 3]]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([0, T0, T0]);
    expect(logs).toEqual([]);
    expect(r.status()).toMatchObject({ owedBlocks: 0, lastSentAt: new Date(T0).toISOString() });
  });

  it('bad-row off-grid or malformed: marks that row refused, logs it, and sends the rest', async () => {
    insert(ago(2), ALPHA, 1);
    insert(ago(1), BETA, 2);
    replies = [
      { status: 400, body: { error: 'bad-row', index: 1, reason: 'off-grid' } },
      { status: 400, body: { error: 'bad-row', index: 0, reason: 'malformed' } },
    ];
    await reporter().pass();
    expect(calls.map((call) => call.rows.length)).toEqual([2, 1]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([0, 0]);
    expect(logs).toEqual([
      'WARN Time reporting: Codev Cloud refused a row as off-grid, a defect in Tower; it is not sent again',
      'WARN Time reporting: Codev Cloud refused a row as malformed, a defect in Tower; it is not sent again',
    ]);
  });

  it('bad-row with a reason this Tower does not know: handled as malformed, logged as a code, not as a defect here', async () => {
    insert(ago(3), ALPHA, 1);
    insert(ago(2), BETA, 2);
    insert(ago(1), ALPHA, 3);
    replies = [
      { status: 400, body: { error: 'bad-row', index: 2, reason: 'too-many-workspaces' } },
      { status: 400, body: { error: 'bad-row', index: 0, reason: 'too-many-workspaces' } },
    ];
    const r = reporter();
    await r.pass();
    expect(calls.map((call) => call.rows.length)).toEqual([3, 2, 1]);
    expect(calls[2].rows).toEqual([{ blockStart: ago(2), workspace: 'beta', inputs: 2 }]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([0, T0, 0]);
    // Once a pass, whatever the number of rows refused.
    expect(logs).toEqual(['WARN Time reporting: Codev Cloud refused a row (too-many-workspaces); it is not sent again']);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
  });

  it('a refusal reason reaches the log only as a sanitized code', async () => {
    insert(ago(3), ALPHA, 1);
    insert(ago(2), ALPHA, 2);
    insert(ago(1), ALPHA, 3);
    replies = [
      { status: 400, body: { error: 'bad-row', index: 0, reason: 'Workspace /w/alpha has 51 rows!' } },
      { status: 400, body: { error: 'bad-row', index: 0 } },
      { status: 400, body: { error: 'bad-row', index: 0, reason: 'x'.repeat(80) } },
    ];
    await reporter().pass();
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([0, 0, 0]);
    expect(logs).toEqual([
      'WARN Time reporting: Codev Cloud refused a row (unrecognized); it is not sent again',
      `WARN Time reporting: Codev Cloud refused a row (${'x'.repeat(MAX_REASON_CODE_LENGTH)}); it is not sent again`,
    ]);
    expect(reasonCode('too-many-workspaces')).toBe('too-many-workspaces');
    expect(reasonCode('Too-Many')).toBe('unrecognized');
    expect(reasonCode(42)).toBe('unrecognized');
    expect(reasonCode('')).toBe('unrecognized');
  });

  it('bad-row future: keeps the row for a later pass, sends the rest, and after repeated refusals says the clock runs ahead', async () => {
    insert(ago(2), ALPHA, 1);
    insert(ago(1), ALPHA, 2);
    const future = (call: Call): Reply =>
      call.rows.some((row) => row.blockStart === ago(1))
        ? { status: 400, body: { error: 'bad-row', index: call.rows.findIndex((row) => row.blockStart === ago(1)), reason: 'future' } }
        : { status: 200, body: { accepted: call.rows.length } };
    const r = reporter();
    replies = [future, future];
    await r.pass();
    expect(calls.map((call) => call.rows.map((row) => row.inputs))).toEqual([[1, 2], [1]]);
    expect(marks().map((row) => (row as { sentAt: number | null }).sentAt)).toEqual([T0, null]);
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: null });

    for (let pass = 2; pass <= CLOCK_AHEAD_PASSES; pass++) {
      replies = [future];
      await r.pass();
    }
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: CLOCK_AHEAD });

    // Accepted at last: the note goes.
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
  });

  it('a pass that stops for another reason breaks the run of future refusals', async () => {
    insert(ago(1), ALPHA, 2);
    const future: Reply = { status: 400, body: { error: 'bad-row', index: 0, reason: 'future' } };
    const r = reporter();
    for (let pass = 1; pass < CLOCK_AHEAD_PASSES; pass++) {
      replies = [future];
      await r.pass();
    }
    replies = ['no-answer'];
    await r.pass();
    replies = [future];
    await r.pass();
    expect(r.status()?.problem).toBeNull();
  });

  it('400 malformed: logs it, and sends nothing more until Tower starts again', async () => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 400, body: { error: 'malformed' } }];
    const r = reporter();
    await r.pass();
    clock += B;
    await r.pass();
    expect(calls).toHaveLength(1);
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: DEFECT });
    expect(logs).toEqual([`WARN Time reporting: ${DEFECT}`]);

    // A new start sends again.
    await reporter().pass();
    expect(calls).toHaveLength(2);
  });

  it.each([
    ['an index out of range', { error: 'bad-row', index: 7, reason: 'future' }],
    ['no index', { error: 'bad-row', reason: 'too-many-workspaces' }],
    ['an index that is not a whole number', { error: 'bad-row', index: '0', reason: 'too-many-workspaces' }],
    ['no bad-row at all', { error: 'something-new' }],
  ])('a 400 with %s is a defect too: no call is repeated unchanged', async (_, body) => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 400, body }];
    const r = reporter();
    await r.pass();
    await r.pass();
    expect(calls).toHaveLength(1);
    expect(r.status()?.problem).toBe(DEFECT);
  });

  it('401: sends nothing until the connection to the service changes', async () => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 401 }];
    const r = reporter();
    await r.pass();
    clock += B;
    await r.pass();
    expect(calls).toHaveLength(1);
    expect(r.status()?.problem).toBe(KEY_REFUSED);

    connection = { ...CONNECTION, sessionId: 'session-2' };
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
    expect(logs).toEqual([`WARN Time reporting: ${KEY_REFUSED}`, 'INFO Time reporting: sending again']);
  });

  it.each(['too-large', 'too-many-rows'])('413 %s: sends fewer rows a call', async (error) => {
    for (let i = 1; i <= 4; i++) insert(ago(i), ALPHA, i);
    replies = [{ status: 413, body: { error } }];
    await reporter().pass();
    expect(calls.map((call) => call.rows.length)).toEqual([4, 2, 2]);
    expect(marks().every((row) => (row as { sentAt: number | null }).sentAt === T0)).toBe(true);
  });

  it.each([
    [429, 'Codev Cloud asked Tower to send less often'],
    [503, 'Codev Cloud is unavailable'],
  ])('%i: waits for its Retry-After, then sends what is owed', async (status, problem) => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status, retryAfter: '600' }];
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem, nextTryAt: new Date(T0 + 600_000).toISOString() });
    clock = T0 + 599_000;
    await r.pass();
    expect(calls).toHaveLength(1);
    clock = T0 + 600_000;
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null, nextTryAt: null });
  });

  it('429 account-full: obeys a Retry-After of days, and the status says the account\'s store is full and when the next try is', async () => {
    const day = 24 * 60 * 60 * 1000;
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 429, body: { error: 'account-full' }, retryAfter: String((2 * day) / 1000) }];
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: ACCOUNT_FULL, nextTryAt: new Date(T0 + 2 * day).toISOString() });
    expect(logs).toEqual([`WARN Time reporting: ${ACCOUNT_FULL}`]);
    for (const at of [T0 + B, T0 + day, T0 + 2 * day - 1]) {
      clock = at;
      await r.pass();
    }
    expect(calls).toHaveLength(1);
    clock = T0 + 2 * day;
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null, nextTryAt: null });
  });

  it.each([
    ['a body it does not know', { error: 'something-new' }],
    ['no body', undefined],
  ])('429 with %s: obeyed by its Retry-After, as an HTTP date hours ahead', async (_, body) => {
    insert(ago(1), ALPHA, 1);
    const at = blockStartOf(T0) + 7 * 60 * 60 * 1000;
    replies = [{ status: 429, body, retryAfter: new Date(at).toUTCString() }];
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: SEND_LESS, nextTryAt: new Date(at).toISOString() });
    clock = at - 1;
    await r.pass();
    expect(calls).toHaveLength(1);
    clock = at;
    await r.pass();
    expect(calls).toHaveLength(2);
  });

  it('404: nothing is lost; no call for an hour; logged once', async () => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 404 }, { status: 404 }];
    const r = reporter();
    await r.pass();
    clock = T0 + TIME_REPORT_ABSENT_WAIT_MS - 1;
    await r.pass();
    expect(calls).toHaveLength(1);
    clock = T0 + TIME_REPORT_ABSENT_WAIT_MS;
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(marks()).toMatchObject([{ sentAt: null }]);
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: ABSENT });
    expect(logs).toEqual([`WARN Time reporting: ${ABSENT}`]);
  });

  it('no answer, or an answer without the rows accepted: nothing is marked, and the next pass tries again', async () => {
    insert(ago(1), ALPHA, 1);
    replies = ['no-answer', { status: 200, body: { accepted: 0 } }, { status: 500 }];
    const r = reporter();
    await r.pass();
    expect(r.status()?.problem).toBe('no answer from Codev Cloud: fetch failed');
    await r.pass();
    expect(r.status()?.problem).toBe('Codev Cloud answered without accepting the rows sent');
    await r.pass();
    expect(r.status()?.problem).toBe('Codev Cloud answered HTTP 500');
    expect(marks()).toMatchObject([{ sentAt: null }]);
    await r.pass();
    expect(marks()).toMatchObject([{ sentAt: T0 }]);
    expect(calls).toHaveLength(4);
  });

  it('a call with no answer within its timeout is aborted, and nothing is marked', async () => {
    insert(ago(1), ALPHA, 1);
    hangingFetch = true;
    const r = reporter();
    const pass = r.pass();
    const timeout = timers.find((timer) => timer.ms === TIME_REPORT_CALL_TIMEOUT_MS);
    expect(timeout?.unref).toHaveBeenCalled();
    timeout!.fn();
    await pass;
    expect(r.status()?.problem).toBe('no answer from Codev Cloud: it did not answer in time');
    expect(marks()).toMatchObject([{ sentAt: null }]);
  });

  it('a sent mark that cannot be saved stops the pass and says why; the rows are sent again later', async () => {
    insert(ago(1), ALPHA, 1);
    markFails = true;
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: 'the sent mark could not be saved: attempt to write a readonly database' });
    markFails = false;
    await r.pass();
    expect(calls).toHaveLength(2);
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
  });

  it('a 413 on a single row marks nothing and tries again at the next pass', async () => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 413, body: { error: 'too-large' } }];
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, problem: 'Codev Cloud answered HTTP 413' });
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 0, problem: null });
  });

  it('a server address that is not a URL: no call, and the status says why', async () => {
    insert(ago(1), ALPHA, 1);
    connection = { ...CONNECTION, serverUrl: 'not a url' };
    const r = reporter();
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()?.problem).toMatch(/server_url is not a URL/);
  });

  it('calls no cloud over plain http but a loopback one', async () => {
    insert(ago(1), ALPHA, 1);
    connection = { ...CONNECTION, serverUrl: 'http://cloud.example.test' };
    const r = reporter();
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()?.problem).toBe(INSECURE);
  });

  it('a malformed setting: no call, and the status names the key', async () => {
    insert(ago(1), ALPHA, 1);
    settings = new Error('tower.reportTime in ~/.codev/config.json must be true or false, got "yes"');
    const r = reporter();
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()).toMatchObject({ owedBlocks: null, problem: 'tower.reportTime in ~/.codev/config.json must be true or false, got "yes"' });
  });

  it('a record it cannot read: the owed count is not known, never zero', async () => {
    insert(ago(1), ALPHA, 1);
    const r = reporter();
    db.exec('DROP TABLE owner_input_blocks');
    await r.pass();
    expect(calls).toEqual([]);
    expect(r.status()).toMatchObject({ owedBlocks: null, problem: expect.stringMatching(/^the record of your input could not be read: /) });
  });

  it('runs a pass just after each block boundary, on unref()ed timers', async () => {
    insert(ago(1), ALPHA, 1);
    const r = reporter();
    r.start();
    expect(timers).toHaveLength(1);
    expect(timers[0].unref).toHaveBeenCalled();
    expect(T0 + timers[0].ms).toBe(blockStartOf(T0) + B + TIME_REPORT_PASS_DELAY_MS);
    clock = T0 + timers[0].ms;
    timers[0].fn();
    await r.pass();
    expect(calls).toHaveLength(1);
    expect(clock + timers[timers.length - 1].ms).toBe(blockStartOf(T0) + 2 * B + TIME_REPORT_PASS_DELAY_MS);
    r.stop();
  });

  it('reads Retry-After as seconds or as an HTTP date', () => {
    expect(retryAfterMs('120', T0)).toBe(120_000);
    expect(retryAfterMs(new Date(T0 + 30_000).toUTCString(), T0)).toBe(30_000);
    expect(retryAfterMs('soon', T0)).toBeNull();
    expect(retryAfterMs(null, T0)).toBeNull();
    // A wait no Date can hold is unreadable, so the status can always say when the next try is.
    expect(retryAfterMs('9'.repeat(400), T0)).toBeNull();
    expect(retryAfterMs('9000000000000', T0)).toBeNull();
  });

  it('a 429 whose Retry-After is out of range waits one block, and the status still reads', async () => {
    insert(ago(1), ALPHA, 1);
    replies = [{ status: 429, retryAfter: '9'.repeat(400) }];
    const r = reporter();
    await r.pass();
    expect(r.status()).toMatchObject({ owedBlocks: 1, nextTryAt: new Date(T0 + B).toISOString() });
  });
});

describe('Issue #2113 — the record keeps the sent mark, and what is owed', () => {
  let dir: string;
  let db: Database.Database;
  let clock: number;

  function recorder(keepUnsent: boolean, exclude: string[] = []) {
    return new OwnerInputRecorder({
      store: sqliteOwnerInputStore(() => db),
      workspaceOfTerminal: () => ALPHA,
      keepUnsent: () => unsentKeeping(() => ({ on: keepUnsent, exclude: new Set(exclude) }), () => namesFrom()),
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    });
  }

  const insert = (blockStart: number, workspacePath: string | null, inputs: number, sentAt: number | null = null) =>
    db.prepare('INSERT INTO owner_input_blocks (block_start, workspace_path, inputs, sent_at) VALUES (?, ?, ?, ?)').run(blockStart, workspacePath, inputs, sentAt);
  const rows = () =>
    db.prepare('SELECT block_start AS blockStart, workspace_path AS workspacePath, inputs, sent_at AS sentAt FROM owner_input_blocks ORDER BY block_start, workspace_path').all();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'air-2113-record-'));
    db = new Database(path.join(dir, 'global.db'));
    db.exec(GLOBAL_SCHEMA);
    clock = T0;
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rewriting a block keeps an unchanged row\'s mark and clears a changed one\'s', () => {
    const store = sqliteOwnerInputStore(() => db);
    const prune = { before: T0 - OWNER_INPUT_RETENTION_MS, keepUnsentSince: null };
    store.write([{ blockStart: ago(1), counts: new Map([[ALPHA, 2], [BETA, 3]]) }], prune);
    db.prepare('UPDATE owner_input_blocks SET sent_at = 111 WHERE inputs > 0').run();
    store.write([{ blockStart: ago(1), counts: new Map([[ALPHA, 2], [BETA, 4]]) }], prune);
    expect(rows()).toEqual([
      { blockStart: ago(1), workspacePath: null, inputs: 0, sentAt: null },
      { blockStart: ago(1), workspacePath: ALPHA, inputs: 2, sentAt: 111 },
      { blockStart: ago(1), workspacePath: BETA, inputs: 4, sentAt: null },
    ]);
  });

  const day = 24 * 60 * 60 * 1000;
  const old = blockStartOf(T0 - OWNER_INPUT_RETENTION_MS) - B;
  const tooOld = blockStartOf(T0 - OWNER_INPUT_UNSENT_RETENTION_MS) - B;

  it('while reporting is on, an unsent row with input is kept for 30 days; sent and coverage rows go at 25 h', () => {
    insert(old, null, 0);
    insert(old, ALPHA, 3);
    insert(old, BETA, 2, T0 - day);
    insert(old, '/w/gamma', 1, 0);
    insert(tooOld, ALPHA, 4);
    recorder(true).start();
    expect(rows()).toEqual([
      { blockStart: old, workspacePath: ALPHA, inputs: 3, sentAt: null },
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0, sentAt: null },
    ]);
  });

  it('while reporting is on, a listed workspace\'s unsent rows go at 25 h like every row; the others are kept', () => {
    insert(old, ALPHA, 3);
    insert(old, BETA, 2);
    insert(ago(3), BETA, 1);
    recorder(true, ['beta']).start();
    expect(rows()).toEqual([
      { blockStart: old, workspacePath: ALPHA, inputs: 3, sentAt: null },
      { blockStart: ago(3), workspacePath: BETA, inputs: 1, sentAt: null },
      { blockStart: blockStartOf(T0), workspacePath: null, inputs: 0, sentAt: null },
    ]);
  });

  it('unsentKeeping: off keeps nothing past 25 h; on lists by address or directory name; malformed drops nothing early', () => {
    const namer = vi.fn(() => namesFrom({ [BETA]: 'renamed' }));
    expect(unsentKeeping(() => ({ on: false, exclude: new Set(['alpha']) }), namer)).toBeNull();
    const keeping = unsentKeeping(() => ({ on: true, exclude: new Set(['alpha', 'renamed']) }), namer);
    expect(namer).not.toHaveBeenCalled();
    expect([ALPHA, BETA, '/w/gamma'].map((p) => keeping?.listed(p))).toEqual([true, true, false]);
    expect(namer).toHaveBeenCalledTimes(1);
    const malformed = unsentKeeping(() => { throw new Error('tower.reportTime in ~/.codev/config.json must be true or false, got "yes"'); }, namer);
    expect(malformed?.listed(ALPHA)).toBe(false);
  });

  it('while it is off, every row is pruned at 25 h, as before', () => {
    insert(old, ALPHA, 3);
    insert(old, BETA, 2, T0 - day);
    recorder(false).start();
    expect(rows()).toEqual([{ blockStart: blockStartOf(T0), workspacePath: null, inputs: 0, sentAt: null }]);
  });

  it('rows kept longer for sending never reach the Overview', () => {
    // A Tower off for two days and started now, holding an unsent row from before.
    insert(blockStartOf(T0 - 2 * day), ALPHA, 5);
    const r = recorder(true);
    r.start();
    const report = r.report(T0);
    expect(report.minutes).toEqual([]);
    expect(report.time.since).toBe(new Date(blockStartOf(T0)).toISOString());
  });
});

describe('Issue #2113 — migration v24 (owner_input_blocks.sent_at)', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'air-2113-v24-'));
    db = new Database(path.join(dir, 'global.db'));
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A database at v23, its table without the column. */
  function buildV23(): void {
    db.exec(`CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    for (let v = 1; v <= 23; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
    db.exec('CREATE TABLE owner_input_blocks (block_start INTEGER NOT NULL, workspace_path TEXT, inputs INTEGER NOT NULL)');
    db.exec('CREATE INDEX idx_owner_input_blocks_start ON owner_input_blocks(block_start)');
    db.prepare('INSERT INTO owner_input_blocks VALUES (?, ?, ?)').run(720_000, ALPHA, 4);
  }

  const tableInfo = (target: Database.Database) =>
    target.prepare(`SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info('owner_input_blocks')`).all();

  it('adds the column, unsent for every row, leaving the table as a fresh install has it; and runs once', () => {
    buildV23();
    const logs: string[] = [];
    runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: path.join(dir, 'run') });
    expect(logs.some((m) => m.includes('Issue #2113'))).toBe(true);
    expect(db.prepare('SELECT block_start, workspace_path, inputs, sent_at FROM owner_input_blocks').all())
      .toEqual([{ block_start: 720_000, workspace_path: ALPHA, inputs: 4, sent_at: null }]);
    const fresh = new Database(':memory:');
    try {
      fresh.exec(GLOBAL_SCHEMA);
      expect(tableInfo(db)).toEqual(tableInfo(fresh));
    } finally {
      fresh.close();
    }

    logs.length = 0;
    runGlobalMigrations(db, { log: (m) => logs.push(m), runDir: path.join(dir, 'run') });
    expect(logs).toEqual([]);
    expect((db.prepare('SELECT COUNT(*) AS n FROM _migrations WHERE version = 24').get() as { n: number }).n).toBe(1);
  });
});

describe('Issue #2113 — tower.reportTime and tower.reportTimeExclude', () => {
  let home: string;
  let saved: Record<string, string | undefined>;

  const write = (value: unknown) => {
    fs.mkdirSync(path.join(home, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codev', 'config.json'), JSON.stringify(value));
  };

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'air-2113-home-'));
    saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('is off by default, and reads the list lower-cased', () => {
    expect(machineTimeReportSettings()).toEqual({ on: false, exclude: new Set() });
    expect(machineUnsentKeeping()).toBeNull();
    write({ tower: { reportTime: true, reportTimeExclude: ['Alpha', 'beta'] } });
    expect(machineTimeReportSettings()).toEqual({ on: true, exclude: new Set(['alpha', 'beta']) });
    // Kept for sending; which workspaces are listed is asked of the record's rows (not here).
    expect(machineUnsentKeeping()).not.toBeNull();
  });

  it('a malformed value is an error naming the key; the list is never quoted', () => {
    for (const bad of ['yes', 1, null]) {
      write({ tower: { reportTime: bad } });
      expect(() => loadMachineConfig()).toThrow(`tower.reportTime in ~/.codev/config.json must be true or false, got ${JSON.stringify(bad)}`);
    }
    for (const bad of ['alpha', ['alpha', 3], ['']]) {
      write({ tower: { reportTime: true, reportTimeExclude: bad } });
      expect(() => loadMachineConfig()).toThrow(/^tower\.reportTimeExclude in ~\/\.codev\/config\.json must be a list of workspace names$/);
    }
    // Meanwhile the record drops nothing early.
    expect(machineUnsentKeeping()?.listed('/w/alpha')).toBe(false);
  });
});
