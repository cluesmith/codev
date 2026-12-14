/**
 * Issue #2286: Claude Code's account dialog with one more line drawn under it, and what Tower says
 * about a screen it has not recognised.
 *
 * The fixture is #2146's recorded dialog (`claude-account-dialog-168x83.txt`, its bytes unchanged)
 * with the incident's surroundings written around it, in the order they were seen: above it the
 * status line's remains and a "1 monitor still running" row, and below its footer fifteen blank rows
 * and Claude Code's "Background update waiting while this panel is open". Names are invented.
 *
 * Before the fix the gate read it `busy:no-composer-marker`, and the notice for that said "Esc
 * usually closes it". At this dialog Esc ends the session.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NO_INPUT_BOX_SUMMARY,
  NO_INPUT_BOX_WORDS,
  OLD_SESSION_PROCESS_WORDS,
  OPEN_PANEL_REMEDY,
} from '@cluesmith/codev-sdk/hold-verdict';
import { SessionScreen } from '../../terminal/session-screen.js';
import type { PtySession } from '../../terminal/pty-session.js';
import { recognizeDialog } from '../servers/first-run-screens.js';
import {
  classifyAgentScreen,
  formatLivenessWarning,
  formatMachineManagerNoticeBody,
  formatOwnerNoticeBody,
  redrawnNoInputBoxWords,
} from '../servers/mailbox-wiring.js';
import { CLAUDE_PROFILE } from '../servers/gate-profiles.js';
import { lockedScreen, readRecognisedScreen, type ScreenSession } from '../servers/recognised-screen.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'dialogs', 'claude-account-dialog-trailing-line-168x103.txt');
const [COLS, ROWS] = [168, 103];
const TRAILING = 'Background update waiting while this panel is open';
const FOOTER = 'enter to confirm · esc to exit';
const RULE = '─'.repeat(60);

function sessionShowing(raw: string, cols = COLS, rows = ROWS): ScreenSession {
  const gateScreen = new SessionScreen(cols, rows);
  gateScreen.feed(raw);
  return { command: 'claude', launchArgs: [], cwd: '/srv/dialog-fixture', gateScreen } as unknown as ScreenSession;
}

async function viewport(session: ScreenSession): Promise<string[]> {
  const { term, rows } = await session.gateScreen!.read();
  const buf = term.buffer.active;
  return Array.from({ length: rows }, (_, i) => buf.getLine(buf.viewportY + i)?.translateToString(true) ?? '');
}

const classify = (session: ScreenSession) => classifyAgentScreen(session as unknown as PtySession, CLAUDE_PROFILE);

/** The account dialog as Claude Code draws it, for the shape tests. */
const DIALOG = [
  RULE,
  '  This session belongs to another account',
  '',
  '  Started as    dana@example.org',
  '  Logged in as  robin@example.com',
  '',
  '  ❯ Exit Claude Code',
  '    Change login',
  '    Copy to robin@example.com and continue',
  "    Continue, and don't ask again for dana@example.org → robin@example.com",
  '',
  `  ${FOOTER}`,
];
const recognise = (...below: string[]) => recognizeDialog('claude', [...DIALOG, ...below].join('\n'));

