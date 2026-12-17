/**
 * Issue #2427 — does the after-Enter check answer TRUE on a real Claude Code delivery that did submit?
 *
 * The check (`confirmSubmittedOnScreen`) runs after every delivery with an Enter, for every app, and
 * Claude Code is nearly every agent. If it answered `false` for a Claude delivery that did submit,
 * every message would be reported `not-submitted`. This shows it, on a real Claude Code under
 * node-pty, through the PRODUCTION delivery path: `deliverAgentMail` over a scratch sqlite mailbox,
 * with `makeDeliveryPorts`' own classify, composer fingerprint, paced write (Claude's strategy),
 * echo watch and after-Enter check, and Claude's gate profile. The harness supplies only the
 * terminal, the session lookup and the notices. No Tower, no shellper.
 *
 * Rows (each trial is one delivery of a frame that is not a message):
 *   1  idle, a SHORT frame (the plain write path, unchanged);
 *   2  idle, a LONG frame (a bracketed paste);
 *   3  mid-turn, short and long: a person's prompt keeps a long turn running and Claude queues the
 *      frame. Does the queued text leave the region `readInputBox` reads within the check's 1.2 s?
 *   4  idle, short and long, with a full redraw (a pty resize) landing AT Tower's Enter, or 150 ms
 *      after it, inside the check's window;
 *   before  idle, short and long, with the after-Enter check absent, as before this issue: the
 *      sender's wait then, against rows 1 and 2 now.
 *
 * Whether a frame was really taken is judged apart from the check: once Claude is idle again, its
 * input box is empty and its last rows hold neither the frame's token nor a paste placard, and
 * Claude went on with it (a turn ran after the write, or the frame showed as queued and then left
 * the queue, or its token is in the transcript).
 *
 * Terms the architect set (main, 2026-12-17): a real Claude Code, the existing login used as it is,
 * never `/login`; model by `--model`, the cheapest; a folder this harness has just created, empty
 * and in no repository. The ONE question it answers is Claude Code's folder-trust question for that
 * folder, recognised by its own words on the screen (one Down to its `Yes, I trust this folder`, read
 * back, then Enter). Any other dialog, and any account, limit,
 * login or another-account screen, ENDS the run with no key sent. Counts only in the evidence.
 *
 * CONFINEMENT, checked before Claude starts, which refuses to start otherwise:
 *   - this process runs with CODEV_AGENT_FARM_DIR and SHELLPER_SOCKET_DIR inside `--scratch`, and
 *     with no other CODEV, AFX or TOWER name; Tower's modules are loaded only after that check;
 *   - Claude's environment is a short allow-list (home, user, locale, temp) plus
 *     DISABLE_AUTOUPDATER=1 (no download during the run): no CLAUDE*, CODEV*, ANTHROPIC* or agent
 *     names, so not this session's messaging socket either;
 *   - its PATH is a scratch bin holding only `claude`, then the system folders: no `afx`, `codev`,
 *     `porch` or `consult`. Both are checked by a shell started exactly as Claude is;
 *   - its folder is new and empty, with no `.git`, `CLAUDE.md`, `.claude`, `AGENTS.md` or `.codex`
 *     in it or any folder above it;
 *   - it runs `--safe-mode` (no CLAUDE.md, skills, plugins, hooks, MCP servers or commands),
 *     `--tools ""` (no tools at all) and `--strict-mcp-config`, in the default permission mode,
 *     never a bypass;
 *   - the trial frame has Tower's header shape, size and line count, but no sender, nothing to
 *     answer, no command to run and no reply line.
 * `--check-only` runs those checks and exits without starting Claude.
 *
 * Usage (from packages/codev, after `pnpm build`), with a clean environment:
 *   env -i HOME=… USER=… PATH=… CODEV_AGENT_FARM_DIR=<scratch>/af SHELLPER_SOCKET_DIR=<scratch>/sock \
 *     node --experimental-strip-types scripts/bugfix-2427-claude-submit-harness.mts \
 *     --scratch <scratch> [--trials 5] [--out <dir>] [--raw-dir <dir>] [--check-only]
 *
 * Output: `<out>/<timestamp>/{summary.md,results.json}`: version, counts, times and per-trial shapes,
 * never screen text. The raw byte log (it shows the scratch path and the account's banner) goes to
 * `--raw-dir`, outside the repository, when given.
 */

