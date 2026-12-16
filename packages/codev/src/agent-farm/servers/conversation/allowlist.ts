/**
 * What of a Claude Code session record may leave Tower (Spec 2136, R4): an allowlist, never a
 * filter. `allowEntry` builds each entry it passes afresh from the fields R4.2 names, so a field
 * Claude Code adds later never reaches the page; every entry type, `system` subtype and attachment
 * type not named here is dropped.
 *
 * Found while building and accepted by the architect (R4.1, R4.2, R11.2 amended):
 * - a line queued at the terminal and taken into the running turn is recorded as a queue `remove`
 *   and an `attachment` of type `queued_command`; the remove passes like the other queue
 *   operations, and the attachment passes as a user entry marked `queued`, built by the same code
 *   as any other user entry. Every other attachment type is dropped;
 * - a slash command and its output are `system` entries of subtype `local_command` whose text is a
 *   top-level `content` string; it passes on that subtype only, stripped and cut like a tool
 *   result's text.
 *
 * Text from a user entry, a queued line, a tool result or a slash command loses its
 * `<system-reminder>` spans (R4.4); when the tags do not balance, the whole text is withheld.
 * Tool inputs and results are cut (R4.3), measured in UTF-8 bytes and cut on a character boundary,
 * each cut marked with the bytes not sent. Shapes Tower relies on and does not find are a misfit
 * (R11.2): the page then hands the person the terminal. Misfit reasons are fixed strings, never
 * record text.
 */

import {
  TOOL_INPUT_CUT_BYTES,
  TOOL_RESULT_CUT_BYTES,
  type ConversationAssistantEntry,
  type ConversationBlock,
  type ConversationEntry,
  type ConversationInputCut,
  type ConversationQueueEntry,
  type ConversationResultPart,
  type ConversationSystemEntry,
  type ConversationSystemSubtype,
  type ConversationUserEntry,
} from '@cluesmith/codev-types';

/** Why an entry was dropped: none of these is a fault. */
export type DropReason =
  /** A record type that is not conversation (R4.1's list and the others Claude Code is known to write). */
  | 'not-conversation'
  /** A record type Tower has not seen: dropped too, and counted apart (R11.2). */
  | 'unknown-type'
  /** A user entry Claude Code marks `isMeta` (its own injected caveats). */
  | 'meta'
  /** A `system` entry of a subtype that does not pass. */
  | 'subtype'
  /** An attachment other than a queued line. */
  | 'attachment'
  /** A user entry whose every text was a reminder, so nothing of it is left. */
  | 'reminder-only';

export type AllowResult =
  | { entry: ConversationEntry }
  | { drop: DropReason }
  | { misfit: string };

/**
 * Record types Claude Code writes that are not conversation. Any other unpassed type is unknown.
 * (`attachment` has its own rule: every attachment but a queued line is dropped as `attachment`.)
 */
export const NOT_CONVERSATION_TYPES: ReadonlySet<string> = new Set([
  'api-request', 'api-request-blob', 'api-request-route', 'api-request-shape', 'cost-state',
  'data-flow-records', 'data-flow-incomplete', 'session-owner', 'atis-latch', 'mode',
  'permission-mode', 'ai-title', 'custom-title', 'agent-name', 'last-prompt', 'tools-used',
  'file-history-snapshot', 'file-history-delta', 'pr-link', 'derived-from', 'summary',
]);

const SYSTEM_SUBTYPES: ReadonlySet<string> = new Set<ConversationSystemSubtype>([
  'local_command', 'turn_duration', 'compact_boundary',
]);

const QUEUE_OPERATIONS: ReadonlySet<string> = new Set<ConversationQueueEntry['operation']>([
  'enqueue', 'dequeue', 'remove', 'popAll',
]);

const REMINDER_OPEN = '<system-reminder>';
const REMINDER_CLOSE = '</system-reminder>';

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Thrown inside the allowlist and caught by `allowEntry`; its message is a fixed string. */
class Misfit extends Error {}

/**
 * Remove every `<system-reminder>` span, tags included (R4.4): each opening tag matched with the
 * next closing tag. Null when the tags do not balance that way (a closing tag before any opening
 * tag, an opening tag inside a span, an opening tag never closed): the text must be withheld whole.
 */
