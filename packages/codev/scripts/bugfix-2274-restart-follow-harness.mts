/**
 * Issue #2274: acceptance harness. After the agent moved to a derived record, a Tower restart must
 * leave the conversation view on the record the agent is in, and a line sent there must be shown as
 * taken, with no lifecycle report after the restart (the agent's state is not known).
 *
 * On a scratch Tower of its own (its own port, agent-farm, socket and HOME folders under one run
 * folder, the workspace under /var/tmp; never the live Tower on 4100, no Machine
 * Manager, no IDE), with the input suite's stand-in
 * `claude` as the architect (`claude-stand-in.ts`), it:
 *
 *   1. writes the launch record A and reports A, as the reporter would;
 *   2. writes the derived record B (`derived-from` A, via compact) and reports a turn in B;
 *   3. restarts the Tower (`/api/shutdown`, as `afx tower stop`; the stand-in's session process
 *      outlives it), then reports nothing more;
 *   4. opens the dashboard at phone width, then desktop: the view must show B's newest entry; a long
 *      line that wraps is typed and sent, the stand-in takes it, and the harness writes it into B
 *      as Claude Code would: the line must read Sent, never "not taken";
 *   5. sends one more line that no record shows: with the state not known, the view must say it
 *      cannot tell and offer the terminal, never Press Enter;
 *   6. (issue #2275) moves the conversation as Claude Code's background daemon does: a holder process
 *      whose parent is init, as the daemon's is, takes session D (`--session-id D` in its command
 *      line), record D is derived from B (via fork), and nothing is reported for it. The view must
 *      follow D, and a line sent there must read Sent;
 *   7. kills the architect's process (a failing exit): the relaunch must resume D as a copy in a new
 *      session C (`--resume D --fork-session --session-id C`), the row must name C, Tower's log must
 *      say in words that the holder is left alive, and the holder must still be running;
 *   8. writes record C (derived from D) as Claude Code would: the view must follow it, and a line sent
 *      there must read Sent;
 *   9. (issue #2274, the case a move after the install leaves: the row names the session the daemon
 *      holds) a second holder takes session C, and the architect's process is killed again: the
 *      relaunch must resume C as a copy in a new session E, the row must name E, Tower's log must say
 *      the holder is left alive, and the holder must still be running.
 *
 * Screenshots go to `--out`. `--tower-dist <dir>` runs another build's Tower and dashboard (the
 * `dist` of a checkout without the fix, to see the fault); the stand-in and records are this
 * checkout's. Everything it starts is stopped, and its run folder removed, before it exits.
 *
 * Usage (from packages/codev, after `pnpm build`):
 *   TOWER_TEST_PORT=<free port, not 4100> npx tsx scripts/bugfix-2274-restart-follow-harness.mts \
 *     [--out ../../codev/reviews/bugfix-2274] [--label fixed] [--tower-dist dist] [--keep]
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { chromium, type Browser, type Page } from '@playwright/test';
import { standInCommand } from '../src/agent-farm/__tests__/e2e/conversation-input-driver.js';
import type { ConversationSite } from '../src/agent-farm/__tests__/e2e/conversation-tower-driver.js';
import { standInFiles, type StandInState } from '../src/agent-farm/__tests__/e2e/claude-stand-in.js';
import { RecordFile } from '../src/agent-farm/__tests__/e2e/conversation-record.js';
import { emptyUsageHome } from '../src/agent-farm/__tests__/e2e/usage-home-env.js';
import { encodeClaudeProjectDir } from '../src/agent-farm/utils/claude-session-discovery.js';
import { assistant, prompt, resetFixtures, text } from '../../../apps/web/__tests__/conversation/fixtures.js';
import { DESKTOP, PHONE, rememberFlipped, type Viewport } from '../../../apps/web/playwright/conversation/driver.js';

const LIVE_TOWER_PORT = 4100;
const HERE = path.dirname(new URL(import.meta.url).pathname);

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? fallback : process.argv[at + 1];
}

const port = Number(process.env.TOWER_TEST_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === LIVE_TOWER_PORT) {
  throw new Error('TOWER_TEST_PORT must name a free port that is not the live Tower\'s (4100).');
}
const out = path.resolve(arg('out', path.join(HERE, '../../../codev/reviews/bugfix-2274')));
const label = arg('label', 'fixed');
const towerDist = path.resolve(arg('tower-dist', path.join(HERE, '../dist')));
const keep = process.argv.includes('--keep');
const towerServer = path.join(towerDist, 'agent-farm/servers/tower-server.js');
if (!existsSync(towerServer)) throw new Error(`No Tower build at ${towerServer}: run pnpm build first.`);

// The run folder: short, for the session processes' sockets (as the browser suites' own runs).
const root = mkdtempSync('/tmp/b2274-');
// The workspace is outside the temp roots a restarted Tower skips on reconnect (/tmp, /var/folders),
// and outside any checkout (Tower refuses to activate a builder worktree's folder).
const workspacesRoot = mkdtempSync('/var/tmp/b2274-ws-');
const dirs = { agentFarm: path.join(root, 'af'), socket: path.join(root, 'sock'), home: path.join(root, 'home'), workspaces: workspacesRoot };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
mkdirSync(path.join(dirs.home, '.claude', 'projects'), { recursive: true });
const claudeCheck = path.join(root, 'check', 'claude');
mkdirSync(path.dirname(claudeCheck), { recursive: true });
writeFileSync(claudeCheck, [
  '#!/bin/sh',
  'case "$1" in',
  "  --version) echo '2.1.346 (Claude Code)' ;;",
  "  auth) echo '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}' ;;",
  '  *) exit 2 ;;',
  'esac',
  '',
].join('\n'), { mode: 0o755 });
const usageHome = emptyUsageHome(path.join(dirs.home, 'empty-usage-home'));
const towerLog = path.join(root, 'tower.log');
const url = `http://127.0.0.1:${port}`;
mkdirSync(out, { recursive: true });

const steps: string[] = [];
function note(line: string): void {
  steps.push(line);
  console.log(line);
}

// --- the Tower ---------------------------------------------------------------------------------

let tower: ChildProcess | null = null;

function towerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // Nothing of the Claude Code session running this harness reaches the scratch Tower.
  for (const [name, value] of Object.entries(process.env)) if (!/^(CLAUDE_CODE_|CLAUDECODE|CODEV_)/.test(name)) env[name] = value;
  return {
    ...env,
    CODEV_AGENT_FARM_DIR: dirs.agentFarm,
    SHELLPER_SOCKET_DIR: dirs.socket,
    HOME: dirs.home,
    CLAUDE_CONFIG_DIR: '',
    CODEV_TOWER_KEY: '',
    CODEV_TOWER_MACHINE_MANAGER: 'off',
    CODEV_CLAUDE_BIN: claudeCheck,
    TOWER_ARCHITECT_CMD: '',
    ...usageHome,
  };
}

async function startTower(): Promise<void> {
  tower = spawn(process.execPath, [towerServer, String(port), '--log-file', towerLog], { env: towerEnv(), stdio: 'ignore' });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await fetch(`${url}/health`);
      return;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error('The scratch Tower did not start listening within 30 s');
    await sleep(200);
  }
}

function key(): string {
  return readFileSync(path.join(dirs.agentFarm, 'local-key'), 'utf-8').trim();
}

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(`${url}${route}`, {
    method,
    headers: { 'codev-tower-key': key(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function stopTower(): Promise<void> {
  if (tower === null) return;
  const res = await call('POST', '/api/shutdown').catch(() => null);
  if (res !== null && res.status !== 202) throw new Error(`The scratch Tower refused to shut down (${res.status})`);
  const pid = tower.pid;
  const deadline = Date.now() + 20_000;
  while (pid !== undefined && running(pid)) {
    if (Date.now() > deadline) throw new Error(`The scratch Tower (pid ${pid}) did not exit within 20 s`);
    await sleep(100);
  }
  tower = null;
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Every process's pid and command line. */
function processTable(): Array<{ pid: number; args: string }> {
  return execFileSync('ps', ['-ww', '-A', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), args: match[2] }] : [];
  });
}