import { spawn as spawnPty, type IPty } from 'node-pty';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, appendFileSync, realpathSync, symlinkSync, readdirSync } from 'node:fs';
import { dirname, resolve, basename, sep } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

function refuse(why: string): never {
  console.error(`refusing to start claude: ${why}`);
  process.exit(2);
}

// ---------------------------------------------------------------------------------------------
// This process: scratch agent-farm folders, before any of Tower's modules load.
// ---------------------------------------------------------------------------------------------

if (!process.argv.includes('--scratch')) refuse('--scratch <dir> is required');
const SCRATCH = realpathSync(resolve(arg('scratch', '')));
const inside = (p: string) => { const r = realpathSync(p); return r === SCRATCH || r.startsWith(SCRATCH + sep); };
for (const name of ['CODEV_AGENT_FARM_DIR', 'SHELLPER_SOCKET_DIR']) {
  const value = process.env[name];
  if (!value || !existsSync(value) || !inside(value)) refuse(`${name} must name an existing folder inside --scratch`);
}
const realAgentFarm = resolve(homedir(), '.agent-farm');
if (SCRATCH === realAgentFarm || SCRATCH.startsWith(realAgentFarm + sep)) refuse('--scratch is inside the real agent-farm folder');
for (const name of Object.keys(process.env)) {
  if (/^(CODEV|AFX|TOWER|AGENT_FARM)/i.test(name) && name !== 'CODEV_AGENT_FARM_DIR') refuse(`${name} is in this process's environment`);
}

