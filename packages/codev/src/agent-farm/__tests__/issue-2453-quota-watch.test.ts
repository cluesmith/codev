import { expect, it, vi } from 'vitest';
import type { AgentAddress, MachineHarnessQuota, MachineQuotaAccount } from '@cluesmith/codev-types';
import { resolveQuotaAlarmSettings } from '../../lib/config.js';
import { ClaudeUsageReader } from '../servers/quota/claude-usage.js';
import { QuotaReaders } from '../servers/quota/index.js';
import { QuotaWatch, type AlarmResult } from '../servers/quota/watch.js';

const MINUTE = 60_000;
const START = Date.parse('2026-12-01T10:00:00Z');
const END = START + 5 * 60 * MINUTE;
const iso = (ms: number) => new Date(ms).toISOString();
const remote: AgentAddress = { tower: 'peer', workspace: 'work', kind: 'architect', name: 'main' };

function account(asOf: number, usedPercent: number | null, options?: { key?: string | null; reset?: number; current?: boolean }): MachineQuotaAccount {
  return {
    current: options?.current ?? true, accountKey: options?.key === undefined ? 'a'.repeat(16) : options.key,
    asOf: iso(asOf), label: 'test@example.invalid', plan: 'private-plan',
    groups: [{ name: null, windows: [{ label: '5-hour', usedPercent, resetsAt: iso(options?.reset ?? END) }] }],
  };
}

function fixture(to: AgentAddress | null = null, lines = [60, 75, 90]) {
  let now = START;
  const send = vi.fn<(to: AgentAddress | null, body: string) => Promise<AlarmResult>>().mockResolvedValue({ outcome: 'accepted' });
  const poll = vi.fn();
  const warn = vi.fn();
  const settled = vi.fn<() => Map<string, { outcome: 'accepted' } | { outcome: 'refused'; reason: string }>>(() => new Map());
  const watch = new QuotaWatch({ now: () => now, settings: () => ({ to, lines }), send, poll, warn, settled });
  const feed = (...accounts: MachineQuotaAccount[]) => {
    watch.reading({ harness: 'claude', state: 'read', nextTryAt: null, reason: null, accounts });
  };
  return { watch, feed, send, poll, warn, settled, clock: (at: number) => { now = at; } };
}

async function completeSend() {
  // Allow the promise's result handling and finally to run; no wall-clock sleeps.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

it('accepts machine settings with defaults, and names malformed keys without quoting the value', () => {
  expect(resolveQuotaAlarmSettings({})).toEqual({ lines: [60, 75, 90], to: null });
  expect(resolveQuotaAlarmSettings({ quota: { alarmLines: [], alarmTo: 'work:architect' } }))
    .toEqual({ lines: [], to: { workspace: 'work', kind: 'architect' } });
  expect(resolveQuotaAlarmSettings({ quota: { alarmLines: [90, 60, 60], alarmTo: 'afx://peer/work:architect:main' } }))
    .toEqual({ lines: [60, 90], to: remote });
  expect(() => resolveQuotaAlarmSettings({ quota: { alarmTo: 'afx://peer/architect' } })).toThrow('quota.alarmTo');
  expect(() => resolveQuotaAlarmSettings({ quota: { alarmLines: [101] } })).toThrow('quota.alarmLines');
});

it('alarms once per threshold, account and window; a completed reset tells and re-arms', async () => {
  const f = fixture();
  f.feed(account(START, 75));
  expect(f.send).toHaveBeenCalledWith(null, expect.stringContaining('60% line'));
  expect(f.send.mock.calls[0][1]).toContain('75% line');
  expect(f.send.mock.calls[0][1]).not.toMatch(/test@example|private-plan/);
  await completeSend();

  f.clock(START + MINUTE);
  f.feed(account(START + MINUTE, 30));
  f.feed(account(START + MINUTE + 1, 76, { reset: END + MINUTE }));
  expect(f.send).toHaveBeenCalledTimes(1); // a dip and drift of the reset prediction aren't resets

  f.clock(START + 2 * MINUTE);
  f.feed(account(START + 2 * MINUTE, 92, { reset: END + MINUTE }));
  expect(f.send.mock.calls[1][1]).toMatch(/^Quota watch: 90% line/);
  await completeSend();

  f.clock(END + MINUTE);
  f.feed(account(END + MINUTE, 61, { reset: END + 60 * MINUTE }));
  expect(f.send.mock.calls[2][1]).toContain('window reset');
  expect(f.send.mock.calls[2][1]).toContain('60% line');
  expect(f.send.mock.calls[2][1]).not.toContain('75% line');
  await completeSend();

  f.clock(END + 2 * MINUTE);
  const first = account(END + 2 * MINUTE, 61, { key: 'b'.repeat(16), current: false, reset: END + 60 * MINUTE });
  first.groups[0].windows.push({ label: 'weekly', usedPercent: 61, resetsAt: iso(END + 6000 * MINUTE) });
  f.feed(first);
  expect(f.send.mock.calls[3][1].match(/60% line/g)).toHaveLength(2);
  expect(f.send.mock.calls[3][1]).toContain('current no');
});

it('uses the harness alone for unknown accounts without merging them with a known key or guessing a switch', async () => {
  const f = fixture(null, [60]);
  f.feed(account(START, 61, { key: null }));
  expect(f.send.mock.calls[0][1]).toContain('account not known');
  await completeSend();
  f.clock(START + MINUTE);
  f.feed(account(START + MINUTE, 62, { key: null }));
  expect(f.send).toHaveBeenCalledTimes(1);
  f.feed(account(START + MINUTE, 62));
  expect(f.send.mock.calls[1][1]).toContain('60% line');
  expect(f.send.mock.calls[1][1]).not.toContain('account changed');
  await completeSend();
  f.clock(START + 2 * MINUTE);
  f.feed(account(START + 2 * MINUTE, 20, { key: 'b'.repeat(16) }));
  expect(f.send.mock.calls[2][1]).toContain('current account changed');
  await completeSend();
  f.clock(START + 3 * MINUTE);
  f.feed(account(START + 3 * MINUTE, 20, { key: 'b'.repeat(16) }));
  expect(f.send).toHaveBeenCalledTimes(3);
});

it('sends at most one batch a minute across harnesses and does not poll or send when disabled', async () => {
  const f = fixture(remote);
  f.feed(account(START, 60));
  await completeSend();
  f.clock(START + 1);
  f.feed(account(START + 1, 75));
  f.watch.reading({ harness: 'gemini', state: 'read', reason: null, nextTryAt: null, accounts: [account(START + 1, 62, { key: null })] });
  f.clock(START + MINUTE - 1);
  f.watch.tick();
  expect(f.send).toHaveBeenCalledTimes(1);
  f.clock(START + MINUTE);
  f.watch.tick();
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.send.mock.calls[1][0]).toEqual(remote);
  expect(f.send.mock.calls[1][1]).toMatch(/75% line.*claude[^\n]*\n.*60% line.*gemini/);

  const off = fixture(remote, []);
  off.feed(account(START, 100));
  off.watch.tick();
  expect(off.send).not.toHaveBeenCalled();
  expect(off.poll).not.toHaveBeenCalled();
});

