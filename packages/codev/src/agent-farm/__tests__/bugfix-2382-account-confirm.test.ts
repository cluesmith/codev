/**
 * Issue #2382: after Tower's Enter on "Continue, and don't ask again", Claude Code 2.1.348 asks to confirm
 * ("Continue this session as B?", "Go Back" marked). Tower takes "Continue" there with the care of the first step,
 * and only there: the screen its own Enter brought up, naming the dialog's two accounts.
 *
 * The screen is the issue's, redrawn by the stand-ins with invented accounts: no real Claude Code, no real login and
 * no real dialog is touched.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_ACCOUNT_DIALOG_CHOICE } from '../../lib/config.js';
import { SessionScreen } from '../../terminal/session-screen.js';
import { answerAccountDialog, type Answer } from '../servers/account-dialog/answer.js';
import { AccountDialogCheck, CHECK_MS } from '../servers/account-dialog/check.js';
import { accountDialogRecordPath } from '../servers/account-dialog/record.js';
import { readAccountConfirm } from '../servers/first-run-screens.js';
import { lockedAccountConfirm, type ScreenSession } from '../servers/recognised-screen.js';
import { submitToSession } from '../servers/session-submit.js';
import {
  confirmWords, DOWN, ENTER, FakeClock, FakeTerminal, LOGGED_IN_AS, paragraph, STARTED_AS, UP, type FakeTerminalOptions,
} from './helpers/account-dialog-terminal.js';

const A = 'person-a@example.com';
const B = 'person-b@example.com';
const FOUR = [DOWN, DOWN, DOWN, ENTER];
const SIX = [...FOUR, UP, ENTER];

/** The confirming screen as the issue gives it, at `cols`, below the end of a reply. */
function confirmRows(cols = 61, mark: 'continue' | 'go-back' = 'go-back', startedAs = A, loggedInAs = B): string[] {
  const { heading, body } = confirmWords(startedAs, loggedInAs);
  return [
    '⏺ All checks passed.', '', '─'.repeat(cols),
    ...paragraph(heading, cols), '', ...paragraph(body, cols), '',
    `  ${mark === 'continue' ? '❯' : ' '} Continue`, `  ${mark === 'go-back' ? '❯' : ' '} Go Back`,
    '', '', '  enter to confirm · esc to cancel',
  ];
}
const read = (rows: readonly string[], app = 'claude') => readAccountConfirm(app, rows.join('\n'));
const swap = (rows: readonly string[], from: string, to: string): string[] => rows.map((row) => row.replace(from, to));

describe('Issue #2382 — reading the confirming screen', () => {
  it('reads the issue\'s screen at 61 columns, its words wrapped, as the recorded one', () => {
    const rows = confirmRows();
    // As the issue shows it: the last row of the words is the account alone.
    expect(rows.slice(5, 10)).toHaveLength(5);
    expect(rows[9]).toBe(`  ${B}.`);
    expect(read(rows)).toEqual({ startedAs: A, loggedInAs: B, mark: 'go-back', exact: true });
  });

  it('reads it at any width, and with the mark on "Continue"', () => {
    expect(read(confirmRows(168))).toMatchObject({ exact: true, mark: 'go-back' });
    expect(read(confirmRows(41))).toMatchObject({ exact: true, startedAs: A, loggedInAs: B });
    expect(read(confirmRows(61, 'continue'))).toMatchObject({ exact: true, mark: 'continue' });
  });

  it('allows the one line known to be drawn under a panel, and nothing else there', () => {
    expect(read([...confirmRows(), 'Background update waiting while this panel is open'])).toMatchObject({ exact: true });
    expect(read([...confirmRows(), 'Something else'])).toMatchObject({ exact: false });
  });

  const differs: ReadonlyArray<readonly [string, string[]]> = [
    ['another footer', swap(confirmRows(), 'esc to cancel', 'esc to exit')],
    ['other words', swap(confirmRows(), 'in a new account', 'on a new account')],
    ['the heading naming another account than the words', swap(confirmRows(), `as ${B}?`, 'as person-c@example.com?')],
    ['a line added to the box', [...confirmRows().slice(0, 4), '  Note: something new.', ...confirmRows().slice(4)]],
  ];
  for (const [what, rows] of differs) {
    it(`is the confirming screen, but not the recorded one, with ${what}`, () => {
      expect(read(rows)).toEqual({ startedAs: '', loggedInAs: '', mark: 'go-back', exact: false });
    });
  }

  const others: ReadonlyArray<readonly [string, string[]]> = [
    ['no rule above it', confirmRows().filter((row) => !row.startsWith('─'))],
    ['numbered choices', swap(swap(confirmRows(), '  Continue', '  1. Continue'), 'Go Back', '2. Go Back')],
    ['a third choice', [...confirmRows().slice(0, 13), '    Ask me later', ...confirmRows().slice(13)]],
    ['another heading', swap(confirmRows(), 'Continue this session as', 'Move this session to')],
    ['the composer drawn below it, as under a quote', [...confirmRows(), '─'.repeat(61), '❯ ', '─'.repeat(61)]],
  ];
  for (const [what, rows] of others) {
    it(`is not the confirming screen with ${what}`, () => {
      expect(read(rows)).toBeNull();
    });
  }

  it('is read only for Claude Code', () => {
    expect(read(confirmRows(), 'codex')).toBeNull();
  });

  it('is read off a live screen copy only where the gate names it a dialog', async () => {
    const gateScreen = new SessionScreen(61, 30);
    gateScreen.feed(confirmRows().join('\r\n'));
    await gateScreen.read();
    const session = { command: 'claude', launchArgs: [], cwd: '/srv/fake', gateScreen } as unknown as ScreenSession;
    expect(lockedAccountConfirm(session)).toEqual({ startedAs: A, loggedInAs: B, mark: 'go-back', exact: true });
    expect(lockedAccountConfirm({ ...session, command: 'codex' } as ScreenSession)).toBe('none');
  });
});

