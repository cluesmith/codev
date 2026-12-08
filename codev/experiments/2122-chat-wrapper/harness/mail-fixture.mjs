#!/usr/bin/env node
// Experiment 2122, question 4: a fixture architect session with inter-agent traffic, run in the
// scratch Tower, then measured: how many terminal rows each item takes today.
//
//   node harness/mail-fixture.mjs [--port 14320] [--cols 100]
//
// The session (5 model turns on the small model):
//   1. the person asks for a background shell task (its end arrives later as a task notification);
//   2. three `afx send` messages from (fictional) builders, delivered through Tower's real send
//      route: the mailbox, the render gate and the per-terminal lock, unchanged;
//   3. the task notification's own turn.
// Every message is fixture text. Writes results/raw/mail-terminal.json (row counts only) and
// prints the transcript's folder name for the notes.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const req = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const WebSocket = req('ws');
const { Terminal } = req('@xterm/headless');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const PORT = Number(opt('--port', 14320));
const COLS = Number(opt('--cols', 100));
const ROWS = 40;
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '../results/raw');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const headers = { 'codev-tower-key': KEY, 'content-type': 'application/json' };

const state = await (await fetch(`http://127.0.0.1:${PORT}/workspace/${run.enc}/api/state`, { headers })).json();
const tid = (state.architects ?? [state.architect])[0].terminalId;
const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 10000, allowProposedApi: true });
let lastData = Date.now();
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/workspace/${run.enc}/ws/terminal/${tid}`, ['codev.tower.v1', `codev-key.${KEY}`]);
ws.binaryType = 'nodebuffer';
ws.on('message', (f) => { if (f[0] === 1) { lastData = Date.now(); term.write(f.subarray(1)); } });
await new Promise((r) => ws.on('open', r));
ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify({ type: 'resize', payload: { cols: COLS, rows: ROWS } }))]));
const send = (d) => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(d, 'utf8')]));
const lines = () => { const b = term.buffer.active; const o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) ?? ''); return o; };
const bottom = (n = 16) => lines().filter((l) => l.trim()).slice(-n).join('\n');
const busy = () => /esc to interrupt/i.test(bottom(8));

async function waitIdle(label, ms = 180_000) {
  const end = Date.now() + ms;
  let since = null;
  while (Date.now() < end) {
    // A tool the model reaches for in reply to the mail is refused (Esc): nothing runs outside the fixture.
    // Only the fixture's own background command is allowed.
    if (/Do you want to proceed\?/.test(bottom())) {
      const ours = /sleep 20; echo build-ok/.test(bottom(20));
      log(`permission dialog: ${ours ? 'Enter (the fixture command)' : 'Esc (refused)'}`);
      send(ours ? '\r' : '\x1b');
      await sleep(800); since = null; continue;
    }
    if (!busy() && Date.now() - lastData > 1500) { since ??= Date.now(); if (Date.now() - since > 3000) return; } else since = null;
    await sleep(200);
  }
  throw new Error(`not idle: ${label}`);
}

// A fresh session, and a cleared screen, so the count covers this session only.
await sleep(1000);
send('/clear'); await sleep(400); send('\r'); await sleep(2500);
term.clear();
term.write('\x1b[2J\x1b[3J\x1b[H');
await sleep(300);
const startRow = term.buffer.active.length;

log('turn 1');
send('Start this shell command in the background with the Bash tool (run_in_background): sleep 20; echo build-ok. Then reply with the single word: started.');
await sleep(300); send('\r'); await sleep(2000);
await waitIdle('turn 1');

const MESSAGES = [
  { from: 'builder-spir-7', message: 'PR #4101 ready for review.\nPhase 3 of 3 committed: the export panel, its tests and the docs page.\nChecks are green on the head commit.\nThe review file lists two flaky tests, named under Flaky Tests.\nNo reply needed.' },
  { from: 'builder-bugfix-12', message: 'Project 12: pr gate ready for approval.\nProblem: the date picker dropped the time zone on save.\nRoot cause: the form serialised local time without an offset.\nFix: send ISO strings with the offset; the server already parses them.\nTesting: two new unit tests and one browser check at phone width.\nNo reply needed.' },
  { from: 'builder-air-3', message: 'Blocked on the API rate limit for the import job: it fails after about 400 rows.\nOptions I see: batch the rows in pages of 200, or ask for a higher limit.\nI will wait for your word before choosing.\nNo reply needed for now.' },
];
const towerReplies = [];
for (const m of MESSAGES) {
  const res = await fetch(`http://127.0.0.1:${PORT}/api/send`, { method: 'POST', headers, body: JSON.stringify({ to: 'architect', message: m.message, from: m.from, workspace: run.ws }) });
  const text = await res.text();
  log('send', m.from, res.status, text.slice(0, 120));
  let reply = {};
  try { reply = JSON.parse(text); } catch { /* recorded as not JSON below */ }
  towerReplies.push({ from: m.from, status: res.status, ok: reply.ok ?? null, delivered: reply.delivered ?? null, deferred: reply.deferred ?? null });
  await sleep(2500);
  await waitIdle(`after ${m.from}`);
}
log('waiting for the task notification turn');
const until = Date.now() + 60_000;
while (Date.now() < until && !/build-ok|finished|completed/i.test(lines().slice(startRow).join('\n'))) await sleep(500);
await sleep(3000);
await waitIdle('task notification');

