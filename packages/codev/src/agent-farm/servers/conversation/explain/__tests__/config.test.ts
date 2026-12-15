/**
 * Spec 2289 plan phase 2: who is asked to explain a command (R1). Each rule names its setting, and no
 * problem holds a value: the marker stands wherever a person might paste a key.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXPLAIN_KEY_FILE_MAX_BYTES, EXPLAIN_NAMES_FILE_MAX_BYTES, explainSettingProblem, readExplainConfig, readExplainKey } from '../config.js';

const MARKER = 'pasted-key-4f9a2c';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'explain-config-'));
  file = join(dir, 'config.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const BLOCK = { endpoint: 'https://models.example/v1/chat/completions', model: 'small', apiKeyFile: '~/keys/explain' };

function read(block: unknown) {
  writeFileSync(file, JSON.stringify({ tower: { explainCommands: block } }));
  return readExplainConfig(file, dir);
}

describe('readExplainConfig (R1)', () => {
  it('reads a usable block, with the key file under the home directory', () => {
    expect(read(BLOCK)).toEqual({ state: 'ready', config: { ...BLOCK, apiKeyFile: join(dir, 'keys', 'explain') } });
  });

  it('takes an absolute key file and a reasoning effort', () => {
    const apiKeyFile = join(dir, 'key');
    expect(read({ ...BLOCK, apiKeyFile, reasoningEffort: 'none' })).toEqual({
      state: 'ready',
      config: { ...BLOCK, apiKeyFile, reasoningEffort: 'none' },
    });
  });

  it('takes the name of a line in the key file', () => {
    expect(read({ ...BLOCK, apiKeyName: 'MODEL_KEY' })).toMatchObject({ state: 'ready', config: { apiKeyName: 'MODEL_KEY' } });
    expect(read(BLOCK)).not.toHaveProperty('config.apiKeyName');
  });

  it('is absent with no file, no tower object, no block, and null for it', () => {
    expect(readExplainConfig(file, dir)).toEqual({ state: 'absent' });
    for (const content of [{}, { tower: null }, { tower: 'on' }, { tower: {} }, { tower: { quotaCalls: false } }, { tower: { explainCommands: null } }, []]) {
      writeFileSync(file, JSON.stringify(content));
      expect(readExplainConfig(file, dir)).toEqual({ state: 'absent' });
    }
  });

  it('is unreadable, never absent, for a file that is not JSON; the problem quotes none of it', () => {
    for (const content of ['', `{ "tower": { "explainCommands": ${MARKER} } }`]) {
      writeFileSync(file, content);
      const got = readExplainConfig(file, dir);
      expect(got).toEqual({ state: 'unreadable', problem: '~/.codev/config.json is not JSON' });
    }
  });

  it('is unreadable, never absent, for a file that cannot be read', () => {
    mkdirSync(file);
    expect(readExplainConfig(file, dir)).toEqual({ state: 'unreadable', problem: expect.stringContaining('cannot be read (') });
  });

  const INVALID: Array<[string, unknown, string]> = [
    ['a block that is not an object', MARKER, 'explainCommands'],
    ['a block that is a list', [MARKER], 'explainCommands'],
    ['the key itself in the block', { ...BLOCK, apiKey: MARKER }, 'explainCommands'],
    ['no endpoint', { ...BLOCK, endpoint: undefined }, 'endpoint'],
    ['an empty endpoint', { ...BLOCK, endpoint: '' }, 'endpoint'],
    ['an endpoint that is not text', { ...BLOCK, endpoint: 7 }, 'endpoint'],
    ['an endpoint that is not a URL', { ...BLOCK, endpoint: MARKER }, 'endpoint'],
    ['http: to another host', { ...BLOCK, endpoint: `http://${MARKER}.example/v1` }, 'endpoint'],
    ['http: to a host that starts like this machine', { ...BLOCK, endpoint: 'http://localhost.example/v1' }, 'endpoint'],
    ['another scheme', { ...BLOCK, endpoint: 'file:///etc/hosts' }, 'endpoint'],
    ['a password in the endpoint', { ...BLOCK, endpoint: `https://me:${MARKER}@models.example/v1` }, 'endpoint'],
    ['a user name in the endpoint', { ...BLOCK, endpoint: `https://${MARKER}@models.example/v1` }, 'endpoint'],
    ['no model', { ...BLOCK, model: undefined }, 'model'],
    ['an empty model', { ...BLOCK, model: ' ' }, 'model'],
    ['a model that is not text', { ...BLOCK, model: [MARKER] }, 'model'],
    ['no key file', { ...BLOCK, apiKeyFile: undefined }, 'apiKeyFile'],
    ['the key in place of its file', { ...BLOCK, apiKeyFile: MARKER }, 'apiKeyFile'],
    ['a relative key file', { ...BLOCK, apiKeyFile: `./${MARKER}` }, 'apiKeyFile'],
    ['another user\'s home', { ...BLOCK, apiKeyFile: `~${MARKER}/key` }, 'apiKeyFile'],
    ['a key file that is not text', { ...BLOCK, apiKeyFile: { file: MARKER } }, 'apiKeyFile'],
    ['an empty key name', { ...BLOCK, apiKeyName: '' }, 'apiKeyName'],
    ['null for the key name', { ...BLOCK, apiKeyName: null }, 'apiKeyName'],
    ['the key in place of its name', { ...BLOCK, apiKeyName: MARKER }, 'apiKeyName'],
    ['a key name that is a pattern', { ...BLOCK, apiKeyName: '.*' }, 'apiKeyName'],
    ['an empty reasoning effort', { ...BLOCK, reasoningEffort: '' }, 'reasoningEffort'],
    ['null for the reasoning effort', { ...BLOCK, reasoningEffort: null }, 'reasoningEffort'],
    ['a reasoning effort that is not text', { ...BLOCK, reasoningEffort: { level: MARKER } }, 'reasoningEffort'],
  ];
  for (const [what, block, setting] of INVALID) {
    it(`names the setting, and no value, for ${what}`, () => {
      const got = read(block);
      expect(got).toMatchObject({ state: 'invalid', setting });
      expect(JSON.stringify(got)).not.toContain(MARKER);
    });
  }

  it('names an unknown key, so a typo can be found, unless it does not read as a name', () => {
    expect(read({ ...BLOCK, modle: 'x' })).toMatchObject({ setting: 'explainCommands', problem: expect.stringContaining('("modle")') });
    expect(JSON.stringify(read({ ...BLOCK, [MARKER]: 'x' }))).not.toContain(MARKER);
  });

  it('takes http: to this machine, by its three names', () => {
    for (const endpoint of ['http://localhost:8080/v1', 'http://127.0.0.1:1/v1', 'http://[::1]:8080/v1']) {
      expect(read({ ...BLOCK, endpoint })).toMatchObject({ state: 'ready', config: { endpoint } });
    }
  });

  it('a problem\'s line names the setting as it is written in the file', () => {
    expect(explainSettingProblem('model', 'it is wrong')).toBe('tower.explainCommands.model in ~/.codev/config.json is not usable: it is wrong');
    expect(explainSettingProblem('explainCommands', 'it is wrong')).toBe('tower.explainCommands in ~/.codev/config.json is not usable: it is wrong');
  });
});

describe('readExplainKey (R1.4)', () => {
  it('reads one line, trimmed', async () => {
    writeFileSync(file, `  ${MARKER}\r\n\n`);
    expect(await readExplainKey(file)).toEqual({ ok: true, key: MARKER });
  });

  it('follows a link', async (ctx) => {
    writeFileSync(file, MARKER);
    const link = join(dir, 'link');
    // Making a link needs a right Windows does not always give.
    if (process.platform === 'win32') ctx.skip();
    symlinkSync(file, link);
    expect(await readExplainKey(link)).toEqual({ ok: true, key: MARKER });
  });

  const BAD: Array<[string, string | null, RegExp]> = [
    ['missing', null, /does not exist/],
    ['empty', ' \n', /is empty/],
    ['of two lines', `${MARKER}\n${MARKER}`, /more than one line/],
    ['with white space inside', `Bearer ${MARKER}`, /white space or characters/],
    ['that is not ASCII', `${MARKER}é`, /white space or characters/],
    ['with a control character', `${MARKER}\u0007x`, /white space or characters/],
    ['over the size', MARKER + ' '.repeat(EXPLAIN_KEY_FILE_MAX_BYTES), /larger than 4 KB/],
  ];
  for (const [what, content, problem] of BAD) {
    it(`refuses a file ${what}, quoting none of it`, async () => {
      if (content !== null) writeFileSync(file, content);
      const got = await readExplainKey(file);
      expect(got).toEqual({ ok: false, setting: 'apiKeyFile', problem: expect.stringMatching(problem) });
      expect(JSON.stringify(got)).not.toContain(MARKER);
      expect(JSON.stringify(got)).not.toContain(dir);
    });
  }

  it('takes a file of exactly 4 KB', async () => {
    const key = 'k'.repeat(EXPLAIN_KEY_FILE_MAX_BYTES);
    writeFileSync(file, key);
    expect(await readExplainKey(file)).toEqual({ ok: true, key });
  });

  it('refuses a directory', async () => {
    expect(await readExplainKey(dir)).toEqual({ ok: false, setting: 'apiKeyFile', problem: expect.stringContaining('not a regular file') });
  });
});

describe('readExplainKey, one line of a file of names (R1.4)', () => {
  const OTHER = 'another-names-value';
  const around = (line: string) => `# keys\nOTHER=${OTHER}\n\n${line}\nMY_MODEL_KEY=${OTHER}\nMODEL_KEY_OLD=${OTHER}\n`;

  const GOOD: Array<[string, string]> = [
    ['plain', `MODEL_KEY=${MARKER}`],
    ['after export', `export MODEL_KEY=${MARKER}`],
    ['in double quotes', `MODEL_KEY="${MARKER}"`],
    ['in single quotes', `MODEL_KEY='${MARKER}'`],
    ['with white space around it', `  MODEL_KEY = ${MARKER}  `],
    ['with a comment after it', `MODEL_KEY=${MARKER} # from the console`],
    ['in quotes, with a comment after it', `MODEL_KEY="${MARKER}" # from the console`],
    ['with Windows line ends', `MODEL_KEY=${MARKER}\r`],
    ['twice, the last one', `MODEL_KEY=${OTHER}\nMODEL_KEY=${MARKER}`],
    ['beside one commented out', `MODEL_KEY=${MARKER}\n# MODEL_KEY=${OTHER}`],
  ];
  for (const [what, line] of GOOD) {
    it(`takes the value ${what}`, async () => {
      writeFileSync(file, around(line));
      expect(await readExplainKey(file, 'MODEL_KEY')).toEqual({ ok: true, key: MARKER });
    });
  }

  it('keeps what is part of the value: a #, an =, a $ in single quotes, and the other kind of quote', async () => {
    for (const [line, key] of [
      ['MODEL_KEY=a#b=c==', 'a#b=c=='],
      ["MODEL_KEY='a$b'", 'a$b'],
      [`MODEL_KEY='a"b'`, 'a"b'],
      [`MODEL_KEY="a'b" # from the console`, "a'b"],
    ]) {
      writeFileSync(file, around(line));
      expect(await readExplainKey(file, 'MODEL_KEY')).toEqual({ ok: true, key });
    }
  });

  const BAD: Array<[string, string, RegExp]> = [
    ['no such line', '', /no line with this name/],
    ['only a commented one', `# MODEL_KEY=${MARKER}`, /no line with this name/],
    ['the name in another case', `model_key=${MARKER}`, /no line with this name/],
    ['no value', 'MODEL_KEY=', /is empty/],
    ['an empty value in quotes', 'MODEL_KEY=""', /is empty/],
    ['only a comment for a value', `MODEL_KEY= # ${MARKER}`, /is empty/],
    ['a quote that is not closed', `MODEL_KEY="${MARKER}`, /quotes around its value do not match/],
    ['text after the quotes', `MODEL_KEY="${MARKER}"x`, /quotes around its value do not match/],
    ['a reference to another name', 'MODEL_KEY=$OTHER', /does not expand/],
    ['a reference in double quotes', `MODEL_KEY="${MARKER}\${OTHER}"`, /does not expand/],
    ['white space inside the value', `MODEL_KEY=Bearer ${MARKER}`, /white space or characters/],
    ['a value that is not ASCII', `MODEL_KEY=${MARKER}é`, /white space or characters/],
  ];
  for (const [what, line, problem] of BAD) {
    it(`refuses a file with ${what}, naming apiKeyName and quoting nothing`, async () => {
      writeFileSync(file, around(line));
      const got = await readExplainKey(file, 'MODEL_KEY');
      expect(got).toEqual({ ok: false, setting: 'apiKeyName', problem: expect.stringMatching(problem) });
      for (const held of [MARKER, OTHER, dir]) expect(JSON.stringify(got)).not.toContain(held);
    });
  }

  it('a file that cannot be used at all is named apiKeyFile: missing, or over 64 KB', async () => {
    expect(await readExplainKey(file, 'MODEL_KEY')).toEqual({ ok: false, setting: 'apiKeyFile', problem: 'the key file does not exist' });
    const line = `MODEL_KEY=${MARKER}\n`;
    writeFileSync(file, line + '#'.repeat(EXPLAIN_NAMES_FILE_MAX_BYTES - line.length));
    expect(await readExplainKey(file, 'MODEL_KEY')).toEqual({ ok: true, key: MARKER });
    writeFileSync(file, line + '#'.repeat(EXPLAIN_NAMES_FILE_MAX_BYTES - line.length + 1));
    expect(await readExplainKey(file, 'MODEL_KEY')).toEqual({ ok: false, setting: 'apiKeyFile', problem: 'the key file is larger than 64 KB' });
  });

  it('looks for the name itself, never as a pattern', async () => {
    writeFileSync(file, around(`MODEL_KEY=${MARKER}`));
    expect(await readExplainKey(file, 'MODEL.KEY')).toEqual({ ok: false, setting: 'apiKeyName', problem: 'the key file has no line with this name' });
  });

  it('without a name such a file is refused, not sent whole', async () => {
    writeFileSync(file, around(`MODEL_KEY=${MARKER}`));
    expect(await readExplainKey(file)).toEqual({ ok: false, setting: 'apiKeyFile', problem: expect.stringContaining('name one in apiKeyName') });
  });
});
