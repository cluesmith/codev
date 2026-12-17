/**
 * Issue #2427 — does a real codex leave a message Tower wrote on its input line?
 *
 * Drives a real codex under node-pty in an empty scratch folder and writes each frame with
 * Tower's own write edge (`submitMessagePaced`, with the strategy Tower picks for codex, or with
 * `--write plain` the short-frame plain write Tower used before this issue), so the bytes and their
 * timing are exactly what Tower sends. It then watches codex's input box through the render gate's
 * own reader (`readInputBox` over a `SessionScreen` mirror) and reports, per trial, whether the
 * frame left the line after its Enter, and whether it came back onto it. No Tower, no shellper, no
 * mailbox.
 *
 * Three scenarios, one per explanation the issue leaves open:
 *
 *   --scenario short     Idle codex. A SHORT frame (at most 256 bytes, under 4 lines). Before this
 *                        issue Tower wrote it as plain text with Enter 50 ms later, and codex turns
 *                        an Enter within 120 ms of fast plain typing into a newline. One codex for
 *                        all trials; a frame left on the line is submitted by a person's Enter
 *                        before the next trial (counted in the result as `cleanup`).
 *
 *   --scenario esc       A turn is running. A long frame plus Enter goes in mid-turn, then Esc as a
 *                        person would press it. Does the frame come back onto the line?
 *
 *   --scenario turn-end  A short turn is ending. A long frame plus Enter goes in as the turn's last
 *                        line appears, a little later each trial, and the turn ends normally. Does
 *                        the frame come back onto the line?
 *
 * In `esc` and `turn-end` each trial has a codex of its own, started for it and ended after it, so
 * no key is needed to clear a line between trials. The only keys a person sends there are the ones
 * the scenario is about: the prompt that starts the turn and its Enter, and in `esc` the Esc.
 *
 * Terms the owner set for running it (Attention item main-365): codex started only in the scratch
 * folder this makes; no login, logout or config change; nothing read in codex's own folder. Any
 * dialog (an update, a sign-in, a trust question, an approval) ENDS the run with no key sent.
 *
 * CONFINEMENT. The codex under test must not be able to act as anyone. The first full run did not
 * confine it: given this session's environment, `afx` on its PATH and approvals off, it answered
 * each trial frame's reply line by running `afx send` itself, under the builder's identity. So
 * this checks, before EVERY codex it starts, and refuses to start one otherwise:
 *   - its environment is a short allow-list (home, user, locale, temp): no CODEV_*, AFX, shellper,
 *     Tower or other agent names;
 *   - its PATH is a scratch bin holding only `node` (codex's launcher is a node script) and `codex`,
 *     then the system folders, so no codev command (`afx`, `codev`, `porch`, `consult`) is on it.
 *     Both are checked by a shell started exactly as codex is (same environment, same folder);
 *   - its folder is in no repository: no `.git`, `AGENTS.md` or `.codex` in it or any folder above
 *     it, so codex reads no project instructions or skills of ours;
 *   - it runs `--sandbox read-only --ask-for-approval never`, never with the bypass flag: any
 *     command it runs is sandboxed, with no writes and no network;
 *   - the trial frame has Tower's header shape, size and line count, but is not a message: it has
 *     no sender, nothing to answer, no command to run, and no reply line.
 * `--check-only` runs those checks and exits without starting codex. Do not loosen any of them to
 * make a run go: the run stops instead.
 *
 * Two per-run overrides, neither a config change: `-c model_reasoning_effort="low"` for cost, and
 * `-c check_for_update_on_startup=false`, without which 0.177.4 opened on its update question.
 *
 * Usage (from packages/codev, after `pnpm build`):
 *   node --experimental-strip-types scripts/bugfix-2427-codex-strand-harness.mts \
 *     --scenario short --trials 10 [--write plain|tower] [--out <dir>] [--raw-dir <dir>] [--check-only]
 *
 * Output: `<out>/<scenario>-<write>-<timestamp>/{summary.md,results.json}`: version, counts and
 * per-trial shapes only, never screen text. The raw byte log (which shows the scratch path and the
 * account's status line) goes to `--raw-dir`, outside the repository, when given.
 */

import { spawn as spawnPty, type IPty } from 'node-pty';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, appendFileSync, realpathSync, symlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';

