/**
 * Spec 2136, phase 4: record the live card's captures (SC1.10, SC1.11) from real Claude Code.
 *
 * A handful of `haiku` turns from invented prompts, on a scratch Tower (`lib/scratch-claude-tower.mts`)
 * running this package's build. Per turn it saves the screen as it stood before the turn (a
 * serialized snapshot of the visible rows, the prelude), every output frame after it with its time,
 * the agent's turn states as Tower's conversation stream reported them, and the recorded text of each
 * reply block (through the stream, so through the allowlist).
 *
 * Keys are sent only on a screen identified first: the empty composer, the folder-trust question for
 * this run's own scratch folder, or, in a permission turn, Claude Code's own permission dialog with
 * "Yes" selected (or, to refuse, "No"). On any other screen (another account's session, an update prompt, a sign-in
 * screen, anything unrecognised) it sends nothing, stops the scratch Tower and exits non-zero.
 *
 * Privacy, three layers; any failure saves nothing:
 *   1. a neutral environment (the scratch module: a workspace under /tmp, a fresh neutral repository);
 *   2. a scan of every byte and of every row of every frame, replayed into an emulator, for this
 *      machine's user name, full name, host name, home path, the repository's path, the git
 *      identities configured on the machine, and the account, organisation and name Claude Code's
 *      start screen shows (replaced first, wherever they appear, by same-length placeholders), and for
 *      any e-mail-shaped string and any `/Users/` or `/home/` path. The values are read during the run
 *      and never written down or printed;
 *   3. every distinct rendered row is written to `<run folder>/rows-for-reading.txt`, which a person
 *      reads in full before the captures are committed.
 * When the scan finds anything, the captures are kept unscrubbed in the run folder (owner-only, like the
 * terminal log Tower keeps there), with the plan the start screen named, and go with the folder:
 * `--rescrub <run folder>` scrubs, scans and saves them again, without running Claude Code, after a fix
 * to the scrubber. The machine's own values are read again then, never written down.
 *
 * Spec 2141 adds five turns for typing and Stop (`stop-early`, `stop-text`, `stop-text-40`, `stop-queued`,
 * `draft-while-working`). Their keys are Esc while Claude Code is working, a line typed into its box
 * while it works (sent, or cleared with Ctrl+U), and Ctrl+U on a box this run filled. Each saves the box's
 * timeline: when the box held text and when it was empty, as seen at a quiet moment after each key.
 *
 * Issue #2300 adds `interrupt-permission`: with Claude Code's permission dialog up, a message sent as
 * `afx send --interrupt` sends it. Tower writes Esc and, once it sees the input box, the message; no key is
 * sent here. Its turn ends when the screen is quiet, whatever came of the message. `permission-ctrl-c` is this
 * scenario as first run, when Tower wrote a Ctrl+C there: the recording that showed one does not decline.
 *
 * Spec 2294 adds `permission-refused`: the permission turn, its dialog answered No. Claude Code reports
 * nothing for that, so the turn is over when the screen says so.
 *
 * Usage (from packages/codev, after the build):
 *   pnpm claude-live-captures [--port 14338] [--out <dir>] [--only long-110,permission] [--thinking off]
 *   pnpm claude-live-captures --stand-in --out <dir> --only interrupt-permission   (a rehearsal: no Claude Code runs)
 *   pnpm claude-live-captures --rescrub /tmp/c2136-14338 [--out <dir>]
 *
 * The run folder is kept (it holds the rows to read); remove it afterwards.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import xtermHeadless from '@xterm/headless';
import {
  checkModelKeyUnchanged,
  readModelKey,
  realClaudeHome,
  realHome,
  startScratchClaudeTower,
  type ScratchClaudeTower,
} from './lib/scratch-claude-tower.mts';
import {
  ClaudeSession,
  Stopped,
  DIALOG_FOOTER,
  composerEmpty,
  composerHolds,
  composerHoldsText,
  idle,
  joined,
  permissionDialog,
  sleep,
  startUp,
  waitForArchitect,
  working,
  type Frame,
  type RecordedBlock,
  type StateEvent,
} from './lib/claude-session.mts';
import { findSensitive, planWords, replaceAccount, scrubFrames, tokens, type Sensitive } from './lib/capture-scrub.mts';

const { Terminal } = xtermHeadless;
const HERE = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- arguments

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const PORT = Number(arg('port', '14338'));
const OUT = resolve(arg('out', join(HERE, '../src/agent-farm/servers/conversation/live/__tests__/captures')));
const ONLY = arg('only', '').split(',').filter(Boolean);
const THINKING = arg('thinking', 'on') !== 'off';
const MODEL = 'haiku';
const RESCRUB = arg('rescrub', '');
const UNSAVED = 'unsaved-captures.json';
/** A rehearsal on the scripted stand-in: its captures are of no Claude Code, so never saved beside the real ones. */
const STAND_IN = process.argv.includes('--stand-in') ? resolve(HERE, '../src/agent-farm/__tests__/e2e/claude-stand-in-scripted.ts') : undefined;
if (STAND_IN !== undefined && !process.argv.includes('--out')) throw new Error('--stand-in needs --out <dir>');

