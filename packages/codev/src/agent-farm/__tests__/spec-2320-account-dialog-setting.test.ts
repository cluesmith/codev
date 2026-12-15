/**
 * Spec 2320 (R1): `tower.claudeAccountDialog`, read from the machine's config alone.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLAUDE_ACCOUNT_DIALOG_CHOICE, loadMachineConfig } from '../../lib/config.js';

const ACCOUNT = 'robin@example.com';
const CHOOSE = "Continue, and don't ask again";

let root: string;
let home: string;
let project: string;
let savedEnv: Record<string, string | undefined>;

function write(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}
const writeMachine = (tower: unknown): void => write(path.join(home, '.codev', 'config.json'), { tower });
const setting = (): unknown => loadMachineConfig().tower?.claudeAccountDialog;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2320-setting-'));
  home = path.join(root, 'home');
  project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(project, 'codev'), { recursive: true });
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Spec 2320 — tower.claudeAccountDialog', () => {
  it('is absent by default, also with other tower settings', () => {
    expect(setting()).toBeUndefined();
    writeMachine({ quotaCalls: false });
    expect(setting()).toBeUndefined();
  });

  it('is read as written, each time it is asked for', () => {
    expect(CLAUDE_ACCOUNT_DIALOG_CHOICE).toBe(CHOOSE);
    writeMachine({ claudeAccountDialog: { choose: CHOOSE, accounts: [ACCOUNT] } });
    expect(setting()).toEqual({ choose: CHOOSE, accounts: [ACCOUNT] });
    writeMachine({ claudeAccountDialog: { choose: CHOOSE, accounts: [] } });
    expect(setting()).toEqual({ choose: CHOOSE, accounts: [] });
    writeMachine({});
    expect(setting()).toBeUndefined();
  });

  it('a project cannot set it', () => {
    const own = { tower: { claudeAccountDialog: { choose: CHOOSE, accounts: [ACCOUNT] } } };
    write(path.join(project, '.codev', 'config.json'), own);
    write(path.join(project, '.codev', 'config.local.json'), own);
    const cwd = process.cwd();
    try {
      process.chdir(project);
      expect(setting()).toBeUndefined();
    } finally {
      process.chdir(cwd);
    }
  });

  const malformed: ReadonlyArray<readonly [string, unknown, RegExp]> = [
    ['a word', ACCOUNT, /must be an object/],
    ['a list', [ACCOUNT], /must be an object/],
    ['null', null, /must be an object/],
    ['no choice', { accounts: [ACCOUNT] }, /\.choose in/],
    ['a choice Tower never takes', { choose: 'Exit Claude Code', accounts: [ACCOUNT] }, /\.choose in/],
    ['the copy choice', { choose: `Copy to ${ACCOUNT} and continue`, accounts: [ACCOUNT] }, /\.choose in/],
    ['the choice in other letters', { choose: CHOOSE.toLowerCase(), accounts: [ACCOUNT] }, /\.choose in/],
    ['no accounts', { choose: CHOOSE }, /\.accounts in/],
    ['one account, not in a list', { choose: CHOOSE, accounts: ACCOUNT }, /\.accounts in/],
    ['an account that is no text', { choose: CHOOSE, accounts: [ACCOUNT, 7] }, /\.accounts in/],
    ['an empty account', { choose: CHOOSE, accounts: [ACCOUNT, ' '] }, /\.accounts in/],
  ];
  it('a tower section that is not an object is named, and not quoted: it may hold the accounts', () => {
    writeMachine([{ claudeAccountDialog: { choose: CHOOSE, accounts: [ACCOUNT] } }]);
    expect(() => loadMachineConfig()).toThrow(/^tower in .* must be an object, got a list$/);
  });

  for (const [what, value, names] of malformed) {
    it(`${what}: an error that names the key and no account`, () => {
      writeMachine({ claudeAccountDialog: value });
      let message = '';
      try {
        loadMachineConfig();
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/^tower\.claudeAccountDialog/);
      expect(message).toMatch(names);
      expect(message).not.toContain('robin');
    });
  }
});
