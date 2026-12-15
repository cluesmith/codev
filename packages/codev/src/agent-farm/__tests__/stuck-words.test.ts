/**
 * Spec 2294 (SC5): what a Stuck item says. `why` and `action` come from the words the owner notice
 * prints, so the two never tell a person different things about one terminal; they name no key as
 * safe on a screen Tower has not recognised (Issue #2286), and they do not change while the cause
 * holds, so a page's copy of the list changes only when the list does.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/index.js', async () => (await import('./helpers/stuck-fakes.js')).dbModule());
vi.mock('../servers/agent-state/liveness.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).livenessModule(importActual));
vi.mock('../servers/tower-terminals.js', async (importActual) =>
  (await import('./helpers/stuck-fakes.js')).terminalsModule(importActual));

import {
  DIALOGS,
  dialogGateDetail,
  FIRST_RUN_SCREENS,
  firstRunGateDetail,
  OPEN_PANEL_REMEDY,
  recognisedScreenWords,
} from '@cluesmith/codev-sdk/hold-verdict';
import type { StuckTerminal } from '@cluesmith/codev-types';
import type { MailboxGateDetail, MailboxReason } from '../db/types.js';
import { SCREENS, START, StuckStage } from './helpers/stuck-stage.js';

const LONG_AGO = START - 4 * 60_000;
const B = 'builder-bugfix-7';

let stage: StuckStage;
let ws: string;

beforeEach(() => {
  stage = new StuckStage();
  ws = stage.workspace('heron');
  stage.absentArchitect(ws, 'main');
});

afterEach(() => stage.close());

/** What it tells a person to do may not read as "this key is safe". */
function expectNoKeyNamed({ action }: StuckTerminal): void {
  expect(action).not.toMatch(/\b(?:esc(?:ape)?|enter|return|ctrl)\b/i);
}

/** Whole sentences, with nothing left over from being cut out of a notice. */
function expectSentences({ cause, why, action }: StuckTerminal): void {
  for (const text of [why, action]) {
    expect(text).toMatch(/^[^a-z\s]/);
    expect(text).not.toMatch(/\s{2}|\.\.|[:;,]$|\s$|undefined|null/);
  }
  if (cause !== 'asks') expect(why).toMatch(/\.$/);
  expect(action).toMatch(/\.$/);
}

describe('a screen Tower recognises', () => {
  it('says what it asks, what its choices do, and what Enter and Esc would do', async () => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.accountDialog });
    const item = (await stage.item(ws, B))!;
    expectSentences(item);
    expect(item.why).toBe(
      'Waiting at a Claude Code dialog: it asks which account this session continues under; a person must choose in its terminal.',
    );
    expect(item.action).toBe(
      'Answer it in its terminal. Its choices: Exit Claude Code (preselected) ends the session; Change login signs this ' +
        'machine in again; Copy to the new account and continue, and Continue and don\'t ask again, keep the session going under ' +
        'the account now logged in. Enter (which takes the preselected Exit) or Esc ends the session.',
    );
  });

  it('a first-run screen: the same, for what it is', async () => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.folderTrust });
    const item = (await stage.item(ws, B))!;
    expectSentences(item);
    expect(item.action).toBe(
      'Answer it in its terminal. Enter would answer it with whatever is selected and Esc would cancel or exit it.',
    );
  });
});

describe('any other cause names no key', () => {
  it('no input box: look first, and what to do for each thing it may be', async () => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.picker });
    stage.hold(ws, B);
    await stage.pass(10);
    stage.at(4 * 60_000);
    await stage.pass();
    const item = (await stage.item(ws, B))!;
    expect(item.cause).toBe('no-input-box');
    expectSentences(item);
    expectNoKeyNamed(item);
    expect(item.action).toMatch(/^Look at that terminal before pressing any key there: /);
    expect(item.action).toContain(OPEN_PANEL_REMEDY);
    expect(`${item.why} ${item.action}`).not.toContain('afx interrupt');
    // The notice about it prints the same two, in the same order.
    expect(stage.noticeAbout(ws, B)).toContain(`${item.why} ${item.action}`);
  });

  it.each([
    [{ kind: 'permission', tool: 'Bash', summary: 'rm -rf dist' }, 'At a permission prompt: Bash rm -rf dist'],
    [{ kind: 'question' }, 'Asking a question'],
    [undefined, 'Needs input'],
  ] as const)('an ask (%j): what was reported, and to read it first', async (needsInput, why) => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.picker });
    stage.report(ws, B, { event: 'needs-input', ...(needsInput ? { needsInput: { ...needsInput } } : {}) });
    const item = (await stage.item(ws, B))!;
    expectSentences(item);
    expectNoKeyNamed(item);
    expect(item.why).toBe(why);
    expect(item.action).toBe(
      "Read the prompt in its terminal and answer it there. Tower has only the agent's report of it, so it cannot say what a key does there.",
    );
  });
});

