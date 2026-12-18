/**
 * Spec 2093 (R7b, test scenario 8a): Claude's quota from its undocumented usage endpoint.
 *
 * A fake clock and a fake fetch; the credential and account file are made up. Nothing here reads a
 * real Keychain, calls a real endpoint or holds a real token.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineHarnessQuota } from '@cluesmith/codev-types';
import {
  CLAUDE_CHANGED_REASON,
  CLAUDE_NO_SUBSCRIPTION_REASON,
  CLAUDE_RATE_LIMITED_REASON,
  CLAUDE_STALE_REASON,
  CLAUDE_UNNAMED_ACCOUNT,
  CLAUDE_USAGE_BETA,
  ClaudeUsageReader,
  claudeCredentialReader,
  keychainCredentialReader,
  optionalFileReader,
  parseClaudeUsage,
  rateLimitHoldMs,
  type ExecFile,
  type UsageFetch,
} from '../servers/quota/claude-usage.js';
import { claudeKeychainService } from '../servers/quota/usage-home.js';
import { quotaAccountKey } from '../servers/quota/account-key.js';

const URL = 'http://127.0.0.1:9/api/oauth/usage';
const START = Date.parse('2026-12-05T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Made up: shaped like Claude Code's tokens, and nothing else. */
const TOKEN = 'sk-ant-oat01-MADEUP-access-token-0000000000';
const REFRESH = 'sk-ant-ort01-MADEUP-refresh-token-000000000';

/** The answer's recorded shape, with made-up figures and keys Codev does not read. */
const RECORDED = {
  five_hour: null,
  seven_day: { utilization: 58, resets_at: '2026-12-08T09:00:00.000Z', used_dollars: 12.5 },
  seven_day_opus: null,
  seven_day_oauth_apps: null,
  extra_usage: { is_enabled: false, monthly_limit: null },
  limits: [
    { kind: 'weekly', group: 'model', percent: 17, severity: 'normal', resets_at: '2026-12-08T09:00:00.000Z', is_active: true, scope: { model: { display_name: 'Opus' } } },
    { kind: 'weekly', group: 'all', percent: 58, severity: 'normal', resets_at: '2026-12-08T09:00:00.000Z', is_active: true, scope: null },
    { kind: 'weekly', percent: 'n/a', scope: { model: { display_name: 'Sonnet' } } },
  ],
  a_key_from_a_later_release: { anything: true },
};

function credential(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    claudeAiOauth: {
      accessToken: TOKEN,
      refreshToken: REFRESH,
      expiresAt: START + 4 * HOUR,
      scopes: ['user:inference'],
      subscriptionType: 'max',
      accountUuid: 'acct-1111',
      ...over,
    },
  });
}

const ACCOUNT_FILE = JSON.stringify({ oauthAccount: { accountUuid: 'acct-1111', emailAddress: 'owner@example.com' } });