let logDir: string;
let clock: FakeClock;
let stopping: boolean;

beforeEach(() => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2382-'));
  clock = new FakeClock();
  stopping = false;
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(logDir, { recursive: true, force: true });
});

async function terminal(options: FakeTerminalOptions = {}): Promise<FakeTerminal> {
  const made = new FakeTerminal(clock, { afterEnter: 'confirm', ...options });
  await clock.sleep(0);
  return made;
}
const answer = (on: FakeTerminal): Promise<Answer> =>
  answerAccountDialog(on.terminal, [LOGGED_IN_AS], null, {
    logDir, clock, after: (ms, fn) => clock.after(ms, fn), stopping: () => stopping, warn: () => {},
  });
const record = (on: FakeTerminal): string => fs.readFileSync(accountDialogRecordPath(logDir, on.id), 'utf8');
/** Once the confirming screen is up after Tower's Enter, run `change` 1 ms later. */
function atConfirm(on: FakeTerminal, change: () => void): void {
  on.onKey = (key, nth) => { if (key === ENTER && nth === 4) clock.after(on.drawMs! + 1, change); };
}

describe('Issue #2382 — the answer takes "Continue" on the confirming screen', () => {
  it('Up once, "Continue" read back, Enter: the dialog closes, and the record has the second screen', async () => {
    const on = await terminal();
    expect(await answer(on)).toMatchObject({ kind: 'attempt', outcome: 'closed', byOthers: false });
    expect(on.keys).toEqual(SIX);
    await clock.sleep(30_000);
    const text = record(on);
    for (const part of [
      'Enter, with the mark on "Continue, and don\'t ask again"',
      'Claude Code asks to confirm. The screen', `Continue this session as ${LOGGED_IN_AS}?`, '❯ Go Back',
      'Up, with the mark on "Go Back"', 'Enter, with the mark on "Continue"', 'closed',
    ]) expect(text).toContain(part);
  });

  it('in a narrow terminal, keeps it wide through both screens and gives its width back after', async () => {
    const on = await terminal({ cols: 47 });
    const widths: number[] = [];
    const write = on.write.bind(on);
    on.write = (key) => { widths.push(on.info.cols); return write(key); };
    expect(await answer(on)).toMatchObject({ outcome: 'closed', widened: true });
    expect(on.keys).toEqual(SIX);
    expect(widths).toEqual([168, 168, 168, 168, 168, 168]);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
  });

  it('waits for another writer to let go of the terminal, and sends nothing meanwhile', async () => {
    const on = await terminal();
    let writer: Promise<void> | null = null;
    atConfirm(on, () => {
      writer = submitToSession(on.id, () => 1, { sleep: () => new Promise<void>((resolve) => clock.after(1_000, resolve)) } as never);
    });
    const keysAt: number[] = [];
    clock.after(900, () => keysAt.push(on.keys.length));
    expect(await answer(on)).toMatchObject({ outcome: 'closed' });
    await writer;
    expect(keysAt).toEqual([4]);
    expect(on.keys).toEqual(SIX);
  });
});

