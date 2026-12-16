/**
 * Spec 2141: a scripted stand-in for a whole Claude Code session, for a pass of the release contract
 * check (`scripts/claude-contract-check.mts --stand-in`) with no real session, before the one real run
 * that check exists for. Its purpose is the check's own code: every wait, guard and step it takes is run
 * end to end, so that a real run (each one the architect's word, and costed) never stops on the check
 * itself, as both of step 2's first two did.
 *
 * It is not Claude Code, and a pass against it proves nothing about Claude Code. It plays the turns the
 * check asks for, drawn with step 1's `ClaudeScreen` (itself drawn from recordings of Claude Code), and:
 *
 * - writes the session's record under `CLAUDE_CONFIG_DIR` (the scratch run folder's own, never the
 *   person's `~/.claude`), entry by entry as Claude Code writes it: the prompt, thinking and text sharing
 *   one `message.id`, tool calls and their results, `turn_duration`, the interrupt markers, queue
 *   operations, a task notification, compaction, a slash command's echo and output, `/clear`'s new record;
 * - runs the hooks of the `--settings` file Tower passes (its lifecycle reporter) and of the workspace's
 *   own `.claude/settings.json` (the check's hook-input log), with Claude Code's hook inputs;
 * - takes keys as Claude Code does: typed text, LF as a new line, a bracketed paste (a long one shown as
 *   its placeholder, one of several lines recorded inside `<pasted_content>`), Enter, Esc, Up (queued
 *   lines pulled back), Backspace and Ctrl+U;
 * - attaches an image whose path is pasted alone (`stand-in-images.ts`), after a time that grows with the
 *   file, and records its prompt as Claude Code does: the text with its placeholders, then the images, then
 *   the note naming their files that no page may see (Spec 2337);
 * - opens the menu commands the check opens, each a panel with a footer that Esc closes (`/config` on the
 *   second Esc, as 2.1.346's does; `/mcp` prints a line instead, as Claude Code does with no servers), and
 *   a permission dialog for a command the workspace's allow rules do not name.
 *
 * Which turn it plays is read from the prompt's words (the check's own prompts). Its replies are written
 * prose, made up here, long enough for what the check does mid-reply.
 *
 * Run by the scratch Tower's wrapper (`lib/scratch-claude-tower.mts`, `standIn`) with
 * `CODEV_CLAUDE_STAND_IN=scripted`. The input suite's stand-in (`claude-stand-in.ts`) is a different
 * program: steered by its driver's commands, it writes no record and runs no hook.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { encodeClaudeProjectDir } from '../../utils/claude-session-discovery.js';
import { ClaudeScreen, replyRows, type StatusFacts } from './conversation-screen.js';
import { RECORD_VERSION } from './conversation-record.js';
import { StandInImages, pastedImage, type AttachedImage } from './stand-in-images.js';

/** A paste longer than this shows in the box as its placeholder (as the input suite's stand-in). */
const PLACEHOLDER_OVER = 800;

/** How long a turn thinks before it writes, and how long when the prompt asks it to think first. */
const THINK_MS = 900;
const THINK_FIRST_MS = 6_000;

/** How long an image takes to attach: as measured, some tens of ms for a small one and 2.2 s for 9.7 MB. */
const imageDelayMs = (bytes: number): number => 30 + Math.round(bytes / 4_500);

/** An image is recorded with no more of its bytes than this: Claude Code makes a large one smaller first. */
const IMAGE_RECORDED_BYTES = 400_000;

/** A reply is drawn a row at a time, this far apart. */
const ROW_MS = 350;

/** How long `sh slow.sh` runs (as the check's script: it sleeps 30 s). */
const SLOW_MS = 30_000;

/** A bracketed paste's end marker. */
const PASTE_END = '\x1b[201~';

/** The model's turn after a tool result, before it writes again. */
const AFTER_TOOL_MS = 600;

/** The background command's wait before its notification. */
const BACKGROUND_MS = 3_000;

/**
 * The menus it opens, by command: the panel's rows above its footer. `/mcp` opens none (no servers). With
 * `afterEsc`, the first Esc only leaves a field: the panel stays, with that footer, and the next Esc closes
 * it (2.1.346's `/config`, which opens in its search field; Issue #2290).
 */
