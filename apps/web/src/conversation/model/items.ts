/**
 * The conversation's item model (Spec 2136, R5.1): allowlisted entries → the items the page draws.
 *
 * Pure: the page holds the entries (deduplicated by `uuid`, `EntryLog`) and rebuilds the items from
 * them whenever they change. An item's id is derived from its source, so it is the same in every
 * rebuild and fold overrides keyed by it survive:
 *
 * - `entry:<uuid>`: a prompt, a message, "Interrupted" (one per user entry);
 * - `msg:<message.id>:text`, `msg:<message.id>:thought`: one assistant message's text, and its
 *   "Thought for N s", joined across the entries that message is written as;
 * - `tool:<tool_use_id>`: a tool call, with its result attached;
 * - `block:<uuid>:<block index>`: any other block's item, and a block of an entry with no
 *   `message.id`; `thought:<uuid>` for such an entry's `thinkingDurationMs`;
 * - `slash:<uuid>`, `compact:<uuid>`: a two-entry item, by its first half's entry (the command,
 *   the boundary) when that is held, else by the other's;
 * - `queued:<uuid>`: a line in the queue, by its enqueue entry.
 *
 * The items `buildConversation` makes from any run of entries number exactly what
 * `ConversationItemCounter` counts over them, the count Tower bounds windows by (tested). That is
 * why one user entry is always one item, however many messages it carries, and why one message's
 * text blocks are one item wherever they fall.
 */

import {
  conversationPairPart,
  leadingImagePlaceholders,
  splitAttached,
  type ConversationAssistantEntry,
  type ConversationBlock,
  type ConversationEntry,
  type ConversationInputCut,
  type ConversationQueueEntry,
  type ConversationResultPart,
  type ConversationSystemEntry,
  type ConversationUserEntry,
} from '@cluesmith/codev-types';
import {
  isPersonOrigin,
  parseAfxSend,
  parsePromptText,
  sendVerdict,
  type PromptTextPart,
  type SendVerdict,
  type SentMessage,
} from './messages.js';
import type { AlsoShow, ShowGroup } from './alsoShow.js';

// --- Items ---

/**
 * A part of a prompt: the person's text, a message it carries, or a block the page cannot show. `number`
 * is an image's place among the prompt's images, from 1 (Spec 2337 R6.4).
 */
export type PromptPart =
  | PromptTextPart
  | { type: 'image'; number: number }
  | { type: 'withheld' }
  | { type: 'unknown' };

interface ItemBase {
  id: string;
  /** The entry the item starts at. */
  uuid: string;
  /** That entry's time (ISO), for the item's tooltip and accessible name (R5.9). */
  timestamp: string;
}

/** The person's prompt (R5.12). */
export interface PromptItem extends ItemBase {
  kind: 'prompt';
  /** A line queued at the terminal and taken into the running turn (R4.1, as amended). */
  queued: boolean;
  origin: string | null;
  parts: PromptPart[];
  /**
   * The paths of the documents attached to it (Issue #2460): the `Attached: <path>` lines Tower wrote after
   * the person's text, taken out of its last text part, which no longer holds them.
   */
  documents?: string[];
}

/** A prompt that is only messages, or that something other than the person injected (R5.2, R5.8). */
export interface MessageItem extends ItemBase {
  kind: 'message';
  queued: boolean;
  origin: string | null;
  parts: PromptPart[];
}

/** One assistant message's text, its blocks joined; `api-error` when Claude Code marked it one. */
export interface TextItem extends ItemBase {
  kind: 'text' | 'api-error';
  text: string;
}

/** "Thought for N s": Claude Code records no thinking text, only how long it took. */
export interface ThoughtItem extends ItemBase {
  kind: 'thought';
  durationMs: number | null;
}

export interface ToolResult {
  isError: boolean;
  content: ConversationResultPart[];
}

/**
 * A tool call with its result, attached by `tool_use_id`. The kind says how it is drawn: a sub-agent
 * (Task or Agent), a recorded question or plan, the agent's own `afx send`, or any other tool.
 */
export interface ToolItem extends ItemBase {
  kind: 'tool' | 'subagent' | 'question' | 'plan' | 'sent-message';
  toolUseId: string;
  name: string;
  input: unknown;
  cuts: ConversationInputCut[];
  /** Null until the result is held. */
  result: ToolResult | null;
  /** For `sent-message`: the send as written. */
  sent: SentMessage | null;
  /** For `sent-message`: what `afx send` printed; null until the result is held. */
  verdict: SendVerdict | null;
}