export function stripReminders(text: string): string | null {
  if (!text.includes(REMINDER_OPEN) && !text.includes(REMINDER_CLOSE)) return text;
  let kept = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf(REMINDER_OPEN, at);
    const close = text.indexOf(REMINDER_CLOSE, at);
    if (open === -1) return close === -1 ? kept + text.slice(at) : null;
    if (close !== -1 && close < open) return null;
    const end = text.indexOf(REMINDER_CLOSE, open + REMINDER_OPEN.length);
    if (end === -1) return null;
    const inner = text.indexOf(REMINDER_OPEN, open + REMINDER_OPEN.length);
    if (inner !== -1 && inner < end) return null;
    kept += text.slice(at, open);
    at = end + REMINDER_CLOSE.length;
  }
}

/**
 * `text` cut to at most `limit` UTF-8 bytes, on a character boundary, with `cut` the bytes left
 * out; `cut` is absent when nothing was.
 */
export function cutUtf8(text: string, limit: number): { text: string; cut?: number } {
  if (text.length * 3 <= limit) return { text };
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= limit) return { text };
  const encoded = Buffer.from(text, 'utf8');
  let end = limit;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) end -= 1;
  return { text: encoded.subarray(0, end).toString('utf8'), cut: bytes - end };
}

/**
 * Text as it may leave Tower: stripped of reminders, or `withheld` when they do not balance, or
 * `empty` when stripping left nothing but white space (the whole text was reminders).
 */
function strippedText(text: string): { text: string } | 'withheld' | 'empty' {
  const kept = stripReminders(text);
  if (kept === null) return 'withheld';
  if (kept !== text && kept.trim() === '') return 'empty';
  return { text: kept };
}

/** Each string in a tool call's input cut at `TOOL_INPUT_CUT_BYTES`, with where each cut is. */
export function cutInput(value: unknown, path: Array<string | number>, cuts: ConversationInputCut[]): unknown {
  if (typeof value === 'string') {
    const { text, cut } = cutUtf8(value, TOOL_INPUT_CUT_BYTES);
    if (cut !== undefined) cuts.push({ path: [...path], cut });
    return text;
  }
  if (Array.isArray(value)) return value.map((item, index) => cutInput(item, [...path, index], cuts));
  if (isObject(value)) {
    // Object.fromEntries defines each key as its own field, `__proto__` included.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cutInput(item, [...path, key], cuts)]));
  }
  return value;
}

/** A tool result's content as parts: text stripped and cut, images as placeholders, anything else unknown. */
function resultParts(content: unknown): ConversationResultPart[] {
  if (typeof content !== 'string' && !Array.isArray(content)) throw new Misfit('tool result content is neither text nor a list of parts');
  const raw: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const parts: ConversationResultPart[] = [];
  for (const part of raw) {
    if (!isObject(part)) throw new Misfit('tool result part is not an object');
    if (part.type === 'text') {
      if (typeof part.text !== 'string') throw new Misfit('tool result text part without text');
      const stripped = strippedText(part.text);
      if (stripped === 'empty') continue;
      if (stripped === 'withheld') {
        parts.push({ type: 'withheld', reason: 'system-reminder' });
        continue;
      }
      const { text, cut } = cutUtf8(stripped.text, TOOL_RESULT_CUT_BYTES);
      parts.push(cut === undefined ? { type: 'text', text } : { type: 'text', text, cut });
    } else if (part.type === 'image') {
      parts.push({ type: 'image' });
    } else {
      parts.push({ type: 'unknown' });
    }
  }
  return parts;
}

/**
 * One content block as it may leave Tower, or null when it is dropped (a user text that was all
 * reminder). `fromUser` says whether its text loses reminders (R4.4: text from a user entry).
 */
