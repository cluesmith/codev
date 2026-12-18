/**
 * The conversation view's wire contract, step 1 (Spec 2136, R13).
 *
 * Tower reads a Claude Code agent's session record, passes the page an allowlist of it (R4) and
 * streams it as server-sent events whose `data` is one JSON object of `ConversationStreamEvent`,
 * told apart by `type`. Both Tower and the dashboard import these types; nothing else crosses
 * between them (#1189).
 *
 * Step 2's shapes (`ask`, `ask-done`, the terminal's `line` and `key` frames) belong to #2141 and
 * are not here.
 */

/** The stream's protocol version, sent in `hello`. */
export const CONVERSATION_PROTOCOL = 1;

/** The most conversation items one window or page carries (R5.11), counted by `ConversationItemCounter`. */
export const CONVERSATION_WINDOW_ITEMS = 300;

/**
 * The most bytes of entries one window or page carries: the UTF-8 length of each entry's JSON as
 * sent, summed. With the view's code chunk, keeps the first paint under SC1.8's 1 MB. The newest
 * entry of a window is sent even when it alone passes this bound, since an entry is never split.
 */
export const CONVERSATION_WINDOW_BYTES = 640 * 1024;

/** Each string in a tool call's input is cut at this many UTF-8 bytes (R4.3). */
export const TOOL_INPUT_CUT_BYTES = 64 * 1024;

/** Each text part of a tool result is cut at this many UTF-8 bytes (R4.3). */
export const TOOL_RESULT_CUT_BYTES = 16 * 1024;

// --- The setting (R2.3, R13.5) ---

/** The owner's setting, one per Tower. No stored value means `off`. */
export type ConversationViewSettingValue = 'on' | 'off';

/** The body of `GET` and `PUT api/conversation-view/setting`, and of its `PUT` reply. */
export interface ConversationViewSetting {
  conversationView: ConversationViewSettingValue;
}

// --- Entries: what leaves Tower (R4) ---

/** A text block. A record's string content arrives as one of these. */
export interface ConversationTextBlock {
  type: 'text';
  text: string;
}

/**
 * Text Tower would not pass (R4.4): it held a `<system-reminder>` that could not be separated
 * safely, so the whole text is withheld and the page says so, with Open terminal.
 */
export interface ConversationWithheldBlock {
  type: 'withheld';
  reason: 'system-reminder';
}

/** A thinking block. Claude Code records no thinking text, and Tower would not pass it. */
export interface ConversationThinkingBlock {
  type: 'thinking' | 'redacted_thinking';
}

/** An image: a placeholder; its data never leaves Tower. */
export interface ConversationImageBlock {
  type: 'image';
}

/**
 * A block of a type Tower does not pass (R11.2): the page shows "Shown only in the terminal". Or what
 * stands for a line of the record too large for Tower to read, in an entry of its own (`too-large`).
 */
export interface ConversationUnknownBlock {
  type: 'unknown';
  reason?: 'too-large';
}

/**
 * Where a string in a tool call's input was cut (R4.3): the path of keys and indexes from `input`
 * to the string, and how many bytes of it were not sent. The string itself stays a string.
 */
export interface ConversationInputCut {
  path: Array<string | number>;
  cut: number;
}

/** A tool call: its id, the tool's name and its input (each string cut at `TOOL_INPUT_CUT_BYTES`). */
export interface ConversationToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
  cuts?: ConversationInputCut[];
}

/** A text part of a tool result, cut at `TOOL_RESULT_CUT_BYTES`; `cut` is the bytes not sent. */
export interface ConversationResultTextPart {
  type: 'text';
  text: string;
  cut?: number;
}

/** A part of a tool result. A record's string result arrives as one text part. */
export type ConversationResultPart =
  | ConversationResultTextPart
  | ConversationImageBlock
  | ConversationWithheldBlock
  | ConversationUnknownBlock;

/** A tool's result, attached by the page to the call with the same id. */
export interface ConversationToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  is_error?: boolean;
  content: ConversationResultPart[];
}

export type ConversationBlock =
  | ConversationTextBlock
  | ConversationWithheldBlock
  | ConversationThinkingBlock
  | ConversationImageBlock
  | ConversationToolUseBlock
  | ConversationToolResultBlock
  | ConversationUnknownBlock;

interface ConversationEntryBase {
  /**
   * The record entry's own `uuid`. A queue operation has none in the record, so Tower gives it
   * one from the line's place in the file, stable for as long as the file's identity is.
   */
  uuid: string;
  /** ISO time the entry was written. */
  timestamp: string;
  isSidechain?: boolean;
}

