/**
 * What the conversation view's line path needs to know of one program's input box (Spec 2414, R8.2): an
 * input profile per harness, carried by the harness's definition (`HarnessDefinition.input`, Spec 2410's
 * seam). The reading of the box (`composer.ts`), the lines, the keys and the drafts consult it and nothing
 * else, so one line path serves Claude Code and Codex, with no branch on which program it is.
 *
 * Claude Code's profile holds the rules Spec 2141 found for it, as they were. Codex's holds what Spec
 * 2414 measured on Codex 0.177.4 (`codev/experiments/2414-codex-input-measurements/`):
 *
 *   - its box is drawn between two full-width rules, with the marker `›` and continuation rows indented two
 *     spaces (M1); the rule under it is on every located box in the captures, and a box without it is
 *     not read (the region-end false clean of `gate-profiles.ts`);
 *   - it shows itself working by "esc to interrupt", in its `Working (…)` row directly above the box until
 *     the reply streams, then in the footer under the box (M4, R4.3: each alone misses part of every turn);
 *   - its approval dialog ends "Press enter to confirm or esc to cancel", where Esc answers "No": no
 *     reading of a Codex screen is an ask, which Stop would answer (R4.6);
 *   - it draws every frame with the cursor hidden and shows it at the frame's end, but for its approval
 *     dialog, which it leaves hidden (M5);
 *   - after a resize it drew nothing for 2.0 s, a line pasted meanwhile not drawn either (M5): its box is
 *     not read until it draws again, or for 3 s (R4.4);
 *   - a paste of more than 1,000 characters shows as `[Pasted Content N chars]` (M1), and a line is always
 *     written as one paste: typed text followed by Enter is taken as a paste and the Enter as a new line
 *     (Issue #2427; R3.2);
 *   - after an unknown command its box keeps the text with the cursor at its start, where Ctrl+U takes back
 *     nothing: Clear it presses Ctrl+E first, which moves the cursor to its row's end (M2, R6.2);
 *   - it puts no stopped prompt back into its box (M4): there is no hand-back to watch for (R5.5).
 */

import {
  BOX_PLACEHOLDER,
  CODEX_BOX_PLACEHOLDER,
  CODEX_PASTE_PLACEHOLDER,
  PASTE_PLACEHOLDER,
  codexShowsAsPlaceholder,
  lineIsPasted,
} from '@cluesmith/codev-types';
import { panelOn } from '../../first-run-screens.js';
import { CLAUDE_PROFILE, CODEX_PROFILE } from '../../gate-profiles.js';
import type { GateProfile } from '../../render-gate.js';
import { COMPOSER_RULE, RESULT_ROW, STATUS_LINE } from '../live/contract.js';

/** What a reading of `none` says, for {@link InputProfile.hiddenCounts}. */
export interface NoBoxFacts {
  /** A screen only a person answers, as the render gate's classifier names it (null: none it knows). */
  screen: unknown;
  /** An ask's dialog is up. */
  ask: boolean;
}

