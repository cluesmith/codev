/**
 * Spec 2141, plan phase 9: a stand-in for Claude Code in a real Tower's terminal, for the input suite
 * (`spec-2141-input.test.ts`). Tower names it Claude Code by its command (`claude`, the wrapper the
 * input driver writes: `standInCommand` in `conversation-input-driver.ts`), reads its screen with the settled reading it gives the real one
 * (`servers/conversation/input/composer.ts`), and writes the page's lines and keys into it.
 *
 * It draws with step 1's `ClaudeScreen` (`conversation-screen.ts`): one drawer for both suites, itself
 * drawn from recordings of Claude Code. What it adds is what a drawer cannot do: take keys.
 *
 * - Typed characters go into its box; LF is a new line in the box (as Claude Code takes the LF that
 *   Tower types for one); Backspace takes back a character, the new line at a row's start included;
 *   Ctrl+U empties the box's last line, where its caret is (the box is drawn word-wrapped, the cursor
 *   left at the caret, as Claude Code draws it). A bracketed paste goes in whole; one longer than
 *   {@link PLACEHOLDER_OVER} characters shows as Claude Code's placeholder, `[Pasted text #N +M lines]`.
 * - A bracketed paste of nothing but an image's path is attached, as Claude Code attaches one
 *   (`stand-in-images.ts`), {@link IMAGE_DELAY_MS} after it, or as the driver says. Told to refuse images, or
 *   for a path to no image, it leaves the path as text.
 * - Enter takes the box's text, if it holds any: idle, as a turn's prompt (echoed, the status line and
 *   "esc to interrupt" drawn); during a turn, queued, as Claude Code queues a line.
 * - Esc during a turn stops it: before any output, the turn's prompt comes back to an empty box (R7.3's
 *   hand-back); after output, Claude Code's interrupt row is drawn (`INTERRUPTED_ROW`). A line queued
 *   then runs as the next turn. Esc on a permission dialog closes it; Esc at idle does nothing.
 *
 * It writes no record and posts no lifecycle report: the suite's driver does both, as step 1's driver
 * does, so that a scenario's own record events (it appends the prompt Claude Code would record) stay its
 * own and are never written twice. The driver steers it through a command file and reads, from its state
 * file, what it took and every key it was sent: `.claude-stub/<architect>.commands` (one JSON command a
 * line, read in order) and `.claude-stub/<architect>.state.json`, in its working folder.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeScreen, type StatusFacts } from './conversation-screen.js';
import { StandInImages, pastedImage, type AttachedImage } from './stand-in-images.js';

/** A paste longer than this shows in the box as Claude Code's placeholder. */
const PLACEHOLDER_OVER = 800;

/** How long the stand-in takes to read a pasted image, unless the driver says otherwise (measured: 21 ms and up). */
const IMAGE_DELAY_MS = 30;

/** How often the command file is read. */
const COMMAND_POLL_MS = 20;

/** How long an unfinished frame lasts between two redraws, while the driver keeps the screen unsettled. */
const UNFINISHED_EVERY_MS = 100;

/** What the driver asks of the stand-in. */
export type StandInCommand =
  /** A turn starts on screen with `prompt` (unless one runs), as when Claude Code takes a prompt. */
  | { op: 'begin'; prompt: string }
  /** The turn's reply so far: output began. */
  | { op: 'reply'; id: string; text: string }
  /** The turn ends on screen: no status line, the idle footer. */
  | { op: 'end' }
  /**
   * A dialog in place of the box: an ask's (`permission`), the account dialog only a person answers (C2),
   * or a panel a command opened, the command echoed above it (`panel`, Issue #2290) unless `echo` is false,
   * as Claude Code's `/rewind` echoes none.
   */
  | { op: 'dialog'; kind: 'permission' | 'account' | 'panel'; echo?: false }
  | { op: 'close-dialog' }
  /** Every frame left unfinished (the cursor hidden) for `ms`, then a whole one (detail 8). */
  | { op: 'unsettled'; ms: number }
  /** The next Enter is not taken: the line stays in the box (a line Claude Code has not taken, R8.11). */
  | { op: 'lose-enter' }
  /** Each image pasted from now on is attached `ms` after its paste (Spec 2337). */
  | { op: 'image-delay'; ms: number }
  /** No image is attached from now on: its path stays in the box as text (Spec 2337 R4.2). */
  | { op: 'refuse-images' }
  /**
   * Issue #2401: from now on the screen is full, as a real agent's usually is: earlier output above, the box
   * or a dialog in its last rows, and so again after a dialog opens or closes and after a resize.
   */
  | { op: 'fill' };

