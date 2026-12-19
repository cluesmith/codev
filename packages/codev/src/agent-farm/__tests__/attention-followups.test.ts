import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  activeFollowups,
  activeFollowupSummaries,
  addFollowupNews,
  dueFollowups,
  endFollowup,
  followupRow,
  importFollowups,
  noticeFollowupDue,
  openFollowup,
  readFollowup,
  replyToFollowup,
  type DbFollowup,
  type FollowupAddress,
} from '../db/attention-followups.js';
import { keepForRemovedWorkspace, removedWorkspaceKey } from '../db/attention-log.js';
import { openRequestCounts, recordRequest } from '../db/attention-thread.js';
import { enqueue } from '../db/mailbox.js';
import { GLOBAL_CURRENT_VERSION, runGlobalMigrations } from '../db/migrations.js';
import { ATTENTION_FOLLOWUP_SCHEMA, GLOBAL_SCHEMA } from '../db/schema.js';
import { readAttentionRows } from '../lib/workspace-export/attention.js';
import { checkAttention } from '../lib/workspace-import/validate-attention.js';
import { readAttentionHistory } from '../servers/attention-history.js';

const workspacePath = resolve('followup-test-workspace');
const nextWorkspace = resolve('next-followup-test-workspace');
const initial = { workspacePath, architect: 'review', title: 'Check the migration', owes: 'Report status to the owner', dueAt: null };
const eligible = (): boolean => true;
const opened = 100;
const due = 200;
const connections: Database.Database[] = [];
const scratchDirs: string[] = [];

function connect(path = ':memory:', schema?: string): Database.Database {
  const db = new Database(path);
  connections.push(db);
  if (schema !== undefined) db.exec(schema);
  return db;
}

function database(): Database.Database {
  return connect(':memory:', GLOBAL_SCHEMA);
}

function open(db: Database.Database, withFields: { dueAt?: number; firstText?: string; architect?: string } = {}): FollowupAddress {
  return { workspacePath, itemId: openFollowup(db, { ...initial, ...withFields }, { now: opened }) };
}

function note(db: Database.Database, line: string, now: number): (row: DbFollowup) => void {
  return (row) => {
    const body = `${line} ${row.item_id}`;
    enqueue(db, { workspacePath: row.workspace_path, toAgent: `architect:${row.architect}`, body, formattedMessage: body }, now);
  };
}

const mail = (db: Database.Database): unknown[] => db.prepare('SELECT to_agent, body FROM mailbox ORDER BY rowid').all();

