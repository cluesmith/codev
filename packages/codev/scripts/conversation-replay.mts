/**
 * Spec 2136: play a conversation into a scratch Tower's conversation view, with no Claude Code at all.
 * For a trial through Codev Cloud, or a look at the view by hand. Not published (`scripts/` is outside
 * the package's `files`, but for the install scripts).
 *
 * Run from `packages/codev`, with the scratch Tower already running:
 *
 *   npx tsx scripts/conversation-replay.mts --port <port> --state <its CODEV_AGENT_FARM_DIR> --home <its HOME>
 *       [--turns 3] [--first 30] [--gap 20] [--paragraphs 40] [--step-ms 700]
 *
 * On that Tower and in its HOME, nowhere else:
 * - it turns the conversation view on (the Tower-wide setting, `PUT api/conversation-view/setting`);
 * - it makes a fixture workspace under `<home>/workspaces/`. The workspace's architect is an echo
 *   stand-in: its terminal runs `cat`, so whatever is written to it is drawn on its screen. The script
 *   activates the workspace and prints the page's path;
 * - it writes a record of invented history under `<home>/.claude/projects/` and reports the session;
 * - after `--first` seconds, it plays `--turns` turns, `--gap` seconds apart. Each turn draws Claude Code's
 *   screen in the stand-in's terminal: the prompt, then a reply of `--paragraphs` numbered paragraphs, one
 *   every `--step-ms`, so a gap or a repeat shows. Tower's live card reads that screen. The script then
 *   records the reply, so the formatted reply replaces the card, and reports the turn's end. It prints
 *   the time the first paragraph was drawn and the time the reply was recorded, for the two bounds
 *   (first words on the card within 1.5 s; the formatted reply within 1 s).
 *
 * It refuses port 4100, the default state directory and the person's own `~/.claude`
 * (`lib/replay-target.mts`). It reads the key from `--state`, so a Tower on `--port` with any other state
 * directory refuses every call it makes (401).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { assistant, everyKindSession, prompt, resetFixtures, text } from '../../../apps/web/__tests__/conversation/fixtures.js';
import { encodeClaudeProjectDir } from '../src/agent-farm/utils/claude-session-discovery.js';
import { STUB } from '../src/agent-farm/__tests__/e2e/conversation-tower-driver.js';
import { RecordFile } from '../src/agent-farm/__tests__/e2e/conversation-record.js';
import { ClaudeScreen } from '../src/agent-farm/__tests__/e2e/conversation-screen.js';
import { checkReplayTarget } from './lib/replay-target.mjs';

const ARCHITECT = 'main';
/** Tower sets a turn's mark on its next reading of the screen: a reply is drawn no sooner (`LIVE_READ_MS` and a margin). */
const MARK_READING_MS = 1_500;
/** Tower answers at most this many activations a minute from one client. */
const ACTIVATION_WAIT_MS = 75_000;

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const now = () => new Date().toISOString();

function options(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (!name.startsWith('--') || value === undefined) throw new Error(`expected --name value pairs, at: ${name}`);
    out[name.slice(2)] = value;
  }
  const known = new Set(['port', 'state', 'home', 'turns', 'first', 'gap', 'paragraphs', 'step-ms']);
  for (const name of Object.keys(out)) if (!known.has(name)) throw new Error(`unknown option --${name}`);
  return out;
}

function count(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (!/^[0-9]+$/.test(value)) throw new Error(`--${name} must be a whole number (given: ${value})`);
  return Number(value);
}

