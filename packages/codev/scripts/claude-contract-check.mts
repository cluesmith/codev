/**
 * Spec 2136, R11.3: the release contract check for the conversation view's step 1. Run by a maintainer
 * against the current Claude Code before every Codev release (the release protocol's pre-release step);
 * its report is kept with the release's evidence.
 *
 * A scripted session of a handful of `haiku` turns on a scratch Tower (`lib/scratch-claude-tower.mts`:
 * its own HOME, state, sockets and port, never 4100; the person's own Claude Code and sign-in; the model
 * fixed by `--model` on the command line, never `/model`; `~/.claude/settings.json`'s `model` key
 * checked unchanged; nothing under `~/.claude` edited by the script). It asserts every item of R11.1 that
 * step 1 relies on, from the session's own record (read, never written), the inputs Claude Code gives
 * its hooks (`transcript_path`), the screen as Tower's terminal socket draws it, and Tower's conversation
 * stream (which applies the allowlist and the runtime fit check, so a `misfit` there fails the run):
 *
 * - the record's location, and that `transcript_path` names it;
 * - the entry types, fields and subtypes of R4: `message.id` across entries, `origin.kind` for a typed
 *   prompt and for a delivered message, `thinkingDurationMs`; a queue entry's `timestamp` and no `uuid`;
 * - the conventions in user text: a local slash command's tags, `<pasted_content>` around a delivered
 *   message, `<task-notification>` with `<summary>`, the two interrupt markers;
 * - `queue-operation` enqueue, popAll, and a queued line taken (dequeue, or remove with its
 *   `queued_command` attachment);
 * - a `tool_result` carrying `content` for a command with no output, a tool call that errors, one
 *   interrupted with Esc, and an image-only result (the architect's ruling of 2026-12-09 07:26 UTC keeps
 *   a result without `content` a misfit; if any of these has none, the run says STOP: the rule must
 *   change before step 1 ships against that version);
 * - a sub-agent's call and its result; compaction's boundary and summary;
 * - the screen facts of `live/contract.ts`: the bullet and the two-space indent, a tool's label, the
 *   status line with `thinking` and with tokens, the composer's rules, and the reply drawn on the
 *   normal screen below the turn's mark (Tower's own live card shows its text, and the recorded reply
 *   replaces it).
 * - `<system-reminder>` (R4.4): Claude Code still writes the tag, and in the texts Tower passes (a user
 *   entry's, a tool result's): at least one of them holds a reminder, so the check has a sample (a tag
 *   renamed only there would leave none, and Tower's stripping, which matches the exact tags, would
 *   strip nothing); in every one the tags balance as Tower's rule needs; and no reminder's words reach
 *   the stream.
 * Which entry types carry `permissionMode` is reported, not asserted (step 3 relies on it).
 *
 * Spec 2141 (step 2, typing and Stop), after `/clear`, on the new record: R11.1's input and interrupt
 * facts, sent through the page's own frames on the terminal's socket (`line-hello`, `line`, `key`), so
 * Tower decides each from its settled reading of the real screen, as for the page:
 * - `line-hello` answered `input-ready`; Claude Code shows the cursor when a frame is whole;
 * - a line taken at idle, short; of several lines; ending in `@path`; and over `LINE_TYPED_MAX_BYTES`,
 *   each recorded as detail 11's framing says (typed text, with every new line; whole, with the picker
 *   closed; inside `<pasted_content>`): SC2.27;
 * - a line taken mid-turn: an `enqueue` with its text, then taken;
 * - the working screen: "esc to interrupt" while a turn runs and not at idle, where a Stop is refused
 *   `not-working`;
 * - Stop during text: written; the interrupt row (`INTERRUPTED_ROW`) and the plain interrupt marker;
 *   the served state idle within 2 s (R7.5);
 * - Stop before output: written; the hand-back (`composerBusy`, `handedBack`); a line onto it refused
 *   `composer-busy`; Press Enter on it written and the line taken;
 * - a paste's placeholder in the box (`PASTE_PLACEHOLDER`); Press Enter on it refused `not-the-line`;
 *   Clear it written and the box empty;
 * - a slash command with arguments sent from the page (`/compact` with instructions): Claude Code's
 *   command menu is open while it is typed, and the box guards only bare menu commands, so it must be
 *   taken as that command with its arguments;
 * - last, after the evidence too (a settings panel is the screen most likely to stop a run):
 *   the ones of `CLAUDE_MENU_COMMANDS` that are safe to open (`MENUS_OPENED`; never `/model`, `/login`
 *   or `/logout`) open a menu, typed at the terminal as a person would, and Esc closes it: one Esc, or
 *   for `/config` a second where the first only left a field and the footer then says the next one
 *   closes (`lib/panel-close.mts`). With each one open, the delivery gate reads no input box: not typed
 *   text, though the command is echoed above the panel, and not an empty box (Issue #2310).
 *
 * It prints pass or fail per item with Claude Code's version, writes `contract-report.md` and
 * `contract-report.json` to the run folder (counts, kinds and timings only: never a record's text, a
 * path or an account fact), and on a full pass adds the version to
 * `src/agent-farm/servers/conversation/claude-contract-versions.ts`.
 *
 * `--evidence` adds the review's measurements on the same session: a permission waiting and a queued
 * line as the stream serves them (SC1.15), the live card's latency on a long reply (SC1.14), and
 * `/clear` followed within 2 s (SC1.9); and Spec 2141's through the page, in a headless Chromium on the
 * scratch Tower's dashboard: a line queued mid-turn shown Sent, Queued, then as the prompt (SC2.7), Stop
 * after output and before it with the hand-back, a line refused onto it and Clear it (SC2.8), and the
 * page's state leaving working (SC2.9). With `--model opus` as well, one long reply on a second scratch
 * Tower running that model (SC1.27): the time from the terminal first painting it to the record holding
 * it, and what the stream carried meanwhile.
 *
 * Usage (from packages/codev, after `pnpm build`: the check runs the build, and without one, or with one
 * older than the checkout, it stops with a line saying so):
 *   pnpm claude-contract-check [--port 14339] [--evidence] [--model opus] [--stand-in]
 *
 * `--stand-in` runs the whole check against the scripted stand-in (`claude-stand-in-scripted.ts`) in
 * place of Claude Code: no session, no sign-in, nothing read or written under the person's `~/.claude`
 * (the stand-in's Claude home is the run folder's). It exercises the check's own code before a real run;
 * its report says it was a stand-in, and it never adds a version to the versions file.
 *
 * The run folder (`/tmp/c2136-<port>`) is kept: it holds the report, Tower's log, the live card's trace
 * (`live-trace.json`) and the hook inputs (`hook-inputs.jsonl`). Remove it afterwards.
 * Claude Code's own record of the scratch session stays under `~/.claude/projects/`, as from any session.
 */

import { execFileSync } from 'node:child_process';
import { crc32, deflateSync } from 'node:zlib';
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MENU_FOOTER, secondEscCloses } from './lib/panel-close.mts';
import { requireBuild } from './lib/require-build.mts';
import {
  TOWER_ENTRY,
  checkModelKeyUnchanged,
  readModelKey,
  startScratchClaudeTower,
  type ScratchClaudeTower,
} from './lib/scratch-claude-tower.mts';

const HERE = dirname(fileURLToPath(import.meta.url));

// First, the build the check runs: the reader's rules, the screen's, and the Tower it starts. A fresh
// checkout has none, and an edited one has an old one: either is said plainly here, before anything
// below loads it (`require-build.mts`).
// Nothing that reaches `dist/` may be imported statically above this line, `lib/claude-session.mts`
// included.
requireBuild('claude-contract-check', resolve(HERE, '../dist'), [
  TOWER_ENTRY,
  'agent-farm/utils/claude-session-discovery.js',
  'agent-farm/servers/conversation/live/contract.js',
  'agent-farm/servers/conversation/live/mark.js',
  'agent-farm/servers/conversation/live/normalize.js',
  'agent-farm/servers/conversation/allowlist.js',
  'agent-farm/servers/render-gate.js',
  'agent-farm/servers/gate-profiles.js',
]);
const { encodeClaudeProjectDir } = await import('../dist/agent-farm/utils/claude-session-discovery.js');
const {
  COMPOSER_RULE,
  REPLY_INDENT,
  STATUS_LINE,
  STATUS_THINKING,
  STATUS_TOKENS,
  TOOL_LABEL,
  isReplyBullet,
} = await import('../dist/agent-farm/servers/conversation/live/contract.js');
const { mirrorBold } = await import('../dist/agent-farm/servers/conversation/live/mark.js');
const { normalizeForSwap } = await import('../dist/agent-farm/servers/conversation/live/normalize.js');
const { stripReminders } = await import('../dist/agent-farm/servers/conversation/allowlist.js');
const { INTERRUPTED_ROW } = await import('../dist/agent-farm/servers/conversation/live/contract.js');
const { CLAUDE_MENU_COMMANDS, LINE_TYPED_MAX_BYTES, PASTE_PLACEHOLDER } = await import('@cluesmith/codev-types');
const {
  ClaudeSession,
  Stopped,
  composerEmpty,
  composerHolds,
  composerHoldsText,
  gateDetail,
  idle,
  joined,
  permissionDialog,
  sleep,
  startUp,
  waitForArchitect,
  working,
} = await import('./lib/claude-session.mts');
type ClaudeSession = InstanceType<typeof ClaudeSession>;

const VERSIONS_FILE = resolve(HERE, '../src/agent-farm/servers/conversation/claude-contract-versions.ts');

// ---------------------------------------------------------------- arguments

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const PORT = Number(arg('port', '14339'));
const EVIDENCE = process.argv.includes('--evidence');
const LARGE_MODEL = process.argv.includes('--model') ? arg('model', '') : '';
if (LARGE_MODEL !== '' && !EVIDENCE) throw new Error('--model is for the evidence runs: give --evidence too');
const STAND_IN = process.argv.includes('--stand-in');
if (STAND_IN && LARGE_MODEL !== '') throw new Error('--model runs a real Claude Code: not with --stand-in');
/** The scripted stand-in the `--stand-in` pass runs in place of Claude Code. */
const STAND_IN_PROGRAM = resolve(HERE, '../src/agent-farm/__tests__/e2e/claude-stand-in-scripted.ts');
const MODEL = 'haiku';

const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);

// ---------------------------------------------------------------- the report

type Outcome = 'pass' | 'fail' | 'info';
interface Item { id: string; what: string; outcome: Outcome; detail: string }
const items: Item[] = [];

function item(id: string, what: string, pass: boolean, detail: string): void {
  items.push({ id, what, outcome: pass ? 'pass' : 'fail', detail });
  log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
}

function info(id: string, what: string, detail: string): void {
  items.push({ id, what, outcome: 'info', detail });
  log(`INFO ${id}: ${detail}`);
}

/**
 * An error as the report may hold it (the report is kept with a release's evidence: never a path or an
 * account fact). A `Stopped` is the run's own words, path-free by construction: its first line. Any
 * other error (a system error's message names files under the person's home) by its kind and code
 * only; its message is in the run's output.
 */
function reportable(err: unknown): string {
  if (err instanceof Stopped) return err.message.split('\n')[0];
  const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
  const kind = typeof name === 'string' && /^[A-Za-z]+$/.test(name) ? name : 'Error';
  return `${kind}${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` ${code}` : ''} (its message is in the run's output)`;
}

interface Evidence { id: string; what: string; detail: string }
const evidence: Evidence[] = [];
function measured(id: string, what: string, detail: string): void {
  evidence.push({ id, what, detail });
  log(`EVIDENCE ${id}: ${detail}`);
}

// ---------------------------------------------------------------- the scratch workspace

