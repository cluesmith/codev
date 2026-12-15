/**
 * Spec 2338: a workspace's History, read on Tower: its topics, with and without a search, and one topic's
 * card (test scenarios 1 to 7, 10 and 12). A temporary database with the real schema, filled through the
 * functions Tower fills it with, and a decisions file's text read as the route reads it.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DECISIONS_HISTORY_LIMIT, DECISIONS_HISTORY_QUERY_MAX, type DecisionHistoryCard, type DecisionHistoryTopic } from '@cluesmith/codev-types';
import { keepForRemovedWorkspace, recordList } from '../db/attention-log.js';
import { recordAnswer, recordQuestion, recordRequest, recordRequestDone, recordRequestTracked } from '../db/attention-thread.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbAttentionItem } from '../db/types.js';
import { readAttentionHistory } from '../servers/attention-history.js';
import { historyWords, readHistory, readHistoryCard, type HistoryFile } from '../servers/decisions/history.js';
import { loggedList } from '../servers/decisions/logged-list.js';
import { fileZoneOf, parseDecisions } from '../servers/decisions/parse.js';

const SHOP = path.resolve('/w/shop');
const APP = path.resolve('/w/app');
const T0 = Date.UTC(2026, 11, 1);
const at = (minutes: number) => T0 + minutes * 60_000;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  for (const ws of [SHOP, APP]) {
    db.prepare('INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES (?, ?, ?)').run(ws, path.basename(ws), null);
  }
});

afterEach(() => db.close());

const item = (id: string, under = '', body = 'Body.', title = `About ${id}`) =>
  `### ${id} · ${title}\n\n${body}\n\n**Your word:** \`yes\` / \`no\`${under ? `\n${under}` : ''}\n`;

/** A decisions file's text, as `main` writes it. */
const fileText = (items: string[], ruled: string[] = [], header = '') =>
  `# Decisions\n${header ? `\n${header}\n` : ''}\n## Open\n\n${items.join('\n')}\n## Ruled\n\n${ruled.join('\n')}\n`;

/** Tower's page reads the file at `minutes`: the log records what it holds. */
function record(minutes: number, items: string[], ruled: string[] = [], options: { ws?: string; tabRuling?: string } = {}): void {
  recordList(db, options.ws ?? SHOP, loggedList(fileText(items, ruled)), { now: at(minutes), tabRuling: options.tabRuling });
}

/** What History reads of a file's text, as the route reads it. */
const historyFile = (text: string): HistoryFile => ({ ruledMarkdown: parseDecisions(text).ruledMarkdown, zone: fileZoneOf(text) });

/** History's file when `## Ruled` holds `ruled`. */
const ruledFile = (ruled: string[] = [], header = '') => historyFile(fileText([], ruled, header));

function request(id: string, minutes: number, text: string, ws = SHOP): void {
  recordRequest(db, { workspacePath: ws, to: 'main', text, requestId: `press-${id}` }, () => {}, { now: at(minutes), newId: () => id });
}

function topics(file: HistoryFile = ruledFile(), q?: string, ws = SHOP): DecisionHistoryTopic[] {
  return readHistory(db, ws, file, q).topics;
}

const brief = (list: DecisionHistoryTopic[]) => list.map((t) => [t.key.split(':')[0], t.id, t.outcome, t.word, t.at]);
const keyOf = (list: DecisionHistoryTopic[], id: string) => list.find((t) => t.id === id)!.key;

/** Close `count` items at once: filed at minute 0, gone at minute 1. Their ids are `web-1` to `web-<count>`. */
function closeMany(count: number, body = (n: number) => `Body ${n}.`): void {
  const items = Array.from({ length: count }, (_, i) => item(`web-${i + 1}`, '', body(i + 1)));
  record(0, items);
  record(1, []);
}

const oldLines = (count: number) => Array.from({ length: count }, (_, i) => `- **old-${i + 1}** · An old one → \`yes\``);

