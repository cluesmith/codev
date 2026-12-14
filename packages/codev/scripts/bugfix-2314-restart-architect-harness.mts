/**
 * Issue #2314: acceptance harness. An architect stopped and added again comes back where its
 * conversation went on, driven as a person does it: the terminal stopped through Tower, then the real
 * `afx workspace add-architect --name <name>`.
 *
 * On a scratch Tower of its own (its own port, agent-farm, socket and HOME folders; never the live
 * Tower on 4100, no Machine Manager, no IDE), with a stand-in `claude` that writes to its record what
 * Claude Code writes when its terminal is stopped and when it resumes. The records are made up, in the
 * shape of a conversation Claude Code's background daemon took on: the stored record ends two days
 * back; one record derived from it was spoken in a minute ago; a holder process has its session.
 *
 *   1. `second`, its row without a launch record: stop, add. It must resume a copy of the derived
 *      session, and the row must name the copy.
 *   2. The same architect as if already resumed into the stale record and spoken to there: stop, add.
 *      It must stay there. A line is then said in the derived record: stop, add, and it is back.
 *   3. Two records derived from the stored one: stop, add. It resumes the stored record and the command
 *      prints the WARNING.
 *   4. `main`, and everything stopped as a reboot does (Tower and every session process), then
 *      `afx workspace start`: it must resume a copy of its derived session.
 *
 * Usage (from packages/codev, after `pnpm build`); `--dist <dir>` runs another build:
 *   TOWER_TEST_PORT=<free port, not 4100> npx tsx scripts/bugfix-2314-restart-architect-harness.mts [--dist dist]
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { emptyUsageHome } from '../src/agent-farm/__tests__/e2e/usage-home-env.js';
import { encodeClaudeProjectDir } from '../src/agent-farm/utils/claude-session-discovery.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const port = Number(process.env.TOWER_TEST_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4100) {
  throw new Error('TOWER_TEST_PORT must name a free port that is not the live Tower\'s (4100).');
}
const distAt = process.argv.indexOf('--dist');
const dist = path.resolve(distAt === -1 ? path.join(HERE, '../dist') : process.argv[distAt + 1]);
const towerServer = path.join(dist, 'agent-farm/servers/tower-server.js');
if (!existsSync(towerServer)) throw new Error(`No Tower build at ${towerServer}: run pnpm build first.`);

const root = mkdtempSync('/tmp/b2314-');
// Outside the temp roots a restarted Tower skips, and outside any checkout.
const workspacesRoot = mkdtempSync('/var/tmp/b2314-ws-');
const dirs = { agentFarm: path.join(root, 'af'), socket: path.join(root, 'sock'), home: path.join(root, 'home'), bin: path.join(root, 'bin') };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
const workspace = realpathSync(mkdtempSync(path.join(workspacesRoot, 'ws-')));
const projectDir = path.join(dirs.home, '.claude', 'projects', encodeClaudeProjectDir(workspace));
mkdirSync(projectDir, { recursive: true });
const towerLog = path.join(root, 'tower.log');
const url = `http://127.0.0.1:${port}`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The stand-in `claude`: its record gets the lines Claude Code writes at a resume and at a stop. */
writeFileSync(path.join(dirs.bin, 'claude'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.346 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') { console.log('{"loggedIn":true,"authMethod":"claude.ai"}'); process.exit(0); }
const after = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const resumed = after('--resume');
const session = after('--session-id') ?? resumed;
const write = (...lines) => appendFileSync(${JSON.stringify(projectDir)} + '/' + session + '.jsonl', lines.map(l => JSON.stringify({ ...l, sessionId: session }) + '\\n').join(''));
const now = () => new Date().toISOString();
if (args.includes('--fork-session')) write({ type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: resumed, via: 'fork' }] }, { type: 'user', timestamp: now(), message: { role: 'user', content: 'copied' } });
else if (resumed) write({ type: 'tools-used', tools: [] }, { type: 'assistant', timestamp: now(), message: { role: 'assistant', model: '<synthetic>', content: [] } });
else write({ type: 'mode', mode: 'default' });
const stop = () => { write({ type: 'last-prompt', lastPrompt: 'x' }, { type: 'api-request-route', provider: 'p' }, { type: 'cost-state', totalDuration: 1, startTime: 1 }); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGHUP', stop); process.on('SIGINT', stop);
process.stdin.resume();
setInterval(() => {}, 1000);
`, { mode: 0o755 });

function env(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) if (!/^(CLAUDE_CODE_|CLAUDECODE|CODEV_|TOWER_)/.test(name)) clean[name] = value;
  return {
    ...clean,
    PATH: `${dirs.bin}:${process.env.PATH}`,
    HOME: dirs.home,
    CODEV_AGENT_FARM_DIR: dirs.agentFarm,
    SHELLPER_SOCKET_DIR: dirs.socket,
    CODEV_TOWER_PORT: String(port),
    CODEV_TOWER_MACHINE_MANAGER: 'off',
    CODEV_CLAUDE_BIN: path.join(dirs.bin, 'claude'),
    ...emptyUsageHome(path.join(dirs.home, 'empty-usage-home')),
  };
}

// --- checks ------------------------------------------------------------------------------------

let failed = 0;
function check(what: string, ok: boolean, saw?: string): void {
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${!ok && saw ? `\n        saw: ${saw}` : ''}`);
}

