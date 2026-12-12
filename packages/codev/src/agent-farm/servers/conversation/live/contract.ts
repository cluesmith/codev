/**
 * What the live card relies on in Claude Code's screen (Spec 2136, R11.1), for Claude Code 2.1.340, in
 * one place. None of it is documented by Anthropic; each fact was read off real captures
 * (`__tests__/captures/`, recorded on a scratch Tower) and the release contract check (phase 9) asserts
 * them against each new version. When a fact stops holding, the card falls back (R6.6), never guesses.
 *
 * The screen while a turn runs, top to bottom:
 *
 *   ❯ the turn's prompt (the echo: the composer marker at column 0, wrapped rows indented two spaces)
 *
 *   ⏺ the reply, every further row indented two spaces; empty rows between paragraphs
 *     (a table arrives whole, box-drawn; a code block arrives indented, without its fences)
 *
 *   ⏺ Bash(echo hello)                 ← a tool call's label: a bullet, the tool's name, `(`
 *     ⎿  (No output)                   ← its result rows hang from `⎿`
 *     Read 1 file (ctrl+o to expand)   ← Claude Code's own grouped label (its bullet blinks, or is gone)
 *
 *   ❯ a queued line                    ← a line queued at the terminal, or a delivered message
 *     ⎿  Queued · ctrl+x ctrl+s to send now
 *
 *   ✻ Bunning… (3s · ↓ 268 tokens · thinking)   ← the spinner and status line (hidden while text streams)
 *     ⎿  Tip: …
 *
 *   ──────────── the input box's top rule
 *   ❯ the composer
 *   ──────────── its bottom rule
 *     ⏸ manual mode on · esc to interrupt
 */

import { CLAUDE_PROFILE, COMPOSER_RULE_PATTERN } from '../../gate-profiles.js';

/** The Claude Code version these facts were read from. */
export const LIVE_CONTRACT_VERSION = '2.1.340';

/**
 * A block's bullet: `⏺` on macOS, `●` elsewhere (Claude Code picks the glyph by platform), at column
 * 0, followed by a space and the block's first row. Drawn alone at first, while Claude Code does not yet
 * know whether the block is text or a tool call: a bullet alone is no reply's yet (it ends a reply above
 * it, like any row at column 0).
 */
export const REPLY_BULLET = /^[⏺●] \S/;

/** Every reply row after the bullet's is indented by this much; so is the bullet's own text. */
export const REPLY_INDENT = 2;

/** A row that continues a block: empty, or indented two spaces. */
export const CONTINUATION = /^(?: {2}|$)/;

/**
 * A tool call's label: the bullet, or the two spaces it leaves while it blinks off, then the tool's
 * name and `(` (`⏺ Bash(echo hello)`, `⏺ Update(src/a.ts)`, `⏺ notion - search (MCP)(query: …)`).
 * Any name: a first word running straight into `(`, whatever its letters (a tool Tower has never seen,
 * `my_tool(`, is a label too), or an MCP tool's `server - tool (MCP)(`. It fails closed: a reply whose
 * first word runs into `(` (`⏺ f(x) is…`) is taken for a label and shown as the fallback, never a
 * label's input shown as a reply. One shape is not matched: a non-MCP tool name with a space in it
 * (`⏺ Some Tool(x)`); no capture draws one, and the release contract check asserts the label form.
 */
