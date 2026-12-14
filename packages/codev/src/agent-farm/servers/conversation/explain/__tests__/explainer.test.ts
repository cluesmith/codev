/**
 * Spec 2289 plan phase 2: the explainer (R4.3, R5, R7): what is never sent, what is asked once, how many
 * at a time, and the one log line per call. The key and the command are markers, searched for in every
 * outcome and log line.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  answers,
  echoes,
  hangs,
  holds,
  sends,
  startExplainProviderStub,
  type ExplainProviderStub,
} from '../../../../__tests__/helpers/explain-provider-stub.js';
import type { ExplainConfig } from '../config.js';
import { EXPLAIN_CALLS_MAX, EXPLAIN_MEMORY_MAX, Explainer, type ExplainerPorts } from '../explainer.js';

const KEY = 'marker-key-c3a91f';
const COMMAND = 'ls -la marker-command-5e2b';

let dir: string;
let stub: ExplainProviderStub;
let config: ExplainConfig;
let lines: string[];
let explainer: Explainer;

function make(more: Partial<ExplainerPorts> = {}): Explainer {
  return new Explainer({ log: (level, message) => lines.push(`${level} ${message}`), ...more });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'explainer-'));
  writeFileSync(join(dir, 'key'), `${KEY}\n`);
  stub = await startExplainProviderStub();
  config = { endpoint: stub.endpoint, model: 'small-model', apiKeyFile: join(dir, 'key') };
  lines = [];
  explainer = make();
});
afterEach(async () => {
  explainer.stop();
  await stub.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Nothing the explainer gave or logged holds the key, the endpoint or the provider's words. */
function expectNothingLeaked(...outcomes: unknown[]): void {
  const seen = JSON.stringify(outcomes) + lines.join('\n');
  expect(seen).not.toContain(KEY);
  expect(seen).not.toContain(stub.endpoint);
  expect(seen).not.toContain('refused Bearer');
  expect(lines.join('\n')).not.toContain('marker-command');
}

