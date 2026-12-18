/**
 * One answer to Claude Code's "This session belongs to another account" dialog (Spec 2320, R3 and R5–R7).
 *
 * Tower takes "Continue, and don't ask again" for the person who set `tower.claudeAccountDialog`: Down three
 * times and Enter. Enter on the preselected "Exit Claude Code" would end the session, so nothing here is
 * blind. Each key is written in the same synchronous step as the reading that allows it: the recorded dialog
 * line for line, the accounts unchanged, the mark exactly as many choices down as Tower has sent Downs, and
 * nothing else put into the terminal since. A Down that has not been seen to land lets no further key go, so
 * none is ever outstanding when the Enter is written.
 *
 * The keys go under the terminal's submit lock, held as an operator holds it (no other writer passes) for
 * {@link HOLD_MS} at most. Nothing in the hold waits open-ended, and it is deliberately not raced against a
 * timer: the losing side would go on running without the lock. After the Enter the lock is let go and Tower
 * only reads.
 *
 * Claude Code 2.1.348 then asks to confirm (Issue #2382): "Continue this session as …?", with "Go Back" marked. Tower
 * takes "Continue" there with the same care, under the lock again: only when its own Enter brought the screen up,
 * nothing else has been put into the terminal since, and the screen names the dialog's two accounts. One Up, the mark
 * read back on "Continue", then Enter. Anything else, a third screen included, is left to a person.
 *
 * In a terminal too narrow to show the last choice on one line, the terminal is made {@link WIDE_COLS} wide
 * for the answer ({@link PtySession.widen}). It gets its own width back only once the dialog is gone: a
 * resize makes Claude Code draw again, and nobody has recorded whether the mark would stay.
 *
 * What Tower sees of other writers: its own take the lock; keys from a window and the raw write route move
 * `inputSeq`; `afx attach` writes to the session process directly and shows only as the holder of the
 * terminal's size, and on the screen.
 *
 * When and how often to answer is the caller's (`check.ts`).
 */

import { dialogGateDetail } from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession, PtySessionInfo } from '../../../terminal/pty-session.js';
import type { SizeHolder } from '../../../terminal/size-holder.js';
import type { SessionAgent } from '../agent-profile.js';
import { boxSession, readBox } from '../conversation/input/composer.js';
import { CLAUDE_INPUT } from '../conversation/input/profiles.js';
import type { AccountChoice, AccountConfirmChoice, AccountConfirmReading, AccountDialogReading } from '../first-run-screens.js';
import { lockedAccountConfirm, lockedAccountDialog, lockedScreen } from '../recognised-screen.js';
import { screenLines } from '../render-gate.js';
import { holdSessionToRead, isSubmissionInFlight, watchBypasses, type BypassWatch } from '../session-submit.js';
import { AccountDialogRecord, AccountDialogRecordError } from './record.js';

/** The longest the submit lock is held, the widening included. */
export const HOLD_MS = 5_000;
/** What must be left of it for a first key: less, and the rest of the keys might not fit. */
export const FIRST_KEY_NEEDS_MS = 2_500;
/** Nobody has put anything into the terminal for this long before the first key. */
export const INPUT_QUIET_MS = 5_000;
/** How often the screen is looked at between two keys. */
export const LOOK_MS = 50;
/** Output silence after which a screen that is not the expected one is no longer taken for half drawn. */
export const DRAWN_QUIET_MS = 150;
/** How long Tower watches for what came of the Enter. */
export const WATCH_MS = 30_000;
const WATCH_LOOK_MS = 100;
/** The width Claude Code was recorded drawing the whole dialog at after a resize. */
export const WIDE_COLS = 168;

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';
/** The choices from the top: the mark's place is how many Downs it is from "Exit Claude Code". */
const ORDER: readonly AccountChoice[] = ['exit', 'change-login', 'copy', 'continue'];
const CHOICE_WORDS: Record<AccountChoice, string> = {
  exit: 'Exit Claude Code',
  'change-login': 'Change login',
  copy: 'Copy to the new account and continue',
  continue: "Continue, and don't ask again",
};
const DOWNS = ORDER.indexOf('continue');
const CONFIRM_WORDS: Record<AccountConfirmChoice, string> = { continue: 'Continue', 'go-back': 'Go Back' };
/** The gate's name for the dialog, and for one of no known kind, as it names the confirming screen. */
const DIALOG = dialogGateDetail('account');
const CHOICE = dialogGateDetail('choice');