/** Issue #2275: the stand-ins for Claude Code's background daemon, each holding a session by its command line. */
const holders: number[] = [];

/** A holder of `sessionId` whose parent is init, as the daemon's is: started from a shell that exits at once. */
function startHolder(sessionId: string): number {
  const pid = Number(execFileSync('sh', ['-c', `"$0" -e 'setInterval(() => {}, 1000)' daemon-stand-in --session-id "$1" >/dev/null 2>&1 & echo $!`, process.execPath, sessionId], { encoding: 'utf8' }).trim());
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('The holder did not start');
  holders.push(pid);
  return pid;
}

/** Kill the architect's stand-in on `sessionId` (a failing exit), and wait for the relaunch that copies `from`. */
async function killAndAwaitCopy(sessionId: string, from: string): Promise<{ pid: number; args: string } | undefined> {
  const standIns = processTable().filter(entry => entry.args.includes('claude-stand-in.ts') && entry.args.includes(`--session-id ${sessionId}`));
  if (standIns.length === 0) throw new Error('The architect\'s stand-in process was not found');
  for (const entry of standIns) process.kill(entry.pid, 'SIGTERM');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await sleep(250);
    const relaunched = processTable().find(entry => entry.args.includes('claude-stand-in.ts') && entry.args.includes(`--resume ${from} --fork-session`));
    if (relaunched !== undefined) return relaunched;
  }
  return undefined;
}