const MENUS: Record<string, { rows: string[]; footer: string; afterEsc?: string }> = {
  '/config': {
    rows: ['  Settings  Status   Config   Usage   Stats', '', '  ⌕ Search settings…', '', '  ❯ Auto-compact                                    off', '    Show tips                                       on'],
    footer: '  ↓ to navigate · ↑ to switch tabs · esc to go back',
    afterEsc: '  ↑/↓ to navigate · space to toggle · / to search · esc to close',
  },
  '/permissions': { rows: [' Permissions:  Allow   Ask   Deny', '', ' ❯ 1. Add a new rule…', '   2. Bash(true)', '   3. Read'], footer: ' ↑/↓ to navigate · enter to select · esc to cancel' },
  '/agents': { rows: [' Agents', '', ' ❯ Create new agent', '', '   Built-in agents', '   general-purpose'], footer: ' ↑/↓ to navigate · enter to select · esc to go back' },
  '/hooks': { rows: [' Hooks', '', ' ❯ 1. PreToolUse', '   2. PostToolUse', '   3. UserPromptSubmit'], footer: ' enter to select · esc to cancel' },
  '/resume': { rows: [' Resume a conversation', '', ' ❯ A sample session                      just now'], footer: ' ↑/↓ to navigate · enter to select · esc to cancel' },
  '/help': { rows: ['  Claude Code   General   Commands', '', '  Shortcuts'], footer: '  ←/→ to switch · esc to close' },
  '/theme': { rows: ['  Theme', '', '  ❯ 1. Auto (match terminal)', '    2. Dark mode'], footer: '  ↑/↓ to navigate · enter to select · esc to cancel' },
  '/memory': { rows: ['  Memory', '', '  ❯ 1. Project memory', '    2. User memory'], footer: '  ↑/↓ to navigate · enter to select · esc to close' },
  '/export': { rows: ['  Export conversation', '', '  ❯ 1. Copy to clipboard', '    2. Save to file'], footer: '  ↑/↓ to navigate · enter to select · esc to cancel' },
  '/tasks': { rows: ['  Background', '', '  No tasks currently running'], footer: '  enter to show · esc to close' },
  '/workflows': { rows: ['  Workflows', '', '  No workflows yet'], footer: '  esc to close' },
};

/** What the workspace's allow rules name (`Bash(cmd)` exactly, `Bash(prefix:*)` by prefix, a bare tool). */
function allowed(rules: readonly string[], tool: string, command: string): boolean {
  return rules.some(rule => {
    if (rule === tool) return true;
    const match = /^(\w+)\((.*)\)$/.exec(rule);
    if (match === null || match[1] !== tool) return false;
    return match[2].endsWith(':*') ? command.startsWith(match[2].slice(0, -2)) : command === match[2];
  });
}

type Raw = Record<string, unknown>;

interface HookCommand { command: string; async: boolean; matcher: string | undefined }

/** Prose about `topic`, about `words` words, in paragraphs. */
function prose(topic: string, words: number): string {
  const sentences = [
    `To understand ${topic}, it helps to start with the forces and materials that are involved.`,
    `Each part of the process depends on conditions that change slowly, over hours, seasons or years.`,
    `Observers have described ${topic} for centuries, long before anyone could measure what was happening.`,
    `The pattern that results is regular enough to predict, yet varied enough to surprise.`,
    `Small differences at the start can lead to large differences later, which is why no two cases look the same.`,
    `Scientists now combine careful measurement with simple models to explain what they see.`,
    `Much of what happens is invisible, and only the outcome can be seen from the outside.`,
    `In the end, ${topic} is a story of energy moving from one place to another.`,
  ];
  const paragraphs: string[] = [];
  let count = 0;
  let index = 0;
  while (count < words) {
    const paragraph: string[] = [];
    for (let i = 0; i < 6 && count < words; i += 1) {
      const sentence = sentences[index % sentences.length];
      index += 1;
      paragraph.push(sentence);
      count += sentence.split(' ').length;
    }
    paragraphs.push(paragraph.join(' '));
  }
  return paragraphs.join('\n\n');
}

/** The text of a reply's first `count` rows: words joined in a paragraph, paragraphs apart. */
function rowsText(rows: readonly string[], count: number): string {
  const paragraphs: string[][] = [[]];
  for (const row of rows.slice(0, count)) {
    const words = row.replace(/^(?:⏺ | {2})/, '');
    if (words === '') paragraphs.push([]);
    else paragraphs[paragraphs.length - 1].push(words);
  }
  return paragraphs.map(rowsOf => rowsOf.join(' ')).filter(text => text !== '').join('\n\n');
}

class Stopped extends Error {}

/** One turn under way. */
interface Turn {
  prompt: string;
  output: boolean;
  stopped: boolean;
  /** The tool running now, if any: Esc during it is an interrupt for tool use. */
  tool: { id: string } | null;
  /** Wakes a wait in the turn early, when the turn is stopped. */
  wake: (() => void) | null;
  startedAt: number;
}

