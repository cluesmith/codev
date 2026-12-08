#!/usr/bin/env node
// Experiment 2122, question 1, candidate (a): Claude Code in its PTY in the scratch Tower, the
// scripted session typed into its terminal. Records, with timestamps:
//   - every PTY chunk, fed to an @xterm/headless emulator, and the screen after it;
//   - every line appended to the session's transcript file.
// Then, for each transcript element, finds when the terminal first painted it and when the
// transcript got it. Writes results/raw/a-timing.json (metrics only: no screen text, since the
// terminal app's start screen can show account details).
//
//   node harness/probe-a.mjs --port 14320
//
// Permission prompts and the question are answered in the terminal (Enter on the preselected
// option), as nobody is watching the chat view during this run.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { TURNS } from './script.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const req2 = createRequire(path.join(ROOT, 'packages/codev/package.json'));
const WebSocket = req2('ws');
const { Terminal } = req2('@xterm/headless');
void require;

const args = process.argv.slice(2);
const PORT = Number(args[args.indexOf('--port') + 1] || 14320);
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '../results/raw');
fs.mkdirSync(OUT, { recursive: true });
const COLS = 110;
const ROWS = 40;

const t0 = Date.now();
const now = () => Date.now() - t0;
const log = (...a) => console.log(`[${(now() / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p) {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { headers: { 'codev-tower-key': KEY } });
  if (!res.ok) throw new Error(`${p}: ${res.status}`);
  return res.json();
}

// ---- the terminal ----
const state = await api(`/workspace/${run.enc}/api/state`);
const architect = (state.architects ?? [state.architect])[0];
if (!architect?.terminalId) throw new Error('no architect terminal');
const term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 5000, allowProposedApi: true });
const screens = []; // { t, text }
let lastData = 0;
function screenText() {
  const b = term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}
function viewport() {
  const b = term.buffer.active;
  const lines = [];
  for (let i = b.viewportY; i < b.viewportY + ROWS; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/workspace/${run.enc}/ws/terminal/${architect.terminalId}`, ['codev.tower.v1', `codev-key.${KEY}`]);
ws.binaryType = 'nodebuffer';
const send = (data) => { const b = Buffer.from(data, 'utf8'); ws.send(Buffer.concat([Buffer.from([1]), b])); };
const control = (msg) => ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(msg))]));
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
control({ type: 'resize', payload: { cols: COLS, rows: ROWS } });
ws.on('message', (frame) => {
  if (frame[0] !== 1) return;
  const t = now();
  lastData = t;
  term.write(frame.subarray(1), () => screens.push({ t, text: screenText() }));
});
log('terminal connected', architect.terminalId);

// ---- the transcript ----
const claudeHome = (() => {
  const wrapper = fs.readFileSync(path.join(RUN, 'bin/cc'), 'utf8');
  return /export HOME='([^']+)'/.exec(wrapper)[1];
})();
const projectDir = path.join(claudeHome, '.claude', 'projects', fs.realpathSync(run.ws).replace(/[^A-Za-z0-9]/g, '-'));
// Only what is written after the probe starts counts: remember every file's size now.
const sizesAtStart = new Map(fs.existsSync(projectDir)
  ? fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl')).map((n) => [n, fs.statSync(path.join(projectDir, n)).size])
  : []);
