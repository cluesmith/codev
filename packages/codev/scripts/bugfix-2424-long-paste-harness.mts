/**
 * Issue #2424 — long `afx send` messages, end to end, through a throwaway Tower.
 *
 * A REAL Tower (this checkout's `dist`), REAL shellpers and REAL pseudo-terminals; in each
 * terminal, the stand-in reader `bugfix-2424-paste-reader.mjs` in place of Claude Code (it turns
 * bracketed paste on, draws Claude Code's input box, reads slowly, and keeps every byte it reads).
 * Messages go in through `POST /api/send`, so the render gate, the mailbox, the per-terminal
 * lock, the paced chunked write, the socket to the shellper and the shellper's write into the
 * pseudo-terminal are all the production ones. Each received message is compared byte for byte
 * with the frame Tower stored for it (`mailbox.formatted_message`): a missing span is reported
 * by offset and by 500-byte paste piece, and a damaged message by the order its pieces arrived
 * in (the field specimen's was `0,1,4,2,3,5…14`).
 *
 * The field condition (the issue's comments): several long messages to DIFFERENT terminals in
 * the same second, one of them first held `busy`, on a busy machine. `--parallel` sends them at
 * once; `--busy-first` makes terminal 0's box occupied for `--busy-ms` just before each round;
 * the `--stall-*` options stop a process (SIGSTOP) for a while and let it run again (SIGCONT),
 * over and over while the messages go out: for Tower, a delayed event loop (before the fix its
 * paced writes' timers came due together and could run out of order); for the shellpers, frames
 * that arrive together; for the readers, a program that does not read for a while. Stopping a
 * process loads nothing.
 *
 * Isolation: the Tower gets its own port, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`
 * under `--work`, `NODE_ENV=test`, no Machine Manager. Workspaces live under `--work` too.
 * Everything it started is stopped at the end (one SIGTERM each).
 *
 * Usage (from packages/codev, after `pnpm build`):
 *   node --experimental-strip-types scripts/bugfix-2424-long-paste-harness.mts --work <dir> \
 *     [--port 14724] [--terminals 4] [--rounds 4] [--sizes 1024,7168,16384,49152] \
 *     [--parallel] [--busy-first] [--busy-ms 400] [--read-delay-ms 2] \
 *     [--stall-tower 60/20] [--stall-shellper 60/20] [--stall-reader 0/0] \
 *     [--label name] [--out ../../codev/evidence/2424-long-paste]
 *
 * Output: `<out>/<label>-<timestamp>/{summary.md,results.json}`. Message content is generated
 * here; nothing real is sent or kept.
 */

import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import net from 'node:net';
import { randomBytes } from 'node:crypto';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

// ---------------------------------------------------------------- args

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

const WORK = arg('work', '');
if (!WORK) throw new Error('--work <dir> is required (a scratch folder; its path must be short, see below)');
const PORT = Number(arg('port', '14724'));
if (PORT === 4100) throw new Error('--port 4100 is the live Tower; pick another');
const TERMINALS = Number(arg('terminals', '4'));
const ROUNDS = Number(arg('rounds', '4'));
const SIZES = arg('sizes', '1024,7168,16384,49152').split(',').map(Number);
const PARALLEL = flag('parallel');
const BUSY_FIRST = flag('busy-first');
const BUSY_MS = Number(arg('busy-ms', '400'));
const READ_DELAY_MS = Number(arg('read-delay-ms', '2'));
const LABEL = arg('label', 'run');
const OUT_ROOT = resolve(arg('out', '../../codev/evidence/2424-long-paste'));

function parseStall(spec: string): { stopMs: number; runMs: number } {
  const [stop, run] = spec.split('/').map(Number);
  return { stopMs: stop || 0, runMs: run || 0 };
}
const STALL_TOWER = parseStall(arg('stall-tower', '0/0'));
const STALL_SHELLPER = parseStall(arg('stall-shellper', '0/0'));
const STALL_READER = parseStall(arg('stall-reader', '0/0'));
/** How long the stalls go on after a round's sends start. */
const STALL_WINDOW_MS = Number(arg('stall-window-ms', '3000'));

const HERE = import.meta.dirname;
const TOWER_SERVER = resolve(HERE, '../dist/agent-farm/servers/tower-server.js');
const READER = resolve(HERE, 'bugfix-2424-paste-reader.mjs');
/** A long frame's body is cut into pieces of this many bytes (PASTE_CHUNK_BYTES less the two markers). */
const PIECE = 500;
const PASTE_BEGIN = Buffer.from('\x1b[200~');
const PASTE_END = Buffer.from('\x1b[201~');

