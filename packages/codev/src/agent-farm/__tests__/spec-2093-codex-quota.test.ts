/**
 * Spec 2093 (R7c, test scenario 8b): Codex's quota from its rollouts, read from fixture rollouts in
 * a temporary Codex home. Account ids, figures and paths are made up.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessQuota } from '@cluesmith/codev-types';
import {
  CODEX_NO_CALL_REASON,
  CODEX_QUOTA_FLOOR_MS,
  CODEX_READ_CAP_BYTES,
  CodexQuotaReader,
  codexWindowLabel,
} from '../servers/quota/codex-quota.js';
import { quotaAccountKey } from '../servers/quota/account-key.js';

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const ACCOUNT_A = 'acct-made-up-aaaa1111';
const ACCOUNT_B = 'acct-made-up-bbbb2222';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-codex-'));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

function meta(account: string | null): string {
  const payload: Record<string, unknown> = { id: 'session', cwd: '/work/example', base_instructions: 'x'.repeat(5000) };
  if (account !== null) payload.creator_account_id = account;
  return JSON.stringify({ timestamp: new Date(NOW - 2 * HOUR).toISOString(), type: 'session_meta', payload });
}

interface Limits {
  at: number;
  primary?: { used: number; minutes: number; resetsAt: number } | null;
  secondary?: { used: number; minutes: number; resetsAt: number } | null;
  plan?: string;
}

function tokenCount(limits: Limits): string {
  const window = (w: Limits['primary']) => (w ? { used_percent: w.used, window_minutes: w.minutes, resets_at: Math.floor(w.resetsAt / 1000) } : null);
  return JSON.stringify({
    timestamp: new Date(limits.at).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, total_tokens: 15 } },
      rate_limits: {
        limit_id: 'codex',
        primary: window(limits.primary ?? null),
        secondary: window(limits.secondary ?? null),
        credits: null,
        plan_type: limits.plan ?? 'pro',
      },
    },
  });
}

function filler(bytes: number): string {
  return JSON.stringify({ timestamp: new Date(NOW - HOUR).toISOString(), type: 'response_item', payload: { type: 'message', content: 'y'.repeat(bytes) } });
}

/** A rollout under `sessions/YYYY/MM/DD/`, modified `ageMs` ago. */
function rollout(name: string, lines: string[], ageMs: number, day = '2026/12/05'): string {
  const dir = path.join(home, '.codex', 'sessions', ...day.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-${name}.jsonl`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const at = new Date(NOW - ageMs);
  fs.utimesSync(file, at, at);
  return file;
}

function signIn(account: string): void {
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: { id_token: 'made-up', access_token: 'made-up', refresh_token: 'made-up', account_id: account },
  }));
}

async function read(reader: CodexQuotaReader): Promise<MachineHarnessQuota> {
  reader.ask();
  await reader.settled();
  return reader.ask();
}

const FIVE_HOUR = 300;
const WEEK = 7 * 24 * 60;

describe('Spec 2093 — Codex quota from rollouts', () => {
  it('keeps the newest reading per account, the current sign-in first and unlabelled', async () => {
    rollout('a-older', [meta(ACCOUNT_A), tokenCount({ at: NOW - 5 * HOUR, primary: { used: 30, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 5 * HOUR);
    rollout('a-newer', [
      meta(ACCOUNT_A),
      tokenCount({ at: NOW - 2 * HOUR, primary: { used: 35, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } }),
      filler(200),
      tokenCount({
        at: NOW - HOUR,
        primary: { used: 41.5, minutes: FIVE_HOUR, resetsAt: NOW + 2 * HOUR },
        secondary: { used: 6, minutes: WEEK, resetsAt: NOW + 72 * HOUR },
        plan: 'pro',
      }),
    ], HOUR);
    rollout('b', [meta(ACCOUNT_B), tokenCount({ at: NOW - 3 * HOUR, primary: { used: 80, minutes: FIVE_HOUR, resetsAt: NOW + HOUR }, plan: 'plus' })], 3 * HOUR, '2026/12/01');
    signIn(ACCOUNT_A);

    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota.state).toBe('read');
    expect(quota.accounts).toEqual([
      {
        label: null,
        current: true,
        // Issue #2452: from session_meta's creator_account_id.
        accountKey: quotaAccountKey('codex', ACCOUNT_A),
        plan: 'pro',
        asOf: new Date(NOW - HOUR).toISOString(),
        groups: [{
          name: null,
          windows: [
            { label: '5-hour', usedPercent: 41.5, resetsAt: new Date(Math.floor((NOW + 2 * HOUR) / 1000) * 1000).toISOString() },
            { label: 'weekly', usedPercent: 6, resetsAt: new Date(Math.floor((NOW + 72 * HOUR) / 1000) * 1000).toISOString() },
          ],
        }],
      },
      {
        label: '…2222',
        current: false,
        accountKey: quotaAccountKey('codex', ACCOUNT_B),
        plan: 'plus',
        asOf: new Date(NOW - 3 * HOUR).toISOString(),
        groups: [{ name: null, windows: [expect.objectContaining({ label: '5-hour', usedPercent: 80 })] }],
      },
    ]);
  });

  it('without a readable sign-in, every account is labelled by its id', async () => {
    rollout('a', [meta(ACCOUNT_A), tokenCount({ at: NOW - HOUR, primary: { used: 10, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], HOUR);
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota.accounts.map((a) => [a.label, a.current])).toEqual([['…1111', false]]);
  });

  it('passes over a file without rate_limits, and one with no account', async () => {
    rollout('a-old', [meta(ACCOUNT_A), tokenCount({ at: NOW - 6 * HOUR, primary: { used: 22, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 6 * HOUR);
    rollout('a-new-no-limits', [meta(ACCOUNT_A), filler(100), filler(100)], HOUR);
    rollout('no-account', [meta(null), tokenCount({ at: NOW - HOUR, primary: { used: 99, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], HOUR / 2);
    signIn(ACCOUNT_A);
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota.accounts).toHaveLength(1);
    expect(quota.accounts[0].groups[0].windows[0].usedPercent).toBe(22);
  });

  it('reads back no further than 1 MB from a file\'s end', async () => {
    rollout('a-old', [meta(ACCOUNT_A), tokenCount({ at: NOW - 6 * HOUR, primary: { used: 12, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 6 * HOUR);
    // Its reading sits more than 1 MB before the end, so it is passed over for the older file's.
    const pad = Array.from({ length: 12 }, () => filler(100 * 1024));
    rollout('a-far', [meta(ACCOUNT_A), tokenCount({ at: NOW - 2 * HOUR, primary: { used: 77, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } }), ...pad], HOUR);
    expect(pad.join('\n').length).toBeGreaterThan(CODEX_READ_CAP_BYTES);
    signIn(ACCOUNT_A);
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota.accounts[0].groups[0].windows[0].usedPercent).toBe(12);
  });

  it('finds a reading across 64 KB steps, and passes over a line cut off mid-write', async () => {
    const lines = [
      meta(ACCOUNT_A),
      tokenCount({ at: NOW - 2 * HOUR, primary: { used: 55, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } }),
      filler(300 * 1024),
    ];
    const file = rollout('a', lines, HOUR);
    // A last line still being written.
    fs.appendFileSync(file, tokenCount({ at: NOW - HOUR, primary: { used: 66, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } }).slice(0, 90));
    fs.utimesSync(file, new Date(NOW - HOUR), new Date(NOW - HOUR));
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota.accounts[0].groups[0].windows[0].usedPercent).toBe(55);
  });

  it('a rollout last written before the window is not read', async () => {
    rollout('a', [meta(ACCOUNT_A), tokenCount({ at: NOW - 30 * HOUR, primary: { used: 10, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 25 * HOUR);
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, '.codex') }));
    expect(quota).toEqual({ harness: 'codex', state: 'unavailable', reason: CODEX_NO_CALL_REASON, nextTryAt: null, accounts: [] });
  });

  it('no sessions directory is no Codex call, not a failure', async () => {
    const quota = await read(new CodexQuotaReader({ now: () => NOW, codexHome: path.join(home, 'absent') }));
    expect(quota).toMatchObject({ state: 'unavailable', reason: CODEX_NO_CALL_REASON });
  });

  it('names windows by their minutes', () => {
    expect(codexWindowLabel(300)).toBe('5-hour');
    expect(codexWindowLabel(10080)).toBe('weekly');
    expect(codexWindowLabel(60)).toBe('60-minute');
    expect(codexWindowLabel(null)).toBeNull();
    expect(codexWindowLabel(0)).toBeNull();
  });

  it('reading… before the first pass ends; at most one pass a minute', async () => {
    rollout('a', [meta(ACCOUNT_A), tokenCount({ at: NOW - HOUR, primary: { used: 10, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], HOUR);
    let now = NOW;
    const reader = new CodexQuotaReader({ now: () => now, codexHome: path.join(home, '.codex') });
    expect(reader.ask().state).toBe('reading');
    await reader.settled();
    expect(reader.ask().accounts[0].groups[0].windows[0].usedPercent).toBe(10);

    rollout('a', [meta(ACCOUNT_A), tokenCount({ at: NOW, primary: { used: 20, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 0);
    now += CODEX_QUOTA_FLOOR_MS - 1;
    reader.ask();
    await reader.settled();
    expect(reader.ask().accounts[0].groups[0].windows[0].usedPercent).toBe(10);
    now += 1;
    reader.ask();
    await reader.settled();
    expect(reader.ask().accounts[0].groups[0].windows[0].usedPercent).toBe(20);
  });

  it('stops a pass at its 5 s budget', async () => {
    rollout('a', [meta(ACCOUNT_A), tokenCount({ at: NOW - HOUR, primary: { used: 10, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], HOUR);
    rollout('b', [meta(ACCOUNT_B), tokenCount({ at: NOW - 2 * HOUR, primary: { used: 20, minutes: FIVE_HOUR, resetsAt: NOW + HOUR } })], 2 * HOUR);
    let calls = 0;
    const logs: string[] = [];
    // The clock jumps past the budget once the first file has been read.
    const reader = new CodexQuotaReader({
      now: () => (calls++ < 2 ? NOW : NOW + 6000),
      codexHome: path.join(home, '.codex'),
      log: (_level, message) => logs.push(message),
    });
    const quota = await read(reader);
    expect(quota.accounts).toHaveLength(1);
    expect(logs.some((l) => l.includes('budget'))).toBe(true);
  });
});
