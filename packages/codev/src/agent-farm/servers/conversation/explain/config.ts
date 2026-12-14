/**
 * Who is asked to explain a shell command (Spec 2289, R1): `tower.explainCommands` in the owner's own
 * `~/.codev/config.json`, and the key file it names.
 *
 * That one file is read and nothing else: not a project's config, and not the framework cache's, which
 * a project chooses. The block names an endpoint and a file whose contents are sent to it, so a file
 * that arrives with a clone must never set it. `lib/config.ts`'s `loadMachineConfig` reads the same file
 * (Issue #2291), but fails for a fault in any other section, and its error for a file that is not JSON
 * quotes the file's text.
 *
 * A person may paste the key itself anywhere in the block, so no problem given here quotes a value, nor
 * an error's own message (a JSON error quotes the text it failed on). Nothing is logged here.
 */

import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { ConversationExplainSetting } from '@cluesmith/codev-types';

/** A usable block. */
export interface ExplainConfig {
  /** Where Tower posts, as written. */
  endpoint: string;
  model: string;
  /** The key file's full path. */
  apiKeyFile: string;
  /** The line of the key file that holds the key, in a file of `NAME=value` lines; absent, the file is the key. */
  apiKeyName?: string;
  /** Sent as `reasoning_effort`; absent, the field is not sent. */
  reasoningEffort?: string;
}

export interface InvalidExplainConfig {
  state: 'invalid';
  setting: ConversationExplainSetting;
  /** What is wrong, for the log: never a value. */
  problem: string;
}

/**
 * The block as the file has it now. `unreadable`: the file is there, and whether the block is in it
 * cannot be told.
 */
export type ExplainConfigRead =
  | { state: 'absent' }
  | { state: 'unreadable'; problem: string }
  | InvalidExplainConfig
  | { state: 'ready'; config: ExplainConfig };

export type ExplainKeyRead =
  | { ok: true; key: string }
  | { ok: false; setting: 'apiKeyFile' | 'apiKeyName'; problem: string };

/** The most a file that is the key may hold. */
export const EXPLAIN_KEY_FILE_MAX_BYTES = 4 * 1024;

/** The most a file of `NAME=value` lines may hold. */
export const EXPLAIN_NAMES_FILE_MAX_BYTES = 64 * 1024;

const SETTINGS: readonly string[] = ['endpoint', 'model', 'apiKeyFile', 'apiKeyName', 'reasoningEffort'];

/** A name a shell can give a variable. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A `NAME=value` line: the name, and all that follows the `=`. */
const NAMED_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/u;

/** A value in one pair of quotes, which may hold the other kind, and a comment after it. */
const IN_QUOTES = /^(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/u;

/** The hosts plain `http:` may name: this machine. As `URL` gives them. */
const THIS_MACHINE: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/** An unknown key's name is logged, so a typo can be found, only when it reads as a name: a pasted key has digits. */
const PLAIN_NAME = /^[A-Za-z_-]{1,40}$/;

/** A setting's line for the log. */
export function explainSettingProblem(setting: ConversationExplainSetting, problem: string): string {
  const name = setting === 'explainCommands' ? 'tower.explainCommands' : `tower.explainCommands.${setting}`;
  return `${name} in ~/.codev/config.json is not usable: ${problem}`;
}

/** Printable ASCII with no white space: what can stand in a header. */
const IN_A_HEADER = /^[\x21-\x7e]+$/;

/** An error's code (`EACCES`), the only part of it safe to show. */
function codeOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' ? code : 'no code';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function endpointProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'it is not a URL';
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && THIS_MACHINE.includes(url.hostname))) {
    return 'it must start with https:, or with http: for this machine only (localhost, 127.0.0.1, [::1])';
  }
  if (url.username !== '' || url.password !== '') return 'it must not hold a user name or password';
  return null;
}

/** The key file's full path, or null for one that is neither absolute nor under `~/`. */
function keyFilePath(value: string, home: string): string | null {
  if (value.startsWith('~/')) return join(home, value.slice(2));
  return isAbsolute(value) ? value : null;
}

