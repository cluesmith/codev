/**
 * Spec 2402, the words: every exact string the spec gives about the account's coordinator, byte
 * for byte, and the one sentence every display prints, as `coordinatorSentence` composes it.
 */

import { describe, it, expect } from 'vitest';
import {
  ALLOW_CONFIRMATION,
  ALLOW_IS_A_PERSONS,
  COORDINATOR_NOT_CONNECTED,
  COORDINATOR_TURN_OFF,
  COORDINATOR_UNDO,
  DENY_NEEDS_TOWER,
  NO_COORDINATOR_YET_SUBJECT,
  NOTHING_CHANGED,
  SELF_SENTENCE,
  STILL_REFUSED_LINE,
  SWITCH_OFF_NOTE,
  coordinatorSentence,
  coordinatorTimeText,
  maySentence,
  namedSubject,
  towerCannotSayLine,
  unreadableSubject,
} from '../peer/coordinator-words.js';

const T = Date.UTC(2026, 11, 16, 9, 30, 0, 0);
const TIME = '2026-12-16 09:30 UTC';
const BUNDLE_MAY = 'may message every architect here and read this Tower';
const NOTHING_MAY = 'may not message or read this Tower';

describe('the exact words (Spec 2402)', () => {
  it('the commands, the switch note, the still-refused line, the confirmation and the refusals', () => {
    expect(COORDINATOR_TURN_OFF).toBe('To turn it off for this machine: afx peer coordinator deny');
    expect(COORDINATOR_UNDO).toBe('A person at this machine turns it back on with: afx peer coordinator allow');
    expect(SWITCH_OFF_NOTE).toBe(
      'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this',
    );
    expect(STILL_REFUSED_LINE).toBe(
      "Remote messaging is off on this Tower, so the account's coordinator is still refused. A person turns it on with: afx peer on --a-human-explicitly-approved-this",
    );
    expect(ALLOW_CONFIRMATION).toBe(
      "Turn the account's coordinator back on here? It may then message every architect and the Machine Manager here and read this Tower, your answers on the Attention page and each harness's quota shares included. [y/N]",
    );
    expect(NOTHING_CHANGED).toBe('Nothing was changed.');
    expect(ALLOW_IS_A_PERSONS).toBe(
      "Turning the account's coordinator back on is a person's decision. A person runs it at a terminal: afx peer coordinator allow (off a terminal, with --a-human-explicitly-approved-this)",
    );
    expect(COORDINATOR_NOT_CONNECTED).toBe("This Tower is not connected to Codev Cloud: there is no account's coordinator to change here.");
    expect(DENY_NEEDS_TOWER).toBe(
      'Tower is not running here, so the no could not be recorded. Start Tower, then connect again with --deny-coordinator.',
    );
  });

  it('the subjects, at connect and in the displays', () => {
    expect(SELF_SENTENCE).toBe("This Tower is your account's coordinator.");
    expect(namedSubject('alpha', 'connect')).toBe("The account's coordinator (alpha)");
    expect(namedSubject('alpha', 'display')).toBe("The account's coordinator (now alpha)");
    expect(NO_COORDINATOR_YET_SUBJECT).toBe('Your account has no coordinator yet. One named later');
    expect(unreadableSubject('the cloud answered 503')).toBe(
      'Could not learn whether your account has a coordinator (the cloud answered 503). Whichever Tower it names',
    );
  });

  it("connect's line when the running Tower cannot say, for each reason", () => {
    const tail = 'Once it can, see: afx peer coordinator. To turn it off for this machine: afx peer coordinator deny';
    expect(towerCannotSayLine('not-running')).toBe(
      `Tower here cannot say yet what the account's coordinator may do here (it is not running). ${tail}`,
    );
    expect(towerCannotSayLine('older')).toBe(
      `Tower here cannot say yet what the account's coordinator may do here (it is older than this command: restart it). ${tail}`,
    );
    expect(towerCannotSayLine('not-taken-up')).toBe(
      `Tower here cannot say yet what the account's coordinator may do here (it has not taken up the new registration). ${tail}`,
    );
  });

  it('the may sentences the spec names', () => {
    expect(maySentence({ message: 'every architect here', read: true, readDecisions: true })).toBe(BUNDLE_MAY);
    expect(maySentence({ message: null, read: true, readDecisions: false })).toBe('may read this Tower; may not message it or read decisions');
    expect(maySentence({ message: null, read: false, readDecisions: false })).toBe(NOTHING_MAY);
  });
});

