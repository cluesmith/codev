/**
 * What of a Codex record leaves Tower (Spec 2410, R6): an allowlist, never a filter. Every entry the page
 * gets is built afresh from named fields of one line, read in the light of the record's head (its history
 * mode, `head.ts`); nothing is kept between lines, so a window read backward gives the same entries as one
 * read forward. Pairing a call with its output is the page's, by the call's id (R6.4).
 *
 * - **Required** means a line that passes and lacks it, or holds it in another type, is a misfit (R9.2):
 *   the page hands the person the terminal. Everything else named is optional and left out when absent.
 * - A line of a kind that does not pass is dropped and counted by a fixed reason, never record text.
 * - Never passed (R6.6): the working directory, git details, the model, instructions, account ids, token
 *   usage, rate limits, approval policy, environment context, `AGENTS.md` text, a compaction's summary,
 *   reasoning text, image data or paths, and every field not named here. No `response_item` message of any
 *   role passes, in either mode: that is where injected context is.
 *
 * The entries are the page's existing model (R6.9). Codex's tool steps carry names of their own, all
 * beginning `codex.`, so none is taken for a Claude Code tool. Their inputs, as the page reads them:
 *
 * | name | input |
 * |---|---|
 * | `codex.command` | `command` (string); from a paginated record also `status` and `exit_code` when present |
 * | `codex.file-change` | `changes`: `{ path, kind: 'add' \| 'delete' \| 'update', diff? }[]`; `status` when present |
 * | `codex.patch` | `patch`: the patch text |
 * | `codex.plan` | `text` (paginated); `explanation` and `steps: { step, status }[]` (legacy `update_plan`) |
 * | `codex.mcp` | `server`, `tool`, `status`; `arguments` when present |
 * | `codex.web-search` | `query` |
 * | `codex.tool` | `name`; `arguments` (parsed JSON, or its text) or `input` (a custom tool's text) |
 *
 * A result is a user entry's tool-result block naming the call's id: output text parts, `is_error` when the
 * step failed or was declined (paginated records say so; legacy ones do not).
 */

import {
  TOOL_RESULT_CUT_BYTES,
  type ConversationAssistantEntry,
  type ConversationBlock,
  type ConversationInputCut,
  type ConversationResultPart,
  type ConversationSystemEntry,
  type ConversationToolUseBlock,
  type ConversationUserEntry,
} from '@cluesmith/codev-types';
import { cutInput, cutUtf8 } from '../../allowlist.js';
import type { HarnessLineResult } from '../types.js';
import type { CodexHead } from './head.js';

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A line that passes but does not fit: its reason is a fixed string. */
class Misfit extends Error {}

/** Why a line was dropped: counted by the reader. */
export type CodexDropReason =
  /** A line type that never passes (`turn_context`, `compacted`, `token_count`, anything new). */
  | 'line-type'
  /** The head line itself, or a later `session_meta`. */
  | 'session-meta'
  /** An `event_msg` type that does not pass in the record's mode. */
  | 'event-type'
  /** An `item_completed` item kind that does not pass. */
  | 'item-kind'
  /** A `response_item` that does not pass: every message, reasoning, and every one in a paginated record. */
  | 'response-item'
  /** A line of the other history mode (`item_completed` in a legacy record). */
  | 'other-mode'
  /** `turn_aborted` for a reason other than an interrupt. */
  | 'turn-aborted'
  /** A message with nothing the page draws in it. */
  | 'empty-message';

export const LINE_NOT_SHAPED = 'a line is not a Codex record line (type and payload)';

const FAILED_STATUSES: ReadonlySet<string> = new Set(['failed', 'declined']);
/** Legacy tool names drawn as a command (R6.4). */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['shell', 'exec_command', 'local_shell', 'shell_command']);