/** The person's prompt, a prompt Tower or Claude Code injected, or tool results. */
export interface ConversationUserEntry extends ConversationEntryBase {
  type: 'user';
  isCompactSummary?: boolean;
  permissionMode?: string;
  /** Who sent the prompt, as Claude Code records it (R5.8). */
  origin?: { kind: string };
  /**
   * A line queued while the agent worked and taken into the running turn (the record's
   * `queued_command` attachment; R4.1 as amended while building): drawn where it was taken in. Its
   * queue entry's `remove` takes it off the queue card at the same point, so it is drawn once.
   */
  queued?: true;
  message: { role: 'user'; content: ConversationBlock[] };
}

/** One block of the agent's message; a message spans entries with the same `message.id`. */
export interface ConversationAssistantEntry extends ConversationEntryBase {
  type: 'assistant';
  isApiErrorMessage?: boolean;
  thinkingDurationMs?: number;
  message: { id?: string; role: 'assistant'; content: ConversationBlock[] };
}

/**
 * The `system` subtypes that pass: Claude Code's three (R4.1), and `interrupted` (Spec 2410, R8.2), an
 * interrupt marker sent only for a harness other than Claude Code (whose interrupt stays as recorded),
 * drawn as "Interrupted".
 */
export type ConversationSystemSubtype = 'local_command' | 'turn_duration' | 'compact_boundary' | 'interrupted';

export interface ConversationSystemEntry extends ConversationEntryBase {
  type: 'system';
  subtype: ConversationSystemSubtype;
  durationMs?: number;
  /**
   * A slash command, or its output (`local_command` only; R4.2 as amended while building): stripped
   * of reminders and cut at `TOOL_RESULT_CUT_BYTES` like a tool result's text. Absent when withheld.
   */
  content?: string;
  /** The bytes of `content` not sent (R4.3). */
  cut?: number;
  /** `content` held a reminder that could not be separated safely, so it is withheld whole (R4.4). */
  withheld?: 'system-reminder';
}

/** A line queued at the terminal while the agent worked (R8.10). */
export interface ConversationQueueEntry extends ConversationEntryBase {
  type: 'queue-operation';
  /**
   * `enqueue` adds a line; `dequeue` takes the oldest; `remove` takes the line with this content
   * (Claude Code took it into the running turn, where it arrives as a queued prompt); `popAll`
   * takes every line.
   */
  operation: 'enqueue' | 'dequeue' | 'remove' | 'popAll';
  content?: string;
}

/** An allowlisted record entry, as Tower passes it. */
export type ConversationEntry =
  | ConversationUserEntry
  | ConversationAssistantEntry
  | ConversationSystemEntry
  | ConversationQueueEntry;

/** The text of an entry's text blocks, or a system entry's `content`. */
function entryText(entry: ConversationUserEntry | ConversationSystemEntry): string {
  if (entry.type === 'system') return entry.content ?? '';
  let text = '';
  for (const block of entry.message.content) if (block.type === 'text') text += block.text;
  return text;
}

/**
 * Which half of a two-entry item an entry is: a slash command typed in the terminal (`head`) and its
 * output (`tail`), told by the tags Claude Code opens them with, whether recorded as a user entry or
 * a `local_command` system entry; or a compaction's boundary (`head`) and summary (`tail`). Null for
 * every other entry. The page's item model and `ConversationItemCounter` both pair by this.
 */
export function conversationPairPart(entry: ConversationEntry): { pair: 'slash' | 'compact'; part: 'head' | 'tail' } | null {
  if (entry.type === 'system') {
    if (entry.subtype === 'compact_boundary') return { pair: 'compact', part: 'head' };
    if (entry.subtype !== 'local_command') return null;
    const text = entryText(entry).trimStart();
    return { pair: 'slash', part: /^<command-(name|message)>/.test(text) ? 'head' : 'tail' };
  }
  if (entry.type !== 'user') return null;
  if (entry.isCompactSummary === true) return { pair: 'compact', part: 'tail' };
  const text = entryText(entry).trimStart();
  if (/^<command-(name|message)>/.test(text)) return { pair: 'slash', part: 'head' };
  if (/^<local-command-std(out|err)>/.test(text)) return { pair: 'slash', part: 'tail' };
  return null;
}

/** The order a counter is fed entries in: the record's own (the page), or newest first (Tower). */
export type ConversationCountDirection = 'forward' | 'backward';