describe('Issue #2382 — the confirming screen left to a person', () => {
  /** Each leaves the attempt at the confirming screen with the dialog's four keys and nothing after. */
  const before: ReadonlyArray<readonly [string, FakeTerminalOptions, (on: FakeTerminal) => void, string]> = [
    ['it names another account logged in', {}, (on) => {
      on.override = (rows) => (on.shown === 'confirm' ? rows.map((row) => row.replaceAll(LOGGED_IN_AS, 'sam@example.com')) : rows);
    }, 'names other accounts than the dialog did'],
    ['it names another account started as', {}, (on) => {
      on.override = (rows) => (on.shown === 'confirm' ? rows.map((row) => row.replaceAll(STARTED_AS, 'sam@example.com')) : rows);
    }, 'names other accounts than the dialog did'],
    ['its words are not the recorded ones', {}, (on) => {
      on.override = (rows) => (on.shown === 'confirm' ? rows.map((row) => row.replace('in a new account', 'on a new account')) : rows);
    }, 'not the confirming screen Codev knows'],
    ['its mark is already on "Continue"', {}, (on) => {
      atConfirm(on, () => on.show('confirm', 0));
    }, 'its mark is on "Continue"'],
    ['someone typed after Tower\'s Enter', {}, (on) => {
      on.onKey = (key, nth) => { if (key === ENTER && nth === 4) clock.after(1, () => on.typed()); };
    }, "something else was put into the terminal after Tower's Enter"],
    ['an afx attach took the terminal', {}, (on) => {
      atConfirm(on, () => { on.sizes.heldByAttach = true; });
    }, 'an afx attach has the terminal'],
  ];
  for (const [what, options, change, why] of before) {
    it(`no key there when ${what}`, async () => {
      const on = await terminal(options);
      change(on);
      const got = await answer(on);
      expect(got).toMatchObject({ kind: 'attempt', outcome: 'something-else', byOthers: false });
      expect((got as Extract<Answer, { kind: 'attempt' }>).detail).toContain(why);
      expect(on.keys).toEqual(FOUR);
      expect(record(on)).toContain('Left at the confirming screen with no key sent there');
    });
  }

  it('no Enter when "Continue" cannot be read back as selected', async () => {
    const on = await terminal();
    // The program takes the Up, and its screen keeps the mark on "Go Back".
    on.override = (rows) => (on.shown === 'confirm' ? rows.map((row) => row.replace('❯ Continue', '  Continue').replace('  Go Back', '❯ Go Back')) : rows);
    const got = await answer(on);
    expect(got).toMatchObject({ kind: 'attempt', outcome: 'something-else' });
    expect((got as Extract<Answer, { kind: 'attempt' }>).detail).toContain('"Continue" could not be read as selected in time, after an Up and no Enter');
    expect(on.keys).toEqual([...FOUR, UP]);
    expect(record(on)).toContain('Left at the confirming screen after the Up, with no Enter');
  });

  /** Each falls 1 ms after Tower's Up: nothing can run inside its own write. */
  const afterUp: ReadonlyArray<readonly [string, (on: FakeTerminal) => void, string]> = [
    ['a key from a window', (on) => on.typed(), 'something else was put into the terminal'],
    ['a resize', (on) => { on.resize(100, 30); on.draw(); }, 'the terminal was resized'],
    ['an afx attach', (on) => { on.sizes.heldByAttach = true; }, 'an afx attach took the terminal'],
    ['the session ending', (on) => { on.status = 'exited'; }, 'the session ended'],
    ['Tower stopping', () => { stopping = true; }, 'Tower is stopping'],
    ['the screen naming another account', (on) => {
      on.override = (rows) => rows.map((row) => row.replaceAll(LOGGED_IN_AS, 'sam@example.com'));
    }, 'the confirming screen changed'],
    ['the screen leaving', (on) => { on.drawMs = null; on.show('other'); }, 'the confirming screen left the screen'],
  ];
  for (const [what, change, why] of afterUp) {
    it(`no Enter after ${what} between the Up and the Enter`, async () => {
      const on = await terminal();
      on.onKey = (key, nth) => { if (key === UP && nth === 5) clock.after(1, () => change(on)); };
      const got = await answer(on);
      expect(got).toMatchObject({ kind: 'attempt', outcome: 'something-else', byOthers: false });
      expect((got as Extract<Answer, { kind: 'attempt' }>).detail).toContain(`${why}, after an Up and no Enter`);
      expect(on.keys).toEqual([...FOUR, UP]);
    });
  }

  it('no Enter when the terminal does not take the Up', async () => {
    const on = await terminal();
    const write = on.write.bind(on);
    on.write = (key) => (key === UP ? false : write(key));
    expect(await answer(on)).toMatchObject({ outcome: 'something-else', detail: expect.stringContaining('the terminal did not take the key') });
    expect(on.keys).toEqual(FOUR);
  });

  it('no key there when its record cannot be written', async () => {
    const on = await terminal();
    const write = fs.writeSync.bind(fs) as (fd: number, text: string) => number;
    vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, text: string) => {
      if (String(text).includes('Claude Code asks to confirm')) throw new Error('disk full');
      return write(fd, text);
    }) as typeof fs.writeSync);
    expect(await answer(on)).toMatchObject({ outcome: 'something-else', detail: expect.stringContaining('its record could not be written (disk full)') });
    expect(on.keys).toEqual(FOUR);
  });

  it('a screen that cannot be read at the confirming screen ends the attempt there, as not closed', async () => {
    const on = await terminal();
    atConfirm(on, () => {
      const peek = on.gateScreen.peek.bind(on.gateScreen);
      let looks = 0;
      // The watch's look reads it; the read under the lock is the one that fails.
      (on.gateScreen as { peek: () => unknown }).peek = () => {
        if (++looks > 3) throw new Error('the screen was disposed');
        return peek();
      };
    });
    expect(await answer(on)).toMatchObject({
      kind: 'attempt', outcome: 'something-else', detail: expect.stringContaining('the screen could not be read (the screen was disposed)'),
    });
    expect(on.keys).toEqual(FOUR);
  });

  it('Tower stopping while the confirming screen is up sends nothing there', async () => {
    const on = await terminal();
    atConfirm(on, () => { stopping = true; });
    expect(await answer(on)).toMatchObject({ outcome: 'something-else', detail: 'Claude Code asked to confirm, and Tower is stopping' });
    expect(on.keys).toEqual(FOUR);
  });

  for (const [what, after, detail] of [
    ['the confirming screen again', 'confirm', 'Claude Code asked to confirm again'],
    ['some other screen', 'other', 'no input box could be read'],
  ] as const) {
    it(`never a second try: ${what} after Tower's Enter there is left`, async () => {
      const on = await terminal({ afterConfirm: after });
      expect(await answer(on)).toMatchObject({ outcome: 'something-else', detail });
      expect(on.keys).toEqual(SIX);
    });
  }
});

