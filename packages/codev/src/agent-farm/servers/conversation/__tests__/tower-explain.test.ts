/**
 * Spec 2289 plan phase 3: how Tower wires explaining a command (`conversation/tower.ts`): the owner's
 * `~/.codev/config.json` read afresh for every request and every stream's `hello`, and from nowhere else;
 * a file that cannot be read logged once; one explainer, stopped with Tower. The home directory is a
 * scratch one, and the streams a recording double.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMachineConfig } from '../../../../lib/config.js';
import { setFrameworkCacheDir } from '../../../../lib/skeleton.js';
import { holds, startExplainProviderStub, type ExplainProviderStub } from '../../../__tests__/helpers/explain-provider-stub.js';
import { conversationViewSetting } from '../setting.js';
import type { ConversationDeps } from '../stream.js';

const { made } = vi.hoisted(() => ({ made: [] as ConversationDeps[] }));

vi.mock('../stream.js', async importOriginal => ({
  ...await importOriginal<typeof import('../stream.js')>(),
  ConversationStreams: class {
    constructor(deps: ConversationDeps) {
      made.push(deps);
    }
    async handle(): Promise<void> {}
    stop(): void {}
  },
}));

vi.mock('../../tower-terminals.js', () => ({
  getTerminalManager: () => ({ getSession: () => undefined }),
  getWorkspaceTerminals: () => new Map(),
  logTerminal: vi.fn(),
}));

const { handleConversationStream, handleExplainCommand, handleMachineConversationStream, stopConversationView } = await import('../tower.js');

let home: string;
let stub: ExplainProviderStub;
let server: http.Server;
let url: string;
let lines: string[];
const log = (level: string, message: string) => void lines.push(`${level} ${message}`);

const configFile = () => join(home, '.codev', 'config.json');
const block = () => ({ endpoint: stub.endpoint, model: 'small', apiKeyFile: join(home, 'key') });
const write = (text: string) => writeFileSync(configFile(), text);
const configure = (explainCommands: unknown) => write(JSON.stringify({ tower: { explainCommands } }));

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'tower-explain-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  expect(homedir()).toBe(home);
  mkdirSync(join(home, '.codev'));
  writeFileSync(join(home, 'key'), 'marker-key-31cd');
  vi.spyOn(conversationViewSetting, 'get').mockReturnValue('on');
  stub = await startExplainProviderStub();
  lines = [];
  made.length = 0;
  server = http.createServer((req, res) => void handleExplainCommand(req, res, log));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterEach(async () => {
  stopConversationView();
  setFrameworkCacheDir(null);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  await stub.close();
  rmSync(home, { recursive: true, force: true });
});

async function explain(command = 'ls'): Promise<unknown> {
  const res = await fetch(url, { method: 'POST', body: JSON.stringify({ command }) });
  return res.json();
}

/** What the workspaces' streams and the Machine Manager's say is offered, each asked as at a `hello`. */
async function offered(): Promise<unknown[]> {
  if (made.length === 0) {
    const none = undefined as never;
    await handleConversationStream(none, none, log, '/ws', 't', none);
    await handleMachineConversationStream(none, none, log, 't', none);
  }
  expect(made).toHaveLength(2);
  return made.map(deps => deps.explainOffered?.());
}

describe('explaining a command, wired to Tower (Spec 2289)', () => {
  it('both kinds of stream offer it for a block that is there, malformed or not, as the file is now (R1.6)', async () => {
    expect(await offered()).toEqual([false, false]);
    configure(block());
    expect(await offered()).toEqual([true, true]);
    configure({ ...block(), model: '' });
    expect(await offered()).toEqual([true, true]);
    write('{ not json');
    expect(await offered()).toEqual([false, false]);
    configure(null);
    expect(await offered()).toEqual([false, false]);
  });

  it('no block is a normal state: nothing is offered, a request is refused with its code, and nothing is logged', async () => {
    const without = [() => rmSync(configFile(), { force: true }), () => write('{}'), () => write('{"tower":{}}'), () => configure(null)];
    for (const leaveOut of without) {
      leaveOut();
      expect(await offered()).toEqual([false, false]);
      expect(await explain()).toEqual({ error: 'NOT_CONFIGURED' });
    }
    expect(lines).toEqual([]);
    expect(stub.requests).toHaveLength(0);
  });

  it('the route reads the file at each request (R1.5)', async () => {
    expect(await explain()).toEqual({ error: 'NOT_CONFIGURED' });
    configure(block());
    expect(await explain()).toEqual({ explanation: 'It lists files.' });
    configure({ ...block(), endpoint: 'nowhere' });
    expect(await explain()).toEqual({ error: 'CONFIG_INVALID', setting: 'endpoint' });
    rmSync(configFile());
    expect(await explain()).toEqual({ error: 'NOT_CONFIGURED' });
    expect(stub.requests).toHaveLength(1);
  });

  it('a file that cannot be read is logged once, however often it is read, and again only after it could be', async () => {
    const line = 'WARN conversation: explain: ~/.codev/config.json is not JSON, so no command can be explained';
    write('{ not json');
    for (let round = 0; round < 3; round += 1) {
      expect(await offered()).toEqual([false, false]);
      expect(await explain()).toEqual({ error: 'CONFIG_INVALID', setting: 'explainCommands' });
    }
    expect(lines).toEqual([line]);
    write('{}');
    await offered();
    write('{ not json');
    await offered();
    await explain();
    expect(lines).toEqual([line, line]);
  });

  it('the framework cache\'s config, which a project chooses, never sets it (R1.2)', async () => {
    const cache = join(home, 'cache');
    mkdirSync(cache);
    writeFileSync(join(cache, 'config.json'), JSON.stringify({ tower: { explainCommands: block() } }));
    setFrameworkCacheDir(cache);
    // The machine config the other `tower` settings are read from does inherit it.
    expect(loadMachineConfig().tower?.explainCommands).toEqual(block());
    expect(await explain()).toEqual({ error: 'NOT_CONFIGURED' });
    expect(await offered()).toEqual([false, false]);
    expect(stub.requests).toHaveLength(0);
  });

  it('one explainer serves every request, and Tower\'s shutdown aborts what it is asking', async () => {
    configure(block());
    await explain('echo a');
    await explain('echo a');
    expect(stub.requests).toHaveLength(1);
    const held = holds();
    stub.reply = held.reply;
    const asking = explain('echo b');
    await expect.poll(() => stub.requests.length).toBe(2);
    stopConversationView();
    expect(await asking).toEqual({ error: 'PROVIDER_UNREACHABLE' });
    held.release();
  });
});
