/**
 * What Tower says about an agent's held mail, and when it calls that mail stuck.
 *
 * Two readers share it, so they cannot tell a person two different things about one hold: the owner
 * notice ("Message delivery is STUCK for …", sent by `mailbox-wiring.ts`) and the Stuck item (Spec
 * 2294, `stuck.ts`). Each hold's words are in two parts, what Tower found (`why`) and what a person
 * does (`action`); the notice prints both after its heading, the item carries them as two fields.
 *
 * It takes the facts and reads nothing: `holdFactsFor` in `mailbox-wiring.ts` gathers them from
 * Tower's registry and screens. It imports neither of its readers.
 */

import path from 'node:path';
import type { NoSessionFacts } from '@cluesmith/codev-types';
import {
  dialogOfDetail,
  firstRunWords,
  formatVerdict,
  isUnverifiableVerdict,
  isUnverifiedScreen,
  NO_INPUT_BOX,
  noSessionHold,
  OLD_SESSION_PROCESS,
  OPEN_PANEL_REMEDY,
  recognisedScreenKeys,
  REDRAW_REMEDY,
  TOWER_FRAME_DETAIL,
  TOWER_FRAME_REMEDY,
  type NoSessionHold,
} from '@cluesmith/codev-sdk/hold-verdict';
import { noProfileCauses, noProfileHold } from './gate-profiles.js';
import type { HeldOwnerNoticeInfo } from './mailbox-delivery.js';
import type { OthersAtScreen } from './recognised-screen.js';

/** Why an agent's mail is held, with the facts of Tower's registry and screens that word it. */
export interface HoldFacts extends Pick<HeldOwnerNoticeInfo, 'toAgent' | 'reason' | 'detail'> {
  /** Issue #1897: the held agent is an architect (its notice then goes to the workspace's front door). */
  recipientKind?: 'architect' | 'builder';
  /** Issue #2182: what Tower's registry says of a recipient held `no-live-pty`; needed for that hold. */
  session?: NoSessionFacts;
  /** Issue #2214: no input box on its screen for a while (`noInputBoxFor`). */
  noInputBox?: boolean;
  /** Issue #1897: its session process predates Issue #2234's fix (`predatesOutputFixFor`). */
  predatesOutputFix?: boolean;
}

/** The facts of one owner notice. */
export type OwnerNotice = HeldOwnerNoticeInfo & HoldFacts & { workspacePath: string; othersAtScreen?: OthersAtScreen };

/**
 * Whether Tower calls this hold stuck, once it has lasted the reporting time: the one rule the owner
 * notice and the Stuck item share.
 *
 * - **An architect's** is stuck only when Tower cannot verify its screen (Issue #1897), finds it at
 *   a dialog a person must answer (Issue #2286), or finds one of Tower's own messages left on its
 *   input line (Issue #2427): a draft, an input settle or a redraw in progress clears by itself, and
 *   a person typing is never reported. A message Tower left there does not clear by itself.
 * - **With no running session**, only a builder whose listed session ended without being stopped is
 *   (Issue #2182): a stopped builder's hold is by design, and any other recipient waits to run again.
 * - **Any other** hold of that age is.
 */
export function isStuckHold(hold: HoldFacts): boolean {
  if (hold.recipientKind === 'architect') {
    return isUnverifiedScreen(hold.detail) || dialogOfDetail(hold.detail) !== null || hold.detail === TOWER_FRAME_DETAIL;
  }
  return hold.reason !== 'no-live-pty' || sessionHold(hold).stuck;
}

/** What Tower found, the words that join the two in a notice, and what a person does about it. */
export interface HoldWords {
  why: string;
  lead: string;
  action: string;
}

/**
 * The words for a hold Tower calls stuck ({@link isStuckHold}). `why` is worded to follow a heading
 * that names the verdict; at a screen Tower recognises, that heading holds the screen's own words.
 */