function answer(status: number, body: unknown = RECORDED, headers: Record<string, string> = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

interface Call {
  url: string;
  init: Parameters<UsageFetch>[1];
}

function setup(over: { usageUrl?: { url: string } | { refused: string } } = {}) {
  const state = {
    now: START,
    credential: credential() as string | null,
    accountFile: ACCOUNT_FILE as string | null,
    respond: (): Promise<Response> => Promise.resolve(answer(200)),
    credentialReads: 0,
  };
  const calls: Call[] = [];
  const logs: string[] = [];
  const reader = new ClaudeUsageReader({
    now: () => state.now,
    readCredential: async () => {
      state.credentialReads++;
      return state.credential;
    },
    readAccountFile: async () => state.accountFile,
    fetch: (url, init) => {
      calls.push({ url, init });
      return state.respond();
    },
    usageUrl: over.usageUrl ?? { url: URL },
    userAgent: 'codev-tower/9.9.9',
    log: (level, message) => logs.push(`${level} ${message}`),
  });
  /** Ask, let any call it starts finish, and ask again for the result. */
  const read = async (): Promise<MachineHarnessQuota> => {
    reader.ask();
    await reader.settled();
    return reader.ask();
  };
  return { state, calls, logs, reader, read, advance: (ms: number) => { state.now += ms; } };
}

describe('Spec 2093 — Claude usage: answers', () => {
  it('reads the recorded shape: a null five_hour, the weekly window and a model-scoped limit; unknown keys ignored', async () => {
    const { read, calls } = setup();
    const quota = await read();
    expect(quota).toEqual({
      harness: 'claude',
      state: 'read',
      reason: null,
      nextTryAt: null,
      accounts: [{
        label: 'owner@example.com',
        current: true,
        // Issue #2452: from the credential's accountUuid, never the address.
        accountKey: quotaAccountKey('claude', 'acct-1111'),
        plan: 'max',
        asOf: new Date(START).toISOString(),
        groups: [{
          name: null,
          windows: [
            { label: '5-hour', usedPercent: null, resetsAt: null },
            { label: 'weekly', usedPercent: 58, resetsAt: '2026-12-08T09:00:00.000Z' },
            { label: 'weekly · Opus', usedPercent: 17, resetsAt: '2026-12-08T09:00:00.000Z' },
          ],
        }],
      }],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(URL);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      'anthropic-beta': CLAUDE_USAGE_BETA,
      'User-Agent': 'codev-tower/9.9.9',
    });
  });

  it('an answer of another shape is not read', () => {
    expect(parseClaudeUsage('not an object')).toBeNull();
    expect(parseClaudeUsage([])).toBeNull();
    expect(parseClaudeUsage({ limits: [] })).toBeNull();
    expect(parseClaudeUsage({ five_hour: 'full', seven_day: { utilization: 3 } })).toBeNull();
    expect(parseClaudeUsage({ five_hour: null, seven_day: { utilization: '58' } })).toBeNull();
    expect(parseClaudeUsage({ seven_day: { utilization: 3, resets_at: 'not a time' } })).toEqual([
      { label: 'weekly', usedPercent: 3, resetsAt: null },
    ]);
  });

  it('a changed shape reads `changed` with no figures, and holds for an hour', async () => {
    const { read, state, calls, advance } = setup();
    state.respond = () => Promise.resolve(answer(200, { usage: { five: 3 } }));
    const quota = await read();
    expect(quota).toMatchObject({ state: 'changed', reason: CLAUDE_CHANGED_REASON, accounts: [] });
    expect(quota.nextTryAt).toBe(new Date(START + HOUR).toISOString());

    advance(59 * MINUTE);
    await read();
    expect(calls).toHaveLength(1);
    advance(MINUTE);
    await read();
    expect(calls).toHaveLength(2);
  });

  it('a changed shape after a good reading keeps that reading, with its time', async () => {
    const { read, state, advance } = setup();
    await read();
    advance(10 * MINUTE);
    state.respond = () => Promise.resolve(answer(200, 'not json at all'));
    const quota = await read();
    expect(quota.state).toBe('changed');
    expect(quota.nextTryAt).toBe(new Date(START + 10 * MINUTE + HOUR).toISOString());
    expect(quota.accounts).toHaveLength(1);
    expect(quota.accounts[0]).toMatchObject({ current: true, asOf: new Date(START).toISOString() });
  });
});

describe('Spec 2093 — Claude usage: refusals', () => {
  it.each([401, 403])('HTTP %i stops calls until the stored credential changes', async (status) => {
    const { read, state, calls, advance } = setup();
    state.respond = () => Promise.resolve(answer(status, {}));
    expect(await read()).toMatchObject({ state: 'refused', reason: `Claude refused the usage read (HTTP ${status})`, nextTryAt: null });
    for (let i = 0; i < 4; i++) {
      advance(15 * MINUTE);
      expect((await read()).state).toBe('refused');
    }
    expect(calls).toHaveLength(1);

    // Claude Code renews the token: the credential changed, so Tower tries again.
    state.credential = credential({ expiresAt: START + 9 * HOUR });
    state.respond = () => Promise.resolve(answer(200));
    advance(15 * MINUTE);
    expect((await read()).state).toBe('read');
    expect(calls).toHaveLength(2);
  });

  it('HTTP 429 holds for an hour, keeping the last reading', async () => {
    const { read, state, calls, advance } = setup();
    await read();
    advance(10 * MINUTE);
    state.respond = () => Promise.resolve(answer(429, {}));
    const quota = await read();
    expect(quota).toMatchObject({ state: 'refused', reason: CLAUDE_RATE_LIMITED_REASON });
    expect(quota.nextTryAt).toBe(new Date(START + 10 * MINUTE + HOUR).toISOString());
    expect(quota.accounts[0].asOf).toBe(new Date(START).toISOString());

    advance(59 * MINUTE);
    await read();
    expect(calls).toHaveLength(2);
    advance(MINUTE);
    state.respond = () => Promise.resolve(answer(200));
    expect((await read()).state).toBe('read');
    expect(calls).toHaveLength(3);
  });

  it('the hold is Retry-After + 15 minutes when that is longer, capped at two hours', () => {
    expect(rateLimitHoldMs(null, START)).toBe(HOUR);
    expect(rateLimitHoldMs('120', START)).toBe(HOUR);
    expect(rateLimitHoldMs(String(60 * 60), START)).toBe(HOUR + 15 * MINUTE);
    expect(rateLimitHoldMs(String(100 * 60), START)).toBe(115 * MINUTE);
    expect(rateLimitHoldMs(String(110 * 60), START)).toBe(2 * HOUR);
    expect(rateLimitHoldMs(new Date(START + 90 * MINUTE).toUTCString(), START)).toBe(105 * MINUTE);
    expect(rateLimitHoldMs('not a time', START)).toBe(HOUR);
  });

  it('a 429 with a long Retry-After holds until it, plus 15 minutes', async () => {
    const { read, state } = setup();
    state.respond = () => Promise.resolve(answer(429, {}, { 'Retry-After': String(80 * 60) }));
    expect((await read()).nextTryAt).toBe(new Date(START + 95 * MINUTE).toISOString());
  });

  it('HTTP 500 and a timeout keep the last reading, with the reason, until the next 10-minute slot', async () => {
    const { read, state, calls, advance } = setup();
    await read();
    advance(10 * MINUTE);
    state.respond = () => Promise.resolve(answer(500, 'upstream trouble'));
    let quota = await read();
    expect(quota).toMatchObject({ state: 'unreadable', reason: 'the usage read failed (HTTP 500)', nextTryAt: null });
    expect(quota.accounts[0]).toMatchObject({ current: true, asOf: new Date(START).toISOString() });

    advance(10 * MINUTE);
    state.respond = () => Promise.reject(Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }));
    quota = await read();
    expect(quota).toMatchObject({ state: 'unreadable', reason: 'the usage read failed: it timed out' });
    expect(quota.accounts[0].asOf).toBe(new Date(START).toISOString());
    expect(calls).toHaveLength(3);
  });
});