/** What an answer needs of a live session. */
export type AnswerSession =
  & Pick<PtySession, 'command' | 'launchArgs' | 'cwd' | 'gateScreen' | 'inputSeq' | 'lastInputAt' | 'lastResizeAt' | 'lastDataAt' | 'status' | 'diskLogLength' | 'write' | 'widen'>
  & { info: Pick<PtySessionInfo, 'cols' | 'rows' | 'resizeCount'>; sizes: Pick<SizeHolder, 'heldByAttach'> };

/** A terminal that may show the dialog. */
export interface DialogTerminal {
  id: string;
  /** For the record: the agent and its workspace, as the log names them. */
  label: string;
  session: AnswerSession;
  agent?: SessionAgent;
}

/** Where an attempt whose time ran out before the Enter stands, to go on from at a later check. */
export interface AnswerProgress {
  /** Downs sent. */
  downs: number;
  /** The terminal's input counter right after the last of them: a different one means someone else's input. */
  inputSeq: number;
  startedAs: string;
  loggedInAs: string;
}

/** Why a dialog is left to the person. */
export type LeaveReason =
  /** The account now logged in is not in the person's list. */
  | 'not-listed'
  /** Both lines name the same account, so the dialog does not say which is which. */
  | 'same-account'
  /** Not the recorded dialog, read in full. */
  | 'not-known'
  /** The mark is not where Claude Code, or Tower's own Downs, put it: someone moved it. */
  | 'mark-moved'
  /** Someone put something into the terminal a moment ago, or has an `afx attach` open on it. */
  | 'in-use'
  /** Its record could not be written. */
  | 'no-record';

export type AttemptOutcome = 'closed' | 'still-there' | 'something-else' | 'stopped';

/** Why no key goes into the dialog at this look. */
type NoKey =
  /** Nothing is wrong: look again at the next check. */
  | { kind: 'later'; why: string }
  | { kind: 'leave'; reason: LeaveReason; detail?: string };

export type Answer = {
  /** Whether the terminal was made wide for it. */
  widened: boolean;
} & (
  | NoKey
  /** The terminal was made wide, and the dialog could not be read even so. */
  | { kind: 'unreadable' }
  /** The time ran out before the Enter, with the dialog unchanged but for Tower's own moves. */
  | { kind: 'unfinished'; progress: AnswerProgress; file: string | null }
  | {
    kind: 'attempt';
    outcome: AttemptOutcome;
    detail: string;
    /** It stopped before the Enter because someone else put input into the terminal or resized it. */
    byOthers: boolean;
    file: string;
  }
);

