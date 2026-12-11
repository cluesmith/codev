/**
 * Spec 2136, plan phase 9: a Claude Code record written from the scenarios' fixture entries, for a
 * real Tower to read. Each entry is written as the raw line Claude Code would have written for it, so
 * that Tower's allowlist (`servers/conversation/allowlist.ts`) passes back exactly that entry: a
 * withheld block as text with an unbalanced reminder, a cut string as the text and as many bytes more
 * as the cut says, a queued line taken into a turn as a `queued_command` attachment.
 *
 * Tower gives a queue operation the uuid `queue-<byte offset of its line>` (the record gives it none),
 * so the writer returns, for each entry, the uuid Tower will serve it with.
 *
 * Times are moved to the real clock, keeping the gaps between entries: the live card's swap takes only
 * a reply recorded since its turn started, by Tower's clock.
 */

import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  ConversationBlock,
  ConversationEntry,
  ConversationInputCut,
  ConversationResultPart,
} from '@cluesmith/codev-types';

/** The Claude Code version every written line names (the fixture's misfit names the same). */
export const RECORD_VERSION = '2.1.340';

/** Text with a reminder that never closes: Tower withholds it. */
const UNBALANCED_REMINDER = '<system-reminder>A reminder the record never closed.';

/** A PNG, as an image block's source. */
const IMAGE_SOURCE = { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };

type Raw = Record<string, unknown>;

/** A string `cut` bytes longer than the shown `text`: Tower cuts it back to `text`. */
function uncut(text: string, cut: number | undefined): string {
  return cut === undefined ? text : `${text}${'x'.repeat(cut)}`;
}

/** A tool call's input with each cut string made whole again. */
function uncutInput(input: unknown, cuts: readonly ConversationInputCut[] | undefined): unknown {
  if (cuts === undefined || cuts.length === 0) return input;
  const copy = JSON.parse(JSON.stringify(input)) as unknown;
  for (const { path, cut } of cuts) {
    if (path.length === 0) return uncut(String(copy), cut);
    let parent = copy as Record<string | number, unknown>;
    for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, unknown>;
    const last = path[path.length - 1];
    parent[last] = uncut(String(parent[last]), cut);
  }
  return copy;
}

function rawPart(part: ConversationResultPart): Raw {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: uncut(part.text, part.cut) };
    case 'image':
      return { type: 'image', source: IMAGE_SOURCE };
    case 'withheld':
      return { type: 'text', text: UNBALANCED_REMINDER };
    default:
      return { type: 'tool_reference', tool_name: 'invented' };
  }
}

function rawBlock(block: ConversationBlock): Raw {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text };
    case 'thinking':
      return { type: 'thinking', thinking: 'Invented thinking, never shown.', signature: 'c2lnbmF0dXJl' };
    case 'redacted_thinking':
      return { type: 'redacted_thinking', data: 'cmVkYWN0ZWQ=' };
    case 'image':
      return { type: 'image', source: IMAGE_SOURCE };
    case 'withheld':
      return { type: 'text', text: UNBALANCED_REMINDER };
    case 'tool_use':
      return { type: 'tool_use', id: block.id, name: block.name, input: uncutInput(block.input, block.cuts) };
    case 'tool_result':
      return {
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        ...(block.is_error === undefined ? {} : { is_error: block.is_error }),
        content: block.content.map(rawPart),
      };
    default:
      return { type: 'server_tool_use', id: 'srvtoolu_invented', name: 'web_search', input: {} };
  }
}