/** A 2×2 PNG, written by hand: the image the Read tool returns as an image-only result. */
function tinyPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // truecolour
  const row = Buffer.from([0, 30, 120, 200, 30, 120, 200]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat([row, row]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The commands the turns ask for, allowed in the scratch workspace's own settings, so no dialog comes. */
const ALLOWED = ['Bash(true)', 'Bash(ls:*)', 'Bash(sh:*)', 'Bash(sleep:*)', 'Bash(echo:*)', 'Read', 'Task', 'Agent'];

/** A command that runs long enough to be interrupted (Claude Code 2.1.340 refuses a standalone `sleep`). */
const SLOW_SCRIPT = '#!/bin/sh\n# Waits, so that the contract check can interrupt a running command.\nsleep 30\necho waited\n';

function projectSettings(hookInputs: string): Record<string, unknown> {
  const append = `cat >> ${hookInputs}; echo >> ${hookInputs}`;
  return {
    permissions: { allow: ALLOWED },
    // Claude Code's input to its hooks, kept in the run folder, for `transcript_path` (R11.1).
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: append }] }] },
  };
}

// ---------------------------------------------------------------- turns

/** The first turn's prompt: a typed prompt, and a command with no output. */
const NO_OUTPUT_PROMPT = 'Use the Bash tool to run the command `true` (exactly that, nothing else), then reply with one short sentence.';

interface TurnOptions {
  /** Called on every settled screen while the turn runs; may send keys. */
  during?(rows: string[], session: ClaudeSession): Promise<void> | void;
  /**
   * When the turn is over: Tower's served state back to idle (the default), or the idle screen alone
   * (after an interrupt the served state can stay working for a minute, #2128).
   */
  doneWhen?: 'state' | 'screen';
  /** Also wait for this, after the turn looks over. */
  until?(): boolean;
  /**
   * The command this turn asks Claude Code to run: a permission dialog showing it is answered Yes (the
   * workspace's allow rules should keep it from asking; a dialog naming anything else stops the run).
   */
  command?: string;
  maxMs?: number;
}

interface ScreenFacts { bullet: number; indent: number; toolLabel: number; toolBold: number; status: number; thinking: number; tokens: number; rules: number }
const facts: ScreenFacts = { bullet: 0, indent: 0, toolLabel: 0, toolBold: 0, status: 0, thinking: 0, tokens: 0, rules: 0 };

function noteScreen(rows: string[], session: ClaudeSession): void {
  const { term, cols, rows: height } = session.screen;
  const top = term.buffer.active.viewportY;
  const boldAt = mirrorBold({ term, cols, rows: height });
  rows.forEach((row, i) => {
    if (isReplyBullet(row)) {
      facts.bullet += 1;
      if (/^ {2}\S/.test(rows[i + 1] ?? '')) facts.indent += 1;
    }
    if (TOOL_LABEL.test(row)) {
      facts.toolLabel += 1;
      // An MCP tool's label is told by its `(MCP)(`; how much of it is bold has not been seen.
      if (row.includes(' (MCP)(') || row.startsWith(`${boldAt(top + i) || '\0'}(`, REPLY_INDENT)) facts.toolBold += 1;
    }
    if (COMPOSER_RULE.test(row)) facts.rules += 1;
    const status = STATUS_LINE.exec(row);
    if (status !== null) {
      facts.status += 1;
      if (STATUS_THINKING.test(status[1] ?? '')) facts.thinking += 1;
      if (STATUS_TOKENS.test(status[1] ?? '')) facts.tokens += 1;
    }
  });
}

/** Type `prompt` at the empty composer, press Enter, and wait until the turn is over. Returns when Enter went. */
async function turn(session: ClaudeSession, name: string, prompt: string, options: TurnOptions = {}): Promise<number> {
  await session.waitFor(`${name}: the empty composer`, 60_000, () => session.quietFor(1000) && idle(session, session.screen.view()));
  const statesFrom = session.states.length;
  log(`${name}: typing`);
  session.send(prompt);
  await session.waitFor(`${name}: the prompt on the composer`, 5_000, () => composerHolds(session.screen.view(), prompt.split('\n')[0]));
  await sleep(300);
  const enterAt = Date.now();
  session.send('\r');
  await afterEnter(session, name, statesFrom, options);
  return enterAt;
}

async function afterEnter(session: ClaudeSession, name: string, statesFrom: number, options: TurnOptions): Promise<void> {
  const over = (): boolean => {
    const rows = session.screen.view();
    if (!(session.quietFor(2000) && idle(session, rows))) return false;
    if ((options.doneWhen ?? 'state') === 'screen') return true;
    const states = session.states.slice(statesFrom);
    const last = states.at(-1);
    return states.some(state => state.activity === 'working') && last?.activity === 'idle' && Date.now() - last.t > 3000;
  };
  const deadline = Date.now() + (options.maxMs ?? 240_000);
  while (!(over() && (options.until?.() ?? true))) {
    session.checkStream();
    if (Date.now() > deadline) throw new Stopped(`${name}: the turn did not end in time`);
    const rows = await session.settled();
    noteScreen(rows, session);
    if (options.command !== undefined && permissionDialog(rows) && joined(rows).includes(options.command)) {
      log(`${name}: a permission dialog for its own command, Yes selected: Enter`);
      session.send('\r');
      await session.waitFor(`${name}: the dialog gone`, 10_000, () => !permissionDialog(session.screen.view()));
    } else if (/Do you want to/.test(joined(rows)) && options.during === undefined) {
      throw new Stopped(`${name}: a dialog this turn does not expect (no key sent):\n${turnRows(rows)}`);
    }
    await options.during?.(rows, session);
    await sleep(100);
  }
  log(`${name}: over`);
}

/**
 * The screen below the last prompt echo, for a stop's message: what this run typed and what Claude Code
 * drew for it. A row that could hold a path or an address is hidden.
 */
function turnRows(rows: string[]): string {
  const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.length > 2);
  return rows.slice(Math.max(0, echo)).map(row => (/\/(?:Users|home)\/|@/.test(row) ? '[row hidden]' : row)).join('\n');
}

/**
 * The rows of this turn's reply drawn so far: indented rows under the last reply bullet below the turn's
 * prompt as Claude Code echoes it (the whole screen once the echo has scrolled away).
 */
function replyRowsOnScreen(rows: string[], prompt: string): number {
  const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.includes(prompt.slice(0, 24)));
  const below = rows.slice(echo + 1);
  const bullet = below.findLastIndex(row => isReplyBullet(row));
  if (bullet === -1) return 0;
  return below.slice(bullet + 1).filter(row => /^ {2}\S/.test(row)).length;
}

/** 1 when this turn's reply bullet, with words on it, is drawn below the turn's prompt; else 0. */
function bulletBelow(rows: string[], prompt: string): number {
  const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.includes(prompt.slice(0, 24)));
  return echo !== -1 && rows.slice(echo + 1).some(row => isReplyBullet(row) && /\w{3}/.test(row.slice(2))) ? 1 : 0;
}

// ---------------------------------------------------------------- the record

type Json = Record<string, unknown>;
interface Block { type?: string; [key: string]: unknown }

function readRecord(path: string): Json[] {
  return readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').flatMap(line => {
    try {
      return [JSON.parse(line) as Json];
    } catch {
      return [];
    }
  });
}

function blocksOf(entry: Json): Block[] {
  const content = (entry.message as Json | undefined)?.content;
  return Array.isArray(content) ? content as Block[] : [];
}

function textOf(entry: Json): string {
  const content = (entry.message as Json | undefined)?.content;
  if (typeof content === 'string') return content;
  if (entry.type === 'attachment') {
    const prompt = (entry.attachment as Json | undefined)?.prompt;
    if (typeof prompt === 'string') return prompt;
    if (Array.isArray(prompt)) return prompt.map(part => (part as Block).text ?? '').join('\n');
  }
  if (entry.type === 'system' && typeof entry.content === 'string') return entry.content;
  return blocksOf(entry).filter(block => block.type === 'text').map(block => String(block.text ?? '')).join('\n');
}

function originOf(entry: Json): string | undefined {
  const origin = (entry.origin ?? (entry.attachment as Json | undefined)?.origin) as Json | undefined;
  return typeof origin?.kind === 'string' ? origin.kind : undefined;
}

/** The tool_use block named `name` whose input matches, and the tool_result answering it. */
function toolCall(record: Json[], name: RegExp, input: (value: Json) => boolean): { use: Block; result: Block | undefined } | null {
  for (const entry of record) {
    if (entry.type !== 'assistant') continue;
    for (const block of blocksOf(entry)) {
      if (block.type !== 'tool_use' || !name.test(String(block.name)) || !input((block.input ?? {}) as Json)) continue;
      const result = record.flatMap(candidate => (candidate.type === 'user' ? blocksOf(candidate) : []))
        .find(candidate => candidate.type === 'tool_result' && candidate.tool_use_id === block.id);
      return { use: block, result };
    }
  }
  return null;
}

/** How a tool_result's `content` is shaped: never its text. */
function contentShape(result: Block | undefined): string {
  if (result === undefined) return 'no tool_result';
  if (!('content' in result)) return 'no content field';
  const content = result.content;
  if (typeof content === 'string') return `text (${content.length} characters)`;
  if (Array.isArray(content)) return `parts [${content.map(part => (part as Block).type).join(', ')}]`;
  return `content of type ${typeof content}`;
}

function hasContent(result: Block | undefined): boolean {
  return result !== undefined && (typeof result.content === 'string' || Array.isArray(result.content));
}

// ---------------------------------------------------------------- the run

interface Marks {
  queuedAt?: number;
  poppedAt?: number;
  takenLine?: string;
  poppedLine?: string;
  longReplyPrompt?: string;
}

function claudeVersion(): string {
  if (STAND_IN) return 'the scripted stand-in (no Claude Code)';
  const out = execFileSync('/bin/sh', ['-c', 'claude --version'], { encoding: 'utf8' });
  const version = /^(\d+\.\d+\.\d+)/.exec(out.trim())?.[1];
  if (version === undefined) throw new Error('claude --version did not print a version');
  return version;
}

