// Decision item lint (Issue #2071): what `afx decisions lint` reports before the hub posts
// an item. Text in, findings out; the file system enters only through `linkTarget`, so the
// tab could show the same findings later.
//
// Structure is the parser's (`parse.ts`, `grammar.ts`), never a second grammar. A file of
// items is parsed with a virtual `## Open` line above it, and its line numbers are shifted
// back. A decisions file's item heading outside `## Open` and `## Ruled`, which the tab reports as
// a file problem and does not show (Issue #2437), is a finding on its line. On top of what the tab
// reads, this adds:
//   - the item's shape (`resources/decision-protocol.md` section 2): `Impact` first, one
//     `Recommendation` naming the first option, a table for three or more options, and no
//     text between an option's word and its ` = ` on the word line; by kind (Spec 2209): a task's
//     words are `done` then `cannot`, an information item's `seen`, neither needs a
//     recommendation, and an operational item needs one only between two or more actions;
//   - a `**Kind:**` line anywhere but first under the heading, which the tab reads as text;
//   - an id beginning `request.`, which Tower keeps for the owner's requests (Spec 2269), or `stuck.`,
//     which it keeps for stuck terminals (Spec 2294);
//   - the project's word list, matched outside code, link targets and `You asked` lines;
//   - links: a relative or `/`-rooted path must exist inside the workspace, and a forge
//     `/blob/` or `/tree/` link must name a commit. Nothing is fetched.

import { classifyLines, type SourceLine } from './grammar.js';
import { FOLLOWUP_ID_PREFIX, REQUEST_ID_PREFIX, STUCK_ID_PREFIX, isFollowupId, isRequestId, isStuckId, type DecisionKind } from '@cluesmith/codev-types';
import { CONTINUATION_INDENT_RE, KIND_LINE_RE, extractQa, optionSegments, parseDecisions, type ParsedItem } from './parse.js';

export interface LintFinding {
  /** 1-based line in the checked text. */
  line: number;
  /** `<what is wrong>; <what to write instead>`. */
  message: string;
}

export interface WordEntry {
  /** The first column, as written. */
  entry: string;
  /** The second column: what to write instead. */
  instead: string;
  /** A literal on word boundaries, or the `/…/` expression; both case-insensitive. */
  pattern: RegExp;
}

export interface LintOptions {
  /** `items`: a file of items to post. `decisions-file`: the open items of a decisions file. */
  target: 'items' | 'decisions-file';
  /** The project's word list; null when there is none, and the words check does not run. */
  words: WordEntry[] | null;
  /**
   * Where a link's path leads, decoded and without its query or fragment: an existing file or
   * folder inside the workspace, nothing, or outside the workspace (symlinks followed), where
   * the tab does not read. A path starting with `/` is read from the workspace root, any
   * other from the decisions file's folder.
   */
  linkTarget: (linkPath: string) => 'exists' | 'missing' | 'outside';
}

/** A word list that cannot be used: the line it is on and what is wrong. */
export class WordListError extends Error {
  constructor(
    readonly line: number,
    message: string,
  ) {
    super(message);
  }
}