/** A line the stand-in took with Enter. */
export interface Taken {
  /** The box's text, an image's placeholder where Claude Code draws it. */
  text: string;
  /** The paths of the images attached to it, in the order of their placeholders (Spec 2337). */
  images: string[];
  at: number;
  /** Taken at idle as a turn's prompt, or queued during a turn. */
  as: 'prompt' | 'queued';
}

/** A key the stand-in was sent, and what was on its screen. */
export interface KeySeen {
  key: 'escape' | 'enter' | 'ctrl-c' | 'ctrl-u' | 'backspace';
  at: number;
  on: 'idle' | 'turn' | 'permission' | 'account' | 'panel';
}

/** What the stand-in holds, written after every change. */
export interface StandInState {
  /** Commands carried out, in order. */
  done: number;
  box: string;
  turn: { prompt: string; output: boolean; queued: string[] } | null;
  dialog: 'permission' | 'account' | 'panel' | null;
  taken: Taken[];
  keys: KeySeen[];
  /** Every paste, as received between its brackets. */
  pastes: string[];
  /** Control characters received outside a key it takes or a sequence it reads, by code. */
  strays: number[];
}

/** The files the stand-in of architect `name` reads and writes, in its working folder `cwd`. */
export function standInFiles(cwd: string, name: string): { commands: string; state: string } {
  const dir = join(cwd, '.claude-stub');
  return { commands: join(dir, `${name}.commands`), state: join(dir, `${name}.state.json`) };
}

const ACCOUNT_DIALOG = (cols: number): string[] => [
  '─'.repeat(cols),
  ' This session belongs to another account',
  ' Started as someone@invented.example',
  ' Logged in as other@invented.example',
  '',
  ' ❯ 1. Exit Claude Code',
  '   2. Change login',
  '',
  ' enter to confirm · esc to exit',
];

/** As 2.1.346's `/config`: its echo, a rule, the tabs, a search field that has the cursor, the footer. */
const PANEL = (cols: number): string[] => [
  '❯ /invented-panel',
  '',
  '─'.repeat(cols),
  '  Settings  Status   Config   Usage   Stats',
  '',
  '  ⌕ Search settings…',
  '',
  '  ❯ Auto-compact        off',
  '    Show tips           on',
  '',
  '  ↓ to navigate · ↑ to switch tabs · esc to go back',
];
const PANEL_CURSOR = { up: 5, col: 5 };

const PERMISSION_DIALOG = (cols: number): string[] => [
  '─'.repeat(cols),
  ' Bash command',
  '',
  '   ls invented-folder',
  '   List an invented folder',
  '',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. No',
  '',
  ' Esc to cancel · Tab to amend',
];

class StandIn {
  private readonly state: StandInState = { done: 0, box: '', turn: null, dialog: null, taken: [], keys: [], pastes: [], strays: [] };
  private readonly screen: ClaudeScreen;
  private readonly files: { commands: string; state: string };
  /** The command file's lines already read. */
  private read = 0;
  private status: StatusFacts | null = null;
  /** Whether the open panel has its command echoed above it. */
  private echo = true;
  private loseEnter = false;
  /** Issue #2401: the screen is kept full. */
  private full = false;
  private pasteCount = 0;
  /** Each placeholder in the box, and the paste it stands for. */
  private readonly placeholders = new Map<string, string>();
  private readonly images = new StandInImages();
  private imageDelayMs = IMAGE_DELAY_MS;
  private refusesImages = false;
  /** A bracketed paste still arriving, and input not yet whole (an escape sequence cut by a chunk). */
  private pasting: string | null = null;
  private pending = '';
  /** Draws, one after another: a frame never interleaves with another. */
  private drawing: Promise<void> = Promise.resolve();

  constructor(cwd: string, name: string) {
    this.files = standInFiles(cwd, name);
    mkdirSync(join(cwd, '.claude-stub'), { recursive: true });
    this.screen = new ClaudeScreen(
      data => new Promise<void>(done => process.stdout.write(data, () => done())),
      async () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    );
  }

