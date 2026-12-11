#!/usr/bin/env node
// Replays run 3's turn-A frames into a headless terminal shaped like Tower's screen mirror
// (110x40 here, scrollback 1000) and checks, every 250 ms of the recording, how the reply in
// progress sits in viewport + scrollback: once or duplicated, contiguous, its start present, and
// what the rows below it start with. Prints metrics only.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const req = createRequire('/opt/homebrew/lib/node_modules/@cluesmith/codev/package.json');
const { Terminal } = req('@xterm/headless');
const [framesFile, recordFile] = process.argv.slice(2);
const { marks, frames } = JSON.parse(fs.readFileSync(framesFile, 'utf8'));
// the long reply: the longest assistant text block in the record after the run started
let reply = '';
for (const l of fs.readFileSync(recordFile, 'utf8').split('\n')) {
  if (!l.trim()) continue;
  let e; try { e = JSON.parse(l); } catch { continue; }
  if (e.type !== 'assistant') continue;
  for (const b of e.message?.content ?? []) if (b.type === 'text' && b.text.length > reply.length) reply = b.text;
}
const norm = (s) => s.replace(/[⏺⎿]/g, ' ').replace(/\s+/g, ' ').trim();
const p = norm(reply);
const needles = [];
for (let k = 0; k <= 10; k++) { const i = k === 0 ? 0 : Math.min(p.length - 28, p.indexOf(' ', Math.floor((p.length * k) / 10)) + 1); needles.push(p.slice(i, i + 28)); }
const term = new Terminal({ cols: 110, rows: 40, scrollback: 1000, allowProposedApi: true });
const write = (d) => new Promise((r) => term.write(d, r));
const rowsAll = () => { const b = term.buffer.active; const o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) ?? ''); return o; };
const count = (hay, n) => { let c = 0, i = 0; while ((i = hay.indexOf(n, i)) !== -1) { c++; i += n.length; } return c; };
const out = [];
let next = marks.aEnter;
for (const [t, b64] of frames) {
  await write(Buffer.from(b64, 'base64'));
  if (t < next) continue;
  next = t + 250;
  const rows = rowsAll();
  const flat = norm(rows.join('\n'));
  const counts = needles.map((n) => count(flat, n));
  // the reply's bullet row: the last row starting with "⏺ " whose text begins the reply
  const start = p.slice(0, 20);
  let bullet = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].startsWith('⏺') && norm(rows[i]).startsWith(start)) { bullet = i; break; }
  let end = -1, below = null, badIndent = 0;
  if (bullet >= 0) {
    for (let i = bullet + 1; i < rows.length; i++) {
      const r = rows[i];
      if (r === '' || r.startsWith('  ')) { if (r !== '' && !r.startsWith('  ')) badIndent++; continue; }
      end = i; below = r.slice(0, 24); break;
    }
  }
  out.push({ t, bufferRows: rows.length, viewportTop: term.buffer.active.viewportY, bullet, firstRowBelowReply: below, endRow: end, needleCounts: counts });
}
const dup = out.filter((o) => o.needleCounts.some((c) => c > 1)).length;
const startMissingWhileLaterPresent = out.filter((o) => o.needleCounts[0] === 0 && o.needleCounts.slice(1).some((c) => c > 0)).length;
const belowKinds = [...new Set(out.map((o) => o.firstRowBelowReply).filter(Boolean))];
console.log(JSON.stringify({ replyChars: reply.length, replyWords: reply.trim().split(/\s+/).length, checkpoints: out.length, checkpointsWithADuplicate: dup, checkpointsStartMissing: startMissingWhileLaterPresent, firstRowsBelowReply: belowKinds, sample: out.filter((_, i) => i % 4 === 0).map((o) => ({ t: o.t, rows: o.bufferRows, bullet: o.bullet, below: o.firstRowBelowReply, counts: o.needleCounts.join('') })) }, null, 1));
