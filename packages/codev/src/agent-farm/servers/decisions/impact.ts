// An item's Impact line, as plain text (Issue #2435).
//
// The one bullet of an item's body that another Tower's `decisions` read carries: the first
// unfenced `- **Impact:**` bullet (a label the lint reads as Impact, so `**Impact (staging):**`
// too), with the indented lines that continue its paragraph. Nothing else of the body is read: a
// line under it that starts another block (a list item, a quote, a reference definition, a fence
// however deep) ends it, and so does a blank line or a heading.

import { CONTINUATION_INDENT_RE } from './parse.js';
import { classifyLines } from './grammar.js';
import { codeSpans } from './lint.js';

const IMPACT_BULLET_RE = /^ {0,3}[-*+][ \t]+\*\*Impact(?:[ \t]*\([^)]*\))?:\*\*(.*)$/;
/** A line that starts a block of its own, not a continuation of the paragraph: a list item, a quote, a reference definition, a fence. */
const OTHER_BLOCK_RE = /^[ \t]*(?:[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|>|\[[^\]]*\]:|`{3,}|~{3,})/;

/** The text of the first `- **Impact:**` bullet of `bodyMarkdown` as plain text; null when it has none, or it is empty. */
export function impactText(bodyMarkdown: string): string | null {
  const lines = classifyLines(bodyMarkdown);
  const at = lines.findIndex(l => !l.fenced && IMPACT_BULLET_RE.test(l.text));
  if (at === -1) return null;
  const parts = [IMPACT_BULLET_RE.exec(lines[at].text)![1]];
  for (const next of lines.slice(at + 1)) {
    if (next.fenced || next.headingLevel > 0 || next.text.trim() === '' || !CONTINUATION_INDENT_RE.test(next.text)) break;
    if (OTHER_BLOCK_RE.test(next.text)) break;
    parts.push(next.text);
  }
  const text = plainText(parts.join(' '));
  return text === '' ? null : text;
}

/** A placeholder for a literal: NUL, which the text is cleared of first, around its index. */
const LITERAL_RE = /\u0000(\d+)\u0000/g;

/**
 * Inline markdown as plain text: a code span's backticks, emphasis marks (`**`, `__`, `*`, `_`, `~~`)
 * and backslash escapes removed; a link or image keeps its words and drops its address. Code spans
 * and escaped characters are kept as written. Whitespace runs become one space.
 */
export function plainText(markdown: string): string {
  const literals: string[] = [];
  const literal = (text: string) => `\u0000${literals.push(text) - 1}\u0000`;
  let text = markdown.replace(/\u0000/g, '');
  let out = '';
  let from = 0;
  for (const span of codeSpans(text)) {
    out += text.slice(from, span.from) + literal(span.content.trim());
    from = span.to;
  }
  text = (out + text.slice(from)).replace(/\\([!-/:-@[-`{-~])/g, (_, c: string) => literal(c));
  // A link's or image's address goes, then a reference's label, then the brackets themselves, nested or not.
  text = withoutLinkDestinations(text)
    .replace(/\]\[[^\]]*\]/g, ']')
    .replace(/!\[|[[\]]/g, '')
    .replace(/<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*)>/gi, '$1')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}])/gu, '$1$2');
  return text.replace(LITERAL_RE, (_, index: string) => literals[Number(index)]).replace(/\s+/g, ' ').trim();
}

/**
 * `text` with each inline link's or image's `(destination "title")` after its `]` removed, as
 * CommonMark reads one: a destination in `<…>`, or one whose parentheses balance, then an optional
 * title in `"…"`, `'…'` or `(…)`. A `(` that opens no such link is left as text.
 */
function withoutLinkDestinations(text: string): string {
  let out = '';
  let from = 0;
  for (let open = text.indexOf('](', from); open !== -1; open = text.indexOf('](', from)) {
    const end = linkDestinationEnd(text, open + 2);
    if (end === -1) {
      out += text.slice(from, open + 2);
      from = open + 2;
    } else {
      out += text.slice(from, open + 1);
      from = end;
    }
  }
  return out + text.slice(from);
}

/** Where the `(destination "title")` that starts at `at` (just past its `(`) ends, past its `)`; -1 when it is no such thing. */
function linkDestinationEnd(text: string, at: number): number {
  let i = at;
  const skipSpace = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  skipSpace();
  if (text[i] === '<') {
    const close = text.indexOf('>', i + 1);
    if (close === -1) return -1;
    i = close + 1;
  } else {
    for (let depth = 0; i < text.length && !/\s/.test(text[i]); i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')' && depth-- === 0) break;
    }
  }
  skipSpace();
  const closing = { '"': '"', "'": "'", '(': ')' }[text[i] as '"' | "'" | '('];
  if (closing !== undefined) {
    const close = text.indexOf(closing, i + 1);
    if (close === -1) return -1;
    i = close + 1;
    skipSpace();
  }
  return text[i] === ')' ? i + 1 : -1;
}
