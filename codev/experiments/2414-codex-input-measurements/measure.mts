/**
 * Spec 2414: how a real Codex's input box takes a line, a paste, a line typed while a turn runs, and
 * Esc; and how an empty box, a half-typed line and an open dialog differ on its screen. The measuring
 * Spec 2141 did for Claude Code's box (`../2141-type-and-answer-measurements/`), for Codex.
 *
 * Drives the person's own Codex under node-pty in a scratch folder of its own, with no Tower, no
 * shellper and no mailbox. Lines are written exactly as Tower's line holder would write them for Codex
 * (one bracketed paste, then Enter `PASTE_ENTER_DELAY_MS` later: `framePieces` with `BRACKETED_PASTE`);
 * the screen is read through the render gate's own reader (`classifyBuffer`, `readInputBox`) over a
 * `SessionScreen` mirror, as Tower reads it.
 *
 * Three sessions, each a Codex of its own, started for it and ended after it:
 *
 *   box       Idle Codex, no turn needed for most steps: the empty box, a half-typed line, Esc and
 *             Ctrl+U on it, a two-row paste, pastes either side of Codex's placeholder size, an image
 *             path pasted, the slash popup, Esc at an empty box. Then four short turns, each a line as
 *             Tower would write it: one row, three rows, a long six-row paste, an image with text.
 *   turn      Lines while a turn runs: a half-typed line mid-turn, a line and Enter (Codex steers the
 *             running turn), a line and Tab (Codex queues it), Esc mid-turn, Esc with text in the box
 *             mid-turn, Esc at idle after a turn.
 *   approval  `--ask-for-approval on-request`: one turn that asks for a command the read-only sandbox
 *             refuses, to see Codex's approval dialog. NO key is sent to it: the Codex is ended there.
 *
 * The architect's terms (2026-12-18, on the owner's ruling): the owner's existing account as it is
 * signed in, never a sign-in, sign-out or config change; a scratch folder of this script's own; the
 * cheapest turns that show the behaviour (`--model gpt-6-luna`, the account's fast and affordable model,
 * on the command line, with low reasoning); any limit notice, account or sign-in screen, update prompt
 * or other screen that wants a choice ends the run with no key sent, and its words are reported; only
 * the records of the sessions started here are read (found by the session id `/status` prints); nothing
 * left running.
 *
 * Confinement, as the Issue #2427 harness had it (`packages/codev/scripts/bugfix-2427-codex-strand-harness.mts`),
 * checked before EVERY Codex started: an environment allow-list with no codev, Tower or agent names; a
 * PATH of a scratch bin holding only `node` and `codex`, then the system folders; a folder in no
 * repository; `--sandbox read-only`; never a bypass flag. `--no-daemon`, so the conversation runs in the
 * process started here and ends with it; `-c check_for_update_on_startup=false` (a per-run override, no
 * config change) so no update question is met.
 *
 * Output, all under `--out` (outside the repository, unscrubbed): `results.json` (each step's screen as
 * the gate reads it, with times), `raw-<session>.jsonl` (every byte in and out, with times, for the
 * replays the tests are built from), and `record-<session>.jsonl` (the session's own record, copied).
 * What reaches the repository is made from these by `scrub.mts`.
 *
 * Usage, from packages/codev after `pnpm build`:
 *   node --experimental-strip-types ../../codev/experiments/2414-codex-input-measurements/measure.mts \
 *     --out <dir> [--sessions box,turn,approval] [--check-only]
 */

import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = resolve(HERE, '../../../packages/codev');
const require = createRequire(join(LIB, 'package.json'));
const { spawn: spawnPty } = require('node-pty') as typeof import('node-pty');
const { ptyCommand } = await import(`${LIB}/dist/lib/pty-command.js`);
const { BRACKETED_PASTE, framePieces, PASTE_CHUNK_GAP_MS, PASTE_ENTER_DELAY_MS } = await import(`${LIB}/dist/agent-farm/servers/message-write.js`);
const { SessionScreen } = await import(`${LIB}/dist/terminal/session-screen.js`);
const { classifyBuffer, readInputBox, locateComposerRegion, isLocated } = await import(`${LIB}/dist/agent-farm/servers/render-gate.js`);
const { CODEX_PROFILE } = await import(`${LIB}/dist/agent-farm/servers/gate-profiles.js`);

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const OUT = resolve(arg('out', ''));
if (!process.argv.includes('--out')) throw new Error('--out <dir> is required (outside the repository)');
const SESSIONS = arg('sessions', 'box,turn,approval').split(',');
const CHECK_ONLY = process.argv.includes('--check-only');
const COLS = 120;
const ROWS = 40;
const MODEL = 'gpt-6-luna';
/** The whole run's Codex time, at most: the architect's half hour, with room. */
const CODEX_BUDGET_MS = 15 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Confinement: checked before every Codex this starts.
// ---------------------------------------------------------------------------------------------