describe('Spec 2338 — the order', () => {
  it('kept topics newest first, as afx attention history lists them; equal times, items first, the later row first; then unheld lines in the file\'s order', () => {
    record(0, [item('web-1'), item('web-2'), item('web-3'), item('web-4')]);
    record(5, [item('web-1', 'yes'), item('web-2'), item('web-3'), item('web-4')]);
    request('request.0000000a', 1, 'Look at the backup');
    request('request.0000000b', 2, 'Second\nrequest');
    recordRequestDone(db, SHOP, 'request.0000000b', at(7));
    recordRequestDone(db, SHOP, 'request.0000000a', at(10));
    record(10, [item('web-4')]);
    const ruled = ['- **old-1** · An old one → `yes`', 'A sentence that is no entry.', '- **old-2** · Another → `no`'];

    const list = topics(ruledFile(ruled));
    expect(brief(list)).toEqual([
      ['item', 'web-3', 'closed', null, iso(10)],
      ['item', 'web-2', 'closed', null, iso(10)],
      ['request', 'request.0000000a', 'ended', null, iso(10)],
      ['request', 'request.0000000b', 'ended', null, iso(7)],
      ['item', 'web-1', 'ruled', 'yes', iso(5)],
      ['line', 'old-1', null, null, null],
      ['line', '', null, null, null],
      ['line', 'old-2', null, null, null],
    ]);
    expect(list.slice(5).map((t) => [t.key, t.title, t.line])).toEqual([
      ['line:1', '**old-1** · An old one → `yes`', ruled[0]],
      ['line:2', 'A sentence that is no entry.', ruled[1]],
      ['line:3', '**old-2** · Another → `no`', ruled[2]],
    ]);

    const answer = readAttentionHistory(db, { workspace: SHOP });
    if (!answer.ok) throw new Error(answer.message);
    expect(list.filter((t) => t.type !== 'line').map((t) => [t.id, t.title, t.outcome, t.word, t.at]))
      .toEqual(answer.entries.map((e) => [e.id, e.title, e.outcome, e.word, e.at]));
  });

  it('names an item whose heading is the id alone by its id, and a search finds it there', () => {
    record(0, ['### web-9\n\nBody.\n\n**Your word:** `yes` / `no`\n']);
    record(1, []);
    expect(topics().map((t) => [t.id, t.title])).toEqual([['web-9', 'web-9']]);
    expect(topics(ruledFile(), 'WEB-9').map((t) => [t.title, t.inTitle])).toEqual([['web-9', true]]);
  });

  it('gives each item its key in the log and each request its id, every key once', () => {
    closeMany(3);
    request('request.0000000a', 2, 'Hello');
    recordRequestDone(db, SHOP, 'request.0000000a', at(3));
    const list = topics(ruledFile(oldLines(2)));
    const rows = db.prepare('SELECT id, item_id FROM attention_item ORDER BY id').all() as Array<Pick<DbAttentionItem, 'id' | 'item_id'>>;
    expect(list.map((t) => t.key)).toEqual(['request:request.0000000a', ...rows.reverse().map((r) => `item:${r.id}`), 'line:1', 'line:2']);
    expect(new Set(list.map((t) => t.key)).size).toBe(list.length);
  });
});

describe('Spec 2338 — at most fifty', () => {
  it.each([
    [49, 0, 49, false],
    [50, 0, 50, false],
    [51, 0, 50, true],
    [50, 20, 50, true],
    [10, 100, 50, true],
    [0, 50, 50, false],
  ])('%i kept topics and %i lines: %i shown, more %s', (kept, lines, shown, more) => {
    if (kept > 0) closeMany(kept);
    const answer = readHistory(db, SHOP, ruledFile(oldLines(lines)));
    expect(answer.topics).toHaveLength(shown);
    expect(answer.more).toBe(more);
    expect(answer.topics.filter((t) => t.type === 'item')).toHaveLength(Math.min(kept, DECISIONS_HISTORY_LIMIT));
  });

  it('a search matching fifty-one: the first fifty, and more', () => {
    closeMany(51);
    const answer = readHistory(db, SHOP, ruledFile(), 'body');
    expect(answer.topics).toHaveLength(50);
    expect(answer.more).toBe(true);
    expect(answer.topics.map((t) => t.id)).toEqual(Array.from({ length: 50 }, (_, i) => `web-${51 - i}`));
  });
});