describe('coordinatorTimeText: a time as a person reads it', () => {
  it('says the date and the minute in UTC, dropping seconds and milliseconds', () => {
    expect(coordinatorTimeText(Date.UTC(2026, 11, 16, 18, 30, 0, 0))).toBe('2026-12-16 18:30 UTC');
    expect(coordinatorTimeText(Date.UTC(2026, 11, 16, 18, 30, 59, 999))).toBe('2026-12-16 18:30 UTC');
    expect(coordinatorTimeText(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02 03:04 UTC');
  });
});

describe('coordinatorSentence: the one line every display prints', () => {
  const base = { maySentence: BUNDLE_MAY, since: null, remoteMessaging: 'on' as const };

  it("connect's three examples, byte for byte", () => {
    expect(coordinatorSentence({ ...base, subject: namedSubject('alpha', 'connect'), why: 'connecting', includeConnectingWhy: false })).toBe(
      "The account's coordinator (alpha) may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny",
    );
    expect(coordinatorSentence({ ...base, subject: NO_COORDINATOR_YET_SUBJECT, why: 'connecting', includeConnectingWhy: false })).toBe(
      'Your account has no coordinator yet. One named later may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny',
    );
    expect(
      coordinatorSentence({
        subject: namedSubject('alpha', 'connect'),
        maySentence: NOTHING_MAY,
        why: 'denied',
        since: T,
        remoteMessaging: 'off',
        includeConnectingWhy: false,
      }),
    ).toBe(
      `The account's coordinator (alpha) may not message or read this Tower: turned off at this machine on ${TIME}. ` +
        'A person at this machine turns it back on with: afx peer coordinator allow. ' +
        'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this',
    );
  });

  it("the display after an upgrade says why: by connecting to Codev Cloud", () => {
    expect(coordinatorSentence({ ...base, subject: namedSubject('alpha', 'display'), why: 'connecting', includeConnectingWhy: true })).toBe(
      "The account's coordinator (now alpha) may message every architect here and read this Tower: by connecting to Codev Cloud. To turn it off for this machine: afx peer coordinator deny",
    );
  });

  it('as set at this machine, with its time; at connect that why stays', () => {
    for (const includeConnectingWhy of [true, false]) {
      expect(
        coordinatorSentence({
          subject: namedSubject('alpha', 'display'),
          maySentence: 'may read this Tower; may not message it or read decisions',
          why: 'this-machine',
          since: T,
          remoteMessaging: 'on',
          includeConnectingWhy,
        }),
      ).toBe(
        `The account's coordinator (now alpha) may read this Tower; may not message it or read decisions: as set at this machine on ${TIME}. To turn it off for this machine: afx peer coordinator deny`,
      );
    }
  });

  it('the switch note follows the turn-off command when the switch reads off', () => {
    expect(coordinatorSentence({ ...base, subject: NO_COORDINATOR_YET_SUBJECT, why: 'connecting', remoteMessaging: 'off', includeConnectingWhy: true })).toBe(
      'Your account has no coordinator yet. One named later may message every architect here and read this Tower: by connecting to Codev Cloud. ' +
        'To turn it off for this machine: afx peer coordinator deny. ' +
        'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this',
    );
  });

  it('an unreadable listing at connect', () => {
    expect(coordinatorSentence({ ...base, subject: unreadableSubject('timed out'), why: 'connecting', includeConnectingWhy: false })).toBe(
      'Could not learn whether your account has a coordinator (timed out). Whichever Tower it names may message every architect here and read this Tower. To turn it off for this machine: afx peer coordinator deny',
    );
  });
});