// --- the Tower ---------------------------------------------------------------------------------

let tower: ChildProcess | null = null;

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(150);
  }
}

async function startTower(): Promise<void> {
  tower = spawn(process.execPath, [towerServer, String(port), '--log-file', towerLog], { env: env(), stdio: 'ignore' });
  await until('the scratch Tower', () => fetch(`${url}/health`).then(() => true, () => undefined));
}

async function call(method: string, route: string): Promise<Response> {
  return fetch(`${url}${route}`, { method, headers: { 'codev-tower-key': readFileSync(path.join(dirs.agentFarm, 'local-key'), 'utf8').trim() } });
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function stopTower(): Promise<void> {
  const pid = tower?.pid;
  if (pid === undefined) return;
  await call('POST', '/api/shutdown').catch(() => undefined);
  await until('the scratch Tower to exit', () => (alive(pid) ? undefined : true));
  tower = null;
}

/** The real command, from the workspace. */
function afx(...args: string[]): string {
  // As bin/afx.js does, over the build under test.
  const run = `await import(${JSON.stringify(path.join(dist, 'lib/process-bootstrap.js'))}); await (await import(${JSON.stringify(path.join(dist, 'agent-farm/cli.js'))})).runAgentFarm(process.argv.slice(1));`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', run, '--', ...args], { cwd: workspace, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function db<T>(read: (database: Database.Database) => T): T {
  const database = new Database(path.join(dirs.agentFarm, 'global.db'), { fileMustExist: true });
  try { return read(database); } finally { database.close(); }
}

const rowSession = (name: string): string => db(d => (d.prepare('SELECT session_id FROM architect WHERE workspace_path = ? AND id = ?').get(workspace, name) as { session_id: string }).session_id);

/** The row as an install from before launch records left it. */
function oldRow(name: string, sessionId: string): void {
  db(d => d.prepare('UPDATE architect SET session_id = ?, profile = NULL, harness = NULL, command = NULL WHERE workspace_path = ? AND id = ?').run(sessionId, workspace, name));
}

/** Each process of this run's stand-in claude, or of its session processes. */
function processes(pattern: string): Array<{ pid: number; args: string }> {
  return execFileSync('ps', ['-ww', '-A', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    return match && match[2].includes(pattern) ? [{ pid: Number(match[1]), args: match[2] }] : [];
  });
}

async function stopTerminal(name: string): Promise<void> {
  const id = db(d => (d.prepare("SELECT id FROM terminal_sessions WHERE type = 'architect' AND role_id = ?").get(name) as { id: string }).id);
  const res = await call('DELETE', `/api/terminals/${id}`);
  if (!res.ok) throw new Error(`stop ${name}: ${res.status}`);
}

/** Wait until no stand-in runs on `session`: it wrote its last lines. */
async function ended(session: string): Promise<void> {
  await until('the stand-in to end', () => (processes(path.join(dirs.bin, 'claude')).some(p => p.args.includes(session)) ? undefined : true));
}

/** The launched stand-in's argv: the one whose command line names `session`. */
const launched = (session: string): Promise<string> => until(`a launch on ${session.slice(0, 8)}`, () => processes(path.join(dirs.bin, 'claude')).find(p => !p.args.includes('shellper-main') && p.args.includes(session))?.args);

// --- the records -------------------------------------------------------------------------------

const MINUTE = 60_000;
const recordPath = (id: string): string => path.join(projectDir, `${id}.jsonl`);
function say(id: string, at: number, before: object[] = [], after: object[] = []): void {
  const lines = [...before, { type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: 'a line' } }, ...after];
  appendFileSync(recordPath(id), lines.map(line => `${JSON.stringify({ ...line, sessionId: id })}\n`).join(''));
  utimesSync(recordPath(id), new Date(at), new Date(at));
}

const holders: number[] = [];
/** A process holding `id`, its parent init, as Claude Code's daemon's is. */
function hold(id: string): void {
  holders.push(Number(execFileSync('sh', ['-c', '"$0" -e "setInterval(() => {}, 1000)" b2314-daemon-stand-in --session-id "$1" >/dev/null 2>&1 & echo $!', process.execPath, id], { encoding: 'utf8' }).trim()));
}

/**
 * The conversation of running architect `name`, as if the daemon took it on: the record its terminal runs
 * on (and its row names) two days old, one derived from it a minute old and held.
 */