afterEach(() => {
  for (const db of connections.splice(0)) if (db.open) db.close();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('architect follow-up storage', () => {
  it('adds only the follow-up schema to v36 and leaves existing request rows and counts alone', () => {
    const db = connect(':memory:', GLOBAL_SCHEMA.replace(ATTENTION_FOLLOWUP_SCHEMA, ''));
    for (let v = 1; v <= 36; v++) db.prepare('INSERT INTO _migrations (version) VALUES (?)').run(v);
    recordRequest(db, { workspacePath, to: 'main', text: 'A genuine request', requestId: 'press' }, () => undefined);
    const count = openRequestCounts(db, workspacePath);
    const requests = db.prepare('SELECT * FROM attention_thread').all();
    runGlobalMigrations(db, { log: () => undefined });
    expect(GLOBAL_CURRENT_VERSION).toBe(38);
    expect(db.prepare('SELECT max(version) AS v FROM _migrations').get()).toEqual({ v: 38 });
    const schemaOf = (target: Database.Database): unknown[] => target.prepare(
      "SELECT name, sql FROM sqlite_master WHERE tbl_name IN ('attention_followup', 'attention_followup_post') ORDER BY name",
    ).all();
    expect(schemaOf(db)).toEqual(schemaOf(database()));
    open(db, { firstText: 'I will check after the release.' });
    expect(openRequestCounts(db, workspacePath)).toEqual(count);
    expect(db.prepare('SELECT * FROM attention_thread').all()).toEqual(requests);
  });

  it('keeps distinct news even when identical, and allocates a different id on collision', () => {
    const db = database();
    const id = openFollowup(db, initial, { now: opened, draw: () => 'abcd1234' });
    expect(id).toBe('followup.abcd1234');
    const draws = ['abcd1234', '1234abcd'];
    const second = openFollowup(db, { ...initial, firstText: 'First report' }, { now: opened, draw: () => draws.shift()! });
    expect(second).toBe('followup.1234abcd');
    const address = { workspacePath, itemId: second };
    expect(addFollowupNews(db, address, 'review', 'Still pending', 130)).toBe('recorded');
    expect(addFollowupNews(db, address, 'review', 'Still pending', 140)).toBe('recorded');
    expect(addFollowupNews(db, address, 'main', 'Not my promise')).toBe('not-opener');
    expect(addFollowupNews(db, { ...address, workspacePath: nextWorkspace }, 'review', 'Wrong workspace')).toBe('unknown');
    const threads = activeFollowups(db, workspacePath);
    expect(threads.map(({ posts }) => posts.map(({ markdown }) => markdown))).toEqual([[], ['First report', 'Still pending', 'Still pending']]);
    expect(activeFollowupSummaries(db, workspacePath)).toEqual([
      { id, architect: 'review', title: initial.title, owes: initial.owes, openedAt: new Date(opened).toISOString(), dueAt: null, latestNewsAt: null },
      expect.objectContaining({ id: second, latestNewsAt: new Date(140).toISOString() }),
    ]);
  });

  it('does not deduplicate news as questions, but records an owner press and inbox entry only once', () => {
    const db = database();
    const address = open(db);
    const reply = { pressId: 'the-press', text: 'Please share what you saw.' };
    expect(replyToFollowup(db, address, reply, () => false, note(db, 'REPLY', 120), 120)).toBe('no-recipient');
    expect(replyToFollowup(db, address, reply, eligible, note(db, 'REPLY', 130), 130)).toBe('recorded');
    expect(replyToFollowup(db, address, reply, eligible, note(db, 'REPLY', 140), 140)).toBe('already');
    expect(replyToFollowup(db, address, { ...reply, text: 'different' }, eligible, note(db, 'REPLY', 150), 150)).toBe('press-reused');
    expect(readFollowup(db, address)).toMatchObject({ latestNewsAt: null, posts: [{ kind: 'reply', markdown: reply.text }] });
    expect(mail(db)).toEqual([{ to_agent: 'architect:review', body: `REPLY ${address.itemId}` }]);
  });

  it('ends from either side; only owner Done notifies and all ended posts remain in history', () => {
    const db = database();
    const a = open(db, { firstText: 'A first report' });
    const b = open(db, { firstText: 'Another first report' });
    expect(endFollowup(db, a, { architect: 'main' }, 125)).toBe('not-opener');
    expect(endFollowup(db, a, { architect: 'review' }, 130)).toBe('recorded');
    expect(endFollowup(db, b, { owner: note(db, 'DONE', 140) }, 140)).toBe('recorded');
    expect(endFollowup(db, b, { owner: note(db, 'DONE', 150) }, 150)).toBe('already');
    expect(addFollowupNews(db, a, 'review', 'Too late', 160)).toBe('ended');
    expect(replyToFollowup(db, b, { pressId: 'later', text: 'Too late' }, eligible, note(db, 'REPLY', 170), 170)).toBe('ended');
    expect(activeFollowups(db, workspacePath)).toEqual([]);
    expect(mail(db)).toEqual([{ to_agent: 'architect:review', body: `DONE ${b.itemId}` }]);
    expect(readAttentionHistory(db, {})).toMatchObject({
      ok: true,
      entries: [
        { type: 'followup', id: b.itemId, outcome: 'ended', kind: null, qa: [], followup: { posts: [{ markdown: 'Another first report' }] } },
        { type: 'followup', id: a.itemId, outcome: 'ended', kind: null, qa: [], followup: { posts: [{ markdown: 'A first report' }] } },
      ],
    });
  });

  it('notices due exactly once across database reopen, and never for undated, ended or removed follow-ups', () => {
    const dir = mkdtempSync(join(tmpdir(), 'followup-reopen-'));
    scratchDirs.push(dir);
    const path = join(dir, 'global.db');
    let db = connect(path, GLOBAL_SCHEMA);
    const active = open(db, { dueAt: due });
    const ended = open(db, { dueAt: due });
    open(db);
    expect(dueFollowups(db, due - 1)).toEqual([]);
    expect(endFollowup(db, ended, { architect: 'review' }, due - 1)).toBe('recorded');
    db.close();

    db = connect(path);
    expect(dueFollowups(db, due)).toEqual([active]);
    expect(noticeFollowupDue(db, active, due, () => false, note(db, 'DUE', due))).toBe(false);
    expect(() => noticeFollowupDue(db, active, due, eligible, (row) => {
      note(db, 'DUE', due)(row);
      throw new Error('Save failed');
    })).toThrow('Save failed');
    expect(dueFollowups(db, due)).toEqual([active]);
    expect(mail(db)).toEqual([]);
    expect(noticeFollowupDue(db, active, due + 1, eligible, note(db, 'DUE', due + 1))).toBe(true);
    db.close();

    db = connect(path);
    expect(dueFollowups(db, due + 2)).toEqual([]);
    expect(noticeFollowupDue(db, active, due + 2, eligible, note(db, 'DUE', due + 2))).toBe(false);
    expect(mail(db)).toEqual([{ to_agent: 'architect:review', body: `DUE ${active.itemId}` }]);
    const removed = open(db, { dueAt: due });
    db.transaction(() => keepForRemovedWorkspace(db, workspacePath, { id: 'archive', name: 'test', now: due + 4 }))();
    expect(noticeFollowupDue(db, { ...removed, workspacePath: removedWorkspaceKey('archive') }, due + 5, eligible, note(db, 'DUE', due + 5))).toBe(false);
    expect(dueFollowups(db, due + 5)).toEqual([]);
    expect(readAttentionHistory(db, { id: removed.itemId })).toMatchObject({
      ok: true, entries: [{ outcome: 'workspace-removed', id: removed.itemId, workspace: { name: 'test' } }],
    });
  });

  it('archives posts, Done and due marks but no press ids or inbox; accepts the prior archive shape', () => {
    const source = database();
    const active = open(source, { dueAt: due, firstText: 'A post' });
    const waiting = open(source, { dueAt: due });
    const ended = open(source, { dueAt: due, architect: 'main' });
    replyToFollowup(source, active, { text: 'Reply', pressId: 'not-traveling' }, eligible, note(source, 'REPLY', 110), 110);
    noticeFollowupDue(source, active, due, eligible, note(source, 'DUE', due));
    endFollowup(source, ended, { architect: 'main' }, due);
    const archive = readAttentionRows(source, workspacePath, {
      attentionThread: true, attentionRequestDone: true, attentionLog: true, attentionFollowups: true,
    })!;
    expect(JSON.stringify(archive)).not.toContain('not-traveling');
    const refusals: string[] = [];
    const refuse = (_row: string | null, _rule: string, detail: string) => refusals.push(detail);
    checkAttention(archive, refuse, String);
    checkAttention({ items: [], thread: [], requestsDone: [] }, refuse, String);
    expect(refusals).toEqual([]);
    checkAttention({ ...archive, followups: [{ ...archive.followups![0], title: 'bad\nline' }] }, refuse, String);
    expect(refusals).toHaveLength(1);

    const target = database();
    target.transaction(() => importFollowups(target, workspacePath, archive.followups!))();
    expect(mail(target)).toEqual([]);
    expect(dueFollowups(target, due + 1)).toEqual([waiting]);
    expect(followupRow(target, active)?.due_noticed_at).toBe(due);
    expect(readFollowup(target, active)?.posts).toEqual(readFollowup(source, active)?.posts);
    expect(followupRow(target, ended)?.ended_at).toBe(due);
  });
});
