/**
 * Spec 2320 (R2): which screens count as exactly Claude Code's recorded account dialog.
 *
 * Tower puts keys only into a screen this reading calls `exact`, so every way a screen can differ from
 * the recording is a case here. The recorded screens are #2146's and #2286's; the variants are written
 * from their lines. All accounts are invented.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionScreen } from '../../terminal/session-screen.js';
import { readAccountDialog, recognizeDialog, type AccountChoice } from '../servers/first-run-screens.js';
import { lockedAccountDialog, type ScreenSession } from '../servers/recognised-screen.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'dialogs');
const A = 'dana@example.org';
const B = 'robin@example.com';
const KNOWN_LINE = 'Background update waiting while this panel is open';

const CHOICES: ReadonlyArray<readonly [AccountChoice, string]> = [
  ['exit', 'Exit Claude Code'],
  ['change-login', 'Change login'],
  ['copy', `Copy to ${B} and continue`],
  ['continue', `Continue, and don't ask again for ${A} → ${B}`],
];

/** The dialog's rows as drawn, the mark on `mark`, below the end of a reply. */
function dialogRows(mark: AccountChoice | null = 'exit'): string[] {
  return [
    '⏺ All checks passed.',
    '',
    '─'.repeat(98),
    '  This session belongs to another account',
    '',
    `  Started as    ${A}`,
    `  Logged in as  ${B}`,
    '',
    ...CHOICES.map(([choice, words]) => `  ${choice === mark ? '❯' : ' '} ${words}`),
    '',
    '',
    '  enter to confirm · esc to exit',
    '',
  ];
}

/** `rows` with the one row holding `from` changed. */
function changed(from: string, to: string, rows = dialogRows()): string[] {
  expect(rows.filter((row) => row.includes(from)), from).toHaveLength(1);
  return rows.map((row) => row.replace(from, to));
}

/** `rows` with `added` put after the one row that holds `after`. */
function withRow(after: string, added: string, rows = dialogRows()): string[] {
  const at = rows.findIndex((row) => row.includes(after));
  return [...rows.slice(0, at + 1), added, ...rows.slice(at + 1)];
}

const without = (text: string): string[] => dialogRows().filter((row) => !row.includes(text));
const read = (rows: readonly string[], app = 'claude') => readAccountDialog(app, rows.join('\n'));

function session(raw: string, cols: number, rows: number, command = 'claude'): ScreenSession {
  const gateScreen = new SessionScreen(cols, rows);
  gateScreen.feed(raw);
  return { command, launchArgs: [], cwd: '/srv/dialog-fixture', gateScreen } as unknown as ScreenSession;
}

async function fixtureSession(name: string, command = 'claude'): Promise<ScreenSession> {
  const size = /-(\d+)x(\d+)[.]/.exec(name)!;
  const shown = session(fs.readFileSync(path.join(FIXTURES, name), 'utf8'), Number(size[1]), Number(size[2]), command);
  await shown.gateScreen!.read();
  return shown;
}

describe('Spec 2320 — the recorded dialog', () => {
  for (const name of [
    'claude-account-dialog-98x46.txt',
    'claude-account-dialog-168x83.txt',
    'claude-account-dialog-trailing-line-168x103.txt',
  ]) {
    it(`${name}: exact, the mark on Exit, both accounts read`, async () => {
      expect(lockedAccountDialog(await fixtureSession(name))).toEqual({ startedAs: A, loggedInAs: B, mark: 'exit', exact: true });
    });
  }

  it('is not read when it is only quoted, under another app, with no screen, or while output is unparsed', async () => {
    expect(lockedAccountDialog(await fixtureSession('claude-account-dialog-quoted-168x83.negative.txt'))).toBe('none');
    expect(lockedAccountDialog(await fixtureSession('claude-account-dialog-98x46.txt', 'codex'))).toBe('none');
    expect(lockedAccountDialog({ command: 'claude', launchArgs: [], cwd: '/srv/x', gateScreen: null } as unknown as ScreenSession)).toBe('none');
    const unparsed = session(dialogRows().join('\r\n'), 98, 46);
    expect(lockedAccountDialog(unparsed)).toBe('unread');
    await unparsed.gateScreen!.read();
    expect(lockedAccountDialog(unparsed)).toMatchObject({ exact: true });
  });
});

describe('Spec 2320 — the mark', () => {
  for (const [choice] of CHOICES) {
    it(`is read on ${choice}`, () => {
      expect(read(dialogRows(choice))).toEqual({ startedAs: A, loggedInAs: B, mark: choice, exact: true });
    });
  }

  it('on two choices, the dialog is not exact', () => {
    expect(read(changed('    Change login', '  ❯ Change login'))).toMatchObject({ mark: null, exact: false });
  });

  it('on none, it is no dialog to the recognizer', () => {
    expect(read(dialogRows(null))).toBeNull();
  });
});