describe('Issue #2286 — the account dialog with a line under it', () => {
  it('the fixture is the incident\'s screen: the trailing line alone below the footer, after blank rows', async () => {
    const lines = await viewport(sessionShowing(fs.readFileSync(FIXTURE, 'utf8')));
    const at = (text: string) => lines.findIndex((l) => l.trim() === text);
    expect(lines.findIndex((l) => l.includes('1 monitor still running'))).toBeLessThan(at('This session belongs to another account'));
    expect(at('This session belongs to another account')).toBeGreaterThan(0);
    expect(at(TRAILING) - at(FOOTER)).toBe(16);
    expect(lines.slice(at(FOOTER) + 1).filter((l) => l.trim() !== '')).toEqual([`  ${TRAILING}`]);
  });

  it('is the account dialog to the gate, the served state and the key refusal, and the notice says what its keys do', async () => {
    const session = sessionShowing(fs.readFileSync(FIXTURE, 'utf8'));
    expect(await classify(session)).toEqual({ clean: false, reason: 'busy', detail: 'dialog:account' });
    expect(await readRecognisedScreen(session)).toBe('dialog:account');
    // `afx interrupt` reads this inside the write lock: not `clear`, so its Esc is refused.
    expect(lockedScreen(session)).toBe('dialog:account');
    const body = formatOwnerNoticeBody({
      workspacePath: '/ws/heron', toAgent: 'b-1', reason: 'busy', detail: 'dialog:account', ageMs: 240_000, heldCount: 1, streak: 40,
    });
    expect(body).toContain('it asks which account this session continues under; a person must choose');
    expect(body).toContain('Enter (which takes the preselected Exit) or Esc ends the session, so no key may be sent to it');
  });

  it('whatever Claude Code draws there: the line wrapped, or a status line left under the dialog', () => {
    expect(recognise('', `  ${TRAILING}`)).toBe('account');
    expect(recognise('  Background update waiting', '  while this panel is open')).toBe('account');
    expect(
      recognise('  project | builder/bugfix-42 | ctx 178k', '  ⏵⏵ bypass permissions on · 1 monitor', '✻ Baked for 19s · 1 monitor still running', '', `  ${TRAILING}`),
    ).toBe('account');
    // The most there may be; one more is not a dialog (below).
    expect(recognise(...Array.from({ length: 6 }, (_, i) => `  line ${i + 1}`))).toBe('account');
  });

  it('a dialog quoted in a reply is still not one: the composer, a panel or more transcript is below it', () => {
    expect(recognise('', RULE, '❯ ', RULE, '  status line')).toBeNull();
    expect(recognise('  and that is what it showed', RULE, ' Select model', ' ❯ 1. Default')).toBeNull();
    expect(recognise('', '❯ hello')).toBeNull();
    expect(recognise('', '⏺ That dialog was in another session.')).toBeNull();
    expect(recognise('  ⎿  (12 more lines)')).toBeNull();
    expect(recognise(...Array.from({ length: 7 }, (_, i) => `  line ${i + 1} of the reply`))).toBeNull();
  });

  it('a first-run question with the line under it is a dialog only a person answers, not an unread screen', () => {
    const trust = [
      RULE,
      ' Is this a project you created or one you trust?',
      ' ❯ 1. Yes, I trust this folder',
      '   2. No, exit',
      ' Enter to confirm · Esc to cancel',
      `  ${TRAILING}`,
    ];
    expect(recognizeDialog('claude', trust.join('\n'))).toBe('choice');
  });
});

describe('Issue #2286 — a screen Tower has not recognised: look first, and no key is called safe', () => {
  const held = { workspacePath: '/ws/heron', toAgent: 'b-1', reason: 'busy' as const, ageMs: 240_000, heldCount: 1, streak: 40 };
  const liveness = { workspacePath: '/ws/heron', toAgent: 'b-1', streak: 10, reason: 'busy' as const, noInputBox: true as const };
  const unread = ['no-composer-marker', 'no-region-end'] as const;

  const surfaces: Array<[string, string]> = [
    ['the words', NO_INPUT_BOX_WORDS],
    ['the words for an old session process', OLD_SESSION_PROCESS_WORDS],
    ['the words after a redraw was asked for', redrawnNoInputBoxWords(2)],
    ...unread.flatMap((detail): Array<[string, string]> => [
      [`the owner notice (${detail})`, formatOwnerNoticeBody({ ...held, detail, noInputBox: true })],
      [`the owner notice before the hold has lasted (${detail})`, formatOwnerNoticeBody({ ...held, detail })],
      [`the owner notice for an old session process (${detail})`, formatOwnerNoticeBody({ ...held, detail, noInputBox: true, predatesOutputFix: true })],
      [`the liveness warning (${detail})`, formatLivenessWarning({ ...liveness, detail }).body],
      [`the Machine Manager's senders (${detail})`, formatMachineManagerNoticeBody({ ...held, detail, noInputBox: true }, null)],
    ]),
  ];

  it.each(surfaces)('%s', (_name, text) => {
    expect(text).not.toMatch(/\besc(?:ape)?\b/i);
    expect(text).toContain(OPEN_PANEL_REMEDY);
    expect(text).toMatch(/[Ll]ook at (?:that|its) terminal before (?:pressing any key there|any key or interrupt): /);
  });

  it('the one-line summary says the same', () => {
    expect(NO_INPUT_BOX_SUMMARY).toBe('no input box found in its terminal for a while; look there before pressing any key');
  });

  it("an interrupt (an Esc) is named only after the look, for the app's normal input box", () => {
    for (const detail of [...unread, null]) {
      const body = formatOwnerNoticeBody({ ...held, detail });
      const interrupt = body.indexOf('afx interrupt b-1');
      const condition = body.search(/only if the app shows its normal input box/);
      expect(condition, String(detail)).toBeGreaterThan(body.indexOf('look at its terminal'));
      expect(interrupt, String(detail)).toBeGreaterThan(condition);
    }
  });
});
