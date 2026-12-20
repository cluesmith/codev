/**
 * When Tower answers Claude Code's account dialog, how often, and what it says (Spec 2320, R4, R8, R10).
 *
 * While the machine's config has `tower.claudeAccountDialog`, every live terminal is looked at every
 * {@link CHECK_MS}. The look is a read of the screen copy Tower already keeps (about 0.2 ms a terminal), and
 * nothing in Tower reads every screen on a timer already: an agent's state and the Stuck item are read when a
 * page asks. Without the setting a check reads the config file and nothing else.
 *
 * The choice has a second step, Claude Code's confirming screen (Issue #2382), which the attempt takes too
 * (`answer.ts`). Little more is known of what it does, so the rules keep a surprise small. One appearance of the
 * dialog gets one attempt; it is over when the input box is read again. A terminal found at the confirming
 * screen, outside an attempt, is left to a person and logged. A dialog back within
 * {@link COME_BACK_MS} is left. After an attempt that did not close the dialog, no other terminal is answered
 * until the person changes the setting, unless nothing was chosen: someone else used the terminal, or its
 * time ran out, which is gone on with at the next checks.
 *
 * All of it is Tower's memory. Neither the log nor the notices name an account: the record file does
 * (`record.ts`).
 */

import { dialogGateDetail } from '@cluesmith/codev-sdk/hold-verdict';
import { CLAUDE_ACCOUNT_DIALOG_CHOICE, type ClaudeAccountDialogSetting } from '../../../lib/config.js';
import { boxSession, readBox } from '../conversation/input/composer.js';
import { CLAUDE_INPUT } from '../conversation/input/profiles.js';
import { namesAccountDialog } from '../first-run-screens.js';
import { lockedAccountConfirm, lockedAccountDialog, peekRecognisedScreen } from '../recognised-screen.js';
import { screenLines } from '../render-gate.js';
import { answerAccountDialog, type Answer, type AnswerClock, type AnswerProgress, type DialogTerminal, type LeaveReason } from './answer.js';
import { AccountDialogRecord } from './record.js';

export const CHECK_MS = 10_000;
/** A dialog back this soon after an attempt means the choice did not hold: it is left. */
export const COME_BACK_MS = 10 * 60_000;
/** Tries at one appearance whose time ran out, and widenings that could not be read. */
export const TRIES = 3;
/** Agents a notice names; the rest are counted. */
const NAMED = 3;

const DIALOG = dialogGateDetail('account');
/** How the gate names Claude Code's confirming screen after the dialog: a dialog of no known kind. */
const CHOICE = dialogGateDetail('choice');
const NOTICE = 'account-dialog';
/** Issue #2510: what is said of a dialog in the account dialog's words that is not drawn as Codev knows it. */
const UNKNOWN_LOOK =
  "it shows the account dialog's words, but not drawn as Codev knows it (Claude Code may have changed how it looks), so Tower does not answer it";
/** The harness whose account dialog this answers, as the render gate's profile names it. */
const CLAUDE_APP = 'claude';
const TITLE = "Claude Code's account dialog";

type LogFn = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

export interface AccountDialogCheckDeps {
  /** `tower.claudeAccountDialog` as it is now; throws for a malformed config. */
  setting(): ClaudeAccountDialogSetting | undefined;
  /** Every live terminal. Asked only while the setting is present. */
  terminals(): DialogTerminal[];
  logDir: string;
  log: LogFn;
  notify(notice: { type: string; title: string; body: string }): void;
  clock?: AnswerClock;
  after?(ms: number, fn: () => void): void;
  /** Tests only: the answer. */
  answer?: typeof answerAccountDialog;
}

/** What Tower remembers of a terminal that has shown the dialog. */
interface Seen {
  /** This appearance is over for Tower: answered, or left for good. */
  finished: boolean;
  progress: AnswerProgress | null;
  /** Tries whose time ran out, and widenings that could not be read, at this appearance. */
  unfinished: number;
  unreadable: number;
  /** The setting under which a widened dialog was read in full and left: not widened again under it. */
  leftWide: string | null;
  /** When the last attempt ended; null before any. */
  attemptedAt: number | null;
  /** The reason last logged, so it is logged once. */
  said: string | null;
}

