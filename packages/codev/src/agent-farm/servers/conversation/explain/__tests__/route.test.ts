/**
 * Spec 2289 plan phase 3: `POST api/conversation-view/explain` (R2.2), over an in-process server, with
 * the real explainer and the stub provider. Each refusal's exact JSON; and, for each pair of neighbours
 * in R2.2's order, a request that both apply to is given the earlier.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXPLAIN_COMMAND_MAX_BYTES } from '@cluesmith/codev-types';
import {
  answers,
  echoes,
  hangs,
  holds,
  sends,
  startExplainProviderStub,
  type ExplainProviderStub,
} from '../../../../__tests__/helpers/explain-provider-stub.js';
import type { ConversationViewSettingStore } from '../../setting.js';
import type { ExplainConfigRead } from '../config.js';
import { EXPLAIN_CALLS_MAX, Explainer } from '../explainer.js';
import { EXPLAIN_REQUEST_MAX_BYTES, handleConversationExplain } from '../route.js';

/** Long enough for the calls a test holds, short enough to wait for once. */
const TIMEOUT_MS = 2_000;

const SECRET = ['DB_PASS', 'WORD=', 'hunterxyz'].join('');

let dir: string;
let stub: ExplainProviderStub;
let server: http.Server;
let url: string;
let setting: 'on' | 'off';
let config: ExplainConfigRead;
let lines: string[];
let explainer: Explainer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'explain-route-'));
  writeFileSync(join(dir, 'key'), 'marker-key-90ab');
  stub = await startExplainProviderStub();
  setting = 'on';
  config = { state: 'ready', config: { endpoint: stub.endpoint, model: 'small', apiKeyFile: join(dir, 'key') } };
  lines = [];
  const log = (level: string, message: string) => lines.push(`${level} ${message}`);
  explainer = new Explainer({ log, timeoutMs: TIMEOUT_MS });
  server = http.createServer((req, res) => void handleConversationExplain(req, res, {
    log,
    setting: { get: () => setting } as unknown as ConversationViewSettingStore,
    config: () => config,
    explainer,
  }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterEach(async () => {
  explainer.stop();
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  await stub.close();
  rmSync(dir, { recursive: true, force: true });
});

async function post(body: string, method = 'POST') {
  const res = await fetch(url, { method, ...(method === 'GET' ? {} : { body }) });
  expect(res.headers.get('content-type')).toBe('application/json');
  return { status: res.status, body: await res.json() as unknown, allow: res.headers.get('allow') };
}
const explain = (command: string) => post(JSON.stringify({ command }));

const invalid: ExplainConfigRead = { state: 'invalid', setting: 'model', problem: 'it must be the name of a model' };
const tooLong = 'x'.repeat(EXPLAIN_COMMAND_MAX_BYTES + 1);

describe('the explain route (R2.2)', () => {
  it('answers 200 with the explanation alone', async () => {
    expect(await explain('ls')).toEqual({ status: 200, body: { explanation: 'It lists files.' }, allow: null });
  });

  it('refuses any method but POST, before anything else', async () => {
    setting = 'off';
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      expect(await post('{}', method)).toEqual({ status: 405, body: { error: 'METHOD_NOT_ALLOWED' }, allow: 'POST' });
    }
  });

  it('refuses with the view off, before the configuration', async () => {
    setting = 'off';
    config = { state: 'absent' };
    expect(await explain('ls')).toMatchObject({ status: 403, body: { error: 'SETTING_OFF' } });
  });

  it('refuses with no block, before the body', async () => {
    config = { state: 'absent' };
    expect(await post('not json')).toMatchObject({ status: 403, body: { error: 'NOT_CONFIGURED' } });
  });

  it('refuses a malformed block, before the body, naming the setting, and logs what is wrong', async () => {
    config = invalid;
    expect(await post('not json')).toMatchObject({ status: 500, body: { error: 'CONFIG_INVALID', setting: 'model' } });
    expect(lines).toEqual(['WARN conversation: explain: tower.explainCommands.model in ~/.codev/config.json is not usable: it must be the name of a model']);
  });

  it('refuses for a file that cannot be read, leaving the log line to its reader', async () => {
    config = { state: 'unreadable', problem: 'x' };
    expect(await explain('ls')).toMatchObject({ status: 500, body: { error: 'CONFIG_INVALID', setting: 'explainCommands' } });
    expect(lines).toEqual([]);
  });

  it('refuses a body over 128 KB as too long, before what is in it', async () => {
    expect(await post('x'.repeat(EXPLAIN_REQUEST_MAX_BYTES + 1))).toMatchObject({ status: 413, body: { error: 'COMMAND_TOO_LONG' } });
  });

  it('refuses a body that is not the request, before its command\'s length', async () => {
    const bodies = [
      '', 'not json', 'null', '[]', '"ls"', '{}', '{"command":7}', '{"command":""}', '{"command":" \\n\\t"}',
      '{"command":"ls","workspace":"/x"}', JSON.stringify({ command: tooLong, agent: 'x' }),
    ];
    for (const body of bodies) expect(await post(body), body.slice(0, 40)).toMatchObject({ status: 400, body: { error: 'INVALID_BODY' } });
    expect(stub.requests).toHaveLength(0);
  });

  it('refuses a command one byte over 16 KB, multi-byte text included, before the secret check; one at the cap is sent', async () => {
    expect(await explain(`${SECRET} ${tooLong}`)).toMatchObject({ status: 413, body: { error: 'COMMAND_TOO_LONG' } });
    const atCap = 'é'.repeat(EXPLAIN_COMMAND_MAX_BYTES / 2);
    expect(await explain(`${atCap}x`)).toMatchObject({ status: 413, body: { error: 'COMMAND_TOO_LONG' } });
    expect(stub.requests).toHaveLength(0);
    expect(await explain(atCap)).toMatchObject({ status: 200 });
  });

  it('a command at the cap whose every byte is escaped in JSON still fits the body', async () => {
    const command = `a${'\u0001'.repeat(EXPLAIN_COMMAND_MAX_BYTES - 1)}`;
    expect(await explain(command)).toMatchObject({ status: 200 });
  });

  it('then the secret check, a remembered answer, BUSY, the key file, and the call, in that order', async () => {
    await explain('echo remembered');
    const held = holds(echoes(401));
    stub.reply = held.reply;
    const running = Array.from({ length: EXPLAIN_CALLS_MAX }, (_, index) => explain(`echo ${index}`));
    await expect.poll(() => stub.requests.length).toBe(1 + EXPLAIN_CALLS_MAX);
    rmSync(join(dir, 'key'));
    expect(await explain(`${SECRET} run`)).toMatchObject({ status: 422, body: { error: 'LOOKS_SECRET' } });
    expect(await explain('echo remembered')).toMatchObject({ status: 200 });
    expect(await explain('echo fifth')).toEqual({ status: 503, body: { error: 'BUSY' }, allow: null });
    held.release();
    for (const got of await Promise.all(running)) expect(got).toMatchObject({ status: 502, body: { error: 'PROVIDER_REFUSED', providerStatus: 401 } });
    expect(await explain('echo fifth')).toMatchObject({ status: 500, body: { error: 'CONFIG_INVALID', setting: 'apiKeyFile' } });
    expect(stub.requests).toHaveLength(1 + EXPLAIN_CALLS_MAX);
  });

  it('gives each of the provider\'s failures its status and code, and nothing else', async () => {
    stub.reply = sends(302, '', { Location: 'http://127.0.0.1:1/' });
    expect(await explain('echo a')).toEqual({ status: 502, body: { error: 'PROVIDER_REFUSED', providerStatus: 302 }, allow: null });
    stub.reply = hangs;
    expect(await explain('echo a')).toEqual({ status: 504, body: { error: 'PROVIDER_TIMEOUT' }, allow: null });
    stub.reply = answers('It', 'length');
    expect(await explain('echo a')).toEqual({ status: 502, body: { error: 'ANSWER_UNUSABLE' }, allow: null });
    config = { state: 'ready', config: { endpoint: 'http://127.0.0.1:1/v1', model: 'small', apiKeyFile: join(dir, 'key') } };
    expect(await explain('echo a')).toEqual({ status: 502, body: { error: 'PROVIDER_UNREACHABLE' }, allow: null });
  });

  it('a page that goes away does not stop the call: its answer is kept for the next ask (R4.4)', async () => {
    const held = holds();
    stub.reply = held.reply;
    const leaving = new AbortController();
    const gone = fetch(url, { method: 'POST', body: '{"command":"echo a"}', signal: leaving.signal }).catch((err: Error) => err.name);
    await expect.poll(() => stub.requests.length).toBe(1);
    leaving.abort();
    expect(await gone).toBe('AbortError');
    held.release();
    expect(await explain('echo a')).toMatchObject({ status: 200, body: { explanation: 'It lists files.' } });
    expect(stub.requests).toHaveLength(1);
  });
});