// --- the workspace and its agent ---------------------------------------------------------------

const site = { root } as ConversationSite;
const workspaceDir = realpathSync(mkdtempSync(path.join(dirs.workspaces, 'accept-')));
const enc = Buffer.from(workspaceDir).toString('base64url');
const ARCHITECT = 'main';

function makeWorkspace(): void {
  mkdirSync(path.join(workspaceDir, 'codev'), { recursive: true });
  mkdirSync(path.join(workspaceDir, '.codev'), { recursive: true });
  const claude = standInCommand(site);
  writeFileSync(path.join(workspaceDir, '.codev', 'config.json'), JSON.stringify({
    shell: { architect: claude, architectHarness: 'claude', builder: claude, builderHarness: 'claude', shell: 'bash' },
  }));
  execFileSync('git', ['init', '-q'], { cwd: workspaceDir });
}

async function architectTerminal(): Promise<string> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const res = await call('GET', `/workspace/${enc}/api/state`);
    if (res.ok) {
      const state = await res.json() as { architects?: Array<{ name?: string; terminalId?: string }> };
      const architect = state.architects?.find(candidate => (candidate.name ?? ARCHITECT) === ARCHITECT);
      if (architect?.terminalId) return architect.terminalId;
    }
    await sleep(250);
  }
  throw new Error('The architect never got a terminal');
}

function architectRow(): string | null {
  const db = new Database(path.join(dirs.agentFarm, 'global.db'), { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('SELECT session_id FROM architect WHERE workspace_path = ? AND id = ?').get(workspaceDir, ARCHITECT) as { session_id: string | null } | undefined;
    return row?.session_id ?? null;
  } finally {
    db.close();
  }
}

let lastAt = 0;
async function report(sessionId: string, event: string, record?: string): Promise<void> {
  lastAt = Math.max(Date.now(), lastAt + 1);
  const res = await call('POST', '/api/agent-lifecycle', {
    agent: { kind: 'architect', workspacePath: workspaceDir, name: ARCHITECT },
    sessionId,
    event,
    at: lastAt,
    ...(record === undefined ? {} : { record }),
  });
  if (res.status !== 204) throw new Error(`lifecycle ${event}: ${res.status} ${await res.text()}`);
}

function recordPath(sessionId: string): string {
  return path.join(dirs.home, '.claude', 'projects', encodeClaudeProjectDir(workspaceDir), `${sessionId}.jsonl`);
}

function standIn(): StandInState {
  return JSON.parse(readFileSync(standInFiles(workspaceDir, ARCHITECT).state, 'utf-8')) as StandInState;
}

/** The stand-in ends its turn on screen, so the next line is taken at an idle prompt. */
async function endTurn(): Promise<void> {
  const { commands } = standInFiles(workspaceDir, ARCHITECT);
  appendFileSync(commands, `${JSON.stringify({ op: 'end' })}\n`);
  const wanted = readFileSync(commands, 'utf8').split('\n').filter(line => line !== '').length;
  const deadline = Date.now() + 10_000;
  while (standIn().done < wanted) {
    if (Date.now() > deadline) throw new Error('The stand-in did not end its turn within 10 s');
    await sleep(20);
  }
}

async function untilTaken(line: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!standIn().taken.some(taken => taken.text === line)) {
    if (Date.now() > deadline) throw new Error(`The stand-in never took: ${line.slice(0, 40)}…`);
    await sleep(100);
  }
}

// --- the page ----------------------------------------------------------------------------------