const TRIALS = Number(arg('trials', '5'));
const OUT_ROOT = resolve(arg('out', '../../codev/evidence/2427-claude-submit'));
const RAW_DIR = process.argv.includes('--raw-dir') ? resolve(arg('raw-dir', '')) : null;
const CHECK_ONLY = process.argv.includes('--check-only');
const COLS = 120;
const ROWS = 40;
const TUI_ARGS = ['--safe-mode', '--tools', '', '--strict-mcp-config', '--model', 'haiku'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Confinement of the Claude under test.
// ---------------------------------------------------------------------------------------------

const CWD = realpathSync(mkdtempSync(resolve(SCRATCH, 'claude-subject-')));
const ENV_ALLOW = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TMPDIR', 'TZ'];
const IDENTITY_NAME = /^(CODEV|AFX|AGENT_FARM|SHELLPER|TOWER|PORCH|CLAUDE|ANTHROPIC|GEMINI|OPENAI|CODEX)/i;
const CODEV_COMMANDS = ['afx', 'codev', 'porch', 'consult'];
const PROJECT_MARKERS = ['.git', 'CLAUDE.md', '.claude', 'AGENTS.md', '.codex'];

const BIN = `${CWD}-bin`;
mkdirSync(BIN);
const CLAUDE_BINARY = realpathSync(execSync('command -v claude', { encoding: 'utf8', shell: '/bin/sh' }).trim());
symlinkSync(CLAUDE_BINARY, resolve(BIN, 'claude'));

const env: Record<string, string> = {};
for (const name of ENV_ALLOW) if (process.env[name] !== undefined) env[name] = process.env[name]!;
for (const [name, value] of Object.entries(process.env)) if (/^LC_/.test(name) && value !== undefined) env[name] = value;
env.PATH = `${BIN}:/usr/bin:/bin:/usr/sbin:/sbin`;
env.TERM = 'xterm-256color';
env.DISABLE_AUTOUPDATER = '1';

function confinementProblems(): string[] {
  const problems: string[] = [];
  const probe = execFileSync(
    '/bin/sh',
    ['-c', `for c in ${CODEV_COMMANDS.join(' ')}; do command -v "$c" >/dev/null && echo "FOUND $c"; done; env`],
    { cwd: CWD, env, encoding: 'utf8' },
  );
  for (const line of probe.split('\n')) {
    if (line.startsWith('FOUND ')) problems.push(`${line.slice(6)} is on claude's PATH`);
    const name = line.split('=', 1)[0];
    if (line.includes('=') && IDENTITY_NAME.test(name)) problems.push(`${name} is in claude's environment`);
  }
  for (let dir = CWD; ; dir = dirname(dir)) {
    for (const marker of PROJECT_MARKERS) if (existsSync(resolve(dir, marker))) problems.push(`${marker} in ${dir === CWD ? 'its folder' : 'a folder above it'}`);
    if (dirname(dir) === dir) break;
  }
  if (readdirSync(CWD).length !== 0) problems.push('its folder is not empty');
  const tools = TUI_ARGS.indexOf('--tools');
  if (!TUI_ARGS.includes('--safe-mode') || tools === -1 || TUI_ARGS[tools + 1] !== '' || !TUI_ARGS.includes('--strict-mcp-config')) {
    problems.push('claude is not in safe mode with no tools');
  }
  if (TUI_ARGS.some((a) => /bypass|danger|skip-permissions|permission-mode/i.test(a))) problems.push('claude would run with a permission bypass');
  return problems;
}

function assertConfined(): void {
  const problems = confinementProblems();
  if (problems.length > 0) refuse(problems.join('; '));
}

assertConfined();
console.log(`confinement checked: no ${CODEV_COMMANDS.join('/')} on PATH, no identity names, a new empty folder in no project, safe mode, no tools`);
if (CHECK_ONLY) process.exit(0);

// Tower's modules, now that this process's agent-farm folders are known to be scratch.
const { SessionScreen } = await import('../dist/terminal/session-screen.js');
const { classifyBuffer, readInputBox, bufferLines } = await import('../dist/agent-farm/servers/render-gate.js');
const { CLAUDE_PROFILE } = await import('../dist/agent-farm/servers/gate-profiles.js');
const { deliverAgentMail } = await import('../dist/agent-farm/servers/mailbox-delivery.js');
const { makeDeliveryPorts } = await import('../dist/agent-farm/servers/mailbox-wiring.js');
const { isLongFrame } = await import('../dist/agent-farm/servers/message-write.js');
const { GLOBAL_SCHEMA } = await import('../dist/agent-farm/db/schema.js');
const mailbox = await import('../dist/agent-farm/db/mailbox.js');
const { ptyCommand } = await import('../dist/lib/pty-command.js');
const Database = (await import('better-sqlite3')).default;

let version = 'unknown';
try { version = execFileSync(resolve(BIN, 'claude'), ['--version'], { cwd: CWD, env, encoding: 'utf8' }).trim(); } catch { /* recorded as unknown */ }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const OUT = resolve(OUT_ROOT, stamp);
mkdirSync(OUT, { recursive: true });
const RAW = RAW_DIR ? resolve(RAW_DIR, `bugfix-2427-claude-${stamp}.raw`) : null;
if (RAW) { mkdirSync(RAW_DIR!, { recursive: true }); writeFileSync(RAW, ''); }

// ---------------------------------------------------------------------------------------------
// The Claude under test, and the session the production delivery path sees.
// ---------------------------------------------------------------------------------------------

let pty: IPty | null = null;
let screen = new SessionScreen(COLS, ROWS);
let cols = COLS;
let lastDataAt = Date.now();
let bytesWritten = 0;
let inputSeq = 0;
let lastInputAt = 0;
let exited = true;
/** Row 4: run once, as Tower's Enter is written. */
let onEnter: (() => void) | null = null;

/**
 * Structurally a `PtySession`: `inputSeq` / `lastInputAt` move only for a PERSON's keys, so a
 * delivery's own bytes never trip the gate's input signal, as in Tower.
 */
const session = {
  id: `harness-2427-claude-${process.pid}`,
  get bytesWritten() { return bytesWritten; },
  get lastDataAt() { return lastDataAt; },
  get inputSeq() { return inputSeq; },
  get lastInputAt() { return lastInputAt; },
  get info() { return { cols, rows: ROWS }; },
  command: 'claude',
  launchArgs: TUI_ARGS,
  cwd: CWD,
  writable: true,
  write: (d: string) => {
    if (d === '\r' && onEnter) { const at = onEnter; onEnter = null; at(); }
    pty?.write(d);
    return pty !== null;
  },
  get gateScreen() { return screen; },
};

/** A PERSON's keys: the prompt that starts a turn, its Enter, the one trust answer, a cleanup Enter. */
function typeAsHuman(d: string): void {
  inputSeq++;
  lastInputAt = Date.now();
  pty?.write(d);
}

/** A full redraw, as a viewer's resize causes one: the pty and Tower's screen copy together. */
function resize(): void {
  cols = cols === COLS ? COLS - 4 : COLS;
  pty?.resize(cols, ROWS);
  screen.resize(cols, ROWS);
}

function startClaude(): void {
  assertConfined();
  const launch = ptyCommand(resolve(BIN, 'claude'), TUI_ARGS, env);
  exited = false;
  const started = spawnPty(launch.file, launch.args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: CWD, env });
  started.onData((d: string) => {
    lastDataAt = Date.now();
    bytesWritten += Buffer.byteLength(d, 'utf8');
    screen.feed(d);
    if (RAW) appendFileSync(RAW, d);
  });
  started.onExit(() => { exited = true; });
  pty = started;
}

