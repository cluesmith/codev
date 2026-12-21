/**
 * Spec 2303: `GET /api/machine/attention-history`: the kept log read back. A temporary database with the
 * real schema, filled through the functions Tower fills it with, and the real route handler.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import type http from 'node:http';
import Database from 'better-sqlite3';
import type { AttentionHistoryEntry, AttentionHistoryResponse } from '@cluesmith/codev-types';
import { recordList } from '../db/attention-log.js';
import { recordAnswer, recordQuestion, recordRequest, recordRequestDone } from '../db/attention-thread.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbAttentionItem, DbAttentionItemRuling, DbAttentionItemText } from '../db/types.js';
import { TUNNEL_PROXY_HEADER } from '../lib/tunnel-client.js';
import { handleAttentionHistory, readAttentionHistory } from '../servers/attention-history.js';
import { loggedList } from '../servers/decisions/logged-list.js';

const SHOP = path.resolve('/w/shop');
const APP = path.resolve('/w/app');
const T0 = Date.UTC(2026, 11, 1);
const at = (minutes: number) => T0 + minutes * 60_000;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  register(SHOP);
  register(APP);
});

afterEach(() => db.close());

function register(workspacePath: string, addressName: string | null = null): void {
  db.prepare('INSERT INTO known_workspaces (workspace_path, name, address_name) VALUES (?, ?, ?)').run(workspacePath, path.basename(workspacePath), addressName);
}

const item = (id: string, under = '', body = 'Body.', title = `About ${id}`) => `### ${id} · ${title}\n\n${body}\n\n**Your word:** \`yes\` / \`no\`${under ? `\n${under}` : ''}\n`;

function record(ws: string, minutes: number, items: string[], ruled: string[] = [], tabRuling?: string): void {
  recordList(db, ws, loggedList(`## Open\n\n${items.join('\n')}\n## Ruled\n\n${ruled.join('\n')}\n`), { now: at(minutes), tabRuling });
}

function request(ws: string, id: string, minutes: number, text: string): void {
  recordRequest(db, { workspacePath: ws, to: 'main', text, requestId: `press-${id}` }, () => {}, { now: at(minutes), newId: () => id });
}

/** Keep a workspace's rows under a removed key, as `afx workspace remove` does. */
function remove(ws: string, uuid: string, name: string, minutes: number): void {
  db.prepare('INSERT INTO attention_removed_workspace (id, workspace_path, name, removed_at) VALUES (?, ?, ?, ?)').run(uuid, ws, name, at(minutes));
  for (const table of ['attention_item', 'attention_thread', 'attention_request_done']) {
    db.prepare(`UPDATE ${table} SET workspace_path = ? WHERE workspace_path = ?`).run(`removed:${uuid}`, ws);
  }
}

function entries(query: Parameters<typeof readAttentionHistory>[1] = {}): AttentionHistoryEntry[] {
  const answer = readAttentionHistory(db, query);
  if (!answer.ok) throw new Error(answer.message);
  return answer.entries;
}

const brief = (list: AttentionHistoryEntry[]) => list.map((e) => [e.workspace.name, e.id, e.outcome, e.word, e.at]);

