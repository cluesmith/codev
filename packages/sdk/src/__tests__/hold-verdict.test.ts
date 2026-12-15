/**
 * Issue #1482 — the hold-verdict formatter and the "will this clear by itself?" predicate.
 *
 * These two pure functions are the diagnostic core of this slice. `formatVerdict` renders the
 * `afx inbox` compound cell, the `afx send` held line, the cron held log and the escalation
 * logs; `isUnverifiableVerdict` decides whether an operator is TOLD their mail is permanently
 * stuck. A regression in either silently un-does the point of the whole issue — the surfaces
 * would go back to saying `busy` for two situations with opposite remedies, and nobody would
 * notice, because everything would still "work".
 *
 * Deliberately exhaustive over the value set rather than sampling it: the set is tiny and
 * closed, and the cost of a missed case is an operator acting on the wrong diagnosis.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  DIALOGS,
  dialogGateDetail,
  dialogOfDetail,
  FIRST_RUN_SCREENS,
  firstRunGateDetail,
  firstRunScreenOfDetail,
  firstRunScreenWords,
  firstRunWords,
  formatVerdict,
  heldForAgentWords,
  HELD_FOR_RELEASE,
  isFirstRunScreen,
  isUnverifiableVerdict,
  isRecognisedScreen,
  isUnverifiedScreen,
  NO_INPUT_BOX,
  NO_INPUT_BOX_WORDS,
  noSessionHold,
  OLD_SESSION_PROCESS,
  OLD_SESSION_PROCESS_WORDS,
  recognisedScreenChoices,
  recognisedScreenKeys,
  recognisedScreenWords,
  REDRAW_REMEDY,
  type FirstRunScreen,
} from '../hold-verdict.js';

describe('formatVerdict (Issue #1482)', () => {
  it('joins reason and detail as a sub-code when a detail is present', () => {
    expect(formatVerdict('busy', 'user-text')).toBe('busy:user-text');
    expect(formatVerdict('busy', 'no-region-end')).toBe('busy:no-region-end');
    expect(formatVerdict('busy', 'no-composer-marker')).toBe('busy:no-composer-marker');
  });

  it('renders the bare reason when there is no detail', () => {
    // Every non-gate hold. The sub-code must not appear as a dangling colon.
    expect(formatVerdict('no-live-pty', null)).toBe('no-live-pty');
    expect(formatVerdict('no-profile', null)).toBe('no-profile');
    expect(formatVerdict('busy', null)).toBe('busy');
    expect(formatVerdict('busy', undefined)).toBe('busy');
  });

  it('falls back when the reason is missing — default and the CLI override', () => {
    // `afx inbox` renders a reason-less row as `held`; `afx send` calls it `pending`, because
    // at the moment of the response the row's verdict may not have been written yet. Both
    // spellings are load-bearing user-facing text.
    expect(formatVerdict(null, null)).toBe('held');
    expect(formatVerdict(undefined, undefined)).toBe('held');
    expect(formatVerdict(null, null, 'pending')).toBe('pending');
    expect(formatVerdict(undefined, undefined, 'pending')).toBe('pending');
  });

  it('still shows a detail that arrived without a reason', () => {
    // Not expected in practice (the delivery pass writes the pair together), but silently
    // dropping the more specific half would be the wrong way to handle a surprise.
    expect(formatVerdict(null, 'user-text')).toBe('held:user-text');
    expect(formatVerdict(null, 'no-region-end', 'pending')).toBe('pending:no-region-end');
  });

  it('treats an empty-string detail as absent', () => {
    expect(formatVerdict('busy', '')).toBe('busy');
  });
});

describe('heldForAgentWords (Spec 2209)', () => {
  it('says an agent with no session is not running, and words every other hold as the inbox does', () => {
    expect(heldForAgentWords('web', 'no-live-pty', null)).toBe('web is not running');
    expect(heldForAgentWords('web', 'busy', 'user-text')).toBe('busy:user-text');
    expect(heldForAgentWords('web', 'busy', 'sign-in')).toBe('waiting for you to sign in');
    expect(heldForAgentWords('web', null, null)).toBe('held');
  });
});

describe('isUnverifiableVerdict (Issue #1482)', () => {
  it('is TRUE for the defect class — the gate could not verify the composer', () => {
    // These never clear on their own. An operator must be told.
    expect(isUnverifiableVerdict('no-profile', null)).toBe(true);
    expect(isUnverifiableVerdict('busy', 'no-region-end')).toBe(true);
    expect(isUnverifiableVerdict('busy', 'no-composer-marker')).toBe(true);
  });

  it('is FALSE for a human at the line', () => {
    // The safe, intended hold: it clears when they finish typing. Warning about this one
    // would train operators to ignore the warning that matters.
    expect(isUnverifiableVerdict('busy', 'user-text')).toBe(false);
  });

  it('is FALSE for a hold with no session and for an unset verdict', () => {
    expect(isUnverifiableVerdict('no-live-pty', null)).toBe(false);
    expect(isUnverifiableVerdict('busy', null)).toBe(false);
    expect(isUnverifiableVerdict(null, null)).toBe(false);
    expect(isUnverifiableVerdict(undefined, undefined)).toBe(false);
  });

  it('keys off the detail regardless of the reason it arrives with', () => {
    // The reason is `busy` for every gate hold, so the detail is the whole signal.
    expect(isUnverifiableVerdict('busy', 'no-region-end')).toBe(true);
    expect(isUnverifiableVerdict('busy', 'user-text')).toBe(false);
  });
});

describe('isUnverifiedScreen and its remedy (Issue #2164)', () => {
  it('is the part of the unverifiable class a redraw of the screen can change', () => {
    expect(isUnverifiedScreen('no-region-end')).toBe(true);
    expect(isUnverifiedScreen('no-composer-marker')).toBe(true);
    // An unrecognized app is unverifiable too, but no redraw changes which app it is.
    expect(isUnverifiableVerdict('no-profile', null)).toBe(true);
    expect(isUnverifiedScreen(null)).toBe(false);
    for (const detail of ['user-text', 'recent-input', 'composer-redraw', 'sign-in', undefined]) {
      expect(isUnverifiedScreen(detail)).toBe(false);
    }
  });

  it('names the remedy a person can take: open the terminal once', () => {
    expect(REDRAW_REMEDY).toMatch(/^open the agent's terminal once/);
  });
});

describe('held for release (Spec 1967)', () => {
  it('renders by its own name, never as a bare `held`', () => {
    expect(HELD_FOR_RELEASE).toBe('held-for-release');
    expect(formatVerdict(HELD_FOR_RELEASE, null)).toBe('held-for-release');
    expect(formatVerdict(HELD_FOR_RELEASE, null, 'pending')).toBe('held-for-release');
  });

  it('is not an unverifiable verdict: a human holds it, the classifier did not fail', () => {
    expect(isUnverifiableVerdict(HELD_FOR_RELEASE, null)).toBe(false);
  });
});

describe('Spec 2104 F1 — first-run screens: their gate details, words and verdict class', () => {
  const DETAILS: Record<FirstRunScreen, string> = {
    'folder-trust': 'first-run:folder-trust',
    onboarding: 'first-run:onboarding',
    'bypass-permissions-warning': 'first-run:bypass-permissions-warning',
    'sign-in': 'sign-in',
  };

  it('each screen has one gate detail, and each detail reads back as its screen', () => {
    expect([...FIRST_RUN_SCREENS]).toEqual(Object.keys(DETAILS));
    for (const screen of FIRST_RUN_SCREENS) {
      expect(firstRunGateDetail(screen)).toBe(DETAILS[screen]);
      expect(firstRunScreenOfDetail(DETAILS[screen])).toBe(screen);
      expect(isFirstRunScreen(screen)).toBe(true);
    }
  });

  it('no other detail, and no value, names a screen', () => {
    for (const other of ['user-text', 'no-region-end', 'no-composer-marker', 'recent-input', 'composer-redraw', 'folder-trust', 'first-run:', '', null, undefined]) {
      expect(firstRunScreenOfDetail(other)).toBeNull();
      expect(firstRunWords(other)).toBeNull();
    }
    for (const notAScreen of ['first-run:folder-trust', 'trust', '', null, undefined, 1]) {
      expect(isFirstRunScreen(notAScreen)).toBe(false);
    }
  });

  it('the words: waiting for your answer in its terminal, with what the harness asks; sign-in by itself', () => {
    expect(firstRunScreenWords('folder-trust')).toBe('waiting for your answer in its terminal: Claude Code asks whether to trust this folder');
    expect(firstRunScreenWords('onboarding')).toBe("waiting for your answer in its terminal: Claude Code's first-run setup asks you to choose its theme");
    expect(firstRunScreenWords('bypass-permissions-warning')).toBe('waiting for your answer in its terminal: Claude Code asks you to accept its bypass-permissions warning');
    expect(firstRunScreenWords('sign-in')).toBe('waiting for you to sign in');
  });

  it('formatVerdict renders each first-run detail as its words, whatever the reason or fallback', () => {
    for (const screen of FIRST_RUN_SCREENS) {
      expect(formatVerdict('busy', DETAILS[screen])).toBe(firstRunScreenWords(screen));
      expect(formatVerdict(null, DETAILS[screen], 'pending')).toBe(firstRunScreenWords(screen));
    }
  });

  it('isUnverifiableVerdict is false for each: a first-run screen clears once a person answers it', () => {
    for (const screen of FIRST_RUN_SCREENS) expect(isUnverifiableVerdict('busy', DETAILS[screen])).toBe(false);
  });
});

describe('Issue #2146 — dialogs: their gate details, words and verdict class', () => {
  it('each dialog has its own detail, read back to the dialog, and nothing else reads as one', () => {
    expect(DIALOGS.map((d) => dialogGateDetail(d))).toEqual(['dialog:account', 'dialog']);
    for (const dialog of DIALOGS) expect(dialogOfDetail(dialogGateDetail(dialog))).toBe(dialog);
    for (const other of ['user-text', 'no-composer-marker', 'first-run:folder-trust', 'sign-in', 'dialog:unknown', null, undefined]) {
      expect(dialogOfDetail(other)).toBeNull();
    }
  });

  it('a dialog and a first-run screen are both screens only a person answers; a person typing is not', () => {
    expect(isRecognisedScreen('dialog:account')).toBe(true);
    expect(isRecognisedScreen('dialog')).toBe(true);
    expect(isRecognisedScreen('first-run:folder-trust')).toBe(true);
    expect(isRecognisedScreen('user-text')).toBe(false);
    expect(isRecognisedScreen(null)).toBe(false);
  });

  it('words each: what the dialog asks, and that a person chooses in its terminal', () => {
    for (const dialog of DIALOGS) {
      const words = recognisedScreenWords(dialogGateDetail(dialog))!;
      expect(words).toMatch(/^waiting at a Claude Code dialog/);
      expect(words).toMatch(/a person must choose in its terminal$/);
      expect(formatVerdict('busy', dialogGateDetail(dialog))).toBe(`busy:dialog (${words})`);
      expect(isUnverifiableVerdict('busy', dialogGateDetail(dialog))).toBe(false);
    }
    expect(recognisedScreenWords('user-text')).toBeNull();
  });

  it('says what a key would do at each, and suggests none', () => {
    expect(recognisedScreenKeys('dialog:account')).toContain('Enter (which takes the preselected Exit) or Esc ends the session');
    expect(recognisedScreenKeys('dialog')).toContain('Enter takes whichever choice is selected and Esc exits or cancels the dialog');
    for (const detail of ['dialog:account', 'dialog', 'first-run:folder-trust', 'sign-in']) {
      expect(recognisedScreenKeys(detail)).not.toMatch(/afx|--force/);
    }
  });
});

describe('noSessionHold (Issue #2189): one wording for a no-live-pty hold, for the notice and afx status', () => {
  it('a stopped builder is held by design until resumed, with its resume command', () => {
    expect(noSessionHold({ kind: 'builder', listed: false, resume: 'afx spawn 9 --resume' })).toEqual({
      stuck: false,
      state: 'held until it is resumed: it has no running session',
      remedy: "To deliver them: 'afx spawn 9 --resume'",
    });
  });

  it('a builder whose listed session is not running is stuck, with the same command', () => {
    const hold = noSessionHold({ kind: 'builder', listed: true, resume: 'afx spawn 9 --resume' });
    expect(hold.stuck).toBe(true);
    expect(hold.state).toContain('ended without being stopped');
    expect(hold.remedy).toBe("Remedy: 'afx spawn 9 --resume' starts it again and the held messages deliver");
  });

  it('a recipient that is not a builder has no resume command, only afx inbox', () => {
    for (const kind of ['shell', 'other'] as const) {
      const hold = noSessionHold({ kind, listed: kind === 'shell', resume: null });
      expect(hold).toEqual({
        stuck: false,
        state: 'held: it has no running session, so nothing delivers them until it runs again',
        remedy: "'afx inbox' lists them, to read or dismiss",
      });
    }
  });

  it('names no interrupt in any case: there is no session to interrupt', () => {
    const all = [
      noSessionHold({ kind: 'builder', listed: false, resume: 'afx spawn 9 --resume' }),
      noSessionHold({ kind: 'builder', listed: true, resume: 'afx spawn 9 --resume' }),
      noSessionHold({ kind: 'shell', listed: true, resume: null }),
    ];
    for (const hold of all) expect(`${hold.state} ${hold.remedy}`).not.toContain('afx interrupt');
  });

  it('refuses a builder with no resume command rather than word it without one', () => {
    expect(() => noSessionHold({ kind: 'builder', listed: false, resume: null })).toThrow(/carry no resume command/);
  });
});

// The Stuck item (Spec 2294) shows what Tower found and what to do as two fields; every other surface
// prints the one text. These are those texts as they were before they were split.
describe('texts in two parts', () => {
  const PANEL =
    'if a panel or dialog is open in the app, read what it asks and answer or close it as it says (on some, one key ends the ' +
    'session, so Tower sends none), and delivery resumes by itself';

  it('no input box: what Tower found, then what to do', () => {
    expect(NO_INPUT_BOX_WORDS).toBe(
      'Tower has found no input box in its terminal for a while. Look at that terminal before pressing any key there: ' +
        `${PANEL}; if the app shows its normal input box, Tower is not reading it, most likely because its look has changed: ` +
        "open the agent's terminal once (in the Tower dashboard or VS Code) so it redraws its screen; in the dashboard, Refresh " +
        "in the terminal's toolbar asks it to redraw again",
    );
    expect(NO_INPUT_BOX_WORDS).toBe(`${NO_INPUT_BOX.found}. ${NO_INPUT_BOX.action}`);
    expect(NO_INPUT_BOX.action).toMatch(/^Look at that terminal before pressing any key there: /);
  });

  it('an old session process: the same', () => {
    expect(OLD_SESSION_PROCESS_WORDS).toBe(
      "Tower has found no input box in its terminal for a while. Its session process started before Tower's fix for lost output " +
        '(Issue #2234) and can cut a large draw short on its way to Tower, so Tower rebuilds its copy of the screen from that ' +
        "process's own record of the output whenever the app has drawn, instead of asking for a redraw. Look at that terminal " +
        `before pressing any key there: ${PANEL}; if the app shows its normal input box, restart that agent on a new session ` +
        'process: stop its terminal and start the agent again (relaunching the app inside the same terminal keeps the old process)',
    );
    expect(OLD_SESSION_PROCESS_WORDS).toBe(`${OLD_SESSION_PROCESS.found}. ${OLD_SESSION_PROCESS.action}`);
    expect(OLD_SESSION_PROCESS.action).toMatch(/^Look at that terminal before pressing any key there: /);
  });

  it.each([
    [
      dialogGateDetail('account'),
      "Its choices: Exit Claude Code (preselected) ends the session; Change login signs this machine in again; Copy to the new " +
        "account and continue, and Continue and don't ask again, keep the session going under the account now logged in. Enter " +
        '(which takes the preselected Exit) or Esc ends the session',
      ", so no key may be sent to it: which account the session runs under is the person's choice.",
    ],
    [
      dialogGateDetail('choice'),
      'Enter takes whichever choice is selected and Esc exits or cancels the dialog',
      ", so no key may be sent to it: the choice is the person's.",
    ],
    ...FIRST_RUN_SCREENS.map((screen) => [
      firstRunGateDetail(screen),
      'Enter would answer it with whatever is selected and Esc would cancel or exit it',
      ', so no key may be sent to it: only a person answers it.',
    ]),
  ])('a recognised screen (%s): what its choices do, then why no agent may answer', (detail, choices, rest) => {
    expect(recognisedScreenChoices(detail)).toBe(choices);
    expect(recognisedScreenKeys(detail)).toBe(`${choices}${rest}`);
  });

  it.each(['user-text', 'no-region-end', null, undefined])('no choices for a detail that names no such screen (%s)', (detail) => {
    expect(recognisedScreenChoices(detail)).toBeNull();
    expect(recognisedScreenKeys(detail)).toBeNull();
  });
});
