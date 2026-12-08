#!/usr/bin/env node
// Experiment 2122, question 1, candidate (b): Claude Code headless, structured both ways
// (`claude -p --input-format stream-json --output-format stream-json --include-partial-messages`),
// the same scripted session, in the same scratch workspace, on the person's own sign-in.
// No API key: the child gets only PATH, HOME, TERM and LANG.
//
// The host side of the stdio control protocol is answered here, the way an SDK host would: an
// `initialize` request first, then every `can_use_tool` request is allowed (the question gets its
// first option). Records every stdout event with its arrival time and the transcript's lines, and
// writes results/raw/b-timing.json (metrics and event shapes only, no conversation text).
//
//   node harness/probe-b.mjs --port 14320 [--prompt-tool stdio]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { TURNS } from './script.mjs';

const args = process.argv.slice(2);
const PORT = Number(args[args.indexOf('--port') + 1] || 14320);
const promptTool = args.includes('--prompt-tool') ? args[args.indexOf('--prompt-tool') + 1] : null;
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const wrapper = fs.readFileSync(path.join(RUN, 'bin/cc'), 'utf8');
const HOME = /export HOME='([^']+)'/.exec(wrapper)[1];
const CLAUDE = /exec '([^']+)'/.exec(wrapper)[1];
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '../results/raw');
const cwd = fs.realpathSync(run.ws);
const sessionId = randomUUID();

const t0 = Date.now();
const now = () => Date.now() - t0;
const log = (...a) => console.log(`[${(now() / 1000).toFixed(1)}s]`, ...a);

const argv = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--include-partial-messages', '--model', 'haiku', '--permission-mode', 'default',
  '--setting-sources', 'project,local', '--session-id', sessionId];
if (promptTool) argv.push('--permission-prompt-tool', promptTool);
const child = spawn(CLAUDE, argv, {
  cwd,
  // USER (and LOGNAME): the keychain sign-in is looked up by account name (measured: without it,
  // Claude Code reports itself signed out and every turn ends at once).
  env: { PATH: process.env.PATH, HOME, USER: process.env.USER, LOGNAME: process.env.USER, TERM: 'dumb', LANG: 'en_US.UTF-8', DISABLE_AUTOUPDATER: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
const write = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });

const events = []; // { t, ev }
let pendingTurnEnd = null;
let buf = '';
child.stdout.on('data', (d) => {
  buf += d;
  const parts = buf.split('\n');
  buf = parts.pop();
  for (const p of parts) {
    if (!p.trim()) continue;
    let ev;
    try { ev = JSON.parse(p); } catch { log('non-JSON stdout line'); continue; }
    const t = now();
    events.push({ t, ev });
    if (ev.type === 'control_request') onControl(ev);
    if (ev.type === 'result') log('result', ev.subtype, 'is_error', ev.is_error, String(ev.result ?? '').slice(0, 60).replaceAll(HOME, '~'));
    if (ev.type === 'result' && pendingTurnEnd) { const r = pendingTurnEnd; pendingTurnEnd = null; r(); }
  }
});

const controlLog = [];
function onControl(ev) {
  const r = ev.request ?? {};
  controlLog.push({ t: now(), subtype: r.subtype, tool: r.tool_name ?? null, keys: Object.keys(r).sort() });
  log('control_request', r.subtype, r.tool_name ?? '');
  if (r.subtype === 'can_use_tool') {
    let updatedInput = r.input;
    if (r.tool_name === 'AskUserQuestion') {
      const answers = {};
      for (const q of r.input?.questions ?? []) answers[q.question] = q.options?.[0]?.label ?? '';
      updatedInput = { ...r.input, answers };
    }
    write({ type: 'control_response', response: { subtype: 'success', request_id: ev.request_id, response: { behavior: 'allow', updatedInput } } });
  } else {
    write({ type: 'control_response', response: { subtype: 'success', request_id: ev.request_id, response: {} } });
  }
}

// The host's half of the handshake, as an SDK host sends it.
write({ type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } });

// --turns 1,3 runs only those turns of the script (to keep model use small on a re-run).
const only = args.includes('--turns') ? new Set(args[args.indexOf('--turns') + 1].split(',').map(Number)) : null;
const turnMarks = [];
for (const [i, text] of TURNS.entries()) {
  if (only && !only.has(i + 1)) continue;
  log(`turn ${i + 1}: sent`);
  const mark = { turn: i + 1, sentAt: now() };
  turnMarks.push(mark);
  const done = new Promise((r) => { pendingTurnEnd = r; });
  write({ type: 'user', message: { role: 'user', content: text } });
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error(`turn ${i + 1} timed out`)), 240_000));
  await Promise.race([done, timeout]);
  mark.resultAt = now();
  log(`turn ${i + 1}: result`);
}
child.stdin.end();
await new Promise((r) => child.on('exit', r));

// ---- analysis: what the stream carries, and how early ----
const shape = (ev) => {
  if (ev.type === 'stream_event') {
    const e = ev.event ?? {};
    return `stream_event:${e.type}${e.delta?.type ? ':' + e.delta.type : ''}${e.content_block?.type ? ':' + e.content_block.type : ''}`;
  }
  if (ev.type === 'system') return `system:${ev.subtype}`;
  if (ev.type === 'assistant' || ev.type === 'user') {
    const c = ev.message?.content;
    const kinds = Array.isArray(c) ? [...new Set(c.map((b) => b.type))].join('+') : typeof c;
    return `${ev.type}:${kinds}${ev.parent_tool_use_id ? ':subagent' : ''}`;
  }
  return ev.type;
};
const counts = {};
for (const { ev } of events) counts[shape(ev)] = (counts[shape(ev)] ?? 0) + 1;

// For each streamed text or thinking block: first delta vs block stop vs the whole-message event.
const blocks = [];
let open = new Map();
for (const { t, ev } of events) {
  if (ev.type !== 'stream_event') continue;
  const e = ev.event ?? {};
  const key = `${ev.parent_tool_use_id ?? 'main'}:${e.index}`;
  if (e.type === 'content_block_start') open.set(key, { kind: e.content_block?.type, start: t, first: null, stop: null, side: !!ev.parent_tool_use_id, chars: 0 });
  if (e.type === 'content_block_delta' && open.has(key)) {
    const b = open.get(key);
    if (b.first === null) b.first = t;
    b.chars += (e.delta?.text ?? e.delta?.thinking ?? e.delta?.partial_json ?? '').length;
  }
  if (e.type === 'content_block_stop' && open.has(key)) {
    const b = open.get(key);
    b.stop = t;
    blocks.push(b);
    open.delete(key);
  }
}
const subagentEvents = events.filter(({ ev }) => ev.parent_tool_use_id).length;
const result = {
  claudeCodeVersion: events.find(({ ev }) => ev.type === 'system' && ev.subtype === 'init')?.ev.claude_code_version ?? null,
  authOk: events.some(({ ev }) => ev.type === 'result' && ev.subtype === 'success' && ev.is_error !== true),
  apiKeySource: events.find(({ ev }) => ev.type === 'system' && ev.subtype === 'init')?.ev.apiKeySource ?? null,
  permissionPromptTool: promptTool,
  turns: TURNS.length,
  turnMarks,
  eventCounts: counts,
  controlRequests: controlLog,
  permissionDenials: events.filter(({ ev }) => ev.type === 'result').map(({ ev }) => (ev.permission_denials ?? []).map((d) => d.tool_name)),
  streamedBlocks: blocks.map((b) => ({ ...b, firstToStopMs: b.first === null ? null : b.stop - b.first })),
  subagentEvents,
  initKeys: Object.keys(events.find(({ ev }) => ev.type === 'system' && ev.subtype === 'init')?.ev ?? {}).sort(),
  stderrBytes: stderr.length,
  exitCode: child.exitCode,
};
fs.writeFileSync(path.join(OUT, `b-timing${promptTool ? '-' + promptTool : ''}.json`), JSON.stringify(result, null, 2));
const projectDir = cwd.replace(/[^A-Za-z0-9]/g, '-');
fs.writeFileSync(path.join(OUT, 'b-transcript-location.txt'), `~/.claude/projects/${projectDir}/${sessionId}.jsonl\n`);
log('done', JSON.stringify({ events: events.length, authOk: result.authOk, denials: result.permissionDenials }));
if (stderr.trim()) log('stderr (first 300 chars):', stderr.slice(0, 300).replaceAll(HOME, '~'));