/**
 * Counts the conversation items (R5.1) a run of entries draws: the one count Tower bounds windows
 * and pages by (`CONVERSATION_WINDOW_ITEMS`), reading backward from the end of the record, and the
 * page's item model is tested to agree with, reading forward. Fed the same contiguous run of a
 * record in either direction, it reaches the same count.
 *
 * - A user entry holding only tool results draws none (each result joins its call); any other
 *   user entry draws one (a prompt, a message, an interrupt), except the two halves below.
 * - An assistant entry draws one item per tool call and per unknown, image or withheld block. Its
 *   text blocks join every other text block of the same message (`message.id`, which spans
 *   entries) into one item, and its thinking blocks and `thinkingDurationMs` make one
 *   "Thought for N s" per message. An entry without a `message.id` joins nothing.
 * - Two items are written as two entries each, and drawn as one (`conversationPairPart`): a slash
 *   command and its output (R5.1), and a compaction's boundary and its summary ("Compacted").
 *   Each half draws one when its other half is not in the run, and the pair draws one together.
 *   An output joins the latest command before it still without one (a summary, a boundary).
 * - `turn_duration` draws none; `interrupted` (another harness's interrupt marker) draws one.
 * - A queued line is drawn while it is in the queue: an enqueue draws one, and a dequeue, a
 *   remove or a popAll takes away the lines it takes out of the queue within the run. Read
 *   forward that is a negative step; read backward, a line taken out later never counts.
 */
export class ConversationItemCounter {
  private readonly joined = new Set<string>();
  private total = 0;
  /** Forward: the queued lines' contents, oldest first. */
  private queued: string[] = [];
  /** Backward: takings seen (newer) whose lines have not been met yet. */
  private dequeuesAhead = 0;
  private readonly removesAhead = new Map<string, number>();
  private popAllAhead = false;
  /** Halves of two-entry items still waiting for their other half: heads forward, tails backward. */
  private readonly unpaired = new Map<string, number>();

  constructor(readonly direction: ConversationCountDirection = 'forward') {}

  /** The items counted so far. */
  get count(): number {
    return this.total;
  }

  /** What `entry` would add (negative when, read forward, it takes queued lines away), without adding it. */
  peek(entry: ConversationEntry): number {
    return this.step(entry, false);
  }

  /**
   * A counter that goes on from where this one is, apart from it: what several entries would add
   * together (each counted after the one before), without adding them here (Spec 2410: one record line
   * that gives more than one entry).
   */
  clone(): ConversationItemCounter {
    const copy = new ConversationItemCounter(this.direction);
    for (const key of this.joined) copy.joined.add(key);
    copy.total = this.total;
    copy.queued = [...this.queued];
    copy.dequeuesAhead = this.dequeuesAhead;
    for (const [key, count] of this.removesAhead) copy.removesAhead.set(key, count);
    copy.popAllAhead = this.popAllAhead;
    for (const [key, count] of this.unpaired) copy.unpaired.set(key, count);
    return copy;
  }

  /** Add `entry`, returning the items it added (negative when, read forward, it takes queued lines away). */
  add(entry: ConversationEntry): number {
    const added = this.step(entry, true);
    this.total += added;
    return added;
  }

  private step(entry: ConversationEntry, commit: boolean): number {
    const half = conversationPairPart(entry);
    if (half !== null) return this.pairStep(half.pair, half.part, commit);
    switch (entry.type) {
      case 'user': {
        const content = entry.message.content;
        if (content.length === 0) return 0;
        return content.every(block => block.type === 'tool_result') ? 0 : 1;
      }
      case 'assistant': {
        const messageId = entry.message.id;
        const pending = new Set<string>();
        let added = 0;
        if (entry.thinkingDurationMs !== undefined) {
          if (messageId === undefined) added += 1;
          else if (!this.joined.has(`${messageId}\0thinking`)) {
            pending.add(`${messageId}\0thinking`);
            added += 1;
          }
        }
        for (const block of entry.message.content) {
          const kind = block.type === 'text' ? 'text'
            : block.type === 'thinking' || block.type === 'redacted_thinking' ? 'thinking'
              : null;
          if (kind === null || messageId === undefined) {
            added += 1;
            continue;
          }
          const key = `${messageId}\0${kind}`;
          if (this.joined.has(key) || pending.has(key)) continue;
          pending.add(key);
          added += 1;
        }
        if (commit) for (const key of pending) this.joined.add(key);
        return added;
      }
      case 'system':
        // `interrupted` draws one item; `turn_duration` none (the other two are pair halves).
        return entry.subtype === 'interrupted' ? 1 : 0;
      case 'queue-operation':
        return this.direction === 'forward' ? this.queueForward(entry, commit) : this.queueBackward(entry, commit);
    }
  }