export function holdWords(hold: HoldFacts): HoldWords {
  if (hold.reason === 'no-live-pty') {
    const words = sessionHold(hold);
    return { why: words.state, lead: '. Remedy: ', action: `${words.remedy.replace(/^Remedy: /, '')}; 'afx inbox' inspects the queue.` };
  }
  if (dialogOfDetail(hold.detail) !== null) {
    // Issue #2146: the gate positively identified a Claude Code dialog that waits for a choice,
    // and the heading names it. Enter or Esc there chooses for the person (on the account dialog, both
    // end the session), so this names no key, no command that writes to the terminal, and no
    // way to force one: Tower refuses them there, and the person chooses.
    return {
      why:
        'Only a person can choose, in its terminal; delivery resumes by itself once they have. ' +
        `${recognisedScreenKeys(hold.detail)}`,
      lead: ' Remedy: ',
      action: "open its terminal (the dashboard, or 'afx attach') and let the person choose there.",
    };
  }

  if (firstRunWords(hold.detail) !== null) {
    // Spec 2104 (F1): the gate positively identified a harness first-run screen, and the heading
    // already names it (formatVerdict renders its words). Only a person answers it; no command an
    // agent may run answers it for them. Like the two branches below, it names no command that
    // writes to that terminal.
    return {
      why: 'Only a person can answer that, in its terminal; delivery resumes by itself once it is answered.',
      lead: ' Remedy: ',
      action: "open its terminal (the dashboard, or 'afx attach') and answer it there.",
    };
  }
  if (hold.detail === TOWER_FRAME_DETAIL) {
    // Issue #2427: the input line starts with a message Tower delivered to this agent: left there
    // unsubmitted, or put back by the app. Nobody is typing, so nothing clears it by itself. Worded to
    // stand alone: the Stuck card and one notice form show it with no heading that names the hold.
    // Tower sends no key there (the architect's ruling): Enter would submit whatever else is on the
    // line too, and a person may be about to act on it. A person looks and submits or clears it.
    // `afx interrupt` is not named: it ends the agent's turn.
    return {
      why:
        "One of Tower's own messages is on its input line, not submitted: left there after its Enter, or " +
        'put back by the app. No person is typing it, so it does not clear by itself. That message is ' +
        'reported as not submitted.',
      lead: ' Remedy: ',
      action: `${TOWER_FRAME_REMEDY}. 'afx inbox' inspects the queue.`,
    };
  }
  if (hold.detail === 'user-text') {
    // The SAFE hold: the classifier positively identified a draft or menu in the composer.
    //
    // This branch names NO command that touches the terminal, deliberately — not even hedged
    // with "only if you are sure". An operator reading a notice headed "delivery is STUCK"
    // treats the remedy line as the instruction, and the person at that composer is mid-thought
    // by definition of this verdict. The #1583 loop was aggravated by exactly that: an operator
    // followed an `afx interrupt` suggestion out of this notice. A hedge is not a safeguard
    // when the surrounding text reads as an incident.
    return {
      why:
        'Its composer has been OCCUPIED that whole time — a draft or an open menu is on ' +
        'the line, which usually means a human is working there, and delivery resumes by itself ' +
        'the moment the line clears.',
      lead: ' Remedy: ',
      action:
        `usually none — let it clear. 'afx inbox' inspects the queue (metadata only, ` +
        `never bodies) if you want to see what is waiting, and talking to whoever is at that ` +
        `terminal is the only other thing worth doing.`,
    };
  }
  if (!isUnverifiableVerdict(hold.reason, hold.detail) && hold.detail) {
    // The OTHER self-clearing holds — `recent-input` (Issue #1473) and `composer-redraw`
    // (Issue #1664). Neither is a draft, so the `user-text` wording above would be wrong; but
    // both clear by themselves, so the defect wording below is worse than wrong — it tells the
    // owner the mail will NEVER deliver and hands them `afx interrupt`, which kills the turn of
    // an agent that is merely working, or wipes the line of someone who is merely typing.
    //
    // This branch used to not exist: the test was `if (info.detail || …)`, so every detail but
    // `user-text` fell into the defect arm. That was already wrong for `recent-input` before
    // this issue added a second self-clearing value to the same arm (CMAP round 3 — codex). The
    // routing question is exactly the one `isUnverifiableVerdict` answers, so it is asked here
    // rather than restated as a list of names that the next detail will silently fall out of.
    //
    // Like the `user-text` branch, this one deliberately names NO command that touches the
    // terminal. A notice headed "delivery is STUCK" reads as an incident, and an operator takes
    // its remedy line as the instruction (the #1583 loop was aggravated by exactly that).
    const because =
      hold.detail === 'recent-input'
        ? `the terminal keeps RECEIVING INPUT — keystrokes, clicks, or an interrupt/escape write ` +
          `— and delivery pauses for a fraction of a second after each one`
        : `the composer keeps being REPAINTED — a turn ending, a rotating placeholder, a resize ` +
          `— and delivery pauses for a fraction of a second after each redraw`;
    return {
      why:
        `Its composer is EMPTY and the gate can read it fine: ${because}. This clears by ` +
        `itself, so a hold this old means the activity has been essentially continuous — someone ` +
        `typing steadily, or something emitting on every repaint.`,
      lead: ' Remedy: ',
      action:
        `usually none — delivery resumes on its own. 'afx inbox' inspects the queue ` +
        `(metadata only, never bodies); if it truly never clears, what to look at is whatever ` +
        `keeps touching that terminal, not the composer.`,
    };
  }
  if (hold.noInputBox === true) {
    // Issue #2214: what Tower knows of that screen, and what a person does about each thing it may
    // be. It names no command that writes to that terminal, and no interrupt, which would end the
    // builder's turn and leave an open panel open. Issue #1897: for a session process older than
    // #2234's fix, whose copy Tower rebuilds from its replay, the words that say so and its remedy.
    return noInputBoxWords(hold.predatesOutputFix === true);
  }
  if (hold.recipientKind === 'architect' && isUnverifiedScreen(hold.detail)) {
    // Issue #1897: an architect's hold on a screen Tower cannot verify. Opening its terminal makes the
    // app redraw; an interrupt would end the architect's turn, so none is named. An old session
    // process's redraw would be cut, so its own words.
    if (hold.predatesOutputFix === true) return noInputBoxWords(true);
    return {
      why:
        `Tower finds no input box on its copy of that architect's screen, so the held messages ` +
        `do not deliver on their own.`,
      lead: ' Remedy: ',
      action: `${REDRAW_REMEDY}. 'afx inbox' inspects the queue.`,
    };
  }
  if (hold.reason === 'no-profile') {
    // Issue #2083: no profile matches the app, so the gate never reads its screen at all. Nothing
    // at the terminal changes that — `afx interrupt` only ends the builder's turn — so this names
    // what does, for each of the two causes. The owner notice reaches builders only (architect
    // rows get none).
    return { why: noProfileHold(null), lead: ': ', action: `${noProfileCauses('builder')}. 'afx inbox' inspects the queue.` };
  }
  if (isUnverifiableVerdict(hold.reason, hold.detail)) {
    // The DEFECT class: the gate could not verify the composer at all, so nothing will clear
    // this without intervention. An interrupt is an Esc, which ends the session at some dialogs, and
    // the gate does not know this screen: so a person looks first, and the interrupt is named only
    // for a screen they have seen to be the normal input box (Issue #2286).
    return {
      why:
        `The render gate CANNOT VERIFY that composer — this is not a busy human, it is a ` +
        `classifier that cannot find a bounded composer region, so the held messages will never deliver on ` +
        `their own. Usual causes: a panel or dialog open in the app, a drifted TUI profile, a torn/mid-repaint ` +
        `frame, or Tower's terminal dimensions diverging from the real PTY (Issue #1482).`,
      lead: ' Remedy: ',
      action:
        `look at its terminal before any key or interrupt: ${OPEN_PANEL_REMEDY}; only if the app shows its ` +
        `normal input box, resizing the viewer forces a repaint and 'afx interrupt ${hold.toAgent}' clears a stuck ` +
        `composer. 'afx inbox' inspects the queue.`,
    };
  }
  return {
    why:
      `Its composer never classifies as a ready prompt, so nothing is being delivered ` +
      `(cron nudges included).`,
    lead: ' Remedy: ',
    action:
      `run 'afx inbox' to inspect; look at its terminal before any key or interrupt, and only if the app ` +
      `shows its normal input box, 'afx interrupt ${hold.toAgent}' clears a stuck composer.`,
  };
}