describe('Spec 2303 — how an entry ended, and when', () => {
  it('a ruled item: the word, at the ruling', () => {
    record(SHOP, 0, [item('web-1')]);
    record(SHOP, 5, [item('web-1', 'yes\n\nbut slowly')], [], 'web-1');
    record(SHOP, 9, [], ['- **web-1** · → `yes`']);
    expect(entries()).toEqual([{
      type: 'item',
      id: 'web-1',
      title: 'About web-1',
      kind: 'decision',
      workspace: { path: SHOP, name: 'shop', removedAt: null },
      outcome: 'ruled',
      word: 'yes',
      at: iso(5),
      startedAt: iso(0),
      endedAt: iso(9),
      texts: [{ at: iso(0), text: item('web-1').trimEnd() }],
      rulings: [{ at: iso(5), route: 'tab', word: 'yes', text: 'yes\n\nbut slowly', liftedAt: null }],
      closingLine: '- **web-1** · → `yes`',
      qa: [],
      ice: [],
    }]);
  });

  it('with no word, the first line of the comment; of several rulings, the one that stood', () => {
    record(SHOP, 0, [item('web-1', 'What does it cost?\nAnd when?')]);
    record(SHOP, 1, [item('web-1')]);
    record(SHOP, 2, [item('web-1', 'Do the cheap one.\nNot the other.')]);
    record(SHOP, 3, []);
    expect(brief(entries())).toEqual([['shop', 'web-1', 'ruled', 'Do the cheap one.', iso(2)]]);
    expect(entries()[0].rulings.map((r) => [r.word, r.liftedAt])).toEqual([[null, iso(1)], [null, null]]);
  });

  it('an item that left with no ruling, or with one taken out: closed, when it left', () => {
    record(SHOP, 0, [item('web-1'), item('web-2', 'yes')]);
    record(SHOP, 1, [item('web-1'), item('web-2')]);
    record(SHOP, 2, []);
    expect(brief(entries())).toEqual([['shop', 'web-2', 'closed', null, iso(2)], ['shop', 'web-1', 'closed', null, iso(2)]]);
  });

  it('an ended request, with its thread; its title the first line of the owner\'s first words', () => {
    request(SHOP, 'request.0000000a', 0, '\n  Is a log kept?  \nOf everything?');
    recordAnswer(db, { workspacePath: SHOP, itemId: 'request.0000000a', number: 1, from: 'main', text: 'Not yet.' }, at(3));
    recordRequestDone(db, SHOP, 'request.0000000a', at(7));
    const [entry, ...rest] = entries();
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      type: 'request', id: 'request.0000000a', title: 'Is a log kept?', kind: null, outcome: 'ended', word: null,
      at: iso(7), startedAt: iso(0), endedAt: iso(7), texts: [], rulings: [], closingLine: null,
    });
    expect(entry.qa).toEqual([
      expect.objectContaining({ kind: 'asked', number: 1, to: 'main', markdown: '\n  Is a log kept?  \nOf everything?', answered: true }),
      expect.objectContaining({ kind: 'answer', number: 1, name: 'main', markdown: 'Not yet.' }),
    ]);
  });

  it('what was open in a removed workspace: at the removal; what was ruled there: its word', () => {
    record(SHOP, 0, [item('web-1'), item('web-2', 'no')]);
    request(SHOP, 'request.0000000b', 1, 'Please look');
    remove(SHOP, 'u1', 'shop', 30);
    expect(brief(entries())).toEqual([
      ['shop', 'web-1', 'workspace-removed', null, iso(30)],
      ['shop', 'request.0000000b', 'workspace-removed', null, iso(30)],
      ['shop', 'web-2', 'ruled', 'no', iso(0)],
    ]);
    expect(entries().map((e) => [e.endedAt, e.workspace.removedAt, e.workspace.path])).toEqual(Array(3).fill([iso(30), iso(30), SHOP]));
  });

  it('what is open is left out, with its word or without, unless it is asked for', () => {
    record(SHOP, 0, [item('web-1'), item('web-2', 'yes')]);
    request(SHOP, 'request.0000000c', 4, 'Please look');
    expect(entries()).toEqual([]);
    expect(entries({ open: true }).map((e) => [e.id, e.outcome, e.word, e.at, e.endedAt, e.rulings.length])).toEqual([
      ['request.0000000c', 'open', null, iso(4), null, 0],
      ['web-2', 'open', null, iso(0), null, 1],
      ['web-1', 'open', null, iso(0), null, 0],
    ]);
  });
});

describe('Spec 2303 — questions and answers', () => {
  const ask = (id: string, text: string) => recordQuestion(db, { workspacePath: SHOP, itemId: id, to: 'main', text, requestId: `press-${id}-${text}` }, () => {}, at(1));

  it('belong to the id, so each entry of one used twice shows them', () => {
    record(SHOP, 0, [item('web-1')]);
    ask('web-1', 'Why?');
    record(SHOP, 2, []);
    record(SHOP, 3, [item('web-1', '', 'Another matter.')]);
    record(SHOP, 4, []);
    expect(entries().map((e) => [e.texts[0].text.includes('Another'), e.qa.map((q) => q.markdown)])).toEqual([[true, ['Why?']], [false, ['Why?']]]);
  });

  it('an item the file gives a request\'s id shows none of that request', () => {
    request(SHOP, 'request.0000000d', 0, 'Mine');
    record(SHOP, 1, [item('request.0000000d')]);
    record(SHOP, 2, []);
    expect(entries({ open: true }).map((e) => [e.type, e.qa.length])).toEqual([['item', 0], ['request', 1]]);
  });
});