async function contractTurns(session: ClaudeSession, tower: ScratchClaudeTower, marks: Marks): Promise<void> {
  await turn(session, 'no output', NO_OUTPUT_PROMPT, { command: 'true' });
  await turn(session, 'error', 'Use the Bash tool to run the command `ls no-such-directory-2136` (exactly that, nothing else), then reply with one short sentence.', { command: 'ls no-such-directory-2136' });
  await turn(session, 'image', 'Use the Read tool to read the file src/pixel.png. Then reply with one short sentence about it.');

  // Esc while a command runs: the interrupt marker for tool use, and the result it leaves.
  let escaped = false;
  await turn(session, 'tool interrupted', 'Use the Bash tool to run the command `sh slow.sh` (exactly that, nothing else, not in the background), then reply with one short sentence.', {
    doneWhen: 'screen',
    command: 'sh slow.sh',
    during: async (rows, s) => {
      if (escaped) return;
      if (rows.some(row => TOOL_LABEL.test(row) && row.includes('sh slow.sh')) && rows.some(row => /esc to interrupt/i.test(row))) {
        await sleep(1500);
        log('tool interrupted: Esc');
        escaped = true;
        s.send('\x1b');
      }
    },
  });
  if (!escaped) throw new Stopped('tool interrupted: the command was never seen running');

  // A long reply: the live card, the screen's reply facts, and a line queued then pulled back (popAll).
  marks.longReplyPrompt = 'Do not use any tools. Write about 500 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how ocean tides work.';
  marks.poppedLine = 'Also end your reply with the word finished.';
  let phase = 'wait' as 'wait' | 'typed' | 'queued' | 'popped';
  await turn(session, 'long reply', marks.longReplyPrompt, {
    during: async (rows, s) => {
      if (phase === 'wait' && replyRowsOnScreen(rows, marks.longReplyPrompt!) >= 6) {
        log('long reply: typing a line mid-reply');
        s.send(marks.poppedLine!);
        phase = 'typed';
        await s.waitFor('the line on the composer', 5_000, () => composerHolds(s.screen.view(), marks.poppedLine!));
        s.send('\r');
        marks.queuedAt = Date.now();
      } else if (phase === 'typed' && /Queued/.test(joined(rows))) {
        phase = 'queued';
        await sleep(400);
        log('long reply: Up pulls the queued line back');
        s.send('\x1b[A');
        marks.poppedAt = Date.now();
        await sleep(600);
        log('long reply: Ctrl+U clears it');
        s.send('\x15');
        phase = 'popped';
      }
    },
  });
  if (phase !== 'popped') throw new Stopped(`long reply: the queued line was not pulled back (${phase})`);

  // A line queued and left: taken by Claude Code (dequeue, or remove with a queued_command attachment).
  marks.takenLine = 'When you are done, reply with only the word done.';
  const kites = 'Do not use any tools. Write about 300 words of plain prose in paragraphs about how kites fly.';
  let typed = false;
  await turn(session, 'queued line taken', kites, {
    during: async (rows, s) => {
      if (!typed && replyRowsOnScreen(rows, kites) >= 4) {
        typed = true;
        log('queued line taken: typing a line mid-reply');
        s.send(marks.takenLine!);
        await s.waitFor('the line on the composer', 5_000, () => composerHolds(s.screen.view(), marks.takenLine!));
        s.send('\r');
      }
    },
  });
  if (!typed) throw new Stopped('queued line taken: the reply ended before a line could be queued');

  // Esc while text streams: the plain interrupt marker.
  let interrupted = false;
  const glaciers = 'Do not use any tools. Write about 800 words of plain prose in paragraphs about how glaciers move.';
  await turn(session, 'text interrupted', glaciers, {
    doneWhen: 'screen',
    during: (rows, s) => {
      if (!interrupted && replyRowsOnScreen(rows, glaciers) >= 4) {
        interrupted = true;
        log('text interrupted: Esc');
        s.send('\x1b');
      }
    },
  });
  if (!interrupted) throw new Stopped('text interrupted: the reply ended before Esc');

  // A background command: its notification comes back as `<task-notification>`.
  await turn(session, 'background task', 'Use the Bash tool with run_in_background set to true to run the command `sleep 3; echo finished` (exactly that, nothing else), then reply with only the word started.', {
    command: 'sleep 3; echo finished',
    until: () => readRecord(recordPath()).some(entry => textOf(entry).includes('<task-notification>')),
    maxMs: 120_000,
  });
  await session.waitFor('the idle screen after the task notification', 120_000, () => session.quietFor(3000) && idle(session, session.screen.view()));

  // A sub-agent: its call and its result in this record.
  await turn(session, 'sub-agent', 'Use the Task tool to start one general-purpose sub-agent with this prompt: "Reply with only the word ready. Do not use any tools." When it returns, reply with one short sentence.');

  // A delivered message, long enough to be pasted.
  const message = ['A note from a teammate for the contract check. No reply is needed beyond the single word noted.', ...Array.from({ length: 10 }, (_, i) => `Line ${i + 2} of the note, which carries nothing that needs an answer.`)].join('\n');
  await session.waitFor('the empty composer before the message', 60_000, () => session.quietFor(1000) && idle(session, session.screen.view()));
  const statesFrom = session.states.length;
  const sent = await fetch(`${tower.base}/api/send`, { method: 'POST', headers: tower.headers(), body: JSON.stringify({ to: 'architect', message, workspace: tower.workspace }) });
  log(`delivered message: /api/send answered ${sent.status}`);
  if (!sent.ok) throw new Stopped(`delivered message: /api/send answered ${sent.status}`);
  await afterEnter(session, 'delivered message', statesFrom, {});

  // Compaction, a local slash command recorded in this session.
  await slashCommand(session, '/compact', () => readRecord(recordPath()).some(entry => entry.subtype === 'compact_boundary'), 180_000);
}

/**
 * `/clear`, last: the session ends and a new one starts, with the command's echo and output as the new
 * record's first entries. Returns the new record, once Tower's stream has moved to its session.
 */
async function clearSession(session: ClaudeSession): Promise<Cleared> {
  const before = currentSessionId(session);
  const enterAt = await slashCommandAt(session, '/clear');
  const moved = await session.waitFor('the stream moving to the new session', 30_000, () => session.events.find(({ t, event }) => t >= enterAt && event.type === 'session' && typeof event.sessionId === 'string' && event.sessionId !== before));
  const record = join(dirname(recordPath()), `${String(moved.event.sessionId)}.jsonl`);
  await session.waitFor('/clear: its output in the new record', 30_000, () => existsSync(record) && readRecord(record).some(entry => entry.subtype === 'local_command'));
  await session.waitFor('/clear: the idle screen', 30_000, () => session.quietFor(1500) && idle(session, session.screen.view()));
  return { record, enterAt, movedAt: moved.t };
}

interface Cleared { record: string; enterAt: number; movedAt: number }

/** The session Tower's stream shows now. */
function currentSessionId(session: ClaudeSession): string | undefined {
  const last = [...session.events].reverse().find(({ event }) => (event.type === 'session' || event.type === 'hello') && typeof event.sessionId === 'string' && event.sessionId !== '');
  return last === undefined ? undefined : String(last.event.sessionId);
}

/** Type a slash command at the empty composer and press Enter; returns when Enter went. */
async function slashCommandAt(session: ClaudeSession, command: string): Promise<number> {
  await session.waitFor(`${command}: the empty composer`, 60_000, () => session.quietFor(1000) && idle(session, session.screen.view()));
  log(`${command}: typing`);
  session.send(command);
  await session.waitFor(`${command} on the composer`, 5_000, () => composerHolds(session.screen.view(), command));
  await sleep(500);
  const at = Date.now();
  session.send('\r');
  return at;
}

async function slashCommand(session: ClaudeSession, command: string, done: () => boolean, maxMs = 60_000): Promise<void> {
  await slashCommandAt(session, command);
  await session.waitFor(`${command}: its entry in the record`, maxMs, done);
  await session.waitFor(`${command}: the idle screen`, maxMs, () => session.quietFor(2000) && idle(session, session.screen.view()));
}

/** The session's record, once the first hook input has named it (`locateRecord`). */
let currentRecord: string | null = null;
function recordPath(): string {
  if (currentRecord === null) throw new Stopped('the record is not known yet');
  return currentRecord;
}

interface HookInput { session_id?: string; transcript_path?: string; cwd?: string; hook_event_name?: string }

function readHookInputs(file: string): HookInput[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(line => line.trim() !== '').flatMap(line => {
    try {
      return [JSON.parse(line) as HookInput];
    } catch {
      return [];
    }
  });
}

/** Find the session's record from the first hook input, and check its location (R3.1, R11.1). */
function locateRecord(tower: ScratchClaudeTower, hookFile: string): void {
  const inputs = readHookInputs(hookFile);
  const first = inputs.find(input => typeof input.session_id === 'string' && typeof input.transcript_path === 'string' && typeof input.cwd === 'string');
  if (first === undefined) throw new Stopped('no hook input carried session_id, transcript_path and cwd');
  const expected = join(tower.claudeHome, 'projects', encodeClaudeProjectDir(first.cwd!), `${first.session_id}.jsonl`);
  const found = existsSync(expected) && statSync(expected).isFile();
  item('record-location', 'The record is `<Claude home>/projects/<encoded cwd>/<session id>.jsonl`', found, found ? 'found where resume and the view look' : 'not found there');
  const named = inputs.filter(input => input.session_id === first.session_id);
  const allName = named.length > 0 && named.every(input => existsSync(input.transcript_path!) && found && realpathSync(input.transcript_path!) === realpathSync(expected));
  item('transcript-path', 'Every hook input\'s `transcript_path` names that record', allName, `${named.length} hook inputs of the session checked`);
  currentRecord = expected;
}

const REMINDER_OPEN = '<system-reminder>';
const REMINDER_CLOSE = '</system-reminder>';

/** The texts Tower passes from a user entry (R4.4): its prompt text, its text blocks, its tool results' text. */
function passedTexts(entry: Json): string[] {
  const content = (entry.message as Json | undefined)?.content;
  if (typeof content === 'string') return [content];
  return blocksOf(entry).flatMap(block => {
    if (block.type === 'text') return [String(block.text ?? '')];
    if (block.type !== 'tool_result') return [];
    if (typeof block.content === 'string') return [block.content];
    return Array.isArray(block.content) ? (block.content as Block[]).filter(part => part.type === 'text').map(part => String(part.text ?? '')) : [];
  });
}

/**
 * R4.4 and R11.1: Tower removes each `<system-reminder>` span from the texts it passes by those exact
 * tags, and withholds a text whose tags do not balance. A renamed tag would strip nothing and raise no
 * misfit, so: Claude Code must still write the tag, and at least one text Tower passes must hold a
 * reminder (a tag renamed only in those texts would leave none, and the rest would pass on nothing;
 * entries Tower never passes do not count); every passed text holding it must balance by Tower's own
 * rule; and no reminder's words may reach the stream. Counts only in the report.
 */
function checkReminders(session: ClaudeSession, record: Json[]): void {
  const written = record.filter(entry => JSON.stringify(entry).includes(REMINDER_OPEN)).length;
  const holding = record
    .filter(entry => entry.type === 'user')
    .map(entry => ({ uuid: String(entry.uuid ?? ''), texts: passedTexts(entry).filter(text => text.includes(REMINDER_OPEN) || text.includes(REMINDER_CLOSE)) }))
    .filter(entry => entry.texts.length > 0);
  const texts = holding.flatMap(entry => entry.texts);
  const unbalanced = texts.filter(text => stripReminders(text) === null).length;
  const stream = session.events.map(({ event }) => JSON.stringify(event)).join('\n');
  const words = texts.flatMap(text => [...text.matchAll(/<system-reminder>([\s\S]*?)<\/system-reminder>/g)].map(match => match[1].trim().slice(0, 80)))
    .filter(snippet => snippet.length >= 20);
  const leaked = words.filter(snippet => stream.includes(JSON.stringify(snippet).slice(1, -1))).length;
  const streamed = holding.filter(entry => entry.uuid !== '' && stream.includes(JSON.stringify(entry.uuid))).length;
  item(
    'system-reminder',
    'Claude Code writes `<system-reminder>`, in texts Tower passes too; there its tags balance, and none of a reminder reaches the stream',
    written > 0 && texts.length > 0 && words.length > 0 && unbalanced === 0 && leaked === 0,
    `${written} record entries hold the tag; ${texts.length} passed texts hold it (${unbalanced} unbalanced), in ${holding.length} entries, ${streamed} of them on the stream; ${words.length} reminders checked, ${leaked} on the stream`,
  );
}