/** Issue #2214: the words for a screen with no input box on it for a while; Issue #1897: for an old session process. */
function noInputBoxWords(oldSessionProcess: boolean): HoldWords {
  const { found, action } = oldSessionProcess ? OLD_SESSION_PROCESS : NO_INPUT_BOX;
  return { why: found, lead: '. ', action: `${action}. 'afx inbox' inspects the queue.` };
}

/**
 * Human-readable notice body (metadata only — never the starved messages' contents).
 *
 * TWO notices, not one (Issue #1482). The old single body said "its composer never classifies
 * as a ready prompt" and offered `afx interrupt` for every hold, which is wrong advice in the
 * commonest case: when the detail is `user-text` a human is sitting at that composer with a
 * draft, and interrupting them is the last thing the owner should do. The gate has always
 * known which case it is; now the row carries it, so the notice can say it.
 *
 * The `streak` — how many consecutive gate checks re-confirmed the same verdict — is what
 * separates "held ~7m" (which could be one unlucky sample) from "held ~7m, re-confirmed across
 * 41 checks" (which cannot be).
 *
 * Exported for unit testing. This text is operator-facing INSTRUCTIONS during an incident, and
 * it went un-asserted long enough to ship a remedy line naming `afx interrupt` at a composer a
 * human was actively typing in. Prose that tells someone what to do to a live terminal is
 * behaviour, and gets tested like behaviour.
 */
