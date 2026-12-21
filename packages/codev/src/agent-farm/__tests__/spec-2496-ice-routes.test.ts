/**
 * Spec 2496 — putting Attention items on ice and bringing them back, at the routes: POST …/ice, …/unice,
 * the rule route's claim, `onIce` in what GET …/decisions answers, and the thread's times on ice. Against a
 * real temporary workspace file and a real database, with the Attention log recorded as Tower records it
 * (without the recorder's settle wait); the inbox is the test's.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type http from 'node:http';
import Database from 'better-sqlite3';
import type { DecisionsDocument } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { enqueue } from '../db/mailbox.js';
import { recordList } from '../db/attention-log.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { loggedList, NO_FILE_LIST } from '../servers/decisions/logged-list.js';
import {
  DECISIONS_REFUSAL_STATUS,
  handleDecisionsGet,
  handleDecisionsIce,
  handleDecisionsRule,
  handleDecisionsThread,
  handleDecisionsUnice,
  handleDecisionsWorkspaceStopped,
} from '../servers/decisions/routes.js';
import { iceLine, iceMessages, utcMinute } from '../servers/decisions/ice-lines.js';
import type { ThreadPorts } from '../servers/decisions/thread.js';
import { NOTHING_ON_ICE, overviewAttention, unruledCount } from '../servers/machine-decisions.js';
import { DecisionsParseCache } from '../servers/decisions/parse-cache.js';
import { projectDecisions } from '../peer/reads.js';
import { attentionLogByWorkspace, decisionsReport } from './helpers/peer-read-fixtures.js';

const FILE = [
  '# Decisions', '', '## Open', '',
  '### main-1 · Merge the change?', '', '**Your word:** `accept` / `hold`', '',
  '### ops-2 · Which one?', '', '**Your word:** `yes` / `no`', '',
  '### main-3 · Already ruled?', '', '**Your word:** `yes` / `no`', '', 'yes', '',
  '### main-4 · Twice?', '', '**Your word:** `yes` / `no`', '',
  '### main-4 · Twice again?', '', '**Your word:** `yes` / `no`', '',
  '### web-5 · Nobody to tell?', '', '**Your word:** `yes` / `no`', '',
  '## Ruled', '',
].join('\n');

const DAY = 86_400_000;

let tmpDir: string;
let origHome: string | undefined;
let workspace: string;
let decisionsFile: string;
let db: Database.Database;
let architects: string[];
let log: ReturnType<typeof vi.fn>;
let deliverMessage: ReturnType<typeof vi.fn>;
let failSave: boolean;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2496-routes-')));
  origHome = process.env.HOME;
  process.env.HOME = path.join(tmpDir, 'home');
  workspace = path.join(tmpDir, 'workspace');
  decisionsFile = path.join(workspace, DEFAULT_DECISIONS_FILE);
  fs.mkdirSync(path.dirname(decisionsFile), { recursive: true });
  fs.writeFileSync(decisionsFile, FILE);
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  architects = ['main', 'ops'];
  log = vi.fn();
  deliverMessage = vi.fn(async () => {});
  failSave = false;
});

afterEach(() => {
  db.close();
  process.env.HOME = origHome;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function ports(): ThreadPorts {
  return {
    db,
    workspacePath: workspace,
    architects: () => architects,
    workspaceName: () => 'one',
    // The log as Tower keeps it, recorded at every read: no settle wait here.
    log: {
      seen: (_version, text) => recordList(db, workspace, text === null ? NO_FILE_LIST : loggedList(text), { now: Date.now() }),
      ruled: (_version, text, id) => recordList(db, workspace, loggedList(text), { now: Date.now(), tabRuling: id }),
    },
    saveMessage: (to, message, id) => {
      if (failSave) throw new Error('the inbox is full');
      enqueue(db, { id, workspacePath: workspace, toAgent: to, body: message, formattedMessage: message, fromAgent: 'decisions-tab', fromWorkspace: workspace });
    },
    deliverMessage,
    manager: {
      addressName: () => 'one',
      save: () => { throw new Error('an ice line is never sent to the Machine Manager'); },
      deliver: async () => {},
    },
  };
}

function makeRes() {
  let status = 0;
  let body = '';
  const res = {
    writeHead: (code: number) => { status = code; },
    write: (data: string) => { body += data; },
    end: (data?: string) => { body += data ?? ''; },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, json: () => JSON.parse(body) };
}

function makeReq(body: unknown): http.IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: {} }) as unknown as http.IncomingMessage;
}

async function post(handler: typeof handleDecisionsIce | typeof handleDecisionsUnice, body: unknown) {
  const r = makeRes();
  await handler(makeReq(body), r.res, workspace, log, ports(), async () => []);
  return { status: r.status(), body: r.json() };
}

const ice = (body: Record<string, unknown>) => post(handleDecisionsIce, body);
const unice = (body: Record<string, unknown>) => post(handleDecisionsUnice, body);

async function get(): Promise<DecisionsDocument> {
  const r = makeRes();
  await handleDecisionsGet(r.res, workspace, ports(), async () => []);
  return r.json().document as DecisionsDocument;
}

async function rule(id: string, word: string, withInbox = true) {
  const doc = await get();
  const item = doc.items.find((i) => i.id === id)!;
  const r = makeRes();
  await handleDecisionsRule(makeReq({ id, word, fingerprint: item.fingerprint }), r.res, workspace, log, async () => {}, ports(), async () => [], withInbox ? ports() : undefined);
  return { status: r.status(), body: r.json() };
}

const onIce = (doc: DecisionsDocument, id: string) => doc.items.find((i) => i.id === id)?.onIce;
const saved = () => db.prepare('SELECT to_agent, body FROM mailbox ORDER BY created_at, rowid').all() as Array<{ to_agent: string; body: string }>;

/** The file without an item: what closing it leaves. */
function close(id: string): void {
  const lines = fs.readFileSync(decisionsFile, 'utf8').split('\n');
  const from = lines.findIndex((l) => l.startsWith(`### ${id} `));
  const to = lines.findIndex((l, i) => i > from && (l.startsWith('### ') || l.startsWith('## ')));
  fs.writeFileSync(decisionsFile, [...lines.slice(0, from), ...lines.slice(to)].join('\n'));
}