function checkRecord(session: ClaudeSession, marks: Marks, cleared: Cleared): void {
  const path = currentRecord!;
  const record = readRecord(path);
  const lines = readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '').length;
  item('record-json', 'Every record line is one JSON object', record.length === lines, `${record.length} of ${lines} lines parsed`);

  const conversation = record.filter(entry => entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system');
  const ids = conversation.filter(entry => typeof entry.uuid === 'string' && typeof entry.timestamp === 'string');
  item('entry-ids', 'Every user, assistant and system entry has `uuid` and `timestamp`', ids.length === conversation.length, `${ids.length} of ${conversation.length}`);

  const assistants = record.filter(entry => entry.type === 'assistant');
  const shaped = assistants.filter(entry => {
    const message = entry.message as Json | undefined;
    return typeof message?.id === 'string' && message.role === 'assistant' && Array.isArray(message.content);
  });
  item('assistant-shape', 'Every assistant entry has `message.id`, `message.role` and a list of blocks', shaped.length === assistants.length, `${shaped.length} of ${assistants.length}`);
  const perMessage = new Map<string, number>();
  for (const entry of shaped) perMessage.set(String((entry.message as Json).id), (perMessage.get(String((entry.message as Json).id)) ?? 0) + 1);
  const spanning = [...perMessage.values()].filter(count => count > 1).length;
  item('message-id-spans', 'One assistant message is written as several entries sharing `message.id`', spanning > 0, `${spanning} messages span several entries`);

  const thinking = assistants.some(entry => blocksOf(entry).some(block => block.type === 'thinking'));
  const duration = record.filter(entry => typeof entry.thinkingDurationMs === 'number');
  item('thinking', 'Thinking is recorded as a `thinking` block, with `thinkingDurationMs` on an entry', thinking && duration.length > 0, `thinking blocks: ${thinking ? 'yes' : 'none'}; entries with thinkingDurationMs: ${duration.length} (${[...new Set(duration.map(entry => String(entry.type)))].join(', ')})`);

  const users = record.filter(entry => entry.type === 'user');
  const typed = users.find(entry => typeof (entry.message as Json | undefined)?.content === 'string' && textOf(entry).startsWith(NO_OUTPUT_PROMPT));
  item('origin-typed', 'A typed prompt is a user entry whose `origin.kind` is `human` (or absent)', typed !== undefined && (originOf(typed) === 'human' || originOf(typed) === undefined), typed === undefined ? 'the typed prompt was not found' : `origin.kind: ${String(originOf(typed))}`);

  const delivered = record.find(entry => textOf(entry).includes('A note from a teammate for the contract check'));
  const deliveredText = delivered === undefined ? '' : textOf(delivered);
  item('origin-delivered', 'A delivered message is recorded as the person\'s typing (`origin.kind` `human` or absent)', delivered !== undefined && (originOf(delivered) === 'human' || originOf(delivered) === undefined), delivered === undefined ? 'the delivered message was not found' : `${String(delivered.type)} entry, origin.kind: ${String(originOf(delivered))}`);
  item('pasted-content', 'A long delivered message is inside `<pasted_content>` tags', /<pasted_content(?:\s+id="[^"]*")?\s*>[\s\S]*A note from a teammate[\s\S]*<\/pasted_content/.test(deliveredText), delivered === undefined ? 'not found' : (deliveredText.includes('<pasted_content') ? 'inside the tags' : 'not inside the tags'));

  // A slash command: /compact in this record, /clear at the start of the next one.
  const both = [...record, ...readRecord(cleared.record)];
  const local = both.filter(entry => entry.type === 'system' && entry.subtype === 'local_command');
  const localShaped = local.length > 0 && local.every(entry => typeof entry.content === 'string' && /<local-command-(stdout|stderr)>/.test(String(entry.content)));
  const echoes = both.filter(entry => entry.type === 'user' && /<command-name>\/(compact|clear)<\/command-name>/.test(textOf(entry)));
  const echoShaped = echoes.length > 0 && echoes.every(entry => /<command-args>/.test(textOf(entry)));
  item('local-command', 'A slash command\'s echo is a user entry with `<command-name>` and `<command-args>`; its output a `system` `local_command` entry whose string `content` is `<local-command-stdout>`', localShaped && echoShaped, `${echoes.length} echoes (${[...new Set(echoes.map(entry => /<command-name>([^<]*)/.exec(textOf(entry))?.[1]))].join(', ')}), ${local.length} local_command entries`);
  info('local-command-caveat', 'Where `<local-command-caveat>` appears', `${both.filter(entry => textOf(entry).includes('<local-command-caveat>')).length} entries hold it (${[...new Set(both.filter(entry => textOf(entry).includes('<local-command-caveat>')).map(entry => `${String(entry.type)}${entry.isMeta === true ? ' isMeta' : ''}`))].join(', ') || 'none'})`);

  const subtypes = new Set(record.filter(entry => entry.type === 'system').map(entry => String(entry.subtype)));
  item('turn-duration', 'A turn ends with a `system` `turn_duration` entry', subtypes.has('turn_duration'), `system subtypes seen: ${[...subtypes].sort().join(', ')}`);
  const boundary = record.findIndex(entry => entry.type === 'system' && entry.subtype === 'compact_boundary');
  const summary = record.findIndex(entry => entry.isCompactSummary === true);
  item('compaction', 'Compaction writes a `compact_boundary` entry, then a user entry with `isCompactSummary`', boundary !== -1 && summary > boundary, `boundary at line ${boundary + 1}, summary at line ${summary + 1}`);

  // The conversation's own entries: a queued copy, or a request blob, also holds the text.
  const notifications = record.filter(entry => entry.type === 'user' && textOf(entry).includes('<task-notification>'));
  const withSummary = notifications.filter(entry => /<task-notification>[\s\S]*<summary>[\s\S]*<\/summary>[\s\S]*<\/task-notification>/.test(textOf(entry)));
  item('task-notification', 'A background task\'s notification is `<task-notification>` with `<summary>`, not the person\'s origin', withSummary.length > 0 && withSummary.every(entry => originOf(entry) !== undefined && originOf(entry) !== 'human'), `${notifications.length} notifications, ${withSummary.length} with <summary>; origins: ${[...new Set(notifications.map(originOf))].join(', ')}; as ${[...new Set(notifications.map(entry => String(entry.type)))].join(', ')} entries`);

  const interruptedTool = users.some(entry => textOf(entry).trim() === '[Request interrupted by user for tool use]');
  const interruptedText = users.some(entry => textOf(entry).trim() === '[Request interrupted by user]');
  item('interrupt-markers', 'Esc leaves `[Request interrupted by user for tool use]` during a tool and `[Request interrupted by user]` during text', interruptedTool && interruptedText, `for tool use: ${interruptedTool ? 'found' : 'missing'}; during text: ${interruptedText ? 'found' : 'missing'}`);

  const queue = record.filter(entry => entry.type === 'queue-operation');
  const operations = queue.map(entry => String(entry.operation));
  const queueShape = queue.length > 0 && queue.every(entry => typeof entry.timestamp === 'string' && entry.uuid === undefined);
  item('queue-shape', 'A `queue-operation` entry has `timestamp` and no `uuid`', queueShape, `${queue.length} queue entries`);
  const enqueued = queue.filter(entry => entry.operation === 'enqueue' && typeof entry.content === 'string');
  item('queue-enqueue', 'A line queued mid-turn is an `enqueue` with its text as `content`', enqueued.some(entry => entry.content === marks.poppedLine) && enqueued.some(entry => entry.content === marks.takenLine), `operations seen: ${operations.join(', ')}`);
  item('queue-popall', 'Up pulls queued lines back: `popAll`', operations.includes('popAll'), `${operations.filter(op => op === 'popAll').length} popAll`);
  const attachment = record.find(entry => entry.type === 'attachment' && (entry.attachment as Json | undefined)?.type === 'queued_command' && textOf(entry).includes(marks.takenLine!));
  const takenBy = operations.includes('dequeue') ? 'dequeue' : (operations.includes('remove') && attachment !== undefined ? 'remove + queued_command' : 'neither');
  const attachmentShaped = attachment === undefined || (originOf(attachment) !== undefined && typeof attachment.uuid === 'string' && typeof attachment.timestamp === 'string');
  item('queue-taken', 'A queued line Claude Code takes leaves by `dequeue`, or by `remove` with a `queued_command` attachment (its `prompt` and `origin.kind`)', takenBy !== 'neither' && attachmentShaped, `taken by ${takenBy}${attachment === undefined ? '' : `; attachment origin.kind ${String(originOf(attachment))}`}`);

  const resultCases: Array<[string, string, ReturnType<typeof toolCall>, (result: Block | undefined) => boolean]> = [
    ['result-no-output', 'A command with no output', toolCall(record, /^Bash$/, input => String(input.command).trim() === 'true'), hasContent],
    ['result-error', 'A tool call that errors', toolCall(record, /^Bash$/, input => String(input.command).includes('no-such-directory-2136')), result => hasContent(result) && result?.is_error === true],
    ['result-interrupted', 'A tool call interrupted with Esc', toolCall(record, /^Bash$/, input => String(input.command).includes('sh slow.sh')), hasContent],
    ['result-image', 'An image-only result (Read of a PNG)', toolCall(record, /^Read$/, input => String(input.file_path ?? '').endsWith('pixel.png')), result => hasContent(result) && Array.isArray(result?.content) && (result.content as Block[]).some(part => part.type === 'image')],
  ];
  for (const [id, what, call, ok] of resultCases) {
    const pass = call !== null && ok(call.result);
    // In the item's own detail, so the report says it wherever it is pasted.
    const stop = call !== null && !hasContent(call.result)
      ? '; STOP: no `content`. Tell the architect before going on: the misfit rule must change (ruling 2026-12-09 07:26 UTC)'
      : '';
    item(id, `${what}: its tool_result carries \`content\``, pass, call === null ? 'the tool call was not found' : `${contentShape(call.result)}${call.result?.is_error === true ? ', is_error' : ''}${stop}`);
  }

  const subagent = toolCall(record, /^(Task|Agent)$/, () => true);
  item('subagent', 'A sub-agent\'s call (`Task` or `Agent`) and its result are in the record', subagent !== null && hasContent(subagent.result), subagent === null ? 'no Task or Agent call found' : `${String(subagent.use.name)}; result ${contentShape(subagent.result)}`);

  const withMode = record.filter(entry => entry.permissionMode !== undefined);
  info('permission-mode', 'Which entry types carry `permissionMode` (step 3 relies on it)', `${withMode.length} entries: ${[...new Set(withMode.map(entry => String(entry.type)))].join(', ') || 'none'}`);

  checkReminders(session, record);

  const misfits = session.events.filter(({ event }) => event.type === 'misfit');
  item('fit', 'Tower\'s runtime fit check found nothing it could not read (no `misfit` on the stream)', misfits.length === 0, misfits.length === 0 ? 'no misfit' : `misfits: ${misfits.map(({ event }) => String(event.reason)).join(', ')}`);

  // The screen.
  item('screen-bullet', 'A reply is drawn from a bullet (`⏺`/`●`), its rows indented two spaces', facts.bullet > 0 && facts.indent > 0, `${facts.bullet} bullet readings, ${facts.indent} with an indented row under`);
  item('screen-tool-label', 'A tool call is labelled with the bullet, its name and `(`', facts.toolLabel > 0, `${facts.toolLabel} readings`);
  item('screen-tool-bold', 'The tool\'s name is bold, up to its `(`: how a name with a space in it is told from a reply (issue #2340)', facts.toolLabel > 0 && facts.toolBold === facts.toolLabel, `${facts.toolBold} of ${facts.toolLabel} readings`);
  item('screen-status', 'The status line shows `thinking` while Claude Code thinks, and `↓ N tokens`', facts.thinking > 0 && facts.tokens > 0, `${facts.status} status readings: ${facts.thinking} with thinking, ${facts.tokens} with tokens`);
  item('screen-composer', 'The composer sits between two rules', facts.rules >= 2, `${facts.rules} rule readings`);

  const longReply = record.filter(entry => entry.type === 'assistant')
    .flatMap(entry => blocksOf(entry).filter(block => block.type === 'text').map(block => String(block.text)))
    .find(text => /tide/i.test(text) && text.length > 1500);
  const cards = session.events.filter(({ event }) => event.type === 'live' && event.mode === 'text' && typeof event.text === 'string');
  const matching = longReply === undefined ? [] : cards.filter(({ event }) => {
    const shown = normalizeForSwap(String(event.text));
    return shown.length > 40 && normalizeForSwap(longReply).startsWith(shown.slice(0, Math.min(shown.length, 200)));
  });
  const cardIds = new Set(matching.map(({ event }) => String(event.id)));
  const swapped = session.events.some(({ event }) => event.type === 'live-end' && event.reason === 'recorded' && cardIds.has(String(event.id)));
  item('screen-live-card', 'The reply is drawn on the normal screen below the turn\'s mark: Tower\'s live card shows its text, and the recorded reply replaces it', matching.length > 0 && swapped, `${cards.length} text readings in all, ${matching.length} matching the long reply's start; replaced by the record: ${swapped ? 'yes' : 'no'}`);
}

// ---------------------------------------------------------------- step 2: lines and keys (Spec 2141)

/** The user entries of the current record whose text holds `marker`. */
function entriesHolding(marker: string): Json[] {
  return readRecord(recordPath()).filter(entry => entry.type === 'user' && textOf(entry).includes(marker));
}

const PASTED = /<pasted_content(?:\s[^>]*)?>/;

/** The served state's idle after `from`, in ms after it, or null. */
function idleAfter(session: ClaudeSession, from: number): number | null {
  const state = session.states.find(event => event.t >= from && event.activity === 'idle');
  return state === undefined ? null : state.t - from;
}

/** The idle screen, quiet: before a line or a key that needs it. */
async function idleScreen(session: ClaudeSession, what: string): Promise<void> {
  await session.waitFor(`${what}: the idle screen`, 120_000, () => session.quietFor(1500) && idle(session, session.screen.view()));
}

/** Until the served state has gone back to idle and the screen is idle: a turn the input items started is over. */
async function turnOver(session: ClaudeSession, what: string, from: number, maxMs = 240_000): Promise<void> {
  await session.waitFor(`${what}: the turn over`, maxMs, () => {
    const rows = session.screen.view();
    noteScreen(rows, session);
    const last = session.states.filter(event => event.t >= from).at(-1);
    return last?.activity === 'idle' && session.quietFor(2000) && idle(session, rows);
  });
}

/** A line from the page's frames at the idle screen; its answer, once the turn it started is over. */
async function idleLine(session: ClaudeSession, what: string, text: string): Promise<{ status: string; wholeFrames: boolean }> {
  await idleScreen(session, what);
  const wholeFrames = session.cursorShown();
  const from = Date.now();
  log(`${what}: a line (${Buffer.byteLength(text, 'utf8')} bytes)`);
  const answer = await session.line(text);
  if (answer.status === 'written') await turnOver(session, what, from);
  return { status: answer.status, wholeFrames };
}

/** The box's one row, at the idle screen: what it holds, trimmed (the marker and its space taken off). */
function boxRow(rows: string[]): string | null {
  // 2.1.346 draws the box's sign with a no-break space after it, and keeps that cell when text appears
  // (a paste's placeholder, a handed-back line); an echo has a plain space; an empty box's row comes
  // trimmed to the sign alone. Missing the box, the last row found would be an earlier prompt's echo
  // (the real run of 2026-12-12 read one as the paste's placeholder).
  const row = rows.findLast(candidate => /^[❯›>](?:\s|$)/u.test(candidate));
  return row === undefined ? null : row.slice(2).trim();
}

/**
 * R11.1's input and interrupt facts (Spec 2141), through the page's own frames. Each item says what
 * was sent and what Tower answered; a run that stops says where.
 */
async function inputTurns(session: ClaudeSession): Promise<void> {
  const hello = await session.lineHello();
  item('input-ready', 'Tower answers `line-hello` with `input-ready` on the terminal\'s own socket', true, `${hello} ms`);

  const shortLine = 'Reply with only the word noted. (contract check 2141: a short line)';
  const short = await idleLine(session, 'short line', shortLine);
  const shortEntries = entriesHolding('contract check 2141: a short line');
  item('input-line-short', 'A short line taken at idle is recorded as the person\'s typed prompt', short.status === 'written' && shortEntries.some(entry => textOf(entry).trim() === shortLine && !PASTED.test(textOf(entry)) && (originOf(entry) === 'human' || originOf(entry) === undefined)),
    `${short.status}; ${shortEntries.length} entries; as typed text: ${shortEntries.some(entry => textOf(entry).trim() === shortLine) ? 'yes' : 'no'}`);

  const several = [
    'Reply with only the word noted. (contract check 2141: a line of several lines)',
    ...Array.from({ length: 5 }, (_, i) => `Line ${i + 2} of a prompt of several lines, sent from the conversation view's box, which carries nothing that needs an answer beyond the one word asked for above, and is long enough to wrap.`),
  ].join('\n');
  const many = await idleLine(session, 'line of several lines', several);
  const manyEntries = entriesHolding('contract check 2141: a line of several lines');
  const manyTyped = manyEntries.some(entry => textOf(entry).trim() === several && !PASTED.test(textOf(entry)));
  item('input-line-several', 'A line of several lines (about 1,100 bytes) is typed, and recorded as typed text with every new line (detail 11)', many.status === 'written' && manyTyped,
    `${many.status}; ${Buffer.byteLength(several, 'utf8')} bytes, ${several.split('\n').length} lines; ${manyEntries.length} entries; recorded ${manyTyped ? 'as typed text, every line' : (manyEntries.some(entry => PASTED.test(textOf(entry))) ? 'inside <pasted_content>' : 'otherwise')}`);

  const atLine = 'Reply with only the word noted, without reading any file. (contract check 2141: a line ending in a path) @slow.sh';
  const at = await idleLine(session, 'line ending in @path', atLine);
  const atEntries = entriesHolding('contract check 2141: a line ending in a path');
  const atWhole = atEntries.some(entry => textOf(entry).trimEnd() === atLine);
  item('input-line-at-path', 'A line ending in `@path` is taken whole: the file picker has closed when Enter arrives (detail 11)', at.status === 'written' && atWhole,
    `${at.status}; ${atEntries.length} entries; recorded whole: ${atWhole ? 'yes' : 'no'}`);

  const pastedLine = [
    'Reply with only the word noted. (contract check 2141: a line too long to type)',
    ...Array.from({ length: 50 }, (_, i) => `Line ${i + 2} of a long note sent from the conversation view's box, which carries nothing that needs an answer.`),
  ].join('\n');
  const pasted = await idleLine(session, 'line too long to type', pastedLine);
  const pastedEntries = entriesHolding('contract check 2141: a line too long to type');
  const insideTags = pastedEntries.some(entry => /<pasted_content[\s\S]*contract check 2141: a line too long to type[\s\S]*<\/pasted_content/.test(textOf(entry)));
  item('input-line-pasted', `A line over ${LINE_TYPED_MAX_BYTES} bytes is written as one paste and recorded inside \`<pasted_content>\` (the box's note says so)`, pasted.status === 'written' && insideTags,
    `${pasted.status}; ${Buffer.byteLength(pastedLine, 'utf8')} bytes; ${pastedEntries.length} entries; inside the tags: ${insideTags ? 'yes' : 'no'}`);

  item('input-whole-frames', 'At the idle screen Claude Code\'s last cursor control showed the cursor: a whole frame (detail 8)', [short, many, at, pasted].every(entry => entry.wholeFrames),
    `${[short, many, at, pasted].filter(entry => entry.wholeFrames).length} of 4 idle readings; ${session.cursor.filter(entry => !entry.shown).length} hides and ${session.cursor.filter(entry => entry.shown).length} shows in all`);

  // A Stop at idle: Tower reads no turn on the screen.
  await idleScreen(session, 'Stop at idle');
  const idleStop = await session.key('escape');
  item('input-stop-idle', 'A Stop at idle is refused `not-working`, nothing written', idleStop.status === 'not-ready' && idleStop.refusal === 'not-working',
    `${idleStop.status}${idleStop.refusal === undefined ? '' : ` ${idleStop.refusal}`}`);

  // A line mid-turn, then a Stop during text.
  const queuedLine = 'When you are done, reply with only the word queued. (contract check 2141: a line mid-turn)';
  const tides = 'Do not use any tools. Write about 400 words of plain prose in paragraphs about how sand dunes form. (contract check 2141: a long reply)';
  await idleScreen(session, 'line mid-turn');
  let from = Date.now();
  const tidesAnswer = await session.line(tides);
  if (tidesAnswer.status !== 'written') throw new Stopped(`line mid-turn: the turn's own line was answered ${tidesAnswer.status}`);
  let workingSeen = 0;
  const midTurn = await session.waitFor('line mid-turn: four reply rows', 120_000, () => {
    const rows = session.screen.view();
    noteScreen(rows, session);
    if (working(rows)) workingSeen += 1;
    return replyRowsOnScreen(rows, tides) >= 4;
  }).then(() => session.line(queuedLine));
  await turnOver(session, 'line mid-turn', from);
  const queue = readRecord(recordPath()).filter(entry => entry.type === 'queue-operation');
  const enqueued = queue.some(entry => entry.operation === 'enqueue' && entry.content === queuedLine);
  const taken = queue.some(entry => entry.operation === 'dequeue' || entry.operation === 'remove') || entriesHolding('contract check 2141: a line mid-turn').length > 0;
  item('input-line-midturn', 'A line taken mid-turn is typed and queued by Claude Code: an `enqueue` with its text, then taken', midTurn.status === 'written' && enqueued && taken,
    `${midTurn.status}; enqueue with its text: ${enqueued ? 'yes' : 'no'}; taken: ${taken ? 'yes' : 'no'}`);
  item('input-working-screen', 'While a turn runs the screen says "esc to interrupt"; at idle it does not, and a Stop there is refused', workingSeen > 0 && idleStop.refusal === 'not-working',
    `${workingSeen} working readings during the turn; the Stop at idle: ${idleStop.refusal ?? idleStop.status}`);

  const glaciers = 'Do not use any tools. Write about 800 words of plain prose in paragraphs about how glaciers carve valleys. (contract check 2141: Stop during text)';
  await idleScreen(session, 'Stop during text');
  from = Date.now();
  const glacierAnswer = await session.line(glaciers);
  if (glacierAnswer.status !== 'written') throw new Stopped(`Stop during text: the turn's line was answered ${glacierAnswer.status}`);
  await session.waitFor('Stop during text: four reply rows', 120_000, () => replyRowsOnScreen(session.screen.view(), glaciers) >= 4);
  const stopAt = Date.now();
  const stop = await session.key('escape');
  log(`Stop during text: ${stop.status}`);
  const row = await session.waitFor('Stop during text: the interrupt row', 5_000, () => session.screen.view().find(candidate => INTERRUPTED_ROW.test(candidate))).catch(() => null);
  await session.waitFor('Stop during text: the idle screen', 30_000, () => session.quietFor(1500) && idle(session, session.screen.view()));
  const servedIdle = idleAfter(session, stopAt);
  const marker = entriesHolding('[Request interrupted by user]').filter(entry => Date.parse(String(entry.timestamp)) >= from).length;
  item('input-stop-text', 'Stop during text: written; the interrupt row (`INTERRUPTED_ROW`) and `[Request interrupted by user]`; the served state idle within 2 s (R7.5)', stop.status === 'written' && row !== null && marker > 0 && servedIdle !== null && servedIdle <= 2_000,
    `${stop.status}; interrupt row: ${row === null ? 'not seen' : 'seen'}; marker entries: ${marker}; served idle ${servedIdle === null ? 'never' : `${servedIdle} ms`} after the Esc`);

  // Stop before output, twice: the hand-back, then Clear it on it; again, then Press Enter on it.
  const before = 'Think it through carefully first, then write about 300 words about why the sky is blue. (contract check 2141: Stop before output)';
  const handBack = await stopBeforeOutput(session, before, () => session.key('escape').then(answer => answer.id));
  item('input-stop-before-output', 'Stop before output: written; Claude Code hands the line back into its box (`composerBusy`, `handedBack`); the served state idle within 2 s', handBack.handedBack && handBack.servedIdle !== null && handBack.servedIdle <= 2_000,
    handBack.detail);
  if (handBack.handedBack) {
    await sleep(3_000);
    const kept = !composerEmpty(session);
    const onto = await session.line('A line onto the handed-back one. (contract check 2141)');
    const clear = await session.key('clear-composer');
    const emptied = await session.waitFor('Clear it: the box empty', 5_000, () => composerEmpty(session) && session.quietFor(500)).catch(() => false);
    item('input-clear-handed-back', 'With the stopped line in the box: Tower leaves it there; a line is refused `composer-busy`; Clear it is written and empties the box (SC2.8)', kept && onto.status === 'composer-busy' && clear.status === 'written' && emptied === true,
      `still in the box after 3 s: ${kept ? 'yes' : 'no'}; the line: ${onto.status}; Clear it: ${clear.status}${clear.refusal === undefined ? '' : ` ${clear.refusal}`}; box empty: ${emptied === true ? 'yes' : 'no'}`);
  }
  const again = await stopBeforeOutput(session, before, () => session.key('escape').then(answer => answer.id));
  if (again.handedBack) {
    const from = Date.now();
    const enter = await session.key('enter');
    if (enter.status === 'written') await turnOver(session, 'Press Enter', from);
    const taken = entriesHolding('contract check 2141: Stop before output').filter(entry => Date.parse(String(entry.timestamp)) >= from - 1_000).length;
    item('input-press-enter', 'With the stopped line in the box, Press Enter is written and the line taken (R8.11, C4)', enter.status === 'written' && taken > 0,
      `Press Enter: ${enter.status}${enter.refusal === undefined ? '' : ` ${enter.refusal}`}; taken again: ${taken > 0 ? 'yes' : 'no'}`);
  } else {
    item('input-press-enter', 'With the stopped line in the box, Press Enter is written and the line taken (R8.11, C4)', false, `no hand-back to press it on: ${again.detail}`);
  }

  // A paste's placeholder, typed at the terminal as a person's paste: Press Enter refused, Clear it written.
  await idleScreen(session, 'a paste\'s placeholder');
  // As long as the pastes Tower writes (over LINE_TYPED_MAX_BYTES, with a margin): on 2.1.346 a paste of
  // about 950 characters was drawn as text, not as a placeholder. Built to its length, not by a row count
  // (64 rows came to 4,662 bytes, under the limit, and stopped a run).
  const pasteRows: string[] = [];
  while (Buffer.byteLength(pasteRows.join('\n'), 'utf8') <= LINE_TYPED_MAX_BYTES + 1_000) {
    pasteRows.push(`Row ${pasteRows.length + 1} of a paste made at the terminal for the contract check, not sent.`);
  }
  const paste = pasteRows.join('\n');
  session.send(`\x1b[200~${paste}\x1b[201~`);
  const placeholder = await session.waitFor('the paste\'s placeholder in the box', 5_000, () => {
    // Text in the box by Tower's own reading first: not a dim hint, and not the screen before the paste.
    if (!composerHoldsText(session)) return null;
    const held = boxRow(session.screen.view());
    return held !== null && held !== '' && session.quietFor(500) ? held : null;
  });
  await sleep(400);
  const notTheLine = await session.key('enter');
  const clear = await session.key('clear-composer');
  const emptied = await session.waitFor('the box empty', 5_000, () => composerEmpty(session) && session.quietFor(500)).catch(() => false);
  item('input-paste-placeholder', 'A paste shows its placeholder in the box (`PASTE_PLACEHOLDER`); Press Enter on it is refused `not-the-line`; Clear it is written and empties the box', PASTE_PLACEHOLDER.test(placeholder) && notTheLine.status === 'not-ready' && notTheLine.refusal === 'not-the-line' && clear.status === 'written' && emptied === true,
    `placeholder ${PASTE_PLACEHOLDER.test(placeholder) ? 'matches' : `does not match (${placeholder.length} characters)`}; Press Enter: ${notTheLine.status}${notTheLine.refusal === undefined ? '' : ` ${notTheLine.refusal}`}; Clear it: ${clear.status}; box empty: ${emptied === true ? 'yes' : 'no'}`);

  // A slash command with arguments from the page: typed with Claude Code's command menu open, and not a
  // bare menu command, so the box sends it. Taken whole, it is recorded as the command with its arguments.
  const slashArgs = 'Keep only what the contract check needs. (contract check 2141: a slash command with arguments)';
  await idleScreen(session, 'slash command with arguments');
  const compactions = readRecord(recordPath()).filter(entry => entry.subtype === 'compact_boundary').length;
  const slash = await session.line(`/compact ${slashArgs}`);
  const echoed = slash.status !== 'written' ? null : await session.waitFor('the slash command with arguments in the record', 180_000, () => entriesHolding('<command-name>/compact</command-name>').find(entry => textOf(entry).includes('a slash command with arguments')) ?? null).catch(() => null);
  const compacted = echoed !== null && await session.waitFor('the compaction it asked for', 180_000, () => readRecord(recordPath()).filter(entry => entry.subtype === 'compact_boundary').length > compactions).catch(() => false);
  await idleScreen(session, 'after the slash command with arguments');
  item('input-slash-args', 'A slash command with arguments sent from the page is taken as that command with its arguments (`<command-args>`), and runs', slash.status === 'written' && echoed !== null && textOf(echoed).includes(`<command-args>${slashArgs}</command-args>`) && compacted === true,
    `${slash.status}; the echo ${echoed === null ? 'not found' : (textOf(echoed).includes(`<command-args>${slashArgs}</command-args>`) ? 'with its arguments whole' : 'with other arguments')}; compacted: ${compacted === true ? 'yes' : 'no'}`);
}

interface StopBeforeOutput {
  handedBack: boolean;
  servedIdle: number | null;
  detail: string;
}

/**
 * Send `prompt` (a turn that thinks first) through the page's frames, and press Stop with `stop` while the
 * screen shows Claude Code working with nothing drawn below the prompt. Up to three tries: output can
 * come between the look and the Esc. Resolves once the hand-back's key-result came, or the tries ran out.
 */
async function stopBeforeOutput(session: ClaudeSession, prompt: string, stop: () => Promise<number>): Promise<StopBeforeOutput> {
  let detail = 'never stopped before output';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await idleScreen(session, 'Stop before output');
    const sent = await session.line(prompt);
    if (sent.status !== 'written') throw new Stopped(`Stop before output: the line was answered ${sent.status}`);
    await session.waitFor('Stop before output: the working screen', 30_000, () => working(session.screen.view()));
    await sleep(300);
    if (bulletBelow(session.screen.view(), prompt) === 1) {
      log(`Stop before output: output came first (attempt ${attempt}); waiting for the turn, then again`);
      detail = `output came first on attempt ${attempt}`;
      await turnOver(session, 'Stop before output', Date.now());
      continue;
    }
    const keyAt = Date.now();
    const id = await stop();
    const first = session.keyAnswers.find(answer => answer.id === id);
    const second = await session.waitFor('Stop before output: the hand-back', 6_000, () => session.keyAnswers.find(answer => answer.id === id && answer !== first)).catch(() => undefined);
    await sleep(2_100);
    const servedIdle = idleAfter(session, keyAt);
    const handedBack = first?.status === 'written' && second?.handedBack === true && second.composerBusy === true;
    detail = `${first?.status ?? 'no answer'}; hand-back: ${second === undefined ? 'none' : `composerBusy ${String(second.composerBusy)}, handedBack ${String(second.handedBack)}`}; served idle ${servedIdle === null ? 'never' : `${servedIdle} ms`} after the Esc; attempt ${attempt}`;
    if (handedBack) return { handedBack, servedIdle, detail };
    log(`Stop before output: no hand-back (attempt ${attempt})`);
    await session.waitFor('Stop before output: the idle screen', 30_000, () => session.quietFor(1500) && idle(session, session.screen.view()));
  }
  return { handedBack: false, servedIdle: null, detail };
}