describe('Spec 2093 — Claude usage: pacing', () => {
  it('at most one attempt per 10 minutes', async () => {
    const { read, calls, advance } = setup();
    await read();
    advance(10 * MINUTE - 1);
    await read();
    expect(calls).toHaveLength(1);
    advance(1);
    await read();
    expect(calls).toHaveLength(2);
  });

  it('one call in flight: asks while it runs start no other', async () => {
    const { reader, state, calls, advance } = setup();
    state.respond = () => new Promise(() => {});
    expect(reader.ask().state).toBe('reading');
    for (let i = 0; i < 5; i++) {
      advance(30 * MINUTE);
      reader.ask();
      await Promise.resolve();
    }
    expect(calls).toHaveLength(1);
  });

  it('no call, and no credential read, while no read is asked for', async () => {
    const { state, calls, advance, read } = setup();
    state.credential = credential({ expiresAt: START + 24 * HOUR });
    advance(12 * HOUR);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(0);
    expect(state.credentialReads).toBe(0);
    await read();
    expect(calls).toHaveLength(1);
  });

  it('answers at once with the last result while the call runs', async () => {
    const { reader, read, state, advance } = setup();
    await read();
    advance(10 * MINUTE);
    let release: ((response: Response) => void) | null = null;
    state.respond = () => new Promise((resolve) => { release = resolve; });
    const during = reader.ask();
    expect(during.state).toBe('read');
    expect(during.accounts[0].asOf).toBe(new Date(START).toISOString());
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!(answer(200));
    await reader.settled();
    expect(reader.ask().accounts[0].asOf).toBe(new Date(START + 10 * MINUTE).toISOString());
  });
});

