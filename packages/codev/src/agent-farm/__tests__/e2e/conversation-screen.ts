/**
 * Spec 2136, plan phase 9: Claude Code's screen during a turn, drawn into an agent's echo terminal
 * (its PTY runs `cat`, so what is written to it is drawn) for a real Tower's live card to read.
 *
 * Drawn as Claude Code 2.1.340 draws it (`servers/conversation/live/contract.ts`): the turn's prompt
 * echoed after `❯` and each reply from a `⏺` bullet, both wrapped at the width with their later rows
 * indented two spaces (as the 40-column capture `long-40` shows for a prompt; a prompt left to the
 * terminal's own wrap starts its second row with text, and Tower then finds no prompt to mark), then the bottom region: the status line (`✻ …… (Ns · ↓ N tokens · thinking)`), the composer
 * between two rules, and the mode line. Rows the reply has finished are written once and scroll into
 * the scrollback as the screen fills; only the bottom region is redrawn, inside one frame
 * (`CSI ?25l` … `CSI ?25h`), as Claude Code does.
 *
 * Tower reads the visible screen every `LIVE_READ_MS`. A reply longer than the screen is streamed, as
 * Claude Code streams it: a screenful at a time, the rows already drawn still on the screen when the
 * next reading is taken, so each reading continues the one before.
 *
 * Spec 2141 adds what its stand-in `claude` (`claude-stand-in.ts`) draws with the same drawer, as Claude
 * Code 2.1.345 draws it (the captures of `live/__tests__/captures/`): the box's text (`box`), the footer
 * that says "esc to interrupt" only while a turn runs, the interrupt row, a dialog (drawn with the
 * cursor left hidden, as Claude Code leaves it), and a frame left unfinished (the cursor hidden).
 */

/** Tower's reading interval (`LIVE_READ_MS`), and a margin. */
const READING_MS = 500 + 600;

/**
 * The most characters sent in one write. What is written reaches the terminal through its PTY's input
 * queue (the stub `cat`s it back out), which holds only about a kilobyte: a frame of several kilobytes
 * written at once lost its end there (the cursor left hidden, every later reading inside a frame).
 * Claude Code's own output never passes that queue; the pieces keep the stub's copy as whole.
 */
const PIECE_CHARS = 512;

/** Rows kept on the screen from one chunk to the next: the prompt and its blank row, or the overlap Tower looks for. */
const KEPT_ROWS = 4;

export interface ScreenSize {
  cols: number;
  rows: number;
}

/** How the status line reads: thinking or writing, and the tokens when it shows them. */
export interface StatusFacts {
  thinking: boolean;
  tokens?: number;
}

/** The mode line under the box while a turn runs, and while none does (2.1.345). */
const WORKING_MODE_LINE = '  ⏸ manual mode on · esc to interrupt';
const IDLE_MODE_LINE = '  ⏸ manual mode on · ? for shortcuts';
/** The mode line while the box holds text: no hint, and no sign of working even mid-turn (measured, 2.1.345). */
const TEXT_MODE_LINE = '  ⏸ manual mode on';

/** Claude Code's row under a turn it stopped after output began (`INTERRUPTED_ROW`, 2.1.345). */
export const INTERRUPT_ROW = '∷ Interrupted · What should Claude do instead?';

function statusLine(status: StatusFacts | null): string {
  if (status === null) return '';
  const facts = ['4s', ...(status.tokens === undefined ? [] : [`↓ ${status.tokens} tokens`]), ...(status.thinking ? ['thinking'] : [])];
  return `✻ ${status.thinking ? 'Pondering' : 'Writing'}… (${facts.join(' · ')})`;
}

/**
 * The marker of the box's first row, as 2.1.346 draws it: the prompt sign and a no-break space, empty or
 * not (it redraws only the cells that change, so the no-break space stays when a paste's placeholder or a
 * handed-back line appears). A past prompt's echo has a plain space. A reader that matches the box by
 * "the sign and a space" misses it and finds an echo instead (the real run of 2026-12-12).
 */