if (!existsSync(TOWER_SERVER)) throw new Error(`no ${TOWER_SERVER}: run \`pnpm build\` in packages/codev first`);

const work = resolve(WORK);
mkdirSync(work, { recursive: true });
const afDir = join(work, 'af');
const sockDir = join(work, 's');
const binDir = join(work, 'bin');
for (const d of [afDir, sockDir, binDir]) mkdirSync(d, { recursive: true });
// sun_path is 104 bytes on macOS: `<sockDir>/shellper-<uuid>.sock` must fit.
if (Buffer.byteLength(join(sockDir, `shellper-${'x'.repeat(36)}.sock`)) > 103) {
  throw new Error(`--work ${work} is too long for a Unix socket path under it; use a shorter one`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- message bodies

/** Words mixing one- to four-byte UTF-8, so a piece boundary lands near every width. */
const WORDS = ['alpha', 'café', 'naïve', 'über', '—', '中文', '✓', '😀', 'résumé', 'Ω', 'delta', 'Straße', '→', 'ångström', 'κόσμε', '日本語', 'test', '🚀', 'ñ', 'end'];

/** A body of exactly `bytes` UTF-8 bytes, unique to `tag`, in lines of about 80 bytes. */
function makeBody(tag: string, bytes: number): string {
  let seed = [...tag].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rand = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  let out = '';
  let size = 0;
  let line = 0;
  let lineBytes = 0;
  const push = (s: string): boolean => {
    const n = Buffer.byteLength(s);
    if (size + n > bytes) return false;
    out += s;
    size += n;
    lineBytes += n;
    return true;
  };
  push(`${tag} L${String(line).padStart(4, '0')} `);
  while (size < bytes) {
    if (lineBytes > 80) {
      line++;
      lineBytes = 0;
      if (!push(`\n${tag} L${String(line).padStart(4, '0')} `)) break;
      continue;
    }
    if (!push(`${WORDS[Math.floor(rand() * WORDS.length)]} `)) break;
  }
  while (size < bytes) push('.');
  return out;
}

// ---------------------------------------------------------------- Tower

async function portOpen(port: number): Promise<boolean> {
  return new Promise((r) => {
    const s = new net.Socket();
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); r(true); });
    s.on('timeout', () => { s.destroy(); r(false); });
    s.on('error', () => r(false));
    s.connect(port, '127.0.0.1');
  });
}

if (await portOpen(PORT)) throw new Error(`port ${PORT} is in use; pick another --port`);

// The throwaway Tower's own key: it reads `local-key` from its agent-farm folder, and every
// request here presents it.
const KEY = randomBytes(32).toString('hex');
writeFileSync(join(afDir, 'local-key'), KEY, { mode: 0o600 });

const towerEnv = {
  ...process.env,
  NODE_ENV: 'test',
  AF_TEST_DB: `test-${PORT}.db`,
  CODEV_AGENT_FARM_DIR: afDir,
  SHELLPER_SOCKET_DIR: sockDir,
  CODEV_TOWER_MACHINE_MANAGER: 'off',
};
const tower: ChildProcess = spawn(process.execPath, [TOWER_SERVER, String(PORT)], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: towerEnv,
});
let towerLog = '';
tower.stdout?.on('data', (d) => (towerLog += d.toString()));
tower.stderr?.on('data', (d) => (towerLog += d.toString()));
{
  const deadline = Date.now() + 20_000;
  while (!(await portOpen(PORT))) {
    if (Date.now() > deadline) {
      tower.kill('SIGTERM');
      throw new Error(`Tower did not start:\n${towerLog.slice(-2000)}`);
    }
    await sleep(200);
  }
}

const base = `http://127.0.0.1:${PORT}`;
const terms: Term[] = [];