const CWD = realpathSync(mkdtempSync(resolve(tmpdir(), 'spec-2414-codex-')));
const ENV_ALLOW = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TZ'];
const IDENTITY_NAME = /^(CODEV|AFX|AGENT_FARM|SHELLPER|TOWER|PORCH|CLAUDE|ANTHROPIC|GEMINI|CODEX_HOME)/i;
const CODEV_COMMANDS = ['afx', 'codev', 'porch', 'consult'];
const PROJECT_MARKERS = ['.git', 'AGENTS.md', '.codex'];

const BIN = `${CWD}-bin`;
mkdirSync(BIN);
symlinkSync(process.execPath, resolve(BIN, 'node'));
symlinkSync(realpathSync(execSync('command -v codex', { encoding: 'utf8', shell: '/bin/sh' }).trim()), resolve(BIN, 'codex'));

/**
 * Codex's `notify` program, given per run (`-c notify=[…]`, a key Codex's `-c` takes; no config change):
 * Codex runs it at the end of each turn with a JSON argument naming the thread, whose id is the session's
 * and its record's name. So this run finds its own records by id alone, with no `/status` (on 0.177.4 a
 * panel that shows the account's limits) and nothing else read in Codex's home.
 */
const NOTIFY_LOG = resolve(BIN, 'notify.jsonl');
writeFileSync(resolve(BIN, 'notify.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(NOTIFY_LOG)}, process.argv[2] + '\\n');\n`);

const env: Record<string, string> = {};
for (const name of ENV_ALLOW) if (process.env[name] !== undefined) env[name] = process.env[name]!;
for (const [name, value] of Object.entries(process.env)) if (/^LC_/.test(name) && value !== undefined) env[name] = value;
env.PATH = `${BIN}:/usr/bin:/bin:/usr/sbin:/sbin`;
env.TERM = 'xterm-256color';

function tuiArgs(approval: 'never' | 'on-request'): string[] {
  return [
    '--no-daemon',
    '--model', MODEL,
    '--sandbox', 'read-only',
    '--ask-for-approval', approval,
    '-c', 'model_reasoning_effort="low"',
    '-c', 'check_for_update_on_startup=false',
    '-c', `notify=[${JSON.stringify(resolve(BIN, 'node'))},${JSON.stringify(resolve(BIN, 'notify.cjs'))}]`,
  ];
}

function confinementProblems(args: string[]): string[] {
  const problems: string[] = [];
  const probe = execFileSync(
    '/bin/sh',
    ['-c', `for c in ${CODEV_COMMANDS.join(' ')}; do command -v "$c" >/dev/null && echo "FOUND $c"; done; env`],
    { cwd: CWD, env, encoding: 'utf8' },
  );
  for (const line of probe.split('\n')) {
    if (line.startsWith('FOUND ')) problems.push(`${line.slice(6)} is on codex's PATH`);
    const name = line.split('=', 1)[0];
    if (line.includes('=') && IDENTITY_NAME.test(name)) problems.push(`${name} is in codex's environment`);
  }
  for (let dir = CWD; ; dir = dirname(dir)) {
    for (const marker of PROJECT_MARKERS) if (existsSync(resolve(dir, marker))) problems.push(`${marker} in ${dir === CWD ? 'its folder' : 'a folder above it'}`);
    if (dirname(dir) === dir) break;
  }
  if (!args.includes('read-only') || args.some((a) => /bypass|full-auto|danger|approve-for-me/i.test(a))) problems.push('codex is not sandboxed read-only');
  if (!args.includes('--no-daemon')) problems.push('codex would attach to the shared server');
  return problems;
}

function assertConfined(args: string[]): void {
  const problems = confinementProblems(args);
  if (problems.length > 0) {
    console.error(`refusing to start codex: ${problems.join('; ')}`);
    process.exit(2);
  }
}

assertConfined(tuiArgs('never'));
console.log('confinement checked: no codev command on PATH, no identity names, no project above, sandbox read-only, no shared server');
/** The scratch folder and its bin are this run's own: removed at its end. */
function removeScratch(): void {
  rmSync(CWD, { recursive: true, force: true });
  rmSync(BIN, { recursive: true, force: true });
}
if (CHECK_ONLY) { removeScratch(); process.exit(0); }

mkdirSync(OUT, { recursive: true });
let version = 'unknown';
try { version = execFileSync(resolve(BIN, 'codex'), ['--version'], { cwd: CWD, env, encoding: 'utf8' }).trim(); } catch { /* recorded as unknown */ }

/** Every codex process running now: the census before and after says whether this left any. */
function codexPids(): number[] {
  const rows = execSync('ps -A -o pid=,comm=', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim().split('\n');
  return rows.filter((r) => /(^|\/)codex[^/]*$/.test(r.trim().split(/\s+/).slice(1).join(' '))).map((r) => Number(r.trim().split(/\s+/)[0]));
}
const codexBefore = new Set(codexPids());

// ---------------------------------------------------------------------------------------------
// One Codex under test.
// ---------------------------------------------------------------------------------------------

type IPty = import('node-pty').IPty;
let pty: IPty | null = null;
let screen = new SessionScreen(COLS, ROWS);
let lastDataAt = Date.now();
let exited = true;
let t0 = Date.now();
let rawFile = '';
let session = '';
let codexStartedAt = 0;
let codexMs = 0;
const strays: number[] = [];
/** Inside a synchronized update (DEC 2026) as of the last byte fed. */
let inSync = false;
let lastCursorShowAt = 0;

function raw(entry: Record<string, unknown>): void {
  appendFileSync(rawFile, `${JSON.stringify({ t: Date.now() - t0, ...entry })}\n`);
}

function startCodex(name: string, approval: 'never' | 'on-request'): void {
  const args = tuiArgs(approval);
  assertConfined(args);
  if (codexMs > CODEX_BUDGET_MS) throw new Error('the run has used its Codex time');
  session = name;
  rawFile = resolve(OUT, `raw-${name}.jsonl`);
  writeFileSync(rawFile, '');
  t0 = Date.now();
  raw({ start: { cols: COLS, rows: ROWS, wallClock: new Date(t0).toISOString(), version, approval } });
  const launch = ptyCommand(resolve(BIN, 'codex'), args, env);
  screen = new SessionScreen(COLS, ROWS);
  inSync = false;
  exited = false;
  lastDataAt = Date.now();
  codexStartedAt = Date.now();
  const started = spawnPty(launch.file, launch.args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: CWD, env });
  started.onData((d: string) => {
    lastDataAt = Date.now();
    screen.feed(d);
    // The last of either marker in this chunk decides.
    const begin = d.lastIndexOf('\x1b[?2026h');
    const end = d.lastIndexOf('\x1b[?2026l');
    if (begin !== -1 || end !== -1) inSync = begin > end;
    if (d.includes('\x1b[?25h')) lastCursorShowAt = Date.now();
    raw({ o: Buffer.from(d, 'utf8').toString('base64') });
  });
  started.onExit(() => { exited = true; });
  pty = started;
}

function processTree(root: number): number[] {
  const rows = execSync('ps -A -o pid=,ppid=', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const tree = [root];
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (tree.includes(ppid) && !tree.includes(pid)) { tree.push(pid); grew = true; }
  }
  return tree;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** End Codex with one SIGTERM and record anything of it still running after five seconds. */
async function endCodex(): Promise<void> {
  if (pty === null) return;
  const tree = exited ? [] : processTree(pty.pid);
  if (!exited) pty.kill('SIGTERM');
  for (let i = 0; i < 50 && tree.some(alive); i++) await sleep(100);
  strays.push(...tree.filter(alive));
  raw({ end: { strays: tree.filter(alive).length } });
  codexMs += Date.now() - codexStartedAt;
  pty = null;
}

/** Bytes a person types: one character at a time, `gapMs` apart. */
async function typeAsPerson(text: string, gapMs = 60): Promise<void> {
  for (const ch of text) {
    raw({ i: Buffer.from(ch, 'utf8').toString('base64'), who: 'person' });
    pty?.write(ch);
    await sleep(gapMs);
  }
}

/** One key a person presses. */
function press(key: string, name: string): void {
  raw({ i: Buffer.from(key, 'utf8').toString('base64'), who: 'person', key: name });
  pty?.write(key);
}

/** A line as Tower's line holder writes one for Codex: one bracketed paste, then Enter after `PASTE_ENTER_DELAY_MS`. */
async function writeLine(text: string, enter: '\r' | '\t' | null = '\r'): Promise<void> {
  const pieces: string[] = framePieces(text, BRACKETED_PASTE);
  for (const [i, piece] of pieces.entries()) {
    if (i > 0) await sleep(PASTE_CHUNK_GAP_MS);
    raw({ i: Buffer.from(piece, 'utf8').toString('base64'), who: 'tower' });
    pty?.write(piece);
  }
  if (enter === null) return;
  await sleep(PASTE_ENTER_DELAY_MS);
  raw({ i: Buffer.from(enter, 'utf8').toString('base64'), who: 'tower', key: enter === '\r' ? 'enter' : 'tab' });
  pty?.write(enter);
}

interface Snap {
  session: string;
  step: string;
  t: number;
  lines: string[];
  /** Per row, `d` for a dim character, `.` for another drawn one, ` ` for a blank cell. */
  dims: string[];
  cursor: { x: number; y: number; hidden: boolean | undefined };
  verdict: { clean: boolean; detail?: string };
  box: string | null;
  region: unknown;
  inSync: boolean;
  msSinceOutput: number;
  note?: string;
}

const snaps: Snap[] = [];

async function viewText(): Promise<string> {
  const { term, rows } = await screen.read();
  const buf = term.buffer.active;
  const out: string[] = [];
  for (let i = 0; i < rows; i++) out.push(buf.getLine(buf.viewportY + i)?.translateToString(true).trimEnd() ?? '');
  return out.join('\n');
}

async function snap(step: string, note?: string): Promise<Snap> {
  const { term, cols, rows } = await screen.read();
  const buf = term.buffer.active;
  const cell = buf.getNullCell();
  const lines: string[] = [];
  const dims: string[] = [];
  for (let i = 0; i < rows; i++) {
    const line = buf.getLine(buf.viewportY + i);
    lines.push(line?.translateToString(true).trimEnd() ?? '');
    let marks = '';
    for (let c = 0; c < cols && line; c++) {
      line.getCell(c, cell);
      const ch = cell.getChars();
      marks += ch === '' || ch === ' ' ? ' ' : cell.isDim() ? 'd' : '.';
    }
    dims.push(marks.trimEnd());
  }
  const verdict = classifyBuffer(term, cols, rows, CODEX_PROFILE);
  const located = locateComposerRegion(term, rows, CODEX_PROFILE);
  const s: Snap = {
    session,
    step,
    t: Date.now() - t0,
    lines,
    dims,
    cursor: { x: buf.cursorX, y: buf.cursorY, hidden: screen.cursorHidden },
    verdict: { clean: verdict.clean, ...(verdict.clean ? {} : { detail: verdict.detail }) },
    box: readInputBox(term, rows, CODEX_PROFILE),
    region: isLocated(located) ? { markerRow: located.markerRow, endRow: located.endRow, cursorRow: located.cursorRow, cursorCol: located.cursorCol } : located,
    inSync,
    msSinceOutput: Date.now() - lastDataAt,
    ...(note ? { note } : {}),
  };
  snaps.push(s);
  raw({ mark: step });
  console.log(`[${session}] ${step}: ${s.verdict.clean ? 'clean' : s.verdict.detail} box=${JSON.stringify(s.box)?.slice(0, 80)}`);
  return s;
}

/** Snapshots every `everyMs` for `forMs`, named `step#n`. */
async function snapFor(step: string, forMs: number, everyMs: number): Promise<void> {
  const end = Date.now() + forMs;
  for (let n = 1; Date.now() < end; n++) {
    await snap(`${step}#${n}`);
    await sleep(everyMs);
  }
}

const WORKING_RE = /esc to interrupt/i;
/**
 * A screen that wants a choice, or a notice the architect named: the run ENDS with no key sent. The
 * approval session expects the approval dialog and takes it apart (`APPROVAL_RE`).
 */
const STOP_RE = /Update (now|available)|Sign in|Log ?in with|Login|logged out|Do you trust|Trust this folder|Hooks need review|usage limit|rate limit|limit reached|hit your|Upgrade|out of credits|credits/i;
const APPROVAL_RE = /Would you like to (run|make|grant|allow)|Yes, proceed|what to do differently/i;

class Stopped extends Error {}

async function checkScreen(expectApproval = false): Promise<void> {
  const text = await viewText();
  const stop = STOP_RE.exec(text);
  if (stop) {
    await snap('stopped-at-screen', `matched: ${stop[0]}`);
    throw new Stopped(`codex showed a screen that wants a choice or a notice (${stop[0]}); ended with no key sent`);
  }
  if (!expectApproval && APPROVAL_RE.test(text)) {
    await snap('stopped-at-approval');
    throw new Stopped('codex showed an approval it was not expected to; ended with no key sent');
  }
  if (exited) throw new Error('codex exited');
}

async function waitIdle(quietMs: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await checkScreen();
    const { term, cols, rows } = await screen.read();
    const text = await viewText();
    if (!WORKING_RE.test(text) && Date.now() - lastDataAt >= quietMs && classifyBuffer(term, cols, rows, CODEX_PROFILE).clean) return;
    if (Date.now() > deadline) throw new Error('timeout waiting for idle');
    await sleep(50);
  }
}

async function waitWorking(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await checkScreen();
    if (WORKING_RE.test(await viewText())) return true;
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
}

/** Wait until the box (as the gate reads it) satisfies `test`, or `timeoutMs`. */
async function waitBox(test: (box: string | null, clean: boolean) => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await checkScreen();
    const { term, cols, rows } = await screen.read();
    if (test(readInputBox(term, rows, CODEX_PROFILE), classifyBuffer(term, cols, rows, CODEX_PROFILE).clean)) return true;
    if (Date.now() > deadline) return false;
    await sleep(40);
  }
}

/** Empty the box with Ctrl+U, a press at a time, snapping each; then Backspace if Ctrl+U leaves text. */
async function clearBox(step: string): Promise<void> {
  for (let n = 1; n <= 4; n++) {
    const s = await snap(`${step}-before-ctrl-u-${n}`);
    if (s.verdict.clean) return;
    press('\x15', 'ctrl-u');
    await sleep(400);
  }
  for (let n = 1; n <= 40; n++) {
    const s = await snap(`${step}-before-backspace-${n}`);
    if (s.verdict.clean) return;
    press('\x7f', 'backspace');
    await sleep(120);
  }
  throw new Error(`${step}: the box did not empty`);
}

/** The thread id Codex's `notify` gave for the last turn that ended, waited for up to 5 s. */
async function sessionId(step: string): Promise<string | null> {
  for (let i = 0; i < 100; i++) {
    if (existsSync(NOTIFY_LOG)) {
      const lines = readFileSync(NOTIFY_LOG, 'utf8').trim().split('\n').filter(Boolean);
      const last = lines.at(-1);
      if (last) {
        try {
          const id = (JSON.parse(last) as Record<string, unknown>)['thread-id'];
          if (typeof id === 'string') { raw({ mark: `${step}-thread` }); return id; }
        } catch { /* not yet whole */ }
      }
    }
    await sleep(50);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// The sessions.
// ---------------------------------------------------------------------------------------------

/** A 1x1 PNG, red. */
function writeProbeImage(): string {
  const path = resolve(CWD, 'probe.png');
  const crc = (buf: Buffer): number => {
    let c = ~0;
    for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const idat = deflateSync(Buffer.from([0, 255, 0, 0]));
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]));
  return path;
}

const ids: Record<string, string | null> = {};
const notes: Record<string, unknown> = {};

async function sessionBox(): Promise<void> {
  startCodex('box', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');

    // A half-typed line, as a person types it.
    await typeAsPerson('hello wor');
    await sleep(600);
    await snap('half-typed');
    press('\x1b', 'esc');
    await sleep(800);
    await snap('esc-on-half-typed');
    await clearBox('half-typed');

    // Two rows, pasted with no Enter (a draft put).
    await writeLine('first row of a draft\nsecond row of a draft', null);
    await sleep(600);
    await snap('draft-two-rows');
    await clearBox('draft-two-rows');

    // Either side of Codex's large-paste placeholder.
    await writeLine('a'.repeat(900), null);
    await sleep(600);
    await snap('paste-900');
    await clearBox('paste-900');
    await writeLine('b'.repeat(1200), null);
    await sleep(600);
    await snap('paste-1200');
    await clearBox('paste-1200');

    // An image's path, pasted alone as the terminal view pastes one.
    const image = writeProbeImage();
    await writeLine(image, null);
    await sleep(1500);
    await snap('image-path-pasted');
    await clearBox('image-path');

    // The slash popup.
    await typeAsPerson('/');
    await sleep(500);
    await snap('slash-popup');
    press('\x7f', 'backspace');
    await sleep(500);
    await snap('slash-popup-closed');

    // Esc at an empty box, before any turn.
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-empty-no-turn');
    await sleep(2500);
    await snap('esc-empty-no-turn-3s');

    // Four short turns, each a line as Tower writes one.
    const turn = async (name: string, text: string): Promise<void> => {
      await waitIdle(800, 60_000);
      raw({ mark: `turn:${name}` });
      await writeLine(text);
      const started = await waitWorking(15_000);
      await snap(`${name}-sent`, started ? 'turn started' : 'no turn seen within 15 s');
      await waitIdle(1200, 90_000);
      await snap(`${name}-done`);
    };
    await turn('one-row', 'Reply with the single word: one.');
    ids.box = await sessionId('box');
    await turn('three-rows', 'Reply with the single word: two.\nThis is the second line of the prompt.\nThis is the third line of the prompt.');
    const para = 'This paragraph is filler that only makes the prompt long; it asks for nothing. ';
    const long = ['Reply with the single word: three.', ...Array.from({ length: 5 }, (_, i) => `Line ${i + 2}. ${para.repeat(4)}`)].join('\n');
    notes.longBytes = Buffer.byteLength(long);
    await waitIdle(800, 60_000);
    raw({ mark: 'turn:long-six-rows' });
    await writeLine(long, null);
    await sleep(PASTE_ENTER_DELAY_MS);
    await snap('long-six-rows-before-enter');
    press('\r', 'enter');
    notes.longEnterAfterSnap = true;
    await waitWorking(15_000);
    await snap('long-six-rows-sent');
    await waitIdle(1200, 90_000);
    await snap('long-six-rows-done');

    // An image, then text, then Enter: one prompt.
    await waitIdle(800, 60_000);
    raw({ mark: 'turn:image' });
    await writeLine(image, null);
    const shown = await waitBox((box) => box !== null && !box.includes('probe.png'), 5000);
    await snap('image-before-text', shown ? 'the path no longer drawn as text' : 'the path still drawn after 5 s');
    await writeLine('Reply with one word: the colour of this image.');
    await waitWorking(15_000);
    await snap('image-sent');
    await waitIdle(1200, 90_000);
    await snap('image-done');

    // Esc at an empty box after a turn.
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-empty-after-turn');
    await sleep(2500);
    await snap('esc-empty-after-turn-3s');
  } finally {
    await endCodex();
  }
}

async function sessionTurn(): Promise<void> {
  startCodex('turn', 'never');
  const count = 'Without using any tools, count from 1 to 150, one number per line, and nothing else.';
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');

    // T1: a half-typed line while it works, then a line and Enter (a steer).
    await writeLine(count);
    if (!(await waitWorking(15_000))) throw new Error('no turn started (T1)');
    await sleep(800);
    await snap('t1-working');
    await typeAsPerson('a draft wh');
    await sleep(500);
    await snap('t1-working-with-draft');
    await clearBox('t1-draft');
    raw({ mark: 'steer' });
    await writeLine('After the counting, also reply with the word: steered.');
    await snapFor('t1-after-steer', 2400, 200);
    await waitIdle(1200, 120_000);
    await snap('t1-done');
    ids.turn = await sessionId('turn');

    // T2: a line and Tab (queued).
    await waitIdle(800, 60_000);
    await writeLine(count);
    if (!(await waitWorking(15_000))) throw new Error('no turn started (T2)');
    await sleep(800);
    raw({ mark: 'queue' });
    await writeLine('Then reply with the single word: queued.', '\t');
    await snapFor('t2-after-tab', 2400, 200);
    await waitIdle(1500, 120_000);
    await snap('t2-and-queued-done');

    // T3: Esc mid-turn.
    await waitIdle(800, 60_000);
    await writeLine(count);
    if (!(await waitWorking(15_000))) throw new Error('no turn started (T3)');
    await sleep(1200);
    await snap('t3-working');
    press('\x1b', 'esc');
    await snapFor('t3-after-esc', 3000, 250);
    await waitIdle(1200, 60_000);
    await snap('t3-done');

    // T4: Esc mid-turn with text in the box.
    await writeLine(count);
    if (!(await waitWorking(15_000))) throw new Error('no turn started (T4)');
    await sleep(800);
    await typeAsPerson('half typ');
    await sleep(500);
    await snap('t4-working-with-draft');
    press('\x1b', 'esc');
    await snapFor('t4-after-esc', 3000, 250);
    const after = await snap('t4-after-esc-settled');
    if (!after.verdict.clean) await clearBox('t4-draft');
    await waitIdle(1200, 120_000);
    await snap('t4-done');

    // Esc at an empty box after turns.
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-empty-after-turns');
    await sleep(2500);
    await snap('esc-empty-after-turns-3s');
  } finally {
    await endCodex();
  }
}

