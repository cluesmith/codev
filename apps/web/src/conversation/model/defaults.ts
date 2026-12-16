/**
 * Open or closed by default, per item kind (Spec 2136, R5.14): the table as data, the one source
 * the components and the tests read, and each kind's closed line.
 *
 * The owner's rule: everything is present; what is not critical to the person is drawn closed,
 * one line that opens on a click.
 */

import { codexToolDetail, codexToolLabel } from './codexTools.js';
import { primaryArgument, type ConversationItem, type ConversationRow, type PromptPart } from './items.js';
import { firstLine, receivedMessageLine, verdictText } from './messages.js';

/**
 * Every kind the view draws: the items and rows the model makes, and the cards later phases add
 * (an ask or "waiting in the terminal" card, the live card, the start-up card).
 */
export type FoldKind = ConversationRow['kind'] | 'ask' | 'live' | 'startup';

/** What a closed item shows (R5.14's third column). */
export type ClosedShows =
  /** The kind never closes. */
  | 'never'
  | 'first-line'
  | 'tool-and-first-question'
  | 'plan'
  | 'sender-and-first-line'
  | 'recipient-first-line-and-verdict'
  | 'tool-and-argument'
  | 'thought'
  | 'label'
  | 'description-and-status'
  | 'command';

export interface KindDefault {
  kind: FoldKind;
  /** Drawn open in the Default position. */
  open: boolean;
  closed: ClosedShows;
  /** Collapse all, or the item's own control, can close it. */
  canClose: boolean;
}

/** R5.14, row by row, and Issue #2258's marker for a hidden run. */
export const KIND_DEFAULTS: Readonly<Record<FoldKind, KindDefault>> = {
  prompt: { kind: 'prompt', open: true, closed: 'never', canClose: false },
  text: { kind: 'text', open: true, closed: 'first-line', canClose: true },
  ask: { kind: 'ask', open: true, closed: 'never', canClose: false },
  live: { kind: 'live', open: true, closed: 'never', canClose: false },
  'api-error': { kind: 'api-error', open: true, closed: 'never', canClose: false },
  interrupted: { kind: 'interrupted', open: true, closed: 'never', canClose: false },
  question: { kind: 'question', open: true, closed: 'tool-and-first-question', canClose: true },
  plan: { kind: 'plan', open: true, closed: 'plan', canClose: true },
  message: { kind: 'message', open: false, closed: 'sender-and-first-line', canClose: true },
  'sent-message': { kind: 'sent-message', open: false, closed: 'recipient-first-line-and-verdict', canClose: true },
  tool: { kind: 'tool', open: false, closed: 'tool-and-argument', canClose: true },
  thought: { kind: 'thought', open: false, closed: 'thought', canClose: true },
  compacted: { kind: 'compacted', open: false, closed: 'label', canClose: true },
  subagent: { kind: 'subagent', open: false, closed: 'description-and-status', canClose: true },
  slash: { kind: 'slash', open: false, closed: 'command', canClose: true },
  queued: { kind: 'queued', open: true, closed: 'never', canClose: false },
  session: { kind: 'session', open: true, closed: 'never', canClose: false },
  time: { kind: 'time', open: true, closed: 'never', canClose: false },
  startup: { kind: 'startup', open: true, closed: 'never', canClose: false },
  'terminal-only': { kind: 'terminal-only', open: true, closed: 'never', canClose: false },
  // Issue #2258's "N steps hidden": a one-line marker, like a time line.
  hidden: { kind: 'hidden', open: true, closed: 'never', canClose: false },
};

/**
 * A closed item's one line: `label: detail · verdict`, with an error marked so a failure is never
 * hidden. When the line is too long for the width, the detail is cut; a message's sender or recipient
 * (`keepLabel`) and a sent message's verdict are never cut (the architect's screenshot ruling B(1)).
 */
export interface ClosedLine {
  label: string;
  detail: string;
  /** What Tower answered a sent message: delivered, held and why (R5.2). */
  verdict?: string;
  /** The label names who the message is from or to: it is never cut. */
  keepLabel?: boolean;
  /** The detail is plain words (a Bash call's description), not code: drawn in the replies' type. */
  words?: boolean;
  error: boolean;
}

/**
 * A Bash call's description, the plain-words account of its command (Issue #2335): when it gives one,
 * the call's heading is `Bash: <description>`, closed and opened, and the command comes second. Null
 * for any other call, and for a Bash call whose description is missing or empty: it keeps the command.
 */
