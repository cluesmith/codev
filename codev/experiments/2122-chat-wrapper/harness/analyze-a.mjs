#!/usr/bin/env node
// Experiment 2122, question 1, candidate (a): analyse probe-a's raw capture (scratch only, never
// committed: its screens hold the terminal app's start screen). Writes results/raw/a-timing.json,
// metrics only.
//
//   node harness/analyze-a.mjs <raw.json>
//
// For each element of each user or assistant entry: when the transcript watcher read it, and when
// the terminal app's screen first showed a distinctive part of it, searching only screens from the
// start of that element's turn on (the screen can still hold an earlier, identical session).
import fs from 'node:fs';
import path from 'node:path';

const raw = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '../results/raw/a-timing.json');
const norm = (s) => s.replace(/[│╭╮╰╯─⎿●⏺✻✶✳✢·◐◑◒◓❯]/g, ' ').replace(/\s+/g, ' ').trim();
const ROWS = 40; // probe-a's terminal height: the last ROWS lines of the buffer are the screen
const screens = raw.screens.map((s) => ({ t: s.t, flat: norm(s.text), view: norm(s.text.split('\n').slice(-ROWS).join('\n')) }));
const turnStart = (t) => [...raw.turnMarks].reverse().find((m) => m.sentAt <= t)?.sentAt ?? 0;
const count = (hay, n) => { let c = 0; for (let i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + 1)) c++; return c; };
// First paint: the first screen from the turn's start on that shows ONE MORE occurrence of the
// needle than the screen just before the turn started (the scrollback can hold an earlier,
// identical session).
function firstPaint(needle, from) {
  if (!needle) return null;
  const n = norm(needle);
  if (n.length < 6) return null;
  const before = [...screens].reverse().find((s) => s.t < from);
  const baseline = before ? count(before.flat, n) : 0;
  for (const s of screens) if (s.t >= from && count(s.flat, n) > baseline) return s.t;
  return null;
}
const ENTER_AFTER_MS = 300; // probe-a types the prompt, waits 300 ms, then sends Enter

const elements = [];
const seen = new Set();
for (const { t, entry } of raw.lines) {
  if (entry.type !== 'user' && entry.type !== 'assistant') continue;
  const content = entry.message?.content;
  const base = { side: entry.isSidechain === true, transcriptAt: t, turnStartAt: turnStart(t) };
  if (entry.type === 'user' && typeof content === 'string') {
    const origin = entry.origin?.kind ?? null;
    // A task notification is drawn by its summary line ("Agent "…" finished").
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(content)?.[1];
    elements.push({ kind: origin === 'human' ? 'prompt' : `user:${origin}`, ...base, needle: summary ? summary.slice(0, 40) : content.slice(0, 40) });
    continue;
  }
  if (!Array.isArray(content)) continue;
  content.forEach((block, i) => {
    const id = block.id ?? block.tool_use_id ?? `${entry.uuid}:${i}`;
    if (seen.has(`${block.type}:${id}`)) return;
    seen.add(`${block.type}:${id}`);
    if (block.type === 'text' && entry.type === 'assistant') {
      // The terminal draws markdown, so the transcript's backticks and emphasis are not on screen.
      elements.push({ kind: 'text', ...base, chars: block.text.length, needle: norm(block.text.replace(/[`*_]/g, '')).slice(0, 32) });
    } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
      elements.push({ kind: 'thinking', ...base, textRecorded: !!block.thinking, thinkingDurationMs: entry.thinkingDurationMs ?? null, needle: null });
    } else if (block.type === 'tool_use') {
      const inp = block.input ?? {};
      // How the terminal app labels each call (2.1.339): reads are grouped ("Reading 2 files…"),
      // a shell command first shows in its permission dialog ("Bash command"), then as Bash(…).
      if (block.name === 'Read') {
        const k = elements.filter((x) => x.tool === 'Read' && x.turnStartAt === base.turnStartAt).length + 1;
        elements.push({ kind: 'tool_use', tool: 'Read', ...base, re: `Read(?:ing)? (\\d+) files?`, minCount: k });
        return;
      }
      if (block.name === 'Bash') {
        elements.push({ kind: 'tool_use', tool: 'Bash', ...base, re: `Bash command|Bash\\(`, minCount: 1 });
        return;
      }
      const arg = inp.description ?? inp.questions?.[0]?.question ?? inp.command ?? null;
      elements.push({ kind: 'tool_use', tool: block.name, ...base, needle: arg ? String(arg).slice(0, 28) : null });
    } else if (block.type === 'tool_result') {
      const text = typeof block.content === 'string' ? block.content : (block.content ?? []).map((c) => c.text ?? '').join(' ');
      const line = norm(text.split('\n').find((l) => norm(l).length >= 6) ?? '').slice(0, 24);
      elements.push({ kind: 'tool_result', ...base, needle: line || null });
    }
  });
}
for (const e of elements) {
  if (e.kind === 'prompt') {
    // The prompt is on screen as it is typed; what matters is the delay after Enter.
    e.paintAt = e.turnStartAt + ENTER_AFTER_MS;
    e.lateMs = e.transcriptAt - e.paintAt;
  } else if (e.re) {
    const re = new RegExp(e.re, 'g');
    // Only the visible screen, so a label left in the scrollback does not count.
    const before = [...screens].reverse().find((b) => b.t < e.turnStartAt);
    const baseline = before ? [...before.view.matchAll(re)].length : 0;
    const hit = screens.find((sc) => {
      if (sc.t < e.turnStartAt) return false;
      const ms = [...sc.view.matchAll(re)];
      return ms.length > baseline && ms.some((m) => (m[1] ? Number(m[1]) : 1) >= e.minCount);
    });
    e.paintAt = hit ? hit.t : null;
    e.lateMs = e.paintAt === null ? null : e.transcriptAt - e.paintAt;
    delete e.re; delete e.minCount;
  } else {
    e.paintAt = firstPaint(e.needle, e.turnStartAt);
    e.lateMs = e.paintAt === null ? null : e.transcriptAt - e.paintAt;
  }
  delete e.needle;
}
const late = elements.filter((e) => e.lateMs !== null).map((e) => e.lateMs).sort((a, b) => a - b);
const pct = (p) => (late.length ? late[Math.min(late.length - 1, Math.floor(p * late.length))] : null);
const byKind = {};
for (const e of elements) {
  const k = e.kind + (e.tool ? `:${e.tool}` : '');
  byKind[k] ??= { n: 0, painted: 0, late: [] };
  byKind[k].n++;
  if (e.lateMs !== null) { byKind[k].painted++; byKind[k].late.push(e.lateMs); }
}
const types = {};
for (const { entry } of raw.lines) types[entry.type] = (types[entry.type] ?? 0) + 1;
const result = {
  claudeCodeVersion: raw.lines.find((l) => l.entry.version)?.entry.version ?? null,
  turns: raw.turnMarks.length,
  answeredInTerminal: raw.answered,
  ptyChunks: raw.screens.length,
  transcriptLines: raw.lines.length,
  entryTypes: types,
  lateness: { painted: late.length, of: elements.length, medianMs: pct(0.5), maxMs: late.length ? late[late.length - 1] : null, minMs: late[0] ?? null },
  byKind,
  turnMarks: raw.turnMarks,
  elements,
};
fs.writeFileSync(OUT, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ lateness: result.lateness, byKind }, null, 1));