describe('Spec 2496 — the lines', () => {
  it('words each change, and puts one architect\'s lines in one message', () => {
    const until = Date.parse('2026-12-22T08:00:00.000Z');
    expect(utcMinute(until)).toBe('2026-12-22 08:00 UTC');
    expect(iceLine({ kind: 'on', itemId: 'web-4', until: null })).toBe('ON ICE web-4: parked by the owner, not answered');
    expect(iceLine({ kind: 'on', itemId: 'web-4', until })).toBe('ON ICE web-4: parked by the owner, not answered, until 2026-12-22 08:00 UTC');
    expect(iceLine({ kind: 'off', itemId: 'web-4', endedBy: 'owner' })).toBe('OFF ICE web-4: brought back by the owner');
    expect(iceLine({ kind: 'off', itemId: 'web-4', endedBy: 'date' })).toBe('OFF ICE web-4: its date came');
    expect(iceLine({ kind: 'off', itemId: 'web-4', endedBy: 'answered' })).toBe('OFF ICE web-4: answered by the owner');
    const messages = iceMessages(
      [{ kind: 'on', itemId: 'main-1', until: null }, { kind: 'on', itemId: 'ops-2', until: null }, { kind: 'on', itemId: 'main-4', until: null }, { kind: 'on', itemId: 'x-9', until: null }],
      (id) => (id.startsWith('x-') ? null : id.split('-')[0]),
    );
    expect([...messages]).toEqual([
      ['main', 'ON ICE main-1: parked by the owner, not answered\nON ICE main-4: parked by the owner, not answered'],
      ['ops', 'ON ICE ops-2: parked by the owner, not answered'],
    ]);
  });
});