describe('Spec 2093 — Claude usage: the credential', () => {
  it('an expired token makes no call and reads `stale` with the last reading', async () => {
    const { read, state, calls, logs, advance } = setup();
    await read();
    advance(10 * MINUTE);
    state.credential = credential({ expiresAt: START + 5 * MINUTE });
    const quota = await read();
    expect(quota).toMatchObject({ state: 'stale', reason: CLAUDE_STALE_REASON });
    expect(quota.accounts[0].asOf).toBe(new Date(START).toISOString());
    expect(calls).toHaveLength(1);
    expect(logs.some((l) => l.includes('1 skipped since Tower started'))).toBe(true);
  });

  it('an account switch keeps the earlier account\'s last reading as another account', async () => {
    const { read, state, advance } = setup();
    await read();
    advance(10 * MINUTE);
    state.credential = credential({ accountUuid: 'acct-2222', subscriptionType: 'pro' });
    const quota = await read();
    expect(quota.state).toBe('read');
    expect(quota.accounts.map((a) => ({ label: a.label, current: a.current, plan: a.plan, asOf: a.asOf }))).toEqual([
      // .claude.json still names the first account, so the new one has no email to show.
      { label: CLAUDE_UNNAMED_ACCOUNT, current: true, plan: 'Pro', asOf: new Date(START + 10 * MINUTE).toISOString() },
      { label: 'owner@example.com', current: false, plan: 'max', asOf: new Date(START).toISOString() },
    ]);

    // Switched back: the first account is current again, the second kept as the other.
    advance(10 * MINUTE);
    state.credential = credential();
    const back = await read();
    expect(back.accounts.map((a) => [a.label, a.current])).toEqual([
      ['owner@example.com', true],
      [CLAUDE_UNNAMED_ACCOUNT, false],
    ]);
    // Issue #2452: each account keeps its own key, whichever is current.
    expect(back.accounts.map((a) => a.accountKey)).toEqual([quotaAccountKey('claude', 'acct-1111'), quotaAccountKey('claude', 'acct-2222')]);
  });

  it('Issue #2452: a sign-in without an account id has no account key', async () => {
    const { read, state } = setup();
    state.credential = credential({ accountUuid: undefined });
    const quota = await read();
    expect(quota.state).toBe('read');
    expect(quota.accounts.map((a) => [a.current, a.accountKey])).toEqual([[true, null]]);
  });

  it('#2270: the plan is named from the credential\'s rateLimitTier, as `claude auth status` names the login', async () => {
    const { read, state, advance } = setup();
    state.credential = credential({ rateLimitTier: 'default_claude_max_20x' });
    expect((await read()).accounts[0].plan).toBe('Ultra');
    advance(10 * MINUTE);
    state.credential = credential({ rateLimitTier: 'default_claude_max_5x' });
    expect((await read()).accounts[0].plan).toBe('Max');
    // A tier Codev does not know is not guessed: `max` stays as reported.
    advance(10 * MINUTE);
    state.credential = credential({ rateLimitTier: 'default_claude_max_40x' });
    expect((await read()).accounts[0].plan).toBe('max');
  });

  it('no credential, or one with no subscription sign-in, reads `unavailable` with no call', async () => {
    const { read, state, calls } = setup();
    state.credential = null;
    expect(await read()).toMatchObject({ state: 'unavailable', reason: CLAUDE_NO_SUBSCRIPTION_REASON });
    const second = setup();
    second.state.credential = JSON.stringify({ somethingElse: {} });
    expect(await second.read()).toMatchObject({ state: 'unavailable', reason: CLAUDE_NO_SUBSCRIPTION_REASON });
    expect(calls).toHaveLength(0);
    expect(second.calls).toHaveLength(0);
  });

  it('a refused endpoint (a fixture home without a loopback stub) makes no call', async () => {
    const { read, calls } = setup({ usageUrl: { refused: 'not called: no loopback stub' } });
    expect(await read()).toMatchObject({ state: 'unreadable', reason: 'not called: no loopback stub' });
    expect(calls).toHaveLength(0);
  });
});

describe('Spec 2093 — Claude usage: the Keychain item', () => {
  // Pinned by hand: printf '%s' <path> | shasum -a 256 | cut -c1-8 (made-up paths).
  it('names the service as Claude Code does', () => {
    expect(claudeKeychainService({})).toBe('Claude Code-credentials');
    expect(claudeKeychainService({ CLAUDE_CONFIG_DIR: '/Users/example/claude-work' })).toBe('Claude Code-credentials-2c14e3e1');
    expect(claudeKeychainService({
      CLAUDE_CONFIG_DIR: '/Users/example/claude-work',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/Users/example/secure-store',
    })).toBe('Claude Code-credentials-1651ba1d');
  });

  it('hashes the NFC form: a decomposed accent names the same item as the composed one', () => {
    // Escapes, so an editor that normalizes text cannot make the two the same.
    const composed = '/Users/example/caf\u00e9';
    const decomposed = '/Users/example/cafe\u0301';
    expect(claudeKeychainService({ CLAUDE_CONFIG_DIR: composed })).toBe('Claude Code-credentials-aa057155');
    expect(claudeKeychainService({ CLAUDE_CONFIG_DIR: decomposed })).toBe('Claude Code-credentials-aa057155');
  });

  it('reads with /usr/bin/security, no shell, for the item and account', async () => {
    const seen: Array<{ file: string; args: string[]; timeout: number }> = [];
    const execFile: ExecFile = (file, args, options, callback) => {
      seen.push({ file, args, timeout: options.timeout });
      callback(null, `${credential()}\n`, '');
      return undefined;
    };
    const read = keychainCredentialReader({ service: 'Claude Code-credentials', account: 'example' }, execFile);
    expect(await read()).toBe(credential());
    expect(seen).toEqual([{
      file: '/usr/bin/security',
      args: ['find-generic-password', '-a', 'example', '-w', '-s', 'Claude Code-credentials'],
      timeout: 10_000,
    }]);
  });

  it('a missing item is no credential', async () => {
    const execFile: ExecFile = (_file, _args, _options, callback) => {
      callback(Object.assign(new Error('Command failed'), { code: 44 }), '', 'The specified item could not be found in the keychain.');
      return undefined;
    };
    expect(await keychainCredentialReader({ service: 's', account: 'a' }, execFile)()).toBeNull();
  });
});