describe('Spec 2303 — order, and how much', () => {
  beforeEach(() => {
    // Equal times on purpose: three items leave at once, and a request ends with them.
    record(SHOP, 0, [item('web-1'), item('web-2')]);
    record(APP, 0, [item('ops-1')]);
    request(APP, 'request.0000000e', 0, 'Please look');
    record(SHOP, 10, []);
    record(APP, 10, []);
    recordRequestDone(db, APP, 'request.0000000e', at(10));
    record(APP, 11, [item('ops-2')]);
    record(APP, 20, []);
  });

  it('is newest first; at one time items before requests, then the later first', () => {
    expect(entries().map((e) => e.id)).toEqual(['ops-2', 'ops-1', 'web-2', 'web-1', 'request.0000000e']);
  });

  it('limit takes the newest, and more says there are others', () => {
    const answer = (limit: number) => readAttentionHistory(db, { limit }) as Extract<AttentionHistoryResponse, { ok: true }>;
    expect([answer(2).entries.map((e) => e.id), answer(2).more]).toEqual([['ops-2', 'ops-1'], true]);
    expect([answer(5).entries.length, answer(5).more]).toEqual([5, false]);
  });

  it('since takes what is at that very time, and not what is a moment before', () => {
    expect(entries({ since: iso(10) }).map((e) => e.id)).toEqual(['ops-2', 'ops-1', 'web-2', 'web-1', 'request.0000000e']);
    expect(entries({ since: new Date(at(10) + 1).toISOString() }).map((e) => e.id)).toEqual(['ops-2']);
    expect(entries({ since: '2026-12-01T02:20:00+02:00' }).map((e) => e.id)).toEqual(['ops-2']);
  });

  it('id takes that id alone', () => {
    expect(entries({ id: 'web-2' }).map((e) => e.id)).toEqual(['web-2']);
    expect(entries({ id: 'request.0000000e' }).map((e) => e.id)).toEqual(['request.0000000e']);
    expect(entries({ id: 'nothing' })).toEqual([]);
  });
});

describe('Spec 2303 — which workspace', () => {
  const ids = (workspace: string) => entries({ workspace }).map((e) => e.id);
  const refused = (workspace: string) => {
    const answer = readAttentionHistory(db, { workspace });
    return answer.ok ? null : [answer.code, answer.message];
  };
  const close = (ws: string, id: string) => {
    record(ws, 0, [item(id)]);
    record(ws, 1, []);
  };

  it('by its directory\'s name in any case, its path, or the name it was given', () => {
    close(SHOP, 'web-1');
    close(APP, 'ops-1');
    expect([ids('shop'), ids('SHOP'), ids(SHOP), ids('app')]).toEqual([['web-1'], ['web-1'], ['web-1'], ['ops-1']]);
    db.prepare("UPDATE known_workspaces SET address_name = 'storefront' WHERE workspace_path = ?").run(SHOP);
    expect(ids('storefront')).toEqual(['web-1']);
    expect(entries({ workspace: 'storefront' })[0].workspace.name).toBe('storefront');
    expect(refused('shop')).toEqual(['workspace-unknown', expect.stringContaining("addressed as 'storefront'")]);
  });

  it('one that is known but has nothing logged lists nothing', () => {
    expect(ids('app')).toEqual([]);
    expect(ids(APP)).toEqual([]);
  });

  it('one with a log but no row any more is still found', () => {
    close(SHOP, 'web-1');
    db.prepare('DELETE FROM known_workspaces WHERE workspace_path = ?').run(SHOP);
    expect([ids('shop'), ids(SHOP)]).toEqual([['web-1'], ['web-1']]);
  });

  it('an unknown name or path is refused', () => {
    expect(refused('nowhere')).toEqual(['workspace-unknown', expect.stringContaining("'nowhere' not found")]);
    expect(refused(path.resolve('/w/nowhere'))).toEqual(['workspace-unknown', expect.stringContaining('nowhere')]);
  });

  it('a name two present workspaces share is refused, naming both paths', () => {
    const other = path.resolve('/elsewhere/shop');
    register(other);
    expect(refused('shop')).toEqual(['workspace-ambiguous', expect.stringMatching(/w.shop.*elsewhere.shop/)]);
    expect(ids(SHOP)).toEqual([]);
  });

  it('a removed one by the name or path it had, together with a present one that has it now', () => {
    close(SHOP, 'old-1');
    remove(SHOP, 'u1', 'shop', 5);
    close(SHOP, 'old-2');
    remove(SHOP, 'u2', 'Shop', 6);
    expect(ids('shop')).toEqual(['old-2', 'old-1']);
    close(SHOP, 'new-1');
    expect(entries({ workspace: 'shop' }).map((e) => [e.id, e.workspace.removedAt])).toEqual([['new-1', null], ['old-2', iso(6)], ['old-1', iso(5)]]);
    expect(ids(SHOP)).toEqual(['new-1', 'old-2', 'old-1']);
    db.prepare('DELETE FROM known_workspaces WHERE workspace_path = ?').run(SHOP);
    db.prepare('DELETE FROM attention_item_text WHERE item IN (SELECT id FROM attention_item WHERE workspace_path = ?)').run(SHOP);
    db.prepare('DELETE FROM attention_item WHERE workspace_path = ?').run(SHOP);
    expect(ids('shop')).toEqual(['old-2', 'old-1']);
  });
});