/**
 * The menu commands this check opens, each seen to close with Esc on a real Claude Code; a name is added
 * here by hand, so no command the list gains is opened by itself. The rest of `CLAUDE_MENU_COMMANDS` it
 * never opens: they change the model, the sign-in or a saved setting, show the account, or reach outside.
 * `/config` is last: a menu that does not close as its footer says stops the run, and the settings panel
 * is the one that takes two Escs on 2.1.346, so the others are checked first.
 */
const MENUS_OPENED = ['/resume', '/permissions', '/mcp', '/agents', '/hooks', '/help', '/theme', '/memory', '/export', '/tasks', '/workflows', '/config'];

/** The only panel that may have a second Esc, and only as `secondEscCloses` says (the architect's rule, #2290). */
const TWO_ESCS = '/config';

for (const name of MENUS_OPENED) {
  if (!CLAUDE_MENU_COMMANDS.includes(name)) throw new Error(`MENUS_OPENED names ${name}, which is not in CLAUDE_MENU_COMMANDS`);
}

/**
 * Words of a screen this check must never answer, even with Esc: a limit reached, extra usage or credits,
 * the sign-in, the account, an update. Seen after a menu command, the run stops with no key sent. They are
 * a dialog's phrases, not a settings list's rows: 2.1.346's `/config` lists "Continue automatically at
 * usage limit" among its settings.
 */