/** Stop everything this run started: workspaces, Tower, then one SIGTERM for each process left under the work folder. */
let tornDown = false;
async function teardown(): Promise<number[]> {
  if (tornDown) return [];
  tornDown = true;
  for (const t of terms) {
    await fetch(`${base}/api/workspaces/${enc(t.workspace)}/deactivate`, { method: 'POST', headers: { 'codev-tower-key': KEY }, signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
  // A stalled process cannot exit: let every one of ours run again first.
  for (const pid of [tower.pid!, ...ownProcesses('both')]) try { process.kill(pid, 'SIGCONT'); } catch { /* gone */ }
  tower.kill('SIGTERM');
  await new Promise<void>((r) => { if (tower.exitCode !== null) r(); tower.on('exit', () => r()); setTimeout(r, 5000); });
  const strays = ownProcesses('both');
  for (const pid of strays) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  return strays;
}
process.on('uncaughtException', async (err) => {
  process.stderr.write(`${err.stack ?? err}\n`);
  await teardown();
  process.exit(1);
});
process.on('unhandledRejection', async (err) => {
  process.stderr.write(`${(err as Error)?.stack ?? err}\n`);
  await teardown();
  process.exit(1);
});
const enc = (p: string) => Buffer.from(p).toString('base64url');

async function post(path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'codev-tower-key': KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

// ---------------------------------------------------------------- terminals

const wrapper = join(binDir, 'claude');
writeFileSync(wrapper, `#!/bin/sh\n# Issue #2424: the stand-in reader, named as Claude Code so Tower's gate reads it with that profile.\nexec '${process.execPath}' '${READER}' "$@"\n`);
chmodSync(wrapper, 0o755);

interface Term {
  index: number;
  workspace: string;
  roleId: string;
  terminalId: string;
  out: string;
  pid?: number;
}

for (let i = 0; i < TERMINALS; i++) {
  // Tower names a workspace by its real path (/tmp is /private/tmp on macOS); so must the sends.
  mkdirSync(join(work, `ws${i}`, 'codev'), { recursive: true });
  const ws = realpathSync(join(work, `ws${i}`));
  mkdirSync(join(ws, '.codev'), { recursive: true });
  writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({ shell: { architect: 'sh -c "sleep 3600"', builder: 'bash', shell: 'bash' } }));
  writeFileSync(join(ws, '.builder-start.sh'), '#!/bin/bash\nexec claude\n');
  let ok = false;
  let last = '';
  for (let attempt = 0; attempt < 40 && !ok; attempt++) {
    const r = await post(`/api/workspaces/${enc(ws)}/activate`);
    ok = r.status < 300;
    last = `${r.status} ${r.text.slice(0, 300)}`;
    if (!ok) await sleep(500);
  }
  if (!ok) throw new Error(`could not activate ${ws}: ${last}`);
  const out = join(work, `reader${i}`);
  for (const ext of ['.raw', '.reads.jsonl', '.pid']) rmSync(out + ext, { force: true });
  const roleId = `builder-bugfix-${9000 + i}`;
  const r = await post('/api/terminals', {
    command: wrapper,
    args: ['--out', out, '--read-delay-ms', String(READ_DELAY_MS), '--busy-ms', String(BUSY_MS)],
    cwd: ws,
    cols: 120,
    rows: 40,
    workspacePath: ws,
    type: 'builder',
    roleId,
    persistent: true,
  });
  if (r.status !== 201) throw new Error(`terminal ${i}: ${r.status} ${r.text}`);
  terms.push({ index: i, workspace: ws, roleId, terminalId: r.json.id, out });
}

// Every reader up and drawn.
for (const t of terms) {
  const deadline = Date.now() + 15_000;
  while (!existsSync(`${t.out}.pid`)) {
    if (Date.now() > deadline) throw new Error(`reader ${t.index} never started`);
    await sleep(100);
  }
  t.pid = Number(readFileSync(`${t.out}.pid`, 'utf8'));
}
await sleep(1500);

/**
 * This run's own processes, by what they run: a shellper whose config names this run's socket
 * folder, or a reader writing under this run's folder. Never matched by a mere mention of the
 * folder: the shell that started this harness names it too.
 */
function ownProcesses(kind: 'shellper' | 'reader' | 'both'): number[] {
  const ps = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const shellper = (l: string) => /\bshellper-main\.js\b/.test(l) && l.includes(JSON.stringify(sockDir).slice(1, -1));
  const reader = (l: string) => l.includes(READER) && l.includes(`--out ${work}`);
  return ps.split('\n')
    .map((l) => l.trim())
    .filter((l) => (kind !== 'reader' && shellper(l)) || (kind !== 'shellper' && reader(l)))
    .map((l) => Number(l.split(/\s+/, 1)[0]))
    .filter((pid) => pid !== process.pid);
}
const shellperPids = () => ownProcesses('shellper');

// ---------------------------------------------------------------- stalls

async function stall(pids: number[], spec: { stopMs: number; runMs: number }, until: number): Promise<number> {
  if (spec.stopMs <= 0) return 0;
  if (pids.length === 0) throw new Error('a stall was asked for, but no process of this run was found to stall');
  let cycles = 0;
  while (Date.now() < until) {
    for (const pid of pids) try { process.kill(pid, 'SIGSTOP'); } catch { /* gone */ }
    await new Promise((r) => setTimeout(r, spec.stopMs));
    for (const pid of pids) try { process.kill(pid, 'SIGCONT'); } catch { /* gone */ }
    cycles++;
    await new Promise((r) => setTimeout(r, spec.runMs));
  }
  return cycles;
}

// Note: while Tower is stopped this process's own timers still run, so the stall loop for Tower
// runs here, never inside Tower.

// ---------------------------------------------------------------- compare

interface Span { from: number; to: number }
/** Missing and extra spans of `got` against `exp`, by re-anchoring on the next 24 bytes. */
function compare(exp: Buffer, got: Buffer): { missing: Span[]; extra: Span[]; lostSync: boolean } {
  const missing: Span[] = [];
  const extra: Span[] = [];
  let i = 0;
  let j = 0;
  const A = 24;
  while (i < exp.length && j < got.length) {
    if (exp[i] === got[j]) { i++; j++; continue; }
    const k = exp.indexOf(got.subarray(j, Math.min(got.length, j + A)), i);
    if (k !== -1) { missing.push({ from: i, to: k }); i = k; continue; }
    const m = got.indexOf(exp.subarray(i, Math.min(exp.length, i + A)), j);
    if (m !== -1) { extra.push({ from: j, to: m }); j = m; continue; }
    return { missing, extra, lostSync: true };
  }
  if (i < exp.length) missing.push({ from: i, to: exp.length });
  if (j < got.length) extra.push({ from: j, to: got.length });
  return { missing, extra, lostSync: false };
}

/**
 * The order in which `exp`'s 500-byte pieces (cut as `chunkForPty` cuts them, never inside a UTF-8
 * sequence) appear in `got`, e.g. `0,1,4,2,3,5…14`; a piece not found at all is `xN`.
 */
function pieceOrder(exp: Buffer, got: Buffer): string {
  const found: { piece: number; at: number }[] = [];
  let n = 0;
  for (let a = 0; a < exp.length; n++) {
    let e = Math.min(exp.length, a + PIECE);
    while (e < exp.length && e > a && (exp[e] & 0xc0) === 0x80) e--;
    found.push({ piece: n, at: got.indexOf(exp.subarray(a, e)) });
    a = e;
  }
  const lost = found.filter((f) => f.at === -1).map((f) => `x${f.piece}`);
  const order = found.filter((f) => f.at !== -1).sort((x, y) => x.at - y.at).map((f) => f.piece);
  // Runs of consecutive pieces shortened to `a…b`.
  const parts: string[] = [];
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1] === order[j] + 1) j++;
    parts.push(j - i >= 2 ? `${order[i]}…${order[j]}` : order.slice(i, j + 1).join(','));
    i = j + 1;
  }
  return [...parts, ...lost].join(',');
}