  /**
   * A half of a two-entry item. The half met first draws the item and waits for its other half;
   * the other half joins it and draws nothing. Forward, the head comes first; backward, the tail.
   */
  private pairStep(pair: string, part: 'head' | 'tail', commit: boolean): number {
    const first = this.direction === 'forward' ? 'head' : 'tail';
    const waiting = this.unpaired.get(pair) ?? 0;
    if (part === first) {
      if (commit) this.unpaired.set(pair, waiting + 1);
      return 1;
    }
    if (waiting === 0) return 1;
    if (commit) this.unpaired.set(pair, waiting - 1);
    return 0;
  }

  private queueForward(entry: ConversationQueueEntry, commit: boolean): number {
    const content = entry.content ?? '';
    switch (entry.operation) {
      case 'enqueue':
        if (commit) this.queued.push(content);
        return 1;
      case 'dequeue':
        if (this.queued.length === 0) return 0;
        if (commit) this.queued.shift();
        return -1;
      case 'remove': {
        const index = this.queued.indexOf(content);
        if (index === -1) return 0;
        if (commit) this.queued.splice(index, 1);
        return -1;
      }
      case 'popAll': {
        const taken = this.queued.length;
        if (commit) this.queued = [];
        return -taken;
      }
    }
  }

  private queueBackward(entry: ConversationQueueEntry, commit: boolean): number {
    const content = entry.content ?? '';
    switch (entry.operation) {
      case 'enqueue': {
        if (this.popAllAhead) return 0;
        const removes = this.removesAhead.get(content) ?? 0;
        if (removes > 0) {
          if (commit) this.removesAhead.set(content, removes - 1);
          return 0;
        }
        if (this.dequeuesAhead > 0) {
          if (commit) this.dequeuesAhead -= 1;
          return 0;
        }
        return 1;
      }
      case 'dequeue':
        if (commit) this.dequeuesAhead += 1;
        return 0;
      case 'remove':
        if (commit) this.removesAhead.set(content, (this.removesAhead.get(content) ?? 0) + 1);
        return 0;
      case 'popAll':
        if (commit) this.popAllAhead = true;
        return 0;
    }
  }
}

/** The items a run of entries draws, by `ConversationItemCounter`'s rule. */
export function countConversationItems(entries: readonly ConversationEntry[]): number {
  const counter = new ConversationItemCounter('forward');
  for (const entry of entries) counter.add(entry);
  return counter.count;
}

// --- The stream (R13.1) and pages (R13.2) ---

/** Why the view is not offered for a terminal. */
export type ConversationUnsupportedReason = 'setting-off' | 'not-an-agent' | 'not-claude-code';

/** Who the stream's agent is: a workspace's architect or builder, or the Machine Manager (Spec 2245). */
export interface ConversationAgent {
  kind: 'architect' | 'builder' | 'machine-manager';
  id: string;
}

/**
 * The stream's first event. `supported: false` ends the stream. `verified` is whether the release
 * contract check has passed for the session's Claude Code version (R11.5), and `version` is that
 * version, when the record has one.
 */
export interface ConversationHelloEvent {
  type: 'hello';
  protocol: typeof CONVERSATION_PROTOCOL;
  supported: boolean;
  reason?: ConversationUnsupportedReason;
  agent?: ConversationAgent;
  verified: boolean;
  version?: string;
}

/**
 * The agent's current session, and whether its record has been found yet (R3.2, R3.9). Sent after
 * `hello` and again whenever the session changes or its record is found. `version` and `verified`
 * are as in `hello`, for this session's record: a record found after `hello`, or a new session,
 * may name another Claude Code version than `hello` knew.
 */
export interface ConversationSessionEvent {
  type: 'session';
  sessionId: string | null;
  recordFound: boolean;
  /**
   * Issue #2252: with `recordFound: false`, Tower cannot tell which session the agent is in, so the
   * conversation was not found for this session, rather than not begun. Absent otherwise.
   */
  undetermined?: true;
  /**
   * Spec 2410 (R7.6): for a Codex agent while its record is not found, which start-up case holds.
   * Absent for every other harness, and once the record is found.
   */
  reporter?: ConversationReporterCase;
  verified?: boolean;
  version?: string;
}

/**
 * Spec 2410 (R7.6): whether a Codex agent was launched with Codev's reporter (`launched`), and if not,
 * whether the reporter has been set up since it started (`set-up-since`) or is not set up (`not-set-up`).
 */
export type ConversationReporterCase = 'launched' | 'not-set-up' | 'set-up-since';

/**
 * Entries, oldest first. `cursor` is the position after the last entry, where a reconnect resumes
 * (`?after=`). An initial window (`initial: true`) also carries `earliest`, the position of its
 * first entry, where "Show earlier" pages back from; `hasEarlier` says whether there is more before it.
 */
