#!/usr/bin/env node
// Spec 2136 measurement, run 3 (Haiku): (A) a long reply, raw PTY frames kept for an offline
// scrollback check, with a line queued mid-turn and then pulled back (Up) and cleared (Ctrl+U);
// (B) a PermissionRequest held by a blocking hook, then Esc mid-hold; (C) a question held, then
// released with no decision; (D) a permission request held, then released with no decision.
// Scratch output only (screens are masked; raw frames hold the start screen and are deleted after).
//
//   node probe-hold.mjs --port 14337 --out <dir>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire('/opt/homebrew/lib/node_modules/@cluesmith/codev/package.json');
const WebSocket = req('ws');
const { Terminal } = req('@xterm/headless');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const PORT = Number(opt('--port', 14337));
const OUT = opt('--out', null);
fs.mkdirSync(OUT, { recursive: true });
const RUN = fs.realpathSync(`/tmp/c2136-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const WS = run.ws;
const COLS = 110, ROWS = 40;
const t0 = Date.now();
const now = () => Date.now() - t0;
const log = (...a) => console.log(`[${(now() / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mask = (l) => (/@|Organization|Billing|plan\b|Plan\b/i.test(l) ? '[hidden]' : l);

const state = await (await fetch(`http://127.0.0.1:${PORT}/workspace/${run.enc}/api/state`, { headers: { 'codev-tower-key': KEY } })).json();
const architect = (state.architects ?? [state.architect])[0];
const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 1000, allowProposedApi: true });
const frames = [];
let lastData = 0;
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/workspace/${run.enc}/ws/terminal/${architect.terminalId}`, ['codev.tower.v1', `codev-key.${KEY}`]);
ws.binaryType = 'nodebuffer';
const send = (d) => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(d, 'utf8')]));
const control = (m) => ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(m))]));
await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
control({ type: 'resize', payload: { cols: COLS, rows: ROWS } });
let recording = false;
ws.on('message', (f) => {
  if (f[0] !== 1) return;
  const d = f.subarray(1);
  lastData = now();
  if (recording) frames.push([now(), d.toString('base64')]);
  term.write(d);
});
const viewport = () => { const b = term.buffer.active; const o = []; for (let i = b.viewportY; i < b.viewportY + ROWS; i++) o.push(b.getLine(i)?.translateToString(true) ?? ''); return o; };
const bottom = (n = 16) => viewport().filter((l) => l.trim()).slice(-n).join('\n');
const busy = () => /esc to interrupt/i.test(bottom(8));
const shots = [];
const shot = (label) => { const rows = viewport().map(mask); shots.push({ t: now(), label, rows }); log('shot', label); };

// The record
const claudeHome = /export HOME='([^']+)'/.exec(fs.readFileSync(path.join(RUN, 'bin/cc'), 'utf8'))[1];
const projectDir = path.join(claudeHome, '.claude', 'projects', fs.realpathSync(WS).replace(/[^A-Za-z0-9]/g, '-'));
const sizes0 = new Map(fs.existsSync(projectDir) ? fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl')).map((n) => [n, fs.statSync(path.join(projectDir, n)).size]) : []);
let file = null, offset = 0, partial = '';
const lines = [];
function pollRecord() {
  if (!file) {
    if (!fs.existsSync(projectDir)) return;
    const g = fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl')).find((n) => fs.statSync(path.join(projectDir, n)).size > (sizes0.get(n) ?? 0));
    if (!g) return;
    file = path.join(projectDir, g); offset = sizes0.get(g) ?? 0;
  }
  const size = fs.statSync(file).size;
  if (size <= offset) return;
  const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(size - offset); fs.readSync(fd, buf, 0, buf.length, offset); fs.closeSync(fd);
  offset = size;
  const parts = (partial + buf.toString('utf8')).split('\n'); partial = parts.pop();
  for (const p of parts) if (p.trim()) { try { lines.push({ t: now(), e: JSON.parse(p) }); } catch { /* skip */ } }
}
const poller = setInterval(pollRecord, 25);

const holdLog = path.join(WS, '.hold-log');
const holdEntries = () => (fs.existsSync(holdLog) ? fs.readFileSync(holdLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const setHold = (ms) => fs.writeFileSync(path.join(WS, '.hold-ms'), String(ms));
async function waitFor(pred, ms, what) { const end = Date.now() + ms; while (Date.now() < end) { if (pred()) return true; await sleep(100); } throw new Error(`timeout: ${what}\n${bottom(12).split('\n').map(mask).join('\n')}`); }
async function trust() {
  const v = bottom();
  if (/Yes, I trust this folder/.test(v)) { if (/❯ No, exit/.test(v)) { send('\x1b[B'); await sleep(400); } send('\r'); await sleep(2500); return true; }
  return false;
}
async function waitIdle(label, ms = 180_000) {
  const end = Date.now() + ms; let since = null;
  while (Date.now() < end) {
    const quiet = now() - lastData > 1500;
    if (!busy() && quiet) { since ??= Date.now(); if (Date.now() - since > 2500) return; } else since = null;
    await sleep(150);
  }
  throw new Error(`not idle: ${label}`);
}
async function turn(text) { send(text); await sleep(400); const at = now(); send('\r'); return at; }

await sleep(1500);
{ const end = Date.now() + 120_000; while (!(/for shortcuts|\? for/.test(bottom(4)) && !/trust this folder/i.test(bottom()))) { if (Date.now() > end) throw new Error('no prompt'); await trust(); await sleep(200); } }
await sleep(1500);
recording = true;
const marks = {};

// (A) long reply, queue a line, pull it back, clear it
setHold(0);
marks.aEnter = await turn('Do not use any tools. Write roughly 1,500 words of plain prose in paragraphs only (no headings, no lists, no bold, no code) about how lighthouses work.');
await waitFor(() => busy(), 20_000, 'A busy');
await sleep(1500);
send('Also end your reply with the word QUEUEDMARK.'); await sleep(300); marks.aQueue = now(); send('\r');
await sleep(1200); shot('A after queue Enter');
marks.aUp = now(); send('\x1b[A'); await sleep(800); shot('A after Up');
marks.aClear = now(); send('\x15'); await sleep(800); shot('A after Ctrl+U');
await waitIdle('A'); marks.aIdle = now(); shot('A idle');

// (B) permission held, then Esc mid-hold
setHold(120_000);
const holdsBeforeB = holdEntries().length;
marks.bEnter = await turn("Run this exact shell command with the Bash tool: python3 -c 'print(6*7)'. Then say what it printed in one sentence.");
await waitFor(() => holdEntries().slice(holdsBeforeB).some((h) => h.e === 'start'), 60_000, 'B hook start');
marks.bHookStart = now();
await sleep(4000); shot('B during hold');
marks.bEsc = now(); send('\x1b'); await sleep(3000); shot('B 3s after Esc');
await waitIdle('B', 90_000); marks.bIdle = now(); shot('B idle');
await sleep(1000);

// (C) question held, then released with no decision
setHold(6000);
const holdsBeforeC = holdEntries().length;
marks.cEnter = await turn('Use the AskUserQuestion tool to ask me one question: should a comment be added to src/fixture.ts? Offer two options, Yes and No. Then reply with the answer you got in one sentence. Do not edit any file.');
await waitFor(() => holdEntries().slice(holdsBeforeC).some((h) => h.e === 'start'), 60_000, 'C hook start');
marks.cHookStart = now();
await sleep(3000); shot('C during hold');
await waitFor(() => holdEntries().slice(holdsBeforeC).some((h) => h.e === 'released' || h.e === 'exit'), 20_000, 'C release');
marks.cReleased = now();
await sleep(2500); shot('C 2.5s after release');
if (/Yes/.test(bottom()) && /No/.test(bottom())) { send('\r'); await sleep(1200); if (/Submit|Review your answers/i.test(bottom())) { send('\r'); await sleep(800); } }
await waitIdle('C', 90_000); marks.cIdle = now(); shot('C idle');

// (D) permission held, then released with no decision
setHold(6000);
const holdsBeforeD = holdEntries().length;
marks.dEnter = await turn("Run this exact shell command with the Bash tool: python3 -c 'print(7*8)'. Then say what it printed in one sentence.");
await waitFor(() => holdEntries().slice(holdsBeforeD).some((h) => h.e === 'start'), 60_000, 'D hook start');
marks.dHookStart = now();
await sleep(3000); shot('D during hold');
await waitFor(() => holdEntries().slice(holdsBeforeD).some((h) => h.e === 'released' || h.e === 'exit'), 20_000, 'D release');
marks.dReleased = now();
await sleep(2500); shot('D 2.5s after release');
if (/Do you want to proceed\?/.test(bottom())) { send('\r'); await sleep(800); }
await waitIdle('D', 90_000); marks.dIdle = now(); shot('D idle');

await sleep(1500); pollRecord(); clearInterval(poller); recording = false; ws.close();
const holds = holdEntries().map((h) => ({ ...h, at: h.at - t0 }));
// Record summary: types per entry, queue operations, and user/assistant content kinds (text cut to 80 chars: fixture text only).
const rec = lines.map(({ t, e }) => {
  const o = { t, type: e.type };
  if (e.type === 'queue-operation') { o.operation = e.operation; if (typeof e.content === 'string') o.content = e.content.slice(0, 80); }
  if (e.type === 'user' || e.type === 'assistant') {
    const c = e.message?.content;
    o.content = typeof c === 'string' ? [{ type: 'string', text: c.slice(0, 80) }] : (c ?? []).map((b) => ({ type: b.type, name: b.name, text: (b.text ?? (typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => x.text ?? '').join(' ') : '') ?? '').slice(0, 120), is_error: b.is_error }));
    if (e.toolUseResult !== undefined) o.toolUseResult = typeof e.toolUseResult === 'string' ? e.toolUseResult.slice(0, 120) : Object.keys(e.toolUseResult);
  }
  if (e.type === 'system') { o.subtype = e.subtype; o.content = typeof e.content === 'string' ? e.content.slice(0, 80) : undefined; }
  return o;
});
fs.writeFileSync(path.join(OUT, 'hold-result.json'), JSON.stringify({ marks, holds, shots, rec }, null, 2));
fs.writeFileSync(path.join(OUT, 'frames-A.json'), JSON.stringify({ marks, frames: frames.filter(([t]) => t <= marks.aIdle) }));
log('done');
process.exit(0);