export function bashDescription(item: ConversationItem): string | null {
  if (item.kind !== 'tool' || item.name !== 'Bash' || typeof item.input !== 'object' || item.input === null) return null;
  const description = (item.input as Record<string, unknown>).description;
  return typeof description === 'string' && description.trim() !== '' ? description : null;
}

/** The line as one string. */
export function closedLineText(line: ClosedLine): string {
  const tail = [line.detail, line.verdict ?? ''].filter(part => part !== '').join(' · ');
  return tail === '' ? line.label : `${line.label}: ${tail}`;
}

/** "Thought for N s", or "Thought" when Claude Code recorded no duration. */
export function thoughtLabel(durationMs: number | null): string {
  if (durationMs === null) return 'Thought';
  const seconds = Math.round(durationMs / 1000);
  return seconds < 1 ? 'Thought for less than 1 s' : `Thought for ${seconds} s`;
}

function partLine(part: PromptPart | undefined): string {
  if (part === undefined) return '';
  switch (part.type) {
    case 'text':
      return firstLine(part.text);
    case 'message':
      return receivedMessageLine(part.message);
    case 'image':
      return 'Image';
    case 'withheld':
      return 'Hidden text';
    case 'unknown':
      return 'Shown only in the terminal';
  }
}

function messageLine(parts: readonly PromptPart[], origin: string | null): ClosedLine {
  const messages = parts.flatMap(part => (part.type === 'message' ? [part.message] : []));
  const more = parts.length > 1 ? ` (and ${parts.length - 1} more)` : '';
  const first = messages[0];
  if (first === undefined) {
    return { label: `From ${origin ?? 'Claude Code'}`, detail: `${partLine(parts[0])}${more}`, keepLabel: true, error: false };
  }
  switch (first.source) {
    case 'afx':
      return { label: `From ${first.from}`, detail: `${firstLine(first.body)}${more}`, keepLabel: true, error: false };
    case 'task':
      return { label: `${first.summary}${more}`, detail: '', error: false };
    case 'injected':
      return { label: `From ${first.origin}`, detail: `${firstLine(first.text)}${more}`, keepLabel: true, error: false };
  }
}

/** What a closed item shows (R5.14); null for a kind that never closes. */
export function closedLine(item: ConversationItem): ClosedLine | null {
  const error = 'result' in item && item.result !== null && item.result.isError;
  switch (item.kind) {
    case 'text':
      return { label: firstLine(item.text), detail: '', error: false };
    case 'question':
      return { label: item.name, detail: firstLine(primaryArgument(item.name, item.input)), error };
    case 'plan':
      return { label: 'Plan', detail: '', error };
    case 'message':
      return messageLine(item.parts, item.origin);
    case 'sent-message': {
      const sent = item.sent;
      const written = sent === null ? '' : sent.message !== null ? firstLine(sent.message)
        : sent.messageFile !== null ? `(from ${sent.messageFile})` : '';
      const verdict = verdictText(item.verdict);
      return {
        label: `To ${sent?.to ?? 'unknown'}`,
        detail: written,
        ...(verdict === '' ? {} : { verdict }),
        keepLabel: true,
        error: error || item.verdict?.kind === 'failed' || (item.verdict?.kind === 'broadcast' && item.verdict.failed > 0),
      };
    }
    case 'tool': {
      // Spec 2410: a Codex step by its own words.
      const codex = codexToolLabel(item.name);
      if (codex !== null) return { label: codex, detail: firstLine(codexToolDetail(item.name, item.input)), error };
      const description = bashDescription(item);
      return description === null
        ? { label: item.name, detail: firstLine(primaryArgument(item.name, item.input)), error }
        : { label: item.name, detail: firstLine(description), words: true, error };
    }
    case 'thought':
      return { label: thoughtLabel(item.durationMs), detail: '', error: false };
    case 'compacted':
      return { label: 'Compacted', detail: '', error: false };
    case 'subagent': {
      const fields = typeof item.input === 'object' && item.input !== null ? item.input as Record<string, unknown> : {};
      const description = typeof fields.description === 'string' && fields.description !== '' ? fields.description : 'Sub-agent';
      return { label: firstLine(description), detail: item.result === null ? 'Running' : 'Done', error };
    }
    case 'slash': {
      if (item.command === null) return { label: 'Command output', detail: '', error: item.output?.stream === 'stderr' };
      const command = item.command.args === '' ? item.command.name : `${item.command.name} ${item.command.args}`;
      return { label: firstLine(command), detail: '', error: item.output?.stream === 'stderr' };
    }
    case 'prompt':
    case 'api-error':
    case 'interrupted':
    case 'terminal-only':
    case 'queued':
      return null;
  }
}