/** One program's input box, as the line path reads it and writes to it. */
export interface InputProfile {
  /** The program's name, for refusals and the log ("Claude Code", "Codex"). */
  readonly name: string;
  /** The render gate's profile its box is classified and located with; its marker is the box's marker. */
  readonly gate: GateProfile;
  /** Whether the rows around a located box (`markerRow` to `endRow`, viewport rows) show the program working. */
  working(lines: readonly string[], markerRow: number, endRow: number): boolean;
  /** Whether the viewport's rows end in an ask's dialog that Esc cancels (counted as working). */
  askOn(lines: readonly string[]): boolean;
  /**
   * Whether a reading of no box, taken with the cursor hidden, counts: the screen is one the program
   * draws and leaves with the cursor hidden. Such a reading can only refuse. Any other hidden-cursor
   * reading is a frame being drawn.
   */
  hiddenCounts(reading: NoBoxFacts, lines: readonly string[]): boolean;
  /**
   * Whether the program shows itself working with text in its box (Codex, M4). When it does not (Claude
   * Code), a Stop on a box holding text with no sign of working is refused `box-holds-text`, since the
   * screen cannot say whether a turn runs; when it does, that box is idle and Stop is refused `not-working`.
   */
  readonly workingShownWithText: boolean;
  /** Whether a located box counts only when the row its region ends at is the rule drawn under the box. */
  readonly ruleBelowBox: boolean;
  /**
   * How long after a resize no reading counts unless the program has drawn a frame since (R4.4): what the
   * screen shows meanwhile is the old frame re-wrapped, not the box. 0: a reading counts at once.
   */
  readonly resizeQuietMs: number;
  /** The program's placeholder for a paste, alone in the box (test on text trimmed, white space runs single). */
  readonly pastePlaceholder: RegExp;
  /** A placeholder anywhere in the box (a paste's or an image's): the box holds text the screen does not show. */
  readonly boxPlaceholder: RegExp;
  /** Every line and draft is written as one bracketed paste, whatever its length (Codex, R3.2); else only when `lineIsPasted`. */
  readonly alwaysPasted: boolean;
  /** Whether the box may show `text`, written by the line path, as {@link pastePlaceholder} rather than as the text. */
  shownAsPlaceholder(text: string): boolean;
  /** The keys Clear it presses before Ctrl+U and the rest (`clearKeys`): Codex's Ctrl+E (R6.2). */
  readonly clearLead: readonly string[];
  /**
   * Clear it, and a take that empties the box, need the cursor only on the box's last row, not past its
   * text: {@link clearLead} moves it to the row's end. Otherwise they need it past the text (Claude Code).
   */
  readonly clearNeedsLastRow: boolean;
  /** The program may put a stopped prompt back into its box: after a Stop, the box is watched for it (Spec 2141 R7.3). */
  readonly handBack: boolean;
}

/**
 * The last row of Claude Code's ask dialogs (Spec 2141 R9.6): "Esc to cancel" (2.1.340's permission footer
 * ends with it, 2.1.345 draws "Esc to cancel · Tab to amend" and, for a question, "↑/↓ to navigate · enter
 * to select · esc to cancel"). Contract facts, checked per release.
 */
const ASK_FOOTER = /\besc to cancel\b/iu;

/** What names an ask's dialog above that footer: a permission, a plan; a question's footer itself. */
const ASK_WORDS: readonly RegExp[] = [/^\s*Do you want to /u, /^\s*Would you like to proceed\?/iu];
const QUESTION_FOOTER = /\benter to select\b/iu;

/** The footer Claude Code and Codex both draw under their box while they work (Spec 2141 detail 9; Spec 2414 M4). */
const WORKING_FOOTER = /\besc to interrupt\b/iu;

/** Whether the viewport's rows end in one of Claude Code's ask dialogs. */
function claudeAskOn(lines: readonly string[]): boolean {
  const shown = lines.filter(line => line.trim() !== '');
  const last = shown.at(-1);
  if (last === undefined || !ASK_FOOTER.test(last)) return false;
  return QUESTION_FOOTER.test(last) || shown.some(line => ASK_WORDS.some(words => words.test(line)));
}

/**
 * Whether the rows around a located box show Claude Code working: the spinner's status line directly
 * above the box (skipping its top rule, empty rows and the tip hanging from the status line), or "esc to
 * interrupt" in the footer under it.
 */
function claudeWorking(lines: readonly string[], markerRow: number, endRow: number): boolean {
  if (lines.slice(endRow).some(line => WORKING_FOOTER.test(line))) return true;
  for (let row = markerRow - 1; row >= 0; row -= 1) {
    const line = lines[row];
    if (line.trim() === '' || RESULT_ROW.test(line) || (row === markerRow - 1 && COMPOSER_RULE.test(line))) continue;
    return STATUS_LINE.test(line);
  }
  return false;
}

