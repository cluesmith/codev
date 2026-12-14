/**
 * Spec 2296: what the comparison of the Attention lists costs when nothing changes, measured (Phase 7).
 *
 * A scratch Tower of its own (its own port, agent-farm, socket and HOME folders; never the live Tower on 4100,
 * no IDE, no real harness), with 20 running workspaces and 40 terminals (each workspace's architect, an inert
 * stand-in, and a shell). Each workspace has a Decisions file of 30 open items and 5 requests, two of them
 * answered; half the files hold a time-only stamp, which the page's reads parse every time and the comparison
 * may not (plan D13). No page is open and nothing changes.
 *
 * It reads Tower's own processor time (user and system, from `ps`) over the same span with
 * `machineManager.attentionChanges` on, then off, and prints the difference as a share of one core. The spec's
 * bound is 1%.
 *
 * Usage (from packages/codev, after `pnpm build`):
 *   TOWER_TEST_PORT=<free port, not 4100> npx tsx scripts/spec-2296-cost-harness.mts [--minutes 10]
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { writeShScript } from '../src/__tests__/helpers/warm-executables.js';
import { emptyUsageHome } from '../src/agent-farm/__tests__/e2e/usage-home-env.js';
import { writeAttentionChangesConfig } from '../src/agent-farm/__tests__/helpers/attention-changes-config.js';

const WORKSPACES = 20;
const ITEMS = 30;
const REQUESTS = 5;
const ANSWERED = 2;

const HERE = path.dirname(new URL(import.meta.url).pathname);
const port = Number(process.env.TOWER_TEST_PORT);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4100) {
  throw new Error("TOWER_TEST_PORT must name a free port that is not the live Tower's (4100).");
}
const minutesAt = process.argv.indexOf('--minutes');
const minutes = minutesAt === -1 ? 10 : Number(process.argv[minutesAt + 1]);
if (!(minutes > 0)) throw new Error('--minutes takes a number of minutes above 0.');
const towerServer = path.join(HERE, '../dist/agent-farm/servers/tower-server.js');
if (!existsSync(towerServer)) throw new Error(`No Tower build at ${towerServer}: run pnpm build first.`);
const managerStub = path.join(HERE, '../src/agent-farm/__tests__/helpers/machine-manager-stub.mjs');

const root = mkdtempSync('/tmp/s2296-cost-');
// Outside the temp roots a restarted Tower skips, and outside any checkout.
const workspacesRoot = realpathSync(mkdtempSync('/var/tmp/s2296-cost-ws-'));
const dirs = { agentFarm: path.join(root, 'af'), socket: path.join(root, 'sock'), home: path.join(root, 'home'), bin: path.join(root, 'bin') };
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
const url = `http://127.0.0.1:${port}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A `claude` the sign-in check reads as signed in, and an architect that does nothing.
const claude = path.join(dirs.bin, 'claude');
writeShScript(claude, '#!/bin/sh\ncase "$1" in\n  --version) echo "2.1.346 (Claude Code)" ;;\n  auth) echo \'{"loggedIn":true,"authMethod":"claude.ai"}\' ;;\nesac\n');
const inert = path.join(dirs.bin, 'inert-architect');
writeShScript(inert, '#!/bin/sh\nexec sleep 86400\n');

function env(): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) if (!/^(CLAUDE_CODE_|CLAUDECODE|CODEV_|TOWER_)/.test(name)) clean[name] = value;
  return {
    ...clean,
    HOME: dirs.home,
    CODEV_AGENT_FARM_DIR: dirs.agentFarm,
    SHELLPER_SOCKET_DIR: dirs.socket,
    CODEV_TOWER_MACHINE_MANAGER: '',
    CODEV_TOWER_MACHINE_MANAGER_COMMAND: `${process.execPath} ${managerStub}`,
    CODEV_CLAUDE_BIN: claude,
    ...emptyUsageHome(path.join(dirs.home, 'empty-usage-home')),
  };
}

async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await sleep(250);
  }
}

const key = (): string => readFileSync(path.join(dirs.agentFarm, 'local-key'), 'utf8').trim();

async function call(method: string, route: string, body?: unknown): Promise<Response> {
  const res = await fetch(`${url}${route}`, {
    method,
    headers: { 'codev-tower-key': key(), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
  return res;
}

/** Tower takes 10 activations a minute from one address: a refusal waits out the minute once. */
async function activate(enc: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${url}/api/workspaces/${enc}/activate`, { method: 'POST', headers: { 'codev-tower-key': key() } });
    if (res.ok) return;
    if (res.status !== 429 || attempt > 0) throw new Error(`activate: ${res.status} ${await res.text()}`);
    await sleep(61_000);
  }
}

function db<T>(read: (database: Database.Database) => T): T {
  const database = new Database(path.join(dirs.agentFarm, 'global.db'), { readonly: true, fileMustExist: true });
  try {
    return read(database);
  } finally {
    database.close();
  }
}

/** A process's processor time so far, user and system, in seconds, as `ps` reports it. */
function cpuSeconds(pid: number): number {
  const text = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text);
  if (match === null) throw new Error(`ps gave a time this cannot read: "${text}"`);
  const [, days, hours, mins, secs] = match;
  return Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(mins) * 60 + Number(secs);
}

const block = (id: string, stamp: string): string =>
  `### ${id} · ${stamp} · Which cover should ${id} print?\n\n- **Context:** two covers fit, and only one can be printed.\n\n**Your word:** \`blue\` / \`green\`\n`;

function makeWorkspaces(): string[] {
  return Array.from({ length: WORKSPACES }, (_, n) => {
    const workspace = path.join(workspacesRoot, `shop-${n + 1}`);
    mkdirSync(path.join(workspace, 'codev', 'state'), { recursive: true });
    mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: workspace });
    writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: inert, builder: 'bash', shell: 'bash' } }));
    const timeOnly = n % 2 === 0;
    const items = Array.from({ length: ITEMS }, (_, i) => block(`main-${i + 1}`, timeOnly ? `${(i % 12) + 1}:05 pm` : `2026-12-${String((i % 28) + 1).padStart(2, '0')} 9:45 am PT`));
    writeFileSync(path.join(workspace, 'codev', 'state', 'pending-decisions.md'), `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${items.join('\n')}\n## Ruled\n`);
    return workspace;
  });
}