import { ptyCommand } from '../dist/lib/pty-command.js';
import { submitMessagePaced, writeStrategyForApp, isLongFrame, BRACKETED_PASTE } from '../dist/agent-farm/servers/message-write.js';
import { SessionScreen } from '../dist/terminal/session-screen.js';
import { classifyBuffer, readInputBox, bufferLines } from '../dist/agent-farm/servers/render-gate.js';
import { CODEX_PROFILE } from '../dist/agent-farm/servers/gate-profiles.js';
import { echoNeedle, normalizeForEcho } from '../dist/agent-farm/servers/mailbox-delivery.js';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const SCENARIO = arg('scenario', 'short');
if (!['short', 'esc', 'turn-end'].includes(SCENARIO)) throw new Error(`unknown --scenario ${SCENARIO} (short | esc | turn-end)`);
const WRITE = arg('write', 'tower');
if (!['plain', 'tower'].includes(WRITE)) throw new Error(`unknown --write ${WRITE} (plain | tower)`);
/** `tower`: what Tower writes to codex now. `plain`: before Issue #2427, a short frame as plain typing. */
const STRATEGY = WRITE === 'tower' ? writeStrategyForApp('codex') : BRACKETED_PASTE;
const TRIALS = Number(arg('trials', SCENARIO === 'short' ? '10' : '5'));
const OUT_ROOT = resolve(arg('out', '../../codev/evidence/2427-codex-strand'));
const RAW_DIR = process.argv.includes('--raw-dir') ? resolve(arg('raw-dir', '')) : null;
const CHECK_ONLY = process.argv.includes('--check-only');
const COLS = 120;
const ROWS = 40;
const TUI_ARGS = [
  '--sandbox', 'read-only',
  '--ask-for-approval', 'never',
  '-c', 'model_reasoning_effort="low"',
  '-c', 'check_for_update_on_startup=false',
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Confinement: checked before every codex this starts.
// ---------------------------------------------------------------------------------------------

const CWD = realpathSync(mkdtempSync(resolve(tmpdir(), 'bugfix-2427-codex-')));
/** The only names codex's environment carries: its sign-in lives under HOME. */
const ENV_ALLOW = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TZ'];
/** Names that would let a process act as a codev agent, find Tower, or reach another agent. */
const IDENTITY_NAME = /^(CODEV|AFX|AGENT_FARM|SHELLPER|TOWER|PORCH|CLAUDE|ANTHROPIC|GEMINI)/i;
const CODEV_COMMANDS = ['afx', 'codev', 'porch', 'consult'];
/** What would make codex treat a folder above its own as a project, with instructions to read. */
const PROJECT_MARKERS = ['.git', 'AGENTS.md', '.codex'];

/** A scratch bin beside the folder with only `node` and `codex`. */
const BIN = `${CWD}-bin`;
mkdirSync(BIN);
symlinkSync(process.execPath, resolve(BIN, 'node'));
symlinkSync(realpathSync(execSync('command -v codex', { encoding: 'utf8', shell: '/bin/sh' }).trim()), resolve(BIN, 'codex'));

const env: Record<string, string> = {};
for (const name of ENV_ALLOW) if (process.env[name] !== undefined) env[name] = process.env[name]!;
for (const [name, value] of Object.entries(process.env)) if (/^LC_/.test(name) && value !== undefined) env[name] = value;
env.PATH = `${BIN}:/usr/bin:/bin:/usr/sbin:/sbin`;
env.TERM = 'xterm-256color';

function confinementProblems(): string[] {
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
  if (!TUI_ARGS.includes('read-only') || !TUI_ARGS.includes('never') || TUI_ARGS.some((a) => /bypass|full-auto|danger/i.test(a))) {
    problems.push('codex is not sandboxed read-only');
  }
  return problems;
}

function assertConfined(): void {
  const problems = confinementProblems();
  if (problems.length > 0) {
    console.error(`refusing to start codex: ${problems.join('; ')}`);
    process.exit(2);
  }
}

assertConfined();
console.log(`confinement checked: no ${CODEV_COMMANDS.join('/')} on PATH, no identity names, no project above, sandbox read-only`);
if (CHECK_ONLY) process.exit(0);

let version = 'unknown';
try { version = execFileSync(resolve(BIN, 'codex'), ['--version'], { cwd: CWD, env, encoding: 'utf8' }).trim(); } catch { /* recorded as unknown */ }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const OUT = resolve(OUT_ROOT, `${SCENARIO}-${WRITE}-${stamp}`);
mkdirSync(OUT, { recursive: true });
const RAW = RAW_DIR ? resolve(RAW_DIR, `bugfix-2427-${SCENARIO}-${WRITE}-${stamp}.raw`) : null;
if (RAW) { mkdirSync(RAW_DIR!, { recursive: true }); writeFileSync(RAW, ''); }

// ---------------------------------------------------------------------------------------------
// One codex under test.
// ---------------------------------------------------------------------------------------------

let pty: IPty | null = null;
let screen = new SessionScreen(COLS, ROWS);
let lastDataAt = Date.now();
let exited = true;
const strays: number[] = [];

function startCodex(): void {
  assertConfined();
  const launch = ptyCommand(resolve(BIN, 'codex'), TUI_ARGS, env);
  screen = new SessionScreen(COLS, ROWS);
  exited = false;
  lastDataAt = Date.now();
  const started = spawnPty(launch.file, launch.args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: CWD, env });
  started.onData((d: string) => {
    lastDataAt = Date.now();
    screen.feed(d);
    if (RAW) appendFileSync(RAW, d);
  });
  started.onExit(() => { exited = true; });
  pty = started;
}

