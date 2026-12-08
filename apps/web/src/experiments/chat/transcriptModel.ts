/**
 * Experiment 2122: Claude Code's session transcript (one JSON object per line) → the items the
 * chat view draws. EXPERIMENT CODE.
 *
 * The transcript format is Claude Code's and is not documented as stable (see the write-up,
 * question 7, for every field this reads). Read defensively: an entry this does not recognise is
 * counted and skipped, never fatal.
 *
 * Fields relied on: `type` (user | assistant | system | summary | attachment | …), `uuid`,
 * `timestamp`, `isSidechain`, `isMeta`, `isCompactSummary`, `isApiErrorMessage`,
 * `message.content` (a string, or blocks: text, thinking, redacted_thinking, tool_use {id, name,
 * input}, tool_result {tool_use_id, content, is_error}, image), `message.id` (one assistant
 * message is written as several entries, one per block, sharing it), `subtype` on system entries.
 */
import { extractNotices, parseCommand, splitMail, type MailFrame, type Notice } from './mail.js';

export type Item =
  | { kind: 'prompt'; key: string; text: string; at: string | null }
  | (MailFrame & { key: string; at: string | null })
  | (Notice & { key: string; at: string | null })
  | { kind: 'command'; key: string; name: string; args: string; output: string | null; at: string | null }
  | { kind: 'text'; key: string; text: string; at: string | null }
  | { kind: 'thinking'; key: string; text: string; durationMs: number | null; at: string | null }
  | { kind: 'tool'; key: string; id: string; name: string; input: Record<string, unknown>; result: ToolResult | null; at: string | null }
  | { kind: 'compact'; key: string; text: string; at: string | null }
  | { kind: 'error'; key: string; text: string; at: string | null }
  | { kind: 'image'; key: string; at: string | null };

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface Model {
  items: Item[];
  /** Entry types seen and not drawn, with counts (for the write-up's completeness table). */
  skipped: Record<string, number>;
  /** Sub-agent entries (isSidechain) seen in this file. */
  sidechainEntries: number;
  /** The permission mode recorded on the latest user turn (Claude Code writes it on each). */
  mode: string | null;
}

type Entry = Record<string, any>;

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c?.type === 'text' ? String(c.text ?? '') : c?.type === 'image' ? '[image]' : '')).join('\n');
  }
  return '';
}