export interface SlashOutput {
  text: string;
  stream: 'stdout' | 'stderr' | null;
  /** Bytes Tower did not send (R4.3). */
  cut: number | null;
  /** Tower withheld it: it held a reminder that could not be separated safely (R4.4). */
  withheld: boolean;
}

/** A slash command typed in the terminal, with its output; either half may be all that is held. */
export interface SlashItem extends ItemBase {
  kind: 'slash';
  command: { name: string; args: string } | null;
  output: SlashOutput | null;
}

/** "Compacted", holding the summary Claude Code wrote. */
export interface CompactedItem extends ItemBase {
  kind: 'compacted';
  /** Null while only the boundary is held. */
  summary: { text: string; withheld: boolean } | null;
}

export interface InterruptedItem extends ItemBase {
  kind: 'interrupted';
  forToolUse: boolean;
}

/**
 * "Shown only in the terminal": a block of the agent's message the page does not draw (R11.2), or a line
 * of the record too large for Tower to read.
 */
export interface TerminalOnlyItem extends ItemBase {
  kind: 'terminal-only';
  block: 'unknown' | 'image' | 'withheld' | 'too-large';
}

/** A line waiting in Claude Code's queue (R8.10), drawn at the end of the conversation. */
export interface QueuedItem extends ItemBase {
  kind: 'queued';
  content: string;
  parts: PromptTextPart[];
  /** Its content is only messages: drawn as a message, and hidden with them. */
  message: boolean;
}

export type ConversationItem =
  | PromptItem
  | MessageItem
  | TextItem
  | ThoughtItem
  | ToolItem
  | SlashItem
  | CompactedItem
  | InterruptedItem
  | TerminalOnlyItem
  | QueuedItem;

/** Lines taken back out of the queue by `popAll`: Claude Code put them back in its own input box. */
export interface ReturnedToTerminal {
  lines: number;
  timestamp: string;
}

export interface ConversationModel {
  /** The conversation in record order, then the lines still queued, oldest first. */
  items: ConversationItem[];
  /** Set by a `popAll` that took lines, until the next prompt or enqueue (R8.10). */
  returnedToTerminal: ReturnedToTerminal | null;
}

// --- Building ---

const INTERRUPTED = /^\[Request interrupted by user( for tool use)?\]$/;
const SUBAGENT_TOOLS = new Set(['Task', 'Agent']);

function joinedText(content: readonly ConversationBlock[]): string {
  let text = '';
  for (const block of content) if (block.type === 'text') text += block.text;
  return text;
}

/** A result's text parts, joined: what `afx send`'s verdict is read from. */
export function resultText(result: ToolResult): string {
  return result.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n');
}

/**
 * What a call is. A Bash command Tower cut (R4.3) is never read as the agent's own `afx send`: it is
 * drawn as the call it is, its command whole as sent, with the cut marked.
 */
function toolKind(name: string, input: unknown, cuts: readonly ConversationInputCut[]): { kind: ToolItem['kind']; sent: SentMessage | null } {
  if (SUBAGENT_TOOLS.has(name)) return { kind: 'subagent', sent: null };
  if (name === 'AskUserQuestion') return { kind: 'question', sent: null };
  if (name === 'ExitPlanMode') return { kind: 'plan', sent: null };
  const commandCut = cuts.some(cut => cut.path.length === 1 && cut.path[0] === 'command');
  if (name === 'Bash' && !commandCut && typeof input === 'object' && input !== null) {
    const command = (input as Record<string, unknown>).command;
    const sent = typeof command === 'string' ? parseAfxSend(command) : null;
    if (sent !== null) return { kind: 'sent-message', sent };
  }
  return { kind: 'tool', sent: null };
}

/** A slash command's name and arguments from its echo (`<command-name>`, `<command-args>`). */
function slashCommand(text: string): { name: string; args: string } {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]
    ?? /<command-message>([\s\S]*?)<\/command-message>/.exec(text)?.[1]
    ?? '';
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? '';
  return { name: name.trim(), args: args.trim() };
}

function slashOutput(text: string, cut: number | null, withheld: boolean): SlashOutput {
  const tagged = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>\s*$/.exec(text);
  if (tagged === null) return { text: text.trim(), stream: null, cut, withheld };
  return { text: tagged[2].trim(), stream: tagged[1] as 'stdout' | 'stderr', cut, withheld };
}