const HEADING_FORM = '### <name>-<n> · <YYYY-MM-DD HH:mm UTC> · <question>';
const WORD_LINE_FORM = '**Your word:** `<word>` = <what happens> / `<word>` = <what happens>';
const TASK_WORD_LINE = '**Your word:** `done` = <what it means on this item> / `cannot` = <what to write in the comment>';
const INFORMATION_WORD_LINE = '**Your word:** `seen` = <what happens on it>';
/** What an item's `Impact` says, by kind (Spec 2209). */
const IMPACT_HINT: Record<DecisionKind, string> = {
  decision: 'what changes for the owner, or for a person using the product, on a yes',
  task: 'what is stuck until it is done',
  information: 'what the result means for the owner',
  operational: 'what is broken, and for whom',
};
const BULLET_RE = /^ {0,3}[-*+][ \t]+/;
const LABEL_RE = /^ {0,3}[-*+][ \t]+\*\*([^*\n]+?):\*\*/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const LINK_DEFINITION_RE = /^( {0,3}\[[^\]]+\]:[ \t]*)(<[^>\n]*>|\S+)/;
const AUTOLINK_RE = /<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*)>/gi;
const BARE_URL_RE = /\bhttps?:\/\/[^\s<>]+/gi;
const URL_TRAILING_RE = /[.,;:!?'")\]*_]+$/;
const FORGE_REF_RE = /\/(blob|tree)\/([^/?#\s]+)/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

/** Whether `text` is a decisions file (it has a `## Open` section), not a file of items. */
export function isDecisionsFileText(text: string): boolean {
  return classifyLines(text).some(l => l.headingLevel === 2 && l.headingText === 'Open');
}

/** Check `text` and return its findings, in line order. */
export function lintDecisions(text: string, options: LintOptions): LintFinding[] {
  const items = options.target === 'items';
  const shift = items ? 1 : 0;
  const parsed = parseDecisions(items ? `## Open\n${text}` : text);
  const findings: LintFinding[] = [];
  const report = (lineIndex: number, message: string) => findings.push({ line: Math.max(lineIndex - shift, 0) + 1, message });

  const level2 = (name: string) => parsed.lines.filter(l => l.headingLevel === 2 && l.headingText === name);
  if (items) {
    for (const line of parsed.lines.slice(1)) {
      if (line.headingLevel !== 1 && line.headingLevel !== 2) continue;
      report(
        line.index,
        `a ${'#'.repeat(line.headingLevel)} heading: the tab reads nothing after it as part of an item; use #### or a bold label inside an item`,
      );
    }
    if (parsed.items.length === 0) report(1, `no item; an item starts with ${HEADING_FORM}`);
  } else {
    if (parsed.problems.includes('open-missing')) report(0, 'no ## Open heading, so the tab shows no items; add ## Open above them');
    for (const extra of level2('Open').slice(1)) report(extra.index, 'a second ## Open heading; keep one and move its items under it');
    for (const extra of level2('Ruled').slice(1)) report(extra.index, 'a second ## Ruled heading; keep one');
    for (const outside of parsed.outsideOpen) {
      report(outside.headingLine, `the item ${outside.id} is outside ## Open and ## Ruled, so the tab shows it nowhere; move it under ## Open`);
    }
  }

  for (const item of parsed.items) lintItem(item, parsed.lines, options, report);
  return findings.sort((a, b) => a.line - b.line);
}

function lintItem(
  item: ParsedItem,
  lines: SourceLine[],
  options: LintOptions,
  report: (lineIndex: number, message: string) => void,
): void {
  const heading = item.headingLine;
  const wordLine = item.yourWordLines.length === 1 ? item.yourWordLines[0] : null;
  const body = lines.slice(heading + 1, wordLine ?? item.endLine);
  // An unknown kind is checked as a decision, beside the finding that names it.
  const kind: DecisionKind = item.kind === undefined || item.kind === 'unknown' ? 'decision' : item.kind;

  // 1. What the tab reads.
  if (item.problems.includes('id-missing')) {
    report(heading, `the heading has no id; write ${HEADING_FORM}`);
  } else {
    if (!item.stamp) report(heading, `the heading has no stamp the tab can read; write ### ${item.id} · <YYYY-MM-DD HH:mm UTC> · <question>`);
    if (!item.question) report(heading, `the heading has no question; write ### ${item.id} · <stamp> · <the decision and what it changes>`);
  }
  // Spec 2269: Tower makes request ids under this prefix, so an item under it could share their threads.
  if (isRequestId(item.id)) report(heading, `the id begins ${REQUEST_ID_PREFIX}, which Tower keeps for requests; write it as <name>-<n>`);
  if (isFollowupId(item.id)) report(heading, `the id begins ${FOLLOWUP_ID_PREFIX}, which Tower keeps for architect follow-ups; write it as <name>-<n>`);
  if (isStuckId(item.id)) report(heading, `the id begins ${STUCK_ID_PREFIX}, which Tower keeps for stuck terminals; write it as <name>-<n>`);
  if (item.problems.includes('duplicate-id')) report(heading, `another item has the id ${item.id}; give each item its own id`);
  if (item.problems.includes('your-word-missing')) report(heading, `no **Your word:** line; end the item with ${WORD_LINE_FORM}`);
  for (const extra of item.yourWordLines.slice(1)) report(extra, 'a second **Your word:** line; keep exactly one, as the last line of the item');
  if (item.kind === 'unknown' && item.kindLine !== null) {
    const what = item.kindWritten ? `the kind "${item.kindWritten}" is not one the tab knows` : 'the **Kind:** line names no kind';
    report(item.kindLine, `${what}, so the item takes no word; write **Kind:** decision, task, information or operational`);
  }
  for (const line of body) {
    if (line.index === item.kindLine || line.fenced || !KIND_LINE_RE.test(line.text)) continue;
    report(line.index, 'a **Kind:** line counts only as the first line under the heading, and the tab reads this one as text; move it there');
  }

  if (wordLine !== null) {
    const count = item.options.length;
    const words = JSON.stringify(item.options.map(o => o.word));
    if (kind === 'task') {
      if (words !== '["done","cannot"]') report(wordLine, `a task's words are \`done\` then \`cannot\`; write ${TASK_WORD_LINE}`);
    } else if (kind === 'information') {
      if (words !== '["seen"]') report(wordLine, `an information item's one word is \`seen\`; write ${INFORMATION_WORD_LINE}`);
    } else if (kind === 'operational') {
      if (count < 1) report(wordLine, `the word line has no option; give one or more actions, or \`seen\` when there is nothing to choose: ${WORD_LINE_FORM}`);
    } else if (count < 2) {
      report(wordLine, `the word line has ${count} option${count === 1 ? '' : 's'}; give at least two: ${WORD_LINE_FORM}`);
    }
    const hidden = new Set(
      optionSegments(lines[wordLine].text)
        .filter(segment => !segment.after.startsWith('=') && segment.after.includes('='))
        .map(segment => segment.word),
    );
    for (const option of item.options) {
      if (hidden.has(option.word)) {
        report(wordLine, `text between \`${option.word}\` and its " = " hides the description from the tab; write \`${option.word}\` = <what happens>`);
      } else if (!option.description) {
        report(wordLine, `\`${option.word}\` has no description; write \`${option.word}\` = <what happens on that word>`);
      }
    }
    if (options.target === 'items') {
      const after = lines.slice(wordLine + 1, item.endLine).find(l => l.text.trim() !== '');
      if (after) report(after.index, "text after the **Your word:** line reads as the owner's ruling; move it above the word line");
    }
  }

  // 2. The item's shape.
  const bullets = body.filter(l => !l.fenced && BULLET_RE.test(l.text));
  const labelOf = (line: SourceLine): string | null => {
    const label = LABEL_RE.exec(line.text);
    return label ? label[1].replace(/[ \t]*\([^)]*\)$/, '').trim() : null;
  };
  if (bullets.length === 0) {
    report(heading, `no bullets; start the body with - **Impact:** ${IMPACT_HINT[kind]}`);
  } else if (labelOf(bullets[0]) !== 'Impact') {
    const label = LABEL_RE.exec(bullets[0].text)?.[1];
    report(
      bullets[0].index,
      `the first bullet ${label ? `is **${label}:**` : 'has no **Label:**'}; start with - **Impact:** ${IMPACT_HINT[kind]}`,
    );
  }

  // A task's or information's words are not a choice, nor is an operational item's one action.
  const needsRecommendation = kind === 'decision' || (kind === 'operational' && item.options.length >= 2);
  const recommendation = needsRecommendation ? bullets.find(l => labelOf(l) === 'Recommendation') : undefined;
  if (needsRecommendation && !recommendation) {
    report(wordLine ?? heading, 'no **Recommendation:** bullet; add - **Recommendation (<name>):** `<word>`, and why, in one or two sentences');
  } else if (recommendation && item.options.length > 0) {
    const words = new Set(item.options.map(o => o.word));
    const named = [...new Set(codeSpans(bulletText(body, recommendation)).map(s => s.content.trim()))].filter(w => words.has(w));
    const first = item.options[0].word;
    if (named.length === 0) {
      report(recommendation.index, `the recommendation names no option in backticks; name exactly one, the first on the word line (\`${first}\`)`);
    } else if (named.length > 1) {
      report(recommendation.index, `the recommendation names ${named.length} options (${named.map(w => `\`${w}\``).join(', ')}); name exactly one`);
    } else if (named[0] !== first) {
      report(recommendation.index, `the recommendation names \`${named[0]}\` but the word line puts \`${first}\` first; put \`${named[0]}\` first on the word line`);
    }
  }

  if ((kind === 'decision' || kind === 'operational') && item.options.length >= 3 && !hasTable(body)) {
    report(
      wordLine ?? heading,
      `${item.options.length} options and no table; add a table with a row per option and columns for what differs for the owner (what happens, what it costs, what a person sees)`,
    );
  }

  // 3 and 4. Words and links, outside code blocks and the owner's own questions.
  const { askedLines } = extractQa(body, null);
  const checked = [lines[heading], ...body.filter(l => !l.fenced && !askedLines.has(l.index))];
  if (wordLine !== null) checked.push(lines[wordLine]);
  for (const line of checked) {
    const scan = scanLine(line.text);
    for (const word of options.words ?? []) {
      for (const match of scan.prose.matchAll(word.pattern)) {
        if (match[0] === '') continue;
        const written = line.text.slice(match.index, match.index + match[0].length);
        report(line.index, `"${written}" is on the do-not-write list; write "${word.instead}" instead`);
      }
    }
    for (const target of scan.targets) {
      if (SCHEME_RE.test(target) || target.startsWith('//')) {
        if (/^(?:https?:)?\/\//i.test(target)) checkForgeLink(target, line.index, report);
      } else if (!target.startsWith('#')) {
        checkPath(target, line.index, options, report);
      }
    }
    for (const url of scan.urls) checkForgeLink(url, line.index, report);
  }
}