describe('Spec 2338 — how each topic ended', () => {
  it('a ruled item, a comment with no word, a closed item and a done request, side by side', () => {
    record(0, [item('web-1'), item('web-2'), item('web-3')]);
    record(2, [item('web-1', 'yes', 'Body.'), item('web-2', 'What does it cost?\nAnd when?'), item('web-3')], [], { tabRuling: 'web-1' });
    request('request.0000000a', 1, '\n  Restart the backup  \nplease');
    recordAnswer(db, { workspacePath: SHOP, itemId: 'request.0000000a', number: 1, from: 'main', text: 'Done it.' }, at(3));
    recordRequestDone(db, SHOP, 'request.0000000a', at(4));
    record(6, []);
    expect(topics().map((t) => [t.type, t.title, t.outcome, t.word, t.at])).toEqual([
      ['item', 'About web-3', 'closed', null, iso(6)],
      ['request', 'Restart the backup', 'ended', null, iso(4)],
      ['item', 'About web-2', 'ruled', 'What does it cost?', iso(2)],
      ['item', 'About web-1', 'ruled', 'yes', iso(2)],
    ]);
  });
});

describe('Spec 2338 — what is not a topic, and an empty History', () => {
  it('an empty log with lines lists the lines', () => {
    expect(brief(topics(ruledFile(['- **ops-7** · The backup failed → CLEARED'])))).toEqual([['line', 'ops-7', null, null, null]]);
  });

  it('an empty log and no ## Ruled: nothing, and no more', () => {
    expect(readHistory(db, SHOP, historyFile('## Open\n'))).toEqual({ topics: [], more: false });
    expect(readHistory(db, SHOP, ruledFile())).toEqual({ topics: [], more: false });
  });

  it('an open item, ruled or not, and an open request are not topics', () => {
    record(0, [item('web-1'), item('web-2')]);
    record(1, [item('web-1', 'yes'), item('web-2')]);
    request('request.0000000a', 2, 'Still open');
    expect(topics()).toEqual([]);
  });
});

describe('Spec 2338 — which lines the log holds', () => {
  const LINE = '- **web-1** · 14:10 UTC · About web-1 → `yes`';
  const DONE = `${LINE} → DONE 15:00 UTC: it is live`;

  it('a line an entry holds is shown once, as the entry', () => {
    record(0, [item('web-1')]);
    record(1, [], [LINE]);
    expect(brief(topics(ruledFile([LINE])))).toEqual([['item', 'web-1', 'closed', null, iso(1)]]);
  });

  it('a held line `main` has added to is still the entry\'s', () => {
    record(0, [item('web-1')]);
    record(1, [], [LINE]);
    expect(topics(ruledFile([DONE])).map((t) => t.type)).toEqual(['item']);
  });

  it('a line the log never saw is taken by an entry with none, in memory: the log is not written', () => {
    record(0, [item('web-1')]);
    record(1, []);
    expect(topics(ruledFile([LINE])).map((t) => t.type)).toEqual(['item']);
    expect((db.prepare('SELECT closing_line FROM attention_item').get() as DbAttentionItem).closing_line).toBeNull();
  });

  it('an old line and a kept item of one id: the newest line is the item\'s, the old one its own row', () => {
    const old = '- **web-1** · 2026-06-01 · An old matter → `no`';
    record(0, [item('web-1')]);
    record(1, []);
    expect(topics(ruledFile([LINE, old])).map((t) => [t.type, t.line])).toEqual([['item', null], ['line', old]]);
  });

  it('two equal lines of one id, one held: the other is its own row, at its own place', () => {
    record(0, [item('web-1')]);
    record(1, [], [LINE]);
    expect(topics(ruledFile(['- **ops-2** · other', LINE, LINE])).map((t) => [t.type, t.key])).toEqual([
      ['item', expect.stringMatching(/^item:/)],
      ['line', 'line:1'],
      ['line', 'line:3'],
    ]);
  });

  it('an id that is a prefix of another holds only its own line', () => {
    record(0, [item('web-1')]);
    record(1, []);
    const ten = '- **web-10** · ten → `no`';
    expect(topics(ruledFile([ten, LINE])).map((t) => [t.type, t.line])).toEqual([['item', null], ['line', ten]]);
  });

  it('a line with no id, text that is no list, and a continuation: each its own row, every block once', () => {
    const ruled = [
      '- **web-2** · 14:10 UTC · Keep it? → `retry`',
      '  and a second line',
      '- an entry with no id',
      '',
      'A sentence that is no entry.',
      '',
      '  an indented line after a blank one',
    ];
    const list = topics(ruledFile(ruled));
    expect(list.map((t) => [t.key, t.id, t.line])).toEqual([
      ['line:1', 'web-2', `${ruled[0]}\n${ruled[1]}`],
      ['line:2', '', ruled[2]],
      ['line:3', '', ruled[4]],
      ['line:4', '', ruled[6]],
    ]);
    expect(list.map((t) => t.title)).toEqual(['**web-2** · 14:10 UTC · Keep it? → `retry`', 'an entry with no id', 'A sentence that is no entry.', 'an indented line after a blank one']);
  });
});

