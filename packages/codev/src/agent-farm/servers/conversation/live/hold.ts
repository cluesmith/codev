/**
 * The live card's held text (Spec 2136, R6.4, R6.5): the reply's rows as Tower has read them so far,
 * from the reply's first word, never with a hole.
 *
 * The first anchored reading sets the rows. Each later reading must continue them: the reading's rows
 * must hold the end of the held rows (their last three non-empty rows, or all of them when there are
 * fewer), the held last row allowed to have grown (it may have been incomplete); only the rows after
 * that overlap are added. A reading that does not continue them adds nothing and sets `more`, after
 * which nothing is ever added (the closing line: "More is being written; the whole reply appears here
 * when it is complete"). Past `LIVE_TEXT_CAP_BYTES` of text the rows stop growing the same way.
 *
 * Pure: rows in, rows and text out. The rows are as `extract.ts` gives them, the reply's indent and
 * bullet removed.
 */

/** The most text a card holds, in UTF-8 bytes (R6.5). */
export const LIVE_TEXT_CAP_BYTES = 64 * 1024;

/** How many of the held rows' last non-empty rows a reading must hold to continue them (R6.4). */
export const LIVE_OVERLAP_ROWS = 3;

/** Characters a terminal row may hold that are not text: removed (R6.5). */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Rows the reply itself draws with box characters (a table, a boxed block): never joined (R6.5). */
const BOX_DRAWING = /[─-╿]/;

/** A row with control characters removed. */
export function cleanRow(row: string): string {
  return row.replace(CONTROL, '');
}

function codePoints(text: string): number {
  let n = 0;
  for (const _ of text) n += 1;
  return n;
}

/**
 * The text of reply rows (R6.5): a row joins the row before it with one space when that row's length,
 * plus one, plus this row's first word's length, reaches or exceeds the wrap width (the terminal
 * wrapped it there); otherwise the break is kept. An empty row is a paragraph break. Box-drawn rows are
 * kept as they are. Lengths are counted in code points.
 *
 * "Reaches", where R6.5 says "exceeds": Claude Code 2.1.340 sometimes wraps a word that would have
 * ended exactly at the row's last column (7 of the 248 wraps in the captures; it also fills rows to the
 * last column), and no line break the reply itself made came within three columns of the edge.
 */
export function unwrapRows(rows: readonly string[], wrapWidth: number): string {
  const lines: string[] = [];
  let previous: string | null = null;
  for (const raw of rows) {
    const row = cleanRow(raw).trimEnd();
    if (row === '') {
      lines.push('');
      previous = null;
      continue;
    }
    const body = row.trimStart();
    const firstWord = body.split(' ')[0];
    const joins = previous !== null
      && !BOX_DRAWING.test(previous)
      && !BOX_DRAWING.test(row)
      && codePoints(previous) + 1 + codePoints(firstWord) >= wrapWidth;
    if (joins) lines[lines.length - 1] += ` ${body}`;
    else lines.push(row);
    previous = row;
  }
  return lines.join('\n');
}

/** What a reading did to the held rows. */
export type HoldOutcome = 'extended' | 'unchanged' | 'not-continued';

export class HeldReply {
  private rows: string[];
  private text: string;
  private _more = false;

  /** Set from the first anchored reading's rows, at the wrap width they were drawn at. */
  constructor(rows: readonly string[], private readonly wrapWidth: number) {
    this.rows = [];
    this.text = '';
    this.take([...rows]);
  }

  /** The held text, unwrapped (R6.5). */
  get value(): string {
    return this.text;
  }

  /** True once the rows stopped growing: a reading did not continue them, or the cap was reached. */
  get more(): boolean {
    return this._more;
  }

  /** The held rows (tests). */
  get heldRows(): readonly string[] {
    return this.rows;
  }

  /**
   * Continue the held rows with a later reading's rows. `aligned` says the reading starts where the held
   * rows start (at the same reply's bullet), so a match there is preferred to any other; a reading from
   * the top of the turn's rows has no known alignment, and a tail it holds at two places is ambiguous.
   */
  apply(reading: readonly string[], aligned: boolean): HoldOutcome {
    if (this._more) return 'unchanged';
    const from = this.tailStart();
    const tail = this.rows.slice(from);
    const at = this.overlapAt(reading, tail, aligned ? from : null);
    if (at === null) {
      this._more = true;
      return 'not-continued';
    }
    const next = [...this.rows.slice(0, from), ...reading.slice(at)];
    if (next.length === this.rows.length && next.every((row, i) => row === this.rows[i])) return 'unchanged';
    this.take(next);
    return 'extended';
  }

  /** Where the held rows' tail starts: the third-last non-empty row, or 0. */
  private tailStart(): number {
    let seen = 0;
    for (let i = this.rows.length - 1; i >= 0; i -= 1) {
      if (this.rows[i] === '') continue;
      seen += 1;
      if (seen === LIVE_OVERLAP_ROWS) return i;
    }
    return 0;
  }

  /** The one place in `reading` that holds `tail` (its last row may have grown), or null. */
  private overlapAt(reading: readonly string[], tail: readonly string[], natural: number | null): number | null {
    if (tail.length === 0) return 0;
    const matches: number[] = [];
    for (let at = 0; at + tail.length <= reading.length; at += 1) {
      let ok = true;
      for (let j = 0; j < tail.length && ok; j += 1) {
        const row = reading[at + j];
        ok = j === tail.length - 1 ? row.startsWith(tail[j]) : row === tail[j];
      }
      if (ok) matches.push(at);
    }
    if (natural !== null && matches.includes(natural)) return natural;
    return matches.length === 1 ? matches[0] : null;
  }

  /** Hold `rows`, as many of them as fit under the cap; past it the rows stop growing. */
  private take(rows: string[]): void {
    const text = unwrapRows(rows, this.wrapWidth);
    if (Buffer.byteLength(text, 'utf8') <= LIVE_TEXT_CAP_BYTES) {
      this.rows = rows;
      this.text = text;
      return;
    }
    // The longest start of `rows` whose text fits: text only grows with rows, so search for it.
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(unwrapRows(rows.slice(0, mid), this.wrapWidth), 'utf8') <= LIVE_TEXT_CAP_BYTES) low = mid;
      else high = mid - 1;
    }
    this.rows = rows.slice(0, low);
    this.text = unwrapRows(this.rows, this.wrapWidth);
    this._more = true;
  }
}