function allowBlock(block: unknown, fromUser: boolean): ConversationBlock | null {
  if (!isObject(block)) throw new Misfit('content block is not an object');
  switch (block.type) {
    case 'text': {
      if (typeof block.text !== 'string') throw new Misfit('text block without text');
      if (!fromUser) return { type: 'text', text: block.text };
      const stripped = strippedText(block.text);
      if (stripped === 'empty') return null;
      if (stripped === 'withheld') return { type: 'withheld', reason: 'system-reminder' };
      return { type: 'text', text: stripped.text };
    }
    case 'thinking':
    case 'redacted_thinking':
      return { type: block.type };
    case 'image':
      return { type: 'image' };
    case 'tool_use': {
      if (typeof block.id !== 'string' || typeof block.name !== 'string' || !isObject(block.input)) {
        throw new Misfit('tool call without its id, name or input');
      }
      const cuts: ConversationInputCut[] = [];
      const input = cutInput(block.input, [], cuts);
      return cuts.length === 0
        ? { type: 'tool_use', id: block.id, name: block.name, input }
        : { type: 'tool_use', id: block.id, name: block.name, input, cuts };
    }
    case 'tool_result': {
      if (typeof block.tool_use_id !== 'string') throw new Misfit('tool result without its call id');
      const content = resultParts(block.content);
      return typeof block.is_error === 'boolean'
        ? { type: 'tool_result', tool_use_id: block.tool_use_id, is_error: block.is_error, content }
        : { type: 'tool_result', tool_use_id: block.tool_use_id, content };
    }
    default:
      return { type: 'unknown' };
  }
}