class ScriptedClaude {
  private readonly cwd = process.cwd();
  private readonly claudeHome = process.env.CLAUDE_CONFIG_DIR ?? '';
  private sessionId: string;
  private record: string;
  private readonly hooks: Map<string, HookCommand[]>;
  private readonly allowRules: string[];
  private readonly screen: ClaudeScreen;

  private box = '';
  private queued: string[] = [];
  private placeholders = new Map<string, string>();
  private pasteCount = 0;
  /** Pastes in the box's text, to be recorded inside `<pasted_content>`: the placeholder or text, and the paste. */
  private pastedInBox: string[] = [];
  private readonly images = new StandInImages();
  private pasting: string | null = null;
  private pending = '';

  private turn: Turn | null = null;
  private dialog: { answer: (yes: boolean) => void } | null = null;
  private menu: string | null = null;
  /** The open menu's first Esc has come, and only left its field (`afterEsc`). */
  private menuFieldLeft = false;
  private lastUuid: string | null = null;
  private drawing: Promise<void> = Promise.resolve();
  private messageCount = 0;

  constructor(args: readonly string[]) {
    if (this.claudeHome === '') throw new Error('the scripted stand-in needs CLAUDE_CONFIG_DIR (the run folder\'s own)');
    const flag = (name: string): string | undefined => {
      const i = args.indexOf(name);
      return i === -1 ? undefined : args[i + 1];
    };
    this.sessionId = flag('--session-id') ?? randomUUID();
    this.record = this.recordPathOf(this.sessionId);
    const settings = [flag('--settings'), join(this.cwd, '.claude', 'settings.json'), join(this.cwd, '.claude', 'settings.local.json')]
      .filter((path): path is string => path !== undefined && existsSync(path))
      .map(path => JSON.parse(readFileSync(path, 'utf8')) as { hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ type?: string; command?: string; async?: boolean }> }>>; permissions?: { allow?: string[] } });
    this.hooks = new Map();
    for (const doc of settings) {
      for (const [event, groups] of Object.entries(doc.hooks ?? {})) {
        for (const group of groups) {
          for (const hook of group.hooks ?? []) {
            if (hook.type !== 'command' || typeof hook.command !== 'string') continue;
            this.hooks.set(event, [...(this.hooks.get(event) ?? []), { command: hook.command, async: hook.async === true, matcher: group.matcher }]);
          }
        }
      }
    }
    this.allowRules = settings.flatMap(doc => doc.permissions?.allow ?? []);
    this.screen = new ClaudeScreen(
      data => new Promise<void>(done => process.stdout.write(data, () => done())),
      async () => ({ cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }),
    );
  }

  /**
   * A line for the run folder's `stand-in.log` (beside the Claude home): what it ran and how each hook
   * ended, for a pass that stops. Names and codes only, never an input's text.
   */
  private note(line: string): void {
    appendFileSync(join(dirname(this.claudeHome), 'stand-in.log'), `${new Date().toISOString()} ${line}\n`);
  }

  private recordPathOf(sessionId: string): string {
    return join(this.claudeHome, 'projects', encodeClaudeProjectDir(this.cwd), `${sessionId}.jsonl`);
  }

  async start(): Promise<void> {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => this.input(chunk));
    process.stdin.on('end', () => process.exit(0));
    mkdirSync(dirname(this.record), { recursive: true });
    writeFileSync(this.record, '');
    // Spec 2245: `CODEV_MACHINE_MANAGER` too, so a run as the Machine Manager shows its reports named it.
    const identity = ['CODEV_ARCHITECT_WORKSPACE', 'CODEV_ARCHITECT_NAME', 'CODEV_MACHINE_MANAGER', 'CODEV_TOWER_PORT', 'CODEV_AGENT_FARM_DIR'].map(name => `${name}=${process.env[name] === undefined ? 'unset' : 'set'}`);
    this.note(`start: hooks for ${[...this.hooks.keys()].join(', ') || 'no event'}; ${identity.join(' ')}`);
    // Bracketed paste, asked of its terminal as Claude Code asks it: a paste in the terminal view (an
    // image's path, Issue #2395) then arrives marked, and is taken as a paste.
    process.stdout.write('\x1b[?2004h');
    this.draw(() => this.screen.rows(this.header(), null));
    await this.hook('SessionStart', { source: 'startup' });
  }

  private header(): string[] {
    return [` Claude Code (scripted stand-in) v${RECORD_VERSION}`, ' Haiku · the contract check\'s pass', ''];
  }

  // ------------------------------------------------------------ the record and hooks

  private write(entry: Raw): Raw {
    const line: Raw = entry.type === 'queue-operation'
      ? { ...entry, timestamp: new Date().toISOString(), sessionId: this.sessionId }
      : {
        parentUuid: this.lastUuid,
        isSidechain: false,
        userType: 'external',
        cwd: this.cwd,
        sessionId: this.sessionId,
        version: RECORD_VERSION,
        gitBranch: 'main',
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
        ...entry,
      };
    if (typeof line.uuid === 'string') this.lastUuid = line.uuid;
    appendFileSync(this.record, `${JSON.stringify(line)}\n`);
    return line;
  }

  private user(content: unknown, extra: Raw = {}): void {
    this.write({ type: 'user', message: { role: 'user', content }, permissionMode: 'default', ...extra });
  }

  /** The person's prompt: its text, and the images its placeholders stand for with the note of their files. */
  private prompt(text: string): void {
    const images = this.images.in(text);
    if (images.length === 0) {
      this.user(text);
      return;
    }
    this.user([
      { type: 'text', text },
      ...images.map(({ mediaType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data: data.subarray(0, IMAGE_RECORDED_BYTES).toString('base64') } })),
    ]);
    this.user(images.map(({ path }) => ({ type: 'text', text: `[Image: source: ${path}]` })), { isMeta: true });
  }

  private assistant(id: string, block: Raw, extra: Raw = {}): void {
    this.write({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'claude-haiku-stand-in', content: [block] }, ...extra });
  }

  private system(subtype: string, extra: Raw): void {
    this.write({ type: 'system', subtype, level: 'info', ...extra });
  }

  /** `async` hooks still running: a turn's Stop waits for them, so Tower hears its reports in order. */
  private readonly hooksRunning = new Set<Promise<void>>();

  /**
   * Run `event`'s hooks with Claude Code's input; waits for those that are not `async`. Stop first waits
   * for the turn's `async` hooks still running: Claude Code's own come seconds apart (a model call between
   * a tool's PostToolUse and the turn's end), and a report that reached Tower after Stop's would set the
   * ended turn working again.
   */
  private async hook(event: string, fields: Raw = {}): Promise<void> {
    if (event === 'Stop') await Promise.all([...this.hooksRunning]);
    const input = JSON.stringify({ session_id: this.sessionId, transcript_path: this.record, cwd: this.cwd, permission_mode: 'default', hook_event_name: event, ...fields });
    const tool = typeof fields.tool_name === 'string' ? fields.tool_name : '';
    const runs = (this.hooks.get(event) ?? [])
      .filter(hook => hook.matcher === undefined || hook.matcher === '' || hook.matcher === '*' || new RegExp(`^(?:${hook.matcher})$`).test(tool))
      .map(hook => {
        const done = new Promise<void>(resolve => {
          const child = spawn('/bin/sh', ['-c', hook.command], { cwd: this.cwd, env: process.env, stdio: ['pipe', 'ignore', 'ignore'] });
          child.on('error', () => {
            this.note(`hook ${event}: did not start`);
            resolve();
          });
          child.on('close', code => {
            this.note(`hook ${event}: exit ${String(code)}`);
            resolve();
          });
          child.stdin.on('error', () => undefined);
          child.stdin.end(input);
        });
        const bounded = Promise.race([done, new Promise<void>(resolve => setTimeout(resolve, 10_000))]);
        if (!hook.async) return bounded;
        this.hooksRunning.add(bounded);
        void bounded.then(() => this.hooksRunning.delete(bounded));
        return Promise.resolve();
      });
    await Promise.all(runs);
  }

  // ------------------------------------------------------------ keys

  private input(chunk: string): void {
    let data = this.pending + chunk;
    this.pending = '';
    const before = this.box;
    while (data.length > 0) {
      if (this.pasting !== null) {
        const end = data.indexOf(PASTE_END);
        if (end === -1) {
          // The end marker can come split across two reads: a tail that may start it waits for the next.
          let keep = Math.min(PASTE_END.length - 1, data.length);
          while (keep > 0 && !PASTE_END.startsWith(data.slice(data.length - keep))) keep -= 1;
          this.pasting += data.slice(0, data.length - keep);
          this.pending = data.slice(data.length - keep);
          data = '';
          break;
        }
        this.pasted(this.pasting + data.slice(0, end));
        this.pasting = null;
        data = data.slice(end + PASTE_END.length);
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
          this.pending = data;
          break;
        }
        if (sequence[0] === '\x1b[A') this.up();
        data = data.slice(sequence[0].length);
        continue;
      }
      data = data.slice(1);
      switch (char) {
        case '\r':
          this.enter();
          break;
        case '\n':
          if (this.dialog === null && this.menu === null) this.box += '\n';
          break;
        case '\x7f':
        case '\x08':
          this.box = this.box.slice(0, -1);
          break;
        case '\x15': {
          const rows = this.box.split('\n');
          const cleared = rows[rows.length - 1];
          rows[rows.length - 1] = '';
          this.box = rows.join('\n');
          for (const placeholder of [...this.placeholders.keys()]) if (cleared.includes(placeholder)) this.placeholders.delete(placeholder);
          this.pastedInBox = this.pastedInBox.filter(paste => this.box.includes(paste));
          break;
        }
        case '\x03':
          // One Ctrl+C leaves an ask's dialog up (recorded on Claude Code 2.1.347, Issue #2300).
          if (this.turn !== null && this.dialog === null) this.escape();
          break;
        default:
          if (char >= ' ' && this.dialog === null && this.menu === null) this.box += char;
      }
    }
    if (this.box !== before) this.redraw();
  }

  private pasted(received: string): void {
    // A terminal pastes each new line as CR: Claude Code takes it as a new line.
    const text = received.replace(/\r\n?/g, '\n');
    this.note(`paste: ${text.length} characters, ${text.split('\n').length} lines`);
    if (this.dialog !== null || this.menu !== null) return;
    const image = pastedImage(text);
    if (image !== null) {
      this.box += text;
      setTimeout(() => this.attached(image), imageDelayMs(image.data.length));
      return;
    }
    let shown = text;
    if (text.length > PLACEHOLDER_OVER) {
      this.pasteCount += 1;
      shown = `[Pasted text #${this.pasteCount} +${text.split('\n').length} lines]`;
      this.placeholders.set(shown, text);
    }
    if (text.includes('\n')) this.pastedInBox.push(shown);
    this.box += shown;
  }

  /** The image is read: its placeholder takes its path's place, if the box still holds it. */
  private attached(image: AttachedImage): void {
    const box = this.images.attach(image, this.box);
    if (box === null) return;
    this.box = box;
    this.redraw();
  }

  /**
   * The box's text as recorded: a long paste's placeholder made whole, a paste of several lines inside its
   * tags. An image's placeholder is recorded as it is.
   */
  private boxText(): string {
    let text = this.box;
    for (const [index, shown] of this.pastedInBox.entries()) {
      const paste = this.placeholders.get(shown) ?? shown;
      text = text.split(shown).join(`<pasted_content id="${index + 1}">\n${paste}\n</pasted_content id="${index + 1}">`);
    }
    for (const [placeholder, paste] of this.placeholders) text = text.split(placeholder).join(paste);
    return text;
  }

  private takeBox(): string {
    const text = this.boxText();
    this.box = '';
    this.placeholders.clear();
    this.pastedInBox = [];
    return text;
  }

  private enter(): void {
    if (this.dialog !== null) {
      const { answer } = this.dialog;
      this.dialog = null;
      answer(true);
      return;
    }
    if (this.menu !== null || this.box.trim() === '') return;
    if (this.turn !== null) {
      const text = this.takeBox();
      this.write({ type: 'queue-operation', operation: 'enqueue', content: text });
      this.queued.push(text);
      this.redraw();
      return;
    }
    const text = this.takeBox();
    this.redraw();
    void this.run(text);
  }

  private up(): void {
    if (this.turn === null || this.queued.length === 0 || this.box !== '') return;
    this.write({ type: 'queue-operation', operation: 'popAll' });
    this.box = this.queued.join('\n');
    this.queued = [];
    this.redraw();
  }

  private escape(): void {
    if (this.dialog !== null) {
      const { answer } = this.dialog;
      this.dialog = null;
      answer(false);
      return;
    }
    if (this.menu !== null) {
      const menu = this.menu;
      const { afterEsc } = MENUS[menu];
      if (afterEsc !== undefined && !this.menuFieldLeft) {
        this.menuFieldLeft = true;
        void this.draw(() => this.drawMenu(menu, afterEsc));
        return;
      }
      this.menu = null;
      this.system('local_command', { content: `<local-command-stdout>${menu.slice(1)} dialog dismissed</local-command-stdout>` });
      this.redraw();
      return;
    }
    const turn = this.turn;
    if (turn === null || turn.stopped) return;
    turn.stopped = true;
    turn.wake?.();
  }

  // ------------------------------------------------------------ the screen

  private status: StatusFacts | null = null;

  private draw(drawIt: () => Promise<void>): Promise<void> {
    const box = this.box;
    const queued = [...this.queued];
    this.drawing = this.drawing.then(() => {
      this.screen.box = box;
      this.screen.queued = queued;
      return drawIt();
    });
    return this.drawing;
  }

  private redraw(): void {
    if (this.dialog !== null || this.menu !== null) return;
    void this.draw(() => this.screen.rows([], this.status));
  }

  // ------------------------------------------------------------ turns

  /** Wait `ms`, or less if the turn is stopped meanwhile; throws `Stopped` once it is. */
  private async wait(turn: Turn, ms: number): Promise<void> {
    if (turn.stopped) throw new Stopped();
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms);
      turn.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    turn.wake = null;
    if (turn.stopped) throw new Stopped();
  }

  private async run(text: string, options: { notification?: boolean } = {}): Promise<void> {
    const slash = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (slash !== null && !options.notification) {
      await this.slashCommand(`/${slash[1]}`, slash[2] ?? '');
      return;
    }
    const turn: Turn = { prompt: text, output: false, stopped: false, tool: null, wake: null, startedAt: Date.now() };
    this.turn = turn;
    if (options.notification) {
      this.user(text, { origin: { kind: 'task-notification' } });
    } else {
      this.prompt(text);
      if (this.messageCount === 0) {
        this.user([{ type: 'text', text: '<system-reminder>\nAs you answer the user\'s questions, you can use the context of the project you are working in.\n</system-reminder>' }], { isMeta: true });
      }
      await this.hook('UserPromptSubmit', { prompt: text });
    }
    this.status = { thinking: true };
    await this.draw(() => this.screen.beginTurn(text.split('\n')[0], { thinking: true }));
    try {
      await this.play(turn);
      this.system('turn_duration', { durationMs: Date.now() - turn.startedAt });
      this.finish();
      await this.hook('Stop', { stop_hook_active: false, background_tasks: this.background.length > 0 ? this.background : [] });
    } catch (err) {
      if (!(err instanceof Stopped)) throw err;
      this.interrupted(turn);
    }
    const [next, ...rest] = this.queued;
    if (next !== undefined) {
      this.queued = rest;
      this.write({ type: 'queue-operation', operation: 'dequeue' });
      await this.run(next);
    }
  }

  /** The turn is over: the idle screen. */
  private finish(): void {
    this.turn = null;
    this.status = null;
    this.redraw();
  }

  /** Esc stopped the turn: Claude Code's marks, on the screen and in the record. */
  private interrupted(turn: Turn): void {
    this.turn = null;
    this.status = null;
    if (turn.tool !== null) {
      this.user([{ type: 'tool_result', tool_use_id: turn.tool.id, is_error: true, content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] }]);
      this.user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]);
      void this.draw(() => this.screen.rows(['  ⎿  Interrupted · What should Claude do instead?', ''], null));
    } else if (turn.output) {
      this.user([{ type: 'text', text: '[Request interrupted by user]' }]);
      void this.draw(() => this.screen.interrupted());
    } else {
      // Before any output: the prompt handed back into the box (R7.3).
      this.user([{ type: 'text', text: '[Request interrupted by user]' }]);
      if (this.box === '') this.box = turn.prompt;
      this.redraw();
    }
  }

  private background: Array<{ id: string; command: string }> = [];

  /** The turn `turn.prompt` asks for. */
  private async play(turn: Turn): Promise<void> {
    const prompt = turn.prompt;
    const message = `msg_standin_${(this.messageCount += 1)}`;
    const thinkMs = /think it through carefully first/i.test(prompt) ? THINK_FIRST_MS : THINK_MS;
    const thinkingFrom = Date.now();
    for (let waited = 0; waited < thinkMs; waited += 500) {
      await this.wait(turn, Math.min(500, thinkMs - waited));
      this.status = { thinking: true, tokens: Math.round((Date.now() - thinkingFrom) / 20) };
      await this.draw(() => this.screen.status(this.status));
    }
    this.assistant(message, { type: 'thinking', thinking: 'Working out what the prompt asks for.', signature: 'c3RhbmQtaW4=' }, { thinkingDurationMs: Date.now() - thinkingFrom });

    const bash = /Use the Bash tool(?<background> with run_in_background set to true)? to run the command `(?<command>[^`]+)`/.exec(prompt);
    const read = /Use the Read tool to read the file (?<path>\S+?)\.?\s/.exec(prompt);
    const task = /Use the Task tool/.exec(prompt);
    if (bash !== null) {
      const command = bash.groups!.command;
      const inBackground = bash.groups!.background !== undefined;
      const result = await this.tool(turn, message, 'Bash', { command, description: 'Run the command asked for', ...(inBackground ? { run_in_background: true } : {}) }, command, async () => {
        if (inBackground) {
          const id = `b${randomUUID().slice(0, 6)}`;
          this.background.push({ id, command });
          setTimeout(() => void this.notify(id, command), BACKGROUND_MS);
          return { content: `Command running in background with ID: ${id}`, shown: `Running in the background (${id})` };
        }
        if (command === 'sh slow.sh') {
          await this.wait(turn, SLOW_MS);
          return { content: 'waited', shown: 'waited' };
        }
        if (command.startsWith('ls no-such-directory')) return { content: `ls: ${command.slice(3)}: No such file or directory`, isError: true, shown: 'Error: Exit code 1' };
        if (command === 'touch evidence-file.txt') writeFileSync(join(this.cwd, 'evidence-file.txt'), '');
        return { content: '', shown: '(No output)' };
      });
      await this.say(turn, inBackground ? 'started' : result.isError ? 'The command failed: that directory does not exist.' : 'The command ran.');
      return;
    }
    if (read !== null) {
      const path = join(this.cwd, read.groups!.path);
      await this.tool(turn, message, 'Read', { file_path: path }, read.groups!.path, async () => ({
        content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: readFileSync(path).toString('base64') } }],
        shown: 'Read image (1KB)',
      }));
      await this.say(turn, 'The file is a tiny image of a single colour.');
      return;
    }
    if (task !== null) {
      await this.tool(turn, message, 'Task', { description: 'Reply ready', prompt: 'Reply with only the word ready. Do not use any tools.', subagent_type: 'general-purpose' }, 'Reply ready', async () => {
        await this.wait(turn, 1_500);
        return { content: [{ type: 'text', text: 'ready' }], shown: 'Done (0 tool uses · 1.1k tokens · 1.5s)' };
      });
      await this.say(turn, 'The sub-agent replied that it is ready.');
      return;
    }
    const prose_ = /write about ([\d,]+) words .*?about (.+?)\./i.exec(prompt);
    if (prose_ !== null) {
      await this.say(turn, prose(prose_[2], Number(prose_[1].replace(/,/g, ''))), message);
      return;
    }
    const word = /reply with only the word (\w+)/i.exec(prompt);
    const images = this.images.in(prompt);
    // It sees no picture: what it can say of the images is which files came with the prompt, by their sizes.
    const seen = images.length === 0 ? 'Noted.' : `Images with this prompt, by size: ${images.map(({ data }) => `${data.length} bytes`).join(', ')}.`;
    await this.say(turn, word !== null ? word[1] : seen, message);
  }

  /**
   * A tool call: its row on the screen, a permission dialog when the workspace does not allow it, its run,
   * and its result in the record.
   */
  private async tool(
    turn: Turn,
    message: string,
    name: string,
    input: Raw,
    label: string,
    run: () => Promise<{ content: unknown; isError?: boolean; shown: string }>,
  ): Promise<{ isError?: boolean }> {
    const id = `toolu_standin_${randomUUID().slice(0, 8)}`;
    this.assistant(message, { type: 'tool_use', id, name, input });
    turn.output = true;
    this.status = { thinking: false, tokens: 40 };
    await this.draw(() => this.screen.rows([`⏺ ${name}(${label})`], this.status));
    const command = String(input.command ?? '');
    if (name === 'Bash' && !allowed(this.allowRules, 'Bash', command)) {
      const yes = await this.ask(turn, name, input, command);
      if (!yes) {
        // Declined (Esc): an interrupt for tool use, as Claude Code records it.
        turn.tool = { id };
        throw new Stopped();
      }
    }
    turn.tool = { id };
    const result = await run();
    turn.tool = null;
    this.user([{ type: 'tool_result', tool_use_id: id, content: result.content, ...(result.isError ? { is_error: true } : {}) }]);
    await this.hook('PostToolUse', { tool_name: name, tool_input: input, tool_response: {} });
    await this.draw(() => this.screen.rows([`  ⎿  ${result.shown}`, ''], this.status));
    await this.wait(turn, AFTER_TOOL_MS);
    return { isError: result.isError };
  }

  /** The permission dialog for a command: Enter is Yes, Esc is No. */
  private async ask(turn: Turn, name: string, input: Raw, command: string): Promise<boolean> {
    const cols = process.stdout.columns || 80;
    const answered = new Promise<boolean>(resolve => {
      this.dialog = { answer: resolve };
    });
    await this.draw(() => this.screen.dialog([
      '─'.repeat(cols),
      ` ${name} command`,
      '',
      `   ${command}`,
      '   Run the command asked for',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No, and tell Claude what to do differently (esc)',
      '',
      ' Esc to cancel · Tab to amend',
    ]));
    await this.hook('PermissionRequest', { tool_name: name, tool_input: input });
    await this.hook('Notification', { notification_type: 'permission_prompt', message: `Claude needs your permission to use ${name}` });
    const yes = await answered;
    if (turn.stopped) return false;
    this.redraw();
    return yes;
  }

  /** A reply's text: thinking's status gone, its rows drawn a few at a time, then recorded whole. */
  private async say(turn: Turn, text: string, message = `msg_standin_${(this.messageCount += 1)}`): Promise<void> {
    const id = `${message}-text`;
    const rows = replyRows(text, process.stdout.columns || 80);
    turn.output = true;
    for (let count = Math.min(2, rows.length); ; count = Math.min(rows.length, count + 1)) {
      this.status = { thinking: false, tokens: count * 12 };
      const shown = rowsText(rows, count);
      await this.draw(() => this.screen.reply(id, shown, this.status!));
      if (count === rows.length) break;
      await this.wait(turn, ROW_MS).catch(err => {
        // Stopped mid-reply: Claude Code records what it had written.
        this.assistant(message, { type: 'text', text: shown });
        throw err;
      });
    }
    this.assistant(message, { type: 'text', text });
  }

  /** A background command's notification: a turn of its own, with no prompt typed. */
  private async notify(id: string, command: string): Promise<void> {
    while (this.turn !== null || this.dialog !== null || this.menu !== null) await new Promise(resolve => setTimeout(resolve, 200));
    this.background = this.background.filter(entry => entry.id !== id);
    const text = `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Background command "${command}" completed (exit code 0)</summary>\n</task-notification>`;
    await this.run(text, { notification: true });
  }

  // ------------------------------------------------------------ slash commands

  private async slashCommand(command: string, args: string): Promise<void> {
    const echo = `❯ ${command}${args === '' ? '' : ` ${args}`}`;
    if (command === '/clear') {
      await this.clear(echo);
      return;
    }
    this.user(this.commandEcho(command, args));
    if (command === '/compact') {
      this.status = { thinking: false };
      await this.draw(() => this.screen.rows([echo, ''], { thinking: false }));
      await new Promise(resolve => setTimeout(resolve, 2_500));
      this.system('compact_boundary', { content: 'Conversation compacted', compactMetadata: { trigger: 'manual', preTokens: 4_000 } });
      this.user('This session is being continued from a previous conversation that ran out of context. The conversation is summarized below:\nA scripted session for the contract check.', { isCompactSummary: true, isVisibleInTranscriptOnly: true });
      this.system('local_command', { content: '<local-command-stdout>Compacted </local-command-stdout>' });
      this.status = null;
      await this.draw(() => this.screen.rows(['⎿  Compacted (ctrl+o to see full summary)', ''], null));
      await this.hook('SessionStart', { source: 'compact' });
      return;
    }
    const menu = MENUS[command];
    if (menu === undefined) {
      this.system('local_command', { content: `<local-command-stdout>${command === '/mcp' ? 'No MCP servers configured.' : `Unknown command: ${command}`}</local-command-stdout>` });
      await this.draw(() => this.screen.rows([echo, `  ⎿  ${command === '/mcp' ? 'No MCP servers configured.' : `Unknown command: ${command}`}`, ''], null));
      return;
    }
    this.menu = command;
    this.menuFieldLeft = false;
    await this.draw(() => this.screen.rows([echo, ''], null));
    await this.draw(() => this.drawMenu(command, menu.footer));
  }

  private drawMenu(command: string, footer: string): Promise<void> {
    return this.screen.dialog(['─'.repeat(process.stdout.columns || 80), ...MENUS[command].rows, '', footer]);
  }

  /** A slash command's echo, as Claude Code records it. */
  private commandEcho(command: string, args: string): string {
    return `<command-name>${command}</command-name>\n            <command-message>${command.slice(1)}</command-message>\n            <command-args>${args}</command-args>`;
  }

  /** `/clear`: a new session and a new record, its first entries the command's echo and output. */
  private async clear(echo: string): Promise<void> {
    this.sessionId = randomUUID();
    this.record = this.recordPathOf(this.sessionId);
    this.lastUuid = null;
    this.messageCount = 0;
    writeFileSync(this.record, '');
    this.user('<local-command-caveat>Caveat: The messages below were generated by the user while running local commands. DO NOT respond to these messages or otherwise consider them in your response unless the user explicitly asks you to.</local-command-caveat>', { isMeta: true });
    this.user(this.commandEcho('/clear', ''));
    this.system('local_command', { content: '<local-command-stdout></local-command-stdout>' });
    await this.draw(async () => {
      await this.screen.redrawLosingReply(null);
      await this.screen.rows([...this.header(), echo, ''], null);
    });
    await this.hook('SessionStart', { source: 'clear' });
  }
}

/** Run as the program only, by the scratch Tower's wrapper. */
if (process.env.CODEV_CLAUDE_STAND_IN === 'scripted') {
  const standIn = new ScriptedClaude(process.argv.slice(2));
  standIn.start().catch((err: unknown) => {
    process.stderr.write(`scripted stand-in: ${(err as Error).stack ?? String(err)}\n`);
    process.exit(1);
  });
}
