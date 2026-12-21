/**
 * Spec 2303: the kept log of Attention items and requests, as Tower answers it and `afx attention
 * history --json` writes it. Every time is ISO 8601 UTC.
 */

import type { DecisionFollowup, DecisionKind, DecisionQaEntry, IcePeriod } from './api.js';

/** `GET`: the log, newest first. Behind the local key, and never through Codev Cloud's tunnel. */
export const ATTENTION_HISTORY_ROUTE = '/api/machine/attention-history';

/** The most entries a `limit` may ask for; without one, all are answered. */
export const ATTENTION_HISTORY_MAX_LIMIT = 1000;

/** What to answer: every part narrows, and absent it does not. */
export interface AttentionHistoryQuery {
  /** A workspace's name, as `afx workspace list` prints it, or its absolute path. */
  workspace?: string;
  /** One item's or request's id. */
  id?: string;
  /** ISO 8601 with a zone: entries listed under then or later ({@link AttentionHistoryEntry.at}). */
  since?: string;
  /** The newest so many, 1 to {@link ATTENTION_HISTORY_MAX_LIMIT}. */
  limit?: number;
  /** What is still open too. */
  open?: boolean;
}

/**
 * How an entry ended, the first that applies:
 * - `ruled`: an item with a ruling standing when it left the open list;
 * - `closed`: an item that left with none that Tower saw;
 * - `ended`: a request the owner ended with Done;
 * - `workspace-removed`: still open when its workspace was removed;
 * - `open`: still on the Attention page, whether or not it has its word.
 */
export type AttentionHistoryOutcome = 'ruled' | 'closed' | 'ended' | 'workspace-removed' | 'open';

export interface AttentionHistoryWorkspace {
  path: string;
  /** As `afx attention history --workspace` takes it; a removed one's is the name it had. */
  name: string;
  /** When it was removed (`afx workspace remove`), or null. */
  removedAt: string | null;
}

/** One text an item had, and when Tower first saw it. */
export interface AttentionHistoryText {
  at: string;
  text: string;
}

export interface AttentionHistoryRuling {
  at: string;
  /** `tab`: given on the Attention page. `file`: found under the word line in the file. */
  route: 'tab' | 'file';
  /** The option its first line names, or null when it names none. */
  word: string | null;
  /** Everything under the word line. */
  text: string;
  /** When it was taken out from under the word line, or null if it never was. */
  liftedAt: string | null;
}

/** One stay of an item on the open list, or one request. */
export interface AttentionHistoryEntry {
  type: 'item' | 'request' | 'followup';
  id: string;
  title: string;
  /** An item's kind, from its last text; null for a request. */
  kind: DecisionKind | 'unknown' | null;
  workspace: AttentionHistoryWorkspace;
  outcome: AttentionHistoryOutcome;
  /** The word, or the first line of a ruling with none; null unless `ruled`. */
  word: string | null;
  /** The time the entry is listed and ordered by; for an open one, `startedAt`. */
  at: string;
  /** An item: first seen. A request: sent. */
  startedAt: string;
  /** Left the open list, or ended; null while open. */
  endedAt: string | null;
  /** Oldest first; none for a request. */
  texts: AttentionHistoryText[];
  /** Oldest first; none for a request. */
  rulings: AttentionHistoryRuling[];
  /** The item's line in the file's `## Ruled` section, as written, or null. */
  closingLine: string | null;
  /** The questions and answers Tower recorded. Those written in an item itself are in its text. */
  qa: DecisionQaEntry[];
  /** The kept metadata and posts of a follow-up, separate from an item's/request's QA. */
  followup?: DecisionFollowup;
  /**
   * Spec 2496: an item's times on ice during this stay, oldest first; `[]` when it never was. Absent on a
   * request and a follow-up, and from a Tower older than Spec 2496.
   */
  ice?: IcePeriod[];
}

export type AttentionHistoryRefusalCode = 'invalid-request' | 'workspace-unknown' | 'workspace-ambiguous';

export type AttentionHistoryResponse =
  /** `more`: there are older entries than `limit` let through. */
  | { ok: true; entries: AttentionHistoryEntry[]; more: boolean }
  | { ok: false; code: AttentionHistoryRefusalCode; message: string };

/** The file `afx attention history --json` writes. A change to a field's meaning raises `version`. */
export interface AttentionHistoryExport {
  format: 'codev-attention-history';
  version: 1;
  exportedAt: string;
  entries: AttentionHistoryEntry[];
}