function processTree(root: number): number[] {
  const rows = execSync('ps -A -o pid=,ppid=', { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const tree = [root];
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (tree.includes(ppid) && !tree.includes(pid)) { tree.push(pid); grew = true; }
  }
  return tree;
}
function alive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

const strays: number[] = [];
/** End Claude with one SIGTERM; record anything of it still running five seconds later. */
async function endClaude(): Promise<void> {
  if (pty === null) return;
  const tree = exited ? [] : processTree(pty.pid);
  if (!exited) pty.kill('SIGTERM');
  for (let i = 0; i < 50 && tree.some(alive); i++) await sleep(100);
  strays.push(...tree.filter(alive));
  pty = null;
}

async function viewport(): Promise<{ text: string; box: string | null; clean: boolean; lastRows: string }> {
  const { term, cols: c, rows } = await screen.read();
  const lines = bufferLines(term).slice(-rows);
  return {
    text: lines.join('\n'),
    box: readInputBox(term, rows, CLAUDE_PROFILE),
    clean: classifyBuffer(term, c, rows, CLAUDE_PROFILE).clean,
    lastRows: lines.slice(-6).join('\n'),
  };
}
async function wholeBuffer(): Promise<string[]> {
  const { term } = await screen.read();
  return bufferLines(term);
}

/** The screen as of the last sample, for the synchronous reads around a write. */
let latestText = '';
const sampler = setInterval(() => { void viewport().then((v) => { latestText = v.text; }).catch(() => {}); }, 40);

/**
 * "A turn is running" (measured on claude 2.1.266 for #1664): no `esc to interrupt` there, but a
 * parenthesised elapsed counter on the working line, `✽ Bunning… (17s · ↓ 1.2k tokens)`. A union,
 * because a detector that silently matches nothing is the failure mode.
 */
const WORKING_RE = /esc to interrupt|\((?:\d+m\s+)?\d+s\s+[·•]/i;
/** Claude's hint while messages wait for the turn to end. */
const QUEUED_RE = /Press up to edit queued messages/i;
/** Claude's folder-trust question, by its own words. The only question this answers. */
const TRUST_RE = /Do you trust the files in this folder\?|Is this a project you created or one you trust\?/;
/**
 * Its two answers, as 2.1.351 draws them: `❯ No, exit` selected first, `Yes, I trust this folder`
 * below it. The harness moves the selection down once, then confirms only once the marker is on Yes.
 */
const TRUST_NO_SELECTED_RE = /❯\s*(?:\d+\.\s*)?No, exit/;
const TRUST_YES_SELECTED_RE = /❯\s*(?:\d+\.\s*)?Yes, (?:proceed|I trust this folder)/;
const TRUST_YES_RE = /^\s*(?:❯\s*)?(?:\d+\.\s*)?Yes, (?:proceed|I trust this folder)\s*$/m;
/** An account, limit, login or another-account screen: the run ends with no key sent. */
const ACCOUNT_RE = /\/login|log ?in\b|sign ?in\b|logged out|usage limit|limit reached|rate limit|hit your limit|reached your|out of (?:extra )?usage|upgrade|subscription|billing|credits|API key|belongs to|another account|different account|switch(?:ed)? account|not a member|token (?:has )?expired|authenticat/i;
/** Any selection or confirmation: a dialog. */
const MENU_RE = /^\s*❯\s*\d+\.\s|Enter to confirm|Esc to (?:cancel|exit)|Press Enter to continue/im;

class Stop extends Error {
  readonly why: string;
  constructor(why: string) { super(why); this.why = why; }
}

function screenProblem(text: string): string | null {
  if (ACCOUNT_RE.test(text)) return 'account-limit-or-login-screen';
  if (MENU_RE.test(text)) return 'unanswered-dialog';
  return null;
}
async function checkScreen(): Promise<void> {
  const problem = screenProblem((await viewport()).text);
  if (problem) throw new Stop(problem);
}

let trustAnswered = 0;
let trustMoves = 0;
/** Start Claude and bring it to an idle, empty input box, answering only the trust question. */
async function bringUp(): Promise<void> {
  startClaude();
  const deadline = Date.now() + 90_000;
  for (;;) {
    await sleep(200);
    if (exited) throw new Stop('claude-exited');
    const v = await viewport();
    const quietMs = Date.now() - lastDataAt;
    if (quietMs >= 800 && TRUST_RE.test(v.text)) {
      // The trust question for THIS folder, its affirmative answer the one selected, nothing else asked.
      const ours = trustAnswered === 0 && v.text.includes(basename(CWD)) && TRUST_YES_RE.test(v.text) && !ACCOUNT_RE.test(v.text);
      if (ours && TRUST_YES_SELECTED_RE.test(v.text)) {
        typeAsHuman('\r');
        trustAnswered++;
        await sleep(1500);
        continue;
      }
      if (ours && trustMoves === 0 && TRUST_NO_SELECTED_RE.test(v.text)) {
        typeAsHuman('\x1b[B'); // Down, once: from `No, exit` to `Yes, I trust this folder`; confirmed only when read back
        trustMoves++;
        await sleep(500);
        continue;
      }
      throw new Stop('trust-question-not-recognised');
    }
    if (quietMs >= 1500) {
      const problem = screenProblem(v.text);
      if (problem) throw new Stop(problem);
      if (v.box !== null && v.clean && !WORKING_RE.test(v.text)) return;
    }
    if (Date.now() > deadline) throw new Stop('no-input-box');
  }
}

/** Idle: no turn running, nothing queued, the screen quiet for `quietMs`, an empty input box. */
async function waitIdle(quietMs: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (exited) throw new Stop('claude-exited');
    await checkScreen();
    const v = await viewport();
    if (!WORKING_RE.test(v.text) && !QUEUED_RE.test(v.text) && Date.now() - lastDataAt >= quietMs && v.clean) return true;
    if (Date.now() > deadline) return false;
    await sleep(50);
  }
}

async function waitFor(re: RegExp, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await checkScreen();
    if (re.test((await viewport()).text)) return true;
    if (Date.now() > deadline) return false;
    await sleep(25);
  }
}

