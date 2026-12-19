import { expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAddress, MachineHarnessQuota, MachineQuotaAccount } from '@cluesmith/codev-types';
import { resolveQuotaAlarmSettings, type CodevConfig } from '../../lib/config.js';
import { ClaudeUsageReader } from '../servers/quota/claude-usage.js';
import { observeTowerQuota, QuotaReaders, towerQuotaReaders } from '../servers/quota/index.js';
import { resolveUsageHome } from '../servers/quota/usage-home.js';
import { QuotaWatch, runningQuotaHarnesses, type AlarmResult } from '../servers/quota/watch.js';
import { formatQuotaWatchMessage } from '../utils/message-format.js';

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

function fixture(to: AgentAddress | null = null, lines = [60, 75, 90], restored?: ReadonlyMap<string, string>) {
  let now = START;
  const send = vi.fn<(to: AgentAddress | null, body: string) => Promise<AlarmResult>>().mockResolvedValue({ outcome: 'accepted' });
  const poll = vi.fn();
  const warn = vi.fn();
  const settled = vi.fn<() => Map<string, { outcome: 'accepted' } | { outcome: 'refused'; reason: string }>>(() => new Map());
  const watch = new QuotaWatch({ now: () => now, settings: () => ({ to, lines }), send, poll, warn, settled }, restored);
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

it('tells only the Machine Manager about bad settings once per error until the settings are good again', async () => {
  let now = START;
  const badAddress = { quota: { alarmTo: 'afx://private-input/architect' } };
  const badLine = { quota: { alarmLines: [123.456] } };
  let config: CodevConfig = badAddress;
  const send = vi.fn<(to: AgentAddress | null, body: string) => Promise<AlarmResult>>().mockResolvedValue({ outcome: 'accepted' });
  const poll = vi.fn();
  const watch = new QuotaWatch({
    now: () => now, settings: () => resolveQuotaAlarmSettings(config), send, poll,
    settled: () => new Map(), warn: vi.fn(),
  });
  const read = () => watch.reading({
    harness: 'claude', state: 'read', reason: null, nextTryAt: null, accounts: [account(now, 92)],
  });
  const advance = async (next: CodevConfig) => {
    config = next;
    now += MINUTE;
    read();
    watch.tick();
    await completeSend();
  };
  read();
  await completeSend();
  await advance(badAddress);
  await advance(badLine);
  await advance(badAddress);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenNthCalledWith(1, null, expect.stringContaining('quota.alarmTo'));
  expect(send).toHaveBeenNthCalledWith(2, null, expect.stringContaining('quota.alarmLines'));
  for (const [, body] of send.mock.calls) {
    expect(body).toContain('the quota watch is off until it is fixed');
    expect(body).not.toMatch(/private-input|123\.456|90% line/);
  }
  expect(poll).not.toHaveBeenCalled();
  await advance({ quota: { alarmLines: [] } }); // Good config, even though the owner disabled alarms.
  await advance(badAddress);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenNthCalledWith(3, null, expect.stringContaining('quota.alarmTo'));
});

it('alarms once per threshold, account and window; a completed reset tells and re-arms', async () => {
  const f = fixture();
  f.feed(account(START, 75));
  expect(f.send.mock.calls[0][1]).toContain('75% line (first reading since Tower started)');
  expect(f.send.mock.calls[0][1]).not.toContain('60% line');
  expect(f.send.mock.calls[0][1]).not.toMatch(/test@example|private-plan/);
  await completeSend();

  f.clock(START + MINUTE);
  f.feed(account(START + MINUTE, 30));
  f.feed(account(START + MINUTE + 1, 76, { reset: END + MINUTE }));
  expect(f.send).toHaveBeenCalledTimes(1); // a dip and drift of the reset prediction aren't resets

  f.clock(START + 2 * MINUTE);
  f.feed(account(START + 2 * MINUTE, 92, { reset: END + MINUTE }));
  expect(f.send.mock.calls[1][1]).toMatch(/^Quota watch: 90% line —/);
  await completeSend();

  f.clock(END + MINUTE);
  f.feed(account(END + MINUTE, 61, { reset: END + 60 * MINUTE }));
  expect(f.send.mock.calls[2][1]).toContain('window reset');
  expect(f.send.mock.calls[2][1]).toContain('60% line');
  expect(f.send.mock.calls[2][1]).not.toContain('75% line');
  expect(f.send.mock.calls[2][1]).not.toContain('first reading since Tower started');
  await completeSend();

  f.clock(END + 2 * MINUTE);
  const first = account(END + 2 * MINUTE, 61, { key: 'b'.repeat(16), current: false, reset: END + 60 * MINUTE });
  first.groups[0].windows.push({ label: 'weekly', usedPercent: 61, resetsAt: iso(END + 6000 * MINUTE) });
  f.feed(first);
  expect(f.send.mock.calls[3][1].match(/60% line/g)).toHaveLength(2);
  expect(f.send.mock.calls[3][1]).toContain('current no');
});

it('reports only the highest line in the first reading and keeps all the lower lines quiet', async () => {
  const f = fixture();
  const key = '0123456789abcdef';
  f.feed(account(START, 92, { key }));
  const raw = f.send.mock.calls[0][1];
  expect(formatQuotaWatchMessage(raw)).toBe([
    '### [TOWER, quota watch] ###',
    'Quota watch: 90% line (first reading since Tower started) — claude · 0123456789abcdef · "5-hour" · 92% used · reset 2026-12-01T15:00:00.000Z · read 2026-12-01T10:00:00.000Z · current yes',
    '###############################',
  ].join('\n'));
  await completeSend();

  for (const [minute, share] of [[1, 65], [2, 80], [3, 92]]) {
    f.clock(START + minute * MINUTE);
    f.feed(account(START + minute * MINUTE, share, { key }));
    f.watch.tick();
  }
  expect(f.send).toHaveBeenCalledTimes(1);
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

it('reports a refusal of a queued notice restored after Tower restarts, without resending it', async () => {
  const body = 'Quota watch: a previously queued alarm';
  const f = fixture(remote, [60], new Map([['before-restart', body]]));
  f.watch.tick();
  expect(f.send).not.toHaveBeenCalled();
  f.settled.mockReturnValueOnce(new Map([['before-restart', { outcome: 'refused', reason: 'no-grant' }]]));
  f.watch.tick();
  await completeSend();
  expect(f.send.mock.calls).toEqual([[null, `${body}\nQuota watch: configured destination refused (no-grant)`]]);
});

it('does not lose an alarm if its send could not enqueue, or retry before the next minute', async () => {
  const f = fixture(remote, [60]);
  f.send.mockRejectedValueOnce(new Error('db busy'));
  f.feed(account(START, 61));
  await completeSend();
  f.watch.tick();
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.warn).toHaveBeenCalledWith(expect.stringContaining('db busy'));
  f.clock(START + MINUTE);
  f.watch.tick();
  expect(f.send.mock.calls[1]).toEqual(f.send.mock.calls[0]);
  await completeSend();
});

it('polls only harnesses of live workspace agents and a running Machine Manager', () => {
  const entries = new Map([['work', {
    builders: new Map([['AIR-1', 'gemini'], ['air-2', 'dead'], ['air-3', 'relaunch']]),
    architects: new Map([['main', 'claude'], ['offline', 'offline']]),
  }]]);
  const sessions = new Map([
    ['gemini', { status: 'running', awaitingRestart: false, app: 'agy' }],
    ['claude', { status: 'running', awaitingRestart: false, app: 'claude' }],
    ['dead', { status: 'running', awaitingRestart: false, app: 'codex' }],
    ['relaunch', { status: 'running', awaitingRestart: true, app: 'codex' }],
    ['offline', { status: 'exited', awaitingRestart: false, app: 'codex' }],
    ['manager', { status: 'running', awaitingRestart: false, app: 'codex' }],
  ]);
  const alive = vi.fn((_scope: string, name: string) => name !== 'air-2');
  const profile = vi.fn((session: { app: string }) => session.app);
  const running = (terminalId: string | null) => runningQuotaHarnesses(entries, { terminalId, harness: 'codex' },
    (id) => sessions.get(id), alive, profile);
  expect(running(null)).toEqual(new Set(['gemini', 'claude']));
  expect(alive).toHaveBeenCalledWith('work', 'air-1');
  expect(profile.mock.calls.map(([session]) => session.app)).toEqual(['agy', 'claude']);
  expect(running('manager')).toEqual(new Set(['codex', 'gemini', 'claude']));
});

it('a watch observer fault does not turn a fixture quota read into a reader failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'quota-watch-observer-'));
  try {
    const day = join(root, '.codex', 'sessions', ...iso(Date.now()).slice(0, 10).split('-'));
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, 'rollout-fixture.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { creator_account_id: 'fixture' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: {
        primary: { used_percent: 62, window_minutes: 300 },
      } } }),
      '',
    ].join('\n'));
    const home = resolveUsageHome({ CODEV_TOWER_USAGE_HOME: root });
    if (home.kind !== 'fixture') throw new Error('test must use a fixture home');
    const log = vi.fn();
    observeTowerQuota(() => { throw new Error('observer failed'); });
    const { readers } = towerQuotaReaders(home.paths, log);
    readers.poll(new Set(['codex']));
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('observer failed')));
  } finally {
    observeTowerQuota(undefined);
    rmSync(root, { recursive: true, force: true });
  }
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
