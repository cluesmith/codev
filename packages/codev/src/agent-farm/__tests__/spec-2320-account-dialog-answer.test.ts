/**
 * Spec 2320 (R3, R5–R7, R9): one answer to the account dialog, key by key.
 *
 * The program is made up (`helpers/account-dialog-terminal.ts`) and the clock is the test's, so every
 * change of the world falls exactly between two of Tower's steps. What must hold in every case: no Enter
 * unless the mark was just read on "Continue, and don't ask again", and no key after anything unexpected.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerAccountDialog, HOLD_MS, INPUT_QUIET_MS, WATCH_MS, type Answer, type AnswerProgress } from '../servers/account-dialog/answer.js';
import { accountDialogRecordPath } from '../servers/account-dialog/record.js';
import { isSubmissionInFlight, submitToSession, trySubmitToSession } from '../servers/session-submit.js';
import { DOWN, ENTER, FakeClock, FakeTerminal, LOGGED_IN_AS, STARTED_AS, type FakeTerminalOptions } from './helpers/account-dialog-terminal.js';

let logDir: string;
let clock: FakeClock;
let stopping: boolean;
let warnings: string[];

beforeEach(() => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2320-answer-'));
  clock = new FakeClock();
  stopping = false;
  warnings = [];
});
afterEach(() => fs.rmSync(logDir, { recursive: true, force: true }));

async function terminal(options: FakeTerminalOptions = {}): Promise<FakeTerminal> {
  const made = new FakeTerminal(clock, options);
  await clock.sleep(0);
  return made;
}

const answer = (on: FakeTerminal, progress: AnswerProgress | null = null, accounts: string[] = [LOGGED_IN_AS]): Promise<Answer> =>
  answerAccountDialog(on.terminal, accounts, progress, {
    logDir, clock, after: (ms, fn) => clock.after(ms, fn), stopping: () => stopping, warn: (text) => warnings.push(text),
  });
const record = (on: FakeTerminal): string => fs.readFileSync(accountDialogRecordPath(logDir, on.id), 'utf8');
const FOUR = [DOWN, DOWN, DOWN, ENTER];

describe('Spec 2320 — the answer', () => {
  it('sends three Downs and Enter, sees the input box, and records it all', async () => {
    const on = await terminal();
    expect(await answer(on)).toMatchObject({ kind: 'attempt', outcome: 'closed', byOthers: false, widened: false });
    expect(on.keys).toEqual(FOUR);
    expect(on.sizesSet).toEqual([]);
    await clock.sleep(WATCH_MS);
    const text = record(on);
    for (const part of [
      'main (demo)', 'term-1', '120x40', STARTED_AS, LOGGED_IN_AS, 'The screen before the first key',
      'Down, with the mark on "Exit Claude Code"', 'Enter, with the mark on "Continue, and don\'t ask again"',
      'closed', "The terminal's own log (term-1.log, in this folder) stands at byte 4096", 'the part before is in term-1.log.1', 'The screen 30 s after the Enter',
    ]) expect(text).toContain(part);
    expect(warnings).toEqual([]);
  });

  it('matches a listed account without letter case, and only that', async () => {
    const on = await terminal();
    expect(await answer(on, null, ['Robin@Example.com'])).toMatchObject({ outcome: 'closed' });
  });

  it('does not match a listed account with spaces around it, wide or narrow', async () => {
    for (const cols of [120, 47]) {
      const on = await terminal({ cols });
      expect(await answer(on, null, [` ${LOGGED_IN_AS} `])).toMatchObject({ kind: 'leave', reason: 'not-listed', widened: false });
      expect(on.keys).toEqual([]);
      expect(on.sizesSet).toEqual([]);
    }
  });

  it('holds the lock through the keys and lets it go after the Enter', async () => {
    const on = await terminal({ afterEnter: 'dialog' });
    const held: boolean[] = [];
    let delivered: Promise<boolean> | null = null;
    on.onKey = (_key, nth) => {
      held.push(isSubmissionInFlight(on.id));
      if (nth === 2) delivered = trySubmitToSession(on.id, () => { throw new Error('a delivery wrote into the dialog'); });
      if (nth === 4) clock.after(1_000, () => held.push(isSubmissionInFlight(on.id)));
    };
    expect(await answer(on)).toMatchObject({ outcome: 'still-there' });
    expect(held).toEqual([true, true, true, true, false]);
    expect(await delivered!).toBe(false);
  });

  it('a screen that cannot be read for the record any more is said there, and rejects nothing', async () => {
    const on = await terminal();
    expect(await answer(on)).toMatchObject({ outcome: 'closed' });
    const read = on.gateScreen.read.bind(on.gateScreen);
    on.gateScreen.read = () => Promise.reject(new Error('disposed'));
    clock.terminals.length = 0;
    await clock.sleep(WATCH_MS);
    on.gateScreen.read = read;
    await new Promise((resolve) => setImmediate(resolve));
    expect(record(on)).toContain('the screen could not be read: disposed');
  });

  it('says what else the Enter led to', async () => {
    expect(await answer(await terminal({ afterEnter: 'other' }))).toMatchObject({ outcome: 'something-else' });
    const ended = await terminal({ id: 'term-2', afterEnter: 'other' });
    ended.onKey = (_key, nth) => { if (nth === 4) clock.after(500, () => { ended.status = 'exited'; }); };
    expect(await answer(ended)).toMatchObject({ outcome: 'something-else', detail: 'the session ended' });
  });
});

describe('Spec 2320 — no key at all', () => {
  const left: ReadonlyArray<readonly [string, FakeTerminalOptions, (on: FakeTerminal) => void, object]> = [
    ['an account that is not listed', { loggedInAs: 'sam@example.com' }, () => {}, { kind: 'leave', reason: 'not-listed' }],
    ['one that only begins like a listed one', { loggedInAs: 'robin@example.co' }, () => {}, { kind: 'leave', reason: 'not-listed' }],
    ['the same account in both lines', { startedAs: LOGGED_IN_AS }, () => {}, { kind: 'leave', reason: 'same-account' }],
    ['the mark moved by someone', {}, (on) => on.show('dialog', 1), { kind: 'leave', reason: 'mark-moved' }],
    ['the mark already on the choice', {}, (on) => on.show('dialog', 3), { kind: 'leave', reason: 'mark-moved' }],
    ['input a moment ago', {}, (on) => { on.lastInputAt = clock.now() - INPUT_QUIET_MS + 1; }, { kind: 'leave', reason: 'in-use' }],
    ['an afx attach', {}, (on) => { on.sizes.heldByAttach = true; }, { kind: 'leave', reason: 'in-use' }],
    ['no dialog', {}, (on) => on.show('box'), { kind: 'later' }],
    ['another choice in a wide terminal', { cols: 168 }, (on) => {
      on.override = (rows) => rows.map((row) => row.replace('Change login', 'Log in again here'));
      on.draw();
    }, { kind: 'later' }],
    ['a reworded last choice in a wide terminal', { cols: 168 }, (on) => {
      on.override = (rows) => rows.map((row) => row.replace("don't ask again", 'never ask'));
      on.draw();
    }, { kind: 'leave', reason: 'not-known' }],
  ];
  for (const [what, options, change, expected] of left) {
    it(what, async () => {
      const on = await terminal(options);
      change(on);
      await clock.sleep(0);
      expect(await answer(on)).toMatchObject({ ...expected, widened: false });
      expect(on.keys).toEqual([]);
      expect(on.sizesSet).toEqual([]);
      expect(isSubmissionInFlight(on.id)).toBe(false);
    });
  }

  it('output not yet read into the screen copy', async () => {
    const on = await terminal();
    on.gateScreen.feed('x');
    expect(await answer(on)).toMatchObject({ kind: 'later' });
    expect(on.keys).toEqual([]);
  });

  it('another writer holding the lock', async () => {
    const on = await terminal();
    let release = (): void => {};
    const gone = new Promise<void>((resolve) => { release = resolve; });
    const writer = submitToSession(on.id, () => 1, { sleep: () => gone } as never);
    await Promise.resolve();
    expect(await answer(on)).toMatchObject({ kind: 'later' });
    release();
    await writer;
    expect(on.keys).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('a record that cannot be written', async () => {
    const on = await terminal();
    fs.symlinkSync(path.join(logDir, 'elsewhere'), accountDialogRecordPath(logDir, on.id));
    expect(await answer(on)).toMatchObject({ kind: 'leave', reason: 'no-record' });
    expect(on.keys).toEqual([]);
    expect(fs.existsSync(path.join(logDir, 'elsewhere'))).toBe(false);
  });
});

describe('Spec 2320 — a failure that is not the record', () => {
  it('before any key: rejects, sends nothing, and leaves the width and the lock as they were', async () => {
    const on = await terminal({ cols: 47 });
    on.widen = () => Promise.reject(new Error('the session process went away'));
    await expect(answer(on)).rejects.toThrow('the session process went away');
    expect(on.keys).toEqual([]);
    expect(on.sizesSet).toEqual([]);
    expect(isSubmissionInFlight(on.id)).toBe(false);
  });

  it('after the Enter: the outcome says the screen could not be read, and the width comes back', async () => {
    const on = await terminal({ cols: 47, afterEnter: 'dialog' });
    on.onKey = (key) => {
      if (key !== ENTER) return;
      clock.after(1, () => { (on.gateScreen as { peek: () => unknown }).peek = () => { throw new Error('the screen was disposed'); }; });
    };
    expect(await answer(on)).toMatchObject({ kind: 'attempt', outcome: 'something-else', widened: true });
    expect(on.keys).toEqual(FOUR);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
    expect(record(on)).toContain('the screen could not be read after the Enter (the screen was disposed)');
  });
});

describe('Spec 2320 — stopped between two keys', () => {
  /** Each change falls 1 ms after the key `nth`: nothing can run inside Tower's own write. */
  const changes: ReadonlyArray<readonly [string, (on: FakeTerminal) => void, object]> = [
    ['a key from a window', (on) => on.typed(), { byOthers: true }],
    ['a resize', (on) => { on.resize(100, 30); on.draw(); }, { byOthers: true }],
    ['an afx attach', (on) => { on.sizes.heldByAttach = true; }, { byOthers: true }],
    ['the session ending', (on) => { on.status = 'exited'; }, { byOthers: false }],
    ['Tower stopping', () => { stopping = true; }, { byOthers: false }],
    ['the mark jumping two choices', (on) => clock.after(30, () => on.show('dialog', (on.mark + 1) % 4)), { byOthers: false }],
    ['the dialog naming another account', (on) => {
      on.override = (rows) => rows.map((row) => row.replaceAll(LOGGED_IN_AS, 'sam@example.com'));
    }, { byOthers: false }],
    ['the dialog leaving the screen', (on) => on.show('box'), { byOthers: false }],
  ];
  for (const nth of [1, 2, 3]) {
    for (const [what, change, expected] of changes) {
      it(`${what}, after Down ${nth}: nothing more is sent`, async () => {
        const on = await terminal();
        on.onKey = (_key, at) => { if (at === nth) clock.after(1, () => change(on)); };
        expect(await answer(on)).toMatchObject({ kind: 'attempt', outcome: 'stopped', ...expected });
        expect(on.keys).toEqual(FOUR.slice(0, nth));
        expect(record(on)).toContain(`Stopped after ${nth} of 3 Downs and no Enter`);
        await clock.sleep(0);
        expect(isSubmissionInFlight(on.id)).toBe(false);
      });
    }
  }

  it('a frame half drawn is waited out', async () => {
    const on = await terminal();
    on.onKey = (_key, nth) => {
      if (nth !== 2) return;
      // The mark is off its old line before it is on the new one.
      clock.after(20, () => { on.override = (rows) => rows.map((row) => row.replace('❯', ' ')); on.draw(); });
      clock.after(70, () => { on.override = null; on.draw(); });
    };
    expect(await answer(on)).toMatchObject({ outcome: 'closed' });
    expect(on.keys).toEqual(FOUR);
  });
});

