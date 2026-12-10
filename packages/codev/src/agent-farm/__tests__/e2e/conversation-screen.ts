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

/** The bottom region's rows: status, a blank row, rule, composer, rule, mode line. */
const REGION_ROWS = 6;

const MODE_LINE = '  ⏸ manual mode on · esc to interrupt';

function statusLine(status: StatusFacts | null): string {
  if (status === null) return '';
  const facts = ['4s', ...(status.tokens === undefined ? [] : [`↓ ${status.tokens} tokens`]), ...(status.thinking ? ['thinking'] : [])];
  return `✻ ${status.thinking ? 'Pondering' : 'Writing'}… (${facts.join(' · ')})`;
}

function region(status: StatusFacts | null, cols: number): string[] {
  const rule = '─'.repeat(cols);
  return [statusLine(status), '', rule, '❯ ', rule, MODE_LINE];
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
  private regionDrawn = false;
  /** Rows written of each reply this turn, by the scenario's card id. */
  private written = new Map<string, number>();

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
    const chunk = Math.max(1, size.rows - REGION_ROWS - KEPT_ROWS);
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
  async redrawLosingReply(status: StatusFacts): Promise<void> {
    const cols = await this.cols();
    this.regionDrawn = true;
    await this.write(`\x1b[?25l\x1b[H\x1b[2J\x1b[3J${region(status, cols).join('\r\n')}\x1b[?25h`);
  }

  private async frame(lines: string[], status: StatusFacts | null): Promise<void> {
    const cols = await this.cols();
    let out = '\x1b[?25l';
    if (this.regionDrawn) out += `\x1b[${REGION_ROWS - 1}A\r\x1b[J`;
    for (const line of lines) out += `${line}\r\n`;
    out += region(status, cols).join('\r\n');
    out += '\x1b[?25h';
    this.regionDrawn = true;
    await this.write(out);
  }
}