describe('Spec 2093 — Claude usage: no writes, no refresh, no leaks', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2093-claude-'));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  function listing(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      const stat = fs.statSync(file);
      out[file] = `${stat.mtimeMs}:${fs.readFileSync(file, 'utf-8')}`;
    }
    return out;
  }

  it('only GETs to the usage URL, and no file under the home changes', async () => {
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), credential({ expiresAt: START + 3 * HOUR }));
    fs.writeFileSync(path.join(home, '.claude.json'), ACCOUNT_FILE);
    const before = listing(home);

    const calls: Call[] = [];
    let now = START;
    const responses = [answer(200), answer(500, ''), answer(429, {})];
    const reader = new ClaudeUsageReader({
      now: () => now,
      readCredential: claudeCredentialReader({ claudeConfigDir: path.join(home, '.claude'), claudeKeychain: null }),
      readAccountFile: optionalFileReader(path.join(home, '.claude.json'), "Claude Code's account file"),
      fetch: (url, init) => {
        calls.push({ url, init });
        return Promise.resolve(responses.shift() ?? answer(200));
      },
      usageUrl: { url: URL },
      userAgent: 'codev-tower/9.9.9',
    });
    for (let i = 0; i < 8; i++) {
      reader.ask();
      await reader.settled();
      now += 30 * MINUTE;
    }
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.url === URL && c.init.method === 'GET')).toBe(true);
    expect(listing(home)).toEqual(before);
    // The token lapsed during the run: no refresh was attempted, the reading went stale.
    expect(reader.ask().state).toBe('stale');
  });

  it('no log line, reason or error carries the token', async () => {
    const { read, state, logs, advance } = setup();
    const seen: MachineHarnessQuota[] = [];
    const respond = [
      () => Promise.resolve(answer(200)),
      () => Promise.resolve(answer(401, { error: { message: `bad token ${TOKEN}` } })),
      () => Promise.resolve(answer(429, `limited ${TOKEN}`)),
      () => Promise.resolve(answer(500, `failed for ${TOKEN}`)),
      () => Promise.reject(new Error(`connect ECONNREFUSED with ${TOKEN}`)),
      () => Promise.resolve(answer(200, `{"five_hour": "${TOKEN}"}`)),
    ];
    for (const r of respond) {
      state.respond = r;
      // A changed credential each time, so a refusal never holds the next one back.
      state.credential = credential({ expiresAt: state.now + 4 * HOUR });
      seen.push(await read());
      advance(3 * HOUR);
    }
    const text = JSON.stringify(seen) + logs.join('\n');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(REFRESH);
  });

  it('a failed `security` read that printed a credential drops it before building the message', async () => {
    const execFile: ExecFile = (_file, _args, _options, callback) => {
      const error = Object.assign(new Error(`Command failed: security\n${credential()}`), { code: 1, stdout: credential() });
      callback(error, credential(), `stderr ${TOKEN}`);
      return undefined;
    };
    const readCredential = keychainCredentialReader({ service: 's', account: 'a' }, execFile);
    await expect(readCredential()).rejects.toThrow("could not read Claude Code's credential from the Keychain (exit 1)");
    const error = await readCredential().catch((err: Error) => err);
    expect(String((error as Error).message)).not.toContain(TOKEN);
    expect(JSON.stringify(error)).not.toContain(TOKEN);

    const logs: string[] = [];
    const reader = new ClaudeUsageReader({
      now: () => START,
      readCredential,
      readAccountFile: async () => null,
      fetch: () => Promise.reject(new Error('never called')),
      usageUrl: { url: URL },
      userAgent: 'codev-tower/9.9.9',
      log: (level, message) => logs.push(`${level} ${message}`),
    });
    reader.ask();
    await reader.settled();
    const quota = reader.ask();
    expect(quota.state).toBe('unreadable');
    expect(JSON.stringify(quota) + logs.join('\n')).not.toContain(TOKEN);
  });
});