/**
 * A prompt's text without the placeholders Claude Code put at its start for the images it holds (Spec
 * 2337 R6.3, R6.4): at most `images` of them. A placeholder anywhere else stays text.
 */
function withoutImagePlaceholders(text: string, images: number): string {
  for (let count = images; count > 0; count -= 1) {
    const rest = leadingImagePlaceholders(text, count);
    if (rest !== null) return rest;
  }
  return text;
}

/**
 * Take the documents Tower wrote after a prompt's text (Issue #2460) out of its last text part (its images
 * may be recorded after it): they are drawn by name, never as the path. A part left with no text goes.
 */
function takeDocuments(parts: PromptPart[]): string[] {
  let at = parts.length - 1;
  while (at >= 0 && parts[at]!.type === 'image') at -= 1;
  const last = parts[at];
  if (last?.type !== 'text') return [];
  const { text, documents } = splitAttached(last.text);
  if (documents.length === 0) return [];
  if (text.trim() === '') parts.splice(at, 1);
  else parts[at] = { type: 'text', text };
  return documents;
}

function promptParts(entry: ConversationUserEntry): PromptPart[] {
  const origin = entry.origin?.kind;
  const parts: PromptPart[] = [];
  const images = entry.message.content.filter(block => block.type === 'image').length;
  const firstText = entry.message.content.find(block => block.type === 'text');
  let number = 0;
  for (const block of entry.message.content) {
    switch (block.type) {
      case 'tool_result':
        break;
      case 'text':
        parts.push(...parsePromptText(block === firstText ? withoutImagePlaceholders(block.text, images) : block.text, origin));
        break;
      case 'image':
        number += 1;
        parts.push({ type: 'image', number });
        break;
      case 'withheld':
        parts.push({ type: 'withheld' });
        break;
      default:
        parts.push({ type: 'unknown' });
    }
  }
  return parts;
}

class Builder {
  readonly items: ConversationItem[] = [];
  private queue: QueuedItem[] = [];
  private returned: ReturnedToTerminal | null = null;
  private readonly textByMessage = new Map<string, TextItem>();
  private readonly thoughtByMessage = new Map<string, ThoughtItem>();
  private readonly tools = new Map<string, ToolItem>();
  private readonly results = new Map<string, ToolResult>();
  /** Two-entry items whose first half is held and whose second is not yet: the latest last. */
  private readonly waiting = { slash: [] as SlashItem[], compact: [] as CompactedItem[] };

  add(entry: ConversationEntry): void {
    // Results are attached by id from any user entry, a pair's half included.
    if (entry.type === 'user') this.collectResults(entry);
    const half = conversationPairPart(entry);
    if (half !== null) {
      this.pairHalf(entry as ConversationUserEntry | ConversationSystemEntry, half.pair, half.part);
      return;
    }
    switch (entry.type) {
      case 'user':
        this.user(entry);
        return;
      case 'assistant':
        this.assistant(entry);
        return;
      case 'system':
        // `interrupted` (Spec 2410, R8.2): another harness's interrupt marker, drawn as Claude Code's is.
        if (entry.subtype === 'interrupted') this.items.push({ ...this.base(entry, `entry:${entry.uuid}`), kind: 'interrupted', forToolUse: false });
        // `turn_duration`: no item. (`local_command` and `compact_boundary` are pair halves.)
        return;
      case 'queue-operation':
        this.queueOperation(entry);
        return;
    }
  }

  finish(): ConversationModel {
    for (const tool of this.tools.values()) {
      const result = this.results.get(tool.toolUseId) ?? null;
      tool.result = result;
      if (tool.kind === 'sent-message' && result !== null) tool.verdict = sendVerdict(resultText(result), result.isError);
    }
    return { items: [...this.items, ...this.queue], returnedToTerminal: this.returned };
  }

  private base(entry: ConversationEntry, id: string): ItemBase {
    return { id, uuid: entry.uuid, timestamp: entry.timestamp };
  }

