/**
 * Spec 2303: the kept log of Attention items, brought up to date with a workspace's open list as just
 * read. Real files' text through the real extraction, on a temporary database with the real schema.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { recordList, textDigest } from '../db/attention-log.js';
import { loggedList, NO_FILE_LIST } from '../servers/decisions/logged-list.js';
import type { DbAttentionItem, DbAttentionItemRuling, DbAttentionItemText } from '../db/types.js';

const WS = '/w/shop';

let db: Database.Database;
let clock: number;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  clock = 0;
});

afterEach(() => db.close());

const item = (id: string, body = 'Body.', ruling = '') => `### ${id} · About ${id}\n\n${body}\n\n**Your word:** \`yes\` / \`no\`${ruling ? `\n${ruling}` : ''}\n`;

/** The text an item is kept as: everything but what is under its word line. */
const kept = (id: string, body = 'Body.') => item(id, body).trimEnd();

/** Record a file holding `items`, with `ruled` under `## Ruled`, a second after the last; its time. */
function record(items: string[], ruled: string[] = [], options: { ws?: string; tabRuling?: string } = {}): number {
  clock += 1000;
  const text = `## Open\n\n${items.join('\n')}\n## Ruled\n\n${ruled.join('\n')}\n`;
  recordList(db, options.ws ?? WS, loggedList(text), { now: clock, tabRuling: options.tabRuling });
  return clock;
}

interface Logged {
  id: string;
  first: number;
  left: number | null;
  closing: string | null;
  texts: Array<[at: number, text: string]>;
  rulings: Array<[at: number, route: string, word: string | null, text: string, lifted: number | null]>;
}

/** Everything the log holds for a workspace, entry by entry, oldest first. */
function log(ws = WS): Logged[] {
  const entries = db.prepare('SELECT * FROM attention_item WHERE workspace_path = ? ORDER BY id').all(ws) as DbAttentionItem[];
  return entries.map((entry) => ({
    id: entry.item_id,
    first: entry.first_seen_at,
    left: entry.left_at,
    closing: entry.closing_line,
    texts: (db.prepare('SELECT * FROM attention_item_text WHERE item = ? ORDER BY id').all(entry.id) as DbAttentionItemText[])
      .map((t) => [t.at, t.text]),
    rulings: (db.prepare('SELECT * FROM attention_item_ruling WHERE item = ? ORDER BY id').all(entry.id) as DbAttentionItemRuling[])
      .map((r) => [r.at, r.route, r.word, r.text, r.lifted_at]),
  }));
}

/** Every row of the log's tables: what "nothing changed" is checked against. */
const everything = () => ['attention_item', 'attention_item_text', 'attention_item_ruling']
  .map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());

describe('Spec 2303 — an item\'s texts', () => {
  it('keeps a new item, with its kind, title and digest', () => {
    const at = record([item('web-1')]);
    expect(log()).toEqual([{ id: 'web-1', first: at, left: null, closing: null, texts: [[at, kept('web-1')]], rulings: [] }]);
    expect(db.prepare('SELECT digest, kind, title FROM attention_item_text').all()).toEqual([
      { digest: textDigest(kept('web-1')), kind: 'decision', title: 'About web-1' },
    ]);
  });

  it('changes nothing for a list it already holds', () => {
    const items = [item('web-1', 'Body.', 'yes'), item('web-2')];
    const ruled = ['- **web-0** · before → `yes`'];
    record(items, ruled);
    const before = everything();
    record(items, ruled);
    expect(everything()).toEqual(before);
  });

  it('adds each edit, an edit back to an earlier text included', () => {
    const a = record([item('web-1', 'One.')]);
    const b = record([item('web-1', 'Two.')]);
    const c = record([item('web-1', 'One.')]);
    expect(log()[0].texts).toEqual([[a, kept('web-1', 'One.')], [b, kept('web-1', 'Two.')], [c, kept('web-1', 'One.')]]);
    expect(log()).toHaveLength(1);
  });

  it('does not take a ruling, or the space between items, for an edit', () => {
    record([item('web-1'), item('web-2')]);
    record([item('web-1', 'Body.', 'yes'), '\n\n', item('web-2')]);
    expect(log().map((e) => e.texts.length)).toEqual([1, 1]);
  });

  it('stores a text character for character', () => {
    const text = '## Open\r\n\r\n### web-1 · « ünïcode »\r\n\r\n🧭 عربي\ttab  \r\n\r\n**Your word:** `yes`\r\n';
    recordList(db, WS, loggedList(text), { now: 1 });
    expect(log()[0].texts[0][1]).toBe('### web-1 · « ünïcode »\r\n\r\n🧭 عربي\ttab  \r\n\r\n**Your word:** `yes`');
  });

  it('keeps one id in two workspaces apart', () => {
    record([item('web-1', 'Here.')]);
    record([item('web-1', 'There.')], [], { ws: '/w/other' });
    record([], []);
    expect(log()[0].left).not.toBeNull();
    expect(log('/w/other')[0]).toMatchObject({ left: null, texts: [[2000, kept('web-1', 'There.')]] });
  });
});