export const TOOL_LABEL = /^(?:[⏺●]| ) (?:[^\s(]+|[^()]+ \(MCP\))\(/;

/**
 * Claude Code's own labels on a bullet row, or on its blinked-off form: grouped tool rows ("Reading
 * 1 file…", "Read 1 file (ctrl+o to expand)", "Searched for 2 patterns"), and the label of an answered
 * question. Never the reply.
 */
export const OWN_LABELS: readonly RegExp[] = [
  /^(?:[⏺●]| ) .*\(ctrl\+o to expand\)$/,
  /^(?:[⏺●]| ) (?:Reading|Read|Searching(?: for)?|Searched(?: for)?|Listing|Listed|Fetching|Fetched|Running|Ran|Writing|Wrote|Editing|Edited|Updating|Updated)\b \d+ \w+/,
  /^(?:[⏺●]| ) (?:User )?[Aa]nswered Claude's questions:/,
];

/**
 * The row Claude Code draws under a turn interrupted after its output began (Spec 2141 R7.5; 2.1.345,
 * the `stop-text` captures at 110 and 40 columns): `∷ Interrupted · What should Claude do instead?` at
 * column 0, cut short at a narrow width. Spec 1595 saw the same words end a turn whose permission was
 * denied. A glyph, a space, then "Interrupted · "; never the composer marker's row, so a prompt worded
 * so is not one. The release contract check asserts it (phase 9).
 */
export const INTERRUPTED_ROW = /^(?![❯›>])\S Interrupted · /u;

/** A tool result's (or a notice's) hanging row: never part of a reply. */
export const RESULT_ROW = /^ {2}⎿/;

/** The mode line under the input box (`  ⏸ manual mode on · …`, `  ⏵⏵ accept edits on`): never a reply's. */
export const MODE_LINE = /^ {2}(?:⏸|⏵⏵|\? for shortcuts)/;

/**
 * The spinner and status line: one of the spinner's glyphs, a word ending in `…`, and optionally the
 * status in parentheses (`✻ Bunning… (3s · ↓ 268 tokens · thinking)`). The finished line (`✻ Worked for
 * 15s · done`) has no `…` and does not match. Glyphs measured on macOS (`·✢✳✶✻✽`), with `*` Claude Code
 * draws elsewhere.
 */
export const STATUS_LINE = /^[·✢✳✶✻✽*] \S[^…]*…(?: \((.*)\))?\s*$/;

/** In the status: Claude Code is thinking (`thinking`; `thought for 2s` once it has stopped). */
export const STATUS_THINKING = /(?:^|·)\s*thinking\s*(?:·|$)/;

/** In the status: the token count (`↓ 268 tokens`, `↓ 1.9k tokens`). */
export const STATUS_TOKENS = /[↓↑]\s*(\d[\d,]*(?:\.\d+)?)(k?)\s+tokens/;

/** The input box's rules (the render gate's own pattern, `gate-profiles.ts`). */
export const COMPOSER_RULE: RegExp = COMPOSER_RULE_PATTERN;

/** The composer marker at column 0: the composer, the turn's prompt echo, and a queued line alike. */
export const COMPOSER_MARKER: RegExp = CLAUDE_PROFILE.markerPattern;

/** Whether a row is a tool call's label or one of Claude Code's own labels. */
export function isLabel(row: string): boolean {
  return TOOL_LABEL.test(row) || OWN_LABELS.some(label => label.test(row));
}

/**
 * Whether the mirror shows a whole frame. Claude Code draws each frame with the cursor hidden and shows
 * it again when the frame is done (`CSI ?25l` … `CSI ?25h`, every frame of every capture), and the PTY
 * hands its output over in pieces of at most about 1 KiB on macOS, so a read can land inside a frame:
 * rows of the new frame above rows of the old one. Such a reading is not used. When the cursor's state
 * cannot be read (`undefined`), the frame is not known to be whole either.
 */
export function isWholeFrame(cursorHidden: boolean | undefined): boolean {
  return cursorHidden === false;
}

/** Whether a row is a reply's bullet row: the bullet, and not a label. */
export function isReplyBullet(row: string): boolean {
  return REPLY_BULLET.test(row) && !isLabel(row);
}

/** The status line's facts: whether Claude Code is thinking, and its token count when shown. */
export interface StatusFacts {
  thinking: boolean;
  tokens?: number;
}

/** The facts of the last status line among `rows`, or null when no row is one. */
export function readStatus(rows: readonly string[]): StatusFacts | null {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const match = STATUS_LINE.exec(rows[i]);
    if (match === null) continue;
    const status = match[1] ?? '';
    const facts: StatusFacts = { thinking: STATUS_THINKING.test(status) };
    const tokens = STATUS_TOKENS.exec(status);
    if (tokens !== null) {
      const value = Number(tokens[1].replace(/,/g, ''));
      if (Number.isFinite(value)) facts.tokens = Math.round(tokens[2] === 'k' ? value * 1000 : value);
    }
    return facts;
  }
  return null;
}