  private pairHalf(entry: ConversationUserEntry | ConversationSystemEntry, pair: 'slash' | 'compact', part: 'head' | 'tail'): void {
    if (pair === 'slash') {
      const text = entry.type === 'system' ? entry.content ?? '' : joinedText(entry.message.content);
      if (part === 'head') {
        const item: SlashItem = { ...this.base(entry, `slash:${entry.uuid}`), kind: 'slash', command: slashCommand(text), output: null };
        this.items.push(item);
        this.waiting.slash.push(item);
        return;
      }
      const output = entry.type === 'system'
        ? slashOutput(text, entry.cut ?? null, entry.withheld !== undefined)
        : slashOutput(text, null, false);
      const head = this.waiting.slash.pop();
      if (head !== undefined) head.output = output;
      else this.items.push({ ...this.base(entry, `slash:${entry.uuid}`), kind: 'slash', command: null, output });
      return;
    }
    if (part === 'head') {
      const item: CompactedItem = { ...this.base(entry, `compact:${entry.uuid}`), kind: 'compacted', summary: null };
      this.items.push(item);
      this.waiting.compact.push(item);
      return;
    }
    const content = entry.type === 'user' ? entry.message.content : [];
    const summary = { text: joinedText(content), withheld: content.some(block => block.type === 'withheld') };
    const boundary = this.waiting.compact.pop();
    if (boundary !== undefined) boundary.summary = summary;
    else this.items.push({ ...this.base(entry, `compact:${entry.uuid}`), kind: 'compacted', summary });
  }

  private collectResults(entry: ConversationUserEntry): void {
    for (const block of entry.message.content) {
      if (block.type === 'tool_result') {
        this.results.set(block.tool_use_id, { isError: block.is_error === true, content: block.content });
      }
    }
  }

  private user(entry: ConversationUserEntry): void {
    const content = entry.message.content;
    if (content.length === 0 || content.every(block => block.type === 'tool_result')) return;
    this.returned = null;
    const base = this.base(entry, `entry:${entry.uuid}`);
    const own = content.filter(block => block.type !== 'tool_result');
    if (own.every(block => block.type === 'text')) {
      const interrupted = INTERRUPTED.exec(joinedText(own).trim());
      if (interrupted !== null) {
        this.items.push({ ...base, kind: 'interrupted', forToolUse: interrupted[1] !== undefined });
        return;
      }
    }
    const origin = entry.origin?.kind ?? null;
    const parts = promptParts(entry);
    const onlyMessages = parts.length > 0 && parts.every(part => part.type === 'message');
    const kind = onlyMessages || !isPersonOrigin(origin ?? undefined) ? 'message' : 'prompt';
    if (kind === 'prompt') {
      const documents = takeDocuments(parts);
      this.items.push({ ...base, kind, queued: entry.queued === true, origin, parts, ...(documents.length > 0 ? { documents } : {}) });
      return;
    }
    this.items.push({ ...base, kind, queued: entry.queued === true, origin, parts });
  }

  private assistant(entry: ConversationAssistantEntry): void {
    const messageId = entry.message.id;
    if (entry.thinkingDurationMs !== undefined) {
      if (messageId === undefined) {
        this.items.push({ ...this.base(entry, `thought:${entry.uuid}`), kind: 'thought', durationMs: entry.thinkingDurationMs });
      } else {
        this.thought(entry, messageId).durationMs = entry.thinkingDurationMs;
      }
    }
    entry.message.content.forEach((block, index) => {
      const blockId = `block:${entry.uuid}:${index}`;
      switch (block.type) {
        case 'text': {
          if (messageId === undefined) {
            this.items.push({ ...this.base(entry, blockId), kind: entry.isApiErrorMessage === true ? 'api-error' : 'text', text: block.text });
            return;
          }
          let item = this.textByMessage.get(messageId);
          if (item === undefined) {
            item = { ...this.base(entry, `msg:${messageId}:text`), kind: 'text', text: block.text };
            this.textByMessage.set(messageId, item);
            this.items.push(item);
          } else {
            item.text = item.text === '' ? block.text : `${item.text}\n\n${block.text}`;
          }
          if (entry.isApiErrorMessage === true) item.kind = 'api-error';
          return;
        }
        case 'thinking':
        case 'redacted_thinking':
          if (messageId === undefined) this.items.push({ ...this.base(entry, blockId), kind: 'thought', durationMs: null });
          else this.thought(entry, messageId);
          return;
        case 'tool_use': {
          const { kind, sent } = toolKind(block.name, block.input, block.cuts ?? []);
          const repeated = this.tools.has(block.id);
          const item: ToolItem = {
            ...this.base(entry, repeated ? blockId : `tool:${block.id}`),
            kind,
            toolUseId: block.id,
            name: block.name,
            input: block.input,
            cuts: block.cuts ?? [],
            result: null,
            sent,
            verdict: null,
          };
          if (!repeated) this.tools.set(block.id, item);
          this.items.push(item);
          return;
        }
        case 'image':
        case 'withheld':
          this.items.push({ ...this.base(entry, blockId), kind: 'terminal-only', block: block.type });
          return;
        case 'unknown':
          this.items.push({ ...this.base(entry, blockId), kind: 'terminal-only', block: block.reason ?? 'unknown' });
          return;
        default:
          // A tool result in an assistant message is not a shape Claude Code writes; shown as unknown.
          this.items.push({ ...this.base(entry, blockId), kind: 'terminal-only', block: 'unknown' });
      }
    });
  }