// The comparison must see what it is here to see: a whole piece gone, the text either side joined.
{
  const exp = Buffer.from(makeBody('selfcheck', 4000).replace(/\n/g, '\r'));
  const got = Buffer.concat([exp.subarray(0, 1000), exp.subarray(1500, 2000), exp.subarray(2500)]);
  const c = compare(exp, got);
  const shape = c.missing.map((m) => `${m.from}+${m.to - m.from}`).join(',');
  if (shape !== '1000+500,2000+500' || c.extra.length || c.lostSync) throw new Error(`compare() self-check failed: ${shape}`);
}

// ---------------------------------------------------------------- rounds

const dbPath = join(afDir, `test-${PORT}.db`);
const rawSize = (t: Term) => (existsSync(`${t.out}.raw`) ? statSync(`${t.out}.raw`).size : 0);

interface Trial {
  round: number;
  terminal: number;
  bodyBytes: number;
  frameBytes: number;
  pieces: number;
  firstAnswer: string;
  finalStatus: string;
  delivered: boolean;
  verified?: boolean;
  unverifiedCause?: string;
  received: boolean;
  whole: boolean;
  markers: string;
  enterAfter: boolean;
  missing: { offset: number; bytes: number; piece: number; pieceOffset: number }[];
  extraBytes: number;
  lostSync: boolean;
  /** The order the pieces arrived in, e.g. `0,1,4,2,3,5…14` (a piece never found: `xN`). */
  order: string;
  reads: number;
  largestRead: number;
  spanMs: number;
}
const trials: Trial[] = [];
const stallCycles = { tower: 0, shellper: 0, reader: 0 };