describe('Spec 2320 — the time runs out before the Enter', () => {
  for (const slowFrom of [1, 2, 3]) {
    it(`after Down ${slowFrom}: a later call sends only the keys still missing`, async () => {
      const on = await terminal();
      // Only this one Down is drawn late: after the hold, and after the next call too.
      const write = on.write.bind(on);
      on.write = (key) => {
        on.drawMs = on.keys.length === slowFrom - 1 ? HOLD_MS + 1_000 : 20;
        return write(key);
      };
      const first = await answer(on);
      expect(first).toMatchObject({ kind: 'unfinished', progress: { downs: slowFrom, startedAs: STARTED_AS, loggedInAs: LOGGED_IN_AS } });
      expect(on.keys).toEqual(FOUR.slice(0, slowFrom));
      expect(record(on)).toContain('Not finished');
      const { progress } = first as Extract<Answer, { kind: 'unfinished' }>;

      // The Down has not landed: nothing is sent, also long after it.
      expect(await answer(on, progress)).toMatchObject({ kind: 'unfinished', progress, file: null });
      expect(on.keys).toHaveLength(slowFrom);

      await clock.sleep(2_000);
      expect(await answer(on, progress)).toMatchObject({ kind: 'attempt', outcome: 'closed' });
      expect(on.keys).toEqual(FOUR);
    });
  }

  const gone: ReadonlyArray<readonly [string, (on: FakeTerminal) => void]> = [
    ['someone typed since', (on) => on.typed()],
    ['the mark is one further', (on) => on.show('dialog', 2)],
    ['the dialog names another first account', (on) => {
      on.override = (rows) => rows.map((row) => row.replaceAll(STARTED_AS, 'sam@example.com'));
      on.draw();
    }],
  ];
  for (const [what, change] of gone) {
    it(`is not gone on with when ${what}`, async () => {
      const on = await terminal();
      on.show('dialog', 1);
      on.inputSeq = 7;
      const progress = { downs: 1, inputSeq: 7, startedAs: STARTED_AS, loggedInAs: LOGGED_IN_AS };
      change(on);
      await clock.sleep(0);
      expect(await answer(on, progress)).toMatchObject({ kind: 'leave', reason: 'mark-moved' });
      expect(on.keys).toEqual([]);
    });
  }
});