describe('Explainer', () => {
  it('explains, and logs the outcome, the length and the time, and nothing of the command', async () => {
    const got = await explainer.explain(config, COMMAND);
    expect(got).toEqual({ explanation: 'It lists files.' });
    expect(lines).toEqual([expect.stringMatching(/^INFO conversation: explain: answered, a command of 26 bytes, \d+ ms$/)]);
    expectNothingLeaked(got);
  });

  it('asks once for the same command, together or later (R4.3, R7)', async () => {
    const held = holds();
    stub.reply = held.reply;
    const both = Promise.all([explainer.explain(config, COMMAND), explainer.explain(config, COMMAND)]);
    await expect.poll(() => stub.requests.length).toBe(1);
    held.release();
    expect(await both).toEqual([{ explanation: 'It lists files.' }, { explanation: 'It lists files.' }]);
    expect(await explainer.explain(config, COMMAND)).toEqual({ explanation: 'It lists files.' });
    expect(stub.requests).toHaveLength(1);
    expect(lines).toHaveLength(1);
  });

  it('asks again for the same text under another model, effort or endpoint (R7.1)', async () => {
    await explainer.explain(config, COMMAND);
    await explainer.explain({ ...config, model: 'other-model' }, COMMAND);
    await explainer.explain({ ...config, reasoningEffort: 'none' }, COMMAND);
    await explainer.explain({ ...config, endpoint: `${stub.endpoint}?v=2` }, COMMAND);
    await explainer.explain(config, `${COMMAND} `);
    expect(stub.requests).toHaveLength(5);
  });

  it('keeps no failure: the next press asks again (R7.3)', async () => {
    stub.reply = echoes(500);
    const failed = await explainer.explain(config, COMMAND);
    expect(failed).toEqual({ error: 'PROVIDER_REFUSED', providerStatus: 500 });
    expect(lines).toEqual([expect.stringMatching(/^WARN conversation: explain: PROVIDER_REFUSED \(HTTP 500\), a command of 26 bytes, \d+ ms$/)]);
    stub.reply = answers('It lists files.');
    expect(await explainer.explain(config, COMMAND)).toEqual({ explanation: 'It lists files.' });
    expect(stub.requests).toHaveLength(2);
    expectNothingLeaked(failed);
  });

  it('keeps the latest 500 used, dropping the least lately used', async () => {
    await explainer.explain(config, 'echo 0');
    for (let index = 1; index < EXPLAIN_MEMORY_MAX; index += 1) await explainer.explain(config, `echo ${index}`);
    await explainer.explain(config, 'echo 0');
    expect(stub.requests).toHaveLength(EXPLAIN_MEMORY_MAX);
    await explainer.explain(config, `echo ${EXPLAIN_MEMORY_MAX}`);
    await explainer.explain(config, 'echo 0');
    expect(stub.requests).toHaveLength(EXPLAIN_MEMORY_MAX + 1);
    await explainer.explain(config, 'echo 1');
    expect(stub.requests).toHaveLength(EXPLAIN_MEMORY_MAX + 2);
  });

  it('a fifth command is BUSY, a same-command ask joins, a remembered one answers, and a place is free after a failure', async () => {
    await explainer.explain(config, 'echo remembered');
    const held = holds(echoes(500));
    stub.reply = held.reply;
    const running = Array.from({ length: EXPLAIN_CALLS_MAX }, (_, index) => explainer.explain(config, `echo ${index}`));
    await expect.poll(() => stub.requests.length).toBe(1 + EXPLAIN_CALLS_MAX);
    expect(await explainer.explain(config, 'echo fifth')).toEqual({ error: 'BUSY' });
    expect(await explainer.explain(config, 'echo remembered')).toEqual({ explanation: 'It lists files.' });
    const joined = explainer.explain(config, 'echo 0');
    held.release();
    expect(await Promise.all(running)).toEqual(Array(EXPLAIN_CALLS_MAX).fill({ error: 'PROVIDER_REFUSED', providerStatus: 500 }));
    expect(await joined).toEqual({ error: 'PROVIDER_REFUSED', providerStatus: 500 });
    stub.reply = answers('It echoes.');
    expect(await explainer.explain(config, 'echo fifth')).toEqual({ explanation: 'It echoes.' });
    expect(stub.requests).toHaveLength(1 + EXPLAIN_CALLS_MAX + 1);
  });

  it('a command that looks like it holds a credential calls nothing, and only its shape is logged', async () => {
    const command = ['export OPENAI', '_API_KEY=', 'hunterxyz'].join('');
    expect(await explainer.explain(config, command)).toEqual({ error: 'LOOKS_SECRET' });
    expect(stub.requests).toHaveLength(0);
    expect(lines).toEqual(['INFO conversation: explain: not sent, the command looks like it holds a credential (Assigned credential)']);
  });

  it('a key file that is not usable is CONFIG_INVALID, named apiKeyFile, before anything is sent', async () => {
    writeFileSync(config.apiKeyFile, `${KEY}\n${KEY}\n`);
    const got = await explainer.explain(config, COMMAND);
    expect(got).toEqual({ error: 'CONFIG_INVALID', setting: 'apiKeyFile' });
    expect(stub.requests).toHaveLength(0);
    expect(lines).toEqual(['WARN conversation: explain: tower.explainCommands.apiKeyFile in ~/.codev/config.json is not usable: the key file holds more than one line; if its lines are NAME=value, name one in apiKeyName']);
    expectNothingLeaked(got);
  });

  it('a named line\'s value is the key, read at each call; a line that is gone is CONFIG_INVALID, named apiKeyName', async () => {
    const named = { ...config, apiKeyName: 'MODEL_KEY' };
    writeFileSync(config.apiKeyFile, `OTHER=another-names-value\nMODEL_KEY=${KEY}\n`);
    await explainer.explain(named, 'echo one');
    writeFileSync(config.apiKeyFile, 'OTHER=another-names-value\nMODEL_KEY="rotated-key"\n');
    await explainer.explain(named, 'echo two');
    expect(stub.requests.map(request => request.headers.authorization)).toEqual([`Bearer ${KEY}`, 'Bearer rotated-key']);
    expect(JSON.stringify(stub.requests)).not.toContain('another-names-value');

    writeFileSync(config.apiKeyFile, 'OTHER=another-names-value\n');
    const got = await explainer.explain(named, 'echo three');
    expect(got).toEqual({ error: 'CONFIG_INVALID', setting: 'apiKeyName' });
    expect(stub.requests).toHaveLength(2);
    expect(lines.at(-1)).toBe('WARN conversation: explain: tower.explainCommands.apiKeyName in ~/.codev/config.json is not usable: the key file has no line with this name');
    expect(lines.join('\n')).not.toContain('another-names-value');
    expectNothingLeaked(got);
  });

  it('a remembered answer needs no key file', async () => {
    await explainer.explain(config, COMMAND);
    rmSync(config.apiKeyFile);
    expect(await explainer.explain(config, COMMAND)).toEqual({ explanation: 'It lists files.' });
  });

  it('reads the key at each call, so a rotated key is sent with the next command (R1.4)', async () => {
    await explainer.explain(config, 'echo one');
    writeFileSync(config.apiKeyFile, 'rotated-key\n');
    await explainer.explain(config, 'echo two');
    expect(stub.requests.map(request => request.headers.authorization)).toEqual([`Bearer ${KEY}`, 'Bearer rotated-key']);
  });

  it('every failure is logged and answered without the key, the endpoint or the provider\'s words (SC4)', async () => {
    const outcomes: unknown[] = [];
    for (const reply of [echoes(401), echoes(429), sends(200, `not json ${KEY}`), answers(`${KEY}`, 'length'), sends(302, '', { Location: `${stub.endpoint}x` })]) {
      stub.reply = reply;
      outcomes.push(await explainer.explain(config, `echo ${outcomes.length}`));
    }
    const short = make({ timeoutMs: 100 });
    stub.reply = hangs;
    outcomes.push(await short.explain(config, 'echo hangs'));
    short.stop();
    expect(outcomes.map(outcome => (outcome as { error?: string }).error)).toEqual([
      'PROVIDER_REFUSED', 'PROVIDER_REFUSED', 'ANSWER_UNUSABLE', 'ANSWER_UNUSABLE', 'PROVIDER_REFUSED', 'PROVIDER_TIMEOUT',
    ]);
    expectNothingLeaked(outcomes);
  });

  it('a network failure is PROVIDER_UNREACHABLE, logged with its code', async () => {
    const endpoint = stub.endpoint;
    await stub.close();
    expect(await explainer.explain({ ...config, endpoint }, COMMAND)).toEqual({ error: 'PROVIDER_UNREACHABLE' });
    expect(lines).toEqual([expect.stringMatching(/^WARN conversation: explain: PROVIDER_UNREACHABLE \(ECONNREFUSED\), a command of 26 bytes/)]);
    stub = await startExplainProviderStub();
  });

  it('stop() aborts every call in flight (R4.4)', async () => {
    stub.reply = hangs;
    const asking = [explainer.explain(config, 'echo a'), explainer.explain(config, 'echo b')];
    await expect.poll(() => stub.requests.length).toBe(2);
    explainer.stop();
    expect(await Promise.all(asking)).toEqual([{ error: 'PROVIDER_UNREACHABLE' }, { error: 'PROVIDER_UNREACHABLE' }]);
  });
});