let tower: ChildProcess | null = null;

async function main(): Promise<void> {
  writeAttentionChangesConfig(dirs.home, true);
  const workspaces = makeWorkspaces();
  const output: string[] = [];
  tower = spawn(process.execPath, [towerServer, String(port), '--log-file', path.join(root, 'tower.log')], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  tower.stdout!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  tower.stderr!.on('data', (chunk: Buffer) => output.push(chunk.toString()));
  let exited: string | null = null;
  tower.on('exit', (code, signal) => { exited = `exit ${code ?? signal}`; });
  const pid = tower.pid!;
  try {
    await until('the scratch Tower', () => {
      if (exited !== null) throw new Error(`the scratch Tower ended (${exited})`);
      return fetch(`${url}/health`).then((res) => (res.ok ? true : undefined), () => undefined);
    });
  } catch (err) {
    const log = path.join(root, 'tower.log');
    throw new Error(`${(err as Error).message}\n${output.join('').slice(-3000)}\n${existsSync(log) ? readFileSync(log, 'utf8').slice(-3000) : 'no log'}`);
  }

  for (const workspace of workspaces) {
    const enc = Buffer.from(workspace).toString('base64url');
    await activate(enc);
    await call('POST', `/workspace/${enc}/api/tabs/shell`);
    for (let r = 0; r < REQUESTS; r++) {
      const asked = (await (await call('POST', `/workspace/${enc}/api/decisions/requests`, { text: `Look into failure ${r + 1}`, requestId: randomUUID() })).json()) as { id: string };
      if (r < ANSWERED) await call('POST', `/workspace/${enc}/api/decisions/answer`, { id: asked.id, number: 1, answer: 'A full disk.', from: 'main' });
    }
  }
  const terminals = await until('40 terminals', () => {
    const n = db((d) => (d.prepare("SELECT COUNT(*) AS n FROM terminal_sessions WHERE workspace_path IS NOT NULL").get() as { n: number }).n);
    return n >= WORKSPACES * 2 ? n : undefined;
  });
  // Every workspace compared once, and no change left untold but by the gate.
  await until('a first comparison of every workspace', () => {
    const n = db((d) => (d.prepare("SELECT COUNT(DISTINCT workspace_path) AS n FROM attention_seen").get() as { n: number }).n);
    return n >= WORKSPACES ? true : undefined;
  }, 120_000);
  await sleep(60_000); // the messages of the first comparisons written, and the page-less steady state reached

  const changes = (): number => db((d) => (d.prepare('SELECT COUNT(*) AS n FROM attention_changes').get() as { n: number }).n);
  const span = minutes * 60_000;
  async function measure(on: boolean): Promise<{ cpu: number; wall: number; changes: number }> {
    writeAttentionChangesConfig(dirs.home, on);
    await sleep(30_000); // Tower reads the config again, and a tick under the old value ends
    const [cpu0, wall0, changes0] = [cpuSeconds(pid), Date.now(), changes()];
    await sleep(span);
    return { cpu: cpuSeconds(pid) - cpu0, wall: (Date.now() - wall0) / 1000, changes: changes() - changes0 };
  }
  const on = await measure(true);
  const off = await measure(false);
  const share = (r: { cpu: number; wall: number }) => (100 * r.cpu) / r.wall;
  console.log(`terminals: ${terminals}; workspaces: ${WORKSPACES}, ${ITEMS} items and ${REQUESTS} requests each, half the files with a time-only stamp`);
  console.log(`on:  ${on.cpu.toFixed(2)} s of processor in ${on.wall.toFixed(0)} s (${share(on).toFixed(3)}% of one core); changes found: ${on.changes}`);
  console.log(`off: ${off.cpu.toFixed(2)} s of processor in ${off.wall.toFixed(0)} s (${share(off).toFixed(3)}% of one core); changes found: ${off.changes}`);
  console.log(`the comparison, nothing changing: ${(share(on) - share(off)).toFixed(3)}% of one core`);
}

async function stop(): Promise<void> {
  if (tower?.pid !== undefined) {
    const pid = tower.pid;
    await fetch(`${url}/api/shutdown`, { method: 'POST', headers: { 'codev-tower-key': key() } }).catch(() => undefined);
    await until('the scratch Tower to exit', () => { try { process.kill(pid, 0); return undefined; } catch { return true; } }, 30_000).catch(() => process.kill(pid, 'SIGKILL'));
  }
  // The terminals' shellpers outlive Tower; each names its socket in the run's folder, and its program ends with it.
  const left = execFileSync('ps', ['-ww', '-A', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .flatMap((line) => { const m = /^\s*(\d+)\s+(.*)$/.exec(line); return m && m[2].includes(root) && Number(m[1]) !== process.pid ? [Number(m[1])] : []; });
  for (const pid of left) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  rmSync(root, { recursive: true, force: true });
  rmSync(workspacesRoot, { recursive: true, force: true });
}

main().then(stop, async (err) => {
  console.error(err);
  await stop();
  process.exitCode = 1;
});