for (let round = 0; round < ROUNDS; round++) {
  const before = terms.map(rawSize);
  const readsBefore = terms.map((t) => (existsSync(`${t.out}.reads.jsonl`) ? readFileSync(`${t.out}.reads.jsonl`, 'utf8').split('\n').filter(Boolean).length : 0));
  const sizes = terms.map((t) => SIZES[(round + t.index) % SIZES.length]);
  const bodies = terms.map((t) => makeBody(`R${round}T${t.index}`, sizes[t.index]));

  if (BUSY_FIRST && terms[0].pid) process.kill(terms[0].pid, 'SIGUSR1');
  await sleep(50);

  const until = Date.now() + STALL_WINDOW_MS;
  const stalls = Promise.all([
    stall([tower.pid!], STALL_TOWER, until).then((n) => (stallCycles.tower += n)),
    stall(shellperPids(), STALL_SHELLPER, until).then((n) => (stallCycles.shellper += n)),
    stall(terms.map((t) => t.pid!).filter(Boolean), STALL_READER, until).then((n) => (stallCycles.reader += n)),
  ]);

  const send = (t: Term) => post('/api/send', {
    to: t.roleId,
    message: bodies[t.index],
    from: 'architect',
    workspace: t.workspace,
    fromWorkspace: t.workspace,
  });
  const answers: any[] = [];
  if (PARALLEL) {
    answers.push(...(await Promise.all(terms.map(send))));
  } else {
    for (const t of terms) answers.push(await send(t));
  }
  await stalls;

  // Every row delivered (a held one by the backstop), then every reader quiet.
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const rows = answers.map((a) => a.json?.mailboxId as string);
  const deadline = Date.now() + 60_000;
  const rowOf = (id: string) => db.prepare('SELECT status, reason, detail, formatted_message FROM mailbox WHERE id = ?').get(id) as { status: string; reason: string | null; detail: string | null; formatted_message: string } | undefined;
  while (rows.some((id) => rowOf(id)?.status !== 'delivered') && Date.now() < deadline) await sleep(200);
  let last = terms.map(rawSize);
  for (let quiet = 0; quiet < 5 && Date.now() < deadline; ) {
    await sleep(200);
    const now = terms.map(rawSize);
    quiet = now.every((n, k) => n === last[k]) ? quiet + 1 : 0;
    last = now;
  }

  for (const t of terms) {
    const id = rows[t.index];
    const row = id ? rowOf(id) : undefined;
    const answer = answers[t.index].json ?? {};
    const frame = row?.formatted_message ?? '';
    // What the paste carries: newlines as CR, and no paste markers of the frame's own.
    const inner = Buffer.from(frame.replace(/\r?\n/g, '\r').split('\x1b[200~').join('').split('\x1b[201~').join(''), 'utf8');
    const raw = existsSync(`${t.out}.raw`) ? readFileSync(`${t.out}.raw`) : Buffer.alloc(0);
    const got = raw.subarray(before[t.index]);
    let body = got;
    let markers = '';
    if (body.subarray(0, PASTE_BEGIN.length).equals(PASTE_BEGIN)) { markers += 'begin'; body = body.subarray(PASTE_BEGIN.length); } else markers += 'no-begin';
    let enterAfter = false;
    if (body.length > 0 && body[body.length - 1] === 0x0d) { enterAfter = true; body = body.subarray(0, body.length - 1); }
    if (body.subarray(body.length - PASTE_END.length).equals(PASTE_END)) { markers += '+end'; body = body.subarray(0, body.length - PASTE_END.length); } else markers += '+no-end';
    const cmp = compare(inner, body);
    const readLines = readFileSync(`${t.out}.reads.jsonl`, 'utf8').split('\n').filter(Boolean).slice(readsBefore[t.index]).map((l) => JSON.parse(l) as { t: number; n: number });
    trials.push({
      round,
      terminal: t.index,
      bodyBytes: sizes[t.index],
      frameBytes: inner.length,
      pieces: Math.ceil(inner.length / PIECE),
      firstAnswer: answer.delivered ? 'delivered' : answer.held ? `held ${answer.reason ?? ''}${answer.detail ? `:${answer.detail}` : ''}` : `HTTP ${answers[t.index].status} ${String(answers[t.index].text).slice(0, 120)}`,
      finalStatus: row ? `${row.status}${row.reason ? ` ${row.reason}` : ''}${row.detail ? `:${row.detail}` : ''}` : 'no row',
      delivered: row?.status === 'delivered',
      ...(answer.verified === undefined ? {} : { verified: answer.verified }),
      ...(answer.unverifiedCause === undefined ? {} : { unverifiedCause: answer.unverifiedCause }),
      received: got.length > 0,
      whole: cmp.missing.length === 0 && cmp.extra.length === 0 && !cmp.lostSync && markers === 'begin+end' && enterAfter,
      markers,
      enterAfter,
      missing: cmp.missing.map((s) => ({ offset: s.from, bytes: s.to - s.from, piece: Math.floor(s.from / PIECE), pieceOffset: s.from % PIECE })),
      extraBytes: cmp.extra.reduce((a, s) => a + s.to - s.from, 0),
      lostSync: cmp.lostSync,
      order: pieceOrder(inner, body),
      reads: readLines.length,
      largestRead: readLines.reduce((a, r) => Math.max(a, r.n), 0),
      // First byte to Enter as the reader saw them: how long the write held the terminal.
      spanMs: readLines.length ? readLines[readLines.length - 1].t - readLines[0].t : 0,
    });
  }
  db.close();
  process.stdout.write(`round ${round + 1}/${ROUNDS}: ${trials.slice(-terms.length).map((x) => (x.whole ? 'whole' : 'DAMAGED')).join(' ')}\n`);
}