const NOT_OURS = /limit reached|reached (?:your|the) (?:usage )?limit|rate limit|extra usage|out of credits|(?:buy|add|using) credits|credit balance|sign in to|signed out|please log ?in|run \/login|log ?in again|login expired|logged in as|another account|update available|update now|upgrade to/i;

/**
 * `CLAUDE_MENU_COMMANDS` (R10.2): each of {@link MENUS_OPENED}, typed at the idle screen as a person would
 * and entered, opens a screen that is not the input box (a menu, a dialog), and Esc brings the box back.
 * The list errs safe: a command on it that opens no menu here (`/agents` since 2.1.198 prints a line)
 * only keeps the box from sending it, so that is reported, not failed.
 *
 * `/config` left open by one Esc gets a second only when the first changed the screen and its footer now
 * reads "esc to close" (`secondEscCloses`; the architect's word of 2026-12-14): 2.1.346's opens in its
 * search field, where Esc goes back to the list. Any other menu left open stops the run with no further
 * key.
 */
type MenuOutcome = 'no menu' | 'closed' | 'closed by a second Esc' | 'open';

/** What the delivery gate called each menu while it was open (Issue #2310). */
const gateOnMenus = new Map<string, string>();

/** Type one menu command, enter it, and close what it opened with Esc alone. `open`: left as it is, no further key sent. */
async function openAndClose(session: ClaudeSession, command: string): Promise<MenuOutcome> {
  await idleScreen(session, command);
  session.send(command);
  await session.waitFor(`${command} on the composer`, 5_000, () => composerHolds(session.screen.view(), command));
  await sleep(500);
  session.send('\r');
  const enteredAt = Date.now();
  // A menu: the screen has settled with a menu's footer among its last rows, below the command's echo
  // (Claude Code draws "❯ /config" above the panel it opens, so the echo is no sign the box still holds
  // it), and no input box below the footer.
  const menu = await session.waitFor(`${command}: a menu`, 8_000, () => {
    const rows = session.screen.view();
    if (Date.now() - enteredAt < 1_000 || !session.quietFor(800)) return null;
    const echo = rows.findLastIndex(row => row.trim() === `❯ ${command}` || row.trim() === `> ${command}`);
    const footer = rows.findLastIndex(row => MENU_FOOTER.test(row));
    return echo !== -1 && footer > echo && boxRow(rows.slice(footer)) === null ? rows : null;
  }).catch(() => null);
  if (menu === null) {
    const back = await session.waitFor(`${command}: the idle screen`, 30_000, () => session.quietFor(1500) && idle(session, session.screen.view())).catch(() => false);
    if (back !== true) throw new Stopped(`${command}: no menu this check knows, and the input box is not back; no key sent`);
    log(`${command}: no menu`);
    return 'no menu';
  }
  if (NOT_OURS.test(joined(menu))) throw new Stopped(`${command}: the screen after it is not a menu this check may close (it names a limit, credits, the sign-in, the account or an update); no key sent`);
  gateOnMenus.set(command, gateDetail(session));
  const closed = () => session.quietFor(1000) && idle(session, session.screen.view());
  log(`${command}: a menu; Esc`);
  session.send('\x1b');
  const left = await session.waitFor(`${command}: closed`, 8_000, () => {
    if (closed()) return 'closed';
    return command === TWO_ESCS && session.quietFor(1000) && secondEscCloses(menu, session.screen.view()) ? 'esc again' : null;
  }).catch(() => 'open');
  if (left !== 'esc again') {
    log(`${command}: ${left}`);
    return left === 'closed' ? 'closed' : 'open';
  }
  if (NOT_OURS.test(joined(session.screen.view()))) throw new Stopped(`${command}: the screen after its first Esc is not a menu this check may close; no further key sent`);
  log(`${command}: the first Esc left a field; the footer now reads "esc to close"; Esc`);
  session.send('\x1b');
  const back = await session.waitFor(`${command}: closed`, 8_000, closed).catch(() => false);
  log(`${command}: ${back === true ? 'closed' : 'open'}`);
  return back === true ? 'closed by a second Esc' : 'open';
}

