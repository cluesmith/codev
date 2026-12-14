/**
 * Spec 2320 (R4, R8, R10): when Tower answers the account dialog, how often, and what it says.
 *
 * The answers are real (`answer.ts`) on made-up terminals and the test's clock, except where a case is
 * about the rules alone and gives the answer itself.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLAUDE_ACCOUNT_DIALOG_CHOICE, type ClaudeAccountDialogSetting } from '../../lib/config.js';
import { AccountDialogCheck, CHECK_MS, COME_BACK_MS, type AccountDialogCheckDeps } from '../servers/account-dialog/check.js';
import { HOLD_MS, type Answer } from '../servers/account-dialog/answer.js';
import { accountDialogRecordPath } from '../servers/account-dialog/record.js';
import { DOWN, ENTER, FakeClock, FakeTerminal, LOGGED_IN_AS, type FakeTerminalOptions } from './helpers/account-dialog-terminal.js';

const FOUR = [DOWN, DOWN, DOWN, ENTER];
const on = (...accounts: string[]): ClaudeAccountDialogSetting => ({ choose: CLAUDE_ACCOUNT_DIALOG_CHOICE, accounts });

let logDir: string;
let clock: FakeClock;
let setting: () => ClaudeAccountDialogSetting | undefined;
let terminals: FakeTerminal[];
let logs: string[];
let notices: string[];

beforeEach(() => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2320-check-'));
  clock = new FakeClock();
  setting = () => on(LOGGED_IN_AS);
  terminals = [];
  logs = [];
  notices = [];
});
afterEach(() => {
  fs.rmSync(logDir, { recursive: true, force: true });
  // In every case, whatever came of it: the log and the notices name no account.
  expect([...logs, ...notices].filter((text) => text.includes('@'))).toEqual([]);
});

function check(extra: Partial<AccountDialogCheckDeps> = {}): AccountDialogCheck {
  return new AccountDialogCheck({
    setting: () => setting(),
    terminals: () => terminals.map((one) => one.terminal),
    logDir,
    log: (level, message) => logs.push(`${level} ${message}`),
    notify: ({ body }) => notices.push(body),
    clock,
    after: (ms, fn) => clock.after(ms, fn),
    ...extra,
  });
}

async function add(name: string, options: FakeTerminalOptions = {}): Promise<FakeTerminal> {
  const made = new FakeTerminal(clock, { id: `term-${name}`, label: `${name} (demo)`, ...options });
  terminals.push(made);
  await clock.sleep(0);
  return made;
}

/** The next `n` checks, each 10 seconds after the one before. */
async function checks(of: AccountDialogCheck, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    await clock.sleep(CHECK_MS);
    await of.check();
  }
}

