/**
 * Spec 2338: how long Tower takes to answer a History read in a large workspace, with and without a
 * search (the spec's success criterion: under half a second with 5,000 kept topics and 1,000 lines).
 * The search is a scan in JavaScript over every topic; this says whether that is enough.
 *
 * A database file in WAL mode, as Tower keeps one, with the real schema, filled through the writers an
 * import uses: 5,000 closed items, each with two texts of about 2 KB, a ruling and a question with its
 * answer, the first 500 holding a line of `## Ruled`, which has 1,000 more lines the log does not hold.
 * Ten reads of each kind; the median and the slowest are printed, and a median of half a second or more
 * fails. An `.e2e.test.ts`, so it is never in the unit run, where a loaded runner would make it flaky:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts src/agent-farm/__tests__/spec-2338-history-timing.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import type { WorkspaceRowAttentionItem, WorkspaceRowAttentionThread } from '@cluesmith/codev-types';
import { insertImportedItems } from '../db/attention-log.js';
import { insertImportedThreads } from '../db/attention-thread.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { readHistory, type HistoryFile } from '../servers/decisions/history.js';

const WS = path.resolve('/w/large');
const ENTRIES = 5_000;
const HELD = 500;
const OLD_LINES = 1_000;
const RUNS = 10;
const BUDGET_MS = 500;
const T0 = Date.UTC(2026, 0, 1);

const WORDS = ['backup', 'deploy', 'tower', 'release', 'review', 'storage', 'network', 'budget', 'schedule', 'migration', 'cluster', 'page'];

/** About 2 KB of an item's text, different for each entry and each of its texts. */
function itemText(n: number, version: number): string {
  const words: string[] = [];
  for (let i = 0; words.join(' ').length < 1_900; i++) words.push(`${WORDS[(n * 7 + i * 3 + version) % WORDS.length]}${(n + i) % 97}`);
  return `### web-${n} · Topic ${n} about ${WORDS[n % WORDS.length]}\n\n${words.join(' ')}\n\n**Your word:** \`yes\` / \`no\``;
}

const closingLine = (n: number) => `- **web-${n}** · Topic ${n} → \`yes\``;

let dir: string;
let db: Database.Database;
let file: HistoryFile;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2338-timing-'));
  db = new Database(path.join(dir, 'global.db'));
  db.pragma('journal_mode = WAL');
  db.exec(GLOBAL_SCHEMA);
  const items: WorkspaceRowAttentionItem[] = [];
  const thread: WorkspaceRowAttentionThread[] = [];
  for (let n = 1; n <= ENTRIES; n++) {
    const at = T0 + n * 60_000;
    items.push({
      item_id: `web-${n}`,
      first_seen_at: at,
      left_at: at + 30_000,
      closing_line: n <= HELD ? closingLine(n) : null,
      texts: [1, 2].map((version) => ({ at: at + version, kind: 'decision', title: `Topic ${n} about ${WORDS[n % WORDS.length]}`, text: itemText(n, version) })),
      rulings: [{ at: at + 10_000, route: 'file', word: 'yes', text: `yes\n\nsee ${WORDS[(n + 5) % WORDS.length]} ${n}`, lifted_at: null }],
    });
    thread.push(
      { item_id: `web-${n}`, number: 1, kind: 'question', agent: 'main', text: `What of the ${WORDS[(n + 3) % WORDS.length]} for ${n}?`, at: at + 1_000 },
      { item_id: `web-${n}`, number: 1, kind: 'answer', agent: 'main', text: `It is ${WORDS[(n + 4) % WORDS.length]} ${n}.`, at: at + 2_000 },
    );
  }
  db.transaction(() => {
    insertImportedItems(db, WS, items);
    insertImportedThreads(db, WS, { thread, requestsDone: [] });
  })();
  const ruled = [
    ...Array.from({ length: HELD }, (_, i) => closingLine(HELD - i)),
    ...Array.from({ length: OLD_LINES }, (_, i) => `- **old-${i + 1}** · 09:00 · An old ${WORDS[i % WORDS.length]} matter → \`yes\``),
  ];
  file = { ruledMarkdown: ruled.join('\n'), zone: 'UTC' };
});

afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function measure(q: string): { median: number; slowest: number; topics: number } {
  const times: number[] = [];
  let topics = 0;
  for (let run = 0; run < RUNS; run++) {
    const start = performance.now();
    topics = readHistory(db, WS, file, q).topics.length;
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { median: (times[RUNS / 2 - 1] + times[RUNS / 2]) / 2, slowest: times[RUNS - 1], topics };
}

describe('Spec 2338 — a History read of 5,000 kept topics and 1,000 lines', () => {
  it.each([
    ['no search', ''],
    ['one word', 'storage'],
    ['one word nothing holds', 'quokka'],
    ['three words', 'backup tower 42'],
  ])('%s: a median under half a second', (_name, q) => {
    const { median, slowest, topics } = measure(q);
    process.stdout.write(`Spec 2338 timing, ${JSON.stringify(q)}: median ${median.toFixed(1)} ms, slowest ${slowest.toFixed(1)} ms, ${topics} topics\n`);
    expect(median).toBeLessThan(BUDGET_MS);
  });

  it('holds what it was filled with: every kept topic and every unheld line', () => {
    const latest = readHistory(db, WS, file);
    expect(latest.topics.map((t) => t.id)).toEqual(Array.from({ length: 50 }, (_, i) => `web-${ENTRIES - i}`));
    expect(latest.more).toBe(true);
    const lines = readHistory(db, WS, file, 'old-');
    expect(lines.topics.map((t) => t.key)).toEqual(Array.from({ length: 50 }, (_, i) => `line:${HELD + i + 1}`));
    expect(lines.more).toBe(true);
    expect(readHistory(db, WS, file, 'old-1000').topics.map((t) => t.key)).toEqual([`line:${HELD + OLD_LINES}`]);
    expect(readHistory(db, WS, file, `web-${HELD}`).topics.some((t) => t.type === 'line')).toBe(false);
  });
});