describe('Spec 2496 — POST …/ice', () => {
  it('puts items on ice: the document marks them, and each architect gets one message, offered after the response', async () => {
    await get();
    const answer = await ice({ ids: ['main-1', 'ops-2'] });
    expect(answer.status).toBe(200);
    expect(onIce(answer.body.document, 'main-1')).toEqual({ since: expect.any(String), until: null });
    expect(onIce(answer.body.document, 'ops-2')).toMatchObject({ until: null });
    expect(onIce(answer.body.document, 'web-5')).toBeNull();
    expect(saved()).toEqual([
      { to_agent: 'main', body: 'ON ICE main-1: parked by the owner, not answered' },
      { to_agent: 'ops', body: 'ON ICE ops-2: parked by the owner, not answered' },
    ]);
    expect(deliverMessage).toHaveBeenCalledTimes(2);
    expect(onIce(await get(), 'main-1')).not.toBeNull();
  });

  it('with a date: the line says it, and the read carries it', async () => {
    await get();
    const until = new Date(Date.now() + DAY).toISOString();
    const answer = await ice({ ids: ['main-1'], until });
    expect(onIce(answer.body.document, 'main-1')).toMatchObject({ until });
    expect(saved()[0].body).toBe(`ON ICE main-1: parked by the owner, not answered, until ${utcMinute(Date.parse(until))}`);
  });

  it('a repeat answers the same and records and sends nothing more', async () => {
    await get();
    await ice({ ids: ['main-1'] });
    const again = await ice({ ids: ['main-1'] });
    expect(again.status).toBe(200);
    expect(saved()).toHaveLength(1);
  });

  it('an item no architect can be told of is put on ice all the same', async () => {
    architects = [];
    await get();
    const answer = await ice({ ids: ['web-5'] });
    expect(onIce(answer.body.document, 'web-5')).not.toBeNull();
    expect(saved()).toEqual([]);
    expect(log).toHaveBeenCalledWith('INFO', expect.stringContaining('no architect to tell'));
  });

  it.each([
    [{ ids: [] }, 'invalid-request'],
    [{ ids: 'main-1' }, 'invalid-request'],
    [{ ids: ['main-1', 'main-1'] }, 'invalid-request'],
    [{ ids: ['request.0a1b2c3d'] }, 'invalid-request'],
    [{ ids: ['followup.0a1b2c3d'] }, 'invalid-request'],
    [{ ids: ['main-1'], until: 'tomorrow' }, 'invalid-request'],
    [{ ids: ['main-1'], until: '2020-01-01T00:00:00Z' }, 'invalid-request'],
    [{ ids: ['main-1'], until: '2099-01-01T08:00:00' }, 'invalid-request'],
    [{ ids: ['main-1'], until: '2099-02-31T08:00:00Z' }, 'invalid-request'],
    [{ ids: ['main-1'], until: '2099-01-01T08:00:00Zjunk' }, 'invalid-request'],
    [{ ids: ['main-1'], until: 4_102_444_800_000 }, 'invalid-request'],
    [{ ids: ['main-9'] }, 'heading-missing'],
    [{ ids: ['main-4'] }, 'heading-duplicate'],
    [{ ids: ['main-3'] }, 'already-ruled'],
  ])('refuses %j as %s, and records nothing of the batch', async (body, code) => {
    await get();
    const answer = await ice({ ...body, ids: Array.isArray(body.ids) && body.ids.length > 0 ? ['ops-2', ...body.ids] : body.ids });
    expect(answer.body).toMatchObject({ ok: false, code });
    expect(answer.status).toBe(DECISIONS_REFUSAL_STATUS[code as keyof typeof DECISIONS_REFUSAL_STATUS]);
    expect(onIce(await get(), 'ops-2')).toBeNull();
    expect(saved()).toEqual([]);
  });

  it('refuses a date that comes while the file is being read, and records nothing', async () => {
    await get();
    const start = Date.now();
    let clock = start;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const base = ports();
      const slow: ThreadPorts = {
        ...base,
        log: { ...base.log!, seen: (version, text) => { clock = start + 2_000; base.log!.seen(version, text); } },
      };
      const r = makeRes();
      await handleDecisionsIce(makeReq({ ids: ['main-1'], until: new Date(start + 1_000).toISOString() }), r.res, workspace, log, slow, async () => []);
      expect(r.json()).toMatchObject({ ok: false, code: 'invalid-request', message: expect.stringContaining('in the future') });
    } finally {
      spy.mockRestore();
    }
    expect(onIce(await get(), 'main-1')).toBeNull();
    expect(saved()).toEqual([]);
  });

  it('refuses an item Tower has not yet recorded as item-unsettled, asking for a press again', async () => {
    const r = makeRes();
    const unlogged = { ...ports(), log: undefined };
    await handleDecisionsIce(makeReq({ ids: ['main-1'] }), r.res, workspace, log, unlogged, async () => []);
    expect(r.json()).toMatchObject({ ok: false, code: 'item-unsettled', message: expect.stringContaining('press again in a moment') });
    expect(r.status()).toBe(409);
  });

  it('fails as a whole when its line cannot be saved', async () => {
    await get();
    failSave = true;
    await expect(ice({ ids: ['main-1'] })).rejects.toThrow('the inbox is full');
    failSave = false;
    expect(onIce(await get(), 'main-1')).toBeNull();
  });

  it('a stopped workspace says nothing was put on ice, or brought back', () => {
    for (const [route, words] of [['ice', 'nothing was put on ice'], ['unice', 'nothing was brought back']] as const) {
      const r = makeRes();
      handleDecisionsWorkspaceStopped(r.res, 'one', route);
      expect(r.json()).toMatchObject({ code: 'workspace-stopped', message: expect.stringContaining(words) });
    }
  });
});