  start(): void {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => this.input(chunk));
    process.stdin.on('end', () => process.exit(0));
    process.stdout.on('resize', () => this.draw(() => this.resized()));
    this.draw(() => this.screen.rows([], null));
    this.save();
    setInterval(() => this.poll(), COMMAND_POLL_MS);
  }

  /** The whole screen again at the new size: the dialog where one is open, else the box. */
  private async resized(): Promise<void> {
    if (this.full) return this.fillScreen();
    const open = this.state.dialog;
    if (open === null) await this.screen.redrawLosingReply(this.status);
    else await this.screen.redrawDialog(...this.dialogScreen(open));
  }

  private dialogScreen(kind: NonNullable<StandInState['dialog']>): Parameters<ClaudeScreen['dialog']> {
    const make = { account: ACCOUNT_DIALOG, permission: PERMISSION_DIALOG, panel: PANEL }[kind];
    const rows = make(process.stdout.columns || 80);
    if (kind !== 'panel') return [rows];
    return [this.echo ? rows : rows.slice(2), PANEL_CURSOR];
  }

  // --- what it is sent ---

  private input(chunk: string): void {
    let data = this.pending + chunk;
    this.pending = '';
    const before = this.state.box;
    while (data.length > 0) {
      if (this.pasting !== null) {
        const end = data.indexOf('\x1b[201~');
        if (end === -1) {
          this.pasting += data;
          data = '';
          break;
        }
        this.pasted(this.pasting + data.slice(0, end));
        this.pasting = null;
        data = data.slice(end + 6);
        continue;
      }
      const char = data[0];
      if (char === '\x1b') {
        if (data.startsWith('\x1b[200~')) {
          this.pasting = '';
          data = data.slice(6);
          continue;
        }
        if (data.length === 1) {
          this.escape();
          data = '';
          continue;
        }
        const sequence = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|[^[O])/u.exec(data);
        if (sequence === null) {
          // An escape sequence cut by the chunk's end: read with the next chunk.
          this.pending = data;
          break;
        }
        data = data.slice(sequence[0].length);
        continue;
      }
      data = data.slice(1);
      switch (char) {
        case '\r':
          this.enter();
          break;
        case '\n':
          this.state.box += '\n';
          break;
        case '\x7f':
        case '\x08':
          this.key('backspace');
          this.state.box = this.state.box.slice(0, -1);
          break;
        case '\x15': {
          this.key('ctrl-u');
          const rows = this.state.box.split('\n');
          rows[rows.length - 1] = '';
          this.state.box = rows.join('\n');
          break;
        }
        case '\x03':
          this.key('ctrl-c');
          break;
        default:
          if (char < ' ' || char === '\x7f') this.state.strays.push(char.charCodeAt(0));
          else if (this.state.dialog === null) this.state.box += char;
      }
    }
    if (this.state.box !== before) this.redraw();
    this.save();
  }

  private pasted(text: string): void {
    this.state.pastes.push(text);
    if (this.state.dialog !== null) return;
    const image = this.refusesImages ? null : pastedImage(text);
    if (image !== null) {
      this.state.box += text;
      setTimeout(() => this.attached(image), this.imageDelayMs);
      return;
    }
    if (text.length > PLACEHOLDER_OVER) {
      this.pasteCount += 1;
      const lines = text.split('\n').length;
      const placeholder = `[Pasted text #${this.pasteCount} +${lines} lines]`;
      this.placeholders.set(placeholder, text);
      this.state.box += placeholder;
    } else {
      this.state.box += text;
    }
  }

  /** The image is read: its placeholder takes its path's place, if the box still holds it. */
  private attached(image: AttachedImage): void {
    const box = this.images.attach(image, this.state.box);
    if (box === null) return;
    this.state.box = box;
    this.redraw();
    this.save();
  }

  private where(): KeySeen['on'] {
    if (this.state.dialog !== null) return this.state.dialog;
    return this.state.turn === null ? 'idle' : 'turn';
  }

  private key(key: KeySeen['key']): void {
    this.state.keys.push({ key, at: Date.now(), on: this.where() });
  }

  private enter(): void {
    this.key('enter');
    if (this.state.dialog !== null || this.state.box.trim() === '') return;
    if (this.loseEnter) {
      this.loseEnter = false;
      return;
    }
    let text = this.state.box;
    for (const [placeholder, paste] of this.placeholders) text = text.split(placeholder).join(paste);
    this.placeholders.clear();
    this.state.box = '';
    const images = this.images.in(text).map(image => image.path);
    if (this.state.turn === null) {
      this.state.taken.push({ text, images, at: Date.now(), as: 'prompt' });
      this.beginTurn(text);
    } else {
      this.state.taken.push({ text, images, at: Date.now(), as: 'queued' });
      this.state.turn.queued.push(text);
    }
  }

  private escape(): void {
    this.key('escape');
    if (this.state.dialog === 'permission') {
      this.state.dialog = null;
      this.redraw();
      return;
    }
    const turn = this.state.turn;
    if (this.state.dialog !== null || turn === null) return;
    this.state.turn = null;
    this.status = null;
    if (turn.output) {
      this.draw(() => this.screen.interrupted());
    } else {
      if (this.state.box === '') this.state.box = turn.prompt;
      this.redraw();
    }
    const [next, ...rest] = turn.queued;
    if (next !== undefined) {
      this.beginTurn(next);
      this.state.turn!.queued = rest;
    }
  }

  // --- what the driver asks ---

  private poll(): void {
    if (!existsSync(this.files.commands)) return;
    const lines = readFileSync(this.files.commands, 'utf8').split('\n');
    // The last piece is a line still being written, or empty.
    const whole = lines.slice(0, -1);
    while (this.read < whole.length) {
      const command = JSON.parse(whole[this.read]) as StandInCommand;
      this.read += 1;
      this.command(command);
    }
  }

  private command(command: StandInCommand): void {
    this.state.done += 1;
    switch (command.op) {
      case 'begin':
        if (this.state.turn === null) this.beginTurn(command.prompt);
        break;
      case 'reply':
        if (this.state.turn !== null) {
          this.state.turn.output = true;
          this.status = { thinking: false };
          const status = this.status;
          this.draw(() => this.screen.reply(command.id, command.text, status));
        }
        break;
      case 'end':
        this.state.turn = null;
        this.status = null;
        this.redraw();
        break;
      case 'dialog':
        this.state.dialog = command.kind;
        this.echo = command.echo !== false;
        if (this.full) this.draw(() => this.fillScreen());
        else this.draw(() => this.screen.dialog(...this.dialogScreen(command.kind)));
        break;
      case 'close-dialog':
        this.state.dialog = null;
        if (this.full) this.draw(() => this.fillScreen());
        else this.redraw();
        break;
      case 'fill':
        this.full = true;
        this.draw(() => this.fillScreen());
        break;
      case 'unsettled': {
        // Acknowledged once the first unfinished frame is written, so the driver acts while it lasts.
        const until = Date.now() + command.ms;
        this.draw(async () => {
          let first = true;
          while (Date.now() < until) {
            await this.screen.unfinished(this.status);
            if (first) this.save();
            first = false;
            await new Promise(done => setTimeout(done, UNFINISHED_EVERY_MS));
          }
          await this.screen.rows([], this.status);
        });
        return;
      }
      case 'lose-enter':
        this.loseEnter = true;
        break;
      case 'image-delay':
        this.imageDelayMs = command.ms;
        break;
      case 'refuse-images':
        this.refusesImages = true;
        break;
    }
    // Acknowledged once what it drew is written.
    void this.drawing.then(() => this.save());
  }

  // --- the screen ---

  private beginTurn(prompt: string): void {
    this.state.turn = { prompt, output: false, queued: [] };
    this.status = { thinking: true };
    const status = this.status;
    this.draw(() => this.screen.beginTurn(prompt, status));
  }

  /** Issue #2401: the screen full of earlier output, the dialog where one is open, else the box, in its last rows. */
  private async fillScreen(): Promise<void> {
    const cols = process.stdout.columns || 80;
    const earlier = Array.from({ length: process.stdout.rows || 24 }, (_, index) => `  Read invented/importer/part-${index + 1}.ts: ${index * 7 + 12} lines`.slice(0, cols));
    const open = this.state.dialog;
    await this.screen.full(earlier, this.status, open === null ? undefined : this.dialogScreen(open));
  }

  /** The bottom region again: the box, the status line and the footer as they stand. */
  private redraw(): void {
    if (this.state.dialog !== null) return;
    this.draw(() => this.screen.rows([], this.status));
  }

  private draw(drawIt: () => Promise<void>): void {
    const box = this.state.box;
    this.drawing = this.drawing.then(() => {
      this.screen.box = box;
      return drawIt();
    });
  }

  private save(): void {
    const temporary = `${this.files.state}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.state));
    renameSync(temporary, this.files.state);
  }
}

/**
 * Run as the program only (its wrapper sets the variable): the suite imports this file for its types
 * and {@link standInFiles}. The arguments Claude Code is launched with (`--session-id <id>`) are not used.
 */
if (process.env.CODEV_CLAUDE_STAND_IN === '1') new StandIn(process.cwd(), process.env.CODEV_ARCHITECT_NAME ?? 'agent').start();