// ---------------------------------------------------------------------------------------------
// The production delivery path.
// ---------------------------------------------------------------------------------------------

const WS = '/ws/harness-2427-claude';
const AGENT = 'builder-harness-2427';
const db = new Database(':memory:');
db.exec(GLOBAL_SCHEMA);
/** The delivery path's log stays in memory: it is never written anywhere. */
const said: string[] = [];
const live = makeDeliveryPorts((msg: string) => { said.push(msg); });

interface Probe { checkMs: number | null; checkResult: boolean | null; runningAtWrite: boolean | null; queuedAtWrite: boolean | null; cause: string | null }
let probe: Probe;

function ports(withCheck: boolean) {
  return {
    ...live,
    getSessionForAgent: () => session,
    resolveProfile: () => CLAUDE_PROFILE,
    requestRepaint: undefined,
    escalateHeldToOwner: () => true,
    clearHeldOwnerNotice: () => {},
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: () => {},
    onUnverifiedDelivery: (info: { cause: string }) => { probe.cause = info.cause; },
    remoteDeliveryAllowed: () => true,
    log: (msg: string) => { said.push(msg); },
    writeMessage: (...a: unknown[]) => {
      probe.runningAtWrite = WORKING_RE.test(latestText);
      probe.queuedAtWrite = QUEUED_RE.test(latestText);
      return (live.writeMessage as (...b: unknown[]) => unknown)(...a);
    },
    // Absent for the `before` row: the delivery path as it was before this issue.
    confirmSubmitted: withCheck
      ? async (s: unknown, p: unknown, e: readonly string[]) => {
          const t0 = Date.now();
          const r = await (live.confirmSubmitted as (s: unknown, p: unknown, e: readonly string[]) => Promise<boolean>)(s, p, e);
          probe.checkMs = Date.now() - t0;
          probe.checkResult = r;
          return r;
        }
      : undefined,
  };
}

interface Trial { token: string; frame: string }

/**
 * A frame with Tower's shape (a `### [` header line, the body, a `#` footer line) that is not a
 * message: no sender, nothing to answer, no command to run, no reply line. A short one is at most
 * 256 bytes on 3 lines; a long one is about 1 KB on many lines, the size of an ordinary instruction.
 */
