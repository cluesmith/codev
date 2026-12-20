/**
 * Issue #2510: Claude Code 2.1.353 draws the account dialog's top rule as `▔` (U+2594), where 2.1.340 drew `─`
 * (U+2500). With no top rule the heading read empty, the dialog was named `choice`, and Tower, set to answer it,
 * skipped it without a word.
 *
 * `fixtures/dialogs/claude-account-dialog-2.1.353-200x40.rows.txt` is the dialog as captured in a Tower terminal
 * (200x40) on a throwaway Claude Code 2.1.353 session: the viewport rows from the top rule to the footer, as
 * `screenLines()` read them. Its addresses are same-length filler at example.com / example.org; no real one.
 * `…/claude-account-confirm-2.1.353-200x40.rows.txt` is the confirming screen (#2382), captured the same way on a second
 * throwaway run with the choice taken by hand: a ▔ top rule again, the mark on "Go Back", the same filler addresses.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dialogGateDetail } from '@cluesmith/codev-sdk/hold-verdict';
import { CLAUDE_ACCOUNT_DIALOG_CHOICE } from '../../lib/config.js';
import { AccountDialogCheck, CHECK_MS } from '../servers/account-dialog/check.js';
import { readAccountConfirm, readAccountDialog, recognizeDialog } from '../servers/first-run-screens.js';
import { peekRecognisedScreen } from '../servers/recognised-screen.js';
import { CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import { describeScreenShape } from '../servers/render-gate.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { DOWN, ENTER, FakeClock, FakeTerminal, LOGGED_IN_AS, UP, type FakeTerminalOptions } from './helpers/account-dialog-terminal.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'dialogs', 'claude-account-dialog-2.1.353-200x40.rows.txt');
/** The confirming screen after "Continue, and don't ask again", captured the same way on a second run (mark on "Go Back"). */
const CONFIRM_FIXTURE = path.join(import.meta.dirname, 'fixtures', 'dialogs', 'claude-account-confirm-2.1.353-200x40.rows.txt');
const rowsOf = (file: string): string[] => fs.readFileSync(file, 'utf8').replace(/\n$/u, '').split('\n');
const STARTED = 'uuuuu@example.com';
const LOGGED_IN = 'vvvvvvvvvvv@example.org';

/** The captured rows, under a line of transcript as on the screen it came from. */
function capturedScreen(): string {
  return ['⏺ All checks passed.', '', ...fs.readFileSync(FIXTURE, 'utf8').replace(/\n$/u, '').split('\n')].join('\n');
}

/** The stand-in's top rule, the first row of `─` on its screen, drawn with `glyph` instead. */
function topRule(glyph: string): (rows: string[]) => string[] {
  return (rows) => {
    const at = rows.findIndex((row) => /^─{10,}$/u.test(row));
    return rows.map((row, i) => (i === at ? glyph.repeat(row.length) : row));
  };
}

describe('Issue #2510 — the 2.1.353 account dialog, recognised', () => {
  it('the fixture is the captured shape: a ▔ top rule and placeholder addresses only', () => {
    const text = fs.readFileSync(FIXTURE, 'utf8');
    expect(text.split('\n')[0]).toMatch(/^▔{200}$/u);
    expect(text.match(/[\w.+-]+@[\w.-]+/gu)?.every((address) => address === STARTED || address === LOGGED_IN)).toBe(true);
  });

  it('the confirming screen\'s fixture too: a ▔ top rule, placeholder addresses only, the mark on "Go Back"', () => {
    const rows = rowsOf(CONFIRM_FIXTURE);
    expect(rows[0]).toMatch(/^▔{200}$/u);
    expect(rows).toContain('  ❯ Go Back');
    const addresses = rows.join('\n').match(/[\w+-]+(?:\.[\w+-]+)*@[\w-]+(?:\.[\w-]+)*/gu) ?? [];
    expect(addresses.length).toBeGreaterThan(0);
    expect(addresses.every((address) => address === STARTED || address === LOGGED_IN)).toBe(true);
  });

  it('reads the captured confirming screen as the recorded one, mark on "Go Back", both accounts right', () => {
    const screen = ['⏺ All checks passed.', '', ...rowsOf(CONFIRM_FIXTURE)].join('\n');
    expect(recognizeDialog('claude', screen)).toBe('choice');
    expect(readAccountConfirm('claude', screen)).toEqual({ startedAs: STARTED, loggedInAs: LOGGED_IN, mark: 'go-back', exact: true });
  });

  it('names it the account dialog, and reads it as the recorded one, mark on "Exit Claude Code"', () => {
    expect(recognizeDialog('claude', capturedScreen())).toBe('account');
    expect(readAccountDialog('claude', capturedScreen())).toEqual({ startedAs: STARTED, loggedInAs: LOGGED_IN, mark: 'exit', exact: true });
  });

  it('still names the 2.1.340 shape, its top rule `─`', () => {
    const older = capturedScreen().replace(/▔+/u, (rule) => '─'.repeat(rule.length));
    expect(readAccountDialog('claude', older)).toMatchObject({ mark: 'exit', exact: true });
  });

  it('is no live dialog with a ▔ rule under its footer, as with a ─ one: that rule is another panel\'s edge', () => {
    for (const glyph of ['─', '▔']) {
      expect(recognizeDialog('claude', `${capturedScreen()}\n${glyph.repeat(200)}\n  something else`)).toBeNull();
    }
  });

  it('describes a ▔ row as a rule in the masked screen shape, as a ─ row', async () => {
    const screen = new SessionScreen(80, 24);
    screen.feed(`\x1b[H\x1b[2J\x1b[20;1H${'▔'.repeat(80)}\x1b[22;1H${'─'.repeat(80)}`);
    const { term, cols, rows } = await screen.read();
    const shape = describeScreenShape(term, cols, rows, CLAUDE_PROFILE);
    expect(shape.find((row) => row.trim().startsWith('row 20:'))).toContain('first glyph rule at col 1');
    expect(shape.find((row) => row.trim().startsWith('row 22:'))).toContain('first glyph rule at col 1');
  });

  it('reads the confirming screen (#2382) under a ▔ top rule too', () => {
    const rows = [
      '⏺ All checks passed.', '', '▔'.repeat(80),
      `  Continue this session as ${LOGGED_IN}?`, '',
      '  Continuing this conversation in a new account shares its history, including the files that Claude read,',
      `  with that account. You won't be asked again about sessions started as ${STARTED} while you're logged in as`,
      `  ${LOGGED_IN}.`, '', '    Continue', '  ❯ Go Back', '', '', '  enter to confirm · esc to cancel',
    ];
    expect(readAccountConfirm('claude', rows.join('\n'))).toEqual({ startedAs: STARTED, loggedInAs: LOGGED_IN, mark: 'go-back', exact: true });
  });
});