async function movedConversation(name: string): Promise<{ stored: string; derived: string }> {
  const [stored, derived] = [rowSession(name), randomUUID()];
  await until(`${name}'s record`, () => (existsSync(recordPath(stored)) ? true : undefined));
  say(stored, Date.now() - 2 * 24 * 60 * MINUTE, [], [{ type: 'continued-in', continuedInSessionId: derived }]);
  derivedRecord(derived, stored, Date.now() - MINUTE);
  hold(derived);
  return { stored, derived };
}

function derivedRecord(id: string, from: string, at: number): void {
  say(id, at, [{ type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: from, via: 'compact' }, { type: 'claude_code_session', id: from, via: 'fork' }] }]);
}

/** The restarted architect runs a copy of `derived`, and its row names the copy. */
async function checkCopyOf(derived: string, name: string): Promise<void> {
  const session = rowSession(name);
  const args = await launched(session);
  check(`${name} resumes a copy of the derived session, and its row names the copy`, args.includes(`--resume ${derived} --fork-session --session-id ${session}`), args);
}

// --- the run -----------------------------------------------------------------------------------

try {
  mkdirSync(path.join(workspace, 'codev'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: workspace });
  await startTower();
  afx('workspace', 'start', '--no-browser');
  afx('workspace', 'add-architect', '--name', 'second');

  console.log('1. Stopped through Tower, then `afx workspace add-architect`.');
  const { stored, derived } = await movedConversation('second');
  oldRow('second', stored);
  check('before the stop, the derived record is the newer file', statSync(recordPath(derived)).mtimeMs > statSync(recordPath(stored)).mtimeMs);
  await stopTerminal('second');
  await ended(stored);
  check('the stop left the stored record the newer file', statSync(recordPath(stored)).mtimeMs > statSync(recordPath(derived)).mtimeMs);
  const added = afx('workspace', 'add-architect', '--name', 'second');
  console.log(added.trim().replace(/^/gm, '      | '));
  await checkCopyOf(derived, 'second');
  check('the command says where the conversation went on, with no WARNING', added.includes('its conversation had moved on') && !added.includes('WARNING'), added);

  console.log('2. Already resumed into the stale record, and spoken to there.');
  await stopTerminal('second');
  oldRow('second', stored);
  say(stored, Date.now());
  afx('workspace', 'add-architect', '--name', 'second');
  check('it stays in the record it was spoken to in last', rowSession('second') === stored && (await launched(stored)).includes(`--resume ${stored}`));
  say(derived, Date.now() + 1);
  await stopTerminal('second');
  afx('workspace', 'add-architect', '--name', 'second');
  await checkCopyOf(derived, 'second');

  console.log('3. Two records go on from the stored one: neither is chosen.');
  await stopTerminal('second');
  oldRow('second', stored);
  derivedRecord(randomUUID(), stored, Date.now());
  const forked = afx('workspace', 'add-architect', '--name', 'second');
  console.log(forked.trim().replace(/^/gm, '      | '));
  check('it resumes the stored record, and the command prints the WARNING', rowSession('second') === stored && /WARNING: architect 'second' resumes an older record/.test(forked), forked);
  check('Tower\'s log has the WARNING', /\[WARN\] WARNING: architect 'second' resumes an older record/.test(readFileSync(towerLog, 'utf8')));

  console.log('4. Everything stopped, as a reboot does, then `afx workspace start`.');
  const main = await movedConversation('main');
  oldRow('main', main.stored);
  await stopTower();
  for (const shellper of processes('shellper-main').filter(p => p.args.includes(dirs.bin) || p.args.includes(workspace))) process.kill(shellper.pid, 'SIGTERM');
  await until('every session process to end', () => (processes(path.join(dirs.bin, 'claude')).length === 0 ? true : undefined));
  check('the stop left the stored record the newer file', statSync(recordPath(main.stored)).mtimeMs > statSync(recordPath(main.derived)).mtimeMs);
  await startTower();
  const started = afx('workspace', 'start', '--no-browser');
  await checkCopyOf(main.derived, 'main');
  check('the command says where main\'s conversation went on', /Architect 'main': its conversation had moved on/.test(started), started);
  check('every holder was left running', holders.every(alive));
} finally {
  await call('POST', `/api/workspaces/${Buffer.from(workspace).toString('base64url')}/deactivate`).catch(() => undefined);
  await stopTower().catch(err => console.error(err));
  for (const pid of holders) if (alive(pid)) process.kill(pid, 'SIGTERM');
  for (const left of processes(root)) if (left.pid !== process.pid) process.kill(left.pid, 'SIGTERM');
  if (process.argv.includes('--keep')) console.log(`kept ${root}`);
  else for (const dir of [root, workspacesRoot]) rmSync(dir, { recursive: true, force: true });
}
console.log(failed === 0 ? 'All checks passed.' : `${failed} check(s) FAILED.`);
process.exitCode = failed === 0 ? 0 : 1;
