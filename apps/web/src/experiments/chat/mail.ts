/**
 * Experiment 2122: recognise the inter-agent traffic that drowns an architect's conversation, so
 * the chat view can show each item as one closed line. EXPERIMENT CODE.
 *
 * Recognised, in a user turn's text:
 *   - an `afx send` frame (`message-format.ts`): `### [<ROLE…> <VERB> → <to> | <time>] ###`, the
 *     body, and a closing run of `#` (with the reply hint on the same line when there is one);
 *   - a task notification (`<task-notification>…</task-notification>`), which Claude Code injects
 *     when a background task ends;
 *   - a system reminder (`<system-reminder>…</system-reminder>`);
 *   - a slash command's echo (`<command-name>`, `<command-message>`, `<command-args>`) and its
 *     output (`<local-command-stdout>`), which Claude Code records as user turns.
 * Anything else is the person's own prompt.
 */

export interface MailFrame {
  kind: 'mail';
  /** The header's sender part, e.g. `ARCHITECT:main` or `BUILDER codev:builder-spir-12`. */
  from: string;
  verb: string;
  to: string;
  time: string;
  body: string;
  reply: string | null;
}

export interface Notice {
  kind: 'notice';
  label: string;
  summary: string;
  body: string;
}

const HEADER = /^### \[(.+?) ([A-Z][A-Z-]*) → (.+?) \| ([^\]]+?)\] ###\s*$/;
const FOOTER = /^#{8,}\s*(\(reply: .*\))?\s*$/;

/** Split a text into frames and the text between them. One user turn can hold several frames. */
export function splitMail(text: string): Array<MailFrame | { kind: 'text'; text: string }> {
  const lines = text.split('\n');
  const out: Array<MailFrame | { kind: 'text'; text: string }> = [];
  let plain: string[] = [];
  const flush = () => {
    const t = plain.join('\n').trim();
    if (t) out.push({ kind: 'text', text: t });
    plain = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const m = HEADER.exec(lines[i].trim());
    if (!m) { plain.push(lines[i]); continue; }
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) if (FOOTER.test(lines[j].trim())) { end = j; break; }
    if (end === -1) { plain.push(lines[i]); continue; }
    flush();
    const footer = FOOTER.exec(lines[end].trim());
    out.push({ kind: 'mail', from: m[1], verb: m[2], to: m[3], time: m[4], body: lines.slice(i + 1, end).join('\n').trim(), reply: footer?.[1] ?? null });
    i = end;
  }
  flush();
  return out;
}

const TAGGED: Array<{ tag: string; label: string }> = [
  { tag: 'task-notification', label: 'Task notification' },
  { tag: 'system-reminder', label: 'System reminder' },
  { tag: 'local-command-stdout', label: 'Command output' },
  { tag: 'local-command-stderr', label: 'Command error' },
  // The caveat Claude Code writes before a slash command is addressed to the model: dropped.
  { tag: 'local-command-caveat', label: '' },
  { tag: 'bash-stdout', label: 'Shell output' },
];

function firstLine(s: string, max = 120): string {
  const line = s.replace(/<[^>]+>/g, ' ').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Pull tagged blocks out of a text: returns the notices and what is left. */
export function extractNotices(text: string): { notices: Notice[]; rest: string } {
  const notices: Notice[] = [];
  let rest = text;
  for (const { tag, label } of TAGGED) {
    const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
    rest = rest.replace(re, (_all, body: string) => {
      const inner = body.trim();
      if (!label || !inner) return '';
      const status = /<status>([^<]+)<\/status>/.exec(inner)?.[1];
      const summary = /<summary>([\s\S]*?)<\/summary>/.exec(inner)?.[1];
      notices.push({ kind: 'notice', label, summary: firstLine(summary ?? (status ? `${status}: ${inner}` : inner)), body: inner });
      return '';
    });
  }
  return { notices, rest: rest.trim() };
}

/** A slash command's echo, as Claude Code records it, or null. */
export function parseCommand(text: string): { name: string; args: string } | null {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1];
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? '';
  return { name: name.trim(), args: args.trim() };
}

/** One-line label for a closed mail card. */
export function mailLine(m: MailFrame): string {
  return `${m.from} ${m.verb.toLowerCase()} → ${m.to}: ${firstLine(m.body, 90)}`;
}
