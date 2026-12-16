#!/usr/bin/env node
/**
 * Spec 2041 (phase 4): capture a harness's screens from launch, classified by the render gate's
 * own classifier as the Site Manager's readiness watch reads them, and time how long it takes
 * to reach its ready prompt.
 *
 * Usage (from the repo root, after `pnpm build` so packages/codev/dist is current):
 *   NODE_PATH=$PWD/packages/codev/node_modules \
 *     node codev/evidence/2041-site-manager-readiness/capture.mjs <claude|codex> <cwd> <outfile> [timeout-s] [KEY=VALUE ...] [-- harness args]
 *
 * - Runs `<harness>` under a PTY at 110x32 (the geometry of the committed gate fixtures;
 *   CAPTURE_COLS and CAPTURE_ROWS change it) in
 *   `<cwd>`, with any KEY=VALUE pairs added to its environment (an empty VALUE removes the key)
 *   and any arguments after `--` passed to it (codex 0.167 shows an "Update available" dialog
 *   at launch; `-- -c check_for_update_on_startup=false` times its composer instead).
 * - Feeds its output into the same SessionScreen mirror Tower keeps, and every 100 ms asks the
 *   render gate's classifier (with the harness's profile) whether the screen is a clean prompt.
 * - Stops 1 s after the first clean prompt, or at the timeout (default 30 s), kills the
 *   harness, writes the raw PTY bytes to `<outfile>`, and prints one JSON line: the time to
 *   first output, to the first painted composer (any verdict but `no-composer-marker`), to the
 *   first clean prompt (null if never), and the last verdict. The composer time is what codex
 *   0.167 could be timed by: its prompt classified `no-region-end`, never clean, until #1858.
 *
 * Nothing is typed into the harness: a folder-trust or sign-in screen is captured as shown,
 * never answered, so no harness config is written.
 *
 * Raw captures can carry the cwd and account details: read each before committing it as a
 * fixture, and replace any such text with a same-length placeholder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '../../../packages/codev/dist');
const { SessionScreen } = await import(path.join(DIST, 'terminal/session-screen.js'));
const { classifyBuffer } = await import(path.join(DIST, 'agent-farm/servers/render-gate.js'));
const { CLAUDE_PROFILE, CODEX_PROFILE } = await import(path.join(DIST, 'agent-farm/servers/gate-profiles.js'));

const argv = process.argv.slice(2);
const dashes = argv.indexOf('--');
const [harness, cwd, outfile, timeoutArg, ...envPairs] = dashes === -1 ? argv : argv.slice(0, dashes);
const harnessArgs = dashes === -1 ? [] : argv.slice(dashes + 1);
const profiles = { claude: CLAUDE_PROFILE, codex: CODEX_PROFILE };
if (!profiles[harness] || !cwd || !outfile) {
  console.error('usage: capture.mjs <claude|codex> <cwd> <outfile> [timeout-s] [KEY=VALUE ...]');
  process.exit(2);
}
const timeoutMs = (Number(timeoutArg) || 30) * 1000;
const env = { ...process.env, TERM: 'xterm-256color' };
for (const pair of envPairs) {
  const at = pair.indexOf('=');
  const key = pair.slice(0, at);
  const value = pair.slice(at + 1);
  if (value === '') delete env[key];
  else env[key] = value;
}

// CAPTURE_COLS / CAPTURE_ROWS record at another geometry (Tower's sessions start at 80x24).
const COLS = Number(process.env.CAPTURE_COLS ?? 110);
const ROWS = Number(process.env.CAPTURE_ROWS ?? 32);
const screen = new SessionScreen(COLS, ROWS);
const started = Date.now();
let raw = '';
let firstOutputMs = null;
let firstCleanMs = null;
let firstComposerMs = null;
let lastDetail = null;

const term = pty.spawn(harness, harnessArgs, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd, env });
term.onData((data) => {
  if (firstOutputMs === null) firstOutputMs = Date.now() - started;
  raw += data;
  screen.feed(data);
});

const finish = () => {
  clearInterval(sampler);
  try { term.kill(); } catch { /* already gone */ }
  fs.writeFileSync(outfile, raw);
  console.log(JSON.stringify({ harness, firstOutputMs, firstComposerMs, firstCleanMs, lastDetail, bytes: raw.length }));
  process.exit(0);
};

const sampler = setInterval(async () => {
  const { term: buffer, cols, rows } = await screen.read();
  const verdict = classifyBuffer(buffer, cols, rows, profiles[harness]);
  lastDetail = verdict.detail;
  if (verdict.detail !== 'no-composer-marker' && firstComposerMs === null) firstComposerMs = Date.now() - started;
  if (verdict.clean && firstCleanMs === null) {
    firstCleanMs = Date.now() - started;
    setTimeout(finish, 1000);
  }
  if (Date.now() - started >= timeoutMs) finish();
}, 100);
