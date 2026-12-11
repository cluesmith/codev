#!/usr/bin/env node
// Spec 2136, issue item 2: how late does the session record hold a LONG reply on a LARGE model,
// against the terminal first painting it? Adapted from experiment 2122's probe-a.mjs.
//
// Drives the scratch architect over Tower's terminal websocket, rebuilds the screen in
// @xterm/headless (snapshots every 100 ms while output arrives, last 400 rows), and tails the session record.
// For each assistant text block it finds, on the snapshots, the first paint of three needles from
// the block (start, middle, end) and compares them with when the record got the block.
// Writes metrics only (no conversation text) to the --out file.
//
//   node probe-long.mjs --port 14336 --out <file.json> [--raw <file.json>]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const PKG = '/opt/homebrew/lib/node_modules/@cluesmith/codev/package.json';
const req = createRequire(PKG);
const WebSocket = req('ws');
const { Terminal } = req('@xterm/headless');

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const PORT = Number(opt('--port', 14336));
const OUT = opt('--out', null);
const RAW = opt('--raw', null);
if (!OUT) throw new Error('--out required');
const RUN = fs.realpathSync(`/tmp/c2136-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const COLS = 110;
const ROWS = 40;

const ALL_TURNS = [
  'Do not use any tools. Write roughly 1,200 words of plain prose in paragraphs only (no headings, no lists, no bold, no code) about how a city drinking-water system works, from the reservoir to the tap.',
  'Use the Read tool to read src/fixture.ts. Then, with no further tool calls, write a review of it of about 800 words in markdown, with two headings, one bulleted list and one fenced code block.',
  'Do not use any tools. Write roughly 2,500 words of plain prose in paragraphs only (no headings, no lists, no bold, no code) about the history of timekeeping, from sundials to atomic clocks.',
  'Do not use any tools. Write roughly 1,500 words of plain prose in paragraphs only (no headings, no lists, no bold, no code) about how bridges are designed and built.',
];
const TURNS = opt('--turns', null) ? opt('--turns', '').split(',').map((n) => ALL_TURNS[Number(n) - 1]) : ALL_TURNS.slice(0, 3);

const t0 = Date.now();
const now = () => Date.now() - t0;
const log = (...a) => console.log(`[${(now() / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = await (await fetch(`http://127.0.0.1:${PORT}/workspace/${run.enc}/api/state`, { headers: { 'codev-tower-key': KEY } })).json();
const architect = (state.architects ?? [state.architect])[0];
if (!architect?.terminalId) throw new Error('no architect terminal');
const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 20000, allowProposedApi: true });
const norm = (s) => s.replace(/[│╭╮╰╯─⎿●✻⏺*#`_>]/g, ' ').replace(/\s+/g, ' ').trim();
function bufferText() {
  const b = term.buffer.active;
  const lines = [];
  for (let i = Math.max(0, b.length - 400); i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}
function viewport() {
  const b = term.buffer.active;
  const lines = [];
  for (let i = b.viewportY; i < b.viewportY + ROWS; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}
const snaps = [];
const rawViews = []; // { t, flat, view }  flat = whole buffer normalised; view = viewport normalised
let dirty = false;
let lastData = 0;
let bytes = 0;
let clears = 0;
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/workspace/${run.enc}/ws/terminal/${architect.terminalId}`, ['codev.tower.v1', `codev-key.${KEY}`]);
ws.binaryType = 'nodebuffer';
const send = (data) => ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(data, 'utf8')]));
const control = (msg) => ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(msg))]));
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
control({ type: 'resize', payload: { cols: COLS, rows: ROWS } });
let recording = false;
ws.on('message', (frame) => {
  if (frame[0] !== 1) return;
  const data = frame.subarray(1);
  lastData = now();
  if (recording) {
    bytes += data.length;
    const s = data.toString('latin1');
    if (s.includes('\x1b[2J') || s.includes('\x1b[3J')) clears++;
  }
  term.write(data, () => { dirty = true; });
});
const snapper = setInterval(() => {
  if (!dirty || !recording) return;
  dirty = false;
  snaps.push({ t: now(), flat: norm(bufferText()), view: norm(viewport()) });
  if (process.env.DUMP_VIEWS && snaps.length % 20 === 0) rawViews.push({ t: now(), rows: viewport().split('\n').map((l) => (/@|Organization|Billing|plan/i.test(l) ? '[hidden]' : l)) });
}, 100);
log('terminal connected');

// ---- the record ----
const claudeHome = /export HOME='([^']+)'/.exec(fs.readFileSync(path.join(RUN, 'bin/cc'), 'utf8'))[1];
const projectDir = path.join(claudeHome, '.claude', 'projects', fs.realpathSync(run.ws).replace(/[^A-Za-z0-9]/g, '-'));
const sizesAtStart = new Map(fs.existsSync(projectDir)
  ? fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl')).map((n) => [n, fs.statSync(path.join(projectDir, n)).size])
  : []);
let file = null;
let offset = 0;
let partial = '';
const lines = []; // { t, entry }
function pollRecord() {
  if (!file) {
    if (!fs.existsSync(projectDir)) return;
    const grown = fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl'))
      .find((n) => fs.statSync(path.join(projectDir, n)).size > (sizesAtStart.get(n) ?? 0));
    if (!grown) return;
    file = path.join(projectDir, grown);
    offset = sizesAtStart.get(grown) ?? 0;
    log('record found', offset ? `(from byte ${offset})` : '(new)');
  }
  const size = fs.statSync(file).size;
  if (size <= offset) return;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(size - offset);
  fs.readSync(fd, buf, 0, buf.length, offset);
  fs.closeSync(fd);
  offset = size;
  const text = partial + buf.toString('utf8');
  const parts = text.split('\n');
  partial = parts.pop();
  const t = now();
  for (const p of parts) if (p.trim()) { try { lines.push({ t, entry: JSON.parse(p) }); } catch { /* skip */ } }
}
const poller = setInterval(pollRecord, 25);

// ---- driving ----
const bottom = (n = 16) => viewport().split('\n').filter((l) => l.trim()).slice(-n).join('\n');
const busy = () => /esc to interrupt/i.test(bottom(8));
async function handleDialogs() {
  const v = bottom();
  if (/Yes, I trust this folder/.test(v)) {
    if (/❯ No, exit/.test(v)) { log('trust: Down'); send('\x1b[B'); await sleep(400); }
    log('trust: Enter'); send('\r'); await sleep(2500); return true;
  }
  if (/Do you want to proceed\?/.test(v)) { log('permission: Enter'); send('\r'); await sleep(800); return true; }
  return false;
}
async function waitIdle(label) {
  const end = Date.now() + 600_000;
  let idleSince = null;
  while (Date.now() < end) {
    if (await handleDialogs()) { idleSince = null; continue; }
    const quiet = now() - lastData > 2000;
    if (!busy() && quiet) {
      idleSince ??= Date.now();
      if (Date.now() - idleSince > 3000) return;
    } else idleSince = null;
    await sleep(200);
  }
  throw new Error(`turn did not finish: ${label}`);
}

await sleep(1500);
{
  const end = Date.now() + 120_000;
  while (!(/for shortcuts|\? for/.test(bottom(4)) && !/trust this folder/i.test(bottom()))) {
    if (Date.now() > end) throw new Error('no Claude Code prompt:\n' + bottom(10).split('\n').filter((l) => !/@|Organization|Billing|plan/i.test(l)).join('\n'));
    await handleDialogs();
    await sleep(200);
  }
}
await sleep(1500);
recording = true;
const turnMarks = [];
for (const [i, text] of TURNS.entries()) {
  log(`turn ${i + 1}: typing`);
  send(text);
  await sleep(400);
  const enterAt = now();
  send('\r');
  turnMarks.push({ turn: i + 1, enterAt });
  await sleep(2000);
  await waitIdle(`turn ${i + 1}`);
  turnMarks[i].idleAt = now();
  log(`turn ${i + 1}: idle`);
}
await sleep(2000);
pollRecord();
clearInterval(poller);
clearInterval(snapper);
recording = false;
ws.close();

// ---- analysis ----
// Needles: runs of plain characters from the block, markdown markers removed, so they can be found
// on the terminal's rendering of it (which drops the markers and wraps lines).
function plain(text) {
  return norm(text.replace(/```[\s\S]*?```/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
}
function needlesFor(text) {
  const p = plain(text);
  if (p.length < 60) return null;
  const pick = (from) => {
    // 28 characters starting at a word boundary at or after `from`.
    // Fixed after the measured run: the first version sent from === 0 through the fallback
    // below, so its "start" needle was the text's END (start === end in its results).
    if (from === 0) return p.slice(0, 28);
    let i = p.indexOf(' ', from) + 1;
    if (i <= 0 || i + 28 > p.length) i = Math.max(0, p.length - 28);
    return p.slice(i, i + 28);
  };
  const deciles = [];
  for (let k = 1; k <= 9; k++) deciles.push(pick(Math.floor((p.length * k) / 10)));
  return { start: pick(0), middle: pick(Math.floor(p.length / 2)), end: p.slice(-28), deciles };
}
function firstPaint(needle, field = 'flat', after = 0) {
  for (const s of snaps) if (s.t >= after && s[field].includes(needle)) return s.t;
  return null;
}
function inViewWhen(needle, t) {
  // Was the needle on the visible screen in the last snapshot at or before t?
  let last = null;
  for (const s of snaps) { if (s.t > t) break; last = s; }
  return last ? last.view.includes(needle) : null;
}
const blocks = [];
const seen = new Set();
let turnIdx = 0;
for (const { t, entry } of lines) {
  while (turnIdx + 1 < turnMarks.length && t >= turnMarks[turnIdx + 1].enterAt) turnIdx++;
  const content = entry.message?.content;
  if (entry.type !== 'assistant' || !Array.isArray(content)) continue;
  for (const block of content) {
    const id = `${entry.uuid}:${block.type}:${block.id ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const turn = turnMarks[turnIdx];
    if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      blocks.push({ turn: turn.turn, kind: 'thinking', recordAt: t, sinceEnterMs: t - turn.enterAt, chars: (block.thinking ?? '').length, thinkingDurationMs: entry.thinkingDurationMs ?? null });
      continue;
    }
    if (block.type === 'tool_use') {
      blocks.push({ turn: turn.turn, kind: 'tool_use', tool: block.name, recordAt: t, sinceEnterMs: t - turn.enterAt });
      continue;
    }
    if (block.type !== 'text') continue;
    const n = needlesFor(block.text);
    const words = block.text.trim().split(/\s+/).length;
    const rec = { turn: turn.turn, kind: 'text', model: entry.message?.model ?? null, chars: block.text.length, words, recordAt: t, sinceEnterMs: t - turn.enterAt };
    if (n) {
      const after = turn.enterAt;
      rec.paint = { start: firstPaint(n.start, 'flat', after), middle: firstPaint(n.middle, 'flat', after), end: firstPaint(n.end, 'flat', after) };
      rec.startPaintSinceEnterMs = rec.paint.start === null ? null : rec.paint.start - turn.enterAt;
      rec.recordLateVsStartMs = rec.paint.start === null ? null : t - rec.paint.start;
      rec.recordLateVsEndMs = rec.paint.end === null ? null : t - rec.paint.end;
      rec.decilePaint = n.deciles.map((d) => firstPaint(d, 'flat', after));
      rec.decileInViewAtDecilePaint = n.deciles.map((d, k) => (rec.decilePaint[k] === null ? null : inViewWhen(d, rec.decilePaint[k])));
      rec.startInViewTimeline = snaps.filter((x) => x.t >= after && x.t <= t).filter((_, k) => k % 10 === 0).map((x) => ({ t: x.t, startInView: x.view.includes(n.start), startInBuffer: x.flat.includes(n.start) }));
      rec.paintSpanMs = rec.paint.start !== null && rec.paint.end !== null ? rec.paint.end - rec.paint.start : null;
      // Did the start stay on the visible screen while the rest streamed (or scroll away)?
      rec.startVisibleAtEndPaint = rec.paint.end === null ? null : inViewWhen(n.start, rec.paint.end);
      rec.endVisibleAtEndPaint = rec.paint.end === null ? null : inViewWhen(n.end, rec.paint.end);
    }
    blocks.push(rec);
  }
}
const result = {
  claudeCodeVersion: lines.find((l) => l.entry.version)?.entry.version ?? null,
  models: [...new Set(lines.map((l) => l.entry.message?.model).filter(Boolean))],
  turns: TURNS.length,
  turnMarks,
  snapshots: snaps.length,
  ptyBytesWhileRecording: bytes,
  screenClears: clears,
  recordLines: lines.length,
  entryTypes: lines.reduce((m, l) => ((m[l.entry.type] = (m[l.entry.type] ?? 0) + 1), m), {}),
  blocks,
};
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
if (process.env.DUMP_VIEWS) {
  const views = [];
  for (const s2 of rawViews) views.push(s2);
  fs.writeFileSync(process.env.DUMP_VIEWS, JSON.stringify(views));
}
if (RAW) {
  // Scratch only, never committed: per-snapshot timing of each needle's presence for plotting.
  fs.writeFileSync(RAW, JSON.stringify({ turnMarks, snapTimes: snaps.map((s) => s.t), recordTimes: lines.map((l) => ({ t: l.t, type: l.entry.type })) }));
}
log('done', JSON.stringify({ blocks: blocks.length, text: blocks.filter((b) => b.kind === 'text').length }));
process.exit(0);