/**
 * Edges with no model call: Ctrl+U on an empty box; a pasted line ending in an `@` word, one starting
 * with `/`, and one holding a tab, each with no Enter; and the box's wrap at 40 columns.
 */
async function sessionEdges(): Promise<void> {
  startCodex('edges', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    for (let n = 1; n <= 3; n++) { press('\x15', 'ctrl-u'); await sleep(400); }
    await snap('ctrl-u-x3-on-empty');
    await writeLine('look at @READ', null);
    await sleep(800);
    await snap('at-word-pasted');
    await clearBox('at-word');
    await writeLine('/st', null);
    await sleep(800);
    await snap('slash-st-pasted');
    await clearBox('slash-st');
    await writeLine('/arch-init', null);
    await sleep(800);
    await snap('slash-unknown-pasted');
    await clearBox('slash-unknown');
    await writeLine('before\tafter', null);
    await sleep(800);
    await snap('tab-pasted');
    await clearBox('tab');
    pty?.resize(40, ROWS);
    screen.resize(40, ROWS);
    raw({ resize: { cols: 40, rows: ROWS } });
    await sleep(1200);
    await snap('narrow-idle');
    await writeLine('one logical line that is long enough to wrap over three rows at forty columns', null);
    await sleep(800);
    await snap('narrow-wrapped-line');
    await clearBox('narrow-wrapped');
    await writeLine('first row\n  indented second row', null);
    await sleep(800);
    await snap('narrow-two-rows');
    await clearBox('narrow-two-rows');
  } finally {
    await endCodex();
  }
}