describe('messages held: the notice\'s own words', () => {
  const HELD: Array<[MailboxReason, MailboxGateDetail | null]> = [
    ['busy', 'user-text'],
    ['busy', 'recent-input'],
    ['busy', 'composer-redraw'],
    ['busy', 'no-composer-marker'],
    ['busy', 'no-region-end'],
    ['busy', null],
    ['no-profile', null],
    ['no-live-pty', null],
  ];

  it.each(HELD)('%s:%s', async (reason, detail) => {
    if (reason === 'no-live-pty') {
      stage.builderOnDisk(ws, 'bugfix-7');
      stage.entry(ws).builders.set(B, 'gone');
    } else {
      await stage.builder(ws, 'bugfix-7', { screen: SCREENS.draft });
    }
    stage.hold(ws, B, { at: LONG_AGO, reason, detail });
    const item = (await stage.item(ws, B))!;
    expect(item.cause).toBe('messages-held');
    expectSentences(item);
    expectNoKeyNamed(item);
    const notice = stage.notify(ws, B)!;
    expect(notice).toContain('STUCK');
    const why = item.why.replace(/^Its messages are held\. /, '').replace(/\.$/, '');
    expect(notice).toContain(why);
    expect(notice.toLowerCase()).toContain(item.action.toLowerCase());
    expect(notice.indexOf(why)).toBeLessThan(notice.toLowerCase().indexOf(item.action.toLowerCase()));
    // An interrupt is an Esc: named only after the look, for a screen seen to be the normal input box.
    if (item.action.includes('afx interrupt')) {
      expect(item.action.indexOf('afx interrupt')).toBeGreaterThan(item.action.search(/only if the app shows its normal input box/));
    }
  });

  // An exited terminal, whose last screen was one of these: the held rows still carry its detail.
  it.each([...FIRST_RUN_SCREENS.map(firstRunGateDetail), ...DIALOGS.map(dialogGateDetail)])('busy:%s', async (detail) => {
    await stage.builder(ws, 'bugfix-7', { screen: SCREENS.emptyBox });
    stage.hold(ws, B, { at: LONG_AGO, reason: 'busy', detail });
    const item = (await stage.item(ws, B))!;
    expect(item.cause).toBe('messages-held');
    expectSentences(item);
    expect(item.why).toContain(recognisedScreenWords(detail)!);
    expect(item.action).toMatch(/^Answer it in its terminal\. .*Enter .*Esc /);
  });

  it('an architect whose screen Tower cannot verify: to open its terminal, and no interrupt', async () => {
    await stage.architect(ws, 'review', { screen: SCREENS.picker });
    stage.hold(ws, 'review', { at: LONG_AGO, reason: 'busy', detail: 'no-region-end' });
    const item = (await stage.item(ws, 'review'))!;
    expectSentences(item);
    expectNoKeyNamed(item);
    expect(item.action).not.toContain('afx interrupt');
    expect(stage.notify(ws, 'review')!.toLowerCase()).toContain(item.action.toLowerCase());
  });

  it('a shell: what holds them, and no remedy meant for an agent', async () => {
    await stage.shell(ws, 'shell-1');
    stage.hold(ws, 'shell-1', { at: LONG_AGO, reason: 'no-profile' });
    const item = (await stage.item(ws, 'shell-1'))!;
    expectSentences(item);
    expectNoKeyNamed(item);
    expect(item.action).toBe("'afx inbox' lists them, to read or dismiss.");
  });
});

it('the words say no age and no count: time passing and more messages change neither', async () => {
  await stage.builder(ws, 'bugfix-7', { screen: SCREENS.draft });
  await stage.builder(ws, 'bugfix-8', { screen: SCREENS.accountDialog });
  stage.hold(ws, B, { at: LONG_AGO, reason: 'busy', detail: 'user-text' });
  const before = await stage.items(ws);
  stage.at(60 * 60_000);
  expect(await stage.items(ws)).toEqual(before);
  stage.hold(ws, B, { reason: 'busy', detail: 'user-text' });
  stage.hold(ws, 'builder-bugfix-8', { reason: 'busy', detail: 'dialog:account' });
  expect((await stage.items(ws)).map((item) => ({ ...item, heldMessages: 0 }))).toEqual(before.map((item) => ({ ...item, heldMessages: 0 })));
  expect((await stage.items(ws)).map(({ heldMessages }) => heldMessages)).toEqual([2, 1]);
});