function fail(err: unknown): never {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

function configure(argv: string[]) {
  const given = options(argv);
  const target = checkReplayTarget({ port: given.port, state: given.state, home: given.home }, userInfo().homedir);
  const keyFile = path.join(target.state, 'local-key');
  if (!existsSync(keyFile)) throw new Error(`no key at ${keyFile}: is --state the scratch Tower's CODEV_AGENT_FARM_DIR, and is it running?`);
  return {
    target,
    key: readFileSync(keyFile, 'utf8').trim(),
    turns: count(given.turns, 3, 'turns'),
    firstSeconds: count(given.first, 30, 'first'),
    gapSeconds: count(given.gap, 20, 'gap'),
    paragraphs: count(given.paragraphs, 40, 'paragraphs'),
    stepMs: count(given['step-ms'], 700, 'step-ms'),
  };
}

const config = (() => {
  try {
    return configure(process.argv.slice(2));
  } catch (err) {
    return fail(err);
  }
})();
const { target, key, turns, firstSeconds, gapSeconds, paragraphs, stepMs } = config;
const base = `http://127.0.0.1:${target.port}`;

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(`${base}${route}`, {
    method,
    headers: { 'codev-tower-key': key, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function json<T>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await call(method, route, body);
  const answer = await res.text();
  if (res.status === 401) throw new Error(`Tower on port ${target.port} refused the key from ${target.state}: it is not that Tower's state directory`);
  if (!res.ok) throw new Error(`Tower ${method} ${route}: ${res.status} ${answer}`);
  return (answer === '' ? null : JSON.parse(answer)) as T;
}

/** A fixture workspace whose architect is the echo stand-in, activated. */
async function makeWorkspace(): Promise<{ path: string; enc: string }> {
  const root = path.join(target.home, 'workspaces');
  mkdirSync(path.join(root, 'bin'), { recursive: true });
  const stub = path.join(root, 'bin', 'claude');
  if (!existsSync(stub)) writeFileSync(stub, STUB, { mode: 0o755 });
  const dir = realpathSync(mkdtempSync(path.join(root, 'sample-project-')));
  mkdirSync(path.join(dir, 'codev'), { recursive: true });
  mkdirSync(path.join(dir, '.codev'), { recursive: true });
  writeFileSync(path.join(dir, '.codev', 'config.json'), JSON.stringify({
    shell: { architect: stub, architectHarness: 'claude', shell: 'bash' },
  }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const enc = Buffer.from(dir).toString('base64url');
  const deadline = Date.now() + ACTIVATION_WAIT_MS;
  for (;;) {
    const res = await call('POST', `/api/workspaces/${enc}/activate`);
    if (res.ok) break;
    const answer = await res.text();
    if (res.status === 401) throw new Error(`Tower on port ${target.port} refused the key from ${target.state}`);
    if (Date.now() > deadline) throw new Error(`could not activate ${dir}: ${res.status} ${answer}`);
    await sleep(res.status === 429 ? 2_000 : 500);
  }
  return { path: dir, enc };
}

async function architectTerminal(enc: string): Promise<string> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const state = await json<{ architects?: Array<{ name?: string; terminalId?: string }> }>('GET', `/workspace/${enc}/api/state`);
    const found = state.architects?.find(candidate => (candidate.name ?? ARCHITECT) === ARCHITECT);
    if (found?.terminalId) return found.terminalId;
    await sleep(250);
  }
  throw new Error('the architect never got a terminal');
}

/** The `--session-id` Tower launched the stand-in with, from the stand-in's notes. */
async function launchSession(workspace: string): Promise<string> {
  const notes = path.join(workspace, '.claude-stub', `${ARCHITECT}.args`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(notes)) {
      const args = readFileSync(notes, 'utf8').split('\n');
      const at = args.indexOf('--session-id');
      if (at !== -1 && args[at + 1]) return args[at + 1];
    }
    await sleep(100);
  }
  throw new Error('the architect was launched with no --session-id');
}

function paragraph(turn: number, index: number): string {
  return `Paragraph ${index} of ${paragraphs}, turn ${turn}. The sample project holds one source file, which doubles a number; this sentence is invented and only gives the card something to follow.`;
}

async function main(): Promise<void> {
  await json('PUT', '/api/conversation-view/setting', { conversationView: 'on' });
  const workspace = await makeWorkspace();
  const terminalId = await architectTerminal(workspace.enc);
  const sessionId = await launchSession(workspace.path);
  const record = new RecordFile(
    path.join(target.home, '.claude', 'projects', encodeClaudeProjectDir(workspace.path), `${sessionId}.jsonl`),
    sessionId,
    workspace.path,
  );

  let lastAt = 0;
  const report = async (event: string, extra: { at?: number; record?: string } = {}): Promise<void> => {
    const at = Math.max(extra.at ?? Date.now(), lastAt + 1);
    lastAt = at;
    const res = await call('POST', '/api/agent-lifecycle', {
      agent: { kind: 'architect', workspacePath: workspace.path, name: ARCHITECT },
      sessionId,
      event,
      at,
      ...(extra.record === undefined ? {} : { record: extra.record }),
    });
    if (res.status !== 204) throw new Error(`lifecycle ${event}: ${res.status} ${await res.text()}`);
  };

  resetFixtures();
  record.write(everyKindSession());
  // Started an hour ago by its report, so the turns' own times are never stale.
  await report('session-started', { at: Date.now() - 3_600_000, record: record.path });

  const screen = new ClaudeScreen(
    data => json('POST', `/api/terminals/${encodeURIComponent(terminalId)}/write`, { data }).then(() => undefined),
    () => json('GET', `/api/terminals/${encodeURIComponent(terminalId)}`),
  );

  console.log(`${now()} the view is on; workspace ${workspace.path}`);
  console.log(`${now()} the page: ${base}/workspace/${workspace.enc}/ (through Codev Cloud: workspace/${workspace.enc}/ under the Tower's address)`);
  console.log(`${now()} on the architect's pane choose Conversation; the first turn starts in ${firstSeconds} s`);
  await sleep(firstSeconds * 1000);

  for (let turn = 1; turn <= turns; turn += 1) {
    if (turn > 1) await sleep(gapSeconds * 1000);
    const asked = `An invented prompt, turn ${turn}: tell me about the sample project.`;
    await screen.beginTurn(asked, { thinking: true });
    await report('turn-started');
    record.write([prompt(asked)]);
    console.log(`${now()} turn ${turn} started`);
    await sleep(MARK_READING_MS);

    const shown: string[] = [];
    for (let index = 1; index <= paragraphs; index += 1) {
      shown.push(paragraph(turn, index));
      await screen.reply(`turn-${turn}`, shown.join('\n\n'), { thinking: false, tokens: index * 40 });
      if (index === 1) console.log(`${now()} turn ${turn}: paragraph 1 drawn (the card should show it within 1.5 s)`);
      await sleep(stepMs);
    }
    await screen.status(null);
    record.write([assistant(`m-turn-${turn}`, [text(shown.join('\n\n'))])]);
    console.log(`${now()} turn ${turn}: reply recorded (the formatted reply should replace the card within 1 s)`);
    await report('turn-ended');
    console.log(`${now()} turn ${turn} ended`);
  }
  console.log(`${now()} done; the workspace stays active. Run again for a new workspace and more turns.`);
}

main().catch(fail);