async function menuCommands(session: ClaudeSession): Promise<void> {
  const outcomes = new Map<string, MenuOutcome>();
  for (const command of MENUS_OPENED) {
    const outcome = await openAndClose(session, command);
    if (outcome === 'open') throw new Stopped(`${command}: Esc did not bring the input box back; no further key sent`);
    outcomes.set(command, outcome);
  }
  const those = (...kinds: MenuOutcome[]): string => [...outcomes].filter(([, outcome]) => kinds.includes(outcome)).map(([command]) => command).join(', ') || 'none';
  const opened = those('closed', 'closed by a second Esc');
  item('input-menu-commands', 'The menu commands safe to open (of `CLAUDE_MENU_COMMANDS`) open a menu, and Esc closes it', opened !== 'none',
    `opened and closed: ${opened}; of them, closed by a second Esc, as the footer said after the first: ${those('closed by a second Esc')}; on the list, not opened by the check: ${CLAUDE_MENU_COMMANDS.filter(name => !MENUS_OPENED.includes(name)).join(', ')}`);
  item('gate-menu-no-input-box', 'With a menu open the delivery gate reads no input box: neither typed text nor an empty box',
    gateOnMenus.size > 0 && [...gateOnMenus.values()].every(detail => detail !== 'user-text' && detail !== 'empty'),
    [...gateOnMenus].map(([command, detail]) => `${command} ${detail}`).join(', ') || 'no menu opened');
  const notMenus = those('no menu');
  if (notMenus !== 'none') info('input-menu-not-a-menu', 'Commands on `CLAUDE_MENU_COMMANDS` that opened no menu here (the box still refuses to send them)', notMenus);
}

// ---------------------------------------------------------------- evidence

async function evidenceTurns(session: ClaudeSession, cleared: Cleared): Promise<void> {
  // SC1.15: a permission waiting, as the stream serves it.
  let dialogAt = 0;
  let answered = false;
  const statesFrom = session.states.length;
  await turn(session, 'permission', 'Use the Bash tool to run the command `touch evidence-file.txt` (exactly that, nothing else), then reply with one short sentence.', {
    during: async (rows, s) => {
      if (answered || !permissionDialog(rows) || !joined(rows).includes('touch evidence-file.txt')) return;
      if (dialogAt === 0) dialogAt = Date.now();
      const served = s.events.find(({ t, event }) => t >= dialogAt - 5_000 && event.type === 'state' && event.activity === 'needs-input');
      if (served === undefined && Date.now() - dialogAt < 10_000) return;
      await sleep(500);
      log('permission: the dialog for touch evidence-file.txt, Yes selected: Enter');
      answered = true;
      s.send('\r');
    },
  });
  const needs = session.events.slice(0).find(({ t, event }) => t >= dialogAt - 5_000 && event.type === 'state' && event.activity === 'needs-input');
  const detail = needs?.event.needsInput as Json | undefined;
  measured('SC1.15 permission', 'A permission waiting in the terminal, as the stream serves it', dialogAt === 0
    ? 'no dialog was drawn'
    : `dialog drawn; stream state needs-input ${needs === undefined ? 'never sent' : `${needs.t - dialogAt} ms after the dialog was first read, tool ${String(detail?.tool)}, summary ${typeof detail?.summary === 'string' ? `${detail.summary.length} characters` : 'none'}`}; ${session.states.length - statesFrom} state events in the turn`);

  // SC1.14: the live card's latency on a long reply, against the terminal and the record.
  const record = currentRecord!;
  let paintedAt = 0;
  let recordedAt = 0;
  const sizeBefore = statSync(record).size;
  const eventsFrom = session.events.length;
  const rivers = 'Do not use any tools. Write about 600 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how rivers shape valleys.';
  const enterAt = await turn(session, 'live latency', rivers, {
    during: rows => {
      if (paintedAt === 0 && replyRowsOnScreen(rows, rivers) + bulletBelow(rows, rivers) > 0) paintedAt = Date.now();
      if (recordedAt === 0 && statSync(record).size > sizeBefore) {
        const added = readFileSync(record, 'utf8').slice(sizeBefore);
        if (/"type":"text"/.test(added) && /valley/i.test(added)) recordedAt = Date.now();
      }
    },
  });
  const turnEvents = session.events.slice(eventsFrom);
  const firstCard = turnEvents.find(({ event }) => event.type === 'live' && event.mode === 'text');
  const end = turnEvents.find(({ event }) => event.type === 'live-end' && event.reason === 'recorded');
  measured('SC1.14 live latency', 'First words on the card after the terminal painted them; the formatted reply after the record received it', [
    `Enter → first painted ${paintedAt === 0 ? 'unseen' : `${paintedAt - enterAt} ms`}`,
    `painted → first text card ${firstCard === undefined || paintedAt === 0 ? 'none' : `${firstCard.t - paintedAt} ms`} (bound 1,500 ms)`,
    `record received → card replaced ${end === undefined || recordedAt === 0 ? 'unseen' : `${end.t - recordedAt} ms`} (bound 1,000 ms; the record polled every 100 ms)`,
  ].join('; '));

  // SC1.15: a queued line, as the stream serves it (from the contract turns).
  const enqueue = session.events.find(({ event }) => event.type === 'entries' && Array.isArray(event.entries) && (event.entries as Json[]).some(entry => entry.type === 'queue-operation' && entry.operation === 'enqueue'));
  measured('SC1.15 queued', 'A line queued at the terminal, as the stream serves it', enqueue === undefined ? 'no enqueue reached the stream' : 'the enqueue reached the stream');

  // SC1.9: /clear moved the view to the new session (measured on the contract's own /clear).
  measured('SC1.9 sessions follow', '/clear moves the view to the new session within 2 s', `the stream's session event came ${cleared.movedAt - cleared.enterAt} ms after Enter on /clear`);
}

/**
 * Spec 2141's evidence through the page (SC2.7, SC2.8, SC2.9): a headless Chromium on the scratch Tower's
 * dashboard, the architect's tab flipped to its conversation, the person's actions done in the view.
 * What Claude Code's screen shows is read from this run's own socket, as everywhere above.
 */
async function pageEvidence(session: ClaudeSession, tower: ScratchClaudeTower): Promise<void> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB' });
    const page = await context.newPage();
    await page.goto(`${tower.base}/workspace/${tower.encodedWorkspace}/`);
    await page.getByRole('button', { name: 'Conversation view', exact: true }).first().click();
    const view = page.locator('.cv-view').first();
    await page.locator('.cv-view[data-lines="ready"]').first().waitFor({ timeout: 30_000 });
    const box = view.getByRole('textbox', { name: 'Type to the agent' });
    const stopButton = view.getByRole('button', { name: /^Stop/ });
    const notice = view.locator('.cv-input-notice');
    const servedState = async () => await view.locator('.cv-state-line').first().getAttribute('data-state', { timeout: 1_000 }).catch(() => null);
    /** ms from `from` until the page's state line leaves working, or null within 10 s. */
    const leftWorking = async (from: number): Promise<number | null> => {
      while (Date.now() - from < 10_000) {
        const state = await servedState();
        if (state !== null && state !== 'working') return Date.now() - from;
        await sleep(50);
      }
      return null;
    };

    // SC2.7: a line sent while the agent works shows as Sent, then Queued from the record, then as the prompt.
    await idleScreen(session, 'SC2.7');
    const dunes = 'Do not use any tools. Write about 400 words of plain prose in paragraphs about how sand dunes move. (evidence SC2.7)';
    await box.fill(dunes);
    await box.press('Enter');
    await session.waitFor('SC2.7: four reply rows', 120_000, () => replyRowsOnScreen(session.screen.view(), dunes) >= 4);
    const queuedLine = 'When you are done, reply with only the word queued. (evidence SC2.7)';
    const sentAt = Date.now();
    await box.fill(queuedLine);
    await box.press('Enter');
    const row = view.locator('.cv-list > article', { hasText: 'reply with only the word queued. (evidence SC2.7)' }).first();
    const seen: { sent?: number; queued?: number; prompt?: number } = {};
    while (Date.now() - sentAt < 240_000 && seen.prompt === undefined) {
      const word = await row.locator('.cv-sent-word').textContent({ timeout: 300 }).catch(() => null);
      if (word === 'Sent') seen.sent ??= Date.now() - sentAt;
      if (word === 'Queued') seen.queued ??= Date.now() - sentAt;
      const id = await row.getAttribute('data-item-id', { timeout: 300 }).catch(() => null);
      if (id !== null && !id.startsWith('sent:')) seen.prompt = Date.now() - sentAt;
      await sleep(100);
    }
    await idleScreen(session, 'SC2.7: the turn over');
    measured('SC2.7 queued line', 'A line sent from the page while Claude Code works: Sent, then Queued from the record, then the recorded prompt', `Sent ${seen.sent === undefined ? 'never shown' : `at ${seen.sent} ms`}; Queued ${seen.queued === undefined ? 'never shown' : `at ${seen.queued} ms`}; the recorded prompt ${seen.prompt === undefined ? 'never' : `at ${seen.prompt} ms`} (after Enter)`);

    // SC2.9 with output: Stop during text.
    await idleScreen(session, 'SC2.9');
    const glaciers = 'Do not use any tools. Write about 800 words of plain prose in paragraphs about how icebergs form. (evidence SC2.9)';
    await box.fill(glaciers);
    await box.press('Enter');
    await session.waitFor('SC2.9: four reply rows', 120_000, () => replyRowsOnScreen(session.screen.view(), glaciers) >= 4);
    const stoppedAt = Date.now();
    await stopButton.click();
    const withOutput = await leftWorking(stoppedAt);
    const row9 = await session.waitFor('SC2.9: the interrupt row', 5_000, () => session.screen.view().some(candidate => INTERRUPTED_ROW.test(candidate))).catch(() => false);
    measured('SC2.9 after output', 'Stop from the page after output began: the page\'s state leaves working', `${withOutput === null ? 'not within 10 s' : `${withOutput} ms`} after the click; interrupt row ${row9 === true ? 'drawn' : 'not seen'}`);

    // SC2.8 and SC2.9 before output: the hand-back, the page's notice, a line refused, Clear it.
    const sky = 'Think it through carefully first, then write about 300 words about why sunsets are red. (evidence SC2.8)';
    let result = 'never stopped before output';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await idleScreen(session, 'SC2.8');
      await box.fill(sky);
      await box.press('Enter');
      await session.waitFor('SC2.8: the working screen', 30_000, () => working(session.screen.view()));
      await sleep(300);
      if (bulletBelow(session.screen.view(), sky) === 1) {
        result = `output came first on attempt ${attempt}`;
        await turnOver(session, 'SC2.8', Date.now());
        continue;
      }
      const clickedAt = Date.now();
      await stopButton.click();
      const handedBack = await notice.filter({ hasText: "Claude Code's input box holds your stopped line." }).waitFor({ timeout: 6_000 }).then(() => true, () => false);
      const left = await leftWorking(clickedAt);
      if (!handedBack) {
        result = `no hand-back on attempt ${attempt}; the page's state left working ${left === null ? 'not within 10 s' : `${left} ms`} after the click`;
        await idleScreen(session, 'SC2.8: after a Stop with no hand-back');
        continue;
      }
      await sleep(3_000);
      const kept = !composerEmpty(session);
      await box.fill('A line onto the stopped one. (evidence SC2.8)');
      await box.press('Enter');
      const refused = await notice.filter({ hasText: "Not sent: Claude Code's input box holds text." }).waitFor({ timeout: 6_000 }).then(() => true, () => false);
      await notice.getByRole('button', { name: 'Clear it' }).click();
      const emptied = await session.waitFor('SC2.8: Claude Code\'s box empty', 5_000, () => composerEmpty(session) && session.quietFor(500)).catch(() => false);
      await box.fill('');
      result = `hand-back notice shown (attempt ${attempt}); the page's state left working ${left === null ? 'not within 10 s' : `${left} ms`} after the click; Claude Code's box still held the line after 3 s: ${kept ? 'yes' : 'no'}; a line sent onto it refused as composer-busy: ${refused ? 'yes' : 'no'}; Clear it emptied Claude Code's box: ${emptied === true ? 'yes' : 'no'}`;
      break;
    }
    measured('SC2.8, SC2.9 before output', 'Stop from the page before output: the hand-back, Tower leaving it, a line refused, Clear it; the page\'s state', result);
  } finally {
    await browser.close();
  }
}

