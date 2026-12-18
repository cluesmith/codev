// Decisions file parser (Spec 1819).
//
// A function from the decisions file's text, and the clock, to its read model. The
// file is the only state: this runs on every read, nothing is cached. The clock
// enters only through time-only stamps, which are read as today in their zone
// (#1836), so the same text can parse to different instants on different days:
//   - `version` (the client's cache key) hashes the text alone and does not cover
//     that: a client keeps the instants it has until the file changes.
//   - `splice.ts`'s `verify()` re-parses at a later moment than the parse it checks
//     against; it is safe only because it compares no stamps.
// Structure comes from `grammar.ts`; this module adds the format's conventions:
//   - `## Open` / `## Ruled` sections; items are `###` headings inside `## Open`,
//     running to the next heading of level 1–3 (or end of file). An item heading
//     (`### <id> · …`) outside every `## Open` and `## Ruled` section is not taken as
//     open: the file reports it as `items-outside-open` (Issue #2437).
//   - item id = the heading's first token; ` · ` separates id, stamp and question. A first
//     part that is not a stamp belongs to the question.
//   - a `_Zone: <zone>_` line in the header (above the first `##`) is the zone of every
//     stamp that names none.
//   - options = backticked words on the `**Your word:**` line, first recommended; an
//     option with no `= …` there takes its description from the body's `**Options:**`.
//   - current ruling = everything after the `**Your word:**` line, verbatim.
//   - `- **You asked (t):**` / `- **<Name>'s answer (t):**` body entries form the
//     item's question-and-answer thread; each time is resolved as a heading's stamp is.
//   - kind (Spec 2209) = a `**Kind:** <kind>` line, alone, as the first non-blank line under the
//     heading, taken out of the body; `decision` without one. A kind not one of the four is
//     `unknown`, and the item takes no word; a kind line anywhere else is body text.
// Malformed input is reported as problems, never guessed at.

import { createHash } from 'node:crypto';
import type {
  DecisionItem,
  DecisionItemProblem,
  DecisionKind,
  DecisionOption,
  DecisionQaEntry,
  DecisionQaTime,
  DecisionStamp,
  DecisionsDocument,
  DecisionsFileProblem,
} from '@cluesmith/codev-types';
import { YOUR_WORD_LABEL, classifyLines, detectLineEnding, type SourceLine } from './grammar.js';
import { resolveStamp } from './stamp.js';

export interface ParsedItem extends DecisionItem {
  /** Line index of the item's `###` heading. */
  headingLine: number;
  /** Line index just past the item's last line. */
  endLine: number;
  /** Offset of the heading line's first character. */
  start: number;
  /** Offset just past the item's last character (its final line ending included). */
  end: number;
  /** Line indices of the item's `**Your word:**` lines. */
  yourWordLines: number[];
  /** Line index of the item's `**Kind:**` line (Spec 2209); null when it has none. */
  kindLine: number | null;
}

export interface ParsedDecisions {
  lines: SourceLine[];
  /** Line ending for inserted text: the file's own. */
  eol: '\n' | '\r\n';
  items: ParsedItem[];
  ruledMarkdown: string;
  problems: DecisionsFileProblem[];
  /** Issue #2437: the item headings outside every `## Open` and `## Ruled` section, in file order. */
  outsideOpen: Array<{ id: string; headingLine: number }>;
  version: string;
}