function makeTrial(row: string, n: number, long: boolean): Trial {
  const token = `C2427${row}x${n}x${randomBytes(3).toString('hex')}`;
  const lines = [
    `### [INPUT-LINE TEST ${token} | ${new Date().toISOString()}] ###`,
    'Not a message: there is nothing to answer here and nothing to do. Run no command.',
  ];
  if (long) {
    const filler = 'This line only checks whether a line of input is taken; it asks for no work and no reply.';
    while (Buffer.byteLength(lines.join('\n')) < 1000) lines.push(filler);
  }
  lines.push('#'.repeat(31));
  const frame = lines.join('\n');
  if (isLongFrame(frame) !== long) throw new Error(`trial frame is ${long ? 'not ' : ''}long`);
  return { token, frame };
}

interface Result {
  row: string;
  n: number;
  long: boolean;
  frameBytes: number;
  frameLines: number;
  withCheck: boolean;
  resize: 'none' | 'at-enter' | 'after-enter';
  delivered: boolean;
  passes: number;
  /** ms of the pass that wrote it: what the sender's request waits for. */
  passMs: number | null;
  /** ms the after-Enter check took, and its answer. */
  checkMs: number | null;
  checkResult: boolean | null;
  /** The cause the delivery was reported unverified with, if it was. */
  unverifiedCause: string | null;
  runningAtWrite: boolean | null;
  /** A paste placard was on the input line between the write and the Enter's effect. */
  placardSeen: boolean;
  queuedSeen: boolean;
  turnAfterWrite: boolean;
  tokenInTranscript: boolean;
  finalBoxEmpty: boolean;
  /** Judged apart from the check: Claude took the frame. */
  taken: boolean;
  personKeys: string[];
}

const results: Result[] = [];

/** One delivery, run as the drainer runs it: passes held only while the composer settles are retried. */
async function deliver(t: Trial, withCheck: boolean): Promise<{ out: { delivered: string[] } & Record<string, unknown>; passes: number; passMs: number }> {
  mailbox.enqueue(db, { workspacePath: WS, toAgent: AGENT, body: t.frame, formattedMessage: t.frame });
  const p = ports(withCheck);
  for (let pass = 1; ; pass++) {
    const t0 = Date.now();
    const out = await deliverAgentMail(p as never, db, WS, AGENT);
    const passMs = Date.now() - t0;
    const settling = out.delivered.length === 0 && (out.detail === 'composer-redraw' || out.detail === 'recent-input');
    if (!settling || pass >= 60) return { out: out as never, passes: pass, passMs };
    await sleep((out.retryAfterMs as number | undefined) ?? 100);
  }
}

/** After a delivery: watch the line and the turn until Claude is idle again, and judge whether it took the frame. */
async function settle(t: Trial, writeAt: number, timeoutMs: number): Promise<Omit<Result, 'row' | 'n' | 'long' | 'frameBytes' | 'frameLines' | 'withCheck' | 'resize' | 'delivered' | 'passes' | 'passMs' | 'checkMs' | 'checkResult' | 'unverifiedCause' | 'runningAtWrite'>> {
  let placardSeen = false;
  let queuedSeen = false;
  let turnAfterWrite = false;
  const personKeys: string[] = [];
  const deadline = Date.now() + timeoutMs;
  let strandedSince: number | null = null;
  for (;;) {
    if (exited) throw new Stop('claude-exited');
    await checkScreen();
    const v = await viewport();
    const boxNorm = (v.box ?? '').replace(/[^A-Za-z0-9]/g, '');
    if (/Pasted ?(?:text|Content)/i.test(v.box ?? '')) placardSeen = true;
    if (QUEUED_RE.test(v.text)) queuedSeen = true;
    if (WORKING_RE.test(v.text) && Date.now() > writeAt) turnAfterWrite = true;
    const onLine = boxNorm.includes(t.token) || /Pasted ?(?:text|Content)/i.test(v.box ?? '');
    // A frame still on the line with no turn running: left there. A person's Enter submits it, later.
    if (onLine && !WORKING_RE.test(v.text) && !QUEUED_RE.test(v.text)) {
      strandedSince ??= Date.now();
      if (Date.now() - strandedSince > 10_000 && personKeys.length === 0) {
        typeAsHuman('\r');
        personKeys.push('Enter (cleanup: submitted a frame left on the line)');
      }
    } else strandedSince = null;
    if (!onLine && !WORKING_RE.test(v.text) && !QUEUED_RE.test(v.text) && v.clean && Date.now() - lastDataAt >= 1500 && Date.now() - writeAt > 2000) break;
    if (Date.now() > deadline) throw new Stop('timeout-waiting-for-idle');
    await sleep(40);
  }
  const v = await viewport();
  const finalBoxEmpty = v.clean && !v.lastRows.replace(/[^A-Za-z0-9]/g, '').includes(t.token) && !/Pasted ?(?:text|Content)/i.test(v.lastRows);
  const all = await wholeBuffer();
  const tokenInTranscript = all.slice(0, Math.max(0, all.length - 6)).some((l) => l.replace(/[^A-Za-z0-9]/g, '').includes(t.token));
  const taken = finalBoxEmpty && personKeys.length === 0 && (turnAfterWrite || tokenInTranscript || queuedSeen);
  return { placardSeen, queuedSeen, turnAfterWrite, tokenInTranscript, finalBoxEmpty, taken, personKeys };
}

