/**
 * Issue #2146: Claude Code's "This session belongs to another account" dialog, recognized.
 *
 * Driven by a real capture (`fixtures/dialogs/`): a builder's own terminal log, read-only, from a
 * session stopped at the dialog under Claude Code 2.1.340. The dialog first drew IN PLACE over the
 * composer at 98x46 (`claude-account-dialog-98x46.txt`), then a viewer's resize redrew the whole
 * screen at 168x83 (`claude-account-dialog-168x83.txt`). The dialog's bytes and the composer chrome
 * are as recorded; the transcript above them is written, and every account, branch and builder
 * name is replaced by an invented one of the same length, so the recorded absolute cursor
 * positions still line up. The negative (`…-quoted-168x83.negative.txt`) prints the same recorded
 * dialog lines as transcript text, with Claude Code's live composer below them mid-turn.
 *
 * Before the fix the gate read the in-place draw as `busy:user-text` (an earlier prompt line in the
 * transcript taken for the composer) and the redraw as `busy:no-composer-marker` (the dialog's own
 * `❯` is at column 2): the two holds the incident showed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatVerdict,
  isUnverifiableVerdict,
  recognisedScreenKeys,
  recognisedScreenWords,
} from '@cluesmith/codev-sdk/hold-verdict';
import { describeNeedsInput } from '@cluesmith/codev-sdk/builder-helpers';
import type { ServedAgentState } from '@cluesmith/codev-types';
import { SessionScreen } from '../../terminal/session-screen.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { recognizeDialog } from '../servers/first-run-screens.js';
import { classifyAgentScreen, formatOwnerNoticeBody } from '../servers/mailbox-wiring.js';
import { CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import {
  keysRefusedMessage,
  othersAtScreen,
  peekRecognisedScreen,
  readRecognisedScreen,
  withRecognisedScreen,
  type ScreenPeer,
  type ScreenSession,
} from '../servers/recognised-screen.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'dialogs');
const RECORDED = ['claude-account-dialog-98x46.txt', 'claude-account-dialog-168x83.txt'] as const;
const QUOTED = 'claude-account-dialog-quoted-168x83.negative.txt';
/** Issue #2286's: the recorded dialog with a line under it (`bugfix-2286-dialog-trailing-line.test.ts`). */
const TRAILING_LINE = 'claude-account-dialog-trailing-line-168x103.txt';
/** Issue #2510's: the 2.1.353 dialog's rows, as read off the screen (`bugfix-2510-account-dialog-2-1-353.test.ts`). */
const ROWS_2_1_353 = ['claude-account-dialog-2.1.353-200x40.rows.txt', 'claude-account-confirm-2.1.353-200x40.rows.txt'];

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

/** The size a fixture was recorded at: `-<cols>x<rows>` in its name. */
function sizeOf(name: string): [number, number] {
  const size = /-(\d+)x(\d+)[.]/.exec(name);
  if (!size) throw new Error(`no size in ${name}`);
  return [Number(size[1]), Number(size[2])];
}

function mirrorOf(raw: string, cols: number, rows: number): SessionScreen {
  const screen = new SessionScreen(cols, rows);
  screen.feed(raw);
  return screen;
}

/** A live session as these readers see it: what it runs, and its screen mirror fed `raw`. */
function sessionShowing(raw: string, cols: number, rows: number, command = 'claude'): ScreenSession {
  return { command, launchArgs: [], cwd: '/srv/dialog-fixture', gateScreen: mirrorOf(raw, cols, rows) } as unknown as ScreenSession;
}

async function fixtureSession(name: string, command = 'claude'): Promise<ScreenSession> {
  const [cols, rows] = sizeOf(name);
  const session = sessionShowing(fixture(name), cols, rows, command);
  await session.gateScreen!.read(); // parsed, so the synchronous reader sees it too
  return session;
}

async function viewportText(raw: string, cols: number, rows: number): Promise<string> {
  const { term } = await mirrorOf(raw, cols, rows).read();
  const lines: string[] = [];
  for (let i = 0; i < rows; i++) lines.push(term.buffer.active.getLine(term.buffer.active.viewportY + i)?.translateToString(true) ?? '');
  return lines.join('\n');
}

/** Plain lines as a terminal stream (`written` screens for the shape tests). */
function written(lines: readonly string[]): string {
  return lines.join('\r\n');
}

const ACCOUNT_WORDS = recognisedScreenWords('dialog:account')!;