describe('Issue #2382 — the check', () => {
  it('leaves a terminal found at the confirming screen, says so once, and answers the next one', async () => {
    const logs: string[] = [];
    const found = new FakeTerminal(clock, { id: 'term-found', label: 'found (demo)' });
    found.show('confirm', 1);
    const next = await terminal({ id: 'term-next', label: 'next (demo)' });
    const of = new AccountDialogCheck({
      setting: () => ({ choose: CLAUDE_ACCOUNT_DIALOG_CHOICE, accounts: [LOGGED_IN_AS] }),
      terminals: () => [found.terminal, next.terminal],
      logDir,
      log: (level, message) => logs.push(`${level} ${message}`),
      notify: () => {},
      clock,
      after: (ms, fn) => clock.after(ms, fn),
    });
    for (let i = 0; i < 3; i++) {
      await clock.sleep(CHECK_MS);
      await of.check();
    }
    expect(found.keys).toEqual([]);
    expect(next.keys).toEqual(SIX);
    expect(logs.filter((line) => line.includes('term-found'))).toEqual([
      "INFO Claude Code's account dialog in found (demo) (terminal term-found) is left to a person: it is at the confirming screen after the dialog, which Tower answers only right after its own choice in the dialog",
    ]);
    expect(logs.some((line) => line.includes('Tower stopped answering'))).toBe(false);
    expect(logs.join('\n')).not.toContain('@');
  });
});