describe('Spec 2338 — only this workspace', () => {
  it('another workspace\'s topics, and a removed workspace\'s at the same path, are never answered', () => {
    record(0, [item('app-1')], [], { ws: APP });
    record(1, [], [], { ws: APP });
    request('request.0000000c', 0, 'In app', APP);
    recordRequestDone(db, APP, 'request.0000000c', at(1));
    record(0, [item('web-1')]);
    record(1, []);
    request('request.0000000a', 0, 'Before removal');
    recordRequestDone(db, SHOP, 'request.0000000a', at(1));
    db.transaction(() => keepForRemovedWorkspace(db, SHOP, { name: 'shop', now: at(2), id: 'uuid-1' }))();
    const removedRow = (db.prepare("SELECT id FROM attention_item WHERE item_id = 'web-1'").get() as { id: number }).id;
    const appRow = (db.prepare("SELECT id FROM attention_item WHERE item_id = 'app-1'").get() as { id: number }).id;

    record(3, [item('web-2')]);
    record(4, []);
    expect(brief(topics())).toEqual([['item', 'web-2', 'closed', null, iso(4)]]);

    for (const key of [`item:${removedRow}`, `item:${appRow}`, 'request:request.0000000a', 'request:request.0000000c']) {
      expect(readHistoryCard(db, SHOP, ruledFile(), key)).toBeNull();
    }
    expect(readHistoryCard(db, APP, ruledFile(), `item:${appRow}`)).not.toBeNull();
  });

  it('an open item\'s, an open request\'s, an unknown and a malformed key have no card', () => {
    record(0, [item('web-1')]);
    request('request.0000000a', 0, 'Open still');
    const openRow = (db.prepare('SELECT id FROM attention_item').get() as { id: number }).id;
    for (const key of [
      `item:${openRow}`, 'request:request.0000000a', 'item:999', 'request:request.00000099',
      '', 'item:', 'item:abc', 'item:01', 'item:1.0', 'item:99999999999999999999', 'request:', 'request:web-1', 'line:1', 'web-1',
    ]) {
      expect(readHistoryCard(db, SHOP, ruledFile(['- **web-1** · x']), key)).toBeNull();
    }
  });
});