  /** The "Thought for N s" item of a message, made at its first thinking block or duration. */
  private thought(entry: ConversationAssistantEntry, messageId: string): ThoughtItem {
    const held = this.thoughtByMessage.get(messageId);
    if (held !== undefined) return held;
    const item: ThoughtItem = { ...this.base(entry, `msg:${messageId}:thought`), kind: 'thought', durationMs: null };
    this.thoughtByMessage.set(messageId, item);
    this.items.push(item);
    return item;
  }

  private queueOperation(entry: ConversationQueueEntry): void {
    const content = entry.content ?? '';
    switch (entry.operation) {
      case 'enqueue': {
        const parts = parsePromptText(content, undefined);
        this.queue.push({
          ...this.base(entry, `queued:${entry.uuid}`),
          kind: 'queued',
          content,
          parts,
          message: parts.length > 0 && parts.every(part => part.type === 'message'),
        });
        this.returned = null;
        return;
      }
      case 'dequeue':
        this.queue.shift();
        return;
      case 'remove': {
        const index = this.queue.findIndex(line => line.content === content);
        if (index !== -1) this.queue.splice(index, 1);
        return;
      }
      case 'popAll':
        if (this.queue.length > 0) this.returned = { lines: this.queue.length, timestamp: entry.timestamp };
        this.queue = [];
        return;
    }
  }
}

/** The items a run of entries draws, in record order, then the lines still queued. */
export function buildConversation(entries: readonly ConversationEntry[]): ConversationModel {
  const builder = new Builder();
  for (const entry of entries) builder.add(entry);
  return builder.finish();
}

// --- The entries the page holds ---

/**
 * The entries the page holds for one session, in record order, each once: an entry whose `uuid`
 * is already held is ignored, whichever route brought it (the initial window, a reconnect, "Show
 * earlier"). `entries` is a new array after every change.
 */
export class EntryLog {
  private readonly held = new Set<string>();
  private list: readonly ConversationEntry[] = [];

  get entries(): readonly ConversationEntry[] {
    return this.list;
  }

  /** Entries after those held (the stream). Returns how many were new. */
  append(entries: readonly ConversationEntry[]): number {
    const fresh = this.fresh(entries);
    if (fresh.length > 0) this.list = [...this.list, ...fresh];
    return fresh.length;
  }

  /** Entries before those held ("Show earlier"). Returns how many were new. */
  prepend(entries: readonly ConversationEntry[]): number {
    const fresh = this.fresh(entries);
    if (fresh.length > 0) this.list = [...fresh, ...this.list];
    return fresh.length;
  }

  /** Drop every entry: a reset, or a new session (R3.2, R3.5). */
  clear(): void {
    this.held.clear();
    this.list = [];
  }

  private fresh(entries: readonly ConversationEntry[]): ConversationEntry[] {
    const fresh: ConversationEntry[] = [];
    for (const entry of entries) {
      if (this.held.has(entry.uuid)) continue;
      this.held.add(entry.uuid);
      fresh.push(entry);
    }
    return fresh;
  }
}

// --- Rows: what the list draws ---

/** More than this between two items draws a quiet time line between them (R5.9). */
export const TIME_LINE_GAP_MS = 10 * 60 * 1000;

/** A quiet line naming the time, between two items more than ten minutes apart. */
export interface TimeLineRow {
  kind: 'time';
  id: string;
  /** The later item's time. */
  timestamp: string;
  gapMs: number;
}

/** "New session": the agent's session changed, and the previous session's items were dropped (R3.2). */
export interface SessionDividerRow {
  kind: 'session';
  id: string;
  sessionId: string;
}

