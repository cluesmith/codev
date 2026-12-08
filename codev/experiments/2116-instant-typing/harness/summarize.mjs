#!/usr/bin/env node
/**
 * Experiment 2116: turn results/raw/*.json into the markdown tables in notes.md.
 *   node codev/experiments/2116-instant-typing/harness/summarize.mjs [results/raw dir]
 */
import fs from 'node:fs';
import path from 'node:path';

const RAW = process.argv[2] ?? 'codev/experiments/2116-instant-typing/results/raw';
const read = (f) => (fs.existsSync(path.join(RAW, f)) ? JSON.parse(fs.readFileSync(path.join(RAW, f), 'utf8')) : null);
const ms = (s) => (s && s.n ? `${Math.round(s.median)} / ${Math.round(s.p95)}` : '—');
const out = [];

const latency = read('latency.json');
if (latency) {
  out.push('### Key-to-paint, median / p95 ms (30 keys at 120 ms per cell)\n');
  for (const target of ['bash', 'claude']) {
    out.push(`**${target === 'bash' ? 'bash at a prompt' : 'Claude Code input box'}**\n`);
    out.push('| One-way delay | Today | A (box) | A: Enter→line on screen | B (what shows first) | B predicted / confirmed | B echo of the same keys |');
    out.push('|---|---|---|---|---|---|---|');
    for (const d of [0, 100, 300, 600]) {
      const get = (m) => latency.find((r) => r.target === target && r.mode === m && r.delay === d);
      const t = get('today'), a = get('a'), b = get('b');
      const e = b?.summary.echo;
      out.push(`| ${d} ms | ${ms(t?.summary.terminal)} | ${ms(a?.summary.box)} | ${a?.summary.line?.enterToVisible != null ? Math.round(a.summary.line.enterToVisible) : '—'} | ${ms(b?.summary.b)} | ${e ? `${e.predicted}/${b.summary.keysTyped} · ${e.confirmed}` : '—'} | ${ms(b?.summary.terminal)} |`);
    }
    out.push('');
  }
}

const drops = read('drops.json');
if (drops) {
  out.push('### A dropped link (d = 100 ms, 53 keys at 120 ms, link down 3 s from key 10)\n');
  out.push('Fixture typed: `pack my box with five dozen liquor jugs and then some`. In A the line is sent after the reconnect (Enter in bash, Alt+Enter, unsent, in Claude Code); the other modes type straight into the terminal.\n');
  out.push('| Target | Drop | Mode | The line at the end | Keys lost: closed socket + sent into the dying one | Key-to-paint median / p95 (keys that showed) | B: predicted · confirmed · withdrawn · late | A: box intact · Enter→line ms |');
  out.push('|---|---|---|---|---|---|---|---|');
  for (const r of drops) {
    const e = r.summary.echo;
    const l = r.summary.line;
    const row = r.mode === 'a' && r.target === 'bash' ? '(ran; output below it)' : `\`${(r.summary.finalRow ?? '').trim()}\``;
    // Keys written into the reset socket before the browser saw it close: lost with no sign.
    const intoDying = r.drop === 'reset' && r.mode !== 'a' ? 53 - r.summary.droppedBySocket - [...(r.summary.finalRow ?? '').replace(/^[$❯]\s?/, '')].length : 0;
    const lost = r.mode === 'a' ? '0 (all 53 in the box)' : `${r.summary.droppedBySocket} + ${intoDying}`;
    const paint = r.mode === 'a' ? ms(r.summary.box) : r.mode === 'b' ? ms(r.summary.b) : ms(r.summary.terminal);
    out.push(`| ${r.target} | ${r.drop} | ${r.mode} | ${row} | ${lost} | ${paint} | ${e ? `${e.predicted} · ${e.confirmed} · ${e.withdrawn} · ${e.lateConfirm}` : '—'} | ${l ? `${l.boxIntact} · ${l.enterToVisible != null ? Math.round(l.enterToVisible) : '—'}` : '—'} |`);
  }
  out.push('');
}

const corpus = read('corpus.json');
if (corpus) {
  out.push('### B against the corpus\n');
  out.push('| Target | d | Item | Printable keys | Predicted | Confirmed | Withdrawn (first + cascade) | Jumps | Late (flicker) | Erased | Pauses |');
  out.push('|---|---|---|---|---|---|---|---|---|---|---|');
  const totals = {};
  for (const run of corpus) {
    for (const it of run.items) {
      out.push(`| ${run.target} | ${run.delay} | ${it.name}${it.plain ? ' (plain)' : ''} | ${it.printable} | ${it.predicted} | ${it.confirmed} | ${it.withdrawn} (${it.withdrawnFirst} + ${it.withdrawnCascade}) | ${it.jumps} | ${it.lateConfirm} | ${it.erased} | ${it.pauses.join(' ') || '—'} |`);
      const k = `${run.target} d=${run.delay}`;
      const T = (totals[k] ??= { predicted: 0, withdrawn: 0, late: 0, plainPrintable: 0, plainPredicted: 0, printable: 0 });
      T.predicted += it.predicted;
      T.withdrawn += it.withdrawn;
      T.late += it.lateConfirm;
      T.printable += it.printable;
      if (it.plain) {
        T.plainPrintable += it.printable;
        T.plainPredicted += it.predicted;
      }
    }
  }
  out.push('');
  out.push('| Target, delay | Wrong or flickering / predicted | Rate | Plain-text keys predicted | Criterion |');
  out.push('|---|---|---|---|---|');
  for (const [k, T] of Object.entries(totals)) {
    const rate = T.predicted ? (100 * T.withdrawn) / T.predicted : 0;
    const cover = T.plainPrintable ? (100 * T.plainPredicted) / T.plainPrintable : 0;
    const bound = k.startsWith('bash') ? 1 : 2;
    const pass = rate <= bound && cover >= 90;
    out.push(`| ${k} | ${T.withdrawn} / ${T.predicted} | ${rate.toFixed(1)}% | ${T.plainPredicted}/${T.plainPrintable} (${cover.toFixed(0)}%) | ≤ ${bound}% and ≥ 90%: **${pass ? 'met' : 'missed'}** |`);
  }
  out.push('');
}

const open = read('open.json');
if (open) {
  out.push('### Opening a terminal (reload, warm cache), median of 3, ms\n');
  out.push('| Target | One-way delay | Page start → socket open | Socket open → first screen bytes | First bytes → painted | Page start → painted | Bytes replayed |');
  out.push('|---|---|---|---|---|---|---|');
  for (const r of open) {
    out.push(`| ${r.target} | ${r.delay} | ${Math.round(r.navToWsOpen.median)} | ${Math.round(r.wsOpenToFirstData.median)} | ${Math.round(r.firstDataToPaint.median)} | ${Math.round(r.navToPaint.median)} | ${Math.round(r.replayBytes.median)} |`);
  }
  out.push('');
}

const afunc = read('a-functional.json');
if (afunc) {
  out.push('### A, behaviour checks (d = 100 ms)\n');
  out.push('| Check | Result | Detail |');
  out.push('|---|---|---|');
  for (const c of afunc) {
    if (c.pass === undefined) continue;
    const detail = c.detail === undefined ? '' : JSON.stringify(c.detail).replace(/\|/g, '\\|').slice(0, 160);
    out.push(`| ${c.name} | ${c.pass ? 'pass' : '**fail**'} | ${detail} |`);
  }
  out.push('');
}

console.log(out.join('\n'));