async function openView(browser: Browser, viewport: Viewport): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    ...(viewport.touch ? { isMobile: true, hasTouch: true } : {}),
  });
  const pageUrl = `${url}/workspace/${enc}/`;
  await rememberFlipped(context, pageUrl, ['architect']);
  const page = await context.newPage();
  await page.goto(pageUrl);
  if (viewport.touch) {
    await page.getByRole('tab').filter({ has: page.locator('.tab-label').getByText('Architect', { exact: true }) }).click();
  }
  await page.locator('.cv-view').first().waitFor({ state: 'visible' });
  return page;
}

async function send(page: Page, viewport: Viewport, line: string): Promise<void> {
  const view = page.locator('.cv-view').first();
  const box = view.getByRole('textbox', { name: 'Type to the agent' });
  await box.fill(line);
  if (viewport.touch) await view.getByRole('button', { name: 'Send', exact: true }).tap();
  else await box.press('Enter');
}

function rowOf(page: Page, line: string) {
  return page.locator('.cv-view').first().locator('.cv-list > article', { hasText: line.slice(0, 60) });
}

async function wordOf(page: Page, line: string): Promise<string> {
  return (await rowOf(page, line).locator('.cv-sent-word').textContent())?.trim() ?? '';
}

async function shot(page: Page, name: string): Promise<void> {
  const file = path.join(out, `${label}-${name}.png`);
  await page.screenshot({ path: file });
  note(`  screenshot ${path.relative(process.cwd(), file)}`);
}

/**
 * Open the view at `viewport`, check it follows `record` (its newest entry is `newest`), send a long
 * line, write it into `record` once taken (as Claude Code would), and check it reads Sent. The newest
 * entry after.
 */
async function followAndSend(browser: Browser, viewport: Viewport, record: RecordFile, newest: string | undefined, what: string, name: string): Promise<string | undefined> {
  const tag = viewport.touch ? 'phone' : 'desktop';
  const page = await openView(browser, viewport);
  const following = await page.waitForFunction(
    wanted => document.querySelector('.cv-view')?.getAttribute('data-newest') === wanted,
    newest,
    { timeout: 15_000 },
  ).then(() => true, () => false);
  check(following, `the view follows ${what} (its newest entry is ${what}'s), ${viewport.name}`);
  const stateLine = (await page.locator('.cv-view').first().locator('.cv-state-line').textContent())?.trim() ?? '';
  note(`  state line: "${stateLine}"`);
  const line = `${tag} ${name}: a long line that wraps across the rows of the box and of the terminal, `.repeat(4).trim();
  await send(page, viewport, line);
  await untilTaken(line);
  const after = record.write([prompt(line)]).at(-1);
  await page.waitForFunction(wanted => document.querySelector('.cv-view')?.getAttribute('data-newest') === wanted, after, { timeout: 10_000 }).catch(() => undefined);
  await sleep(3_500);
  const word = await wordOf(page, line);
  check(word === 'Sent', `the line taken in ${what} reads "Sent" (it reads "${word}"), ${viewport.name}`);
  await shot(page, `${tag}-${name}`);
  await endTurn();
  await page.context().close();
  return after;
}

// --- the run -----------------------------------------------------------------------------------

