/**
 * The turn's mark (Spec 2136, R6.3): where in Tower's screen mirror the current turn begins.
 *
 * When the reporter reports a turn's start, the mirror is read and the turn's prompt, as Claude Code
 * echoes it above the input box, is marked with an xterm marker, which follows the row as the screen
 * scrolls and is disposed when the row leaves the scrollback. The turn's rows are the marked row and
 * every row below it.
 *
 * Why the prompt and not the row just above the input box: on Claude Code 2.1.340 that row is an empty
 * row when the turn starts, and the reply's bullet is later drawn above it, on the spinner's row
 * (every capture). The spec names the marked row "the turn's prompt, or the spinner below it"; the
 * prompt is the one of the two that stays put. It is found as the nearest row above the input box's
 * top rule that starts with the composer's marker, with nothing between them but what a turn's start
 * draws (the prompt's own indented rows, the spinner line, its `⎿ Tip` rows, empty rows). A bullet or a
 * finished turn's line in between means the screen does not show this turn's prompt yet: no mark.
 *
 * The marker's argument is relative to the cursor, so its offset is the target line minus the cursor's
 * line (`baseY + cursorY`), both from the frame the prompt was found in, with nothing fed between.
 */

import type { IMarker, Terminal as HeadlessTerminal } from '@xterm/headless';
import { CLAUDE_PROFILE } from '../../gate-profiles.js';
import { bufferLines, isLocated, locateComposerRegion } from '../../render-gate.js';
import type { BoldAt } from './extract.js';
import type { ScreenView, SessionScreen } from '../../../../terminal/session-screen.js';
import { COMPOSER_MARKER, COMPOSER_RULE, REPLY_INDENT, STATUS_LINE, isWholeFrame } from './contract.js';

/** A turn's mark: the marker, and the mirror generation it was set in. */
export interface TurnMark {
  screen: SessionScreen;
  marker: IMarker;
  seedGeneration: number;
  redrawGeneration: number;
}

/** Why no mark was set. */
export type NoMark = 'disposed' | 'alternate' | 'part-frame' | 'no-input-box' | 'no-prompt' | 'marker-refused';

/** The turn's rows in a reading: from `start`, or none when the mark cannot be trusted. */
export type TurnRows = { start: number; markGone: boolean } | null;

/**
 * Mark the turn's prompt in a mirror just read (`screen.read()`), synchronously: nothing may be fed
 * between the read and this call.
 */
export function markTurn(screen: SessionScreen, view: ScreenView): TurnMark | NoMark {
  if (screen.isDisposed) return 'disposed';
  const term = view.term;
  const buffer = term.buffer.active;
  if (buffer.type !== 'normal') return 'alternate';
  if (!isWholeFrame(screen.cursorHidden)) return 'part-frame';
  const located = locateComposerRegion(term, view.rows, CLAUDE_PROFILE);
  if (!isLocated(located)) return 'no-input-box';
  let rule = -1;
  for (let i = located.markerRow - 1; i >= 0; i -= 1) {
    if (COMPOSER_RULE.test(located.lines[i])) {
      rule = located.top + i;
      break;
    }
  }
  if (rule === -1) return 'no-input-box';
  const prompt = findPrompt(term, rule);
  if (prompt === null) return 'no-prompt';
  const marker = term.registerMarker(prompt - (buffer.baseY + buffer.cursorY));
  if (marker === undefined) return 'marker-refused';
  if (marker.line !== prompt) {
    marker.dispose();
    return 'marker-refused';
  }
  return { screen, marker, seedGeneration: screen.seedGeneration, redrawGeneration: screen.redrawGeneration };
}

/** The buffer line of this turn's prompt above the input box's top rule at `rule`, or null. */
function findPrompt(term: HeadlessTerminal, rule: number): number | null {
  const buffer = term.buffer.active;
  for (let line = rule - 1; line >= 0; line -= 1) {
    const row = buffer.getLine(line)?.translateToString(true).trimEnd() ?? '';
    if (COMPOSER_MARKER.test(row)) return line;
    if (row === '' || row.startsWith(' ') || STATUS_LINE.test(row)) continue;
    return null;
  }
  return null;
}

/** Whether a mark still belongs to this mirror's current drawing: no seed, erase, reset or resize since. */
export function markCurrent(mark: TurnMark, screen: SessionScreen): boolean {
  return mark.screen === screen
    && !screen.isDisposed
    && mark.seedGeneration === screen.seedGeneration
    && mark.redrawGeneration === screen.redrawGeneration;
}

/**
 * The turn's rows in a reading of `screen` (R6.3): from the mark's line; from the top when the mark
 * has left the scrollback (every row there was drawn after it); null when there is no mark, the
 * mirror was seeded, erased, reset or resized since it was set, or the mirror shows the alternate
 * screen.
 */
export function turnRows(mark: TurnMark | null, screen: SessionScreen, view: ScreenView): TurnRows {
  if (mark === null || !markCurrent(mark, screen)) return null;
  if (view.term.buffer.active.type !== 'normal') return null;
  if (mark.marker.isDisposed || mark.marker.line < 0) return { start: 0, markGone: true };
  return { start: mark.marker.line, markGone: false };
}

/** The mirror's rows for extraction: the whole normal buffer, right-trimmed. */
export function mirrorRows(view: ScreenView): string[] {
  return bufferLines(view.term);
}

/** What each of the mirror's rows draws bold from column 2, where a block's text starts (`extract.ts`). */
export function mirrorBold(view: ScreenView): BoldAt {
  const buffer = view.term.buffer.active;
  return at => {
    const line = buffer.getLine(at);
    let bold = '';
    for (let x = REPLY_INDENT; line !== undefined && x < line.length; x += 1) {
      const cell = line.getCell(x);
      if (cell === undefined || cell.isBold() === 0) break;
      if (cell.getWidth() > 0) bold += cell.getChars() || ' ';
    }
    return bold.trimEnd();
  };
}