describe('Issue #2146 — the fixtures', () => {
  it('are the two recorded draws, the quoted negative, #2286\'s line under the dialog, and #2510\'s 2.1.353 dialog and confirming-screen rows', () => {
    expect(fs.readdirSync(FIXTURES).sort()).toEqual([...RECORDED, QUOTED, TRAILING_LINE, ...ROWS_2_1_353].sort());
  });

  it('carry no real account, machine path or workspace: every address is at a reserved example domain', () => {
    for (const name of fs.readdirSync(FIXTURES)) {
      const text = fixture(name);
      expect(text, name).not.toMatch(/\/Users\/|\/home\/[a-z]|\/private\/|\/var\/folders\//i);
      for (const address of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []) {
        expect(address, name).toMatch(/@example\.(?:com|org)$/);
      }
    }
  });
});

describe('Issue #2146 — the recorded dialog is named, everywhere the screen is read', () => {
  for (const name of RECORDED) {
    const [cols, rows] = sizeOf(name);
    it(`${name}: the recognizer, the gate, and the served-state and key-refusal readers all name the account dialog`, async () => {
      const raw = fixture(name);
      const text = await viewportText(raw, cols, rows);
      expect(text).toContain('This session belongs to another account');
      expect(text).toContain('enter to confirm · esc to exit');
      expect(recognizeDialog('claude', text)).toBe('account');

      const session = await fixtureSession(name);
      expect(await classifyAgentScreen(session as unknown as PtySession, CLAUDE_PROFILE)).toEqual({
        clean: false,
        reason: 'busy',
        detail: 'dialog:account',
      });
      expect(peekRecognisedScreen(session)).toBe('dialog:account');
      expect(await readRecognisedScreen(session)).toBe('dialog:account');
    });
  }

  it('a session that is not Claude Code is never read at the dialog, whatever its screen shows', async () => {
    const session = await fixtureSession(RECORDED[0], 'codex');
    expect(peekRecognisedScreen(session)).toBeNull();
    expect(await readRecognisedScreen(session)).toBeNull();
    expect(recognizeDialog('codex', await viewportText(fixture(RECORDED[0]), 98, 46))).toBeNull();
  });
});

describe('Issue #2146 — the account dialog with its selection moved (CMAP)', () => {
  it('is still the account dialog when the person has moved the selection down its list', async () => {
    const [cols, rows] = sizeOf(RECORDED[1]);
    const text = await viewportText(fixture(RECORDED[1]), cols, rows);
    // As drawn: "  ❯ Exit Claude Code" above "    Change login". Move the mark down one.
    const moved = text.replace('  ❯ Exit Claude Code', '    Exit Claude Code').replace('    Change login', '  ❯ Change login');
    expect(moved).toContain('  ❯ Change login');
    expect(moved).not.toContain('❯ Exit Claude Code');
    expect(recognizeDialog('claude', moved)).toBe('account');
  });
});

describe('Issue #2146 — anchored to the live bottom of the screen', () => {
  it('the recorded dialog lines quoted above a live composer mid-turn are not the dialog: the gate reads a clean prompt', async () => {
    const [cols, rows] = sizeOf(QUOTED);
    const raw = fixture(QUOTED);
    const text = await viewportText(raw, cols, rows);
    // Every line of the dialog is on screen, the footer included; the composer and status lines are below it.
    for (const line of ['This session belongs to another account', '❯ Exit Claude Code', 'Change login', 'enter to confirm · esc to exit']) {
      expect(text).toContain(line);
    }
    expect(recognizeDialog('claude', text)).toBeNull();
    const session = await fixtureSession(QUOTED);
    expect(await classifyAgentScreen(session as unknown as PtySession, CLAUDE_PROFILE)).toEqual({ clean: true, detail: 'empty' });
    // So neither the served state nor the key refusal can trigger on text an agent printed.
    expect(peekRecognisedScreen(session)).toBeNull();
    expect(await readRecognisedScreen(session)).toBeNull();
  });

  const choice = [' Pick how to continue', '', ' ❯ 1. Keep going', '   2. Stop here', '', ' Enter to confirm · Esc to cancel'];

  it('the class: a selected choice above the footer, ending the screen, is a choice dialog', () => {
    expect(recognizeDialog('claude', choice.join('\n'))).toBe('choice');
    expect(recognizeDialog('claude', ['─'.repeat(40), ...choice].join('\n'))).toBe('choice');
  });

  it('a footer with a composer below it, or no selected choice, or a rule between them, is not a dialog', () => {
    expect(recognizeDialog('claude', [...choice, '─'.repeat(40), '❯ ', '─'.repeat(40), '  status line'].join('\n'))).toBeNull();
    expect(recognizeDialog('claude', [choice[0], choice[3], choice[5]].join('\n'))).toBeNull();
    expect(recognizeDialog('claude', [choice[0], choice[2], '─'.repeat(40), choice[5]].join('\n'))).toBeNull();
    expect(recognizeDialog('claude', choice[5])).toBeNull();
  });

  it("the account dialog's words count only inside the dialog's own box: quoted above its top rule they do not", () => {
    const quoted = ['This session belongs to another account', 'Started as dana@example.org', 'Logged in as robin@example.com'];
    expect(
      recognizeDialog('claude', [...quoted, '─'.repeat(40), ' Pick how to continue', ' ❯ Exit Claude Code', '   Change login', ' enter to confirm · esc to exit'].join('\n')),
    ).toBe('choice');
  });

  it('with no top rule on screen the dialog has no heading, so words above it never name it (CMAP)', () => {
    const quoted = ['This session belongs to another account', 'Started as dana@example.org', 'Logged in as robin@example.com'];
    expect(recognizeDialog('claude', [...quoted, ' ❯ Exit Claude Code', '   Change login', ' enter to confirm · esc to exit'].join('\n'))).toBe('choice');
  });
});

describe('Issue #2146 — the recognizer only relabels a hold', () => {
  // A clean empty composer with a dialog-shaped block drawn below its edge, ending the screen: the
  // shape matches by text, but the gate reads a clean prompt, and that verdict stands.
  const cleanWithDialogBelow = written([
    '❯ ',
    '─'.repeat(60),
    '  Pick how to continue',
    '  ❯ Keep going',
    '    Stop here',
    '  enter to confirm · esc to exit',
  ]);

  it('a screen the gate reads as a clean empty prompt stays clean, and no reader calls it a dialog', async () => {
    expect(recognizeDialog('claude', cleanWithDialogBelow.replace(/\r/g, ''))).toBe('choice');
    const session = sessionShowing(cleanWithDialogBelow, 80, 24);
    expect(await classifyAgentScreen(session as unknown as PtySession, CLAUDE_PROFILE)).toEqual({ clean: true, detail: 'empty' });
    expect(await readRecognisedScreen(session)).toBeNull();
    expect(peekRecognisedScreen(session)).toBeNull();
  });
});

describe('Issue #2146 — the words', () => {
  it('a hold at the dialog is busy:dialog, in words, and is not a hold the gate failed to read', () => {
    expect(formatVerdict('busy', 'dialog:account')).toBe(`busy:dialog (${ACCOUNT_WORDS})`);
    expect(ACCOUNT_WORDS).toBe(
      'waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal',
    );
    expect(formatVerdict('busy', 'dialog')).toBe(
      'busy:dialog (waiting at a Claude Code dialog that asks for a choice; a person must choose in its terminal)',
    );
    expect(isUnverifiableVerdict('busy', 'dialog:account')).toBe(false);
    expect(isUnverifiableVerdict('busy', 'dialog')).toBe(false);
  });

  it("the account dialog's choices, and that Enter or Esc ends the session", () => {
    const keys = recognisedScreenKeys('dialog:account')!;
    expect(keys).toContain('Exit Claude Code (preselected) ends the session');
    expect(keys).toContain('Change login');
    expect(keys).toContain('Enter (which takes the preselected Exit) or Esc ends the session');
    expect(recognisedScreenKeys('user-text')).toBeNull();
  });

  it('the served state of an agent at the dialog is needs-input, worded by every surface', () => {
    const idle: ServedAgentState = {
      state: 'idle', since: '2026-12-09T19:03:00.000Z', source: 'harness', alive: true,
      activity: 'idle', activityAt: '2026-12-09T19:03:00.000Z', backgroundWork: false,
    };
    // Since the dialog was drawn (the session's last output), not since the state before it (CMAP).
    const served = withRecognisedScreen(idle, 'dialog:account', Date.parse('2026-12-09T21:40:00Z'))!;
    expect(served).toEqual({
      ...idle, state: 'needs-input', since: '2026-12-09T21:40:00.000Z', source: 'tower',
      // `screen` is Tower's own id for what it recognised: what a read from another Tower carries (#2191).
      needsInput: { kind: 'dialog', summary: ACCOUNT_WORDS, screen: 'dialog:account' },
    });
    expect(describeNeedsInput(served.needsInput)).toBe(ACCOUNT_WORDS);
    // No screen, or a dead agent whose last screen outlives it: unchanged.
    expect(withRecognisedScreen(idle, null)).toBe(idle);
    const dead = { ...idle, state: 'dead' as const, alive: false };
    expect(withRecognisedScreen(dead, 'dialog:account')).toBe(dead);
    // Tower serves no state for it: the dialog alone is enough.
    expect(withRecognisedScreen(null, 'dialog', Date.parse('2026-12-09T19:05:00Z'))).toMatchObject({
      state: 'needs-input', since: '2026-12-09T19:05:00.000Z', needsInput: { kind: 'dialog' },
    });
  });
});

describe('Issue #2146 — the stuck-delivery alert', () => {
  const base = {
    workspacePath: '/srv/dialog-fixture/workspace', toAgent: 'builder-spir-7', reason: 'busy' as const,
    detail: 'dialog:account' as const, ageMs: 30 * 60_000, heldCount: 3, streak: 12,
  };

  it('names the dialog, its choices and that Enter or Esc ends the session, and suggests no key, interrupt or force', () => {
    const body = formatOwnerNoticeBody({ ...base, othersAtScreen: { sameWorkspace: [], elsewhere: 0 } });
    expect(body).toContain(`held ~30m (busy:dialog (${ACCOUNT_WORDS}), re-confirmed across 12 consecutive gate checks).`);
    expect(body).toContain('Only a person can choose, in its terminal');
    expect(body).toContain('Enter (which takes the preselected Exit) or Esc ends the session');
    expect(body).toContain("Remedy: open its terminal (the dashboard, or 'afx attach') and let the person choose there.");
    expect(body).toContain('No other session on this machine shows it now.');
    expect(body).not.toMatch(/afx interrupt|--force|afx send|composer/);
    expect(body).not.toContain('a human is');
  });

  it('names the other agents of the same workspace at the dialog, and only counts the rest of the machine', () => {
    const body = formatOwnerNoticeBody({ ...base, othersAtScreen: { sameWorkspace: ['architect-main', 'builder-spir-9'], elsewhere: 2 } });
    expect(body).toContain(
      "Others on this machine show it too: in this workspace, 'architect-main', 'builder-spir-9'; 2 sessions in other workspaces or terminals: " +
        "the cause is machine-wide (this machine's Claude Code login changed), and each needs a person's choice.",
    );
    const one = formatOwnerNoticeBody({ ...base, othersAtScreen: { sameWorkspace: [], elsewhere: 1 } });
    expect(one).toContain('Others on this machine show it too: 1 session in other workspaces or terminals: the cause is machine-wide');
  });

  it('a choice dialog is worded the same way, without the account cause', () => {
    const body = formatOwnerNoticeBody({ ...base, detail: 'dialog', othersAtScreen: { sameWorkspace: ['builder-spir-9'], elsewhere: 0 } });
    expect(body).toContain('busy:dialog (waiting at a Claude Code dialog that asks for a choice');
    expect(body).toContain("Others on this machine show it too: in this workspace, 'builder-spir-9'.");
    expect(body).not.toMatch(/machine-wide|afx interrupt|--force/);
  });
});

describe('Issue #2146 — who else shows the dialog', () => {
  it('names agents of the same workspace, counts the rest, and leaves out the agent itself and other screens', async () => {
    const atDialog = await fixtureSession(RECORDED[1]);
    const elsewhere = await fixtureSession(RECORDED[0]);
    const quoted = await fixtureSession(QUOTED);
    const ws = '/srv/dialog-fixture/workspace';
    const peers: ScreenPeer[] = [
      { terminalId: 't-self', workspacePath: ws, agent: 'builder-spir-7', session: atDialog },
      { terminalId: 't-2', workspacePath: ws, agent: 'main', session: atDialog },
      { terminalId: 't-3', workspacePath: ws, agent: 'builder-spir-8', session: quoted },
      { terminalId: 't-4', workspacePath: '/srv/dialog-fixture/other', agent: 'builder-x', session: elsewhere },
      { terminalId: 't-5', workspacePath: null, agent: null, session: elsewhere },
    ];
    expect(othersAtScreen('dialog:account', peers, ws, 't-self')).toEqual({ sameWorkspace: ['main'], elsewhere: 2 });
    expect(othersAtScreen('dialog', peers, ws, 't-self')).toEqual({ sameWorkspace: [], elsewhere: 0 });
  });
});

describe('Issue #2146 — Tower refuses keys into the dialog', () => {
  it('says what the screen is, what a key would do, what to do instead, and names --force last', () => {
    const message = keysRefusedMessage('builder-spir-7', 'dialog:account', 'the ESC');
    expect(message).toBe(
      `Not sent: 'builder-spir-7' is ${ACCOUNT_WORDS}. ${recognisedScreenKeys('dialog:account')} ` +
        "Instead, open its terminal (the Tower dashboard, or 'afx attach') and let the person answer it there. " +
        'To send the ESC anyway, repeat with --force.',
    );
    expect(message.indexOf('--force')).toBe(message.length - '--force.'.length);
  });
});