describe('Spec 2320 — a narrow terminal', () => {
  it('is made wide, answered, and put back only once the dialog is gone', async () => {
    const on = await terminal({ cols: 47 });
    // The program takes the Enter 900 ms after it was sent. Until then its dialog is up, and stays wide.
    const write = on.write.bind(on);
    on.write = (key) => {
      if (key === ENTER) on.drawMs = 900;
      return write(key);
    };
    const whileUp: string[] = [];
    on.onKey = (key) => {
      if (key === ENTER) for (const ms of [0, 400, 890]) clock.after(ms, () => whileUp.push(`${on.shown} ${on.info.cols}`));
    };
    expect(await answer(on)).toMatchObject({ kind: 'attempt', outcome: 'closed', widened: true });
    expect(on.keys).toEqual(FOUR);
    expect(whileUp).toEqual(['dialog 168', 'dialog 168', 'dialog 168']);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
    expect(record(on)).toContain('Widened to 168 columns');
  });

  it('is put back at the end of the watch when the dialog stays', async () => {
    const on = await terminal({ cols: 47, afterEnter: 'dialog' });
    expect(await answer(on)).toMatchObject({ outcome: 'still-there', widened: true });
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
  });

  it('is never made wide for an account that is not listed', async () => {
    const on = await terminal({ cols: 47, loggedInAs: 'sam@example.com' });
    expect(await answer(on)).toMatchObject({ kind: 'leave', reason: 'not-listed', widened: false });
    expect(on.sizesSet).toEqual([]);
  });

  it('gets no key and its width back when the wide dialog is another one', async () => {
    const on = await terminal({ cols: 47 });
    on.override = (rows) => rows.map((row) => row.replace("don't ask again", 'never ask'));
    on.draw();
    await clock.sleep(0);
    expect(await answer(on)).toMatchObject({ kind: 'leave', reason: 'not-known', widened: true });
    expect(on.keys).toEqual([]);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
  });

  it('gets no key and its width back when the program does not draw again', async () => {
    const on = await terminal({ cols: 47 });
    on.widening = 'silent';
    expect(await answer(on)).toMatchObject({ kind: 'unreadable', widened: true });
    expect(on.keys).toEqual([]);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
  });

  it('gets no key and its width back when Tower begins stopping during the widening', async () => {
    const on = await terminal({ cols: 47 });
    const widen = on.widen.bind(on);
    on.widen = (cols) => {
      clock.after(100, () => { stopping = true; });
      return widen(cols);
    };
    expect(await answer(on)).toMatchObject({ kind: 'later', widened: true });
    expect(on.keys).toEqual([]);
    expect(on.sizesSet).toEqual(['168x40', '47x40']);
    expect(record(on)).toContain('No key sent: Tower is stopping');
    await clock.sleep(0);
    expect(isSubmissionInFlight(on.id)).toBe(false);
  });

  it('is left for now when its size cannot be changed', async () => {
    const on = await terminal({ cols: 47 });
    on.widening = 'refused';
    expect(await answer(on)).toMatchObject({ kind: 'later', widened: false });
    expect(on.keys).toEqual([]);
  });

  it('a window resizing it between two keys stops the answer, and the window\'s size stays', async () => {
    const on = await terminal({ cols: 47 });
    on.onKey = (_key, nth) => { if (nth === 2) { on.resize(90, 30); on.draw(); } };
    expect(await answer(on)).toMatchObject({ outcome: 'stopped', byOthers: true, widened: true });
    expect(on.keys).toEqual([DOWN, DOWN]);
    expect(on.sizesSet).toEqual(['168x40', '90x30']);
  });
});
