/**
 * The words the view says of the agent's program (Spec 2410, R7.8): wherever it names the program (the
 * start-up card, the misfit banner, the waiting card, the "not checked against" note, a reply's label, the
 * thinking and compaction notes), a Codex tab says "Codex" and a Claude Code tab's words are as they were.
 *
 * One set per harness in the types package's table, by the same id. The view is given its tab's harness;
 * one not told it (a host or test drawing the view bare, as before Spec 2410) says Claude Code's words,
 * which were the view's only ones.
 */

import { createContext } from 'react';
import { conversationHarness, type ConversationHarness } from '@cluesmith/codev-types';

export interface ProgramWords {
  /** The harness's row in the types package's table. */
  harness: Readonly<ConversationHarness>;
  /** A reply's label. */
  replyLabel: string;
  /** What an opened thought says of its text. */
  thoughtNote: string;
  /** What an opened compaction says while it holds no summary. */
  compactionNote: string;
  /** The start-up card's text: the session has no record yet. */
  startup: string;
}

export const CLAUDE_STARTUP_TEXT =
  'No conversation yet. If Claude Code is asking something as it starts (trusting this folder, signing in), answer it in the terminal.';

/** R7.6: one text for every cause, naming the one-time setup. */
export const CODEX_STARTUP_TEXT =
  "No conversation yet. If Codex is asking something in the terminal, answer it there. The conversation shows here from Codex's first prompt, for agents started after Codev's reporter was set up for Codex: run afx codex-view once in a terminal and trust it in Codex.";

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
  startup: CLAUDE_STARTUP_TEXT,
};

export const CODEX_WORDS: ProgramWords = {
  harness: row('codex'),
  replyLabel: 'Codex',
  thoughtNote: "Codex's thinking is not shown here.",
  // R6.6: a Codex compaction's summary never leaves Tower.
  compactionNote: "Codex's summary of the conversation so far is not shown here.",
  startup: CODEX_STARTUP_TEXT,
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
