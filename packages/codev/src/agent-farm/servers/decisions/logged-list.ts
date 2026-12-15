// What the Attention log keeps of a decisions file (Spec 2303).
//
// A function of the file's text alone, as the parser is. For each open item with an id: the item's
// own characters from its heading to the end of its word line (the whole item when it has no word
// line or more than one), its kind and title, and what stands under its word line, with the word
// that names, if any. And `## Ruled`'s lines, by the id each begins with, newest first as the file
// lists them. An item with no id is left out: nothing could name it again.

import type { DecisionKind } from '@cluesmith/codev-types';
import { CONTINUATION_INDENT_RE, parseDecisions, type ParsedDecisions, type ParsedItem } from './parse.js';

/** One open item, as the log keeps it. */
export interface LoggedItem {
  id: string;
  kind: DecisionKind | 'unknown';
  /** The heading's question; '' when the heading is the id alone. */
  title: string;
  /** The file's own characters, from the heading to the end of the word line. */
  text: string;
  /** Everything under the word line, as the page shows it; '' when nothing is. */
  ruling: string;
  /** The option the ruling's first line names, written plain or in backticks; null when it names none. */
  word: string | null;
}

/** What the log keeps of one decisions file. */
export interface LoggedList {
  items: LoggedItem[];
  /** `## Ruled`'s lines by id, in the file's order, each with its indented continuation. */
  closingLines: ReadonlyMap<string, readonly string[]>;
}

/** A `## Ruled` entry as the decision protocol writes it: a list item beginning with the bold id. */
const RULED_LINE_RE = /^ {0,3}[-*+][ \t]+\*\*([^*\s][^*]*?)\*\*/;

/** A word written in backticks, as the option is written on the word line. */
const BACKTICKED_RE = /^`([^`]+)`$/;

/** The list the log keeps of a decisions file's text. */
export function loggedList(text: string): LoggedList {
  const parsed = parseDecisions(text);
  return {
    items: parsed.items.filter((item) => item.id !== '').map((item) => loggedItem(text, parsed, item)),
    closingLines: closingLines(parsed.ruledMarkdown),
  };
}

/** The list of a file that is not there: nothing is open. */
export const NO_FILE_LIST: LoggedList = { items: [], closingLines: new Map() };

function loggedItem(text: string, parsed: ParsedDecisions, item: ParsedItem): LoggedItem {
  return {
    id: item.id,
    kind: item.kind ?? 'decision',
    title: item.question,
    text: text.slice(item.start, itemTextEnd(parsed, item)),
    ruling: item.currentRuling,
    word: wordOf(item),
  };
}

/** Just past the word line's content, or, without exactly one word line, past the item's last non-blank line. */
function itemTextEnd(parsed: ParsedDecisions, item: ParsedItem): number {
  if (item.yourWordLines.length === 1) return parsed.lines[item.yourWordLines[0]].end;
  let end = parsed.lines[item.headingLine].end;
  for (let i = item.headingLine + 1; i < item.endLine; i++) {
    if (parsed.lines[i].text.trim() !== '') end = parsed.lines[i].end;
  }
  return end;
}

/** The option a ruling's first line names: the line itself, or the line in backticks. */
function wordOf(item: Pick<ParsedItem, 'currentRuling' | 'options'>): string | null {
  if (item.currentRuling === '') return null;
  const first = item.currentRuling.split('\n', 1)[0].trim();
  const word = BACKTICKED_RE.exec(first)?.[1].trim() ?? first;
  return item.options.some((option) => option.word === word) ? word : null;
}

/** One block of `## Ruled`: a line and the lines that continue it, as written. */
export interface RuledBlock {
  /** The bold id it begins with, as an entry of the decision protocol does; null when it begins with none. */
  id: string | null;
  text: string;
}

/**
 * `## Ruled` as blocks, in the file's order (Spec 2338). A block is a non-blank line that does not
 * continue the one before it, with the lines that do: indented, not blank, and not the start of an
 * entry. Every non-blank line of the section is in exactly one block.
 */
export function ruledBlocks(ruledMarkdown: string): RuledBlock[] {
  const blocks: RuledBlock[] = [];
  const lines = ruledMarkdown === '' ? [] : ruledMarkdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const block = [lines[i]];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '' && CONTINUATION_INDENT_RE.test(lines[i + 1]) && !RULED_LINE_RE.test(lines[i + 1])) {
      block.push(lines[++i]);
    }
    blocks.push({ id: RULED_LINE_RE.exec(block[0])?.[1].trim() ?? null, text: block.join('\n') });
  }
  return blocks;
}

/** `## Ruled`'s entries by id, in the file's order. Blocks that begin no entry are skipped. */
function closingLines(ruledMarkdown: string): Map<string, string[]> {
  const byId = new Map<string, string[]>();
  for (const { id, text } of ruledBlocks(ruledMarkdown)) {
    if (id === null) continue;
    const found = byId.get(id);
    if (found) found.push(text);
    else byId.set(id, [text]);
  }
  return byId;
}