const failures: string[] = [];
function check(ok: boolean, what: string): void {
  note(`  ${ok ? 'PASS' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}

async function run(): Promise<void> {
  makeWorkspace();
  await startTower();
  note(`Scratch Tower on port ${port} (${label}: ${process.argv.includes('--tower-dist') ? 'the build given' : 'this checkout\'s build'}).`);
  const activated = await call('POST', `/api/workspaces/${enc}/activate`);
  if (!activated.ok) throw new Error(`activate: ${activated.status} ${await activated.text()}`);
  await architectTerminal();
  const launched = architectRow();
  if (launched === null) throw new Error('The architect has no launch session in its row');
  note('1. Launch record A written and reported.');
  resetFixtures();
  const recordA = new RecordFile(recordPath(launched), launched, workspaceDir);
  recordA.write([prompt('Look at the failing test'), assistant('m1', [text('It fails because the fixture is stale.')])]);
  await report(launched, 'session-started', recordA.path);

  const derived = randomUUID();
  note('2. The agent goes on in derived record B (derived-from A, via compact); a turn in B is reported.');
  const recordB = new RecordFile(recordPath(derived), derived, workspaceDir);
  mkdirSync(path.dirname(recordB.path), { recursive: true });
  appendFileSync(recordB.path, `${JSON.stringify({ type: 'derived-from', v: 1, sessionId: derived, sessions: [{ type: 'claude_code_session', id: launched, via: 'compact' }] })}\n`);
  // B's newest entry, which each line written into B moves on.
  let newestB = recordB.write([prompt('Carry on after the compaction'), assistant('m2', [text('Carrying on in the new record.')])]).at(-1);
  await report(derived, 'turn-started', recordB.path);
  await report(derived, 'turn-ended');
  await sleep(300);
  check(architectRow() === derived, 'the architect\'s row names B before the restart');

  note('3. Tower restarts; nothing is reported after it.');
  await stopTower();
  await startTower();
  await architectTerminal();
  check(architectRow() === derived, 'the architect\'s row still names B after the restart');
  const setting = await call('PUT', '/api/conversation-view/setting', { conversationView: 'on' });
  if (!setting.ok) throw new Error(`conversation view setting: ${setting.status} ${await setting.text()}`);

  const browser = await chromium.launch();
  try {
    for (const viewport of [PHONE, DESKTOP]) {
      const tag = viewport.touch ? 'phone' : 'desktop';
      note(`4. The view, ${viewport.name}.`);
      const page = await openView(browser, viewport);
      const following = await page.waitForFunction(
        wanted => document.querySelector('.cv-view')?.getAttribute('data-newest') === wanted,
        newestB,
        { timeout: 10_000 },
      ).then(() => true, () => false);
      check(following, 'the view follows B (its newest entry is B\'s)');
      const stateLine = (await page.locator('.cv-view').first().locator('.cv-state-line').textContent())?.trim() ?? '';
      note(`  state line: "${stateLine}"`);

      const line = `${tag}: a long line that wraps across the rows of the box and of the terminal, `.repeat(4).trim();
      await send(page, viewport, line);
      await untilTaken(line);
      // Claude Code writes the line into the record it is in, within milliseconds.
      newestB = recordB.write([prompt(line)]).at(-1);
      await page.waitForFunction(wanted => document.querySelector('.cv-view')?.getAttribute('data-newest') === wanted, newestB, { timeout: 10_000 }).catch(() => undefined);
      await sleep(3_500);
      const word = await wordOf(page, line);
      check(word === 'Sent', `the line taken reads "Sent" (it reads "${word}")`);
      check(await rowOf(page, line).getByRole('button', { name: 'Press Enter in the terminal' }).count() === 0, 'no Press Enter on the line taken');
      await shot(page, `${tag}-taken`);
      await endTurn();

      note(`5. A line no record shows, ${viewport.name}.`);
      const unseen = `${tag}: a line the view never sees in a record`;
      await send(page, viewport, unseen);
      await untilTaken(unseen);
      await sleep(4_000);
      const doubt = await wordOf(page, unseen);
      note(`  it reads "${doubt}"`);
      check(doubt !== 'Claude Code has not taken this line yet', 'never "not taken" when the state is not known');
      check(await rowOf(page, unseen).getByRole('button', { name: 'Press Enter in the terminal' }).count() === 0, 'no Press Enter when the view cannot tell');
      await shot(page, `${tag}-cannot-tell`);
      await endTurn();
      await page.context().close();
    }

    note('6. Issue #2275: the conversation moves into a holder process (as Claude Code\'s background daemon), in record D derived from B; nothing is reported for it.');
    const moved = randomUUID();
    const holder = startHolder(moved);
    const recordD = new RecordFile(recordPath(moved), moved, workspaceDir);
    appendFileSync(recordD.path, `${JSON.stringify({ type: 'derived-from', v: 1, sessionId: moved, sessions: [{ type: 'claude_code_session', id: derived, via: 'fork' }] })}\n`);
    let newestD = recordD.write([prompt('Carry on in the background'), assistant('m3', [text('Carrying on in the moved record.')])]).at(-1);
    for (const viewport of [PHONE, DESKTOP]) newestD = await followAndSend(browser, viewport, recordD, newestD, 'D', 'moved');

    note('7. The architect\'s process is killed (a failing exit); Tower relaunches it.');
    const relaunched = await killAndAwaitCopy(launched, moved);
    const copy = relaunched === undefined ? null : /--session-id ([0-9a-f-]{36})/.exec(relaunched.args)?.[1] ?? null;
    check(relaunched !== undefined && relaunched.args.includes(`--resume ${moved} --fork-session --session-id ${copy}`), 'the relaunch resumes D as a copy in a new session C');
    check(copy !== null && copy !== moved && architectRow() === copy, 'the architect\'s row names C');
    const logged = readFileSync(towerLog, 'utf8').split('\n').find(line => line.includes('stays alive on session')) ?? '';
    check(logged.includes(`stays alive on session ${moved.slice(0, 8)}…, idle; Codev does not stop it or touch it.`), 'Tower\'s log says in words that the holder is left alive');
    // The ids are this run's own, written as the record's letters (public text carries no session ids).
    const said = logged.replace(/^.*?Architect/, 'Architect').replace(workspaceDir, '<workspace>')
      .replaceAll(moved.slice(0, 8), '<D>').replaceAll((copy ?? '').slice(0, 8) || '<none>', '<C>');
    note(`  Tower's log: "${said}"`);
    check(running(holder), 'the holder is still running');

    note('8. Claude Code writes the copy C (derived from D); the view follows the row.');
    if (copy === null) throw new Error('No copy session to write');
    const recordC = new RecordFile(recordPath(copy), copy, workspaceDir);
    appendFileSync(recordC.path, `${JSON.stringify({ type: 'derived-from', v: 1, sessionId: copy, sessions: [{ type: 'claude_code_session', id: moved, via: 'fork' }] })}\n`);
    let newestC = recordC.write([prompt('Back in my own terminal'), assistant('m4', [text('Carrying on in the copy.')])]).at(-1);
    for (const viewport of [PHONE, DESKTOP]) newestC = await followAndSend(browser, viewport, recordC, newestC, 'C', 'restarted');

    note('9. Issue #2274: a second holder takes C, the session the row names, and the architect\'s process is killed again.');
    const second = startHolder(copy);
    const again = await killAndAwaitCopy(copy, copy);
    const copyE = again === undefined ? null : /--session-id ([0-9a-f-]{36})/.exec(again.args)?.[1] ?? null;
    check(again !== undefined && copyE !== null && again.args.includes(`--resume ${copy} --fork-session --session-id ${copyE}`), 'the relaunch resumes C as a copy in a new session E');
    check(copyE !== null && copyE !== copy && architectRow() === copyE, 'the architect\'s row names E');
    const loggedE = readFileSync(towerLog, 'utf8').split('\n').find(line => line.includes(`its session ${copy.slice(0, 8)}… is held by another process`)) ?? '';
    check(loggedE.includes(`stays alive on session ${copy.slice(0, 8)}…, idle; Codev does not stop it or touch it.`), 'Tower\'s log says in words that the holder is left alive');
    const saidE = loggedE.replace(/^.*?Architect/, 'Architect').replace(workspaceDir, '<workspace>')
      .replaceAll(copy.slice(0, 8), '<C>').replaceAll((copyE ?? '').slice(0, 8) || '<none>', '<E>');
    note(`  Tower's log: "${saidE}"`);
    check(running(second), 'the second holder is still running');
  } finally {
    await browser.close();
  }
}

async function teardown(): Promise<void> {
  for (const pid of holders) {
    if (!running(pid)) continue;
    process.kill(pid, 'SIGTERM');
    for (let i = 0; i < 50 && running(pid); i += 1) await sleep(100);
    if (running(pid)) console.error(`A holder (pid ${pid}) did not exit`);
  }
  await call('POST', `/api/workspaces/${enc}/deactivate`).catch(() => undefined);
  await stopTower().catch(err => console.error(String(err)));
  if (!keep) {
    rmSync(root, { recursive: true, force: true });
    rmSync(workspacesRoot, { recursive: true, force: true });
  }
}

try {
  await run();
} catch (err) {
  failures.push(err instanceof Error ? err.message : String(err));
  console.error(err);
} finally {
  await teardown();
}
writeFileSync(path.join(out, `${label}-harness.txt`), `${steps.join('\n')}\n\n${failures.length === 0 ? 'All checks passed.' : `Failed:\n${failures.map(f => `- ${f}`).join('\n')}`}\n`);
console.log(failures.length === 0 ? 'All checks passed.' : `${failures.length} failed.`);
process.exit(failures.length === 0 ? 0 : 1);