// ---------------------------------------------------------------- the turns

interface Scenario {
  name: string;
  cols: number;
  rows: number;
  prompt: string;
  /** Type a line at the terminal and deliver a message through `/api/send` while the reply streams. */
  queueAndMessage?: { line: string; message: string };
  /** Answer Claude Code's permission dialog, once identified. */
  answerPermission?: 'yes' | 'no';
  /**
   * Spec 2141: Esc while Claude Code works, `early` (200 ms after Enter) or once the reply has `rows` rows;
   * `queueFirst` is a line typed and sent while the reply streams, just before the Esc.
   */
  escape?: { when: 'early' } | { when: 'text'; rows: number; queueFirst?: string };
  /** Spec 2141: while the reply streams, `draft` typed into the box and held, cleared with Ctrl+U, then `queued` sent. */
  draft?: { text: string; holdMs: number; queued: string };
  /** Issue #2300: `message` sent through `/api/send` with `interrupt`, while the permission dialog is up. */
  interruptPermission?: { message: string };
}

const STOP_TOPIC = 'Do not use any tools. Write about 500 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how windmills grind grain.';

const SCENARIOS: Scenario[] = [
  {
    name: 'long-110',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write about 1,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how lighthouses guided ships before satellite navigation.',
  },
  {
    name: 'table-code',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write a short markdown note about three sorting algorithms: one paragraph of introduction, a markdown table comparing them (columns: name, average time, extra memory, stable), a fenced TypeScript code block of about 15 lines implementing insertion sort, and a closing paragraph.',
  },
  {
    name: 'read-between',
    cols: 110,
    rows: 40,
    prompt: 'First write two sentences saying what you are about to do. Then use the Read tool to read src/fixture.ts. Then, with no further tool calls, write about 200 words explaining that file.',
  },
  {
    name: 'queued-and-message',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write about 700 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how bread dough rises.',
    queueAndMessage: {
      line: 'When you are done, reply with only the word done.',
      message: 'A note from a teammate: no reply is needed.',
    },
  },
  {
    name: 'permission',
    cols: 110,
    rows: 40,
    prompt: 'Write one short paragraph about what a greeting file is for. Then use the Bash tool to run exactly: echo hello > greeting.txt. Then write one short paragraph saying what happened.',
    answerPermission: 'yes',
  },
  {
    name: 'permission-refused',
    cols: 110,
    rows: 40,
    prompt: 'Write one short paragraph about what a greeting file is for. Then use the Bash tool to run exactly: echo hello > greeting.txt. Then write one short paragraph saying what happened.',
    answerPermission: 'no',
  },
  {
    name: 'long-40',
    cols: 40,
    rows: 40,
    prompt: 'Do not use any tools. Write about 1,000 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how canal locks move boats between different water levels.',
  },
  { name: 'stop-early', cols: 110, rows: 40, prompt: STOP_TOPIC, escape: { when: 'early' } },
  { name: 'stop-text', cols: 110, rows: 40, prompt: STOP_TOPIC, escape: { when: 'text', rows: 6 } },
  { name: 'stop-text-40', cols: 40, rows: 40, prompt: STOP_TOPIC, escape: { when: 'text', rows: 10 } },
  {
    name: 'stop-queued',
    cols: 110,
    rows: 40,
    prompt: STOP_TOPIC,
    escape: { when: 'text', rows: 6, queueFirst: 'A queued line. Reply with only the word done.' },
  },
  {
    name: 'draft-while-working',
    cols: 110,
    rows: 40,
    prompt: 'Do not use any tools. Write about 700 words of plain prose in paragraphs (no headings, no lists, no bold, no code) about how sundials tell the time.',
    draft: { text: 'A draft line that is not sent yet', holdMs: 4000, queued: 'When you are done, reply with only the word done.' },
  },
  {
    name: 'interrupt-permission',
    cols: 110,
    rows: 40,
    prompt: 'Use the Bash tool to run the command `echo hello > greeting.txt` and then say in one short sentence what happened.',
    interruptPermission: { message: 'Do not run that command. Reply with only the word stopped.' },
  },
];