let file = null;
let offset = 0;
let partial = '';
const lines = []; // { t, entry }
function pollTranscript() {
  if (!file) {
    if (!fs.existsSync(projectDir)) return;
    const grown = fs.readdirSync(projectDir).filter((n) => n.endsWith('.jsonl'))
      .find((n) => fs.statSync(path.join(projectDir, n)).size > (sizesAtStart.get(n) ?? 0));
    if (!grown) return;
    file = path.join(projectDir, grown);
    offset = sizesAtStart.get(grown) ?? 0;
    log('transcript found', grown, offset ? `(from byte ${offset})` : '(new)');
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
const poller = setInterval(pollTranscript, 25);

// ---- driving ----
const has = (s) => viewport().includes(s);
// Dialogs are read from the bottom of the screen only: an earlier dialog's text can stay above.
const bottom = (n = 16) => viewport().split('\n').filter((l) => l.trim()).slice(-n).join('\n');
async function waitFor(pred, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(100); }
  throw new Error(`timeout waiting for ${what}\n---\n${viewport().split('\n').filter((l) => !/@|Organization|Billing|Claude (Free|Pro|Max|Ultra|Team|Enterprise)/.test(l)).join('\n')}`);
}
const busy = () => /esc to interrupt/i.test(bottom(8));
const answered = { permission: 0, question: 0, trust: 0 };

async function handleDialogs() {
  const v = bottom();
  // The trust screen preselects "No, exit" when the folder configures hooks: move down to Yes first.
  if (/Yes, I trust this folder/.test(v)) {
    answered.trust++;
    if (/❯ No, exit/.test(v)) { log('trust dialog: Down'); send('\x1b[B'); await sleep(400); }
    log('trust dialog: Enter'); send('\r'); await sleep(2500); return true;
  }
  if (/Do you want to proceed\?/.test(v)) { answered.permission++; log('permission dialog: Enter'); send('\r'); await sleep(800); return true; }
  // The question tool's menu itself (a numbered option line), not the prompt text that asked for it.
  if (/^\s*(❯\s*)?1\.\s+Yes\b/m.test(v) && /^\s*(❯\s*)?2\.\s+No\b/m.test(v)) {
    answered.question++; log('question: Enter'); send('\r'); await sleep(1200);
    if (/Submit|Review your answers/i.test(viewport())) { log('question review: Enter'); send('\r'); await sleep(800); }
    return true;
  }
  return false;
}

async function waitIdle(label) {
  const end = Date.now() + 240_000;
  let idleSince = null;
  while (Date.now() < end) {
    if (await handleDialogs()) { idleSince = null; continue; }
    const quiet = now() - lastData > 1500;
    if (!busy() && quiet) {
      idleSince ??= Date.now();
      if (Date.now() - idleSince > 2500) return;
    } else idleSince = null;
    await sleep(150);
  }
  throw new Error(`turn did not finish: ${label}`);
}

await sleep(1500);
{
  const end = Date.now() + 90_000;
  while (!(/for shortcuts/.test(bottom(4)) && !/trust this folder/i.test(bottom()))) {
    if (Date.now() > end) throw new Error('no Claude Code prompt');
    await handleDialogs();
    await sleep(200);
  }
}
await sleep(1500);
const turnMarks = [];
for (const [i, text] of TURNS.entries()) {
  log(`turn ${i + 1}: typing`);
  turnMarks.push({ turn: i + 1, sentAt: now() });
  send(text);
  await sleep(300);
  send('\r');
  await sleep(1500);
  await waitIdle(`turn ${i + 1}`);
  log(`turn ${i + 1}: idle`);
}
await sleep(2000);
pollTranscript();
clearInterval(poller);
ws.close();
// Raw data (screens hold the terminal app's start screen): scratch only, never committed.
if (process.env.C2122_RAW) fs.writeFileSync(process.env.C2122_RAW, JSON.stringify({ screens, lines, turnMarks, answered, projectDir: path.basename(projectDir), file: path.basename(file ?? '') }));

// ---- analysis ----
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const flatScreens = screens.map((s) => ({ t: s.t, flat: norm(s.text.replace(/[│╭╮╰╯─⎿●✻]/g, ' ')) }));
function firstPaint(needle) {
  if (!needle || needle.length < 6) return null;
  const n = norm(needle);
  for (const s of flatScreens) if (s.flat.includes(n)) return s.t;
  return null;
}
const elements = [];
const blockSeen = new Set();
for (const { t, entry } of lines) {
  const content = entry.message?.content;
  const side = entry.isSidechain === true;
  if (entry.type === 'user' && typeof content === 'string') {
    elements.push({ kind: entry.isMeta ? 'meta-user' : 'prompt', side, transcriptAt: t, needle: content.slice(0, 40) });
  }
  if (!Array.isArray(content)) continue;
  for (const block of content) {
    const id = `${entry.uuid}:${block.type}:${block.id ?? ''}`;
    if (blockSeen.has(id)) continue;
    blockSeen.add(id);
    if (block.type === 'text' && entry.type === 'assistant') {
      const words = norm(block.text).slice(0, 32);
      elements.push({ kind: 'text', side, transcriptAt: t, needle: words, chars: block.text.length });
    } else if (block.type === 'text' && entry.type === 'user') {
      elements.push({ kind: 'prompt', side, transcriptAt: t, needle: block.text.slice(0, 40) });
    } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      elements.push({ kind: 'thinking', side, transcriptAt: t, needle: null, chars: (block.thinking ?? '').length, hasText: !!block.thinking });
    } else if (block.type === 'tool_use') {
      const inp = block.input ?? {};
      const arg = inp.command ?? (inp.file_path ? path.basename(inp.file_path) : null) ?? inp.description ?? inp.questions?.[0]?.question ?? null;
      elements.push({ kind: 'tool_use', tool: block.name, side, transcriptAt: t, needle: arg ? String(arg).slice(0, 28) : null });
    } else if (block.type === 'tool_result') {
      const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((c) => c.text ?? '').join(' ');
      const firstLine = norm(text.split('\n').find((l) => l.trim().length >= 6) ?? '').slice(0, 24);
      elements.push({ kind: 'tool_result', side, transcriptAt: t, needle: firstLine || null });
    }
  }
}
for (const e of elements) {
  e.paintAt = e.needle ? firstPaint(e.needle) : null;
  e.lateMs = e.paintAt === null ? null : e.transcriptAt - e.paintAt;
  delete e.needle; // no conversation text in the results
}
const typesSeen = {};
for (const { entry } of lines) typesSeen[entry.type] = (typesSeen[entry.type] ?? 0) + 1;
const result = {
  claudeCodeVersion: lines.find((l) => l.entry.version)?.entry.version ?? null,
  turns: TURNS.length,
  answeredInTerminal: answered,
  ptyChunks: screens.length,
  transcriptLines: lines.length,
  entryTypes: typesSeen,
  topLevelKeys: [...new Set(lines.flatMap((l) => Object.keys(l.entry)))].sort(),
  turnMarks,
  elements,
};
fs.writeFileSync(path.join(OUT, 'a-timing.json'), JSON.stringify(result, null, 2));
// The transcript itself stays where Claude Code wrote it; only its folder name is noted.
fs.writeFileSync(path.join(OUT, 'a-transcript-location.txt'), `~/.claude/projects/${path.basename(projectDir)}/${path.basename(file ?? '')}\n`);
log('done', JSON.stringify({ elements: elements.length, painted: elements.filter((e) => e.paintAt !== null).length }));
process.exit(0);
void os;