const LEFT: Record<LeaveReason, string> = {
  'not-listed': 'the account now logged in is not in tower.claudeAccountDialog.accounts',
  'same-account': 'both of its lines name the same account, so it does not say which is which',
  'not-known': 'it is not the dialog Codev knows, line for line',
  'mark-moved': 'someone has moved its selection or used it',
  'in-use': 'someone is using the terminal',
  'no-record': 'its record could not be written',
};

const realClock: AnswerClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The setting by its meaning: the choice, and the accounts as a set without letter case. */
function settingKey(setting: ClaudeAccountDialogSetting): string {
  const accounts = [...new Set(setting.accounts.map((account) => account.toLowerCase()))].sort();
  return JSON.stringify([setting.choose, accounts]);
}

/**
 * A config error, safe for the log. The config's own checks name a key and never quote this setting; the
 * JSON parser quotes the file, which holds the accounts.
 */
function configError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.startsWith('Failed to parse ') ? '~/.codev/config.json is not valid JSON' : message;
}

export class AccountDialogCheck {
  private readonly seen = new Map<string, Seen>();
  /** Set after an attempt that did not close the dialog: after which terminal, under which setting. */
  private halted: { after: string; setting: string } | null = null;
  private saidConfig: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pass: Promise<void> | null = null;
  private stopped = false;
  private readonly clock: AnswerClock;

  constructor(private readonly deps: AccountDialogCheckDeps) {
    this.clock = deps.clock ?? realClock;
  }