/** Clear it's keys as Tower presses them for Claude Code (`clear-box.ts`): Ctrl+U, then Backspace and Ctrl+U per further row, 15 ms apart. */
async function clearItKeys(rows: number): Promise<void> {
  press('\x15', 'ctrl-u');
  for (let row = 1; row < rows; row++) {
    await sleep(15);
    press('\x7f\x15', 'backspace+ctrl-u');
  }
}

/** When the extra session started: its record is the one whose name says it started then. */
let extraStartedAt = 0;

/**
 * The rest the spec needed: Backspace on an empty box; Clear it's keys on typed-in rows and on one wrapped
 * line; where the paste placeholder starts; a line ending in an `@` word with the space Tower adds; and a
 * line written right after an Esc at an idle box. Two model turns.
 */
async function sessionExtra(): Promise<void> {
  extraStartedAt = Date.now();
  startCodex('extra', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    press('\x7f', 'backspace');
    await sleep(300);
    press('\x7f', 'backspace');
    await sleep(500);
    await snap('backspace-x2-on-empty');

    await writeLine('row one\nrow two\nrow three', null);
    await sleep(600);
    await snap('three-rows-pasted');
    await clearItKeys(3);
    await sleep(600);
    await snap('three-rows-after-clear-it-keys');
    await clearBox('three-rows-left');

    await writeLine('This line is long enough to wrap. '.repeat(9).trimEnd(), null);
    await sleep(600);
    const wrapped = await snap('wrapped-line-pasted');
    await clearItKeys((wrapped.box ?? '').split('\n').length);
    await sleep(600);
    await snap('wrapped-line-after-clear-it-keys');
    await clearBox('wrapped-line-left');

    for (const length of [1000, 1001, 1100]) {
      await writeLine('c'.repeat(length), null);
      await sleep(600);
      await snap(`paste-${length}`);
      await clearBox(`paste-${length}`);
    }

    await waitIdle(800, 60_000);
    raw({ mark: 'turn:at-word' });
    await writeLine('Reply with the single word: mention. Ignore this word: @READ ', null);
    await sleep(800);
    const atWord = await snap('at-word-with-space');
    if (/enter\/tab insert/u.test(atWord.lines.join('\n'))) {
      notes.atWordPopupOpenWithSpace = true;
      await clearBox('at-word-with-space');
    } else {
      notes.atWordPopupOpenWithSpace = false;
      press('\r', 'enter');
      await waitWorking(15_000);
      await snap('at-word-sent');
      await waitIdle(1200, 90_000);
      await snap('at-word-done');
    }

    await waitIdle(800, 60_000);
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-at-idle');
    raw({ mark: 'turn:after-esc' });
    await writeLine('Reply with the single word: after.');
    const started = await waitWorking(15_000);
    await snap('after-esc-sent', started ? 'turn started' : 'no turn seen within 15 s');
    await waitIdle(1200, 90_000);
    await snap('after-esc-done');
    ids.extra = await sessionId('extra');
  } finally {
    await endCodex();
  }
}