const BOX_MARKER = '❯\u00a0';

/**
 * The box's rows: its first after the marker, the rest indented two spaces, as Claude Code draws them.
 * Each line of the box is word-wrapped onto further indented rows (Issue #2260: Claude Code 2.1.345's box
 * at 40 and 110 columns, the `stop-text` captures, wraps at a word, its text at most `cols - 4` or
 * `cols - 5` wide; this draws `cols - 4`), a word wider than that broken where it must be, so no row
 * wraps at the terminal's edge (the region's rows are counted to clear it on the next frame). The empty
 * box is the marker alone.
 */
export function boxRows(box: string, cols: number): string[] {
  if (box === '') return [BOX_MARKER];
  const width = Math.max(1, cols - 4);
  return box.split('\n').flatMap(line => wordWrap(line, width)).map((row, index) => (index === 0 ? `${BOX_MARKER}${row}` : `  ${row}`));
}

/** `line` greedily wrapped at a word to rows at most `width` characters wide; a longer word broken. */
function wordWrap(line: string, width: number): string[] {
  const rows: string[] = [];
  let row = '';
  for (const word of line.split(' ')) {
    let rest = Array.from(word);
    const joined = row === '' ? word : `${row} ${word}`;
    if (Array.from(joined).length <= width) {
      row = joined;
      continue;
    }
    if (row !== '') rows.push(row);
    while (rest.length > width) {
      rows.push(rest.slice(0, width).join(''));
      rest = rest.slice(width);
    }
    row = rest.join('');
  }
  rows.push(row);
  return rows;
}

/**
 * Where Claude Code leaves the cursor once a frame is drawn: at its caret, the end of the box's text, two
 * rows above the region's last (the box's bottom rule and the mode line are under it; the captures). The
 * empty box keeps the cursor at the region's end, as this drawer always did. `up`: rows above the end.
 */