// ---------------------------------------------------------------- teardown

const strays = await teardown();

// ---------------------------------------------------------------- report

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dir = join(OUT_ROOT, `${LABEL}-${stamp}`);
mkdirSync(dir, { recursive: true });
const damaged = trials.filter((x) => !x.whole);
const conditions = {
  terminals: TERMINALS,
  rounds: ROUNDS,
  sizes: SIZES,
  sends: PARALLEL ? 'parallel' : 'sequential',
  busyFirst: BUSY_FIRST ? `${BUSY_MS} ms` : 'no',
  readDelayMs: READ_DELAY_MS,
  stallTower: `${STALL_TOWER.stopMs}/${STALL_TOWER.runMs} ms (${stallCycles.tower} cycles)`,
  stallShellper: `${STALL_SHELLPER.stopMs}/${STALL_SHELLPER.runMs} ms (${stallCycles.shellper} cycles)`,
  stallReader: `${STALL_READER.stopMs}/${STALL_READER.runMs} ms (${stallCycles.reader} cycles)`,
  platform: process.platform,
  node: process.version,
};
writeFileSync(join(dir, 'results.json'), JSON.stringify({ conditions, trials }, null, 2) + '\n');
const lines = [
  `# ${LABEL}`,
  '',
  ...Object.entries(conditions).map(([k, v]) => `- ${k}: ${Array.isArray(v) ? v.join(', ') : v}`),
  '',
  `**${trials.length - damaged.length}/${trials.length} whole**, ${damaged.length} damaged.`,
  '',
  '| round | terminal | body B | frame B | pieces | first answer | verified | reads (largest) | first byte → Enter | markers | missing (offset+bytes, piece) | pieces arrived | result |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...trials.map((x) => `| ${x.round} | ${x.terminal} | ${x.bodyBytes} | ${x.frameBytes} | ${x.pieces} | ${x.firstAnswer}${x.delivered ? '' : ` → ${x.finalStatus}`} | ${x.verified ?? '–'}${x.unverifiedCause ? ` (${x.unverifiedCause})` : ''} | ${x.reads} (${x.largestRead}) | ${x.spanMs} ms | ${x.markers}${x.enterAfter ? '+enter' : ''} | ${x.missing.map((m) => `${m.offset}+${m.bytes} (p${m.piece}${m.pieceOffset ? `+${m.pieceOffset}` : ''})`).join(', ') || '–'}${x.extraBytes ? `; extra ${x.extraBytes} B` : ''}${x.lostSync ? '; lost sync' : ''} | ${x.whole ? 'in order' : x.order} | ${x.whole ? 'whole' : '**DAMAGED**'} |`),
  '',
];
writeFileSync(join(dir, 'summary.md'), lines.join('\n'));
if (flag('keep-tower-log')) writeFileSync(join(work, 'tower.log'), towerLog);
process.stdout.write(`${trials.length - damaged.length}/${trials.length} whole → ${dir}\n`);
if (strays.length) process.stdout.write(`sent SIGTERM to ${strays.length} process(es) left under the work folder\n`);