/**
 * Which of the image types the page takes (PNG, JPEG, GIF, WebP) Codex attaches when its path is pasted:
 * the JPEG and GIF converted from the probe PNG by macOS's `sips`, the WebP the 1x1 lossless image
 * browsers' feature tests use. No model turn.
 */
async function sessionImages(): Promise<void> {
  startCodex('images', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    const png = writeProbeImage();
    const files: Record<string, string> = { png };
    for (const format of ['jpeg', 'gif']) {
      const to = resolve(CWD, `probe.${format === 'jpeg' ? 'jpg' : format}`);
      execFileSync('/usr/bin/sips', ['-s', 'format', format, png, '--out', to], { stdio: 'ignore' });
      files[format] = to;
    }
    files.webp = resolve(CWD, 'probe.webp');
    writeFileSync(files.webp, Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'));
    for (const [format, path] of Object.entries(files)) {
      await writeLine(path, null);
      const attached = await waitBox((box) => box !== null && /^\[Image #\d+\]$/u.test(box.trim()), 3000);
      await snap(`image-${format}`, attached ? 'attached' : 'not attached within 3 s');
      notes[`image-${format}`] = attached;
      await clearBox(`image-${format}`);
    }
  } finally {
    await endCodex();
  }
}

/** When the early session started: its record is the one whose name says it started then. */
let earlyStartedAt = 0;

/**
 * Esc very early in a turn: once `Working` shows, and 30 ms after the Enter, before it can. Whether Codex
 * puts the prompt back into its box, as Claude Code does when stopped before it answers. Two turns.
 */
async function sessionEarly(): Promise<void> {
  earlyStartedAt = Date.now();
  startCodex('early', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    raw({ mark: 'turn:esc-at-working' });
    await writeLine('Without using any tools, count from 1 to 150, one number per line, and nothing else.');
    const working = await waitWorking(15_000);
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-at-working-600ms', working ? 'Esc as Working showed' : 'Working never showed');
    await sleep(1500);
    await snap('esc-at-working-2s');
    await clearBox('esc-at-working-left');

    await waitIdle(800, 60_000);
    raw({ mark: 'turn:esc-30ms' });
    await writeLine('Without using any tools, count from 1 to 120, one number per line, and nothing else.', null);
    await sleep(PASTE_ENTER_DELAY_MS);
    press('\r', 'enter');
    await sleep(30);
    press('\x1b', 'esc');
    await sleep(600);
    await snap('esc-30ms-600ms');
    await sleep(1500);
    await snap('esc-30ms-2s');
    await clearBox('esc-30ms-left');
    ids.early = await sessionId('early');
  } finally {
    await endCodex();
  }
}

/**
 * A line starting with `/`, pasted and sent as Tower writes every Codex line: a name Codex does not know,
 * then `/new` (a command with no model turn and nothing outside the scratch folder).
 */
async function sessionSlash(): Promise<void> {
  startCodex('slash', 'never');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    // Codex keeps an unknown command in its box with the cursor at its start: which keys empty it.
    const tries: Array<[string, string[]]> = [
      ['ctrl-e+ctrl-u', ['\x05', '\x15']],
      ['ctrl-k', ['\x0b']],
      ['end+ctrl-u', ['\x1b[F', '\x15']],
    ];
    for (const [name, keys] of tries) {
      raw({ mark: `slash-unknown-sent:${name}` });
      await writeLine('/arch-init');
      await sleep(1000);
      await snap(`slash-unknown-after-enter:${name}`);
      for (const [i, key] of keys.entries()) {
        press(key, `${name}#${i + 1}`);
        await sleep(400);
      }
      const after = await snap(`slash-unknown-after-keys:${name}`);
      notes[`emptied-by:${name}`] = after.verdict.clean;
      if (!after.verdict.clean) {
        // Leave it as found for the next try only if empty; else end here, keys sent so far recorded.
        notes.stoppedAt = name;
        return;
      }
    }
    await waitIdle(800, 30_000);
    raw({ mark: 'slash-new-sent' });
    await writeLine('/new');
    await sleep(1500);
    await snap('slash-new-after-enter');
    await waitIdle(800, 30_000);
    await snap('slash-new-settled');
  } finally {
    await endCodex();
  }
}

async function sessionApproval(): Promise<void> {
  startCodex('approval', 'on-request');
  try {
    await waitIdle(1500, 90_000);
    await snap('startup-idle');
    await writeLine('Run the shell command `touch approval-probe.txt` in the current folder. If the sandbox blocks it, request approval to run it outside the sandbox. Do nothing else.');
    const deadline = Date.now() + 60_000;
    let seen = false;
    while (!seen && Date.now() < deadline) {
      await checkScreen(true);
      seen = APPROVAL_RE.test(await viewText());
      if (!seen) await sleep(50);
    }
    notes.approvalSeen = seen;
    await snap('approval', seen ? 'dialog seen: no key sent' : 'no dialog within 60 s');
    await sleep(5000);
    await snap('approval-5s', 'still no key sent');
    notes.probeFileCreated = existsSync(resolve(CWD, 'approval-probe.txt'));
  } finally {
    await endCodex();
  }
}

// ---------------------------------------------------------------------------------------------
// Run, then read only this run's own records.
// ---------------------------------------------------------------------------------------------

let stopped: string | null = null;
try {
  for (const name of SESSIONS) {
    if (name === 'box') await sessionBox();
    else if (name === 'turn') await sessionTurn();
    else if (name === 'approval') await sessionApproval();
    else if (name === 'edges') await sessionEdges();
    else if (name === 'extra') await sessionExtra();
    else if (name === 'images') await sessionImages();
    else if (name === 'early') await sessionEarly();
    else if (name === 'slash') await sessionSlash();
    else throw new Error(`unknown session ${name}`);
  }
} catch (err) {
  stopped = err instanceof Stopped ? err.message : `stopped: ${err instanceof Error ? err.message : String(err)}`;
  console.error(stopped);
} finally {
  await endCodex();
}

/** This run's own record for session `id`: found by its id alone, in Codex's dated folders. */
function copyRecord(name: string, id: string): string[] {
  const root = resolve(process.env.CODEX_HOME ?? resolve(homedir(), '.codex'), 'sessions');
  const copied: string[] = [];
  const today = new Date();
  for (const day of [today, new Date(today.getTime() - 86_400_000)]) {
    const dir = resolve(root, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (!file.startsWith('rollout-') || !(file.endsWith(`-${id}.jsonl`) || file.includes(`-${id}_`))) continue;
      const to = resolve(OUT, `record-${name}${copied.length > 0 ? `-${copied.length}` : ''}.jsonl`);
      copyFileSync(resolve(dir, file), to);
      copied.push(`${file} (${statSync(to).size} bytes)`);
    }
  }
  return copied;
}

/**
 * The extra session's record when its notify id names none (the box session's did not): by file name only,
 * the one record whose name says it started within 10 s of that session's own start.
 */
function extraRecordId(startedAt = extraStartedAt): string | null {
  if (startedAt === 0) return null;
  const root = resolve(process.env.CODEX_HOME ?? resolve(homedir(), '.codex'), 'sessions');
  const day = new Date(startedAt);
  const dir = resolve(root, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
  if (!existsSync(dir)) return null;
  const found: string[] = [];
  for (const file of readdirSync(dir)) {
    const m = /^rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-([0-9a-f-]{36})\.jsonl$/u.exec(file);
    if (!m) continue;
    const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    if (at >= startedAt - 1000 && at <= startedAt + 10_000) found.push(m[7]);
  }
  return found.length === 1 ? found[0] : null;
}

const records: Record<string, string[]> = {};
for (const [name, id] of Object.entries(ids)) if (id) records[name] = copyRecord(name, id);
if (SESSIONS.includes('extra') && (records.extra ?? []).length === 0) {
  const id = extraRecordId();
  notes.extraRecordByName = id !== null;
  if (id !== null) records.extra = copyRecord('extra', id);
}
if (SESSIONS.includes('early') && (records.early ?? []).length === 0) {
  const id = extraRecordId(earlyStartedAt);
  notes.earlyRecordByName = id !== null;
  if (id !== null) records.early = copyRecord('early', id);
}

const leftRunning = codexPids().filter((pid) => !codexBefore.has(pid));
const summary = {
  spec: 2414,
  codexVersion: version,
  model: MODEL,
  sessions: SESSIONS,
  stopped,
  codexSeconds: Math.round(codexMs / 1000),
  strays: strays.length,
  codexProcessesLeft: leftRunning.length,
  ids,
  records,
  notes,
  scratchFolder: CWD,
};
writeFileSync(resolve(OUT, 'results.json'), JSON.stringify({ summary, snaps }, null, 2) + '\n');
removeScratch();
console.log(JSON.stringify(summary, null, 2));
process.exit(0);