describe('Spec 2338 — the search', () => {
  /** An item that holds `word` in one field only, and the topics a search for it finds. */
  function closeWith(minutes: number, id: string, options: { body?: string; title?: string; ruling?: string; lifted?: string }): void {
    const { body = 'Body.', title = `About ${id}` } = options;
    record(minutes, [item(id, options.lifted ?? '', body, title)]);
    if (options.ruling !== undefined) record(minutes + 1, [item(id, options.ruling, body, title)]);
    record(minutes + 2, []);
  }
  const found = (q: string) => topics(ruledFile(['- **old-1** · The aardvark line', '  with a wombat continuation']), q).map((t) => t.key.startsWith('line:') ? t.key : t.id);

  it('finds a topic by each field it is searched in, and by nothing else', () => {
    closeWith(0, 'web-1', { title: 'The quokka question' });
    closeWith(10, 'web-2', { body: 'A body about a narwhal.' });
    closeWith(20, 'web-3', { ruling: 'yes', lifted: 'Pangolin first, then reconsidered' });
    closeWith(30, 'web-4', { ruling: 'Comment about a capybara' });
    closeWith(40, 'axolotl-5', {});
    record(50, [item('web-6')]);
    record(51, [], ['- **web-6** · About web-6 → `yes` → DONE: shipped the okapi']);
    record(60, [item('web-7')]);
    recordQuestion(db, { workspacePath: SHOP, itemId: 'web-7', to: 'main', text: 'What of the ibex?', requestId: 'ask-1' }, () => {}, at(61));
    recordAnswer(db, { workspacePath: SHOP, itemId: 'web-7', number: 1, from: 'main', text: 'The tapir is fine.' }, at(62));
    record(63, []);
    request('request.0000000a', 70, 'Feed the lemur');
    recordAnswer(db, { workspacePath: SHOP, itemId: 'request.0000000a', number: 1, from: 'main', text: 'The meerkat ate first.' }, at(71));
    recordRequestDone(db, SHOP, 'request.0000000a', at(72));

    expect(found('quokka')).toEqual(['web-1']);
    expect(found('narwhal')).toEqual(['web-2']);
    expect(found('pangolin')).toEqual(['web-3']);
    expect(found('capybara')).toEqual(['web-4']);
    expect(found('axolotl')).toEqual(['axolotl-5']);
    expect(found('okapi')).toEqual(['web-6']);
    expect(found('ibex')).toEqual(['web-7']);
    expect(found('tapir')).toEqual(['web-7']);
    expect(found('lemur')).toEqual(['request.0000000a']);
    expect(found('meerkat')).toEqual(['request.0000000a']);
    expect(found('0000000a')).toEqual(['request.0000000a']);
    expect(found('aardvark')).toEqual(['line:1']);
    expect(found('wombat')).toEqual(['line:1']);
    expect(found('giraffe')).toEqual([]);
  });

  it('every word must be there, anywhere and in any order, a word part of a longer one', () => {
    closeWith(0, 'web-1', { title: 'Backup of the quokka', body: 'Nightly zebra run.' });
    closeWith(10, 'web-2', { title: 'Backup alone' });
    expect(topics(ruledFile(), 'zebra BACK').map((t) => t.id)).toEqual(['web-1']);
    expect(topics(ruledFile(), '  backup   ').map((t) => t.id)).toEqual(['web-2', 'web-1']);
    expect(topics(ruledFile(), 'backup giraffe')).toEqual([]);
  });

  it('ignores case as toLowerCase folds it, beyond A to Z', () => {
    closeWith(0, 'web-1', { body: 'The quokka of σοφία.' });
    expect(topics(ruledFile(), 'QUOKKA').map((t) => t.id)).toEqual(['web-1']);
    expect(topics(ruledFile(), 'ΣΟΦΊΑ').map((t) => t.id)).toEqual(['web-1']);
    expect(historyWords(' ΣΟΦΊΑ  Quokka ')).toEqual(['σοφία', 'quokka']);
  });

  it('finds a topic older than the fifty shown', () => {
    closeMany(60, (n) => (n === 1 ? 'The oldest, about the platypus.' : `Body ${n}.`));
    expect(topics().map((t) => t.id)).not.toContain('web-1');
    expect(topics(ruledFile(), 'platypus').map((t) => [t.id, t.inTitle])).toEqual([['web-1', false]]);
  });

  it('says whether the title or the id holds every word, only for a search', () => {
    closeWith(0, 'web-1', { title: 'The quokka question' });
    closeWith(10, 'web-2', { body: 'A quokka in the body.' });
    expect(topics(ruledFile(), 'quokka').map((t) => [t.id, t.inTitle])).toEqual([['web-2', false], ['web-1', true]]);
    expect(topics(ruledFile(), 'quokka web-2').map((t) => [t.id, t.inTitle])).toEqual([['web-2', false]]);
    expect(topics(ruledFile(), 'quokka web-1').map((t) => [t.id, t.inTitle])).toEqual([['web-1', true]]);
    expect(topics().every((t) => !('inTitle' in t))).toBe(true);
    expect(topics(ruledFile(), '   ').every((t) => !('inTitle' in t))).toBe(true);
  });

  it('takes a search of 200 characters and throws on 201: refusing one is the route\'s', () => {
    expect(readHistory(db, SHOP, ruledFile(), 'a'.repeat(DECISIONS_HISTORY_QUERY_MAX))).toEqual({ topics: [], more: false });
    expect(() => readHistory(db, SHOP, ruledFile(), 'a'.repeat(DECISIONS_HISTORY_QUERY_MAX + 1))).toThrow(/at most 200/);
  });
});