/** Claude Code (Spec 2141, as it was). */
export const CLAUDE_INPUT: InputProfile = Object.freeze({
  name: 'Claude Code',
  gate: CLAUDE_PROFILE,
  working: claudeWorking,
  askOn: claudeAskOn,
  // Claude Code draws its dialogs (an ask, a first-run screen, the account dialog) and most panels with the
  // cursor hidden and leaves it hidden while they wait.
  hiddenCounts: (reading: NoBoxFacts, lines: readonly string[]) => reading.screen !== null || reading.ask || panelOn(lines),
  // Claude Code draws no sign of working while its box holds text (Spec 2141, measured).
  workingShownWithText: false,
  ruleBelowBox: false,
  resizeQuietMs: 0,
  pastePlaceholder: PASTE_PLACEHOLDER,
  boxPlaceholder: BOX_PLACEHOLDER,
  alwaysPasted: false,
  shownAsPlaceholder: lineIsPasted,
  clearLead: Object.freeze([]),
  clearNeedsLastRow: false,
  handBack: true,
});

const CTRL_E = '\x05';

/** Codex's status row while a turn runs and before its reply streams: `• Working (0s • esc to interrupt)` (M4). */
const CODEX_WORKING_ROW = /^\s*\S\s+Working\b.*\besc to interrupt\b/u;

/**
 * Whether the rows around a located box show Codex working (R4.3): "esc to interrupt" in the footer under
 * the box (while the reply streams), or its `Working` row as the nearest row above the box (before it
 * streams), skipping the box's top rule and empty rows. Measured on 0.177.4: the footer lacks it until the
 * reply streams, and the `Working` row goes once it does.
 */
function codexWorking(lines: readonly string[], markerRow: number, endRow: number): boolean {
  if (lines.slice(endRow).some(line => WORKING_FOOTER.test(line))) return true;
  for (let row = markerRow - 1; row >= 0; row -= 1) {
    const line = lines[row];
    if (line.trim() === '' || (row === markerRow - 1 && COMPOSER_RULE.test(line))) continue;
    return CODEX_WORKING_ROW.test(line);
  }
  return false;
}

/** Codex's approval dialog (Spec 2414, M1): its question above, its footer as its last row. */
const CODEX_APPROVAL_WORDS = /^\s*Would you like to /u;
const CODEX_APPROVAL_FOOTER = /^\s*Press enter to confirm or esc to cancel\s*$/u;

/** Whether the viewport's rows end in Codex's approval dialog. */
function codexApprovalOn(lines: readonly string[]): boolean {
  const shown = lines.filter(line => line.trim() !== '');
  const last = shown.at(-1);
  return last !== undefined && CODEX_APPROVAL_FOOTER.test(last) && shown.some(line => CODEX_APPROVAL_WORDS.test(line));
}

/** Codex (Spec 2414, measured on 0.177.4). */
export const CODEX_INPUT: InputProfile = Object.freeze({
  name: 'Codex',
  gate: CODEX_PROFILE,
  working: codexWorking,
  // R4.6: never. Codex's approval footer also ends in "esc to cancel", and Esc there answers "No".
  askOn: () => false,
  hiddenCounts: (_reading: NoBoxFacts, lines: readonly string[]) => codexApprovalOn(lines),
  // M4: "esc to interrupt" shows during a turn whether the box is empty or holds text.
  workingShownWithText: true,
  ruleBelowBox: true,
  // M5: 2.0 s of nothing drawn after a resize, measured once; 3 s bounds how long a look holds the lock.
  resizeQuietMs: 3000,
  pastePlaceholder: CODEX_PASTE_PLACEHOLDER,
  boxPlaceholder: CODEX_BOX_PLACEHOLDER,
  alwaysPasted: true,
  // M1: a paste of more than 1,000 characters shows as `[Pasted Content N chars]`.
  shownAsPlaceholder: codexShowsAsPlaceholder,
  // Ctrl+E (M2): from the cursor anywhere on the last row to its end, where Ctrl+U starts.
  clearLead: Object.freeze([CTRL_E]),
  clearNeedsLastRow: true,
  handBack: false,
});
