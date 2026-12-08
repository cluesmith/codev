#!/usr/bin/env node
// Experiment 2122: the chat wrapper's answer channel, as a Claude Code hook. EXPERIMENT CODE.
// Installed only in the scratch workspace's .claude/settings.json (harness/scratch-tower.sh).
//
//   SessionStart, UserPromptSubmit (async): report the session's transcript path to Tower, so the
//     page follows the right file, including the new one after /clear.
//   PermissionRequest, PreToolUse(AskUserQuestion) (blocking): ask Tower whether a page watching
//     this agent answers it. Tower replies at once with no decision when no page is watching, and
//     after its wait with no decision when nobody answered. No decision means this script prints
//     nothing, so Claude Code shows its own dialog in the terminal, exactly as without the hook.
//
// Fail-open like codev's lifecycle reporter: any error prints nothing and exits 0. Identity, port
// and key come from the launch environment Tower gave the terminal.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ASK_DEADLINE_MS = 590_000; // under the hook's 600 s timeout in settings.json
const SESSION_DEADLINE_MS = 800;

function done(output) {
  if (output) process.stdout.write(JSON.stringify(output));
  process.exit(0);
}

function identity() {
  const env = process.env;
  if (env.CODEV_BUILDER_WORKTREE) return { kind: 'builder', worktreePath: env.CODEV_BUILDER_WORKTREE };
  if (env.CODEV_ARCHITECT_WORKSPACE && env.CODEV_ARCHITECT_NAME) {
    return { kind: 'architect', workspacePath: env.CODEV_ARCHITECT_WORKSPACE, name: env.CODEV_ARCHITECT_NAME };
  }
  return null;
}

function towerKey() {
  const dir = process.env.CODEV_AGENT_FARM_DIR;
  // Never fall back to the default state directory: this hook talks only to the Tower that set
  // CODEV_AGENT_FARM_DIR (the scratch one).
  if (!dir) return '';
  try {
    return fs.readFileSync(path.join(path.resolve(dir), 'local-key'), 'utf8').trim();
  } catch (e) {
    return '';
  }
}

function post(route, body, deadlineMs, onAnswer) {
  const port = Number(process.env.CODEV_TOWER_PORT);
  const key = towerKey();
  if (!port || port === 4100 || !key) return done();
  const data = JSON.stringify(body);
  const req = http.request({
    host: '127.0.0.1', port, path: route, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'codev-tower-key': key },
  }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (d) => { text += d; });
    res.on('end', () => {
      try { onAnswer(JSON.parse(text)); } catch (e) { done(); }
    });
    res.on('error', () => done());
  });
  req.on('error', () => done());
  setTimeout(() => { req.destroy(); done(); }, deadlineMs);
  req.end(data);
}

function main(raw) {
  let input;
  try { input = JSON.parse(raw); } catch (e) { return done(); }
  const agent = identity();
  if (!agent || !input || typeof input !== 'object') return done();
  const event = input.hook_event_name;
  if (event === 'SessionStart' || event === 'UserPromptSubmit') {
    return post('/api/experiments/chat/session', {
      agent, session_id: input.session_id, transcript_path: input.transcript_path, source: input.source, event,
    }, SESSION_DEADLINE_MS, () => done());
  }
  if (event === 'PermissionRequest' || (event === 'PreToolUse' && input.tool_name === 'AskUserQuestion')) {
    return post('/api/experiments/chat/ask', {
      agent,
      session_id: input.session_id,
      hook_event_name: event,
      tool_name: input.tool_name,
      tool_input: input.tool_input,
      permission_suggestions: input.permission_suggestions,
    }, ASK_DEADLINE_MS, (answer) => done(answer && answer.decision ? answer.decision : null));
  }
  return done();
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { buf += d; });
process.stdin.on('error', () => done());
process.stdin.on('end', () => { try { main(buf); } catch (e) { done(); } });
