/**
 * A line diff of an Edit's `old_string` → `new_string` (Spec 2136, R5.5).
 *
 * The lines both texts share at their start and end are kept as they are; the lines between are
 * compared by their longest common subsequence. When that comparison would pass `DIFF_CELL_LIMIT`
 * (the two middles' line counts multiplied), the diff is not computed: the two texts are shown whole,
 * one above the other, so a huge edit never stalls the page.
 */

export type DiffOp = 'same' | 'removed' | 'added';

export interface DiffLine {
  op: DiffOp;
  text: string;
}

export type LineDiff =
  | { kind: 'diff'; lines: DiffLine[] }
  /** Too large to compare: the old and new texts, whole. */
  | { kind: 'whole'; old: string; new: string };

/** The most comparisons the middle of a diff may take. */
export const DIFF_CELL_LIMIT = 1_000_000;

function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

export function lineDiff(oldText: string, newText: string): LineDiff {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const n = endA - start;
  const m = endB - start;
  if (n * m > DIFF_CELL_LIMIT) return { kind: 'whole', old: oldText, new: newText };

  // lcs[i * (m + 1) + j]: the common subsequence's length of a[start + i ..] and b[start + j ..].
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] = a[start + i] === b[start + j]
        ? lcs[(i + 1) * width + j + 1] + 1
        : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }

  const lines: DiffLine[] = a.slice(0, start).map(text => ({ op: 'same', text }));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) {
      lines.push({ op: 'same', text: a[start + i] });
      i += 1;
      j += 1;
    } else if (i < n && (j === m || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      // Removals before additions, as a unified diff writes a changed run.
      lines.push({ op: 'removed', text: a[start + i] });
      i += 1;
    } else {
      lines.push({ op: 'added', text: b[start + j] });
      j += 1;
    }
  }
  for (const text of a.slice(endA)) lines.push({ op: 'same', text });
  return { kind: 'diff', lines };
}

const MARK: Record<DiffOp, string> = { same: ' ', removed: '-', added: '+' };

/** A diff line as written in a unified diff: its mark, then its text. */
export function diffLineText(line: DiffLine): string {
  return `${MARK[line.op]} ${line.text}`;
}

/**
 * A unified diff's text as its lines (Spec 2410, R7.2: Codex records a file's change as one): a line
 * beginning `+` is added, `-` removed, a space kept, each without its mark; anything else (a hunk's
 * `@@` line, `\ No newline at end of file`) is drawn whole, as a kept line.
 */
export function unifiedDiffLines(text: string): DiffLine[] {
  if (text === '') return [];
  const lines = (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
  return lines.map((line): DiffLine => {
    if (line.startsWith('+') && !line.startsWith('+++ ')) return { op: 'added', text: line.slice(1) };
    if (line.startsWith('-') && !line.startsWith('--- ')) return { op: 'removed', text: line.slice(1) };
    if (line.startsWith(' ')) return { op: 'same', text: line.slice(1) };
    return { op: 'same', text: line };
  });
}
