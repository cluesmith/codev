/**
 * Messages in a conversation (Spec 2136, R5.2, R5.8): what the page draws closed by default and
 * removes under Hide messages.
 *
 * - A message Tower delivered (`afx send`): Tower types its frame into the terminal (by paste when
 *   long), so Claude Code records it as the person's typing (`origin.kind: human`), the long ones
 *   inside `<pasted_content>` tags. It is told by its content, Tower's frame
 *   (`utils/message-format.ts`), never by its origin.
 * - A task notification: `<task-notification>` with its `<summary>`.
 * - A prompt injected by anything else: any origin kind other than `human` (R5.8).
 * - The agent's own `afx send`, from its Bash call, with the verdict `afx send` printed
 *   (`commands/send.ts`).
 *
 * Pure functions over the allowlisted entries' text; nothing here draws.
 */

/** A message Tower delivered: its frame's header, body and footer. */
export interface AfxMessage {
  source: 'afx';
  /** Who sent it, as the page names them: `architect`, `architect:main`, `builder-x`, … */
  from: string;
  /** The header's sender part, whole: `ARCHITECT:main INSTRUCTION`, `BUILDER builder-x MESSAGE`. */
  header: string;
  /** The recipient the frame names. */
  to: string;
  /** The frame's time, as written in its header (ISO). */
  time: string;
  body: string;
  /** The reply line on the footer, without its parentheses, when there is one. */
  reply: string | null;
}

/** A task notification Claude Code injected when a background task ended. */
export interface TaskNotification {
  source: 'task';
  /** From `<summary>`, else `<status>`, else the notification's first line. */
  summary: string;
  status: string | null;
  /** The notification's inner text. */
  body: string;
}

/** A prompt injected by something other than the person or Tower's frame (R5.8). */
export interface InjectedPrompt {
  source: 'injected';
  /** The origin kind Claude Code recorded. */
  origin: string;
  text: string;
}

export type ReceivedMessage = AfxMessage | TaskNotification | InjectedPrompt;

/** A prompt's text, split into the messages it carries and the person's own text between them. */
export type PromptTextPart = { type: 'text'; text: string } | { type: 'message'; message: ReceivedMessage };

// --- Tower's frame ---

/** `### [<sender part> → <to> | <time>] ###` (every frame in `message-format.ts`). */
const FRAME_HEADER = /^### \[(.+?) → (.+?) \| ([^|\]]+)\] ###$/;
/** The footer: a run of `#`, with a reply line beside it on the same line when there is one. */
const FRAME_FOOTER = /^#{8,}(?:\s+(\(.*\)))?$/;
/** Claude Code's wrapper for pasted text: `<pasted_content id="…">`, closed with or without the id. */
const PASTED_TAG = /<\/?pasted_content(?:\s+id="[^"]*")?\s*>/g;

/** The page's name for a frame's sender, from the header's sender part. */
export function senderName(header: string): string {
  const label = header.replace(/ (INSTRUCTION|MESSAGE)$/, '');
  if (label === 'ARCHITECT') return 'architect';
  const architect = /^ARCHITECT:(\S+)$/.exec(label);
  if (architect) return `architect:${architect[1]}`;
  const role = /^(?:BUILDER|ARCHITECT) (.+)$/.exec(label);
  if (role) return role[1] === '<unknown>' ? 'an unknown sender' : role[1];
  const viaUi = /^USER via (.+)$/.exec(label);
  if (viaUi) return `you, via ${viaUi[1]}`;
  if (label === 'MACHINE MANAGER') return 'Machine Manager';
  const remote = /^REMOTE, your Tower · (.+)$/.exec(label);
  if (remote) return remote[1];
  return label;
}

/**
 * Split a text into Tower's frames and the text around them. A header without a footer after it
 * is not a frame, and stays text.
 */
function splitFrames(text: string): Array<{ type: 'text'; text: string } | AfxMessage> {
  const lines = text.split('\n');
  const parts: Array<{ type: 'text'; text: string } | AfxMessage> = [];
  let plain: string[] = [];
  const flush = (): void => {
    const joined = plain.join('\n');
    if (joined.trim() !== '') parts.push({ type: 'text', text: joined });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const header = FRAME_HEADER.exec(lines[i].trim());
    if (header === null) {
      plain.push(lines[i]);
      continue;
    }
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (FRAME_FOOTER.test(lines[j].trim())) {
        end = j;
        break;
      }
    }
    if (end === -1) {
      plain.push(lines[i]);
      continue;
    }
    flush();
    const footer = FRAME_FOOTER.exec(lines[end].trim());
    const reply = footer?.[1] ?? null;
    parts.push({
      source: 'afx',
      from: senderName(header[1]),
      header: header[1],
      to: header[2],
      time: header[3].trim(),
      body: lines.slice(i + 1, end).join('\n').trim(),
      reply: reply === null ? null : reply.slice(1, -1),
    });
    i = end;
  }
  flush();
  return parts;
}