export interface AnswerClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface AnswerDeps {
  logDir: string;
  clock: AnswerClock;
  /** Run `fn` once after `ms`, without keeping Tower running. */
  after(ms: number, fn: () => void): void;
  /** Whether Tower is shutting down: no further key is sent. */
  stopping(): boolean;
  /** A record that could not be finished after the Enter. */
  warn(message: string): void;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The viewport as text, for the record. Never rejects: it is read for nobody who could catch it, 30 s later. */
async function screenRows(session: AnswerSession): Promise<string[]> {
  try {
    const view = await session.gateScreen?.read();
    return view ? screenLines(view.term, view.rows) : ['(no screen)'];
  } catch (err) {
    return [`(the screen could not be read: ${message(err)})`];
  }
}

type Look =
  | { go: 'answer' | 'widen'; reading: AccountDialogReading }
  /** `unfinished`: the last Down of an earlier try has not landed yet. */
  | { go: null; answer: NoKey | { kind: 'unfinished' } };

/**
 * Whether the dialog on the screen may be answered now, on the screen as it is or after a widening. One
 * rule for a new attempt and for one gone on with: the mark is as many choices down as Downs were sent.
 */
function look(terminal: DialogTerminal, accounts: readonly string[], progress: AnswerProgress | null, now: number): Look {
  const { session, agent } = terminal;
  const leave = (reason: LeaveReason): Look => ({ go: null, answer: { kind: 'leave', reason } });
  const reading = lockedAccountDialog(session, agent);
  if (reading === 'unread') return { go: null, answer: { kind: 'later', why: 'its screen is being drawn' } };
  if (reading === 'none') return { go: null, answer: { kind: 'later', why: 'the dialog is not on its screen' } };
  if (session.sizes.heldByAttach) return leave('in-use');
  const ownInput = progress !== null && session.inputSeq === progress.inputSeq;
  if (progress !== null && !ownInput) return leave('mark-moved');
  // Positive `>=`, as the delivery gate's own: an input time that is not a number is not quiet.
  if (!ownInput && !(now - session.lastInputAt >= INPUT_QUIET_MS)) return leave('in-use');

  const downs = progress?.downs ?? 0;
  const at = reading.mark === null ? -1 : ORDER.indexOf(reading.mark);
  const moved = (): Look => (downs > 0 && at === downs - 1 ? { go: null, answer: { kind: 'unfinished' } } : leave('mark-moved'));
  if (reading.exact) {
    if (same(reading.startedAs, reading.loggedInAs)) return leave('same-account');
    // The whole text, ignoring only letter case (R1): a listed account with spaces around it names no account.
    if (!accounts.some((account) => same(account, reading.loggedInAs))) return leave('not-listed');
    if (progress && !(reading.startedAs === progress.startedAs && reading.loggedInAs === progress.loggedInAs)) return leave('mark-moved');
    return at === downs ? { go: 'answer', reading } : moved();
  }
  if (session.info.cols >= WIDE_COLS) return leave('not-known');
  // Too narrow to read in full, perhaps. The line that names the account may be wrapped too.
  const shown = reading.loggedInAs.toLowerCase();
  if (shown === '' || !accounts.some((account) => account.toLowerCase().startsWith(shown))) return leave('not-listed');
  // The first two choices fit any width the dialog is recognised at; the mark on a wrapped one is read wide.
  if (at === -1) return downs >= ORDER.indexOf('copy') ? { go: 'widen', reading } : leave('not-known');
  return at === downs ? { go: 'widen', reading } : moved();
}

/** How an attempt ended before its Enter, or that the Enter was written. */
type Held = Answer | Entered;

/** An Enter Tower wrote, and what its watch needs to go on from it. */
interface Entered {
  entered: number;
  /** The terminal's input counter right after it: any other input since is someone else's. */
  inputSeq: number;
  startedAs: string;
  loggedInAs: string;
  record: AccountDialogRecord;
  restore: (() => void) | null;
}

/**
 * Answer the dialog on `terminal` if every rule allows it, and say what came of it. Never throws for what a
 * terminal or a file does. `progress` is where an earlier, unfinished attempt at this appearance stands.
 */
export async function answerAccountDialog(
  terminal: DialogTerminal,
  accounts: readonly string[],
  progress: AnswerProgress | null,
  deps: AnswerDeps,
): Promise<Answer> {
  const first = look(terminal, accounts, progress, deps.clock.now());
  if (first.go === null) return settle(first.answer, progress, null, false);
  // Looked at and joined in one step, so the lock is free when the hold takes it.
  if (isSubmissionInFlight(terminal.id)) return { kind: 'later', why: 'another writer has the terminal', widened: false };
  const held = await holdSessionToRead(terminal.id, 'operator', () => underLock(terminal, accounts, progress, deps), { waitMs: 0, clock: deps.clock });
  if (held.status === 'busy') return { kind: 'later', why: 'another writer has the terminal', widened: false };
  return 'entered' in held.value ? watch(terminal, held.value, deps) : held.value;
}

function settle(
  answer: Extract<Look, { go: null }>['answer'],
  progress: AnswerProgress | null,
  file: string | null,
  widened: boolean,
): Answer {
  return answer.kind === 'unfinished' ? { kind: 'unfinished', progress: progress!, file, widened } : { ...answer, widened };
}

async function underLock(
  terminal: DialogTerminal,
  accounts: readonly string[],
  progress: AnswerProgress | null,
  deps: AnswerDeps,
): Promise<Held> {
  const { session } = terminal;
  const { clock } = deps;
  const until = clock.now() + HOLD_MS;
  let record: AccountDialogRecord | null = null;
  let widened: Awaited<ReturnType<AnswerSession['widen']>> = null;
  let entered = false;
  const rows = (): string[] => {
    const view = session.gateScreen?.peek();
    return view ? screenLines(view.term, view.rows) : ['(still being drawn)'];
  };
  const begin = (reading: AccountDialogReading): AccountDialogRecord => {
    const opened = AccountDialogRecord.open(deps.logDir, terminal.id, () => clock.now());
    const { cols, rows: height } = session.info;
    opened.line(`${progress ? `Going on after ${progress.downs} Down(s)` : 'Answering'}: ${terminal.label}, terminal ${terminal.id}, ${cols}x${height}`);
    opened.line(`Started as ${reading.startedAs}, logged in as ${reading.loggedInAs}; the choice to take: ${CHOICE_WORDS.continue}`);
    opened.line(logPosition(terminal));
    return opened;
  };

  try {
    // Another writer may have had the lock since the first look.
    let found = look(terminal, accounts, progress, clock.now());
    if (found.go === 'widen') {
      record = begin(found.reading);
      record.screen('Too narrow to read every choice. The screen before the widening', rows());
      widened = await session.widen(WIDE_COLS);
      if (widened === null) {
        record.line('Not widened: the size could not be changed now. No key sent.');
        return { kind: 'later', why: 'its size could not be changed', widened: false };
      }
      record.line(`Widened to ${WIDE_COLS} columns; Claude Code ${widened.drew ? 'drew its screen again' : 'drew nothing'}`);
      if (!widened.drew || !widened.stands()) {
        record.line(`No key sent: ${widened.drew ? 'the terminal was resized meanwhile' : 'the dialog was not drawn at that width'}`);
        return { kind: 'unreadable', widened: true };
      }
      for (;;) {
        found = look(terminal, accounts, progress, clock.now());
        const unread = found.go === null && found.answer.kind === 'later';
        if (!unread || until - clock.now() < FIRST_KEY_NEEDS_MS || deps.stopping()) break;
        await clock.sleep(LOOK_MS);
      }
      if (!widened.stands()) return { kind: 'unreadable', widened: true };
    }
    if (found.go !== 'answer') {
      const answer = found.go === null ? settle(found.answer, progress, record?.file ?? null, widened !== null) : ({ kind: 'unreadable', widened: true } as const);
      record?.line(`No key sent: ${answer.kind === 'leave' ? answer.reason : answer.kind === 'later' ? answer.why : answer.kind}`);
      return answer;
    }
    if (until - clock.now() < FIRST_KEY_NEEDS_MS) {
      record?.line('No key sent: too little time left for all of them');
      return { kind: 'later', why: 'its screen was slow to draw', widened: widened !== null };
    }
    record ??= begin(found.reading);
    record.screen('The screen before the first key', rows());
    const bypasses = watchBypasses(terminal.id);
    let result: Awaited<ReturnType<typeof sendKeys>>;
    try {
      result = await sendKeys(terminal, found.reading, progress?.downs ?? 0, until, record, widened !== null, bypasses, deps);
    } finally {
      bypasses.release();
    }
    if (!('entered' in result)) return result;
    entered = true;
    const { startedAs, loggedInAs } = found.reading;
    return { ...result, startedAs, loggedInAs, record, restore: widened && (() => widened!.restore()) };
  } catch (err) {
    // The record could not be opened or written before a key: nothing was sent here (`sendKeys` has its own).
    // Anything else is no reason to name the record: it rejects, after the width and the record are seen to.
    if (!(err instanceof AccountDialogRecordError)) throw err;
    return { kind: 'leave', reason: 'no-record', detail: message(err), widened: widened !== null };
  } finally {
    if (!entered) {
      widened?.restore();
      record?.close();
    }
  }
}

/**
 * Write to the record where failing to can stop nothing any more: the keys are sent, or none will be. Told
 * to Tower's log instead.
 */
function note(record: AccountDialogRecord, deps: AnswerDeps, write: (record: AccountDialogRecord) => void): void {
  try {
    write(record);
  } catch (err) {
    deps.warn(`Could not add to ${record.file}: ${message(err)}`);
  }
}

/**
 * Where the terminal's own log stands, by its file in the same folder: its exact bytes can be replayed from
 * there. The log starts at 0 again past its size limit, with the part before it moved to `.log.1`.
 */
function logPosition(terminal: DialogTerminal): string {
  const length = terminal.session.diskLogLength;
  if (length === null) return 'This terminal keeps no log of its own';
  const log = `${terminal.id}.log`;
  return `The terminal's own log (${log}, in this folder) stands at byte ${length}; a smaller number later means it passed its size limit in between, and the part before is in ${log}.1`;
}

/** The keys still missing after `sent` Downs, the first of them in the same step as the reading the caller just made. */
async function sendKeys(
  terminal: DialogTerminal,
  reading: AccountDialogReading,
  sentBefore: number,
  until: number,
  record: AccountDialogRecord,
  widened: boolean,
  bypasses: Pick<BypassWatch, 'raced'>,
  deps: AnswerDeps,
): Promise<Answer | { entered: number; inputSeq: number }> {
  const { session, agent } = terminal;
  const { clock } = deps;
  const resizes = session.info.resizeCount;
  const { startedAs, loggedInAs } = reading;
  let sent = sentBefore;
  let inputSeq = session.inputSeq;

  const stopped = (detail: string, byOthers = false): Answer => {
    const at = `after ${sent} of ${DOWNS} Downs and no Enter`;
    note(record, deps, (to) => to.line(`Stopped ${at}: ${detail}`));
    return { kind: 'attempt', outcome: 'stopped', detail: `${detail}, ${at}`, byOthers, file: record.file, widened };
  };
  const unfinished = (): Answer => {
    note(record, deps, (to) => to.line(`Not finished: the time ran out after ${sent} of ${DOWNS} Downs, with nothing chosen`));
    return { kind: 'unfinished', progress: { downs: sent, inputSeq, startedAs, loggedInAs }, file: record.file, widened };
  };

  for (;;) {
    // Before every write, the first included: Tower may have begun stopping while the terminal was widened.
    if (deps.stopping()) {
      if (sent > sentBefore) return stopped('Tower is stopping');
      note(record, deps, (to) => to.line('No key sent: Tower is stopping'));
      return { kind: 'later', why: 'Tower is stopping', widened };
    }
    // Here the reading just made, in this same step, shows the mark exactly `sent` choices down.
    const key = sent < DOWNS ? DOWN : ENTER;
    try {
      record.line(`${key === DOWN ? 'Down' : 'Enter'}, with the mark on "${CHOICE_WORDS[ORDER[sent]]}"`);
    } catch (err) {
      return stopped(`its record could not be written (${message(err)})`);
    }
    if (!session.write(key)) return stopped('the terminal did not take the key');
    if (key === ENTER) return { entered: clock.now(), inputSeq: session.inputSeq };
    sent++;
    inputSeq = session.inputSeq;

    for (;;) {
      await clock.sleep(LOOK_MS);
      if (deps.stopping()) return stopped('Tower is stopping');
      if (session.status !== 'running') return stopped('the session ended');
      if (session.inputSeq !== inputSeq || bypasses.raced()) return stopped('something else was put into the terminal', true);
      if (session.sizes.heldByAttach) return stopped('an afx attach took the terminal', true);
      if (session.info.resizeCount !== resizes) return stopped('the terminal was resized', true);

      const now = lockedAccountDialog(session, agent);
      const ours = typeof now === 'object' && now.exact && now.startedAs === startedAs && now.loggedInAs === loggedInAs;
      const at = ours ? ORDER.indexOf(now.mark!) : -1;
      const late = clock.now() >= until;
      if (at === sent && !late) break;
      if (at === sent || at === sent - 1) {
        if (late) return unfinished();
        continue;
      }
      if (ours) return stopped(`the mark moved to "${CHOICE_WORDS[ORDER[at]]}"`);
      // Anything else may be a frame half drawn, until the terminal has been quiet for a moment.
      const drawn = now !== 'unread' && clock.now() - session.lastDataAt >= DRAWN_QUIET_MS;
      if (drawn) return stopped(now === 'none' ? 'the dialog left the screen' : 'the dialog on the screen changed');
      if (late) return unfinished();
    }
  }
}

/** What came of the confirming screen: Tower's Enter there, why it left the screen to a person, or null for nothing done. */
type Confirmed = { entered: number } | { left: string } | null;

/**
 * Take "Continue" on Claude Code's confirming screen (Issue #2382), which Tower's own Enter brought up: under the
 * terminal's lock again, as the dialog's keys went, for {@link HOLD_MS} at most. Null when the lock is not free or the
 * screen is not settled under it: nothing was sent, and the watch looks again.
 */
async function confirm(terminal: DialogTerminal, held: Entered, deps: AnswerDeps): Promise<Confirmed> {
  if (isSubmissionInFlight(terminal.id)) return null;
  const outcome = await holdSessionToRead(terminal.id, 'operator', () => confirmUnderLock(terminal, held, deps), { waitMs: 0, clock: deps.clock });
  return outcome.status === 'busy' ? null : outcome.value;
}

async function confirmUnderLock(terminal: DialogTerminal, held: Entered, deps: AnswerDeps): Promise<Confirmed> {
  const { session, agent } = terminal;
  const { clock } = deps;
  const { record, startedAs, loggedInAs } = held;
  const until = clock.now() + HOLD_MS;
  const resizes = session.info.resizeCount;
  const ours = (asked: ReturnType<typeof lockedAccountConfirm>): asked is AccountConfirmReading =>
    typeof asked === 'object' && asked.exact && asked.startedAs === startedAs && asked.loggedInAs === loggedInAs;
  let up = false;
  const left = (why: string): Confirmed => {
    note(record, deps, (to) => to.line(`Left at the confirming screen ${up ? 'after the Up, with no Enter' : 'with no key sent there'}: ${why}`));
    return { left: `${why}${up ? ', after an Up and no Enter' : ''}` };
  };
  const view = (): string[] => {
    const shown = session.gateScreen?.peek();
    return shown ? screenLines(shown.term, shown.rows) : ['(still being drawn)'];
  };

  // Read again under the lock: another writer may have had it since the look.
  const asked = lockedAccountConfirm(session, agent);
  if (typeof asked !== 'object' || (!asked.exact && clock.now() - session.lastDataAt < DRAWN_QUIET_MS)) return null;
  const rows = view();
  try {
    record.screen('Claude Code asks to confirm. The screen', rows);
  } catch (err) {
    return left(`its record could not be written (${message(err)})`);
  }
  if (deps.stopping()) return left('Tower is stopping');
  // Only Tower's own Enter brought this screen up: nothing else has been put into the terminal since.
  if (session.inputSeq !== held.inputSeq) return left('something else was put into the terminal after Tower\'s Enter');
  if (session.sizes.heldByAttach) return left('an afx attach has the terminal');
  if (!asked.exact) return left('it is not the confirming screen Codev knows, word for word');
  if (!ours(asked)) return left('it names other accounts than the dialog did');
  if (asked.mark !== 'go-back') return left(`its mark is on "${CONFIRM_WORDS[asked.mark]}", not on "Go Back" where Claude Code puts it`);

  const bypasses = watchBypasses(terminal.id);
  try {
    try {
      record.line(`Up, with the mark on "${CONFIRM_WORDS['go-back']}"`);
    } catch (err) {
      return left(`its record could not be written (${message(err)})`);
    }
    if (!session.write(UP)) return left('the terminal did not take the key');
    up = true;
    const inputSeq = session.inputSeq;
    for (;;) {
      await clock.sleep(LOOK_MS);
      if (deps.stopping()) return left('Tower is stopping');
      if (session.status !== 'running') return left('the session ended');
      if (session.inputSeq !== inputSeq || bypasses.raced()) return left('something else was put into the terminal');
      if (session.sizes.heldByAttach) return left('an afx attach took the terminal');
      if (session.info.resizeCount !== resizes) return left('the terminal was resized');

      // The Enter goes in the same step as the reading that shows the mark on "Continue".
      const now = lockedAccountConfirm(session, agent);
      if (ours(now) && now.mark === 'continue') {
        try {
          record.line(`Enter, with the mark on "${CONFIRM_WORDS.continue}"`);
        } catch (err) {
          return left(`its record could not be written (${message(err)})`);
        }
        if (!session.write(ENTER)) return left('the terminal did not take the key');
        return { entered: clock.now() };
      }
      if (clock.now() >= until) return left(`"${CONFIRM_WORDS.continue}" could not be read as selected in time`);
      // The Up has not landed yet.
      if (ours(now)) continue;
      // Anything else may be a frame half drawn, until the terminal has been quiet for a moment.
      if (now !== 'unread' && clock.now() - session.lastDataAt >= DRAWN_QUIET_MS) {
        return left(now === 'none' ? 'the confirming screen left the screen' : 'the confirming screen changed');
      }
    }
  } finally {
    bypasses.release();
  }
}

/** What came of the Enter: only reads, with the lock let go. Puts the width back as soon as the dialog is gone. */
async function watch(terminal: DialogTerminal, held: Entered, deps: AnswerDeps): Promise<Answer> {
  const { session, agent } = terminal;
  const { clock } = deps;
  const { record, restore } = held;
  // The last Enter: the dialog's, then the confirming screen's.
  let { entered } = held;
  // Claude Code's confirming screen gets one answer at most: a key sent there, or a reason not to.
  let confirmed = false;
  const widened = restore !== null;
  let wide = widened;
  const putBack = (): void => {
    if (!wide) return;
    wide = false;
    restore!();
    note(record, deps, (to) => to.line('The terminal has its own width again'));
  };

  let outcome: AttemptOutcome | null = null;
  let detail = '';
  // The record goes to `deps.after` for the screen 30 s after the Enter; until then it is closed here.
  let handedOn = false;
  try {
    while (outcome === null) {
      await clock.sleep(WATCH_LOOK_MS);
      const now = clock.now();
      const over = now - entered >= WATCH_MS || deps.stopping();
      if (session.status !== 'running') {
        [outcome, detail] = ['something-else', 'the session ended'];
        break;
      }
      let shown: ReturnType<typeof lockedScreen>;
      let reading: ReturnType<typeof readBox> | null;
      let asked: ReturnType<typeof lockedAccountConfirm>;
      try {
        shown = lockedScreen(session, agent);
        reading = shown === 'clear' ? readBox(boxSession(session, CLAUDE_INPUT), now) : null;
        asked = shown === CHOICE ? lockedAccountConfirm(session, agent) : 'none';
      } catch (err) {
        // The Enter was sent: this is still the attempt's outcome, never a second try.
        [outcome, detail] = ['something-else', `the screen could not be read after the Enter (${message(err)})`];
        break;
      }
      if (typeof asked === 'object') {
        // The dialog has not gone while this is up: the terminal keeps its width.
        if (!confirmed && !over) {
          // A screen that is not the known one may be half drawn, until the terminal is quiet.
          if (!asked.exact && now - session.lastDataAt < DRAWN_QUIET_MS) continue;
          let step: Confirmed;
          try {
            step = await confirm(terminal, held, deps);
          } catch (err) {
            // As after the Enter: still this attempt's outcome, never a second try.
            step = { left: `the screen could not be read (${message(err)})` };
          }
          if (step === null) continue;
          confirmed = true;
          if ('entered' in step) {
            entered = step.entered;
            continue;
          }
          [outcome, detail] = ['something-else', `Claude Code asked to confirm, and Tower left it there: ${step.left}`];
          break;
        }
        if (!over) continue;
        const why = deps.stopping() ? 'Tower is stopping' : 'Tower could not answer in time';
        [outcome, detail] = ['something-else', confirmed ? 'Claude Code asked to confirm again' : `Claude Code asked to confirm, and ${why}`];
        break;
      }
      const box = reading !== null && reading.settled && reading.box !== 'none';
      // A dialog half redrawn is not one that has gone.
      const gone = shown !== 'unread' && shown !== DIALOG && (box || now - session.lastDataAt >= DRAWN_QUIET_MS);
      if (gone) putBack();
      if (box) [outcome, detail] = ['closed', 'the dialog closed and the input box is on the screen'];
      else if (over && shown === DIALOG) [outcome, detail] = ['still-there', 'the dialog is still on the screen'];
      else if (over) [outcome, detail] = ['something-else', shown === 'clear' || shown === 'unread' ? 'no input box could be read' : `the screen shows ${shown}`];
    }
    putBack();

    const rows = await screenRows(session);
    note(record, deps, (to) => {
      to.line(`Outcome, ${((clock.now() - entered) / 1000).toFixed(1)} s after the Enter: ${outcome}, ${detail}`);
      to.screen('The screen at the outcome', rows);
      to.line(logPosition(terminal));
    });
    const left = WATCH_MS - (clock.now() - entered);
    if (left > 0 && !deps.stopping()) {
      deps.after(left, () => {
        void screenRows(session).then((later) => {
          note(record, deps, (to) => {
            to.screen(`The screen ${WATCH_MS / 1000} s after the Enter${session.status === 'running' ? '' : ' (the session has ended)'}`, later);
            to.line(logPosition(terminal));
          });
          record.close();
        });
      });
      handedOn = true;
    }
  } finally {
    // Whatever happened above, the terminal does not stay wide (which would also keep its nudges off).
    putBack();
    if (!handedOn) record.close();
  }
  return { kind: 'attempt', outcome, detail, byOthers: false, file: record.file, widened };
}