export interface ConversationEntriesEvent {
  type: 'entries';
  sessionId: string;
  entries: ConversationEntry[];
  initial: boolean;
  cursor: string;
  earliest?: string;
  hasEarlier: boolean;
}

/** The record was replaced or shrank, or the cursor is stale: an initial window follows (R3.5). */
export interface ConversationResetEvent {
  type: 'reset';
  sessionId: string;
  reason: 'replaced' | 'shrunk' | 'cursor-stale';
}

/** The agent's turn state (Spec 1595), at connect and on every change. */
export interface ConversationStateEvent {
  type: 'state';
  activity: 'working' | 'needs-input' | 'idle' | null;
  /** Epoch ms the activity began. */
  since: number | null;
  /**
   * Epoch ms the current turn began (the reporter's turn start; a needs-input episode is part of the
   * turn), or null when not known. The page's teamwork word is chosen from it (R7.1), so a turn keeps
   * its word across a permission prompt on every page. Additive to R13.1; absent from an older Tower.
   */
  turnStart?: number | null;
  /**
   * Issue #2340: epoch ms the turn under way began, kept when a line typed while the agent works, or a
   * notification taken into the turn, is reported as a prompt (`turnStart` moves then: the page reads
   * that move as the line going in). The state line counts from it, and chooses its word from it, so
   * they agree with the live card. Null when `turnStart` is; absent from an older Tower.
   */
  turnBegan?: number | null;
  /**
   * Present when the turn ended with the agent's own background work still running (Issue #2336): a
   * detail beside `idle`, or `needs-input` when that work asks something; never `working`. Absent when none is, and from an older Tower.
   */
  backgroundWork?: true;
  needsInput: { kind?: string; tool?: string; summary?: string } | null;
}

/**
 * The live card (R6): the reply's text held so far, from its first word (`mode: 'text'`), or the
 * fallback (`mode: 'fallback'`). `more` adds the closing line: the screen moved on in a way the
 * held text could not follow.
 */
export interface ConversationLiveEvent {
  type: 'live';
  id: string;
  mode: 'text' | 'fallback';
  activity: 'writing' | 'thinking';
  elapsedMs: number;
  tokens?: number;
  text?: string;
  more?: boolean;
}

/**
 * The live card ends: `recorded` gives way to the formatted reply; `not-recorded` freezes and marks it
 * (R6.9), kept after entry `after`: the newest entry Tower had read when it froze (null: none). Tower
 * sends each of the session's frozen cards again, `live` then this, to every stream that joins, so a
 * page that was away when the card froze, or opened since, holds it too. A card that only ever showed
 * the fallback held no reply: `not-recorded` removes it from the page, and it is never sent again.
 */
export type ConversationLiveEndEvent =
  | { type: 'live-end'; id: string; reason: 'recorded' }
  | { type: 'live-end'; id: string; reason: 'not-recorded'; after: string | null };

/**
 * `misfit`'s reason when Tower could not read the record at all (gone is not this: that is
 * `session { recordFound: false }`). It is not a format the view does not understand, so the page words
 * it on its own, and its `version` may be `unknown`. Every other reason names a shape the view did not fit.
 */
export const CONVERSATION_RECORD_UNREADABLE = 'record-unreadable';

/**
 * The record holds a shape step 1 does not understand, or could not be read
 * (`CONVERSATION_RECORD_UNREADABLE`): the page hands the person the terminal (R11.2).
 */
export interface ConversationMisfitEvent {
  type: 'misfit';
  reason: string;
  version: string;
}

/** Sent every 15 s, so a proxy keeps the stream open. */
export interface ConversationPingEvent {
  type: 'ping';
}

export type ConversationStreamEvent =
  | ConversationHelloEvent
  | ConversationSessionEvent
  | ConversationEntriesEvent
  | ConversationResetEvent
  | ConversationStateEvent
  | ConversationLiveEvent
  | ConversationLiveEndEvent
  | ConversationMisfitEvent
  | ConversationPingEvent;

/**
 * `GET api/conversation/{terminalId}/entries?before={cursor}&limit={n}`: entries before the cursor,
 * oldest first; `cursor` is the position of the first, for the next page back. A stale cursor is a 409.
 */
export interface ConversationEntriesPage {
  entries: ConversationEntry[];
  cursor: string;
  hasEarlier: boolean;
  /**
   * The page held an entry Tower could not fit (R11.2): it is not in `entries`, and the page hands
   * the person the terminal as for the stream's `misfit` event.
   */
  misfit?: { reason: string; version: string };
}