// ---- rows each item takes on screen today ----
const all = lines().slice(0, term.buffer.active.length);
const session = all.slice(0, all.length).map((l) => l.replace(/\s+$/, ''));
let lastNonEmpty = session.length - 1;
while (lastNonEmpty > 0 && !session[lastNonEmpty].trim()) lastNonEmpty--;
// The input box and status line at the bottom are not conversation.
let end = lastNonEmpty;
for (let i = lastNonEmpty; i > lastNonEmpty - 8 && i > 0; i--) if (/^─{10,}/.test(session[i])) end = i;
for (let i = end - 1; i > end - 6 && i > 0; i--) if (/^─{10,}/.test(session[i])) { end = i; break; }
let first = 0;
while (first < end && !session[first].trim()) first++;
const conv = session.slice(first, end);
const items = [];
for (let i = 0; i < conv.length; i++) {
  // The terminal draws the frame's `### […] ###` header as a markdown heading: `❯ […]`.
  if (/^❯ (### )?\[[A-Z][^\]]*→[^\]]*\|[^\]]*\]/.test(conv[i])) {
    let j = i;
    while (j < conv.length && !/^\s*#{8,}/.test(conv[j])) j++;
    items.push({ kind: 'afx-message', rows: j - i + 1 });
    i = j;
  } else if (/^⏺ (Agent|Background command|Bash).*(finished|completed|done)/i.test(conv[i]) || /task.*(completed|finished)/i.test(conv[i]) || /^⏺ Background command/.test(conv[i])) {
    let j = i + 1;
    while (j < conv.length && /^\s+\S/.test(conv[j]) && !/^⏺|^❯/.test(conv[j])) j++;
    items.push({ kind: 'task-notification', rows: j - i });
    i = j - 1;
  }
}
const mailRows = items.reduce((n, x) => n + x.rows, 0);
const result = { cols: COLS, conversationRows: conv.length, items, mailRows, mailShare: +(mailRows / conv.length).toFixed(3), towerReplies, turnsUsed: 1 + MESSAGES.length + 1 };
fs.writeFileSync(path.join(OUT, `mail-terminal-${COLS}.json`), JSON.stringify(result, null, 2));
// For checking the classification by eye in the scratchpad only (fixture text, never committed).
if (process.env.C2122_RAW) fs.writeFileSync(process.env.C2122_RAW, conv.join('\n'));
log('result', JSON.stringify(result));
ws.close();
process.exit(0);