function required<T>(value: unknown, check: (value: unknown) => value is T, what: string, field: string): T {
  if (!check(value)) throw new Misfit(`${what} lacks ${field}`);
  return value;
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isArray = (value: unknown): value is unknown[] => Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

/** The line's time: required of every line that passes. */
function timeOf(raw: Raw): string {
  return required(raw.timestamp, isString, 'a line the view passes', 'timestamp');
}

function user(uuid: string, timestamp: string, content: ConversationBlock[]): ConversationUserEntry {
  return { uuid, timestamp, type: 'user', message: { role: 'user', content } };
}

function assistant(uuid: string, timestamp: string, content: ConversationBlock[]): ConversationAssistantEntry {
  return { uuid, timestamp, type: 'assistant', message: { role: 'assistant', content } };
}

function system(uuid: string, timestamp: string, subtype: ConversationSystemEntry['subtype']): ConversationSystemEntry {
  return { uuid, timestamp, type: 'system', subtype };
}

/** A tool step's call, its input's strings cut (R6.7). */
function call(uuid: string, timestamp: string, id: string, name: string, input: Raw): ConversationAssistantEntry {
  const cuts: ConversationInputCut[] = [];
  const block: ConversationToolUseBlock = { type: 'tool_use', id, name, input: cutInput(input, [], cuts) };
  if (cuts.length > 0) block.cuts = cuts;
  return assistant(uuid, timestamp, [block]);
}

/** A tool step's result, for the call with id `id`. */
function result(uuid: string, timestamp: string, id: string, content: ConversationResultPart[], isError: boolean): ConversationUserEntry {
  return user(uuid, timestamp, [{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content }]);
}

/** Output text as a result part, cut (R6.7). */
function textPart(text: string): ConversationResultPart {
  const { text: kept, cut } = cutUtf8(text, TOOL_RESULT_CUT_BYTES);
  return cut === undefined ? { type: 'text', text: kept } : { type: 'text', text: kept, cut };
}

/** The named fields that are present: one left undefined is left out. */
function present(fields: Record<string, unknown>): Raw {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A command as one string: a string as it is, an array of strings joined with spaces. */
function commandText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (isStringArray(value)) return value.join(' ');
  return undefined;
}

/** Arguments as JSON when they parse, else their text. */
function parsedArguments(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

// --- paginated records (R6.3) ---

function paginatedItem(item: Raw, uuid: string, timestamp: () => string): HarnessLineResult {
  const kind = item.type as string;
  const what = `a ${kind} item`;
  switch (kind) {
    case 'UserMessage': {
      required(item.id, isString, what, 'id');
      const content: ConversationBlock[] = [];
      for (const part of required(item.content, isArray, what, 'content')) {
        if (!isObject(part)) continue;
        if (part.type === 'text' && typeof part.text === 'string') content.push({ type: 'text', text: part.text });
        else if (part.type === 'image' || part.type === 'local_image') content.push({ type: 'image' });
      }
      if (content.length === 0) return { drop: 'empty-message' };
      return { entry: user(uuid, timestamp(), content) };
    }
    case 'AgentMessage': {
      required(item.id, isString, what, 'id');
      const content: ConversationBlock[] = [];
      for (const part of required(item.content, isArray, what, 'content')) {
        if (isObject(part) && part.type === 'Text' && typeof part.text === 'string') content.push({ type: 'text', text: part.text });
      }
      if (content.length === 0) return { drop: 'empty-message' };
      return { entry: assistant(uuid, timestamp(), content) };
    }
    case 'Reasoning':
      required(item.id, isString, what, 'id');
      return { entry: assistant(uuid, timestamp(), [{ type: 'thinking' }]) };
    case 'CommandExecution': {
      const id = required(item.id, isString, what, 'id');
      const command = required(item.command, isStringArray, what, 'command');
      const status = required(item.status, isString, what, 'status');
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const at = timestamp();
      const output = typeof item.aggregated_output === 'string' ? [textPart(item.aggregated_output)] : [];
      return {
        entries: [
          call(`${uuid}:call`, at, id, 'codex.command', present({ command: command.join(' '), status, exit_code: exitCode })),
          result(`${uuid}:result`, at, id, output, FAILED_STATUSES.has(status) || (exitCode !== undefined && exitCode !== 0)),
        ],
      };
    }
    case 'FileChange': {
      const id = required(item.id, isString, what, 'id');
      const changes = required(item.changes, isObject, what, 'changes');
      const status = optionalString(item.status);
      const files: Raw[] = [];
      for (const [path, change] of Object.entries(changes)) {
        if (!isObject(change)) continue;
        if (change.type === 'add' || change.type === 'delete') files.push({ path, kind: change.type });
        else if (change.type === 'update') files.push(present({ path, kind: 'update', diff: optionalString(change.unified_diff) }));
      }
      const at = timestamp();
      return {
        entries: [
          call(`${uuid}:call`, at, id, 'codex.file-change', present({ changes: files, status })),
          result(`${uuid}:result`, at, id, [], status !== undefined && FAILED_STATUSES.has(status)),
        ],
      };
    }
    case 'McpToolCall': {
      const id = required(item.id, isString, what, 'id');
      const server = required(item.server, isString, what, 'server');
      const tool = required(item.tool, isString, what, 'tool');
      const status = required(item.status, isString, what, 'status');
      const output: ConversationResultPart[] = [];
      if (isObject(item.result) && Array.isArray(item.result.content)) {
        for (const part of item.result.content) {
          if (isObject(part) && part.type === 'text' && typeof part.text === 'string') output.push(textPart(part.text));
        }
      }
      const error = isObject(item.error) && typeof item.error.message === 'string' ? item.error.message : undefined;
      if (error !== undefined) output.push(textPart(error));
      const at = timestamp();
      return {
        entries: [
          call(`${uuid}:call`, at, id, 'codex.mcp', present({ server, tool, arguments: item.arguments, status })),
          result(`${uuid}:result`, at, id, output, error !== undefined || FAILED_STATUSES.has(status)),
        ],
      };
    }
    case 'WebSearch': {
      const id = required(item.id, isString, what, 'id');
      const query = required(item.query, isString, what, 'query');
      return { entry: call(uuid, timestamp(), id, 'codex.web-search', { query }) };
    }
    case 'Plan': {
      const id = required(item.id, isString, what, 'id');
      const text = required(item.text, isString, what, 'text');
      return { entry: call(uuid, timestamp(), id, 'codex.plan', { text }) };
    }
    case 'ContextCompaction':
      required(item.id, isString, what, 'id');
      return { entry: system(uuid, timestamp(), 'compact_boundary') };
    default:
      return { drop: 'item-kind' };
  }
}

// --- legacy records (R6.4) ---

function legacyEvent(payload: Raw, uuid: string, timestamp: () => string): HarnessLineResult {
  switch (payload.type) {
    case 'user_message': {
      const message = required(payload.message, isString, 'a user_message', 'message');
      const content: ConversationBlock[] = message === '' ? [] : [{ type: 'text', text: message }];
      for (const images of [payload.images, payload.local_images]) {
        if (Array.isArray(images)) for (let i = 0; i < images.length; i += 1) content.push({ type: 'image' });
      }
      if (content.length === 0) return { drop: 'empty-message' };
      return { entry: user(uuid, timestamp(), content) };
    }
    case 'agent_message': {
      const message = required(payload.message, isString, 'an agent_message', 'message');
      if (message === '') return { drop: 'empty-message' };
      return { entry: assistant(uuid, timestamp(), [{ type: 'text', text: message }]) };
    }
    case 'agent_reasoning':
      return { entry: assistant(uuid, timestamp(), [{ type: 'thinking' }]) };
    case 'context_compacted':
      return { entry: system(uuid, timestamp(), 'compact_boundary') };
    case 'item_completed':
      return { drop: 'other-mode' };
    default:
      return { drop: 'event-type' };
  }
}

/** A legacy call by its name: a command, a patch, a plan, or a tool by name (R6.4). */
function legacyCall(uuid: string, timestamp: string, id: string, name: string, args: unknown): ConversationAssistantEntry {
  if (COMMAND_TOOLS.has(name) && isObject(args)) {
    const command = commandText(args.command ?? args.cmd);
    if (command !== undefined) return call(uuid, timestamp, id, 'codex.command', { command });
  }
  if (name === 'apply_patch') {
    const patch = typeof args === 'string' ? args : isObject(args) ? optionalString(args.input) : undefined;
    if (patch !== undefined) return call(uuid, timestamp, id, 'codex.patch', { patch });
  }
  if (name === 'update_plan' && isObject(args)) {
    const steps = Array.isArray(args.plan)
      ? args.plan.filter(isObject).map(step => present({ step: optionalString(step.step), status: optionalString(step.status) }))
      : undefined;
    return call(uuid, timestamp, id, 'codex.plan', present({ explanation: optionalString(args.explanation), steps }));
  }
  return call(uuid, timestamp, id, 'codex.tool', { name, arguments: args });
}

function legacyResponse(payload: Raw, uuid: string, timestamp: () => string): HarnessLineResult {
  switch (payload.type) {
    case 'function_call': {
      const name = required(payload.name, isString, 'a function_call', 'name');
      const args = required(payload.arguments, isString, 'a function_call', 'arguments');
      const id = required(payload.call_id, isString, 'a function_call', 'call_id');
      return { entry: legacyCall(uuid, timestamp(), id, name, parsedArguments(args)) };
    }
    case 'custom_tool_call': {
      const name = required(payload.name, isString, 'a custom_tool_call', 'name');
      const input = required(payload.input, isString, 'a custom_tool_call', 'input');
      const id = required(payload.call_id, isString, 'a custom_tool_call', 'call_id');
      if (name === 'apply_patch') return { entry: call(uuid, timestamp(), id, 'codex.patch', { patch: input }) };
      return { entry: call(uuid, timestamp(), id, 'codex.tool', { name, input }) };
    }
    case 'local_shell_call': {
      const action = required(payload.action, isObject, 'a local_shell_call', 'action');
      const id = optionalString(payload.call_id) ?? uuid;
      return { entry: call(uuid, timestamp(), id, 'codex.command', { command: commandText(action.command) ?? '' }) };
    }
    case 'function_call_output':
    case 'custom_tool_call_output': {
      const what = `a ${payload.type}`;
      const id = required(payload.call_id, isString, what, 'call_id');
      const output = payload.output;
      let parts: ConversationResultPart[];
      if (typeof output === 'string') parts = [textPart(output)];
      else if (Array.isArray(output)) {
        parts = output.filter(isObject).filter(part => typeof part.text === 'string').map(part => textPart(part.text as string));
      } else throw new Misfit(`${what} lacks output`);
      return { entry: result(uuid, timestamp(), id, parts, false) };
    }
    default:
      return { drop: 'response-item' };
  }
}

// --- every line ---

/**
 * One line of a Codex record, parsed into a JSON object, at byte `offset` of its file (its entries' ids,
 * R6.8), read in the light of `head` (`readCodexHead`'s answer).
 */
export function allowCodexLine(raw: Raw, offset: number, head: unknown): HarnessLineResult {
  if (typeof raw.type !== 'string' || !isObject(raw.payload)) return { misfit: LINE_NOT_SHAPED };
  const payload = raw.payload;
  const mode = (head as CodexHead | undefined)?.mode ?? 'legacy';
  const uuid = `codex:${offset}`;
  const timestamp = () => timeOf(raw);
  try {
    switch (raw.type) {
      case 'session_meta':
        return { drop: 'session-meta' };
      case 'event_msg':
        // Both modes (R6.5): the interrupt marker.
        if (payload.type === 'turn_aborted') {
          return payload.reason === 'interrupted' ? { entry: system(uuid, timestamp(), 'interrupted') } : { drop: 'turn-aborted' };
        }
        if (mode === 'legacy') return legacyEvent(payload, uuid, timestamp);
        if (payload.type !== 'item_completed') return { drop: 'event-type' };
        if (!isObject(payload.item) || typeof payload.item.type !== 'string') throw new Misfit('an item_completed line lacks item');
        return paginatedItem(payload.item, uuid, timestamp);
      case 'response_item':
        return mode === 'legacy' ? legacyResponse(payload, uuid, timestamp) : { drop: 'response-item' };
      default:
        return { drop: 'line-type' };
    }
  } catch (err) {
    if (err instanceof Misfit) return { misfit: err.message };
    throw err;
  }
}