/** A message's content as blocks: a string is one text block. Empty when every block was dropped. */
function allowContent(content: unknown, fromUser: boolean): ConversationBlock[] {
  if (typeof content !== 'string' && !Array.isArray(content)) throw new Misfit('message content is neither text nor a list of blocks');
  const raw: unknown[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const blocks: ConversationBlock[] = [];
  for (const block of raw) {
    const allowed = allowBlock(block, fromUser);
    if (allowed !== null) blocks.push(allowed);
  }
  return blocks;
}

/** The fields every passed entry has: the record's `uuid` (or `uuid`, given), `timestamp`, `isSidechain`. */
function entryBase(raw: Raw, uuid: unknown): { uuid: string; timestamp: string; isSidechain?: boolean } {
  if (typeof uuid !== 'string') throw new Misfit('entry without a uuid');
  if (typeof raw.timestamp !== 'string') throw new Misfit('entry without a timestamp');
  return typeof raw.isSidechain === 'boolean'
    ? { uuid, timestamp: raw.timestamp, isSidechain: raw.isSidechain }
    : { uuid, timestamp: raw.timestamp };
}

function originOf(origin: unknown): { kind: string } | undefined {
  return isObject(origin) && typeof origin.kind === 'string' ? { kind: origin.kind } : undefined;
}

/**
 * A user entry from its content: the record's own user entries, and a queued line taken into the
 * running turn (`queued`), by one rule.
 */
function userEntry(
  base: ReturnType<typeof entryBase>,
  content: unknown,
  extra: Pick<ConversationUserEntry, 'isCompactSummary' | 'permissionMode' | 'origin' | 'queued'>,
): AllowResult {
  const blocks = allowContent(content, true);
  const hadBlocks = typeof content === 'string' ? content !== '' : (content as unknown[]).length > 0;
  if (blocks.length === 0 && hadBlocks) return { drop: 'reminder-only' };
  const entry: ConversationUserEntry = { ...base, type: 'user', message: { role: 'user', content: blocks } };
  if (extra.isCompactSummary !== undefined) entry.isCompactSummary = extra.isCompactSummary;
  if (extra.permissionMode !== undefined) entry.permissionMode = extra.permissionMode;
  if (extra.origin !== undefined) entry.origin = extra.origin;
  if (extra.queued) entry.queued = true;
  return { entry };
}

function systemEntry(raw: Raw): AllowResult {
  if (typeof raw.subtype !== 'string' || !SYSTEM_SUBTYPES.has(raw.subtype)) return { drop: 'subtype' };
  const entry: ConversationSystemEntry = {
    ...entryBase(raw, raw.uuid),
    type: 'system',
    subtype: raw.subtype as ConversationSystemSubtype,
  };
  if (typeof raw.durationMs === 'number') entry.durationMs = raw.durationMs;
  if (entry.subtype === 'local_command') {
    if (typeof raw.content !== 'string') throw new Misfit('slash command content is not text');
    const stripped = strippedText(raw.content);
    if (stripped === 'withheld') {
      entry.withheld = 'system-reminder';
    } else if (stripped !== 'empty') {
      const { text, cut } = cutUtf8(stripped.text, TOOL_RESULT_CUT_BYTES);
      entry.content = text;
      if (cut !== undefined) entry.cut = cut;
    }
  }
  return { entry };
}

function queueEntry(raw: Raw, place: string): AllowResult {
  if (typeof raw.operation !== 'string' || !QUEUE_OPERATIONS.has(raw.operation)) {
    throw new Misfit('unknown queue operation');
  }
  const entry: ConversationQueueEntry = {
    ...entryBase(raw, place),
    type: 'queue-operation',
    operation: raw.operation as ConversationQueueEntry['operation'],
  };
  if (typeof raw.content === 'string') entry.content = raw.content;
  return { entry };
}

function attachmentEntry(raw: Raw): AllowResult {
  const attachment = raw.attachment;
  if (!isObject(attachment) || attachment.type !== 'queued_command') return { drop: 'attachment' };
  if (raw.isMeta === true) return { drop: 'meta' };
  const prompt = attachment.prompt;
  if (typeof prompt !== 'string' && !Array.isArray(prompt)) throw new Misfit('queued line is neither text nor a list of blocks');
  return userEntry(entryBase(raw, raw.uuid), prompt, { origin: originOf(attachment.origin), queued: true });
}

/**
 * The entry that stands for a line of the record too large to read (`RECORD_LINE_MAX_BYTES`). Nothing of
 * the line is known but its place, so it has no time, and it is drawn as one thing only the terminal shows.
 */
export function tooLargeEntry(place: string): ConversationAssistantEntry {
  return {
    type: 'assistant', uuid: place, timestamp: '',
    message: { role: 'assistant', content: [{ type: 'unknown', reason: 'too-large' }] },
  };
}

/**
 * One record entry (a parsed line that is a JSON object) as it may leave Tower, or why it does not.
 * `place` is the uuid given to an entry the record gives none (a queue operation): the line's place
 * in the file, stable while the file's identity is.
 */
export function allowEntry(raw: Raw, place: string): AllowResult {
  try {
    switch (raw.type) {
      case 'user': {
        if (raw.isMeta === true) return { drop: 'meta' };
        if (!isObject(raw.message)) throw new Misfit('user entry without a message');
        return userEntry(entryBase(raw, raw.uuid), raw.message.content, {
          isCompactSummary: typeof raw.isCompactSummary === 'boolean' ? raw.isCompactSummary : undefined,
          permissionMode: typeof raw.permissionMode === 'string' ? raw.permissionMode : undefined,
          origin: originOf(raw.origin),
        });
      }
      case 'assistant': {
        if (!isObject(raw.message)) throw new Misfit('assistant entry without a message');
        const message: { id?: string; role: 'assistant'; content: ConversationBlock[] } = {
          role: 'assistant',
          content: allowContent(raw.message.content, false),
        };
        if (typeof raw.message.id === 'string') message.id = raw.message.id;
        const entry: ConversationAssistantEntry = { ...entryBase(raw, raw.uuid), type: 'assistant', message };
        if (typeof raw.isApiErrorMessage === 'boolean') entry.isApiErrorMessage = raw.isApiErrorMessage;
        if (typeof raw.thinkingDurationMs === 'number') entry.thinkingDurationMs = raw.thinkingDurationMs;
        return { entry };
      }
      case 'system':
        return systemEntry(raw);
      case 'queue-operation':
        return queueEntry(raw, place);
      case 'attachment':
        return attachmentEntry(raw);
      default:
        return { drop: typeof raw.type === 'string' && NOT_CONVERSATION_TYPES.has(raw.type) ? 'not-conversation' : 'unknown-type' };
    }
  } catch (err) {
    if (err instanceof Misfit) return { misfit: err.message };
    throw err;
  }
}