function readBlock(block: unknown, home: string): ExplainConfigRead {
  const invalid = (setting: ConversationExplainSetting, problem: string): InvalidExplainConfig => ({ state: 'invalid', setting, problem });

  if (!isObject(block)) return invalid('explainCommands', 'it must be an object');
  const unknown = Object.keys(block).find(key => !SETTINGS.includes(key));
  if (unknown !== undefined) {
    const named = PLAIN_NAME.test(unknown) ? ` ("${unknown}")` : '';
    return invalid('explainCommands', `it has a key Tower does not know${named}; the keys are ${SETTINGS.join(', ')}`);
  }

  const { endpoint, model, apiKeyFile, apiKeyName, reasoningEffort } = block;
  if (!isText(endpoint)) return invalid('endpoint', 'it must be the full URL of a chat-completions endpoint');
  const badEndpoint = endpointProblem(endpoint);
  if (badEndpoint !== null) return invalid('endpoint', badEndpoint);
  if (!isText(model)) return invalid('model', 'it must be the name of a model');
  const keyFile = isText(apiKeyFile) ? keyFilePath(apiKeyFile, home) : null;
  if (keyFile === null) return invalid('apiKeyFile', 'it must be the path of a file holding the key, absolute or starting with ~/');
  if (apiKeyName !== undefined && !(typeof apiKeyName === 'string' && VARIABLE_NAME.test(apiKeyName))) {
    return invalid('apiKeyName', 'it must be the name of a line in the key file (letters, digits and _), or left out');
  }
  if (reasoningEffort !== undefined && !isText(reasoningEffort)) return invalid('reasoningEffort', 'it must be a word the endpoint knows, or left out');

  return {
    state: 'ready',
    config: {
      endpoint,
      model,
      apiKeyFile: keyFile,
      ...(apiKeyName === undefined ? {} : { apiKeyName }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    },
  };
}

/** The block as `file` has it now (R1.1, R1.5, R1.6). Only a file that is not there is an absent one. */
export function readExplainConfig(file: string, home: string = homedir()): ExplainConfigRead {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return { state: 'absent' };
    return { state: 'unreadable', problem: `~/.codev/config.json cannot be read (${codeOf(err)})` };
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return { state: 'unreadable', problem: '~/.codev/config.json is not JSON' };
  }
  const tower = isObject(config) ? config.tower : undefined;
  const block = isObject(tower) ? tower.explainCommands : undefined;
  return block === undefined || block === null ? { state: 'absent' } : readBlock(block, home);
}

/**
 * The value of the line `name` in a file of `NAME=value` lines, or what is wrong with it. `export ` before
 * the name, one pair of quotes around the value and a comment after it are taken off; of two lines with the
 * name the last counts, as in a shell. Nothing is expanded, so a value that asks for it is refused, not sent
 * as it stands. No other line's value is kept or named.
 */
function valueNamed(content: string, name: string): { value: string } | { problem: string } {
  const found = content.split(/\r?\n/).map(text => NAMED_LINE.exec(text)).filter(line => line?.[1] === name).at(-1)?.[2].trim();
  if (found === undefined) return { problem: 'the key file has no line with this name' };
  const quoted = IN_QUOTES.exec(found);
  if (quoted === null && /^["']/.test(found)) return { problem: 'the quotes around its value do not match' };
  const inSingle = quoted?.[2];
  const value = inSingle ?? quoted?.[1] ?? found.replace(/(?:^|\s)#.*$/u, '');
  if (inSingle === undefined && /[$`\\]/.test(value)) return { problem: 'its value holds $, ` or \\, which Tower does not expand' };
  return { value };
}

/**
 * The key in `path` (R1.4): a regular file, links followed. Without `name` the file is the key: at most
 * 4 KB, one line. With it the file is `NAME=value` lines, at most 64 KB, and the key is that line's value.
 * What is left after trimming must be printable ASCII with no white space, so it can stand in a header.
 * The file's kind and size are looked at before it is opened: opening a pipe would wait for a writer.
 */
export async function readExplainKey(path: string, name?: string): Promise<ExplainKeyRead> {
  const badFile = (problem: string): ExplainKeyRead => ({ ok: false, setting: 'apiKeyFile', problem });
  const most = name === undefined ? EXPLAIN_KEY_FILE_MAX_BYTES : EXPLAIN_NAMES_FILE_MAX_BYTES;
  let content: string;
  try {
    const file = await stat(path);
    if (!file.isFile()) return badFile('what it names is not a regular file');
    if (file.size > most) return badFile(`the key file is larger than ${most / 1024} KB`);
    content = await readFile(path, 'utf8');
  } catch (err) {
    return badFile(codeOf(err) === 'ENOENT' ? 'the key file does not exist' : `the key file cannot be read (${codeOf(err)})`);
  }

  if (name !== undefined) {
    const badLine = (problem: string): ExplainKeyRead => ({ ok: false, setting: 'apiKeyName', problem });
    const found = valueNamed(content, name);
    if ('problem' in found) return badLine(found.problem);
    const key = found.value.trim();
    if (key === '') return badLine('its value is empty');
    return IN_A_HEADER.test(key) ? { ok: true, key } : badLine('its value holds white space or characters a key cannot have');
  }

  const key = content.trim();
  if (key === '') return badFile('the key file is empty');
  if (/[\r\n]/.test(key)) return badFile('the key file holds more than one line; if its lines are NAME=value, name one in apiKeyName');
  return IN_A_HEADER.test(key) ? { ok: true, key } : badFile('the key file holds white space or characters a key cannot have');
}