describe('Spec 2320 — without the setting', () => {
  it('lists no terminal, reads no screen and says nothing', async () => {
    setting = () => undefined;
    await checks(check({ terminals: () => { throw new Error('touched'); } }), 5);
    expect(logs).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('answers the dialogs that are up at the first check after it is added', async () => {
    setting = () => undefined;
    const a = await add('a');
    const b = await add('b');
    const running = check();
    await checks(running, 2);
    expect(a.keys).toEqual([]);
    setting = () => on(LOGGED_IN_AS);
    await checks(running);
    expect([a.keys, b.keys]).toEqual([FOUR, FOUR]);
    expect(notices).toEqual(['a (demo): answered, and the dialog closed. b (demo): answered, and the dialog closed.']);
  });

  it('says once that the config cannot be read, without quoting it', async () => {
    await add('a');
    setting = () => { throw new Error(`Failed to parse /h/.codev/config.json: Unexpected token in "${LOGGED_IN_AS}"`); };
    await checks(check(), 3);
    expect(logs).toEqual(["WARN Claude Code's account dialog is not answered: ~/.codev/config.json is not valid JSON"]);
    expect(terminals[0].keys).toEqual([]);
  });
});

describe('Spec 2320 — one at a time', () => {
  it('a check still running is shared, not started again', async () => {
    const a = await add('a');
    const running = check();
    const first = running.check();
    expect(running.check()).toBe(first);
    await first;
    expect(a.keys).toEqual(FOUR);
  });

  it('names three agents and counts the rest', async () => {
    for (const name of ['a', 'b', 'c', 'd', 'e']) await add(name);
    await checks(check());
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('c (demo)');
    expect(notices[0]).not.toContain('d (demo)');
    expect(notices[0]).toMatch(/And 2 more\.$/);
  });
});

describe('Spec 2320 — once per appearance', () => {
  it('a dialog that comes back within 10 minutes is left, recorded and logged once; later it is answered', async () => {
    const a = await add('a');
    const running = check();
    await checks(running);
    expect(a.keys).toEqual(FOUR);
    a.show('dialog');
    await checks(running, 3);
    expect(a.keys).toEqual(FOUR);
    expect(logs.filter((line) => line.includes('came back within 10 minutes'))).toHaveLength(1);
    const record = fs.readFileSync(accountDialogRecordPath(logDir, a.id), 'utf8');
    expect(record.match(/The dialog came back/g)).toHaveLength(1);
    expect(record).toContain(LOGGED_IN_AS);

    // Still the same appearance after 10 minutes; a new one is answered.
    await clock.sleep(COME_BACK_MS);
    await checks(running);
    expect(a.keys).toEqual(FOUR);
    a.show('box');
    await checks(running);
    a.show('dialog');
    await checks(running);
    expect(a.keys).toEqual([...FOUR, ...FOUR]);
  });

  it('a dialog that stays gets no second attempt', async () => {
    const a = await add('a', { afterEnter: 'dialog' });
    await checks(check(), 4);
    expect(a.keys).toEqual(FOUR);
    expect(notices).toEqual(['a (demo): the dialog is still on the screen; please look at its terminal.']);
    expect(logs[0]).toMatch(/^WARN .*outcome still-there/);
  });
});

describe('Spec 2320 — after an attempt that did not close the dialog', () => {
  it('no other terminal is answered until the setting changes in meaning, or is taken away and put back', async () => {
    await add('a', { afterEnter: 'other' });
    const b = await add('b');
    const running = check();
    await checks(running, 3);
    expect(b.keys).toEqual([]);
    expect(logs.filter((line) => line.includes('stopped answering after a (demo)'))).toHaveLength(1);

    setting = () => on(` ${LOGGED_IN_AS.toUpperCase()}`, LOGGED_IN_AS);
    await checks(running);
    expect(b.keys).toEqual([]);

    setting = () => on(LOGGED_IN_AS, 'sam@example.com');
    await checks(running);
    expect(b.keys).toEqual(FOUR);
  });

  it('taken away and put back', async () => {
    await add('a', { afterEnter: 'other' });
    const b = await add('b');
    const running = check();
    await checks(running);
    setting = () => undefined;
    await checks(running);
    setting = () => on(LOGGED_IN_AS);
    await checks(running);
    expect(b.keys).toEqual(FOUR);
    expect(terminals[0].keys).toEqual(FOUR);
  });

  it('goes on with the others when someone else used the terminal', async () => {
    const a = await add('a');
    a.onKey = (_key, nth) => { if (nth === 2) clock.after(1, () => a.typed()); };
    const b = await add('b');
    await checks(check(), 3);
    expect(a.keys).toEqual([DOWN, DOWN]);
    expect(b.keys).toEqual(FOUR);
  });
});

describe('Spec 2320 — an attempt whose time ran out', () => {
  it('is finished at the next check, and the others are answered meanwhile', async () => {
    const a = await add('a', { drawMs: HOLD_MS + 1_000 });
    a.onKey = () => { a.drawMs = 20; };
    const b = await add('b');
    const running = check();
    await checks(running);
    expect(a.keys).toEqual([DOWN]);
    expect(b.keys).toEqual(FOUR);
    await checks(running);
    expect(a.keys).toEqual(FOUR);
    expect(logs.at(-1)).toMatch(/^INFO .*outcome closed/);
  });

  it('is left after three tries, with a notice', async () => {
    const a = await add('a', { drawMs: null });
    const b = await add('b');
    await checks(check(), 6);
    expect(a.keys).toEqual([DOWN]);
    expect(b.keys).toEqual(FOUR);
    expect(logs.filter((line) => line.includes('the time ran out'))).toHaveLength(3);
    expect(notices.filter((text) => text.includes('too slow to answer in'))).toHaveLength(1);
  });

  it('is over when someone moves the mark', async () => {
    const a = await add('a', { drawMs: null });
    const running = check();
    await checks(running);
    a.show('dialog', 2);
    await checks(running, 3);
    a.show('dialog', 1);
    await checks(running, 3);
    expect(a.keys).toEqual([DOWN]);
    expect(logs.filter((line) => line.includes('moved its selection'))).toHaveLength(1);
  });
});

describe('Spec 2320 — why a dialog is left', () => {
  it('is said once, and again when the reason changes', async () => {
    const a = await add('a');
    setting = () => on('sam@example.com');
    const running = check();
    await checks(running, 3);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('not in tower.claudeAccountDialog.accounts');
    setting = () => on(LOGGED_IN_AS);
    a.show('dialog', 1);
    await checks(running, 3);
    expect(logs).toHaveLength(2);
    expect(logs[1]).toContain('moved its selection');
    expect(notices).toEqual([]);
  });

  it('too narrow: three widenings, no fourth, and one notice that says what helps', async () => {
    const a = await add('a', { cols: 47 });
    a.widening = 'silent';
    await checks(check(), 6);
    expect(a.sizesSet.filter((size) => size.startsWith('168'))).toHaveLength(3);
    expect(a.keys).toEqual([]);
    expect(notices).toEqual([
      "Tower could not read every choice of Claude Code's account dialog in a (demo)'s terminal, which is too narrow. Open it in a wider window, or answer it there.",
    ]);
  });

  it('a widened dialog read in full and left is not widened again under the same setting', async () => {
    const a = await add('a', { cols: 47 });
    a.override = (rows) => rows.map((row) => row.replace("don't ask again", 'never ask'));
    a.draw();
    const running = check();
    await checks(running, 3);
    expect(a.sizesSet.filter((size) => size.startsWith('168'))).toHaveLength(1);
    expect(notices).toEqual([]);
  });
});

describe('Spec 2320 — stopping', () => {
  it('during an answer: no further key, the width put back, no further check', async () => {
    const a = await add('a', { cols: 47 });
    const b = await add('b');
    const running = check();
    let stopped: Promise<void> | null = null;
    a.onKey = (_key, nth) => { if (nth === 2) stopped = running.stop(); };
    await checks(running);
    await stopped;
    expect(a.keys).toEqual([DOWN, DOWN]);
    expect(a.info.cols).toBe(47);
    expect(b.keys).toEqual([]);
  });

  it('an answer that throws does not end the checks', async () => {
    await add('a');
    let calls = 0;
    const running = check({ answer: (): Promise<Answer> => { calls++; throw new Error('broken'); } });
    await checks(running, 2);
    expect(calls).toBe(2);
    expect(logs[0]).toBe('ERROR Account dialog check failed: broken');
  });
});