// --- Task notifications ---

const TASK_NOTIFICATION = /<task-notification>([\s\S]*?)<\/task-notification>/g;

function tagValue(inner: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(inner);
  if (match === null) return null;
  const value = match[1].trim();
  return value === '' ? null : value;
}

function taskNotification(inner: string): TaskNotification {
  const body = inner.trim();
  const status = tagValue(body, 'status');
  const summary = tagValue(body, 'summary') ?? status ?? firstLine(body.replace(/<[^>]+>/g, ' '));
  return { source: 'task', summary, status, body };
}

/** Split a text into task notifications and the text around them. */
function splitTaskNotifications(text: string): Array<{ type: 'text'; text: string } | TaskNotification> {
  const parts: Array<{ type: 'text'; text: string } | TaskNotification> = [];
  let last = 0;
  for (const match of text.matchAll(TASK_NOTIFICATION)) {
    const before = text.slice(last, match.index);
    if (before.trim() !== '') parts.push({ type: 'text', text: before });
    parts.push(taskNotification(match[1]));
    last = match.index + match[0].length;
  }
  const after = text.slice(last);
  if (after.trim() !== '') parts.push({ type: 'text', text: after });
  return parts;
}

// --- A prompt's text ---

/** Is this origin the person's (R5.8)? Claude Code records `human`; a record without it is from before origins. */
export function isPersonOrigin(origin: string | undefined): boolean {
  return origin === undefined || origin === 'human';
}

/**
 * A prompt's text as the messages it carries and the text around them, in order. Text outside
 * any message is the person's when `origin` is the person's, and an injected prompt otherwise
 * (R5.8). Whitespace-only text between messages is dropped.
 */
export function parsePromptText(text: string, origin: string | undefined): PromptTextPart[] {
  const unwrapped = text.replace(PASTED_TAG, '');
  const parts: PromptTextPart[] = [];
  for (const piece of splitTaskNotifications(unwrapped)) {
    if ('source' in piece) {
      parts.push({ type: 'message', message: piece });
      continue;
    }
    for (const framed of splitFrames(piece.text)) {
      if ('source' in framed) {
        parts.push({ type: 'message', message: framed });
        continue;
      }
      const own = framed.text.trim();
      if (own === '') continue;
      parts.push(isPersonOrigin(origin)
        ? { type: 'text', text: own }
        : { type: 'message', message: { source: 'injected', origin: origin as string, text: own } });
    }
  }
  return parts;
}

// --- The agent's own `afx send` ---

/** What `afx send` printed (`commands/send.ts`), read from the call's result. */
export type SendVerdict =
  | { kind: 'delivered'; unconfirmed: boolean }
  | { kind: 'held'; reason: string | null }
  | { kind: 'scheduled' }
  | { kind: 'failed' }
  /** The call ended without one of the lines `afx send` prints for an outcome. */
  | { kind: 'unknown' };

/** An `afx send` the agent ran itself. */
export interface SentMessage {
  /** The recipient, as written; `all builders` for `--all`. */
  to: string;
  /** The message as written; null when it came from `--message-file` or could not be read. */
  message: string | null;
  /** `--message-file`'s path, when the body came from a file. */
  messageFile: string | null;
}

/** `afx send`'s options that take a value (`cli.ts`). */
const SEND_VALUE_OPTIONS = new Set(['--file', '--delay', '--message-file', '--retry']);

/**
 * Shell words of a command, up to its first unquoted operator (`&&`, `||`, `;`, `|`, a
 * redirection) or line break. Single quotes are literal; double quotes keep `\"`, `\\`, `\$` and
 * `` \` `` escapes. Null when a quote is not closed.
 */
function shellWords(command: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  let i = 0;
  while (i < command.length) {
    const char = command[i];
    if (char === "'") {
      const close = command.indexOf("'", i + 1);
      if (close === -1) return null;
      word = (word ?? '') + command.slice(i + 1, close);
      i = close + 1;
      continue;
    }
    if (char === '"') {
      let j = i + 1;
      let value = '';
      while (j < command.length && command[j] !== '"') {
        if (command[j] === '\\' && j + 1 < command.length && '"\\$`'.includes(command[j + 1])) {
          value += command[j + 1];
          j += 2;
          continue;
        }
        // `$(cat <<'EOF' … EOF)`: the heredoc's body is literal, quotes and parentheses included.
        const heredoc = command.startsWith('$(', j) ? heredocEnd(command, j) : -1;
        if (heredoc !== -1) {
          value += command.slice(j, heredoc);
          j = heredoc;
          continue;
        }
        value += command[j];
        j += 1;
      }
      if (j >= command.length) return null;
      word = (word ?? '') + value;
      i = j + 1;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (word !== null) words.push(word);
      word = null;
      i += 1;
      continue;
    }
    if (char === '\n' || char === ';' || char === '|' || char === '&' || char === '>' || char === '<') break;
    if (char === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[i + 1];
      i += 2;
      continue;
    }
    word = (word ?? '') + char;
    i += 1;
  }
  if (word !== null) words.push(word);
  return words;
}