it('keeps held mail in the outbox; reports a refusal once per reason until the destination succeeds', async () => {
  const f = fixture(remote);
  f.send.mockResolvedValueOnce({ outcome: 'queued', id: 'a' });
  f.feed(account(START, 60));
  await completeSend();

  const tick = async (minute: number) => {
    f.clock(START + minute * MINUTE);
    f.watch.tick();
    await completeSend();
  };

  await tick(1);
  expect(f.send).toHaveBeenCalledTimes(1); // not sent again, and not routed to the manager while held
  f.settled.mockReturnValueOnce(new Map([['a', { outcome: 'refused', reason: 'no-grant' }]]));
  await tick(2);
  expect(f.send.mock.calls[1][0]).toBeNull();
  expect(f.send.mock.calls[1][1]).toContain(f.send.mock.calls[0][1]);
  expect(f.send.mock.calls[1][1]).toContain('no-grant');

  f.send.mockResolvedValueOnce({ outcome: 'refused', reason: 'no-grant' });
  f.feed(account(START + 2 * MINUTE, 75));
  await tick(3);
  await tick(4);
  expect(f.send.mock.calls.map(([to]) => to)).toEqual([remote, null, remote]);

  f.feed(account(START + 4 * MINUTE, 90)); // succeeds
  await completeSend();
  f.send.mockResolvedValueOnce({ outcome: 'refused', reason: 'no-grant' });
  f.feed(account(START + 4 * MINUTE + 1, 60, { key: 'b'.repeat(16), current: false }));
  await tick(5);
  await tick(6);
  expect(f.send.mock.calls.map(([to]) => to)).toEqual([remote, null, remote, remote, remote, null]);
});

it('poll is selective, shares the foreground attempt, and never cuts a refusal hold short', async () => {
  let now = START;
  const onReading = vi.fn();
  let answer!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
  const claude = new ClaudeUsageReader({
    now: () => now, onReading, fetch, readAccountFile: async () => null,
    readCredential: async () => JSON.stringify({ claudeAiOauth: {
      accessToken: 'fake-token', expiresAt: START + 24 * 60 * MINUTE, accountUuid: 'fake-account',
    } }),
    usageUrl: { url: 'http://127.0.0.1:9/usage' }, userAgent: 'test',
  });
  const unused = { ask: vi.fn<() => MachineHarnessQuota>(), dropInFlight: vi.fn() };
  const readers = new QuotaReaders({ quotaCalls: () => true, claude, agy: unused, codex: unused });
  readers.poll(new Set());
  expect(fetch).not.toHaveBeenCalled();
  claude.ask(); // foreground starts the attempt
  now += 31 * MINUTE;
  readers.poll(new Set(['claude']));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  answer(new Response('', { status: 429 }));
  await claude.settled();
  expect(onReading).not.toHaveBeenCalled();

  now += 59 * MINUTE;
  readers.poll(new Set(['claude']));
  await completeSend();
  expect(fetch).toHaveBeenCalledTimes(1);
  now += MINUTE;
  readers.poll(new Set(['claude']));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  answer(new Response(JSON.stringify({ five_hour: { utilization: 65, resets_at: iso(END) } })));
  await claude.settled();
  expect(onReading).toHaveBeenCalledWith(expect.objectContaining({ state: 'read' }));
  now += 30 * MINUTE;
  readers.poll(new Set(['claude']));
  await completeSend();
  expect(fetch).toHaveBeenCalledTimes(2); // more than 30 quiet minutes, not at 30 exactly
  expect(unused.ask).not.toHaveBeenCalled();
});
