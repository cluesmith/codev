// Measure what the render gate reads when a PTY is resized behind Tower's screen mirror, as
// `afx manager attach` (or `afx attach`) from a terminal that is not 80x24 does today.
//
// One real claude under a PTY, its output fed to two SessionScreen mirrors:
//   following: resized along with the PTY  (what Tower would read if its mirror followed the size)
//   stale:     stays at the launch size     (what Tower reads today after an attach resizes the PTY)
// Steps: launch at 80x24 and wait for a clean prompt; resize the PTY to <cols>x<rows>; classify
// both; then ONE turn ("Reply with the single word pong."), typed only when the following mirror
// reads a verified-empty composer (clean), and Enter only after the text echoed; classify both
// again once the turn is over. Prints the verdicts and writes both renders next to <out>.
//
// Usage: NODE_PATH=<repo>/packages/codev/node_modules node codev/evidence/2041-site-manager-readiness/resize-desync.mjs <repo> <trusted-cwd> <out> <cols> <rows>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pty = require('node-pty');
const [repo, cwd, out, colsArg, rowsArg] = process.argv.slice(2);
const DIST = path.resolve(repo, 'packages/codev/dist');
const { SessionScreen } = await import(path.join(DIST, 'terminal/session-screen.js'));
const { classifyBuffer } = await import(path.join(DIST, 'agent-farm/servers/render-gate.js'));
const { CLAUDE_PROFILE } = await import(path.join(DIST, 'agent-farm/servers/gate-profiles.js'));
const [W, H] = [Number(colsArg), Number(rowsArg)];

const following = new SessionScreen(80, 24);
const stale = new SessionScreen(80, 24);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^CLAUDE|^CODEV_/.test(key)) delete env[key];
const child = pty.spawn('claude', [], { name: 'xterm-256color', cols: 80, rows: 24, cwd, env });
let exited = null;
child.onData((d) => { following.feed(d); stale.feed(d); });
child.onExit(({ exitCode }) => { exited = exitCode; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function verdict(screen) {
  const { term, cols, rows } = await screen.read();
  return classifyBuffer(term, cols, rows, CLAUDE_PROFILE);
}
async function render(screen) {
  const { term } = await screen.read();
  const b = term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i).translateToString(true));
  return lines.join('\n').replace(/\n+$/, '');
}
async function until(check, ms) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline || exited !== null) return false;
    await sleep(200);
  }
  return true;
}
const brief = (v) => (v.clean ? 'clean' : `${v.reason ?? 'not clean'}:${v.detail}`);
async function both(label) {
  const [f, s] = [await verdict(following), await verdict(stale)];
  console.log(`${label.padEnd(34)} following ${brief(f).padEnd(28)} stale ${brief(s)}`);
  return { f, s };
}
function fail(why) {
  console.log(`ABORT, nothing more sent: ${why}`);
  child.kill();
  process.exit(2);
}

if (!(await until(async () => (await verdict(following)).clean, 30_000))) fail('claude never reached a clean prompt at 80x24');
await both('ready at 80x24');

child.resize(W, H);
following.resize(W, H);
await sleep(2_500);
await both(`idle, PTY resized to ${W}x${H}`);

const message = 'Reply with the single word pong.';
if (!(await verdict(following)).clean) fail('the following mirror does not read a verified-empty composer');
child.write(message);
if (!(await until(async () => (await render(following)).includes(message), 5_000))) fail('the message did not echo');
child.write('\r');
// The turn is over once the reply is on screen and the composer reads clean again.
const done = await until(async () => /^\s*⏺?\s*pong\b/im.test(await render(following)) && (await verdict(following)).clean, 90_000);
if (!done) fail('the turn did not finish');
await sleep(2_000);
await both('after one turn');
for (let i = 0; i < 3; i++) { await sleep(1_000); await both(`  +${i + 1} s`); }

fs.writeFileSync(`${out}.following.txt`, await render(following));
fs.writeFileSync(`${out}.stale.txt`, await render(stale));
child.kill();
process.exit(0);