/** The start of `$(cat <<'EOF'`, the way agents pass a long message, with its delimiter. */
const HEREDOC_START = /^\$\(cat <<-?\s*(['"]?)(\w+)\1\n/;

/** The index just past the `)` closing a `$(cat <<'EOF' … EOF)` that starts at `start`; -1 if none does. */
function heredocEnd(command: string, start: number): number {
  const opening = HEREDOC_START.exec(command.slice(start));
  if (opening === null) return -1;
  const closing = new RegExp(`\\n${opening[2]}\\s*\\)`).exec(command.slice(start + opening[0].length - 1));
  if (closing === null) return -1;
  return start + opening[0].length - 1 + closing.index + closing[0].length;
}

/** A heredoc's body when the value is `$(cat <<'EOF' … EOF)`; the value itself otherwise. */
function unwrapHeredoc(value: string): string {
  const heredoc = /^\$\(cat <<-?\s*(['"]?)(\w+)\1\n([\s\S]*?)\n\2\s*\)$/.exec(value.trim());
  return heredoc === null ? value : heredoc[3];
}

/** The `afx send` a Bash command runs, when the command is one; null for any other command. */
export function parseAfxSend(command: string): SentMessage | null {
  if (!/^\s*afx\s+send(\s|$)/.test(command)) return null;
  const words = shellWords(command.trim());
  if (words === null) return null;
  const positional: string[] = [];
  let all = false;
  let messageFile: string | null = null;
  for (let i = 2; i < words.length; i++) {
    const word = words[i];
    if (word === '--all') {
      all = true;
      continue;
    }
    if (word.startsWith('--')) {
      const [name, inline] = word.split(/=(.*)/s, 2);
      const value = inline !== undefined ? inline : SEND_VALUE_OPTIONS.has(name) ? words[++i] : undefined;
      if (name === '--message-file' && value !== undefined) messageFile = value;
      continue;
    }
    positional.push(word);
  }
  const to = all ? 'all builders' : positional[0];
  if (to === undefined) return null;
  const written = all ? positional[0] : positional[1];
  return { to, message: written === undefined ? null : unwrapHeredoc(written), messageFile };
}

// Terminal colour codes, in case a result kept them.
const ANSI = /\u001b\[[0-9;]*m/g;

/** The verdict from an `afx send` call's result text (`commands/send.ts`'s lines). */
export function sendVerdict(resultText: string, isError: boolean): SendVerdict {
  const text = resultText.replace(ANSI, '');
  if (isError || /^\[error\]/m.test(text)) return { kind: 'failed' };
  const delivered = /Message delivered to \S+[^\n]*/.exec(text);
  if (delivered) return { kind: 'delivered', unconfirmed: /\((unconfirmed|unverified)\b/.test(delivered[0]) };
  const held = /Message held (?:for \S+|on this Tower|on \S+ for \S+) \(([^)]*)\)/.exec(text);
  if (held) return { kind: 'held', reason: held[1] === '' ? null : held[1] };
  if (/Message held\b/.test(text) || /^Held for \d+ builder/m.test(text)) return { kind: 'held', reason: null };
  if (/Message scheduled for \S+/.test(text)) return { kind: 'scheduled' };
  return { kind: 'unknown' };
}

/** The words after "·" on a sent message's closed line; empty while there is no result yet. */
export function verdictText(verdict: SendVerdict | null): string {
  if (verdict === null) return '';
  switch (verdict.kind) {
    case 'delivered':
      return verdict.unconfirmed ? 'delivered, unconfirmed' : 'delivered';
    case 'held':
      return verdict.reason === null ? 'held' : `held (${verdict.reason})`;
    case 'scheduled':
      return 'scheduled';
    case 'failed':
      return 'failed';
    case 'unknown':
      return '';
  }
}

// --- Closed lines ---

/** The first non-blank line of a text, trimmed. */
export function firstLine(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return '';
}

/** A received message's closed line: "From builder-x: <first line>", or a notification's summary. */
export function receivedMessageLine(message: ReceivedMessage): string {
  switch (message.source) {
    case 'afx':
      return `From ${message.from}: ${firstLine(message.body)}`;
    case 'task':
      return message.summary;
    case 'injected':
      return `From ${message.origin}: ${firstLine(message.text)}`;
  }
}