describe('Spec 2338 — a topic opened', () => {
  const LINE = '- **web-1** · About web-1 → `yes`';
  const DONE = `${LINE} → DONE 15:00 UTC: it is live`;

  function card(key: string, file = ruledFile()): DecisionHistoryCard {
    const found = readHistoryCard(db, SHOP, file, key);
    if (found === null) throw new Error(`no card for ${key}`);
    return found;
  }

  it('an item: its last text as the open item it was, its stamp read in the file\'s zone, its questions and answers, the ruling that stood and its line', () => {
    const body = 'Which **one**?\n\n![plan](plan.png)\n\n- **You asked (2026-12-01 09:00):** In the file?\n- **Main\'s answer (2026-12-01 09:05):** Yes.';
    const heading = (title: string) => `### web-1 · 2026-12-01 10:00 · ${title}\n\n**Kind:** task\n\n${body}\n\n**Your word:** \`yes\` / \`no\``;
    record(0, [`${heading('First title')}\n`]);
    record(1, [`${heading('Ship it?')}\n`]);
    recordQuestion(db, { workspacePath: SHOP, itemId: 'web-1', to: 'main', text: 'And on Tower?', requestId: 'ask-1' }, () => {}, at(2));
    recordAnswer(db, { workspacePath: SHOP, itemId: 'web-1', number: 1, from: 'main', text: 'Recorded.' }, at(3));
    record(4, [`${heading('Ship it?')}\nno`]);
    record(5, [`${heading('Ship it?')}\nyes\n\nbut slowly`], [], { tabRuling: 'web-1' });
    record(6, [], [LINE]);
    const key = keyOf(topics(), 'web-1');

    const opened = card(key, ruledFile([DONE], '_Zone: Europe/Berlin_'));
    if (opened.type !== 'item') throw new Error('not an item');
    expect(opened).toMatchObject({
      type: 'item',
      key,
      outcome: 'ruled',
      ruling: { word: 'yes', text: 'yes\n\nbut slowly', at: iso(5), route: 'tab' },
      closingLine: DONE,
      leftAt: iso(6),
    });
    expect(opened.item).toMatchObject({
      id: 'web-1',
      question: 'Ship it?',
      stamp: { raw: '2026-12-01 10:00', instant: '2026-12-01T09:00:00.000Z' },
      kind: 'task',
      options: [{ word: 'yes', recommended: true }, { word: 'no', recommended: false }],
      currentRuling: '',
      writable: false,
      questionTo: null,
    });
    expect(opened.item.bodyMarkdown).toBe('Which **one**?\n\n![plan](plan.png)');
    expect(opened.item.qa.map((e) => [e.kind, e.markdown, 'number' in e ? e.number : undefined])).toEqual([
      ['asked', 'In the file?', undefined],
      ['answer', 'Yes.', undefined],
      ['asked', 'And on Tower?', 1],
      ['answer', 'Recorded.', 1],
    ]);
  });

  it('an item with no zone line keeps its stamp as written; its line the stored one once the file lost it', () => {
    record(0, [item('web-1', '', 'Body.', '2026-12-01 10:00 · Ship it?')]);
    record(1, [], [LINE]);
    record(2, [], []);
    const opened = card(keyOf(topics(), 'web-1'));
    if (opened.type !== 'item') throw new Error('not an item');
    expect(opened.item.stamp).toEqual({ raw: '2026-12-01 10:00', instant: null });
    expect(opened.closingLine).toBe(LINE);
    expect(opened.outcome).toBe('closed');
    expect(opened.ruling).toBeNull();
  });

  it('a closed item: no ruling; a line the log never saw is given to it in memory', () => {
    record(0, [item('web-1')]);
    record(1, []);
    const opened = card(keyOf(topics(), 'web-1'), ruledFile([LINE]));
    expect(opened).toMatchObject({ type: 'item', outcome: 'closed', ruling: null, closingLine: LINE, leftAt: iso(1) });
  });

  it('the card\'s line is the one the list holds for it, of two entries of one id', () => {
    const second = '- **web-1** · Another matter → `no`';
    record(0, [item('web-1', '', 'One.')]);
    record(1, [], [LINE]);
    record(2, [item('web-1', '', 'Two.')], [LINE]);
    record(3, [], [second, LINE]);
    const [newer, older] = topics(ruledFile([second, DONE]));
    expect([newer.id, older.id]).toEqual(['web-1', 'web-1']);
    expect([card(newer.key, ruledFile([second, DONE])), card(older.key, ruledFile([second, DONE]))].map((c) => c.type === 'item' && c.closingLine))
      .toEqual([second, DONE]);
  });

  it('a request: its whole thread, and Done', () => {
    request('request.0000000a', 0, 'Restart the backup');
    recordAnswer(db, { workspacePath: SHOP, itemId: 'request.0000000a', number: 1, from: 'main', text: 'Restarted.' }, at(1));
    recordRequestTracked(db, { workspacePath: SHOP, id: 'request.0000000a' }, () => {}, at(2));
    recordRequestDone(db, SHOP, 'request.0000000a', at(3));
    const opened = card('request:request.0000000a');
    expect(opened).toMatchObject({ type: 'request', key: 'request:request.0000000a', doneAt: iso(3) });
    if (opened.type !== 'request') throw new Error('not a request');
    expect(opened.request.id).toBe('request.0000000a');
    expect(opened.request.qa.map((e) => [e.kind, e.markdown])).toEqual([['asked', 'Restart the backup'], ['answer', 'Restarted.']]);
    expect(opened.request.trackedAt).toBe(iso(2));
  });
});

describe('Spec 2338 — a History read writes nothing', () => {
  const TABLES = ['attention_item', 'attention_item_text', 'attention_item_ruling', 'attention_thread', 'attention_request_done', 'attention_request_tracked', 'attention_removed_workspace'];
  const state = () => ({
    rows: TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()),
    changes: (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n,
  });

  it('leaves every table, and the connection\'s count of changes, as they were', () => {
    record(0, [item('web-1'), item('web-2')]);
    record(1, [item('web-1', 'yes'), item('web-2')]);
    record(2, []);
    request('request.0000000a', 3, 'A request');
    recordRequestDone(db, SHOP, 'request.0000000a', at(4));
    const file = ruledFile(['- **web-2** · closed → CLEARED', '- **old-1** · old']);
    const before = state();
    readHistory(db, SHOP, file);
    readHistory(db, SHOP, file, 'web');
    for (const t of topics(file)) readHistoryCard(db, SHOP, file, t.key);
    expect(state()).toEqual(before);
  });
});