let logDir: string;
let clock: FakeClock;
beforeEach(() => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2510-'));
  clock = new FakeClock();
});
afterEach(() => fs.rmSync(logDir, { recursive: true, force: true }));

async function checked(options: FakeTerminalOptions, draw: (rows: string[]) => string[], checks = 3) {
  const on = new FakeTerminal(clock, { afterEnter: 'confirm', ...options });
  on.override = draw;
  on.draw();
  await clock.sleep(0);
  const logs: string[] = [];
  const notices: string[] = [];
  const of = new AccountDialogCheck({
    setting: () => ({ choose: CLAUDE_ACCOUNT_DIALOG_CHOICE, accounts: [LOGGED_IN_AS] }),
    terminals: () => [on.terminal],
    logDir,
    log: (level, message) => logs.push(`${level} ${message}`),
    notify: (notice) => notices.push(notice.body),
    clock,
    after: (ms, fn) => clock.after(ms, fn),
  });
  for (let i = 0; i < checks; i++) {
    await clock.sleep(CHECK_MS);
    await of.check();
  }
  return { on, logs, notices, of };
}

describe('Issue #2510 — Tower answers the dialog drawn under a ▔ rule', () => {
  it('takes the choice through both screens, as under the 2.1.340 rule', async () => {
    const { on, notices } = await checked({}, topRule('▔'));
    expect(on.keys).toEqual([DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
    expect(notices).toEqual(['main (demo): answered, and the dialog closed.']);
  });
});

/**
 * The two captured screens, drawn by the stand-in in place of its own: the selection mark where the stand-in has it.
 * The dialog's four choices are its rows 6 to 9, the confirming screen's two are its rows 6 and 7.
 */
function captured(on: FakeTerminal): (rows: string[]) => string[] {
  const remark = (rows: string[], from: number, count: number): string[] => rows.map((row, i) => {
    if (i < from || i >= from + count) return row;
    return `  ${i - from === on.mark ? '❯' : ' '} ${row.trim().replace(/^❯ /u, '')}`;
  });
  return (rows) => {
    if (on.shown === 'dialog') return ['⏺ All checks passed.', '', ...remark(rowsOf(FIXTURE), 6, 4)];
    if (on.shown === 'confirm') return ['⏺ All checks passed.', '', ...remark(rowsOf(CONFIRM_FIXTURE), 6, 2)];
    return rows;
  };
}

describe('Issue #2510 — Tower answers both captured 2.1.353 screens, end to end', () => {
  it('the dialog, then the confirming screen with its mark on "Go Back": Up to "Continue", Enter, and it closes', async () => {
    const on = new FakeTerminal(clock, { cols: 200, afterEnter: 'confirm', startedAs: STARTED, loggedInAs: LOGGED_IN });
    on.override = captured(on);
    on.draw();
    await clock.sleep(0);
    const notices: string[] = [];
    const logs: string[] = [];
    const seen: string[] = [];
    on.onKey = () => { seen.push(`${on.shown}:${on.mark}`); };
    const of = new AccountDialogCheck({
      setting: () => ({ choose: CLAUDE_ACCOUNT_DIALOG_CHOICE, accounts: [LOGGED_IN] }),
      terminals: () => [on.terminal],
      logDir,
      log: (level, message) => logs.push(`${level} ${message}`),
      notify: (notice) => notices.push(notice.body),
      clock,
      after: (ms, fn) => clock.after(ms, fn),
    });
    await clock.sleep(CHECK_MS);
    await of.check();
    // Down three times to the last choice, Enter; the confirming screen comes up on "Go Back" (mark 1), Up, Enter.
    expect(on.keys).toEqual([DOWN, DOWN, DOWN, ENTER, UP, ENTER]);
    expect(seen[4]).toBe('confirm:1');
    expect(on.shown).toBe('box');
    expect(notices).toEqual(['main (demo): answered, and the dialog closed.']);
    expect(logs.some((line) => line.startsWith('INFO') && line.includes('outcome closed'))).toBe(true);
  });
});

describe('Issue #2510 — a dialog with the account dialog\'s words, in a look Codev does not know, is not skipped silently', () => {
  it('sends no key, logs it once and raises the notice once, naming no account', async () => {
    const { on, logs, notices } = await checked({}, topRule('═'), 4);
    expect(peekRecognisedScreen(on.terminal.session)).toBe(dialogGateDetail('choice'));
    expect(on.keys).toEqual([]);
    const said = logs.filter((line) => line.includes('term-1'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^WARN .*account dialog's words/u);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('main (demo)');
    for (const text of [...said, ...notices]) expect(text).not.toMatch(/@/u);
  });

  it('several terminals at once: one notice for the check, naming each, and one log line each', async () => {
    const terminals = ['term-1', 'term-2', 'term-3', 'term-4'].map((id, i) => {
      const on = new FakeTerminal(clock, { id, label: `agent-${i + 1} (demo)` });
      on.override = topRule('═');
      on.draw();
      return on;
    });
    await clock.sleep(0);
    const logs: string[] = [];
    const notices: string[] = [];
    const of = new AccountDialogCheck({
      setting: () => ({ choose: CLAUDE_ACCOUNT_DIALOG_CHOICE, accounts: [LOGGED_IN_AS] }),
      terminals: () => terminals.map((on) => on.terminal),
      logDir,
      log: (level, message) => logs.push(`${level} ${message}`),
      notify: (notice) => notices.push(notice.body),
      clock,
    });
    for (let i = 0; i < 3; i++) {
      await clock.sleep(CHECK_MS);
      await of.check();
    }
    expect(terminals.every((on) => on.keys.length === 0)).toBe(true);
    expect(notices).toHaveLength(1);
    for (const label of ['agent-1 (demo)', 'agent-2 (demo)', 'agent-3 (demo)']) expect(notices[0]).toContain(label);
    expect(notices[0]).toContain('And 1 more.');
    for (const id of ['term-1', 'term-2', 'term-3', 'term-4']) {
      expect(logs.filter((line) => line.startsWith('WARN') && line.includes(`(terminal ${id})`))).toHaveLength(1);
    }
  });

  it('says it again at the next appearance, once the input box has been read in between', async () => {
    const { on, logs, notices, of } = await checked({}, topRule('═'), 2);
    on.override = (rows) => (on.shown === 'dialog' ? topRule('═')(rows) : rows);
    const step = async (): Promise<void> => {
      await clock.sleep(CHECK_MS);
      await of.check();
    };
    on.show('box');
    await step();
    on.show('dialog');
    await step();
    await step();
    expect(on.keys).toEqual([]);
    expect(logs.filter((line) => line.startsWith('WARN') && line.includes('term-1'))).toHaveLength(2);
    expect(notices).toHaveLength(2);
  });

  it('says so from its two first choices alone, when the heading is reworded', async () => {
    const reworded = (rows: string[]): string[] => topRule('═')(rows)
      .map((row) => row.replace('This session belongs to another account', 'Account changed'));
    const { on, logs, notices } = await checked({}, reworded);
    expect(on.keys).toEqual([]);
    expect(logs.filter((line) => line.startsWith('WARN') && line.includes('term-1'))).toHaveLength(1);
    expect(notices).toHaveLength(1);
  });

  it('says nothing of a dialog of unknown kind without those words', async () => {
    const otherWords = (rows: string[]): string[] => topRule('═')(rows).map((row) => row
      .replace('This session belongs to another account', 'Pick one of these')
      .replace('Exit Claude Code', 'The first one').replace('Change login', 'The second one'));
    const { on, logs, notices } = await checked({}, otherWords);
    expect(peekRecognisedScreen(on.terminal.session)).toBe(dialogGateDetail('choice'));
    expect([on.keys, logs, notices]).toEqual([[], [], []]);
  });

  it('says nothing when the setting is off', async () => {
    const on = new FakeTerminal(clock);
    on.override = topRule('═');
    on.draw();
    const logs: string[] = [];
    const notices: string[] = [];
    const of = new AccountDialogCheck({
      setting: () => undefined, terminals: () => [on.terminal], logDir,
      log: (level, message) => logs.push(message), notify: (notice) => notices.push(notice.body), clock,
    });
    await clock.sleep(CHECK_MS);
    await of.check();
    expect([logs, notices]).toEqual([[], []]);
  });
});