describe('Spec 2303 — leaving the open list, and coming back', () => {
  it('marks when an item left, and keeps what it was', () => {
    const first = record([item('web-1'), item('web-2')]);
    const left = record([item('web-2')]);
    expect(log()).toMatchObject([
      { id: 'web-1', first, left, texts: [[first, kept('web-1')]] },
      { id: 'web-2', left: null },
    ]);
  });

  it('opens the same entry again when the id comes back with its last text', () => {
    const first = record([item('web-1')], []);
    record([], ['- **web-1** · → `yes`']);
    record([item('web-1')]);
    expect(log()).toEqual([{ id: 'web-1', first, left: null, closing: null, texts: [[first, kept('web-1')]], rulings: [] }]);
  });

  it('makes a new entry when the id comes back with another text, and leaves the earlier one as it was', () => {
    record([item('web-1', 'One.', 'yes')]);
    record([], ['- **web-1** · → `yes`']);
    const before = log()[0];
    const again = record([item('web-1', 'Another matter.')], ['- **web-1** · → `yes`']);
    expect(log()).toHaveLength(2);
    expect(log()[0]).toEqual(before);
    expect(log()[1]).toEqual({ id: 'web-1', first: again, left: null, closing: null, texts: [[again, kept('web-1', 'Another matter.')]], rulings: [] });
  });

  it('a file that is not there closes everything, and its return opens it again', () => {
    const items = [item('web-1', 'Body.', 'yes'), item('web-2')];
    record(items);
    const before = log();
    recordList(db, WS, NO_FILE_LIST, { now: (clock += 1000) });
    expect(log().map((e) => e.left)).toEqual([clock, clock]);
    record(items);
    expect(log()).toEqual(before);
  });
});

describe('Spec 2303 — two items with one id', () => {
  it('keeps an entry for each, matched by text whatever their order', () => {
    record([item('web-1', 'One.'), item('web-1', 'Two.')]);
    const before = everything();
    record([item('web-1', 'Two.'), item('web-1', 'One.')]);
    expect(everything()).toEqual(before);
  });

  it('keeps each one\'s own entry when one is given another id', () => {
    record([item('web-1', 'One.'), item('web-1', 'Two.')]);
    const left = record([item('web-1', 'Two.'), item('web-9', 'One.')]);
    expect(log().map((e) => [e.id, e.left, e.texts.length])).toEqual([['web-1', left, 1], ['web-1', null, 1], ['web-9', null, 1]]);
    expect(log()[1].texts[0][1]).toBe(kept('web-1', 'Two.'));
  });

  it('takes an edit of one for an edit, not for a new item', () => {
    record([item('web-1', 'One.'), item('web-1', 'Two.')]);
    record([item('web-1', 'One, edited.'), item('web-1', 'Two.')]);
    expect(log().map((e) => e.texts.map(([, text]) => text))).toEqual([
      [kept('web-1', 'One.'), kept('web-1', 'One, edited.')],
      [kept('web-1', 'Two.')],
    ]);
  });
});