async function trial(row: string, n: number, long: boolean, opts: { withCheck: boolean; midTurn?: boolean; resize?: 'none' | 'at-enter' | 'after-enter' }): Promise<void> {
  if (!(await waitIdle(1500, 120_000))) throw new Stop('timeout-waiting-for-idle');
  const resizeMode = opts.resize ?? 'none';
  if (opts.midTurn) {
    typeAsHuman(MID_TURN_PROMPT);
    await sleep(400);
    typeAsHuman('\r');
    if (!(await waitFor(WORKING_RE, 30_000))) throw new Stop('no-turn-started');
    await sleep(1500);
  }
  const t = makeTrial(row, n, long);
  probe = { checkMs: null, checkResult: null, runningAtWrite: null, queuedAtWrite: null, cause: null };
  if (resizeMode === 'at-enter') onEnter = () => resize();
  if (resizeMode === 'after-enter') onEnter = () => { setTimeout(resize, 150); };
  const writeAt = Date.now();
  const { out, passes, passMs } = await deliver(t, opts.withCheck);
  onEnter = null;
  const delivered = out.delivered.length === 1;
  if (!delivered) throw new Stop(`not-delivered-${String(out.reason)}-${String(out.detail)}`);
  const s = await settle(t, writeAt, opts.midTurn ? 240_000 : 120_000);
  results.push({
    row, n, long, frameBytes: Buffer.byteLength(t.frame), frameLines: t.frame.split('\n').length,
    withCheck: opts.withCheck, resize: resizeMode, delivered, passes, passMs,
    checkMs: probe.checkMs, checkResult: probe.checkResult,
    unverifiedCause: (out.unverifiedCause as string | undefined) ?? probe.cause ?? null,
    runningAtWrite: probe.runningAtWrite, ...s,
  });
  const r = results[results.length - 1];
  console.log(`${row} #${n} ${long ? 'long' : 'short'}${resizeMode !== 'none' ? ` resize ${resizeMode}` : ''}${opts.withCheck ? '' : ' (no check)'}: ` +
    `check=${r.checkResult} cause=${r.unverifiedCause ?? '-'} taken=${r.taken} pass=${r.passMs}ms check=${r.checkMs ?? '-'}ms running=${r.runningAtWrite} queued=${r.queuedSeen} placard=${r.placardSeen}`);
}

/** A prompt that keeps Claude writing for a good while, with no tools. */
const MID_TURN_PROMPT =
  'Without using any tools, write a slow, careful, numbered explanation of what a terminal emulator does with an ' +
  'escape sequence: at least 60 numbered points, one short line each.';

// ---------------------------------------------------------------------------------------------
// The run.
// ---------------------------------------------------------------------------------------------

let stoppedBecause: string | null = null;
const startedAt = Date.now();
const hardStop = setTimeout(() => { stoppedBecause ??= 'run-took-over-45-min'; void finish(); }, 45 * 60_000);

try {
  await bringUp();
  for (let n = 1; n <= TRIALS; n++) {
    await trial('1', n, false, { withCheck: true });
    await trial('before', n, false, { withCheck: false });
    await trial('2', n, true, { withCheck: true });
    await trial('before', n, true, { withCheck: false });
  }
  for (let n = 1; n <= TRIALS; n++) {
    await trial('3', n, false, { withCheck: true, midTurn: true });
    await trial('3', n, true, { withCheck: true, midTurn: true });
  }
  const row4: [boolean, 'at-enter' | 'after-enter'][] = [[false, 'at-enter'], [true, 'at-enter'], [false, 'after-enter'], [true, 'after-enter'], [false, 'at-enter'], [true, 'at-enter']];
  for (const [i, [long, when]] of row4.entries()) await trial('4', i + 1, long, { withCheck: true, resize: when });
} catch (err) {
  stoppedBecause = err instanceof Stop ? err.why : `error: ${String(err instanceof Error ? err.message : err)}`;
}
await finish();

