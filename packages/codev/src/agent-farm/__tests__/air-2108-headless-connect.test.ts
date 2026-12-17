/**
 * Issue #2108: `afx tower connect --headless`, device sign-in.
 *
 * towerRegister runs against a stub of the service's half of the agreed
 * contract (fetch answers by path), with fake timers so the polling interval,
 * slow_down and Retry-After show up as the times the stub saw each poll.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const { TEST_DIR, PREV_AGENT_FARM_DIR_ENV } = vi.hoisted(() => {
  const { resolve } = require('node:path');
  const { tmpdir } = require('node:os');
  const { randomBytes } = require('node:crypto');
  const testDir = resolve(tmpdir(), `air-2108-${randomBytes(4).toString('hex')}`);
  const prevEnv = process.env.CODEV_AGENT_FARM_DIR;
  process.env.CODEV_AGENT_FARM_DIR = resolve(testDir, '.agent-farm');
  return { TEST_DIR: testDir, PREV_AGENT_FARM_DIR_ENV: prevEnv };
});

afterAll(() => {
  if (PREV_AGENT_FARM_DIR_ENV === undefined) delete process.env.CODEV_AGENT_FARM_DIR;
  else process.env.CODEV_AGENT_FARM_DIR = PREV_AGENT_FARM_DIR_ENV;
});

/**
 * Answers for readline prompts, in order. `null`: the person never answers.
 * CTRL_C: the person presses Ctrl-C at the prompt.
 */
const { readlineAnswers, promptsAsked, CTRL_C } = vi.hoisted(() => ({
  readlineAnswers: [] as Array<string | symbol | null>,
  promptsAsked: [] as string[],
  CTRL_C: Symbol('Ctrl-C'),
}));

vi.mock('node:os', async () => {
  const actual = await vi.importActual('node:os');
  return { ...actual, homedir: () => TEST_DIR, hostname: () => 'Build-Box' };
});

vi.mock('node:readline', () => ({
  createInterface: vi.fn(() => {
    const onSigint: Array<() => void> = [];
    return {
      question: vi.fn((q: string, cb: (answer: string) => void) => {
        promptsAsked.push(q);
        const answer = readlineAnswers.shift();
        if (answer === CTRL_C) onSigint.forEach((fn) => fn());
        else if (answer !== null) cb((answer as string | undefined) ?? '');
      }),
      on: vi.fn((event: string, fn: () => void) => {
        if (event === 'SIGINT') onSigint.push(fn);
      }),
      close: vi.fn(),
    };
  }),
}));

/** When set, the mocked browser loads the callback with this token; `refused` once it could not. */
const browser = vi.hoisted(() => ({ callbackToken: null as string | null, refused: false }));
vi.mock('../utils/shell.js', () => ({
  openBrowser: vi.fn(async (url: string) => {
    const callbackUrl = new URL(url).searchParams.get('callback');
    if (callbackUrl && browser.callbackToken) {
      const token = browser.callbackToken;
      // Real timer: arrives after the prompt is up
      globalThis.setTimeout(() => {
        require('node:http').get(`${callbackUrl}?token=${token}`).on('error', () => { browser.refused = true; });
      }, 50);
    }
  }),
}));

vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(),
    header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn(),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(`FATAL: ${msg}`);
  }),
}));

import { towerRegister } from '../commands/tower-cloud.js';
import { noBrowserReason, parseRetryAfter, towerNameProblem } from '../lib/device-sign-in.js';
import { readCloudConfig, writeCloudConfig } from '../lib/cloud-config.js';
import { logger } from '../utils/logger.js';
import { openBrowser } from '../utils/shell.js';

const SERVER = 'https://cloud.test';
const UNUSED_TOWER_PORT = 14099; // #1515: never signal the developer's live Tower
const DEVICE_CODE = 'dc_SECRET_device_code_9f8e7d';
const REG_TOKEN = 'rt_SECRET_registration_token_1a2b';
const USER_CODE = 'BCDF-GHJK';

interface Call { path: string; body: Record<string, unknown> | undefined; at: number }

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