/** The raw line Claude Code would have written for `entry`, in session `sessionId` at `cwd`. */
export function rawEntry(entry: ConversationEntry, sessionId: string, cwd: string, timestamp: string): Raw {
  const common = { sessionId, cwd, version: RECORD_VERSION, timestamp, ...(entry.isSidechain === undefined ? {} : { isSidechain: entry.isSidechain }) };
  switch (entry.type) {
    case 'user': {
      const content = entry.message.content.map(rawBlock);
      if (entry.queued === true) {
        return { type: 'attachment', uuid: entry.uuid, ...common, attachment: { type: 'queued_command', prompt: content, ...(entry.origin === undefined ? {} : { origin: entry.origin }) } };
      }
      return {
        type: 'user',
        uuid: entry.uuid,
        ...common,
        message: { role: 'user', content },
        ...(entry.origin === undefined ? {} : { origin: entry.origin }),
        ...(entry.isCompactSummary === undefined ? {} : { isCompactSummary: entry.isCompactSummary }),
        ...(entry.permissionMode === undefined ? {} : { permissionMode: entry.permissionMode }),
      };
    }
    case 'assistant':
      return {
        type: 'assistant',
        uuid: entry.uuid,
        ...common,
        message: { ...(entry.message.id === undefined ? {} : { id: entry.message.id }), role: 'assistant', content: entry.message.content.map(rawBlock) },
        ...(entry.isApiErrorMessage === undefined ? {} : { isApiErrorMessage: entry.isApiErrorMessage }),
        ...(entry.thinkingDurationMs === undefined ? {} : { thinkingDurationMs: entry.thinkingDurationMs }),
      };
    case 'system': {
      const content = entry.withheld !== undefined
        ? UNBALANCED_REMINDER
        : entry.content === undefined ? (entry.subtype === 'local_command' ? '' : undefined) : uncut(entry.content, entry.cut);
      return {
        type: 'system',
        uuid: entry.uuid,
        ...common,
        subtype: entry.subtype,
        ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
        ...(content === undefined ? {} : { content }),
      };
    }
    case 'queue-operation':
      return { type: 'queue-operation', operation: entry.operation, ...common, ...(entry.content === undefined ? {} : { content: entry.content }) };
  }
}

/** A line Tower cannot fit (R11.2): a user entry whose content is neither text nor blocks. */
export function misfitLine(sessionId: string, cwd: string): Raw {
  return { type: 'user', uuid: `misfit-${Date.now()}`, sessionId, cwd, version: RECORD_VERSION, timestamp: new Date().toISOString(), message: { role: 'user', content: 42 } };
}

/**
 * One session's record file. `write` appends entries and returns the uuids Tower serves them with;
 * times move to the real clock, the first batch ending a second ago and each later entry no earlier
 * than now, the gaps between a batch's entries kept.
 */
export class RecordFile {
  /** The fixture clock's offset to the real clock, set by the first batch. */
  private offset: number | null = null;
  private lastAt = 0;

  constructor(readonly path: string, readonly sessionId: string, readonly cwd: string) {}

  get exists(): boolean {
    try {
      return statSync(this.path).isFile();
    } catch {
      return false;
    }
  }

  write(entries: readonly ConversationEntry[]): string[] {
    mkdirSync(dirname(this.path), { recursive: true });
    if (!this.exists) writeFileSync(this.path, '');
    if (entries.length === 0) return [];
    const times = entries.map(entry => Date.parse(entry.timestamp));
    let offset: number;
    if (this.offset === null) {
      offset = Date.now() - 1000 - times[times.length - 1];
      this.offset = offset;
    } else {
      // A later batch is never written before now: the reply of a turn under way is recorded after its start.
      offset = Math.max(this.offset, Date.now() - times[0]);
      this.offset = offset;
    }
    let size = statSync(this.path).size;
    const uuids: string[] = [];
    let text = '';
    entries.forEach((entry, index) => {
      const at = Math.max(times[index] + offset, this.lastAt + 1);
      this.lastAt = at;
      const line = `${JSON.stringify(rawEntry(entry, this.sessionId, this.cwd, new Date(at).toISOString()))}\n`;
      uuids.push(entry.type === 'queue-operation' ? `queue-${size}` : entry.uuid);
      size += Buffer.byteLength(line, 'utf8');
      text += line;
    });
    appendFileSync(this.path, text);
    return uuids;
  }

  writeMisfit(): void {
    appendFileSync(this.path, `${JSON.stringify(misfitLine(this.sessionId, this.cwd))}\n`);
  }

}