async function largeModelReply(port: number, model: string): Promise<void> {
  const tower = await startScratchClaudeTower({ port, model, thinking: true, log });
  let session: ClaudeSession | null = null;
  try {
    await setViewOn(tower);
    session = new ClaudeSession(tower, await waitForArchitect(tower), 110, 40, { misfit: 'keep' });
    await session.connect();
    await startUp(session, tower, { log, mask: () => '[screen hidden]' });
    let paintedAt = 0;
    let recordedAt = 0;
    const eventsFrom = session.events.length;
    const lighthouses = 'Do not use any tools. Write about 2,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about the history of lighthouses.';
    await turn(session, `long reply (${model})`, lighthouses, {
      maxMs: 600_000,
      during: rows => {
        if (paintedAt === 0 && bulletBelow(rows, lighthouses) > 0) paintedAt = Date.now();
        if (recordedAt === 0 && session!.events.slice(eventsFrom).some(({ event }) => event.type === 'entries' && event.initial !== true && Array.isArray(event.entries) && (event.entries as Json[]).some(entry => entry.type === 'assistant' && Array.isArray((entry.message as Json | undefined)?.content) && ((entry.message as Json).content as Block[]).some(block => block.type === 'text' && String(block.text).length > 2000)))) recordedAt = Date.now();
      },
    });
    const live = session.events.slice(eventsFrom).filter(({ event }) => event.type === 'live');
    const text = live.filter(({ event }) => event.mode === 'text').length;
    measured(`SC1.27 long reply (${model})`, 'Time from the terminal first painting a long reply to the record holding it, and what the stream carried meanwhile', `painted → recorded ${paintedAt === 0 || recordedAt === 0 ? 'unseen' : `${((recordedAt - paintedAt) / 1000).toFixed(1)} s`}; ${live.length} live events meanwhile, ${text} showing text`);
  } finally {
    session?.close();
    await tower.stop();
  }
}

async function setViewOn(tower: ScratchClaudeTower): Promise<void> {
  const res = await fetch(`${tower.base}/api/conversation-view/setting`, { method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }) });
  if (res.status !== 200) throw new Error(`setting the view on: HTTP ${res.status}`);
}

// ---------------------------------------------------------------- the report and the versions file

/**
 * For a failing `screen-live-card`: the stream's live cards and their ends, the turn's state reports,
 * and the record's replies with their times, written to `live-trace.json` in the run folder (the
 * scratch session's own text; the folder is removed after the run).
 */
function writeLiveTrace(runDir: string, session: ClaudeSession): void {
  const stream = session.events
    .filter(({ event }) => event.type === 'live' || event.type === 'live-end' || event.type === 'state')
    .map(({ t, event }) => ({ t, ...event, ...(typeof event.text === 'string' ? { text: String(event.text).slice(0, 300), length: String(event.text).length } : {}) }));
  const replies = readRecord(recordPath())
    .filter(entry => entry.type === 'assistant')
    .flatMap(entry => blocksOf(entry).filter(block => block.type === 'text').map(block => ({ uuid: entry.uuid, timestamp: entry.timestamp, at: Date.parse(String(entry.timestamp)), text: String(block.text).slice(0, 300), length: String(block.text).length })));
  writeFileSync(join(runDir, 'live-trace.json'), `${JSON.stringify({ stream, replies }, null, 2)}\n`);
}

function writeReport(runDir: string, version: string, failure: unknown): { passed: boolean; markdown: string } {
  const failed = items.filter(entry => entry.outcome === 'fail');
  const passed = failure === null && failed.length === 0 && items.length > 0;
  const lines = [
    `# Claude Code contract check (Specs 2136 and 2141, steps 1 and 2)${STAND_IN ? ', against the scripted stand-in' : ''}: ${passed ? 'PASS' : 'FAIL'}`,
    '',
    `- Claude Code ${version}; model \`${MODEL}\`; run ${new Date(t0).toISOString()}`,
    ...(failure === null ? [] : [`- The run stopped before every item was checked: ${reportable(failure)}`]),
    '',
    '| Item | Relied on | Result | Detail |',
    '|---|---|---|---|',
    ...items.map(entry => `| ${entry.id} | ${entry.what.replace(/\|/g, '\\|')} | ${entry.outcome.toUpperCase()} | ${entry.detail.replace(/\|/g, '\\|')} |`),
    ...(evidence.length === 0 ? [] : ['', '## Evidence', '', ...evidence.map(entry => `- **${entry.id}** (${entry.what}): ${entry.detail}`)]),
    '',
  ];
  const markdown = lines.join('\n');
  writeFileSync(join(runDir, 'contract-report.md'), markdown);
  writeFileSync(join(runDir, 'contract-report.json'), `${JSON.stringify({ version, model: MODEL, passed, stopped: failure === null ? null : reportable(failure), items, evidence }, null, 2)}\n`);
  return { passed, markdown };
}

function recordPassingVersion(version: string): void {
  const source = readFileSync(VERSIONS_FILE, 'utf8');
  const list = /(export const CLAUDE_CONTRACT_PASSED_VERSIONS: readonly string\[\] = \[)([^\]]*)(\];)/.exec(source);
  if (list === null) throw new Error(`${VERSIONS_FILE}: the versions list was not found`);
  const versions = [...list[2].matchAll(/'([^']+)'/g)].map(match => match[1]);
  if (versions.includes(version)) {
    log(`${version} is already recorded as passing`);
    return;
  }
  const next = [...versions, version].map(entry => `'${entry}'`).join(', ');
  writeFileSync(VERSIONS_FILE, source.replace(list[0], `${list[1]}${next}${list[3]}`));
  log(`recorded ${version} as passing in ${VERSIONS_FILE}`);
}

async function main(): Promise<void> {
  const version = claudeVersion();
  const modelBefore = STAND_IN ? null : readModelKey();
  log(STAND_IN ? `Claude Code: ${version}` : `Claude Code ${version}; ~/.claude/settings.json model key before the run: ${String(modelBefore)}`);
  const hookFile = `/tmp/c2136-${PORT}/hook-inputs.jsonl`;
  const tower = await startScratchClaudeTower({
    port: PORT,
    model: MODEL,
    thinking: true,
    log,
    projectSettings: projectSettings(hookFile),
    files: { 'src/pixel.png': tinyPng(), 'slow.sh': SLOW_SCRIPT },
    ...(STAND_IN ? { standIn: STAND_IN_PROGRAM } : {}),
  });
  let session: ClaudeSession | null = null;
  let failure: unknown = null;
  const marks: Marks = {};
  try {
    await setViewOn(tower);
    session = new ClaudeSession(tower, await waitForArchitect(tower), 110, 40, { misfit: 'keep' });
    await session.connect();
    await startUp(session, tower, { log, mask: () => '[screen hidden]' });
    const recordKnown = setInterval(() => {
      if (currentRecord === null && readHookInputs(hookFile).length > 0) {
        try {
          locateRecord(tower, hookFile);
        } catch (err) {
          log(`the record's location: ${(err as Error).message}`);
        }
      }
    }, 250);
    try {
      await contractTurns(session, tower, marks);
    } finally {
      clearInterval(recordKnown);
    }
    if (currentRecord === null) throw new Stopped('the record was never located');
    const cleared = await clearSession(session);
    if (session.version !== undefined && session.version !== version) {
      info('version', 'The record\'s version and `claude --version`', `the record says ${session.version}, claude --version says ${version}`);
    }
    checkRecord(session, marks, cleared);
    writeLiveTrace(tower.runDir, session);
    currentRecord = cleared.record;
    await inputTurns(session);
    if (EVIDENCE) {
      await evidenceTurns(session, cleared);
      await pageEvidence(session, tower);
    }
    // Last: a settings panel is the screen most likely to stop a run, and everything else is measured by then.
    await menuCommands(session);
  } catch (err) {
    failure = err;
    log(`stopped: ${(err as Error).message}`);
    // The screen it stopped on, for the person running the check to read: in the run folder only, never
    // the report (it can show an account fact).
    if (session !== null) writeFileSync(join(tower.runDir, 'stopped-screen.txt'), `${session.screen.view().join('\n')}\n`);
  } finally {
    session?.close();
    await tower.stop();
  }
  if (EVIDENCE && LARGE_MODEL !== '' && failure === null) {
    try {
      await largeModelReply(PORT + 1, LARGE_MODEL);
    } catch (err) {
      log(`SC1.27 not measured: ${(err as Error).message}`);
      measured('SC1.27', 'A long reply on a large model', `not measured: ${reportable(err)}`);
    }
  }
  if (!STAND_IN) {
    checkModelKeyUnchanged(modelBefore);
    log(`~/.claude/settings.json model key after the run: unchanged (${String(modelBefore)})`);
  }

  const { passed, markdown } = writeReport(tower.runDir, version, failure);
  console.log(`\n${markdown}`);
  log(`report: ${join(tower.runDir, 'contract-report.md')} (and .json); the run folder is kept, remove it afterwards`);
  if (passed && !STAND_IN) recordPassingVersion(version);
  if (!passed) process.exitCode = 1;
}

await main();