function caret(box: string, cols: number): { move: string; up: number } {
  if (box === '') return { move: '', up: 0 };
  const width = Array.from(boxRows(box, cols).at(-1) ?? '').length;
  return { move: `\x1b[2A\r${width > 0 ? `\x1b[${width}C` : ''}`, up: 2 };
}

/** The box's hint while lines are queued, drawn dim as Claude Code draws a placeholder (2.1.340). */
const QUEUED_HINT = '\x1b[2mPress up to edit queued messages\x1b[22m';

/** Each queued line as Claude Code draws it above the box (2.1.340): echoed after `❯`, then its note. */
function queuedRows(queued: readonly string[]): string[] {
  return queued.flatMap(line => [`❯ ${line.split('\n')[0]}`, '  ⎿  Queued · ctrl+x ctrl+s to send now']);
}

/**
 * The bottom region: the status line, a blank row, the box between two rules, and the mode line. While
 * the box holds text Claude Code draws no sign of working, mid-turn or not (Spec 2141's measurement):
 * no status line, and the mode line without "esc to interrupt". Lines queued during a turn are drawn
 * above the rules, and the empty box shows the dim hint (the scripted stand-in's; none by default).
 */
function region(status: StatusFacts | null, cols: number, box = '', queued: readonly string[] = []): string[] {
  const rule = '─'.repeat(cols);
  const above = queuedRows(queued);
  if (box !== '') return ['', ...above, '', rule, ...boxRows(box, cols), rule, TEXT_MODE_LINE];
  const boxed = queued.length > 0 ? [`${BOX_MARKER}${QUEUED_HINT}`] : boxRows(box, cols);
  return [statusLine(status), ...above, '', rule, ...boxed, rule, status === null ? IDLE_MODE_LINE : WORKING_MODE_LINE];
}

/** `text`'s rows at `cols` columns, unmarked: greedy word wrap at `cols - 2`, paragraphs apart. */
function wrappedRows(text: string, cols: number): string[] {
  const width = cols - 2;
  const rows: string[] = [];
  text.split('\n\n').forEach((paragraph, index) => {
    if (index > 0) rows.push('');
    for (const line of paragraph.split('\n')) {
      let current = '';
      for (const word of line.split(' ')) {
        if (current === '') current = word;
        else if (current.length + 1 + word.length <= width) current += ` ${word}`;
        else {
          rows.push(current);
          current = word;
        }
      }
      rows.push(current);
    }
  });
  return rows;
}

/** `text`'s rows behind `marker`: the first row after it, every later row indented two spaces. */
function markedRows(marker: string, text: string, cols: number): string[] {
  return wrappedRows(text, cols).map((row, index) => (index === 0 ? `${marker} ${row}` : row === '' ? '' : `  ${row}`));
}

/** A reply's rows as Claude Code draws them at `cols` columns: greedy word wrap at `cols - 2`. */
export function replyRows(text: string, cols: number): string[] {
  return markedRows('⏺', text, cols);
}

/** The turn's prompt as Claude Code echoes it at `cols` columns: after `❯`, wrapped as a reply is. */
export function promptRows(text: string, cols: number): string[] {
  return markedRows('❯', text, cols);
}

/** One agent terminal's screen, drawn through `write` (Tower's terminal write route). */
export class ClaudeScreen {
  /** How many rows the bottom region (or a dialog in its place) took when last drawn; 0 before. */
  private regionRows = 0;
  /** How many rows above the region's last the cursor was left (the caret, when the box holds text). */
  private caretUp = 0;
  /** Rows written of each reply this turn, by the scenario's card id. */
  private written = new Map<string, number>();
  /** The box's text, drawn in every frame from the next one on (Spec 2141). */
  box = '';
  /** Lines queued during the turn, drawn above the box in every frame from the next one on (Spec 2141). */
  queued: string[] = [];

  constructor(
    private readonly writeAll: (data: string) => Promise<void>,
    private readonly size: () => Promise<ScreenSize>,
  ) {}

  /** `data` written in pieces, one after another, never splitting a character. */
  private async write(data: string): Promise<void> {
    const chars = Array.from(data);
    for (let start = 0; start < chars.length; start += PIECE_CHARS) {
      await this.writeAll(chars.slice(start, start + PIECE_CHARS).join(''));
    }
  }

  private async cols(): Promise<number> {
    return (await this.size()).cols;
  }

  /** The turn's prompt echoed, and the bottom region with the status line. */
  async beginTurn(prompt: string, status: StatusFacts): Promise<void> {
    this.written = new Map();
    await this.frame([...promptRows(prompt, await this.cols()), ''], status);
  }

  /**
   * Reply `id`'s text so far: its rows not yet written, then the bottom region. More rows than fit
   * above the region with the rows kept are written a screenful at a time, a reading apart.
   */
  async reply(id: string, text: string, status: StatusFacts): Promise<void> {
    const size = await this.size();
    const rows = replyRows(text, size.cols);
    const lines: string[] = [];
    let done = this.written.get(id);
    if (done === undefined) {
      if (this.written.size > 0) lines.push('');
      done = 0;
    }
    lines.push(...rows.slice(done));
    this.written.set(id, Math.max(done, rows.length));
    const chunk = Math.max(1, size.rows - region(status, size.cols, this.box, this.queued).length - KEPT_ROWS);
    for (let start = 0; start < lines.length || start === 0; start += chunk) {
      if (start > 0) await new Promise(resolve => setTimeout(resolve, READING_MS));
      await this.frame(lines.slice(start, start + chunk), status);
    }
  }

  /** The status line alone changes. */
  async status(status: StatusFacts | null): Promise<void> {
    await this.frame([], status);
  }

  /**
   * Claude Code redrew the whole screen (as after a resize): the screen and its scrollback cleared and
   * only the bottom region drawn, so the reply's rows are gone and a card can no longer follow them.
   */
  async redrawLosingReply(status: StatusFacts | null): Promise<void> {
    const cols = await this.cols();
    const rows = region(status, cols, this.box, this.queued);
    this.regionRows = rows.length;
    const at = caret(this.box, cols);
    this.caretUp = at.up;
    await this.write(`\x1b[?25l\x1b[H\x1b[2J\x1b[3J${rows.join('\r\n')}${at.move}\x1b[?25h`);
  }

  /** Rows finished above the bottom region (an interrupt row, a queued line), then the region. */
  async rows(lines: string[], status: StatusFacts | null): Promise<void> {
    await this.frame(lines, status);
  }

  /** Claude Code's interrupt row under the turn, and the idle region (Spec 2141, R7.5). */
  async interrupted(): Promise<void> {
    await this.frame(['', INTERRUPT_ROW, ''], null);
  }

  /**
   * A dialog in place of the bottom region: drawn with the cursor hidden, and left hidden while it
   * waits, as Claude Code draws its dialogs (Spec 2141, detail 8's exception). With `cursor` it is left
   * shown, that many rows above the last one, as in 2.1.346's `/config` (Issue #2290).
   */
  async dialog(rows: string[], cursor?: { up: number; col: number }): Promise<void> {
    const shown = cursor === undefined ? '' : `\x1b[${cursor.up}A\x1b[${cursor.col}G\x1b[?25h`;
    await this.write(`\x1b[?25l${this.clearRegion()}${rows.join('\r\n')}${shown}`);
    this.regionRows = rows.length;
    this.caretUp = cursor?.up ?? 0;
  }

  /** The dialog on a screen cleared first, as Claude Code draws it again after a resize. */
  async redrawDialog(rows: string[], cursor?: { up: number; col: number }): Promise<void> {
    await this.write('\x1b[?25l\x1b[H\x1b[2J\x1b[3J');
    this.regionRows = 0;
    await this.dialog(rows, cursor);
  }

  /**
   * Issue #2401: a full screen, as a real agent's usually is: the screen and its scrollback cleared, then
   * `lines` of earlier output, and under them the bottom region, or `dialog` in its place, in the last rows.
   */
  async full(lines: string[], status: StatusFacts | null, dialog?: Parameters<ClaudeScreen['dialog']>): Promise<void> {
    await this.write('\x1b[?25l\x1b[H\x1b[2J\x1b[3J');
    this.regionRows = 0;
    this.caretUp = 0;
    if (dialog === undefined) {
      await this.frame(lines, status);
      return;
    }
    await this.write(lines.map(line => `${line}\r\n`).join(''));
    await this.dialog(...dialog);
  }

  /** The bottom region redrawn and the frame never finished: the cursor stays hidden (detail 8). */
  async unfinished(status: StatusFacts | null): Promise<void> {
    const rows = region(status, await this.cols(), this.box, this.queued);
    await this.write(`\x1b[?25l${this.clearRegion()}${rows.join('\r\n')}`);
    this.regionRows = rows.length;
    this.caretUp = 0;
  }

  /** From where the cursor was left (the caret, or the region's last row): back to the region's first row, and everything from there down cleared. */
  private clearRegion(): string {
    if (this.regionRows === 0) return '';
    const up = this.regionRows - 1 - this.caretUp;
    return `${up > 0 ? `\x1b[${up}A` : ''}\r\x1b[J`;
  }

  private async frame(lines: string[], status: StatusFacts | null): Promise<void> {
    const cols = await this.cols();
    let out = `\x1b[?25l${this.clearRegion()}`;
    for (const line of lines) out += `${line}\r\n`;
    const rows = region(status, cols, this.box, this.queued);
    out += rows.join('\r\n');
    const at = caret(this.box, cols);
    out += `${at.move}\x1b[?25h`;
    this.regionRows = rows.length;
    this.caretUp = at.up;
    await this.write(out);
  }
}