describe('Spec 2496 — coming off ice', () => {
  it('Bring back: the document clears the mark, and the architect gets one OFF ICE line; again, nothing', async () => {
    await get();
    await ice({ ids: ['main-1'] });
    const back = await unice({ ids: ['main-1'] });
    expect(back.status).toBe(200);
    expect(onIce(back.body.document, 'main-1')).toBeNull();
    await unice({ ids: ['main-1'] });
    expect(saved().map((m) => m.body)).toEqual([
      'ON ICE main-1: parked by the owner, not answered',
      'OFF ICE main-1: brought back by the owner',
    ]);
  });

  it('answering from the On ice list ends it with its line, although the log records the ruling after', async () => {
    await get();
    await ice({ ids: ['main-1'] });
    const ruled = await rule('main-1', 'accept');
    expect(ruled.status).toBe(200);
    expect(onIce(ruled.body.document, 'main-1')).toBeNull();
    expect(saved().map((m) => m.body)).toEqual([
      'ON ICE main-1: parked by the owner, not answered',
      'OFF ICE main-1: answered by the owner',
    ]);
  });

  it('a ruling whose OFF ICE line cannot be saved still answers 200, comes off ice, and says the line is lost', async () => {
    const doc = await get();
    await ice({ ids: ['main-1'] });
    failSave = true;
    const item = doc.items.find((i) => i.id === 'main-1')!;
    const r = makeRes();
    // No log on the threads: the route itself must end the ice, not the log's hook.
    const unlogged = { ...ports(), log: undefined };
    await handleDecisionsRule(makeReq({ id: 'main-1', word: 'accept', fingerprint: item.fingerprint }), r.res, workspace, log, async () => {}, unlogged, async () => [], ports());
    expect(r.status()).toBe(200);
    expect(r.json()).toMatchObject({ ok: true });
    failSave = false;
    const after = await get();
    expect(after.items.find((i) => i.id === 'main-1')?.currentRuling).toBe('accept');
    expect(onIce(after, 'main-1')).toBeNull();
    expect(saved().map((m) => m.body)).toEqual(['ON ICE main-1: parked by the owner, not answered']);
    expect(log).toHaveBeenCalledWith('ERROR', expect.stringContaining('its architect is not told it came off ice'));
    const t = makeRes();
    await handleDecisionsThread(t.res, workspace, 'main-1', ports());
    expect(t.json().thread).toMatchObject({ ice: [{ endedBy: 'answered' }] });
  });

  it('closing it ends it, with no line; the thread keeps when it was on ice', async () => {
    await get();
    await ice({ ids: ['main-1'] });
    close('main-1');
    await get();
    expect(saved()).toHaveLength(1);
    const r = makeRes();
    await handleDecisionsThread(r.res, workspace, 'main-1', ports());
    expect(r.json().thread).toMatchObject({ open: false, ice: [{ endedBy: 'closed', until: null }] });
  });

  it('an edit keeps it on ice', async () => {
    await get();
    await ice({ ids: ['main-1'] });
    fs.writeFileSync(decisionsFile, fs.readFileSync(decisionsFile, 'utf8').replace('Merge the change?', 'Merge the change today?'));
    expect(onIce(await get(), 'main-1')).not.toBeNull();
  });
});

describe('Spec 2496 — the counts and the peer read', () => {
  it('an item on ice is in no waiting count', async () => {
    const read = await new DecisionsParseCache().readOne(workspace);
    const noRequests = () => ({ waiting: 0, responding: 0 });
    // main-1, ops-2, web-5 wait; main-3 is ruled; the two main-4s wait as items with a fault.
    expect(unruledCount(read.open!, new Set())).toBe(5);
    expect(unruledCount(read.open!, new Set(['main-1', 'ops-2']))).toBe(3);
    expect(overviewAttention(read, noRequests, NOTHING_ON_ICE)).toMatchObject({ waiting: 5 });
    expect(overviewAttention(read, noRequests, () => new Set(['main-1']))).toMatchObject({ waiting: 4 });
  });

  it('the peer read carries onIce where the log was read, and none where it was not (an older Tower)', () => {
    const withLog = projectDecisions(decisionsReport(), null, attentionLogByWorkspace()) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    const items = withLog.decisions.workspaces.find((w) => w.path === '/w/b')!.items!;
    expect(items.find((i) => i.id === 'z-1')!.onIce).toEqual({ since: expect.any(String), until: null });
    expect(items.find((i) => i.id === 'a-2')).toHaveProperty('onIce', null);
    const withoutLog = projectDecisions(decisionsReport()) as Extract<ReturnType<typeof projectDecisions>, { read: 'decisions' }>;
    for (const w of withoutLog.decisions.workspaces) for (const i of w.items ?? []) expect(i).not.toHaveProperty('onIce');
  });
});