/**
 * "N steps hidden": a run of items the person has not chosen to show (Issue #2258), drawn as one quiet
 * line where the run was. Pressing it shows the run in place.
 */
export interface HiddenRunRow {
  kind: 'hidden';
  /** By the run's first item. */
  id: string;
  /** The run's first entry: a frozen live card is placed among rows by it (`cards.ts`). */
  uuid: string;
  /** The items it stands for. */
  itemIds: string[];
}

export type ConversationRow = ConversationItem | TimeLineRow | SessionDividerRow | HiddenRunRow;

/** Which "Also show" choice draws this item, or null for a kind always drawn (Issue #2258). */
export function showGroupOf(item: ConversationItem): ShowGroup | null {
  switch (item.kind) {
    case 'tool':
    case 'subagent':
      return 'tools';
    case 'thought':
      return 'thinking';
    case 'message':
    case 'sent-message':
      return 'messages';
    case 'queued':
      // A line of the person's is always drawn; one that is only another agent's message goes with messages.
      return item.message ? 'messages' : null;
    case 'compacted':
      return 'compaction';
    default:
      return null;
  }
}

export interface LayoutOptions {
  /** View options' "Also show" choices. */
  alsoShow: AlsoShow;
  /** Items of hidden runs the person opened in place: each is drawn, whatever its box says. */
  opened: ReadonlySet<string>;
  /** The session the items belong to, when it replaced an earlier one: the rows start with a divider. */
  newSession: string | null;
}

/**
 * The rows the list draws: the session divider, the items, and a time line wherever two drawn items
 * are more than ten minutes apart. Each run of items the person has not chosen to show, and has not
 * opened in place, is one "N steps hidden" row where it was: an opened run is the items its line
 * counted, so items that join it later (the agent still working, "Show earlier") are a run of their own.
 * Time lines measure between the items drawn.
 */
export function layoutConversation(
  items: readonly ConversationItem[],
  options: LayoutOptions,
): { rows: ConversationRow[]; hidden: number } {
  const rows: ConversationRow[] = [];
  if (options.newSession !== null) rows.push({ kind: 'session', id: `session:${options.newSession}`, sessionId: options.newSession });
  let hidden = 0;
  let previous: number | null = null;
  const draw = (item: ConversationItem) => {
    const at = Date.parse(item.timestamp);
    if (!Number.isNaN(at)) {
      if (previous !== null && at - previous > TIME_LINE_GAP_MS) {
        rows.push({ kind: 'time', id: `time:${item.id}`, timestamp: item.timestamp, gapMs: at - previous });
      }
      previous = at;
    }
    rows.push(item);
  };
  const isHidden = (item: ConversationItem) => {
    const group = showGroupOf(item);
    return group !== null && !options.alsoShow[group] && !options.opened.has(item.id);
  };
  for (let index = 0; index < items.length;) {
    if (!isHidden(items[index])) {
      draw(items[index]);
      index += 1;
      continue;
    }
    let end = index;
    while (end < items.length && isHidden(items[end])) end += 1;
    const run = items.slice(index, end);
    rows.push({ kind: 'hidden', id: `hidden:${run[0].id}`, uuid: run[0].uuid, itemIds: run.map(item => item.id) });
    hidden += run.length;
    index = end;
  }
  return { rows, hidden };
}

/** The hidden-run line's words: "14 steps hidden". */
export function hiddenRunText(count: number): string {
  return `${count} ${count === 1 ? 'step' : 'steps'} hidden`;
}

// --- A tool's primary argument ---

/** The keys the lifecycle reporter takes a tool's primary argument from, in order (`lifecycle-reporter.ts`). */
const PRIMARY_ARGUMENT_KEYS = ['command', 'file_path', 'notebook_path', 'path', 'url', 'pattern', 'query', 'description', 'prompt'];

/** A tool call's primary argument by the reporter's rule (R5.5); AskUserQuestion's first question. */
export function primaryArgument(name: string, input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  const fields = input as Record<string, unknown>;
  if (name === 'AskUserQuestion') {
    const questions = fields.questions;
    if (Array.isArray(questions) && typeof questions[0] === 'object' && questions[0] !== null) {
      const question = (questions[0] as Record<string, unknown>).question;
      if (typeof question === 'string') return question;
    }
    return '';
  }
  for (const key of PRIMARY_ARGUMENT_KEYS) {
    const value = fields[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return '';
}
