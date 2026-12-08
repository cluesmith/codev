#!/usr/bin/env node
// Experiment 2122: print the scratch architect terminal's current screen, or send it keys.
// Lines that could carry account details (an @, "Organization", a plan name) are blanked.
//
//   node harness/screen.mjs [--port 14320] [--keys '<js string, e.g. \x1b[B\r>'] [--wait 1500]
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
const keys = opt('--keys', null);
const wait = Number(opt('--wait', 1500));
const RUN = fs.realpathSync(`/tmp/c2122-${PORT}`);
const run = JSON.parse(fs.readFileSync(path.join(RUN, 'run.json'), 'utf8'));
const KEY = fs.readFileSync(path.join(RUN, 'agent-farm/local-key'), 'utf8').trim();
const state = await (await fetch(`http://127.0.0.1:${PORT}/workspace/${run.enc}/api/state`, { headers: { 'codev-tower-key': KEY } })).json();
const tid = (state.architects ?? [state.architect])[0].terminalId;
const term = new Terminal({ cols: 110, rows: 40, scrollback: 2000, allowProposedApi: true });
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/workspace/${run.enc}/ws/terminal/${tid}`, ['codev.tower.v1', `codev-key.${KEY}`]);
ws.binaryType = 'nodebuffer';
ws.on('message', (f) => { if (f[0] === 1) term.write(f.subarray(1)); });
await new Promise((r) => ws.on('open', r));
ws.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify({ type: 'resize', payload: { cols: 110, rows: 40 } }))]));
await new Promise((r) => setTimeout(r, 800));
if (keys) {
  const data = JSON.parse(`"${keys}"`);
  ws.send(Buffer.concat([Buffer.from([1]), Buffer.from(data, 'utf8')]));
}
await new Promise((r) => setTimeout(r, wait));
const b = term.buffer.active;
const out = [];
for (let i = b.viewportY; i < b.viewportY + 40; i++) {
  const line = b.getLine(i)?.translateToString(true) ?? '';
  out.push(/@|Organization|Billing|Claude (Free|Pro|Max|Ultra|Team|Enterprise)|Pro plan|Team plan|Enterprise/i.test(line) ? '[line hidden]' : line);
}
console.log(out.join('\n').replace(/\n+$/, ''));
ws.close();
process.exit(0);