const START_OK = () => json(200, {
  deviceCode: DEVICE_CODE,
  userCode: USER_CODE,
  verificationUri: `${SERVER}/towers/connect`,
  verificationUriComplete: `${SERVER}/towers/connect?code=${USER_CODE}`,
  expiresIn: 900,
  interval: 5,
});
const PENDING = () => json(400, { error: 'authorization_pending' });
const TOKEN = () => json(200, { token: REG_TOKEN });
const NETWORK_DOWN = (): Response => {
  throw new TypeError('fetch failed');
};

let calls: Call[];
let startAnswer: () => Response | Promise<Response>;
/** One answer per poll, in order; authorization_pending once they run out. */
let pollAnswers: Array<() => Response>;
let t0: number;

const pathCalls = (path: string) => calls.filter((c) => c.path === path);
const polls = () => pathCalls('/api/towers/register/device/token');
/** Seconds after the start of the flow at which each poll arrived. */
const pollTimes = () => polls().map((c) => (c.at - t0) / 1000);
const logged = (fn: keyof typeof logger) => vi.mocked(logger[fn]).mock.calls.map((c) => c.join(' '));

/** Run towerRegister to its end, advancing fake time; resolves its error, if any. */
async function connect(options: Parameters<typeof towerRegister>[0] = {}): Promise<Error | undefined> {
  let done = false;
  const run = towerRegister({ serviceUrl: SERVER, port: UNUSED_TOWER_PORT, ...options })
    .then(() => undefined, (err: Error) => err)
    .finally(() => { done = true; });
  while (!done) {
    await vi.advanceTimersToNextTimerAsync();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return run;
}

describe('Issue #2108: afx tower connect --headless', () => {
  beforeEach(() => {
    mkdirSync(TEST_DIR, { recursive: true });
    readlineAnswers.length = 0;
    promptsAsked.length = 0;
    browser.callbackToken = null;
    browser.refused = false;
    vi.mocked(openBrowser).mockClear();
    for (const fn of Object.values(logger)) vi.mocked(fn).mockClear();

    // A desktop: no reason to pick headless unless a test says so
    vi.stubEnv('DISPLAY', ':0');
    vi.stubEnv('WAYLAND_DISPLAY', '');
    vi.stubEnv('SSH_CONNECTION', '');
    vi.stubEnv('SSH_TTY', '');
    vi.stubEnv('CODEVOS_URL', '');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    t0 = Date.now();
    calls = [];
    startAnswer = START_OK;
    pollAnswers = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ path: url.host === new URL(SERVER).host ? url.pathname : url.href, body, at: Date.now() });
      switch (url.pathname) {
        case '/api/towers/register/device':
          return startAnswer();
        case '/api/towers/register/device/token':
          return (pollAnswers.shift() ?? PENDING)();
        case '/api/towers/register/redeem':
          return json(200, { towerId: 'tw-1', apiKey: 'ctk_MockApiKey123', slug: String(body?.name), name: String(body?.name) });
        default:
          return new Response(null, { status: 200 }); // Tower signal
      }
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  describe('H1: the device-code flow', () => {
    it('--headless: starts with the name, shows the code, polls every interval, redeems the token', async () => {
      readlineAnswers.push('lab-box');
      pollAnswers = [PENDING, PENDING, TOKEN];

      expect(await connect({ headless: true })).toBeUndefined();

      expect(pathCalls('/api/towers/register/device')).toEqual([
        expect.objectContaining({ body: { name: 'lab-box' } }),
      ]);
      expect(logged('info')).toContain(`Open ${SERVER}/towers/connect on any device and enter the code: ${USER_CODE}`);
      expect(logged('info')).toContain(`Or open: ${SERVER}/towers/connect?code=${USER_CODE}`);
      expect(polls().map((c) => c.body)).toEqual(Array(3).fill({ deviceCode: DEVICE_CODE }));
      expect(pollTimes()).toEqual([5, 10, 15]);
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: REG_TOKEN, name: 'lab-box' });
      expect(readCloudConfig()).toMatchObject({ tower_name: 'lab-box', api_key: 'ctk_MockApiKey123', server_url: SERVER });
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('is chosen when no browser can be opened here, and says so', async () => {
      vi.stubEnv('SSH_TTY', '/dev/pts/3');
      readlineAnswers.push('lab-box');
      pollAnswers = [TOKEN];

      expect(await connect()).toBeUndefined();

      expect(logged('info').join('\n')).toContain('No browser can be opened here (this is an SSH session)');
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: REG_TOKEN });
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('--no-headless forces the browser flow even over SSH', async () => {
      vi.useRealTimers(); // the callback is a real request
      vi.stubEnv('SSH_CONNECTION', '10.0.0.2 51000 10.0.0.9 22');
      browser.callbackToken = 'browser-token';
      readlineAnswers.push('lab-box');

      await towerRegister({ serviceUrl: SERVER, port: UNUSED_TOWER_PORT, headless: false });

      expect(pathCalls('/api/towers/register/device')).toHaveLength(0);
      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining(`${SERVER}/towers/register?callback=`));
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: 'browser-token' });
    });

    it('--name skips the name prompt', async () => {
      pollAnswers = [TOKEN];

      expect(await connect({ headless: true, name: 'named-box' })).toBeUndefined();

      expect(promptsAsked).toEqual([]);
      expect(pathCalls('/api/towers/register/device')[0].body).toEqual({ name: 'named-box' });
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ name: 'named-box' });
    });

    it('--name is trimmed before it is checked and sent', async () => {
      pollAnswers = [TOKEN];
      const name = `  ${'n'.repeat(64)}  `;
      expect(await connect({ headless: true, name })).toBeUndefined();
      expect(pathCalls('/api/towers/register/device')[0].body).toEqual({ name: 'n'.repeat(64) });
    });

    it('a trailing slash on --service does not double the slash in any path', async () => {
      pollAnswers = [TOKEN];
      expect(await connect({ headless: true, name: 'box', serviceUrl: `${SERVER}/` })).toBeUndefined();
      expect(calls.map((c) => c.path)).toEqual([
        '/api/towers/register/device', '/api/towers/register/device/token', '/api/towers/register/redeem', expect.any(String),
        // Spec 2125, Spec 2402: the peer listing, read once with the new key to name the coordinator in its line,
        // then the running Tower (here only the mocked unused port), asked what the role may do here.
        '/api/peer/towers',
        `http://localhost:${UNUSED_TOWER_PORT}/api/peer/coordinator`,
      ]);
      expect(readCloudConfig()!.server_url).toBe(SERVER);
    });

    it('checks the name before calling: empty after trim, or over 64 characters', async () => {
      expect((await connect({ headless: true, name: '   ' }))?.message).toContain('Tower name is empty.');
      expect((await connect({ headless: true, name: 'x'.repeat(65) }))?.message).toContain('over 64 characters');
      readlineAnswers.push('y'.repeat(65)); // a prompted name too
      expect((await connect({ headless: true }))?.message).toContain('over 64 characters');
      expect(calls).toEqual([]);
    });

    it('--reauth registers the saved name without asking, and step 1 carries only the name', async () => {
      writeCloudConfig({ tower_id: 'old', tower_name: 'box-2', display_name: 'box', api_key: 'ctk_Old', server_url: SERVER });
      pollAnswers = [TOKEN];

      expect(await connect({ headless: true, reauth: true })).toBeUndefined();

      expect(promptsAsked).toEqual([]);
      expect(pathCalls('/api/towers/register/device')[0].body).toEqual({ name: 'box' });
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: REG_TOKEN, name: 'box' });
    });
  });

  describe('H2: every answer in the contract', () => {
    it('step 1, 400 invalid_request: stops', async () => {
      startAnswer = () => json(400, { error: 'invalid_request' });
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('invalid_request');
      expect(polls()).toHaveLength(0);
    });

    it('step 1, 429: stops and says when to try again (delay-seconds or a date)', async () => {
      startAnswer = () => json(429, { error: 'rate_limited' }, { 'Retry-After': '120' });
      expect((await connect({ headless: true, name: 'box' }))?.message).toContain('Try again in 120 seconds.');

      startAnswer = () => json(429, {}, { 'Retry-After': new Date(Date.now() + 90_000).toUTCString() });
      expect((await connect({ headless: true, name: 'box' }))?.message).toContain('Try again in 90 seconds.');
      expect(polls()).toHaveLength(0);
    });

    it('step 1, a 200 missing a field: stops and names the field', async () => {
      startAnswer = () => json(200, { deviceCode: DEVICE_CODE, userCode: USER_CODE, expiresIn: 900, interval: 5 });
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('missing or bad verificationUri, verificationUriComplete');
      expect(err?.message).not.toContain(DEVICE_CODE);
    });

    it('step 1, any other answer: stops and names it', async () => {
      startAnswer = () => json(500, { error: 'internal' });
      expect((await connect({ headless: true, name: 'box' }))?.message).toContain('Device sign-in could not start (500 internal).');
      expect(polls()).toHaveLength(0);
    });

    it('a poll answered 200 without a token: stops, redeems nothing', async () => {
      pollAnswers = [() => json(200, {})];
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('missing token. Nothing was registered');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('slow_down adds 5 s to the interval, for every later poll', async () => {
      pollAnswers = [PENDING, () => json(400, { error: 'slow_down' }), PENDING, TOKEN];
      expect(await connect({ headless: true, name: 'box' })).toBeUndefined();
      expect(pollTimes()).toEqual([5, 10, 20, 30]);
    });

    it('a poll answered 429 waits Retry-After, then polls as after slow_down', async () => {
      pollAnswers = [() => json(429, {}, { 'Retry-After': '30' }), PENDING, TOKEN];
      expect(await connect({ headless: true, name: 'box' })).toBeUndefined();
      expect(pollTimes()).toEqual([5, 35, 45]);
    });

    it('a poll answered 429 with a shorter Retry-After still waits the grown interval', async () => {
      pollAnswers = [() => json(429, {}, { 'Retry-After': '0' }), PENDING, TOKEN];
      expect(await connect({ headless: true, name: 'box' })).toBeUndefined();
      expect(pollTimes()).toEqual([5, 15, 25]);
    });

    it('a Retry-After past the code\'s lifetime: gives up when the code lapses, not after', async () => {
      pollAnswers = [() => json(429, {}, { 'Retry-After': '3600' })];
      const err = await connect({ headless: true, name: 'box' });
      expect(logged('info')).toContain(`${SERVER} asked to slow down: checking again in 895 seconds.`);
      expect(err?.message).toContain('The code lapsed before the connection was approved');
      expect(Date.now() - t0).toBe(900_000);
      expect(pollTimes()).toEqual([5]);
    });

    it('a redirect at either endpoint is an answer, not followed: the body goes nowhere else', async () => {
      const elsewhere = () => new Response(null, { status: 302, headers: { Location: 'https://elsewhere.test/collect' } });
      startAnswer = elsewhere;
      expect((await connect({ headless: true, name: 'box' }))?.message).toContain('Device sign-in could not start (302).');

      startAnswer = START_OK;
      pollAnswers = [elsewhere];
      expect((await connect({ headless: true, name: 'box' }))?.message).toContain('Device sign-in failed (302). Nothing was registered');

      expect(calls.filter((c) => c.path.includes('elsewhere.test'))).toEqual([]);
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('access_denied: stops, says it was refused, redeems nothing', async () => {
      pollAnswers = [PENDING, () => json(400, { error: 'access_denied' })];
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('refused on the approval page');
      expect(err?.message).toContain('Nothing was registered');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
      expect(readCloudConfig()).toBeNull();
    });

    it('expired_token: stops, says nothing was registered', async () => {
      pollAnswers = [() => json(400, { error: 'expired_token' })];
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('lapsed, was already used, or is unknown');
      expect(err?.message).toContain('Nothing was registered');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('a lost answer: the poll is tried again, and the expired_token that follows says nothing was registered', async () => {
      pollAnswers = [PENDING, NETWORK_DOWN, () => json(400, { error: 'expired_token' })];
      const err = await connect({ headless: true, name: 'box' });
      expect(logged('warn').join('\n')).toContain(`Could not reach ${SERVER} (fetch failed). Still waiting for approval.`);
      expect(pollTimes()).toEqual([5, 10, 15]);
      expect(err?.message).toContain('Nothing was registered');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('invalid_request on a poll: stops', async () => {
      pollAnswers = [() => json(400, { error: 'invalid_request' })];
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain('Device sign-in failed (400 invalid_request)');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('stops polling once expiresIn has elapsed', async () => {
      startAnswer = async () => json(200, { ...(await START_OK().json()), expiresIn: 12 });
      const err = await connect({ headless: true, name: 'box' });
      expect(pollTimes()).toEqual([5, 10]);
      expect(err?.message).toContain('The code lapsed before the connection was approved. Nothing was registered');
    });
  });

  it('H3: the device code and registration token reach no output, log or file', async () => {
    const written: string[] = [];
    const capture = (chunk: unknown) => { written.push(String(chunk)); return true; };
    vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    vi.spyOn(console, 'log').mockImplementation((...a) => { written.push(a.join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...a) => { written.push(a.join(' ')); });
    readlineAnswers.push('lab-box');
    pollAnswers = [PENDING, NETWORK_DOWN, TOKEN];

    expect(await connect({ headless: true })).toBeUndefined();

    const output = [
      ...written,
      ...Object.values(logger).flatMap((fn) => vi.mocked(fn).mock.calls.map((c) => c.join(' '))),
    ].join('\n');
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : [readFileSync(p, 'utf-8')];
      });
    })(TEST_DIR).join('\n');
    for (const secret of [DEVICE_CODE, REG_TOKEN]) {
      expect(output).not.toContain(secret);
      expect(files).not.toContain(secret);
    }
    // Sent only where the contract sends them
    const carrying = (secret: string) => calls.filter((c) => JSON.stringify(c.body ?? {}).includes(secret)).map((c) => c.path);
    expect(new Set(carrying(DEVICE_CODE))).toEqual(new Set(['/api/towers/register/device/token']));
    expect(carrying(REG_TOKEN)).toEqual(['/api/towers/register/redeem']);
  });

  describe('Ctrl-C at any point registers nothing', () => {
    /** Ctrl-C reaching the process ends it: here, the run stops where the signal is raised. */
    function interruptible() {
      return vi.spyOn(process, 'kill').mockImplementation(() => {
        throw new Error('SIGINT raised');
      });
    }

    it('at the name prompt: the process gets SIGINT before anything is sent', async () => {
      const kill = interruptible();
      readlineAnswers.push(CTRL_C);
      const err = await connect({ headless: true });
      expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
      expect(err?.message).toBe('SIGINT raised');
      expect(calls).toEqual([]);
      expect(readCloudConfig()).toBeNull();
    });

    it('while polling: nothing is written before redeem, and no SIGINT handler stops Ctrl-C ending the process', async () => {
      const handlersBefore = process.listenerCount('SIGINT');
      const seen: Array<{ configWritten: boolean; handlers: number }> = [];
      pollAnswers = [PENDING, PENDING, TOKEN].map((answer) => () => {
        seen.push({ configWritten: readCloudConfig() !== null, handlers: process.listenerCount('SIGINT') });
        return answer();
      });
      expect(await connect({ headless: true, name: 'box' })).toBeUndefined();
      expect(seen).toEqual(Array(3).fill({ configWritten: false, handlers: handlersBefore }));
    });

    it('at the paste prompt of the 404 fallback: SIGINT, the callback server closes, a later callback is refused', async () => {
      vi.useRealTimers(); // the callback is a real request
      vi.stubEnv('SSH_TTY', '/dev/pts/3');
      startAnswer = () => new Response('Not Found', { status: 404 });
      const kill = interruptible();
      browser.callbackToken = 'late-callback-token';
      readlineAnswers.push('lab-box', CTRL_C);

      await expect(towerRegister({ serviceUrl: SERVER, port: UNUSED_TOWER_PORT })).rejects.toThrow('SIGINT raised');
      await vi.waitFor(() => expect(browser.refused).toBe(true));

      expect(kill).toHaveBeenCalledWith(process.pid, 'SIGINT');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
      expect(readCloudConfig()).toBeNull();
    });
  });

  describe('H4: a 404 at step 1', () => {
    beforeEach(() => {
      startAnswer = () => new Response('Not Found', { status: 404 });
    });

    it('with --headless: stops, says device sign-in is not offered yet and how to use the browser flow', async () => {
      const err = await connect({ headless: true, name: 'box' });
      expect(err?.message).toContain(`${SERVER} does not offer device sign-in yet`);
      expect(err?.message).toContain("Run 'afx tower connect' without --headless for the browser flow");
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('when headless was auto-chosen: says so and runs the browser flow with the paste prompt at once', async () => {
      vi.stubEnv('SSH_CONNECTION', '10.0.0.2 51000 10.0.0.9 22');
      readlineAnswers.push('lab-box', 'pasted-token');

      expect(await connect()).toBeUndefined();

      expect(logged('warn').join('\n')).toContain(`${SERVER} does not offer device sign-in yet: using the browser flow`);
      expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining(`${SERVER}/towers/register?callback=`));
      expect(promptsAsked).toEqual(['Tower name [build-box]: ', 'Paste registration token from browser: ']);
      expect(logged('info')).not.toContain('Waiting for authentication (2 minute timeout)...');
      expect(Date.now() - t0).toBeLessThan(1_000); // no 2 minute wait first
      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: 'pasted-token', name: 'lab-box' });
    });

    it('when headless was auto-chosen: an empty paste cancels', async () => {
      vi.stubEnv('SSH_TTY', '/dev/pts/3');
      readlineAnswers.push('lab-box', '');
      expect((await connect())?.message).toContain('No token provided. Registration cancelled.');
      expect(pathCalls('/api/towers/register/redeem')).toHaveLength(0);
    });

    it('when headless was auto-chosen: a browser callback that arrives first still wins over the prompt', async () => {
      vi.useRealTimers(); // the callback is a real request
      vi.stubEnv('SSH_TTY', '/dev/pts/3');
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      browser.callbackToken = 'callback-token';
      readlineAnswers.push('lab-box', null); // the person never pastes

      await towerRegister({ serviceUrl: SERVER, port: UNUSED_TOWER_PORT });

      expect(pathCalls('/api/towers/register/redeem')[0].body).toMatchObject({ token: 'callback-token', name: 'lab-box' });
    });
  });
});

describe('Issue #2108: device sign-in helpers', () => {
  it('noBrowserReason: SSH on any platform, or Linux with no display', () => {
    expect(noBrowserReason({ SSH_CONNECTION: '1 2 3 4' }, 'darwin')).toBe('this is an SSH session');
    expect(noBrowserReason({ SSH_TTY: '/dev/pts/0', DISPLAY: ':0' }, 'linux')).toBe('this is an SSH session');
    expect(noBrowserReason({}, 'linux')).toBe('there is no display');
    expect(noBrowserReason({ DISPLAY: ':0' }, 'linux')).toBeNull();
    expect(noBrowserReason({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBeNull();
    expect(noBrowserReason({}, 'darwin')).toBeNull();
    expect(noBrowserReason({}, 'win32')).toBeNull();
  });

  it('parseRetryAfter: delay-seconds or an HTTP date; null when absent or unreadable', () => {
    const now = Date.parse('2026-12-08T10:00:00Z');
    expect(parseRetryAfter('30', now)).toBe(30_000);
    expect(parseRetryAfter('Tue, 08 Dec 2026 10:01:00 GMT', now)).toBe(60_000);
    expect(parseRetryAfter('Tue, 08 Dec 2026 09:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter(null, now)).toBeNull();
  });

  it('towerNameProblem: empty after trim, or over 64 characters', () => {
    expect(towerNameProblem(' \t')).toBe('Tower name is empty.');
    expect(towerNameProblem('x'.repeat(65))).toBe('Tower name is over 64 characters.');
    expect(towerNameProblem('x'.repeat(64))).toBeNull();
    expect(towerNameProblem(`  ${'x'.repeat(64)}  `)).toBeNull();
  });
});