const SEPARATOR = ' · ';
/** Spec 2209: the kinds an item may be, as its `**Kind:**` line writes them (in any letter case). */
export const DECISION_KINDS: readonly DecisionKind[] = ['decision', 'task', 'information', 'operational'];
/** A `**Kind:** <kind>` line; the kind is what follows the label, trimmed. */
export const KIND_LINE_RE = /^ {0,3}\*\*Kind:\*\*[ \t]*(.*?)[ \t]*$/;
const ZONE_LINE_RE = /^ {0,3}_Zone:[ \t]*(\S+?)\.?_[ \t]*$/;
const ASKED_RE = /^ {0,3}- \*\*You asked \(([^)]*)\):\*\*[ \t]*(.*)$/;
const ANSWER_RE = /^ {0,3}- \*\*(.+?)['’]s answer \(([^)]*)\):\*\*[ \t]*(.*)$/;
export const CONTINUATION_INDENT_RE = /^(?: {2}|\t)/;
const LEADING_SPAN_RE = /^`([^`\n]+)`/;
const OPTIONS_LABEL = '**Options:**';
// An entry of a body `**Options:**` list: a backticked word after an `(a)`-style marker
// (anywhere, after whitespace) or after a list marker at the start of a line.
const OPTION_ENTRY_RE = /(?:^[ \t]*[-*+][ \t]+|(?<!\S)\([A-Za-z0-9]{1,3}\)[ \t]*)`([^`\n]+)`/gm;
const OPTION_ENTRY_START_RE = /^[ \t]*(?:[-*+][ \t]+|\([A-Za-z0-9]{1,3}\)[ \t]*)`/;

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Join line contents with '\n', dropping leading and trailing blank lines. The result
 * is LF-normalized whatever the file's line ending, so compare it with LF text.
 */
function joinTrimmed(lines: SourceLine[]): string {
  let from = 0;
  let to = lines.length;
  while (from < to && lines[from].text.trim() === '') from++;
  while (to > from && lines[to - 1].text.trim() === '') to--;
  return lines.slice(from, to).map(l => l.text).join('\n');
}

/**
 * The file's zone: the one `_Zone: <zone>_` line above the first `##` heading. None, or
 * more than one, gives no file zone.
 */
function fileZone(lines: SourceLine[]): string | null {
  const zones: string[] = [];
  for (const line of lines) {
    if (line.headingLevel >= 2) break;
    const zone = line.fenced ? null : ZONE_LINE_RE.exec(line.text);
    if (zone) zones.push(zone[1]);
  }
  return zones.length === 1 ? zones[0] : null;
}

/** The zone of a decisions file's text, as {@link parseDecisions} reads it (Spec 2338: a kept item's stamp is read in it). */
export function fileZoneOf(text: string): string | null {
  return fileZone(classifyLines(text));
}

/**
 * Split a heading's text into id, stamp and question: the first token is the id; after a
 * ` · `, the first part is the stamp and the rest (re-joined) the question. A heading
 * without separators, or whose first part is not a stamp, has a question and no stamp.
 */
function splitHeading(headingText: string, zone: string | null): { id: string; stamp: DecisionStamp | null; question: string } {
  const id = headingText.split(/\s+/)[0] ?? '';
  const rest = headingText.slice(id.length);
  if (!rest.startsWith(SEPARATOR)) return { id, stamp: null, question: rest.trim() };
  const afterId = rest.slice(SEPARATOR.length);
  const [stampText, ...questionParts] = afterId.split(SEPARATOR);
  const stamp = resolveStamp(stampText.trim(), zone);
  if (!stamp) return { id, stamp: null, question: afterId.trim() };
  return { id, stamp, question: questionParts.join(SEPARATOR).trim() };
}

/**
 * Issue #2437: the item headings outside every `## Open` and `## Ruled` section: above the first `##`
 * heading, or under any other heading of level 1–2. An item heading is a `###` heading whose id is
 * followed by ` · `; one in a code block is no heading.
 */
function headingsOutsideOpen(lines: SourceLine[]): Array<{ id: string; headingLine: number }> {
  const outside: Array<{ id: string; headingLine: number }> = [];
  let section: string | null = null;
  for (const line of lines) {
    if (line.headingLevel === 1 || line.headingLevel === 2) {
      section = line.headingLevel === 2 ? line.headingText : null;
      continue;
    }
    if (line.headingLevel !== 3 || section === 'Open' || section === 'Ruled') continue;
    const id = line.headingText.split(/\s+/)[0] ?? '';
    if (id && line.headingText.slice(id.length).startsWith(SEPARATOR)) outside.push({ id, headingLine: line.index });
  }
  return outside;
}

/**
 * The option segments of a `**Your word:**` line: each option's word and the text after its
 * backticked span. An option starts at a backticked span at the start of the text after the
 * label, or at a backticked span immediately preceded by ` / `; its segment runs to the next
 * ` / ` that is followed by a backtick, or end of line. Any other ` / ` is part of the
 * segment. Text that is not an option is not read.
 */
export function optionSegments(yourWordLineText: string): Array<{ word: string; after: string }> {
  const labelAt = yourWordLineText.indexOf(YOUR_WORD_LABEL);
  if (labelAt === -1) return [];
  const rest = yourWordLineText.slice(labelAt + YOUR_WORD_LABEL.length).trim();

  const starts = [0];
  for (let i = rest.indexOf(' / `'); i !== -1; i = rest.indexOf(' / `', i + 1)) {
    starts.push(i + ' / '.length);
  }

  const segments: Array<{ word: string; after: string }> = [];
  for (let k = 0; k < starts.length; k++) {
    const segmentEnd = k + 1 < starts.length ? starts[k + 1] - ' / '.length : rest.length;
    const segment = rest.slice(starts[k], segmentEnd);
    const span = LEADING_SPAN_RE.exec(segment);
    if (!span) continue;
    const word = span[1].trim();
    if (!word) continue;
    segments.push({ word, after: segment.slice(span[0].length).trim() });
  }
  return segments;
}

/**
 * Options from a `**Your word:**` line ({@link optionSegments}). An option's description is
 * the text after its `=`, if the segment's text starts with one; the first is recommended.
 */
export function parseOptions(yourWordLineText: string): DecisionOption[] {
  return optionSegments(yourWordLineText).map(({ word, after }, k) => ({
    word,
    description: after.startsWith('=') ? after.slice(1).trim() : '',
    recommended: k === 0,
  }));
}

/**
 * Descriptions from an item body's `**Options:**` entries, by word: `(a) `word` = …` or
 * `(a) `word`: …` after the label, or `- `word` = …` list items under it. The entries run
 * from the label to a blank line (unless an entry follows it), a heading, a fence, or a
 * line that is neither indented nor an entry. An entry without `=` or `:` gives none; the
 * first description for a word wins.
 */
function bodyOptionDescriptions(bodyLines: SourceLine[]): Map<string, string> {
  const descriptions = new Map<string, string>();
  const startsEntry = (line: SourceLine | undefined): boolean =>
    !!line && !line.fenced && line.headingLevel === 0 && OPTION_ENTRY_START_RE.test(line.text);

  for (let i = 0; i < bodyLines.length; i++) {
    const labelAt = bodyLines[i].fenced ? -1 : bodyLines[i].text.indexOf(OPTIONS_LABEL);
    if (labelAt === -1) continue;
    const block = [bodyLines[i].text.slice(labelAt + OPTIONS_LABEL.length)];
    let j = i + 1;
    for (; j < bodyLines.length; j++) {
      const next = bodyLines[j];
      if (next.fenced || next.headingLevel > 0) break;
      if (next.text.trim() === '') {
        if (startsEntry(bodyLines[j + 1])) continue;
        break;
      }
      if (!CONTINUATION_INDENT_RE.test(next.text) && !startsEntry(next)) break;
      block.push(next.text);
    }
    i = j - 1;

    const text = block.join('\n');
    const entries = [...text.matchAll(OPTION_ENTRY_RE)];
    entries.forEach((entry, k) => {
      const word = entry[1].trim();
      const to = k + 1 < entries.length ? entries[k + 1].index : text.length;
      const after = text.slice(entry.index + entry[0].length, to).trim();
      if (!word || !(after.startsWith('=') || after.startsWith(':'))) return;
      const description = after.slice(1).replace(/\s+/g, ' ').replace(/[;,]$/, '').trim();
      if (description && !descriptions.has(word)) descriptions.set(word, description);
    });
  }
  return descriptions;
}

/** A Q&A entry's time as written, and the instant it names, when it names one. */
function qaTime(written: string, zone: string | null): DecisionQaTime {
  const time = written.trim();
  const stamp = resolveStamp(time, zone);
  if (!stamp?.instant) return { time };
  return { time, instant: stamp.instant, ...(stamp.timeOnly && { timeOnly: true as const }) };
}

/**
 * Separate Q&A entries from the rest of an item's body lines. `askedLines` holds the line
 * indices of the owner's own `You asked` entries, continuation lines included. `zone` is the
 * file's, for a time that names none.
 */
export function extractQa(bodyLines: SourceLine[], zone: string | null): { qa: DecisionQaEntry[]; rest: SourceLine[]; askedLines: Set<number> } {
  const qa: DecisionQaEntry[] = [];
  const rest: SourceLine[] = [];
  const askedLines = new Set<number>();

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const asked = line.fenced ? null : ASKED_RE.exec(line.text);
    const answer = line.fenced || asked ? null : ANSWER_RE.exec(line.text);
    if (!asked && !answer) {
      rest.push(line);
      continue;
    }

    // Continuation: the following indented (2+ spaces or a tab), non-blank, unfenced
    // lines that are neither headings nor the start of another entry.
    const parts = [asked ? asked[2] : answer![3]];
    if (asked) askedLines.add(line.index);
    while (i + 1 < bodyLines.length) {
      const next = bodyLines[i + 1];
      const continues =
        !next.fenced &&
        next.headingLevel === 0 &&
        next.text.trim() !== '' &&
        CONTINUATION_INDENT_RE.test(next.text) &&
        !ASKED_RE.test(next.text) &&
        !ANSWER_RE.test(next.text);
      if (!continues) break;
      parts.push(next.text.trim());
      if (asked) askedLines.add(next.index);
      i++;
    }
    const markdown = parts.join('\n').trim();

    if (asked) {
      qa.push({ kind: 'asked', ...qaTime(asked[1], zone), markdown, answered: false });
    } else {
      qa.push({ kind: 'answer', name: answer![1].trim(), ...qaTime(answer![2], zone), markdown });
    }
  }

  // A question is answered when an answer follows it before the next question.
  for (let i = 0; i < qa.length; i++) {
    const entry = qa[i];
    if (entry.kind !== 'asked') continue;
    for (let j = i + 1; j < qa.length && qa[j].kind !== 'asked'; j++) {
      if (qa[j].kind === 'answer') {
        entry.answered = true;
        break;
      }
    }
  }

  return { qa, rest, askedLines };
}

/** Parse the decisions file's text into its read model. */
export function parseDecisions(text: string): ParsedDecisions {
  const lines = classifyLines(text);
  const problems: DecisionsFileProblem[] = [];

  // Level-2 sections: each runs to the next heading of level 1–2.
  const sectionEnd = (headingLine: number): number => {
    for (let i = headingLine + 1; i < lines.length; i++) {
      if (lines[i].headingLevel >= 1 && lines[i].headingLevel <= 2) return i;
    }
    return lines.length;
  };
  const openHeadings = lines.filter(l => l.headingLevel === 2 && l.headingText === 'Open');
  const ruledHeadings = lines.filter(l => l.headingLevel === 2 && l.headingText === 'Ruled');
  if (openHeadings.length === 0) problems.push('open-missing');
  if (openHeadings.length > 1) problems.push('open-multiple');
  if (ruledHeadings.length > 1) problems.push('ruled-multiple');
  const outsideOpen = headingsOutsideOpen(lines);
  if (outsideOpen.length > 0) problems.push('items-outside-open');

  const offsetOf = (lineIndex: number): number => (lineIndex < lines.length ? lines[lineIndex].start : text.length);
  const zone = fileZone(lines);

  const items: ParsedItem[] = [];
  for (const open of openHeadings) {
    const openEnd = sectionEnd(open.index);
    for (let i = open.index + 1; i < openEnd; i++) {
      if (lines[i].headingLevel !== 3) continue;
      let endLine = openEnd;
      for (let j = i + 1; j < openEnd; j++) {
        if (lines[j].headingLevel >= 1 && lines[j].headingLevel <= 3) {
          endLine = j;
          break;
        }
      }
      items.push(parseItem(text, lines, i, endLine, offsetOf, zone));
      i = endLine - 1;
    }
  }

  // Duplicate ids make every copy read-only.
  const idCounts = new Map<string, number>();
  for (const item of items) idCounts.set(item.id, (idCounts.get(item.id) ?? 0) + 1);
  for (const item of items) {
    if (item.id && (idCounts.get(item.id) ?? 0) > 1) item.problems.push('duplicate-id');
    item.writable = item.problems.length === 0 && item.currentRuling === '' && !problems.includes('open-multiple') && item.kind !== 'unknown';
  }

  const ruled = ruledHeadings[0];
  const ruledMarkdown = ruled ? joinTrimmed(lines.slice(ruled.index + 1, sectionEnd(ruled.index))) : '';

  return { lines, eol: detectLineEnding(lines), items, ruledMarkdown, problems, outsideOpen, version: sha256(text) };
}

function parseItem(
  text: string,
  lines: SourceLine[],
  headingLine: number,
  endLine: number,
  offsetOf: (lineIndex: number) => number,
  zone: string | null,
): ParsedItem {
  const heading = lines[headingLine];
  const { id, stamp, question } = splitHeading(heading.headingText, zone);
  const start = heading.start;
  const end = offsetOf(endLine);
  const itemLines = lines.slice(headingLine + 1, endLine);
  // The fingerprint excludes the blank lines that separate this item from the next, so
  // re-spacing between items is not an edit of this one.
  let lastContent = heading;
  for (const l of itemLines) if (l.text.trim() !== '') lastContent = l;
  const yourWordLines = itemLines.filter(l => l.yourWord).map(l => l.index);
  const { kind, kindWritten, kindLine } = itemKind(itemLines);

  const problems: DecisionItemProblem[] = [];
  if (!id) problems.push('id-missing');
  if (yourWordLines.length === 0) problems.push('your-word-missing');
  if (yourWordLines.length > 1) problems.push('your-word-multiple');

  let bodyLines = itemLines;
  let options: DecisionOption[] = [];
  let currentRuling = '';
  if (yourWordLines.length === 1) {
    const yw = yourWordLines[0];
    bodyLines = lines.slice(headingLine + 1, yw);
    options = parseOptions(lines[yw].text);
    currentRuling = joinTrimmed(lines.slice(yw + 1, endLine)).trim();
  }

  const { qa, rest } = extractQa(bodyLines.filter(l => l.index !== kindLine), zone);
  if (options.some(option => !option.description)) {
    const fromBody = bodyOptionDescriptions(rest);
    options = options.map(option =>
      option.description ? option : { ...option, description: fromBody.get(option.word) ?? '' },
    );
  }

  return {
    id,
    stamp,
    question,
    bodyMarkdown: joinTrimmed(rest),
    options,
    currentRuling,
    qa,
    kind,
    ...(kindWritten !== undefined && { kindWritten }),
    fingerprint: sha256(text.slice(start, lastContent.end)),
    problems,
    writable: false,
    headingLine,
    endLine,
    start,
    end,
    yourWordLines,
    kindLine,
  };
}

/**
 * An item's kind (Spec 2209), from the lines under its heading: its `**Kind:**` line when that is the
 * first non-blank one, else `decision`. A kind that is not one of the four is `unknown`, with what
 * was written.
 */
function itemKind(itemLines: SourceLine[]): { kind: DecisionKind | 'unknown'; kindWritten?: string; kindLine: number | null } {
  const first = itemLines.find(l => l.text.trim() !== '');
  const match = first && !first.fenced && first.headingLevel === 0 && !first.yourWord ? KIND_LINE_RE.exec(first.text) : null;
  if (!first || !match) return { kind: 'decision', kindLine: null };
  const written = match[1];
  const kind = DECISION_KINDS.find(k => k === written.toLowerCase());
  return kind ? { kind, kindLine: first.index } : { kind: 'unknown', kindWritten: written, kindLine: first.index };
}

/** Project the parse onto the wire document served to the dashboard. */
export function toDecisionsDocument(parsed: ParsedDecisions, path: string): DecisionsDocument {
  return {
    path,
    version: parsed.version,
    items: parsed.items.map(item => ({
      id: item.id,
      stamp: item.stamp,
      question: item.question,
      bodyMarkdown: item.bodyMarkdown,
      options: item.options,
      currentRuling: item.currentRuling,
      qa: item.qa,
      kind: item.kind,
      ...(item.kindWritten !== undefined && { kindWritten: item.kindWritten }),
      fingerprint: item.fingerprint,
      problems: item.problems,
      writable: item.writable,
    })),
    ruledMarkdown: parsed.ruledMarkdown,
    problems: parsed.problems,
    ...(parsed.outsideOpen.length > 0 && { outsideOpen: parsed.outsideOpen.map(heading => heading.id) }),
  };
}