export function formatOwnerNoticeBody(info: OwnerNotice): string {
  const mins = Math.max(1, Math.round(info.ageMs / 60_000));
  const plural = info.heldCount === 1 ? 'message' : 'messages';
  if (info.reason === 'no-live-pty') return noSessionNoticeBody(info, mins, plural);
  const confirmed = info.streak > 1 ? `, re-confirmed across ${info.streak} consecutive gate checks` : '';
  const head =
    `Message delivery is STUCK for ${info.recipientKind ?? 'builder'} '${info.toAgent}' @ ${path.basename(info.workspacePath)}. ` +
    `${info.heldCount} ${plural} held ~${mins}m (${formatVerdict(info.reason, info.detail)}${confirmed}).`;

  const { why, lead, action } = holdWords(info);
  const dialog = dialogOfDetail(info.detail);
  const others = dialog === null ? '' : othersAtScreenWords(dialog === 'account', info.othersAtScreen);
  return `${head} ${why}${others}${lead}${action}`;
}

/** The sdk's words for a `no-live-pty` hold (Issue #2189: `afx status` words the same hold with them). */
function sessionHold(hold: HoldFacts): NoSessionHold {
  if (hold.session === undefined) {
    throw new Error(`owner notice about ${hold.toAgent}: a no-live-pty hold needs its session facts`);
  }
  if (hold.session.kind === 'builder' && hold.session.resume === null) {
    throw new Error(`owner notice about builder ${hold.toAgent}: its session facts carry no resume command`);
  }
  return noSessionHold(hold.session);
}

/**
 * The owner notice for mail held `no-live-pty` (Issue #2182). The builder has no running session,
 * so nothing at a terminal delivers it, and `afx interrupt` (there is no session to interrupt) is
 * never named. A stopped builder's hold is by design: said once, as held until it is resumed, and
 * not as stuck. A builder whose listed session is not running was never stopped, so that is the
 * stuck case, with the same remedy. A recipient that is not a builder (a shell) has no resume
 * command: it is told what holds the mail, that nothing delivers it until it runs again, and where
 * to read or dismiss it.
 */
function noSessionNoticeBody(info: OwnerNotice, mins: number, plural: string): string {
  const held = `${info.heldCount} ${plural} held ~${mins}m (no-live-pty)`;
  const words = sessionHold(info);
  const kind = info.session?.kind;
  if (kind !== 'builder') {
    const who = kind === 'shell' ? `shell '${info.toAgent}'` : `'${info.toAgent}'`;
    return (
      `Messages for ${who} @ ${path.basename(info.workspacePath)} are ${words.state}. ${held}. ` +
      `It is not a builder, so there is no resume command. ${words.remedy}.`
    );
  }
  const where = `builder '${info.toAgent}' @ ${path.basename(info.workspacePath)}`;
  if (!words.stuck) {
    return (
      `Messages for ${where} are ${words.state}. ${held}. ` +
      `Nothing is stuck: a stopped builder's messages are kept and delivered when it runs again, ` +
      `and this is said once. ${words.remedy}. 'afx inbox' lists what is waiting.`
    );
  }
  const { why, lead, action } = holdWords(info);
  return `Message delivery is STUCK for ${where}. ${held}. ${why}${lead}${action}`;
}

/**
 * Who else shows the dialog now (Issue #2146), as a sentence for the owner notice: the agents of
 * the same workspace by name, the rest of the machine as a count only. For the account dialog the
 * cause is the machine's login, so it says so whenever others show it. Empty when not counted.
 */
function othersAtScreenWords(account: boolean, others: OthersAtScreen | undefined): string {
  if (others === undefined) return '';
  const { sameWorkspace, elsewhere } = others;
  if (sameWorkspace.length === 0 && elsewhere === 0) return ' No other session on this machine shows it now.';
  const parts: string[] = [];
  if (sameWorkspace.length > 0) parts.push(`in this workspace, ${sameWorkspace.map((a) => `'${a}'`).join(', ')}`);
  if (elsewhere > 0) parts.push(`${elsewhere} ${elsewhere === 1 ? 'session' : 'sessions'} in other workspaces or terminals`);
  const cause = account
    ? ": the cause is machine-wide (this machine's Claude Code login changed), and each needs a person's choice"
    : '';
  return ` Others on this machine show it too: ${parts.join('; ')}${cause}.`;
}