// ---------------------------------------------------------------- small helpers

const t0 = Date.now();
const log = (...parts: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...parts);

// ---------------------------------------------------------------- the values never to save

function tryRun(command: string, args: string[], cwd?: string): string {
  try {
    return execFileSync(command, args, { encoding: 'utf8', cwd, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function gatherSensitive(): Sensitive {
  const values = new Map<string, string[]>();
  const add = (category: string, ...found: string[]) => {
    const kept = found.map(value => value.trim()).filter(value => value.length >= 3);
    if (kept.length > 0) values.set(category, [...(values.get(category) ?? []), ...kept]);
  };
  const user = userInfo();
  add('user name', user.username);
  const fullName = tryRun('id', ['-F']);
  add('full name', fullName, ...tokens(fullName));
  const host = hostname();
  add('host name', host, host.split('.')[0], tryRun('scutil', ['--get', 'ComputerName']), tryRun('scutil', ['--get', 'LocalHostName']));
  add('home path', realHome());
  const top = tryRun('git', ['rev-parse', '--show-toplevel'], HERE);
  const common = tryRun('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], HERE);
  add('repository path', top, common ? dirname(common) : '');
  for (const key of ['user.name', 'user.email']) {
    for (const scope of ['--global', '--system']) {
      const found = tryRun('git', ['config', scope, '--get-all', key]).split('\n');
      add('git identity', ...found, ...found.flatMap(tokens));
    }
    const local = tryRun('git', ['config', '--get-all', key], HERE).split('\n');
    add('git identity', ...local, ...local.flatMap(tokens));
  }
  const replaced: string[] = [];
  const accountFile = join(realHome(), '.claude.json');
  if (existsSync(accountFile)) {
    const account = (JSON.parse(readFileSync(accountFile, 'utf8')) as { oauthAccount?: Record<string, unknown> }).oauthAccount ?? {};
    for (const field of ['emailAddress', 'organizationName', 'displayName']) {
      const value = account[field];
      if (typeof value !== 'string' || value.trim().length < 3) continue;
      add('account', value, ...tokens(value));
      replaced.push(value, ...tokens(value));
    }
  }
  replaced.sort((a, b) => b.length - a.length);
  return { values, replaced };
}

/** A screen for the console when the run stops: any row with something to keep private is hidden. */
function masked(rows: string[], sensitive: Sensitive): string {
  return rows.map(row => (/rganization|rganisation/.test(row) || findSensitive(row, sensitive).length > 0 ? '[row hidden]' : row)).join('\n');
}

// ---------------------------------------------------------------- one turn

/** Spec 2141: what Claude Code's box held from `t` on, seen at a quiet moment after the key named in `after`. */
interface BoxState { t: number; box: 'empty' | 'text'; after: string }

interface Capture {
  scenario: Scenario;
  prelude: { at: number; snapshot: string };
  frames: Frame[];
  enterAt: number;
  endAt: number;
  states: StateEvent[];
  blocks: RecordedBlock[];
  box: BoxState[];
  escapeAt: number | null;
  /** Issue #2300: when the interrupt was sent, when Tower answered, and what it said of the message. */
  interrupt: { sentAt: number; answeredAt: number; delivered: boolean; note: string | null } | null;
}

/** This turn's reply rows on screen: the rows under its bullet, below this turn's own prompt. */
function replyRowsOf(rows: string[], prompt: string): number {
  const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.includes(prompt.slice(0, 24)));
  const below = echo === -1 ? [] : rows.slice(echo + 1);
  const bullet = below.findIndex(row => row.startsWith('⏺ '));
  return bullet === -1 ? 0 : below.slice(bullet + 1).filter(row => /^ {2}\S/.test(row)).length;
}

/** A screen this run must not type into: a usage limit, an account or sign-in notice. */
// Claude Code's notice that the account now pays from usage credits ("... · Your weekly limit resets
// <time>") is not among these: the owner ruled to go on with credits (decision main-236), and the notice
// asks nothing. A limit reached, an offer of extra usage or an upgrade, a sign-in or another account are.
const PERSON_ONLY = /usage limit reached|limit reached|extra usage|\/upgrade|\/login|log in again|session belongs|another account/i;

/** Move the permission dialog's selection down to "No", the one row it may be answered on to refuse. */
async function selectNo(driver: ClaudeSession, name: string, sensitive: Sensitive): Promise<void> {
  const noSelected = (): boolean => driver.screen.view().some(row => /^\s*❯\s*\d\.\s*No\b/.test(row));
  for (let presses = 0; presses < 4 && !noSelected(); presses += 1) {
    driver.send('\x1b[B');
    await sleep(400);
    await driver.settled();
  }
  if (!noSelected()) throw new Stopped(`${name}: "No" could not be selected; the dialog is not answered:\n${masked(driver.screen.view(), sensitive)}`);
}

async function runTurn(driver: ClaudeSession, tower: ScratchClaudeTower, scenario: Scenario, sensitive: Sensitive): Promise<Capture> {
  if (driver.screen.cols !== scenario.cols || driver.screen.rows !== scenario.rows) {
    await driver.resize(scenario.cols, scenario.rows);
    await driver.waitFor('the redraw after resizing', 20_000, () => driver.quietFor(2000));
  }
  await driver.waitFor('the empty composer', 30_000, () => driver.quietFor(1000) && idle(driver, driver.screen.view()));
  const prelude = await driver.prelude();
  const framesFrom = prelude.index;
  const statesFrom = driver.states.length;
  const blocksFrom = driver.blocks.length;

  if (PERSON_ONLY.test(joined(driver.screen.view().slice(-15)))) throw new Stopped(`${scenario.name}: a usage-limit or account notice on screen; no key sent:\n${masked(driver.screen.view(), sensitive)}`);
  const box: BoxState[] = [{ t: Date.now(), box: 'empty', after: 'start' }];
  /** Wait for the box to show `state` at a quiet moment after `after`, and note it. */
  const boxShows = async (state: BoxState['box'], after: string): Promise<void> => {
    await driver.waitFor(`the box ${state} after ${after}`, 10_000, () => driver.quietFor(300) && composerEmpty(driver) === (state === 'empty'));
    box.push({ t: Date.now(), box: state, after });
  };
  let escapeAt: number | null = null;

  log(`${scenario.name}: typing the prompt`);
  driver.send(scenario.prompt);
  await driver.waitFor('the prompt on the composer', 5_000, () => composerHolds(driver.screen.view(), scenario.prompt));
  box.push({ t: Date.now(), box: 'text', after: 'typing the prompt' });
  await sleep(300);
  const enterAt = Date.now();
  driver.send('\r');
  if (scenario.escape?.when === 'early') {
    await sleep(200);
    log(`${scenario.name}: Esc 200 ms after Enter`);
    escapeAt = Date.now();
    driver.send('\x1b');
  }

  let queued = false;
  let answeredAt: number | null = null;
  let drafted = false;
  let interrupt: Capture['interrupt'] = null;
  const turnDone = (): boolean => {
    if (interrupt !== null) return Date.now() - interrupt.answeredAt > 10_000 && driver.quietFor(4000) && !working(driver.screen.view());
    // After an Esc the served state may stay working (#2128): the turn is over when the screen says so.
    if (escapeAt !== null) {
      return Date.now() - escapeAt > 6000 && driver.quietFor(3000) && !working(driver.screen.view()) && !/Do you want to/.test(joined(driver.screen.view()));
    }
    // Nor does Claude Code report a refusal: the served state stays needs-input.
    if (scenario.answerPermission === 'no') {
      return answeredAt !== null && Date.now() - answeredAt > 6000 && driver.quietFor(3000) && idle(driver, driver.screen.view());
    }
    const states = driver.states.slice(statesFrom);
    const worked = states.some(state => state.activity === 'working');
    const last = states.at(-1);
    return worked && last?.activity === 'idle' && Date.now() - last.t > 4000 && driver.quietFor(2000) && idle(driver, driver.screen.view());
  };
  const deadline = Date.now() + 300_000;
  while (!turnDone()) {
    driver.checkStream();
    if (Date.now() > deadline) throw new Stopped(`${scenario.name}: the turn did not end within 300 s`);
    const rows = await driver.settled();
    if (scenario.answerPermission && answeredAt === null && permissionDialog(rows)) {
      if (scenario.answerPermission === 'no') await selectNo(driver, scenario.name, sensitive);
      log(`${scenario.name}: the permission dialog, ${scenario.answerPermission === 'no' ? 'No' : 'Yes'} selected: Enter`);
      answeredAt = Date.now();
      driver.send('\r');
    } else if (scenario.interruptPermission !== undefined && interrupt === null && permissionDialog(rows) && driver.quietFor(1000)) {
      log(`${scenario.name}: the permission dialog: an interrupt through /api/send`);
      const sentAt = Date.now();
      const res = await fetch(`${tower.base}/api/send`, {
        method: 'POST',
        headers: tower.headers(),
        body: JSON.stringify({ to: 'architect', message: scenario.interruptPermission.message, workspace: tower.workspace, options: { interrupt: true, raw: true } }),
      });
      const answer = (await res.json()) as { delivered?: boolean; reason?: string | null; detail?: string | null; interruptNote?: string; message?: string };
      interrupt = { sentAt, answeredAt: Date.now(), delivered: answer.delivered === true, note: answer.interruptNote ?? null };
      log(`${scenario.name}: answered ${res.status} after ${interrupt.answeredAt - sentAt} ms: delivered ${String(answer.delivered)}, ${answer.reason ?? '-'}:${answer.detail ?? '-'}, ${answer.interruptNote ?? answer.message ?? 'no note'}`);
    } else if (/Do you want to/.test(joined(rows)) && !((scenario.answerPermission || scenario.interruptPermission) && permissionDialog(rows))) {
      throw new Stopped(`${scenario.name}: a dialog this turn does not expect:\n${masked(rows, sensitive)}`);
    }
    if (scenario.queueAndMessage && !queued) {
      // This turn's reply: the rows under its bullet, below this turn's own prompt on the screen.
      const echo = rows.findLastIndex(row => row.startsWith('❯ ') && row.includes(scenario.prompt.slice(0, 24)));
      const below = echo === -1 ? [] : rows.slice(echo + 1);
      const bullet = below.findIndex(row => row.startsWith('⏺ '));
      const replyRows = bullet === -1 ? 0 : below.slice(bullet + 1).filter(row => /^ {2}\S/.test(row)).length;
      if (replyRows >= 8 && composerEmpty(driver)) {
        queued = true;
        log(`${scenario.name}: typing a line mid-reply`);
        driver.send(scenario.queueAndMessage.line);
        await driver.waitFor('the line on the composer', 5_000, () => composerHolds(driver.screen.view(), scenario.queueAndMessage!.line));
        driver.send('\r');
        await sleep(500);
        log(`${scenario.name}: delivering a message through /api/send`);
        const res = await fetch(`${tower.base}/api/send`, {
          method: 'POST',
          headers: tower.headers(),
          body: JSON.stringify({ to: 'architect', message: scenario.queueAndMessage.message, workspace: tower.workspace }),
        });
        log(`${scenario.name}: /api/send answered ${res.status} ${await res.text()}`);
      }
    }
    const { escape, draft } = scenario;
    if (escape?.when === 'text' && escapeAt === null && working(rows) && replyRowsOf(rows, scenario.prompt) >= escape.rows) {
      if (escape.queueFirst !== undefined) {
        log(`${scenario.name}: typing a line mid-reply, then Enter`);
        driver.send(escape.queueFirst);
        await driver.waitFor('the line on the composer', 5_000, () => composerHolds(driver.screen.view(), escape.queueFirst!));
        box.push({ t: Date.now(), box: 'text', after: 'typing a line' });
        driver.send('\r');
        await boxShows('empty', 'Enter on the line');
        await sleep(800);
      }
      log(`${scenario.name}: Esc mid-reply`);
      escapeAt = Date.now();
      driver.send('\x1b');
    }
    if (draft !== undefined && !drafted && working(rows) && replyRowsOf(rows, scenario.prompt) >= 6 && composerEmpty(driver)) {
      drafted = true;
      log(`${scenario.name}: typing a draft mid-reply, held ${draft.holdMs} ms`);
      driver.send(draft.text);
      await driver.waitFor('the draft on the composer', 5_000, () => composerHolds(driver.screen.view(), draft.text));
      box.push({ t: Date.now(), box: 'text', after: 'typing the draft' });
      await sleep(draft.holdMs);
      log(`${scenario.name}: Ctrl+U`);
      driver.send('\x15');
      await boxShows('empty', 'Ctrl+U');
      await sleep(2000);
      log(`${scenario.name}: typing a line mid-reply, then Enter`);
      driver.send(draft.queued);
      await driver.waitFor('the line on the composer', 5_000, () => composerHolds(driver.screen.view(), draft.queued));
      box.push({ t: Date.now(), box: 'text', after: 'typing a line' });
      driver.send('\r');
      await boxShows('empty', 'Enter on the line');
    }
    await sleep(100);
  }
  if (scenario.escape !== undefined && escapeAt === null) throw new Stopped(`${scenario.name}: the reply ended before the Esc`);
  if (scenario.draft !== undefined && !drafted) throw new Stopped(`${scenario.name}: the reply ended before the draft`);
  if (escapeAt !== null) {
    // What the Esc left in the box (a prompt handed back, a queued line): noted, then cleared, so the next
    // turn starts at an empty box. Ctrl+U clears a line; Backspace joins the line above, for up to 12 lines.
    await driver.waitFor('a quiet screen after the Esc', 10_000, () => driver.quietFor(1000));
    if (!composerEmpty(driver)) {
      box.push({ t: Date.now(), box: 'text', after: 'Esc' });
      for (let presses = 0; presses < 12 && !composerEmpty(driver); presses += 1) {
        const seen = joined(await driver.settled());
        if (/Do you want to/.test(seen) || DIALOG_FOOTER.test(seen)) throw new Stopped(`${scenario.name}: a dialog while clearing the box; no key sent`);
        if (!composerHoldsText(driver)) throw new Stopped(`${scenario.name}: the screen is not a box holding text; no key sent`);
        driver.send(presses === 0 ? '\x15' : '\x7f\x15');
        await sleep(300);
        await driver.settled();
      }
      await boxShows('empty', 'clearing the box');
    }
  }
  if (scenario.interruptPermission && interrupt === null) throw new Stopped(`${scenario.name}: no permission dialog was shown`);
  if (scenario.answerPermission && answeredAt === null) throw new Stopped(`${scenario.name}: no permission dialog was shown`);
  if (scenario.queueAndMessage && !queued) throw new Stopped(`${scenario.name}: the reply ended before a line could be queued`);
  await sleep(1000);
  await driver.settled();
  const endAt = Date.now();
  log(`${scenario.name}: done, ${driver.frames.length - framesFrom} frames`);
  return {
    scenario,
    prelude: { at: prelude.at, snapshot: prelude.snapshot },
    frames: driver.frames.slice(framesFrom).filter(frame => frame.t <= endAt),
    enterAt,
    endAt,
    states: driver.states.slice(statesFrom),
    blocks: driver.blocks.slice(blocksFrom),
    box,
    escapeAt,
    interrupt,
  };
}

// ---------------------------------------------------------------- saving

interface Prepared {
  name: string;
  ptylog: string;
  expected: object;
  replay: { cols: number; rows: number; chunks: string[] };
  bytes: string[];
}

function prepare(capture: Capture, sensitive: Sensitive, version: string | undefined): Prepared {
  const { scenario } = capture;
  const at = (t: number) => t - capture.prelude.at;
  const prelude = replaceAccount(capture.prelude.snapshot, sensitive);
  // Replaced over the whole output, then cut back at the frames' own ends: a value can be split between
  // two frames. Every replacement keeps its text's length, so the cuts still fall where they did.
  const scrubbed = scrubFrames(capture.frames.map(frame => frame.d), sensitive);
  const frames = capture.frames.map((frame, i) => ({ t: at(frame.t), d: scrubbed[i] }));
  const blocks = capture.blocks.map(block => ({ ...block, t: at(block.t), ...(block.text === undefined ? {} : { text: replaceAccount(block.text, sensitive) }) }));
  const lines = [
    JSON.stringify({ kind: 'header', format: 1, cols: scenario.cols, rows: scenario.rows }),
    JSON.stringify({ kind: 'prelude', t: 0, d: prelude }),
    ...frames.map(frame => JSON.stringify(frame)),
  ];
  const expected = {
    name: scenario.name,
    claudeCode: version ?? null,
    model: MODEL,
    cols: scenario.cols,
    rows: scenario.rows,
    prompt: scenario.prompt,
    ...(scenario.queueAndMessage ? { queuedLine: scenario.queueAndMessage.line, message: scenario.queueAndMessage.message } : {}),
    enterAt: at(capture.enterAt),
    endAt: at(capture.endAt),
    states: capture.states.map(state => ({ t: at(state.t), activity: state.activity })),
    blocks,
    ...(capture.interrupt ? {
      message: scenario.interruptPermission!.message,
      interrupt: { ...capture.interrupt, sentAt: at(capture.interrupt.sentAt), answeredAt: at(capture.interrupt.answeredAt) },
    } : {}),
    ...(scenario.escape || scenario.draft ? {
      ...(capture.escapeAt === null ? {} : { escapeAt: at(capture.escapeAt) }),
      ...(scenario.escape?.when === 'text' && scenario.escape.queueFirst !== undefined ? { queuedLine: scenario.escape.queueFirst } : {}),
      ...(scenario.draft ? { draft: scenario.draft.text, queuedLine: scenario.draft.queued } : {}),
      box: capture.box.map(state => ({ ...state, t: at(state.t) })),
    } : {}),
  };
  return {
    name: scenario.name,
    ptylog: `${lines.join('\n')}\n`,
    expected,
    replay: { cols: scenario.cols, rows: scenario.rows, chunks: [prelude, ...frames.map(frame => frame.d)] },
    bytes: [prelude, ...frames.map(frame => frame.d), JSON.stringify(expected)],
  };
}

/** Every distinct row of every frame, replayed into an emulator at the capture's size. */
async function renderedRows(replay: Prepared['replay']): Promise<Set<string>> {
  const term = new Terminal({ cols: replay.cols, rows: replay.rows, scrollback: 1000, allowProposedApi: true });
  const rows = new Set<string>();
  for (const chunk of replay.chunks) {
    await new Promise<void>(done => term.write(chunk, done));
    const buf = term.buffer.active;
    for (let i = 0; i < buf.length; i += 1) rows.add(buf.getLine(i)?.translateToString(true).trimEnd() ?? '');
  }
  term.dispose();
  return rows;
}

// ---------------------------------------------------------------- the run

/** The plan Claude Code's start screen named, and its own words, replaced like the account's values. */
function addPlan(sensitive: Sensitive, plan: string): void {
  const words = planWords(plan);
  sensitive.replaced.push(plan, ...words);
  sensitive.replaced.sort((a, b) => b.length - a.length);
  sensitive.values.set('account', [...(sensitive.values.get('account') ?? []), plan, ...words]);
}

/** Scrub, scan every byte and drawn row, and save only if nothing is found; else keep them to rescrub. */
async function scanAndSave(captures: Capture[], sensitive: Sensitive, plans: string[], version: string | undefined, runDir: string): Promise<void> {
  const prepared = captures.map(capture => prepare(capture, sensitive, version));
  const allRows = new Set<string>();
  const hits = new Map<string, number>();
  const count = (where: string, found: string[]) => {
    for (const category of found) hits.set(`${where}: ${category}`, (hits.get(`${where}: ${category}`) ?? 0) + 1);
  };
  for (const capture of prepared) {
    for (const bytes of capture.bytes) count(`${capture.name} bytes`, findSensitive(bytes, sensitive));
    const rows = await renderedRows(capture.replay);
    for (const row of rows) {
      count(`${capture.name} rows`, findSensitive(row, sensitive));
      allRows.add(row);
    }
  }
  const rowsFile = join(runDir, 'rows-for-reading.txt');
  writeFileSync(rowsFile, `${[...allRows].filter(row => row.length > 0).join('\n')}\n`);
  if (hits.size > 0) {
    for (const [what, n] of hits) log(`privacy scan: ${what} (${n})`);
    writeFileSync(join(runDir, UNSAVED), JSON.stringify({ version, plans, captures }), { mode: 0o600 });
    log(`nothing saved. Rows written for reading: ${rowsFile}; captures kept for --rescrub ${runDir}`);
    process.exitCode = 1;
    return;
  }
  mkdirSync(OUT, { recursive: true });
  for (const capture of prepared) {
    writeFileSync(join(OUT, `${capture.name}.ptylog.gz`), gzipSync(capture.ptylog, { level: 9 }));
    writeFileSync(join(OUT, `${capture.name}.expected.json`), `${JSON.stringify(capture.expected, null, 2)}\n`);
  }
  log(`privacy scan clean; ${prepared.length} captures saved to ${OUT}`);
  log(`READ IN FULL before committing: ${rowsFile} (${allRows.size} distinct rows)`);
}

/** `--rescrub <run folder>`: the captures a scan refused, scrubbed, scanned and saved again. */
async function rescrub(runDir: string): Promise<void> {
  if (!readFileSync(join(runDir, '.owner'), 'utf8').startsWith('spec-2136 scratch claude tower')) throw new Error(`${runDir} is not a scratch run folder`);
  const kept = JSON.parse(readFileSync(join(runDir, UNSAVED), 'utf8')) as { version?: string; plans: string[]; captures: Capture[] };
  const sensitive = gatherSensitive();
  for (const plan of kept.plans) addPlan(sensitive, plan);
  await scanAndSave(kept.captures, sensitive, kept.plans, kept.version, runDir);
}

async function main(): Promise<void> {
  if (RESCRUB !== '') return rescrub(resolve(RESCRUB));
  const scenarios = ONLY.length > 0 ? SCENARIOS.filter(scenario => ONLY.includes(scenario.name)) : SCENARIOS;
  if (scenarios.length === 0) throw new Error(`no scenario named ${ONLY.join(',')}`);
  const sensitive = gatherSensitive();
  const modelBefore = readModelKey();
  log(`~/.claude/settings.json model key before the run: ${String(modelBefore)}`);
  log(`Claude Code reads its records from ${realClaudeHome() === join(realHome(), '.claude') ? '~/.claude' : 'elsewhere'}`);

  const tower = await startScratchClaudeTower({ port: PORT, model: MODEL, thinking: THINKING, log, ...(STAND_IN === undefined ? {} : { standIn: STAND_IN }) });
  const captures: Capture[] = [];
  const plans: string[] = [];
  let driver: ClaudeSession | null = null;
  let failure: unknown = null;
  try {
    const setting = await fetch(`${tower.base}/api/conversation-view/setting`, {
      method: 'PUT', headers: tower.headers(), body: JSON.stringify({ conversationView: 'on' }),
    });
    if (setting.status !== 200) throw new Error(`setting the view on: HTTP ${setting.status}`);
    const state = await waitForArchitect(tower);
    driver = new ClaudeSession(tower, state, scenarios[0].cols, scenarios[0].rows);
    await driver.connect();
    await startUp(driver, tower, {
      log,
      mask: rows => masked(rows, sensitive),
      // The start screen names the model and, after it, the account's plan ("Haiku 5.5 · <plan>"):
      // an account fact, replaced like the account's own values.
      onComposer: rows => {
        for (const row of rows) {
          const plan = /\b(?:Haiku|Sonnet|Opus|Fable)\b[^·]*·\s*(.+?)\s*$/.exec(row)?.[1];
          if (plan !== undefined && plan.length >= 3) {
            plans.push(plan);
            addPlan(sensitive, plan);
          }
        }
      },
    });
    for (const scenario of scenarios) captures.push(await runTurn(driver, tower, scenario, sensitive));
  } catch (err) {
    failure = err;
  } finally {
    if (failure !== null) log(`stopped: ${(failure as Error).message}`);
    driver?.close();
    await tower.stop();
    checkModelKeyUnchanged(modelBefore);
    log(`~/.claude/settings.json model key after the run: unchanged (${String(modelBefore)})`);
  }
  if (failure !== null) {
    log(`nothing saved; run folder kept at ${tower.runDir}`);
    process.exitCode = 1;
    return;
  }

  const version = STAND_IN === undefined ? (/^(\d+\.\d+\.\d+)/.exec(tryRun('claude', ['--version']))?.[1] ?? driver?.version) : undefined;
  await scanAndSave(captures, sensitive, plans, version, tower.runDir);
}

await main();
