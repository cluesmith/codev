/**
 * The words the view says of the agent's program (Spec 2410, R7.8): wherever it names the program (the
 * start-up card, the misfit banner, the waiting card, the "not checked against" note, a reply's label, the
 * thinking and compaction notes, and the box's notices: Spec 2414, R2.2), a Codex tab says "Codex" and a
 * Claude Code tab's words are as they were.
 *
 * With them, the few rules of the box that are the program's own (Spec 2414): the note on a line that goes
 * as a paste, which draft stays in the page, how a sent line is matched in the record, which commands
 * open a menu in the terminal, and whether a line stopped before the program recorded it comes back from
 * the record. Claude Code's are never applied to another program.
 *
 * One set per harness in the types package's table, by the same id. The view is given its tab's harness;
 * one not told it (a host or test drawing the view bare, as before Spec 2410) says Claude Code's words,
 * which were the view's only ones.
 */

import { createContext } from 'react';
import {
  codexShowsAsPlaceholder,
  conversationHarness,
  lineIsPasted,
  menuCommand,
  type ConversationHarness,
  type ConversationReporterCase,
} from '@cluesmith/codev-types';

export interface ProgramWords {
  /** The harness's row in the types package's table. */
  harness: Readonly<ConversationHarness>;
  /** A reply's label. */
  replyLabel: string;
  /** What an opened thought says of its text. */
  thoughtNote: string;
  /** What an opened compaction says while it holds no summary. */
  compactionNote: string;
  /** The start-up card's text, the session having no record yet, for the case Tower gives (null: none). */
  startup(reporter: ConversationReporterCase | null): string;
  /** The note above the box for a line that goes as a paste, or null when there is none to say (Spec 2414, R2.2). */
  pastedNote(text: string): string | null;
  /**
   * Whether a draft put into the program's box would show there only as a placeholder, so it stays in the
   * page (Issue #2260; Spec 2414, R7.2).
   */
  staysAsPlaceholder(text: string): boolean;
  /** Whether a sent line may be recorded as the program's paste placeholder, not its text (Spec 2414, R3.7). */
  matchesAsPaste(text: string): boolean;
  /**
   * The bare command whose menu would open in the terminal, so the line is not sent (Spec 2136, R10.2), or
   * null. Spec 2414, R3.4: none for Codex, whose `/` lines go as written.
   */
  menuCommand(text: string): string | null;
  /**
   * A line stopped before the program recorded it comes back to the page's box from the record (Spec 2414,
   * R5.4): the program hands nothing back on its own. False for Claude Code, whose box hands a stopped line
   * back (Spec 2141, R7.3).
   */
  returnsStopped: boolean;
}

export const CLAUDE_STARTUP_TEXT =
  'No conversation yet. If Claude Code is asking something as it starts (trusting this folder, signing in), answer it in the terminal.';

/** Spec 2410 (R7.6): a Codex agent's start-up card says only the case that holds for it. */
export const CODEX_STARTUP_TEXTS: Readonly<Record<ConversationReporterCase, string>> = {
  launched: "No conversation yet. If Codex is asking something in the terminal, answer it there. The conversation shows here from Codex's first prompt.",
  'not-set-up': "If Codex is asking something in the terminal, answer it there. Codev's reporter is not set up for Codex, so this agent's conversation does not show here. Run afx codex-view once in a terminal and trust it in Codex. Agents started after that show their conversation.",
  'set-up-since': "If Codex is asking something in the terminal, answer it there. This agent was started before Codev's reporter was set up, so its conversation does not show here. Agents started from now on show theirs.",
};

function row(id: string): Readonly<ConversationHarness> {
  const found = conversationHarness(id);
  if (found === null) throw new Error(`the view has words for ${id}, which the types package's table does not hold`);
  return found;
}

export const CLAUDE_WORDS: ProgramWords = {
  harness: row('claude'),
  replyLabel: 'Claude',
  thoughtNote: 'Claude Code records no thinking text, only how long it took.',
  compactionNote: 'The summary is not in the record yet.',
  startup: () => CLAUDE_STARTUP_TEXT,
  pastedNote: text => (lineIsPasted(text) ? 'Reaches Claude Code as pasted text' : null),
  staysAsPlaceholder: lineIsPasted,
  matchesAsPaste: lineIsPasted,
  menuCommand,
  returnsStopped: false,
};

export const CODEX_WORDS: ProgramWords = {
  harness: row('codex'),
  replyLabel: 'Codex',
  thoughtNote: "Codex's thinking is not shown here.",
  // R6.6: a Codex compaction's summary never leaves Tower.
  compactionNote: "Codex's summary of the conversation so far is not shown here.",
  // A Tower that names no case (none does that serves Codex today) gets the case that asks for the setup.
  startup: reporter => CODEX_STARTUP_TEXTS[reporter ?? 'not-set-up'],
  // Codex records the line's text, never its paste placeholder (M3): nothing to say of it, nothing to match.
  pastedNote: () => null,
  staysAsPlaceholder: codexShowsAsPlaceholder,
  matchesAsPaste: () => false,
  menuCommand: () => null,
  // R5.4: Codex neither records nor puts back a line stopped before its prompt is recorded (M4).
  returnsStopped: true,
};

/** Every harness's words, by its id. */
export const PROGRAM_WORDS: Readonly<Record<string, ProgramWords>> = { claude: CLAUDE_WORDS, codex: CODEX_WORDS };

/** The words for harness `id`; Claude Code's for a view not told its harness. */
export function programWords(id: string | null | undefined): ProgramWords {
  if (id === null || id === undefined) return CLAUDE_WORDS;
  if (!Object.hasOwn(PROGRAM_WORDS, id)) throw new Error(`the view has no words for the harness ${id}`);
  return PROGRAM_WORDS[id];
}

/** The words of the view's tab, for the cards and items it draws. */
export const ProgramContext = createContext<ProgramWords>(CLAUDE_WORDS);