describe('Spec 2303 — the whole log equals the database, row by row', () => {
  it('every text, ruling, time and line as stored', () => {
    const crlf = '### web-1 · « ünïcode »\r\n\r\n🧭 عربي \u009b31m \u0000 tab\t  \r\n\r\n**Your word:** `yes`\r\n';
    recordList(db, SHOP, loggedList(`## Open\r\n\r\n${crlf}`), { now: at(0) });
    recordList(db, SHOP, loggedList(`## Open\r\n\r\n${crlf}yes\r\n\r\nça va 🙂\r\n`), { now: at(1) });
    record(SHOP, 2, [item('web-1', '', 'Edited.')]);
    record(SHOP, 3, [], ['- **web-1** · → `yes`', '  and more']);
    record(APP, 4, [item('ops-1', 'no')]);
    const all = entries({ open: true });
    const rows = db.prepare('SELECT * FROM attention_item ORDER BY id').all() as DbAttentionItem[];
    expect(all).toHaveLength(rows.length);
    for (const row of rows) {
      const entry = all.find((e) => e.id === row.item_id)!;
      expect(entry.workspace.path).toBe(row.workspace_path);
      expect([entry.startedAt, entry.endedAt, entry.closingLine]).toEqual([
        new Date(row.first_seen_at).toISOString(), row.left_at === null ? null : new Date(row.left_at).toISOString(), row.closing_line,
      ]);
      const texts = db.prepare('SELECT * FROM attention_item_text WHERE item = ? ORDER BY id').all(row.id) as DbAttentionItemText[];
      expect(entry.texts).toEqual(texts.map((t) => ({ at: new Date(t.at).toISOString(), text: t.text })));
      const rulings = db.prepare('SELECT * FROM attention_item_ruling WHERE item = ? ORDER BY id').all(row.id) as DbAttentionItemRuling[];
      expect(entry.rulings).toEqual(rulings.map((r) => ({
        at: new Date(r.at).toISOString(), route: r.route, word: r.word, text: r.text, liftedAt: r.lifted_at === null ? null : new Date(r.lifted_at).toISOString(),
      })));
    }
    expect(all.find((e) => e.id === 'web-1')!.texts[0].text).toBe(crlf.trimEnd());
  });
});

describe('Spec 2303 — the route', () => {
  function call(search: string, headers: http.IncomingHttpHeaders = {}) {
    let status = 0;
    let body = '';
    const res = { writeHead: (code: number) => { status = code; }, end: (data: string) => { body = data; } } as unknown as http.ServerResponse;
    handleAttentionHistory({ headers }, res, new URL(`http://localhost/api/machine/attention-history${search}`), () => db);
    return { status, body: JSON.parse(body) };
  }

  it('answers the entries, an empty log included', () => {
    expect(call('')).toEqual({ status: 200, body: { ok: true, entries: [], more: false } });
    record(SHOP, 0, [item('web-1')]);
    expect(call(`?open=1&limit=1&id=web-1&workspace=shop&since=${encodeURIComponent(iso(0))}`).body.entries).toHaveLength(1);
  });

  it.each([
    ['?limit=0', '"limit"'],
    ['?limit=1001', '"limit"'],
    ['?limit=1.5', '"limit"'],
    ['?limit=', '"limit"'],
    ['?since=2026-12-01', '"since"'],
    ['?since=2026-12-01T09:00:00', '"since"'],
    ['?since=2026-02-30T09:00:00Z', '"since"'],
    ['?since=yesterday', '"since"'],
    ['?open=true', '"open"'],
    ['?workspace=', '"workspace"'],
    ['?id=a&id=b', '"id"'],
    ['?page=2', '"page"'],
  ])('refuses %s', (search, named) => {
    expect(call(search)).toEqual({ status: 400, body: { ok: false, code: 'invalid-request', message: expect.stringContaining(named) } });
  });

  it('answers 404 and 409 for a workspace it cannot settle', () => {
    expect(call('?workspace=nowhere')).toMatchObject({ status: 404, body: { ok: false, code: 'workspace-unknown' } });
    register(path.resolve('/elsewhere/shop'));
    expect(call('?workspace=shop')).toMatchObject({ status: 409, body: { ok: false, code: 'workspace-ambiguous' } });
  });

  it('is refused through Codev Cloud\'s tunnel before anything is read', () => {
    const res = { status: 0, body: '' };
    handleAttentionHistory(
      { headers: { [TUNNEL_PROXY_HEADER]: '1' } },
      { writeHead: (code: number) => { res.status = code; }, end: (data: string) => { res.body = data; } } as unknown as http.ServerResponse,
      new URL('http://localhost/api/machine/attention-history'),
      () => { throw new Error('the database was asked'); },
    );
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toMatchObject({ error: 'NOT_OVER_TUNNEL' });
  });
});
