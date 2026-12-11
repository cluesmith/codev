/**
 * What the live-card captures (`claude-live-captures.mts`, Specs 2136 and 2141) must never save, and how
 * it is replaced. The capture tool gathers the values from the machine and Claude Code's start screen;
 * this module only replaces and finds them, so it is tested on made-up bytes.
 *
 * Every replacement keeps its text's length (a word becomes as many `x` as it has characters; the gaps
 * between words are kept), so a capture's frames can be scrubbed as one stream and cut back where they
 * were cut. The scan after it (`findSensitive`) runs over every byte and every rendered row; a capture
 * with any hit is not saved.
 */

export interface Sensitive {
  /** Category → values (never printed). */
  values: Map<string, string[]>;
  /** Values replaced by placeholders before the scan: what Claude Code's start screen shows of the account. */
  replaced: string[];
}

const STOPWORDS = new Set(['organization', 'organisation', 'personal', 'team', 'inc', 'llc', 'ltd', 'the', 'and', 'account']);

/** A value's words of four characters or more, common words aside. */
export function tokens(value: string): string[] {
  return value.split(/[\s'’.,@]+/).filter(token => token.length >= 4 && !STOPWORDS.has(token.toLowerCase()));
}

/**
 * The words of the plan Claude Code's start screen names after the model ("Haiku 5.5 · <plan>"), not
 * "Claude", which is everywhere. A narrow redraw can wrap the plan's name over two rows, or redraw only
 * one of its words: each is replaced on its own as well (Spec 2141's 40-column captures).
 */
export function planWords(plan: string): string[] {
  return tokens(plan).filter(word => !/^claude$/i.test(word));
}

const EMAIL_SHAPED = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/;
const HOME_PATH = /\/(?:Users|home)\//;

/**
 * Between two words of a value: spaces, and any control sequences Claude Code draws between them (the
 * cursor-forward a serialized screen writes for a space, a colour change, a cursor move at a redraw).
 */
const WORD_GAP = '(?:(?: |\\x1b\\[[0-9;?]*[A-Za-z])+)';
const WORD_GAP_SPLIT = /((?: |\x1b\[[0-9;?]*[A-Za-z])+)/;

/**
 * Spec 2141: what Claude Code says about the account's usage (paying from usage credits; the plan's limit,
 * its reset time and time zone): an account fact, replaced like the account's own values. The reset's
 * time and zone are the two words after "resets" on the same line.
 */
const USAGE_NOTICES: readonly RegExp[] = [
  new RegExp(`(?:You[’']re${WORD_GAP}now${WORD_GAP}using|You${WORD_GAP}are${WORD_GAP}now${WORD_GAP}using|Now${WORD_GAP}using)${WORD_GAP}usage${WORD_GAP}credits`, 'g'),
  new RegExp(`Your${WORD_GAP}(?:weekly|daily|session|\\d+-hour)${WORD_GAP}limit${WORD_GAP}resets(?:${WORD_GAP}[^\\s\\x1b·]+){0,2}`, 'g'),
  // The same notices cut short where they meet the screen's edge, ended with … (a narrow screen).
  new RegExp(`(?:You[’']re${WORD_GAP})?(?:now|Now)${WORD_GAP}using${WORD_GAP}u[^\\s\\x1b…]*(?:${WORD_GAP}[^\\s\\x1b…]*)?…`, 'g'),
  new RegExp(`Your${WORD_GAP}(?:weekly|daily|session|\\d+-hour)(?:${WORD_GAP}[^\\s\\x1b…·]*){0,3}…`, 'g'),
];

/** Any trace of those notices, truncated ones included: a capture holding one is not saved. */
const USAGE_WORDS = /using usag|usage cr|limit res|(?:weekly|daily|session|\d-hour) limit/i;

/** A time zone's name (the usage notice gives the reset's): replaced wherever it is drawn. */
const TIME_ZONE = /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?/g;

/**
 * What lies between the pieces of text Claude Code draws on one line: spaces, control characters other
 * than a line's end, and control sequences (cursor moves, colours, a window title).
 */
const GAP = /((?:\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[^[\]()]|[\x00-\x09\x0b\x0c\x0e-\x1f ])+)/;
const GAPS = new RegExp(GAP.source, 'g');

/**
 * The usage notices in full, lower case, a number of hours as `#`. Claude Code redraws only the cells
 * that changed, each word placed with its own cursor move, so a redraw can hold any of these in pieces
 * ("N", "w", "using", "usage c", "edi", "s"): pieces that fall in order inside one of them are the notice.
 */
const NOTICE_TEXTS: readonly string[] = ["you're", 'you’re', 'you are'].flatMap(you =>
  ['weekly', 'daily', 'session', '#-hour'].map(limit => `${you} now using usage credits · your ${limit} limit resets`));
/** A run of pieces is the notice only if it holds one of these (a run like "now using" alone is prose). */
const NOTICE_RUN = /using usag|usage c|limit res|(?:weekly|daily|session|#-hour) limit/;

/** Where `pieces` end inside `text` when each is found after the one before, or -1. */
function placeInOrder(pieces: readonly string[], text: string): number {
  let at = 0;
  for (const piece of pieces) {
    const found = text.indexOf(piece, at);
    if (found === -1) return -1;
    at = found + piece.length;
  }
  return at;
}

/** A piece as it is compared with the notice texts: lower case, numbers as `#`, a trailing … dropped. */
function asNoticePiece(piece: string): string {
  return piece.replace(/…$/, '').toLowerCase().replace(/\d+/g, '#');
}

/** Each character of a piece replaced by `x`, a … or · kept. */
function hidePiece(piece: string): string {
  return [...piece].map(ch => (ch === '…' || ch === '·' ? ch : 'x')).join('');
}

/** A gap that moves the cursor to another row: what follows it is not on the notice's row. */
const MOVES_ROW = /\x1b\[[0-9;]*[ABEFHfd]/;

/**
 * The usage notices replaced however Claude Code drew them on a line: whole, word by word at their own
 * columns, or in the pieces of a redraw. After "resets", the time and zone too: up to four pieces, to the
 * one that closes with ")", never past a move to another row.
 */
function replaceNoticePieces(text: string): string {
  return text.split(/([\r\n]+)/).map((line, n) => {
    if (n % 2 === 1) return line;
    const parts = line.split(GAP);
    const pieces = parts.map((part, i) => (i % 2 === 0 ? asNoticePiece(part) : null));
    const at: number[] = [];
    for (let i = 0; i < parts.length; i += 2) if (pieces[i] !== '') at.push(i);
    let k = 0;
    while (k < at.length) {
      let best: { end: number; reachesResets: boolean } | null = null;
      for (const notice of NOTICE_TEXTS) {
        let end = k;
        while (end < at.length && placeInOrder(at.slice(k, end + 1).map(i => pieces[i]!), notice) !== -1) end += 1;
        if (end === k) continue;
        const run = at.slice(k, end).map(i => pieces[i]!);
        if (!NOTICE_RUN.test(run.join(' '))) continue;
        const reachesResets = placeInOrder(run, notice) > notice.lastIndexOf('resets');
        if (best === null || end > best.end) best = { end, reachesResets };
      }
      if (best === null) { k += 1; continue; }
      for (let m = k; m < best.end; m += 1) parts[at[m]!] = hidePiece(parts[at[m]!]!);
      let m = best.end;
      if (best.reachesResets) {
        for (let taken = 0; m < at.length && taken < 4; taken += 1) {
          if (MOVES_ROW.test(parts.slice(at[m - 1]! + 1, at[m]!).join(''))) break;
          const piece = parts[at[m]!]!;
          parts[at[m]!] = hidePiece(piece);
          m += 1;
          if (piece.endsWith(')')) break;
        }
      }
      k = m;
    }
    return parts.join('');
  }).join('');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Each word of a match replaced by as many `x` as it has characters; the gaps between them kept. */
export function placeholder(match: string): string {
  return match.split(WORD_GAP_SPLIT).map((part, i) => (i % 2 === 1 ? part : 'x'.repeat([...part].length))).join('');
}

/** A placeholder for a match that may end with …, the … kept. */
function keepEllipsis(match: string): string {
  return match.endsWith('…') ? `${placeholder(match.slice(0, -1))}…` : placeholder(match);
}

/**
 * Same-length placeholders for the usage notices, the account's values and any of their truncations
 * Claude Code ends with `…`. A value's words may be separated by spaces and control sequences.
 */
export function replaceAccount(text: string, sensitive: Sensitive): string {
  let out = replaceNoticePieces(text).replace(TIME_ZONE, placeholder);
  for (const notice of USAGE_NOTICES) out = out.replace(notice, keepEllipsis);
  for (const value of sensitive.replaced) {
    const chars = [...value];
    const pattern = (head: string) => head.split(' ').map(escapeRegExp).join(WORD_GAP);
    out = out.replace(new RegExp(pattern(value), 'g'), placeholder);
    for (let k = chars.length - 1; k >= 4; k -= 1) {
      out = out.replace(new RegExp(`${pattern(chars.slice(0, k).join(''))}…`, 'g'), keepEllipsis);
    }
  }
  return out;
}

/**
 * A capture's frames scrubbed as one stream, then cut back at the frames' own ends: a value can be split
 * between two frames. Throws if a replacement changed the length, so nothing is saved cut wrongly.
 */
export function scrubFrames(frames: readonly string[], sensitive: Sensitive): string[] {
  const whole = frames.join('');
  const replaced = replaceAccount(whole, sensitive);
  if (replaced.length !== whole.length) throw new Error('a replacement changed the output\'s length; nothing saved');
  const out: string[] = [];
  let offset = 0;
  for (const frame of frames) {
    out.push(replaced.slice(offset, offset + frame.length));
    offset += frame.length;
  }
  return out;
}

/** The categories found in `text` (never the values). */
export function findSensitive(text: string, sensitive: Sensitive): string[] {
  const hits: string[] = [];
  // Also read with every control sequence as one space: words placed at their own columns read as words.
  const flat = text.replace(GAPS, ' ');
  for (const [category, values] of sensitive.values) {
    if (values.some(value => text.includes(value) || flat.includes(value))) hits.push(category);
  }
  if (EMAIL_SHAPED.test(text)) hits.push('e-mail-shaped string');
  if (USAGE_WORDS.test(text) || USAGE_WORDS.test(flat)) hits.push('a usage notice');
  if (new RegExp(TIME_ZONE.source).test(text)) hits.push('a time zone');
  if (HOME_PATH.test(text)) hits.push('home-directory path');
  return hits;
}