  start(intervalMs: number = CHECK_MS): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => { void this.check(); }, intervalMs);
    this.timer.unref?.();
  }

  /** No further check and no further key; an answer under way ends, its terminal's width put back. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.pass;
  }

  /** One check of every terminal; one still running is shared, never started twice. Never throws. */
  check(): Promise<void> {
    this.pass ??= this.runCheck()
      .catch((err: unknown) => this.deps.log('ERROR', `Account dialog check failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { this.pass = null; });
    return this.pass;
  }

  private setting(): ClaudeAccountDialogSetting | undefined {
    try {
      const setting = this.deps.setting();
      this.saidConfig = null;
      return setting;
    } catch (err) {
      const error = configError(err);
      if (error !== this.saidConfig) this.deps.log('WARN', `Claude Code's account dialog is not answered: ${error}`);
      this.saidConfig = error;
      return undefined;
    }
  }

  private async runCheck(): Promise<void> {
    const setting = this.setting();
    if (setting === undefined) {
      // Taken away (or malformed): put back, it starts afresh, but what was attempted stays attempted.
      if (this.saidConfig === null) this.halted = null;
      return;
    }
    if (this.halted && this.halted.setting !== settingKey(setting)) this.halted = null;

    const terminals = this.deps.terminals();
    const live = new Set(terminals.map((terminal) => terminal.id));
    for (const id of this.seen.keys()) if (!live.has(id)) this.seen.delete(id);

    const done: Array<{ terminal: DialogTerminal; words: string; closed: boolean }> = [];
    for (const terminal of terminals) {
      if (this.stopped) break;
      const words = await this.one(terminal, setting);
      if (words !== null) done.push({ terminal, ...words });
      // Tower's other work goes between two terminals.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (done.length > 0) this.tell(done);
  }

  /** One terminal's turn. What came of it when a key was sent, for the notice; else null. */
  private async one(terminal: DialogTerminal, setting: ClaudeAccountDialogSetting): Promise<{ words: string; closed: boolean } | null> {
    const { session, agent, id } = terminal;
    const shown = peekRecognisedScreen(session, agent);
    const before = this.seen.get(id);
    const seen: Seen = before ?? { finished: false, progress: null, unfinished: 0, unreadable: 0, leftWide: null, attemptedAt: null, said: null };
    if (shown !== DIALOG) {
      if (before) this.maybeOver(terminal, before);
      // Issue #2382: Tower takes "Continue" there only right after its own Enter, inside an attempt. An attempt that
      // ended there has said so already.
      if (shown === CHOICE && !seen.finished && typeof lockedAccountConfirm(session, agent) === 'object') {
        this.seen.set(id, seen);
        this.say(terminal, seen, 'it is at the confirming screen after the dialog, which Tower answers only right after its own choice in the dialog');
      } else if (shown === CHOICE && !seen.finished && this.namesDialog(terminal)) {
        // Issue #2510: a dialog Claude Code has redrawn is not skipped without a word.
        this.seen.set(id, seen);
        if (seen.said !== UNKNOWN_LOOK) {
          this.say(terminal, seen, UNKNOWN_LOOK, 'WARN');
          this.deps.notify({
            type: NOTICE,
            title: TITLE,
            body: `${terminal.label}'s terminal shows what reads as Claude Code's account dialog, but not drawn as Codev knows it, so Tower did not answer it. Please answer it there.`,
          });
        }
      }
      return null;
    }
    this.seen.set(id, seen);
    const key = settingKey(setting);
    if (seen.finished || seen.leftWide === key) return null;
    if (seen.attemptedAt !== null && this.clock.now() - seen.attemptedAt < COME_BACK_MS) {
      seen.finished = true;
      this.say(terminal, seen, 'it came back within 10 minutes of being answered, so the choice did not hold');
      this.recordComeBack(terminal);
      return null;
    }
    if (this.halted) {
      this.say(terminal, seen, `Tower stopped answering after ${this.halted.after}, where the dialog did not close; change tower.claudeAccountDialog, or remove it and put it back, to have it answer again`);
      return null;
    }
    const answer = await (this.deps.answer ?? answerAccountDialog)(terminal, setting.accounts, seen.progress, {
      logDir: this.deps.logDir,
      clock: this.clock,
      after: this.deps.after ?? ((ms, fn) => { setTimeout(fn, ms).unref?.(); }),
      stopping: () => this.stopped,
      warn: (message) => this.deps.log('WARN', message),
    });
    return this.took(terminal, seen, answer, key);
  }

  /** Remember what an answer came to, and log it. Its words for the notice when a key was sent or it is given up. */
  private took(terminal: DialogTerminal, seen: Seen, answer: Answer, key: string): { words: string; closed: boolean } | null {
    const where = `Claude Code's account dialog in ${terminal.label} (terminal ${terminal.id})`;
    switch (answer.kind) {
      case 'attempt': {
        const closed = answer.outcome === 'closed';
        // The watch has read the input box, so this appearance is over; a new one is a dialog that came back.
        seen.finished = !closed;
        this.forget(seen);
        seen.attemptedAt = this.clock.now();
        if (!closed && !answer.byOthers) this.halted = { after: terminal.label, setting: key };
        this.deps.log(closed ? 'INFO' : 'WARN', `${where}: "${CLAUDE_ACCOUNT_DIALOG_CHOICE}" ${answer.outcome === 'stopped' ? 'not taken' : 'taken'}, outcome ${answer.outcome}: ${answer.detail}. Record: ${answer.file}`);
        return { closed, words: closed ? 'answered, and the dialog closed' : `${answer.detail}; please look at its terminal` };
      }
      case 'unfinished': {
        seen.progress = answer.progress;
        seen.unfinished++;
        const over = seen.unfinished >= TRIES;
        const record = answer.file === null ? '' : ` Record: ${answer.file}`;
        this.deps.log(over ? 'WARN' : 'INFO', `${where}: not finished before the Enter, with nothing chosen: the time ran out, or Tower's last Down had not landed yet (try ${seen.unfinished} of ${TRIES}); ${over ? 'left to a person' : 'Tower goes on at the next check'}.${record}`);
        if (over) {
          seen.finished = true;
          this.forget(seen);
          seen.attemptedAt = this.clock.now();
        }
        if (over) return { closed: false, words: 'its terminal was too slow to answer in, and nothing was chosen; please answer it there' };
        return answer.file === null ? null : { closed: false, words: 'its terminal is slow; Tower goes on at the next check' };
      }
      case 'leave':
        if (seen.progress !== null && answer.reason === 'mark-moved') {
          // Tower's attempt is over: the dialog is now somebody else's.
          seen.finished = true;
          this.forget(seen);
          seen.attemptedAt = this.clock.now();
        } else if (answer.widened) {
          if (answer.reason === 'in-use' || answer.reason === 'no-record') this.countWidening(terminal, seen);
          else seen.leftWide = key;
        }
        if (!seen.finished || answer.reason === 'mark-moved') this.say(terminal, seen, `${LEFT[answer.reason]}${answer.detail ? ` (${answer.detail})` : ''}`);
        return null;
      case 'unreadable':
        this.countWidening(terminal, seen);
        return null;
      case 'later':
        if (answer.widened) this.countWidening(terminal, seen);
        return null;
    }
  }

  /** A widening that came to nothing. After the last one the dialog is left, and the person told what helps. */
  private countWidening(terminal: DialogTerminal, seen: Seen): void {
    seen.unreadable++;
    if (seen.unreadable < TRIES) return;
    seen.finished = true;
    this.say(terminal, seen, 'its terminal is too narrow to read every choice, and making it wide for a moment did not help');
    this.deps.notify({
      type: NOTICE,
      title: TITLE,
      body: `Tower could not read every choice of Claude Code's account dialog in ${terminal.label}'s terminal, which is too narrow. Open it in a wider window, or answer it there.`,
    });
  }

  /** The counts of one appearance, at its end. */
  private forget(seen: Seen): void {
    seen.progress = null;
    seen.unfinished = 0;
    seen.unreadable = 0;
    seen.leftWide = null;
    seen.said = null;
  }

  /** The appearance is over once the input box is read again; another screen over the dialog does not end it. */
  private maybeOver(terminal: DialogTerminal, seen: Seen): void {
    const reading = readBox(boxSession(terminal.session, CLAUDE_INPUT), this.clock.now());
    if (!reading.settled || reading.box === 'none') return;
    seen.finished = false;
    this.forget(seen);
  }

  /** Whether the terminal shows a dialog of no known kind in the account dialog's words (Issue #2510). */
  private namesDialog(terminal: DialogTerminal): boolean {
    const view = terminal.session.gateScreen?.peek();
    return view ? namesAccountDialog(CLAUDE_APP, screenLines(view.term, view.rows).join('\n')) : false;
  }

  /** Why a dialog is left, once for as long as the reason stays the same. */
  private say(terminal: DialogTerminal, seen: Seen, reason: string, level: 'INFO' | 'WARN' = 'INFO'): void {
    if (seen.said === reason) return;
    seen.said = reason;
    this.deps.log(level, `Claude Code's account dialog in ${terminal.label} (terminal ${terminal.id}) is left to a person: ${reason}`);
  }

  private recordComeBack(terminal: DialogTerminal): void {
    try {
      const reading = lockedAccountDialog(terminal.session, terminal.agent);
      const view = terminal.session.gateScreen?.peek();
      const record = AccountDialogRecord.open(this.deps.logDir, terminal.id, () => this.clock.now());
      try {
        record.line(`The dialog came back${typeof reading === 'object' ? `: started as ${reading.startedAs}, logged in as ${reading.loggedInAs}` : ''}. Left to a person.`);
        if (view) record.screen('The screen', screenLines(view.term, view.rows));
      } finally {
        record.close();
      }
    } catch (err) {
      this.deps.log('WARN', `Could not record that the account dialog came back in ${terminal.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** One notice for the whole check: what needs a person first, at most {@link NAMED} agents, the rest counted. */
  private tell(done: ReadonlyArray<{ terminal: DialogTerminal; words: string; closed: boolean }>): void {
    const ordered = [...done.filter((one) => !one.closed), ...done.filter((one) => one.closed)];
    const named = ordered.slice(0, NAMED).map((one) => `${one.terminal.label}: ${one.words}.`);
    const rest = ordered.length - named.length;
    this.deps.notify({ type: NOTICE, title: TITLE, body: [...named, ...(rest > 0 ? [`And ${rest} more.`] : [])].join(' ') });
  }
}