describe('Spec 2303 — rulings', () => {
  it('keeps one found in the file as route file, and one the page wrote as route tab', () => {
    record([item('web-1'), item('web-2')]);
    const at = record([item('web-1', 'Body.', 'yes\n\nbut slowly'), item('web-2', 'Body.', 'no')], [], { tabRuling: 'web-1' });
    expect(log().map((e) => e.rulings)).toEqual([
      [[at, 'tab', 'yes', 'yes\n\nbut slowly', null]],
      [[at, 'file', 'no', 'no', null]],
    ]);
  });

  it('keeps an item ruled on the page before anything had read it', () => {
    const at = record([item('web-1', 'Body.', 'yes')], [], { tabRuling: 'web-1' });
    expect(log()).toEqual([{ id: 'web-1', first: at, left: null, closing: null, texts: [[at, kept('web-1')]], rulings: [[at, 'tab', 'yes', 'yes', null]] }]);
  });

  it('marks one taken out, and keeps the same word given again as another', () => {
    const a = record([item('web-1', 'Body.', 'yes')]);
    const b = record([item('web-1')]);
    const c = record([item('web-1', 'Body.', 'yes')]);
    expect(log()[0].rulings).toEqual([[a, 'file', 'yes', 'yes', b], [c, 'file', 'yes', 'yes', null]]);
  });

  it('a ruling that grows is a second ruling, and the first is taken out', () => {
    const a = record([item('web-1', 'Body.', 'What does it cost?')]);
    const b = record([item('web-1', 'Body.', 'What does it cost?\nMore.')]);
    expect(log()[0].rulings).toEqual([
      [a, 'file', null, 'What does it cost?', b],
      [b, 'file', null, 'What does it cost?\nMore.', null],
    ]);
  });

  it('leaves the last ruling standing when the item leaves the list', () => {
    const at = record([item('web-1', 'Body.', 'yes')]);
    record([], ['- **web-1** · → `yes`']);
    expect(log()[0].rulings).toEqual([[at, 'file', 'yes', 'yes', null]]);
  });
});

describe('Spec 2303 — the closing line', () => {
  const LINE = '- **web-1** · 14:10 UTC · About web-1 → `yes`';
  const DONE = `${LINE} → DONE 15:00 UTC: it is live`;

  it('is taken when the item leaves, and follows what the hub adds', () => {
    record([item('web-1')]);
    record([], [LINE]);
    expect(log()[0].closing).toBe(LINE);
    record([], [DONE]);
    expect(log()[0].closing).toBe(DONE);
  });

  it('is taken when it comes in a later save than the removal', () => {
    record([item('web-1')]);
    record([]);
    expect(log()[0].closing).toBeNull();
    record([], [LINE]);
    expect(log()[0].closing).toBe(LINE);
  });

  it('stays once the file no longer has it', () => {
    record([item('web-1')]);
    record([], [DONE]);
    record([], ['- **web-9** · another → `no`']);
    record([]);
    expect(log()[0].closing).toBe(DONE);
  });

  it('is not given to an item still open', () => {
    record([item('web-1')], [LINE]);
    expect(log()[0].closing).toBeNull();
  });

  it('goes to each entry of an id once, the newest line to the newest entry', () => {
    const second = '- **web-1** · 16:00 UTC · Another matter → `no`';
    record([item('web-1', 'One.')]);
    record([], [LINE]);
    record([item('web-1', 'Two.')], [LINE]);
    record([], [LINE]);
    // The second entry's own line has not come yet, and the first one's is not taken for it.
    expect(log().map((e) => e.closing)).toEqual([LINE, null]);
    record([], [second, DONE]);
    expect(log().map((e) => e.closing)).toEqual([DONE, second]);
  });

  it('an id that is a prefix of another takes only its own', () => {
    record([item('web-1'), item('web-10')]);
    record([], ['- **web-10** · ten → `no`', LINE]);
    expect(log().map((e) => [e.id, e.closing])).toEqual([['web-1', LINE], ['web-10', '- **web-10** · ten → `no`']]);
  });
});

describe('Spec 2303 — a write that fails', () => {
  it('leaves the log as it was', () => {
    record([item('web-1')]);
    const before = everything();
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON attention_item_ruling BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    expect(() => record([item('web-1', 'Edited.', 'yes'), item('web-2')])).toThrow('disk full');
    expect(everything()).toEqual(before);
    db.exec('DROP TRIGGER refuse');
    record([item('web-1', 'Edited.', 'yes'), item('web-2')]);
    expect(log().map((e) => [e.id, e.texts.length, e.rulings.length])).toEqual([['web-1', 2, 1], ['web-2', 1, 0]]);
  });
});