/** The text of a user turn, split into prompt, mail and notices. */
function userTextItems(raw: string, key: string, at: string | null, meta: boolean): Item[] {
  const items: Item[] = [];
  // Claude Code (2.1.339) records pasted text inside <pasted_content id="…"> tags; Tower delivers
  // every afx message as a paste, so mail arrives wrapped in them.
  const text = raw.replace(/<\/?pasted_content(?: id="[^"]*")?>/g, '');
  // Claude Code's marker for a turn stopped after output began.
  if (/^\[Request interrupted by user( for tool use)?\]$/.test(text.trim())) return [{ kind: 'error', key, text: 'Interrupted', at }];
  const cmd = parseCommand(text);
  if (cmd) return [{ kind: 'command', key, name: cmd.name, args: cmd.args, output: null, at }];
  const { notices, rest } = extractNotices(text);
  notices.forEach((n, i) => items.push({ ...n, key: `${key}:n${i}`, at }));
  splitMail(rest).forEach((part, i) => {
    if (part.kind === 'mail') items.push({ ...part, key: `${key}:m${i}`, at });
    else if (meta) items.push({ kind: 'notice', label: 'Note', summary: part.text.split('\n')[0].slice(0, 120), body: part.text, key: `${key}:t${i}`, at });
    else items.push({ kind: 'prompt', key: `${key}:t${i}`, text: part.text, at });
  });
  return items;
}

/**
 * A command's output, recorded after the command as its own entry: attach it to the latest
 * command still without output (an empty output just closes it). True when it was one.
 */
function attachCommandOutput(items: Item[], content: string): boolean {
  const m = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>\s*$/.exec(content);
  if (!m) return false;
  for (let i = items.length - 1; i >= 0 && i >= items.length - 4; i--) {
    const it = items[i];
    if (it.kind === 'command' && it.output === null) { it.output = m[2].trim(); return true; }
  }
  // No command to attach to: an empty output is dropped, anything else is shown as a notice.
  return m[2].trim() === '';
}

export function buildModel(entries: Entry[]): Model {
  const items: Item[] = [];
  const skipped: Record<string, number> = {};
  const tools = new Map<string, Extract<Item, { kind: 'tool' }>>();
  const seenBlocks = new Set<string>();
  let sidechainEntries = 0;
  let mode: string | null = null;
  const skip = (what: string) => { skipped[what] = (skipped[what] ?? 0) + 1; };

  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const at = typeof e.timestamp === 'string' ? e.timestamp : null;
    const key = String(e.uuid ?? `${items.length}`);
    if (e.isSidechain === true) { sidechainEntries++; continue; }

    if (e.type === 'user') {
      if (typeof e.permissionMode === 'string') mode = e.permissionMode;
      const content = e.message?.content;
      if (e.isCompactSummary === true) {
        items.push({ kind: 'compact', key, text: resultText(content), at });
        continue;
      }
      if (typeof content === 'string') {
        if (attachCommandOutput(items, content)) continue;
        items.push(...userTextItems(content, key, at, e.isMeta === true));
        continue;
      }
      if (Array.isArray(content)) {
        content.forEach((block: Entry, i: number) => {
          if (block?.type === 'tool_result') {
            const tool = tools.get(block.tool_use_id);
            const result = { text: resultText(block.content), isError: block.is_error === true };
            if (tool) tool.result = result;
            else skip('tool_result-without-call');
          } else if (block?.type === 'text') {
            items.push(...userTextItems(String(block.text ?? ''), `${key}:${i}`, at, e.isMeta === true));
          } else if (block?.type === 'image') {
            items.push({ kind: 'image', key: `${key}:${i}`, at });
          } else skip(`user-block:${block?.type}`);
        });
        continue;
      }
      skip('user-unknown');
      continue;
    }

    if (e.type === 'assistant') {
      const content = e.message?.content;
      const messageId = String(e.message?.id ?? key);
      if (e.isApiErrorMessage === true) {
        items.push({ kind: 'error', key, text: resultText(content), at });
        continue;
      }
      if (!Array.isArray(content)) { skip('assistant-unknown'); continue; }
      content.forEach((block: Entry, i: number) => {
        // One message is written as several entries; a block can be written again in a later one.
        const blockKey = `${messageId}:${block?.id ?? `${block?.type}:${i}:${String(block?.text ?? block?.thinking ?? '').length}`}`;
        if (seenBlocks.has(blockKey)) return;
        seenBlocks.add(blockKey);
        if (block?.type === 'text') {
          if (String(block.text ?? '').trim()) items.push({ kind: 'text', key: blockKey, text: String(block.text), at });
        } else if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
          // Claude Code 2.1.339 records thinking with empty text and only its duration.
          const durationMs = typeof e.thinkingDurationMs === 'number' ? e.thinkingDurationMs : null;
          items.push({ kind: 'thinking', key: blockKey, text: String(block.thinking ?? ''), durationMs, at });
        } else if (block?.type === 'tool_use') {
          const tool = { kind: 'tool' as const, key: blockKey, id: String(block.id), name: String(block.name), input: (block.input ?? {}) as Record<string, unknown>, result: null, at };
          tools.set(tool.id, tool);
          items.push(tool);
        } else skip(`assistant-block:${block?.type}`);
      });
      continue;
    }

    if (e.type === 'system' && (e.subtype === 'turn_duration' || e.subtype === 'stop_hook_summary')) continue;
    if (e.type === 'system' && typeof e.content === 'string') {
      // A slash command's output (2.1.339 records it as a system entry, subtype local_command).
      if (attachCommandOutput(items, e.content)) continue;
      const { notices, rest } = extractNotices(e.content);
      notices.forEach((n, i) => items.push({ ...n, key: `${key}:n${i}`, at }));
      // Other system entries Claude Code shows in the terminal (compaction boundaries, hook output, …).
      if (rest) items.push({ kind: 'notice', label: `System${e.subtype ? `: ${e.subtype}` : ''}`, summary: rest.split('\n')[0].slice(0, 120), body: rest, key, at });
      continue;
    }
    skip(String(e.type));
  }
  return { items, skipped, sidechainEntries, mode };
}

/** A one-line summary of a tool call: its primary argument. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  if (name === 'AskUserQuestion') {
    const q = (input.questions as Array<{ question?: string }> | undefined)?.[0]?.question;
    return q ?? '';
  }
  for (const k of ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'plan']) {
    const v = input[k];
    if (typeof v === 'string' && v) return v.split('\n')[0];
  }
  return '';
}
