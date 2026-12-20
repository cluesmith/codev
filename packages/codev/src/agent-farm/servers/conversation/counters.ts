/**
 * What the conversation view has made Tower do, counted in process (Spec 2136, SC1.1): with the
 * setting off every count stays at zero, since Tower does no view work then (R2.7). Counts only,
 * never anything read; not persisted and not served.
 */

export interface ConversationCounters {
  /** Record files opened: each of a reader's reads (it holds no handle between them), and each window's or page's. */
  recordsOpened: number;
  /** Reads of record bytes. */
  recordReads: number;
  /** Reads of a terminal's screen mirror for the live card (R6). */
  mirrorReads: number;
  /** Conversation streams opened (those that passed `hello` as supported). */
  streamsOpened: number;
  /** Streams Tower ended unread: their page left too much unread (`CONVERSATION_STREAM_QUEUE_BYTES`), or took no byte of what was queued for `CONVERSATION_STREAM_STALL_MS` (issue #2508); the log line says which. */
  streamsEndedUnread: number;
  /** Record paths refused by their harness's check (for Claude Code, R3.1's), reported or found, by reason. */
  recordsRejected: Map<string, number>;
}

export function createConversationCounters(): ConversationCounters {
  return { recordsOpened: 0, recordReads: 0, mirrorReads: 0, streamsOpened: 0, streamsEndedUnread: 0, recordsRejected: new Map() };
}

/** Tower's counters. */
export const conversationCounters: ConversationCounters = createConversationCounters();

/** Put every count back to zero (tests). */
export function resetConversationCounters(counters: ConversationCounters = conversationCounters): void {
  counters.recordsOpened = 0;
  counters.recordReads = 0;
  counters.mirrorReads = 0;
  counters.streamsOpened = 0;
  counters.streamsEndedUnread = 0;
  counters.recordsRejected.clear();
}

/** Count one refused record path. */
export function countRejectedRecord(counters: ConversationCounters, reason: string): void {
  counters.recordsRejected.set(reason, (counters.recordsRejected.get(reason) ?? 0) + 1);
}
