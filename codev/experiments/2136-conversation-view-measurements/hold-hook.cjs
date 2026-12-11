#!/usr/bin/env node
// Spec 2136 measurement: a blocking hook that holds Claude Code's PermissionRequest /
// PreToolUse(AskUserQuestion) for the milliseconds in <workspace>/.hold-ms, then returns with NO
// decision (prints nothing, exits 0), so Claude Code falls back to its own dialog. Logs what
// happens to it (start, signals, parent gone, exit) to <workspace>/.hold-log, one JSON per line.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ws = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const logFile = path.join(ws, '.hold-log');
const t0 = Date.now();
const log = (o) => { try { fs.appendFileSync(logFile, JSON.stringify({ at: Date.now(), pid: process.pid, ...o }) + '\n'); } catch { /* ignore */ } };
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  let ev = {};
  try { ev = JSON.parse(input); } catch { /* ignore */ }
  let holdMs = 0;
  const holdFile = ev.hook_event_name === 'PreToolUse' && fs.existsSync(path.join(ws, '.hold-pre-ms')) ? '.hold-pre-ms' : '.hold-ms';
  try { holdMs = Number(fs.readFileSync(path.join(ws, holdFile), 'utf8').trim()) || 0; } catch { /* none */ }
  // Optional decision printed on release: .hold-decision holds {"behavior":"deny"|"allow", "answer": "<label>"}.
  let decision = null;
  try { decision = JSON.parse(fs.readFileSync(path.join(ws, '.hold-decision'), 'utf8')); } catch { decision = null; }
  const output = () => {
    if (!decision || ev.hook_event_name !== 'PermissionRequest') return '';
    if (decision.behavior === 'deny') return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Denied by the measurement hook.' } } });
    const input = ev.tool_input || {};
    const updatedInput = decision.answer && Array.isArray(input.questions)
      ? { ...input, answers: Object.fromEntries(input.questions.map((q) => [q.question, decision.answer])) }
      : undefined;
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: updatedInput ? { behavior: 'allow', updatedInput } : { behavior: 'allow' } } });
  };
  const ppid0 = process.ppid;
  log({ e: 'start', hook: ev.hook_event_name, tool: ev.tool_name, holdMs, ppid: ppid0 });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { log({ e: 'signal', sig, heldMs: Date.now() - t0 }); process.exit(0); });
  const tick = setInterval(() => {
    if (process.ppid !== ppid0) { log({ e: 'parent-gone', heldMs: Date.now() - t0 }); process.exit(0); }
  }, 200);
  setTimeout(() => { clearInterval(tick); const out = output(); log({ e: 'released', heldMs: Date.now() - t0, printed: out ? JSON.parse(out).hookSpecificOutput.decision.behavior : null }); if (out) process.stdout.write(out, () => process.exit(0)); else process.exit(0); }, holdMs);
});
process.on('exit', (code) => log({ e: 'exit', code, heldMs: Date.now() - t0 }));