async function finish(): Promise<void> {
  clearTimeout(hardStop);
  clearInterval(sampler);
  await endClaude();
  db.close();
  writeFileSync(resolve(OUT, 'results.json'), `${JSON.stringify({ version, args: TUI_ARGS, cols: COLS, rows: ROWS, trustAnswered, stoppedBecause, strays: strays.length, trials: results }, null, 2)}\n`);
  writeFileSync(resolve(OUT, 'summary.md'), summary());
  console.log(`\nwritten: ${OUT}`);
  console.log(stoppedBecause ? `STOPPED: ${stoppedBecause}` : 'completed');
  console.log(`strays after one SIGTERM: ${strays.length}`);
  process.exit(stoppedBecause ? 3 : 0);
}

function stats(xs: number[]): string {
  if (xs.length === 0) return '-';
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  return `median ${q(0.5)} ms, max ${s[s.length - 1]} ms (min ${s[0]}, n ${s.length})`;
}

function summary(): string {
  const rows: [string, (r: Result) => boolean][] = [
    ['1 idle short', (r) => r.row === '1'],
    ['2 idle long', (r) => r.row === '2'],
    ['3 mid-turn short', (r) => r.row === '3' && !r.long],
    ['3 mid-turn long', (r) => r.row === '3' && r.long],
    ['4 redraw at the Enter', (r) => r.row === '4' && r.resize === 'at-enter'],
    ['4 redraw 150 ms after the Enter', (r) => r.row === '4' && r.resize === 'after-enter'],
  ];
  const lines = [
    `# Issue #2427: the after-Enter check on a real Claude Code`,
    '',
    `- ${version}, \`${TUI_ARGS.map((a) => (a === '' ? '""' : a)).join(' ')}\`, ${COLS}x${ROWS}, under node-pty in a new empty scratch folder`,
    '- delivery: the production `deliverAgentMail` over a scratch sqlite mailbox, `makeDeliveryPorts`\' own classify, fingerprint, write, echo and after-Enter check, Claude\'s gate profile. No Tower.',
    `- folder-trust question answered: ${trustAnswered} (the architect's word, for this folder only)`,
    `- ${stoppedBecause ? `STOPPED: ${stoppedBecause}` : 'completed'}; processes left after one SIGTERM: ${strays.length}`,
    '',
    '| row | trials | check said submitted | Claude took it (judged apart) | check wrong | reported not-submitted | a turn running at the write | queued shown | placard shown |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  for (const [name, f] of rows) {
    const rs = results.filter(f);
    const count = (g: (r: Result) => boolean) => rs.filter(g).length;
    lines.push(`| ${name} | ${rs.length} | ${count((r) => r.checkResult === true)} | ${count((r) => r.taken)} | ${count((r) => r.checkResult !== r.taken)} | ${count((r) => r.unverifiedCause === 'not-submitted')} | ${count((r) => r.runningAtWrite === true)} | ${count((r) => r.queuedSeen)} | ${count((r) => r.placardSeen)} |`);
  }
  const before = results.filter((r) => r.row === 'before');
  lines.push(
    '',
    '## What the sender waits for (the pass that wrote the frame: what `afx send` awaits)',
    '',
    `- before this issue (no after-Enter check), idle short: ${stats(before.filter((r) => !r.long).map((r) => r.passMs!))}`,
    `- now, idle short (row 1): ${stats(results.filter((r) => r.row === '1').map((r) => r.passMs!))}`,
    `- before, idle long: ${stats(before.filter((r) => r.long).map((r) => r.passMs!))}`,
    `- now, idle long (row 2): ${stats(results.filter((r) => r.row === '2').map((r) => r.passMs!))}`,
    `- now, mid-turn (row 3): ${stats(results.filter((r) => r.row === '3').map((r) => r.passMs!))}`,
    `- the after-Enter check alone, every row with it: ${stats(results.filter((r) => r.checkMs !== null).map((r) => r.checkMs!))}`,
    `- before rows judged taken: ${before.filter((r) => r.taken).length} of ${before.length}`,
    '',
  );
  return `${lines.join('\n')}\n`;
}