/** The pids of a process and everything under it. */
function processTree(root: number): number[] {
  const rows = execSync('ps -A -o pid=,ppid=', { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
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

/** End codex with one SIGTERM and record anything of it still running after five seconds. */
async function endCodex(): Promise<void> {
  if (pty === null) return;
  const tree = exited ? [] : processTree(pty.pid);
  if (!exited) pty.kill('SIGTERM');
  for (let i = 0; i < 50 && tree.some(alive); i++) await sleep(100);
  strays.push(...tree.filter(alive));
  pty = null;
}

/** The structural session Tower's write edge needs: its own bytes never count as a person's input. */
const session = { id: `harness-2427-${process.pid}`, inputSeq: 0, write: (d: string) => { pty?.write(d); return pty !== null; } };
/** Bytes a PERSON sends: the prompt that starts a turn and its Enter, an Esc, a cleanup Enter. */
const typeAsHuman = (d: string) => pty?.write(d);

async function viewport(): Promise<{ text: string; box: string | null; clean: boolean }> {
  const { term, cols, rows } = await screen.read();
  return {
    text: bufferLines(term).slice(-rows).join('\n'),
    box: readInputBox(term, rows, CODEX_PROFILE),
    clean: classifyBuffer(term, cols, rows, CODEX_PROFILE).clean,
  };
}

/** codex's line while a turn runs: `• Working (2s • esc to interrupt)`. */
const WORKING_RE = /esc to interrupt/i;
/**
 * Anything that asks a person something. The run ENDS on it with no key sent (the owner's terms):
 * an update offer, a sign-in, a trust question, an approval.
 */
const DIALOG_RE = /Update (now|available)|Sign in|Log in with|Do you trust|Press enter to continue|Allow command|Approve/i;
/** codex marks a warning in its transcript with this glyph. */
const WARNING_RE = /⚠/g;

class DialogSeen extends Error {}

async function checkNoDialog(): Promise<void> {
  if (DIALOG_RE.test((await viewport()).text)) throw new DialogSeen('codex showed a dialog; ended with no key sent');
}

/** Idle: no turn running, the screen quiet for `quietMs`, and the gate reading an empty input box. */
async function waitIdle(quietMs: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exited) throw new Error('codex exited');
    await checkNoDialog();
    const v = await viewport();
    if (!WORKING_RE.test(v.text) && Date.now() - lastDataAt >= quietMs && v.clean) return;
    if (Date.now() > deadline) throw new Error('timeout waiting for idle');
    await sleep(50);
  }
}

async function waitWorking(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await checkNoDialog();
    if (WORKING_RE.test((await viewport()).text)) return true;
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
}

/** A person types a prompt and submits it (the Enter well clear of codex's 120 ms window). */
async function startTurn(prompt: string): Promise<boolean> {
  typeAsHuman(prompt);
  await sleep(400);
  typeAsHuman('\r');
  return waitWorking(20_000);
}

interface Trial { n: number; token: string; frame: string; needle: string }

/**
 * A frame with Tower's shape (a `### [` header line, the body, a `#` footer line: the line count and
 * byte size Tower's write strategy goes by) that is not a message: no sender, nothing to answer, no
 * command to run, no reply line. A short one is at most 256 bytes; a long one is over it.
 */
function makeTrial(n: number, long: boolean): Trial {
  const token = `T2427-${SCENARIO}-${n}-${randomBytes(3).toString('hex')}`;
  const header = `### [INPUT-LINE TEST ${token} | ${new Date().toISOString()}] ###`;
  let body = 'Not a message: there is nothing to answer here and nothing to do. Run no command.';
  if (long) {
    const filler = 'This text only checks whether a line of input is taken; it asks for no work and no reply.';
    while (Buffer.byteLength(body) < 380) body += ` ${filler}`;
  }
  const frame = `${header}\n${body}\n${'#'.repeat(31)}`;
  if (isLongFrame(frame) !== long) throw new Error(`trial frame is ${long ? 'not ' : ''}long`);
  return { n, token, frame, needle: echoNeedle(frame) };
}

async function write(t: Trial): Promise<void> {
  const res = await submitMessagePaced(session, t.frame, false, () => null, undefined, STRATEGY);
  if (res.status !== 'written') throw new Error(`write ${res.status}`);
}

/** Is the frame's header on codex's input line right now? `null` when no input box is on screen. */
async function onLine(t: Trial): Promise<boolean | null> {
  const { box } = await viewport();
  return box === null ? null : normalizeForEcho(box).includes(t.needle);
}

interface Watch { seenAt: number | null; leftAt: number | null; backAt: number | null; onLineAtEnd: boolean | null; working: boolean; warning: boolean }

/**
 * Watch the input line for `ms` and describe it by transitions: when the frame was first seen on
 * it, when it left, and whether it came back. Times are ms from the start of the watch.
 */
async function watchLine(t: Trial, ms: number, seenAlready = false): Promise<Watch> {
  const start = Date.now();
  let seenAt: number | null = null;
  let leftAt: number | null = null;
  let backAt: number | null = null;
  let last: boolean | null = seenAlready ? false : null;
  let left = seenAlready;
  let working = false;
  let warning = false;
  const warningsAtStart = ((await viewport()).text.match(WARNING_RE) ?? []).length;
  while (Date.now() - start < ms) {
    await checkNoDialog();
    const v = await viewport();
    if (WORKING_RE.test(v.text)) working = true;
    if ((v.text.match(WARNING_RE) ?? []).length > warningsAtStart) warning = true;
    const now = v.box === null ? null : normalizeForEcho(v.box).includes(t.needle);
    const at = Date.now() - start;
    if (now === true && seenAt === null) seenAt = at;
    if (now === false && last === true && leftAt === null) { leftAt = at; left = true; }
    if (now === true && left && backAt === null && last === false) backAt = at;
    if (now !== null) last = now;
    await sleep(40);
  }
  return { seenAt, leftAt, backAt, onLineAtEnd: last, working, warning };
}

interface Result {
  n: number;
  frameBytes: number;
  shortFrame: boolean;
  /** Did the frame leave the input line after Tower's Enter? */
  leftAfterEnter: boolean;
  /** Did it come back onto the line after leaving it? */
  cameBack: boolean;
  /** Was it on the line when the trial's watch ended? */
  onLineAtEnd: boolean | null;
  /** Was a turn running when the frame was written? */
  turnRunningAtWrite: boolean | null;
  /** turn-end: ms after the turn's last line appeared that the frame was written. */
  writeOffsetMs: number | null;
  /** A warning appeared during the trial. */
  warningShown: boolean;
  /** The keys a person sent in this trial, beyond starting a turn. */
  personKeys: string[];
}

const results: Result[] = [];

async function trialShort(n: number): Promise<Result> {
  await waitIdle(800, 120_000);
  const t = makeTrial(n, false);
  await write(t);
  const w = await watchLine(t, 3000);
  const personKeys: string[] = [];
  if (w.onLineAtEnd === true) {
    // Left on the line: a person's Enter, well after the window, submits it before the next trial.
    await sleep(300);
    typeAsHuman('\r');
    personKeys.push('Enter (cleanup: submitted the frame left on the line)');
  }
  return {
    n, frameBytes: Buffer.byteLength(t.frame), shortFrame: true,
    leftAfterEnter: w.leftAt !== null, cameBack: w.backAt !== null, onLineAtEnd: w.onLineAtEnd,
    turnRunningAtWrite: false, writeOffsetMs: null, warningShown: w.warning, personKeys,
  };
}

async function trialEsc(n: number): Promise<Result> {
  startCodex();
  try {
    await waitIdle(1500, 90_000);
    if (!(await startTurn('Without using any tools, count from 1 to 40, one number per line.'))) throw new Error('no turn started');
    await sleep(1000);
    const t = makeTrial(n, true);
    const running = WORKING_RE.test((await viewport()).text);
    await write(t);
    const before = await watchLine(t, 1500);
    typeAsHuman('\x1b');
    const after = await watchLine(t, 6000, before.leftAt !== null || before.onLineAtEnd === false);
    return {
      n, frameBytes: Buffer.byteLength(t.frame), shortFrame: false,
      leftAfterEnter: before.leftAt !== null || (before.seenAt === null && before.onLineAtEnd === false),
      cameBack: before.backAt !== null || after.seenAt !== null,
      onLineAtEnd: after.onLineAtEnd,
      turnRunningAtWrite: running, writeOffsetMs: null, warningShown: before.warning || after.warning,
      personKeys: ['Esc (the scenario: interrupt the turn)'],
    };
  } finally {
    await endCodex();
  }
}

/** The turn's last line, `12` on a row of its own in the transcript. */
const LAST_LINE_RE = /^\s*(?:•\s*)?12\s*$/m;

async function trialTurnEnd(n: number): Promise<Result> {
  startCodex();
  try {
    await waitIdle(1500, 90_000);
    if (!(await startTurn('Without using any tools, count from 1 to 12, one number per line, and nothing else.'))) throw new Error('no turn started');
    const deadline = Date.now() + 60_000;
    for (;;) {
      await checkNoDialog();
      const v = await viewport();
      if (LAST_LINE_RE.test(v.text) || !WORKING_RE.test(v.text)) break;
      if (Date.now() > deadline) throw new Error('the turn never reached its last line');
      await sleep(20);
    }
    // Sweep the turn's end: each trial writes a little later after the last line appeared.
    const offset = (n - 1) * 150;
    await sleep(offset);
    const running = WORKING_RE.test((await viewport()).text);
    const t = makeTrial(n, true);
    await write(t);
    const w = await watchLine(t, 10_000);
    return {
      n, frameBytes: Buffer.byteLength(t.frame), shortFrame: false,
      leftAfterEnter: w.leftAt !== null || (w.seenAt === null && w.onLineAtEnd === false),
      cameBack: w.backAt !== null, onLineAtEnd: w.onLineAtEnd,
      turnRunningAtWrite: running, writeOffsetMs: offset, warningShown: w.warning, personKeys: [],
    };
  } finally {
    await endCodex();
  }
}

let stopped: string | null = null;
try {
  if (SCENARIO === 'short') {
    startCodex();
    await waitIdle(1500, 90_000);
  }
  for (let n = 1; n <= TRIALS; n++) {
    const r = SCENARIO === 'short' ? await trialShort(n) : SCENARIO === 'esc' ? await trialEsc(n) : await trialTurnEnd(n);
    results.push(r);
    console.log(JSON.stringify(r));
  }
  if (SCENARIO === 'short') await waitIdle(800, 120_000);
} catch (err) {
  stopped = err instanceof DialogSeen ? err.message : `stopped: ${err instanceof Error ? err.message : String(err)}`;
  console.error(stopped);
} finally {
  await endCodex();
  if (strays.length > 0) console.error(`still running after one SIGTERM: ${strays.join(', ')}`);
}

const count = (f: (r: Result) => boolean) => results.filter(f).length;
const summary = {
  issue: 2427,
  scenario: SCENARIO,
  write: WRITE,
  codexVersion: version,
  trialsRun: results.length,
  trialsAsked: TRIALS,
  leftLineAfterEnter: count((r) => r.leftAfterEnter),
  cameBackOntoLine: count((r) => r.cameBack),
  onLineAtEnd: count((r) => r.onLineAtEnd === true),
  warningsShown: count((r) => r.warningShown),
  personKeysBeyondTurnStart: [...new Set(results.flatMap((r) => r.personKeys))],
  stopped,
  strays: strays.length,
};
writeFileSync(resolve(OUT, 'results.json'), JSON.stringify({ summary, results }, null, 2) + '\n');
writeFileSync(
  resolve(OUT, 'summary.md'),
  [
    `# Issue #2427: ${SCENARIO}, ${WRITE === 'tower' ? "Tower's write" : 'plain short-frame write (before the fix)'}`,
    '',
    `${version}; ${results.length} of ${TRIALS} trials run${stopped ? ` (${stopped})` : ''}.`,
    '',
    `- left the input line after Tower's Enter: ${summary.leftLineAfterEnter} of ${results.length}`,
    `- came back onto the input line: ${summary.cameBackOntoLine} of ${results.length}`,
    `- on the input line when the trial ended: ${summary.onLineAtEnd} of ${results.length}`,
    `- a warning appeared during the trial: ${summary.warningsShown} of ${results.length}`,
    `- keys a person sent beyond starting a turn: ${summary.personKeysBeyondTurnStart.join('; ') || 'none'}`,
    `- processes left running after one SIGTERM: ${summary.strays}`,
    '',
  ].join('\n'),
);
console.log(JSON.stringify(summary));
process.exit(0);