function checkPath(target: string, lineIndex: number, options: LintOptions, report: (lineIndex: number, message: string) => void): void {
  const written = target.replace(/[?#].*$/, '');
  if (written === '') return;
  let linkPath: string;
  try {
    // Decoded as the tab decodes an image source.
    linkPath = decodeURIComponent(written);
  } catch {
    report(lineIndex, `the link ${target} has a broken %-escape; write the path as it is on disk`);
    return;
  }
  const state = options.linkTarget(linkPath);
  if (state === 'missing') {
    report(
      lineIndex,
      `the link ${target} names a path that does not exist (a relative path is read from the decisions file's folder, a /-rooted one from the workspace root); fix the path`,
    );
  } else if (state === 'outside') {
    report(lineIndex, `the link ${target} leads outside the workspace, where the tab does not read; link to a file inside the workspace`);
  }
}

function checkForgeLink(url: string, lineIndex: number, report: (lineIndex: number, message: string) => void): void {
  const ref = FORGE_REF_RE.exec(url);
  if (!ref || COMMIT_RE.test(ref[2])) return;
  report(lineIndex, `the link ${url} names \`${ref[2]}\`, which can move; link to a commit instead: /${ref[1]}/<commit sha>/…`);
}

/** A bullet's text: its line and the indented lines that continue it. */
function bulletText(body: SourceLine[], bullet: SourceLine): string {
  const parts = [bullet.text];
  for (let i = body.indexOf(bullet) + 1; i < body.length; i++) {
    const next = body[i];
    if (next.fenced || next.headingLevel > 0 || next.text.trim() === '' || !CONTINUATION_INDENT_RE.test(next.text)) break;
    parts.push(next.text);
  }
  return parts.join('\n');
}

/** Whether the lines hold a markdown table: a delimiter row under a row with a pipe. */
function hasTable(body: SourceLine[]): boolean {
  return body.some((line, i) => i > 0 && !line.fenced && isDelimiterRow(line.text) && !body[i - 1].fenced && body[i - 1].text.includes('|'));
}

function isDelimiterRow(text: string): boolean {
  if (!text.includes('|')) return false;
  return splitCells(text).every(cell => /^:?-+:?$/.test(cell));
}

/** A table row's cells: outer pipes dropped, split on unescaped pipes, `\|` read as `|`. */
function splitCells(text: string): string[] {
  let row = text.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  return row.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim());
}

/** Code spans on one line: a run of N backticks closed by the next run of exactly N. */
export function codeSpans(text: string): Array<{ from: number; to: number; content: string }> {
  const spans: Array<{ from: number; to: number; content: string }> = [];
  const runEnd = (at: number) => {
    let end = at;
    while (text[end] === '`') end++;
    return end;
  };
  for (let i = text.indexOf('`'); i !== -1; ) {
    const open = runEnd(i);
    let close = -1;
    for (let k = text.indexOf('`', open); k !== -1; ) {
      const end = runEnd(k);
      if (end - k === open - i) {
        close = k;
        break;
      }
      k = text.indexOf('`', end);
    }
    if (close === -1) {
      i = text.indexOf('`', open);
      continue;
    }
    const to = close + (open - i);
    spans.push({ from: i, to, content: text.slice(open, close) });
    i = text.indexOf('`', to);
  }
  return spans;
}

interface LineScan {
  /** The line with code spans, link targets and URLs blanked (offsets kept). */
  prose: string;
  /** Link and image destinations, as written. */
  targets: string[];
  /** Autolinks and bare URLs. */
  urls: string[];
}

function scanLine(text: string): LineScan {
  let prose = text;
  const blank = (from: number, to: number) => {
    prose = prose.slice(0, from) + ' '.repeat(to - from) + prose.slice(to);
  };
  for (const span of codeSpans(text)) blank(span.from, span.to);

  const targets: string[] = [];
  // A reference definition, `[ref]: target`, is where a `[text][ref]` link or image leads.
  const definition = LINK_DEFINITION_RE.exec(prose);
  if (definition) {
    const written = definition[2];
    targets.push(written.startsWith('<') ? written.slice(1, -1) : written);
    blank(definition[1].length, definition[1].length + written.length);
  }
  for (let i = prose.indexOf(']('); i !== -1; i = prose.indexOf('](', i + 1)) {
    if (!endsLinkText(prose, i)) continue;
    let depth = 0;
    let close = i + 2;
    for (; close < prose.length; close++) {
      if (prose[close] === '(') depth++;
      else if (prose[close] === ')' && depth-- === 0) break;
    }
    if (close >= prose.length) continue;
    const inner = prose.slice(i + 2, close).trim();
    const destination = inner.startsWith('<') ? inner.slice(1, inner.indexOf('>') === -1 ? undefined : inner.indexOf('>')) : inner.split(/\s+/)[0];
    if (destination) targets.push(destination);
    blank(i + 2, close);
  }

  const urls: string[] = [];
  for (const match of [...prose.matchAll(AUTOLINK_RE)]) {
    urls.push(match[1]);
    blank(match.index, match.index + match[0].length);
  }
  for (const match of [...prose.matchAll(BARE_URL_RE)]) {
    urls.push(match[0].replace(URL_TRAILING_RE, ''));
    blank(match.index, match.index + match[0].length);
  }
  return { prose, targets, urls };
}

/** Whether the `]` at `close` ends link text: it and an earlier `[` that opens it are unescaped. */
function endsLinkText(prose: string, close: number): boolean {
  const escaped = (at: number) => prose[at - 1] === '\\';
  if (escaped(close)) return false;
  let depth = 0;
  for (let k = close - 1; k >= 0; k--) {
    if (escaped(k)) continue;
    if (prose[k] === ']') depth++;
    else if (prose[k] === '[' && depth-- === 0) return true;
  }
  return false;
}

/**
 * Read the word list: the `| Do not write | Write instead |` table. A first-column entry is
 * a word or phrase (matched case-insensitively on word boundaries) or, written `/…/`, a
 * case-insensitive regular expression; a cell wrapped in backticks is read without them.
 * Throws {@link WordListError} when the table is missing or a row cannot be used.
 */
export function parseWordList(text: string): WordEntry[] {
  const lines = classifyLines(text);
  const header = lines.findIndex(l => !l.fenced && isWordListHeader(l.text));
  if (header === -1) throw new WordListError(1, 'no | Do not write | Write instead | table');
  const delimiter = lines[header + 1];
  if (!delimiter || delimiter.fenced || !isDelimiterRow(delimiter.text) || splitCells(delimiter.text).length !== 2) {
    throw new WordListError(header + 2, 'the table header is not followed by a | --- | --- | row');
  }
  const entries: WordEntry[] = [];
  for (let i = header + 2; i < lines.length && !lines[i].fenced && lines[i].text.includes('|'); i++) {
    const cells = splitCells(lines[i].text).map(cell => /^`[^`]+`$/.test(cell) ? cell.slice(1, -1) : cell);
    if (cells.length !== 2 || !cells[0] || !cells[1]) {
      throw new WordListError(i + 1, 'a row needs two cells: what not to write and what to write instead');
    }
    entries.push({ entry: cells[0], instead: cells[1], pattern: compileEntry(cells[0], i + 1) });
  }
  return entries;
}

function isWordListHeader(text: string): boolean {
  if (!text.includes('|')) return false;
  const cells = splitCells(text).map(cell => cell.toLowerCase());
  return cells.length === 2 && cells[0] === 'do not write' && cells[1] === 'write instead';
}

function compileEntry(entry: string, line: number): RegExp {
  const expression = /^\/(.+)\/$/.exec(entry);
  if (expression) {
    try {
      return new RegExp(expression[1], 'gi');
    } catch (err) {
      throw new WordListError(line, `${entry} is not a regular expression: ${(err as Error).message}`);
    }
  }
  const literal = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`, 'giu');
}