describe('Spec 2320 — anything but the recorded lines is not exact', () => {
  // The recognizer still names these (so the hold is still worded as this dialog): only keys are refused.
  const named: ReadonlyArray<readonly [string, string[]]> = [
    ['the Copy choice reworded', changed('Copy to', 'Move to')],
    ['the Copy choice naming another account', changed(`Copy to ${B}`, 'Copy to sam@example.com')],
    ['the Continue choice reworded', changed("and don't ask again", 'and never ask again')],
    ['a typographic apostrophe', changed("don't", 'don’t')],
    ['the accounts of Continue the other way round', changed(`${A} → ${B}`, `${B} → ${A}`)],
    ['Continue naming another first account', changed(`for ${A}`, 'for sam@example.com')],
    ['another arrow', changed('→', '->')],
    ['a fifth choice', withRow('Continue, and', '    Log out everywhere')],
    ['the Copy choice missing', without('Copy to')],
    ['the Continue choice missing', without('Continue, and')],
    ['another line in the heading', withRow('Logged in as', '  Plan          Max')],
    ['a third account line', withRow('Logged in as', '  Logged in as  sam@example.com')],
    ['the two account lines the other way round', [
      ...dialogRows().slice(0, 5), `  Logged in as  ${B}`, `  Started as    ${A}`, ...dialogRows().slice(7),
    ]],
    ['choices in another order', [
      ...dialogRows().slice(0, 9), `    ${CHOICES[2][1]}`, `    ${CHOICES[1][1]}`, ...dialogRows().slice(11),
    ]],
    ['a footer that cancels', changed('esc to exit', 'esc to cancel')],
    ['a footer in other letters', changed('enter to confirm · esc to exit', 'Enter to confirm · Esc to exit')],
    ['an unknown line under the footer', [...dialogRows(), '  Update installed, restart to use it']],
    ['the known line and another under the footer', [...dialogRows(), `  ${KNOWN_LINE}`, '  ctx 178k']],
    ['the last choice wrapped', changed(` → ${B}`, ' →').flatMap((row) => (row.endsWith('→') ? [row, `    ${B}`] : [row]))],
    ['the last choice cut', changed(` → ${B}`, ' → robin@exa')],
    ['the last choice cut with an ellipsis', changed(` for ${A} → ${B}`, ' for dana@exam…')],
  ];
  for (const [what, rows] of named) {
    it(what, () => {
      expect(recognizeDialog('claude', rows.join('\n'))).toBe('account');
      expect(read(rows)).toMatchObject({ exact: false });
    });
  }

  // The recognizer itself does not name these, so there is no reading at all.
  const unnamed: ReadonlyArray<readonly [string, string[]]> = [
    ['another heading', changed('another account', 'a different account')],
    ['Started as reworded', changed('Started as', 'Started by')],
    ['Logged in as reworded', changed('Logged in as', 'Signed in as')],
    ['Exit reworded', changed('Exit Claude Code', 'Quit Claude Code')],
    ['Change login reworded', changed('Change login', 'Log in again')],
    ['another footer', changed('enter to confirm · esc to exit', 'enter to select · esc to exit')],
    ['the top rule off the screen', dialogRows().slice(3)],
    ['a box below it', [...dialogRows(), '─'.repeat(98), '❯ ', '─'.repeat(98)]],
  ];
  for (const [what, rows] of unnamed) {
    it(what, () => expect(read(rows)).toBeNull());
  }

  it('numbered choices: named as the dialog, not exact', () => {
    const rows = dialogRows().map((row) => {
      const at = CHOICES.findIndex(([, words]) => row.includes(words));
      return at === -1 ? row : row.replace(CHOICES[at][1], `${at + 1}. ${CHOICES[at][1]}`);
    });
    expect(recognizeDialog('claude', rows.join('\n'))).toBe('account');
    expect(read(rows)).toMatchObject({ exact: false, mark: null });
  });

  it('the known line under the footer is allowed', () => {
    expect(read([...dialogRows(), '', `  ${KNOWN_LINE}`])).toMatchObject({ exact: true });
  });

  it('a half-drawn mark move, the mark on both lines or on neither, is never exact', () => {
    const rows = dialogRows('change-login');
    expect(read(changed('    Exit Claude Code', '  ❯ Exit Claude Code', rows))).toMatchObject({ exact: false });
    expect(read(changed('  ❯ Change login', '    Change login', rows))).toBeNull();
  });
});

describe('Spec 2320 — accounts where a narrow terminal wraps them', () => {
  it('gives the part on the line, so a listed account can be told from another', () => {
    const rows = changed(`Logged in as  ${B}`, 'Logged in as  robin@exam').flatMap((row) => (
      row.includes('Logged in as') ? [row, '  ple.com'] : [row]
    ));
    expect(read(rows)).toMatchObject({ loggedInAs: 'robin@exam', mark: 'exit', exact: false });
  });
});
