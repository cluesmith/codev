/**
 * Spec 2296: when Tower writes its message of Attention changes to the Machine Manager, what it replaces, and
 * what counts as told. The inbox, the changes and the delivery through the gate are the real ones, on a real
 * `global.db` schema; the clock, the rules and the terminal are the test's.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordComparison } from '../db/attention-changes.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import type { DbAttentionChange, DbMailbox } from '../db/types.js';
import type { WaitingNow } from '../servers/attention/message.js';
import type { NotificationRules } from '../servers/attention/rules.js';
import { ATTENTION_GATHER_MS, ATTENTION_MESSAGE_KEY, ATTENTION_MESSAGE_SPACING_MS, AttentionTeller, type AttentionTellerDeps } from '../servers/attention/tell.js';
import { MACHINE_MANAGER_WAKING, STUCK_STILL_MS } from '../servers/attention/wake.js';
import { deliverAgentMailSerialized, type DeliveryPorts, type DeliverySession } from '../servers/mailbox-delivery.js';
import type { GateProfile } from '../servers/render-gate.js';

const MANAGER = 'manager';
const SHOP = '/w/shop';
const PROFILE: GateProfile = { app: 'claude', markerPattern: /^❯/, regionEndPatterns: [], queuesInputMidTurn: true };

let tmpDir: string;
let db: Database.Database;
let now: number;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-tell-')));
  db = new Database(path.join(tmpDir, 'global.db'));
  db.exec(GLOBAL_SCHEMA);
  now = Date.UTC(2026, 11, 14, 18);
});
afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Record a change Tower found `now`, with the item as it was then compared: by default one filed that waits, which wakes. */
function found(id: string, what: DbAttentionChange['what'] = 'filed', waits = true): void {
  const title = `About ${id}`;
  recordComparison(db, SHOP, {
    changes: [{ kind: 'item', itemId: id, itemKind: 'decision', what, detail: null, title }],
    put: [{ kind: 'item', item_id: id, title, state: JSON.stringify({ asked: 0, answers: 0, waits }) }],
    remove: [],
  }, now);
}

/** Spec 2299: record request `id` as Tower compared it `now`, tracked or not, waiting on the person or not, and what happened to it. */
function request(id: string, what: DbAttentionChange['what'], tracked: boolean, waits = false): void {
  const title = `About ${id}`;
  const state = { asked: 1, answers: 1, waits, ...(tracked ? { tracked: now } : {}) };
  recordComparison(db, SHOP, {
    changes: [{ kind: 'request', itemId: id, itemKind: null, what, detail: null, title }],
    put: [{ kind: 'request', item_id: id, title, state: JSON.stringify(state) }],
    remove: [],
  }, now);
}

/** The Machine Manager's end: its terminal's gate, and every message written onto its prompt. */
function managerEnd() {
  const end = { listening: false, prompts: [] as string[], beforeWrite: () => {} };
  const session: DeliverySession = {
    id: 'mm-term', bytesWritten: 0, lastDataAt: 0, inputSeq: 0, lastInputAt: 0, info: { cols: 110, rows: 32 },
    command: 'claude', launchArgs: [], cwd: '/mm', writable: true, write: () => true,
  };
  const ports: DeliveryPorts = {
    getSessionForAgent: () => (end.listening ? session : null),
    resolveProfile: () => PROFILE,
    classify: () => Promise.resolve({ clean: true, detail: 'empty' }),
    composerFingerprint: () => 'composer',
    writeMessage: (_session, formattedMessage, _noEnter, precheck) => {
      const abort = precheck();
      if (abort) return { status: 'aborted', abort };
      end.prompts.push(formattedMessage);
      end.beforeWrite();
      return { status: 'written' };
    },
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: () => {},
    remoteDeliveryAllowed: () => true,
    watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
    log: () => {},
    now: () => now,
  };
  return { end, deliver: () => deliverAgentMailSerialized(ports, db, null, MANAGER) };
}

function teller(over: Partial<AttentionTellerDeps> = {}) {
  const { end, deliver } = managerEnd();
  const state = { rules: { state: 'none' } as NotificationRules, attempts: 0, heldChanged: 0, logs: [] as string[], waiting: { count: 1, unreadable: [] } as WaitingNow };
  let delivering: Promise<unknown> = Promise.resolve();
  const deps: AttentionTellerDeps = {
    db: () => db,
    now: () => now,
    waking: MACHINE_MANAGER_WAKING,
    rules: async () => state.rules,
    names: () => (workspacePath) => path.posix.basename(workspacePath),
    terminalId: () => (end.listening ? 'mm-term' : null),
    deliver: () => {
      state.attempts++;
      delivering = deliver();
    },
    heldChanged: () => void state.heldChanged++,
    log: (level, message) => void state.logs.push(`${level} ${message}`),
    ...over,
  };
  const t = new AttentionTeller(deps);
  /** A tick `ms` later, with whatever delivery it started. */
  const tick = async (ms = ATTENTION_GATHER_MS): Promise<void> => {
    now += ms;
    await t.tell(() => state.waiting);
    await delivering;
  };
  return { t, deps, end, state, tick, deliver };
}

const rows = (): DbMailbox[] => db.prepare('SELECT * FROM mailbox ORDER BY created_at, id').all() as DbMailbox[];
const held = (): DbMailbox[] => rows().filter((row) => row.status === 'held');
const changes = (): DbAttentionChange[] => db.prepare('SELECT * FROM attention_changes ORDER BY id').all() as DbAttentionChange[];
const told = (): string[] => changes().filter((row) => row.told_at !== null).map((row) => row.item_id);
/** The ids a message names, in its order. */
const named = (text: string): string[] => [...text.matchAll(/^\d+\. .*?decision (\S+) /gm)].map((match) => match[1]);

describe('Spec 2296 — one message, when it is due', () => {
  it('5 s after the first change, whatever came since; delivered, it is told at the next tick', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick(1000);
    expect(rows()).toEqual([]);
    now += 2000;
    found('main-2'); // a burst goes on, and does not push the message back
    await h.tick(2000);
    expect(h.end.prompts.map(named)).toEqual([['main-1', 'main-2']]);
    expect(h.end.prompts[0]).toContain('### [TOWER, changes on the Attention page → manager | ');
    const [row] = rows();
    expect(row).toMatchObject({ workspace_path: null, to_agent: MANAGER, from_agent: 'af-attention', from_workspace: null, supersede_key: ATTENTION_MESSAGE_KEY, status: 'delivered' });
    expect(changes().map((c) => [c.message_id, c.told_at])).toEqual([[row.id, null], [row.id, null]]);
    await h.tick();
    expect(told()).toEqual(['main-1', 'main-2']);
    await h.tick(10 * ATTENTION_MESSAGE_SPACING_MS);
    expect(rows()).toHaveLength(1);
    // What is logged names no item.
    expect(h.state.logs).toEqual([expect.stringMatching(/^INFO \[attention\] message \S+ to the Machine Manager names 2 changed, 0 left for the next$/)]);
  });

  it('the next one no sooner than 60 s after the last was delivered, with everything since', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick();
    found('main-2');
    for (let i = 0; i < 11; i++) await h.tick();
    expect(h.end.prompts).toHaveLength(1);
    found('main-3');
    await h.tick();
    expect(h.end.prompts.map(named)).toEqual([['main-1'], ['main-2', 'main-3']]);
  });

  it('a clock set back does not keep a message waiting', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick();
    found('main-2');
    now -= 3_600_000;
    await h.tick();
    expect(h.end.prompts.map(named)).toEqual([['main-1'], ['main-2']]);
  });

  it('70 items take two messages, a minute apart, none twice', async () => {
    const h = teller();
    h.end.listening = true;
    for (let i = 0; i < 70; i++) found(`main-${i}`);
    await h.tick();
    expect(named(h.end.prompts[0])).toHaveLength(50);
    expect(h.end.prompts[0]).toContain('And 20 more items changed, named in the next message.');
    await h.tick();
    expect(h.end.prompts).toHaveLength(1);
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    await h.tick();
    expect(h.end.prompts).toHaveLength(2);
    expect(new Set(h.end.prompts.flatMap(named)).size).toBe(70);
    expect(told()).toHaveLength(70);
  });

  it('quotes the rules as they are when each message is written, and counts then', async () => {
    const h = teller();
    found('main-1');
    await h.tick();
    h.state.rules = { state: 'text', text: 'Notify me of everything.', cut: false };
    h.state.waiting = { count: 7, unreadable: [] };
    found('main-2');
    await h.tick();
    const [message] = held();
    expect(message.body).toContain('> Notify me of everything.');
    expect(message.body).toContain('Waiting on the person now: 7.');
  });
});

describe('Spec 2296 — one message waits, never a queue', () => {
  it('20 changes over time leave one held row that names them all, and it is delivered once', async () => {
    const h = teller();
    for (let i = 0; i < 20; i++) {
      found(`main-${i}`);
      await h.tick();
      expect(held()).toHaveLength(1);
    }
    expect(named(held()[0].body)).toHaveLength(20);
    const written = h.state.attempts;
    await h.tick();
    expect(h.state.attempts).toBe(written); // nothing new: the held one stays as it is

    h.end.listening = true;
    await h.deliver();
    await h.tick();
    expect(h.end.prompts.map((prompt) => named(prompt).length)).toEqual([20]);
    expect(told()).toHaveLength(20);
    expect(held()).toEqual([]);
  });

  it('a held one is not rewritten for what it had no room for, only for something newer', async () => {
    const h = teller();
    for (let i = 0; i < 51; i++) found(`main-${i}`);
    await h.tick();
    const [first] = held();
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    expect(held()).toEqual([first]);
    found('main-0', 'closed');
    await h.tick();
    expect(held()[0].id).not.toBe(first.id);
    expect(held()[0].body).toContain('And 1 more item changed');
  });

  it('a message delivered as it is being replaced: its changes may be told twice, and none is lost', async () => {
    const h = teller();
    found('main-1');
    await h.tick();
    const [first] = held();
    found('main-2');
    h.end.listening = true;
    // The replacement commits after the old one reached the prompt, before that was recorded.
    h.end.beforeWrite = () => {
      h.end.beforeWrite = () => {};
      mailbox.supersede(db, null, ATTENTION_MESSAGE_KEY, { workspacePath: null, toAgent: MANAGER, body: 'newer', formattedMessage: 'newer', fromAgent: 'af-attention' }, now);
    };
    await h.deliver();
    expect(named(h.end.prompts[0])).toEqual(['main-1']);
    expect(mailbox.getById(db, first.id)?.status).not.toBe('held');
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    await h.tick();
    expect(told()).toEqual(['main-1', 'main-2']);
    expect(new Set(h.end.prompts.flatMap(named))).toEqual(new Set(['main-1', 'main-2']));
  });

  it('delivered while the rules are being read: only what is new is written', async () => {
    let onRules = async (): Promise<void> => {};
    const h = teller({ rules: async () => (await onRules(), { state: 'none' }) });
    found('main-1');
    await h.tick();
    found('main-2');
    onRules = async () => {
      h.end.listening = true;
      await h.deliver();
    };
    await h.tick();
    expect(told()).toEqual(['main-1']);
    expect(held()).toEqual([]); // a minute after the one just delivered
    onRules = async () => {};
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    expect(h.end.prompts.map(named)).toEqual([['main-1'], ['main-2']]);
  });

  it('nothing is written once Tower is stopping', async () => {
    const h: ReturnType<typeof teller> = teller({ rules: async () => (h.t.stop(), { state: 'none' }) });
    found('main-1');
    await h.tick();
    expect(rows()).toEqual([]);
    expect(h.state.attempts).toBe(0);
  });
});

describe('Spec 2296 — what counts as told', () => {
  it('a message the person dismissed is told: its changes do not come back', async () => {
    const h = teller();
    found('main-1');
    await h.tick();
    mailbox.dismiss(db, held()[0].id, now);
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    expect(told()).toEqual(['main-1']);
    expect(held()).toEqual([]);
  });

  it('a message that is gone before it was seen delivered leaves its changes untold', async () => {
    const h = teller();
    found('main-1');
    await h.tick();
    db.prepare('DELETE FROM mailbox').run();
    await h.tick();
    expect(told()).toEqual([]);
    expect(named(held()[0].body)).toEqual(['main-1']);
  });

  it('delivered, then Tower restarted: the next Tower sees it was told', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick();
    expect(told()).toEqual([]);
    const next = teller();
    await next.tick();
    expect(told()).toEqual(['main-1']);
    expect(rows()).toHaveLength(1);
  });

  it('told stays told once the inbox has forgotten the message', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick();
    await h.tick();
    const at = changes()[0].told_at;
    db.prepare('DELETE FROM mailbox').run();
    await h.tick(ATTENTION_MESSAGE_SPACING_MS);
    expect(changes()[0].told_at).toBe(at);
    expect(rows()).toEqual([]);
  });

  it('an item waits on the person by its state as last compared', async () => {
    const h = teller();
    found('main-1', 'filed', false);
    found('main-2', 'filed', true);
    await h.tick();
    expect(named(held()[0].body)).toEqual(['main-2', 'main-1']);
    expect(held()[0].body).toMatch(/main-2 · filed, waits on the person: /);
    expect(held()[0].body).toMatch(/main-1 · filed: /);
  });

  it('a request is tracked by its state as last compared, and so is when its first untold change was found (Spec 2299)', async () => {
    const h = teller();
    found('main-1');
    request('request.0000000a', 'answered', false);
    expect(h.t.trackedUntoldSince()).toBeNull();
    now += 1000;
    const first = now;
    request('request.0000000b', 'tracked', true);
    now += 1000;
    request('request.0000000b', 'replied', true);
    expect(h.t.trackedUntoldSince()).toBe(first);
    await h.tick();
    expect(held()[0].body).toMatch(/· request · tracked · the person tracked it, then the person replied: "About request.0000000b"/);
    expect(held()[0].body).toMatch(/· request · answered: "About request.0000000a"/);
    expect(held()[0].body).toContain('the person asked to be told what happens next on it.');
  });
});

describe('Spec 2296 — turned off', () => {
  it('a held message is withdrawn, its changes stay untold, and the next message names everything', async () => {
    const h = teller();
    found('main-1');
    await h.tick();
    const [old] = held();
    h.t.withdraw();
    expect(mailbox.getById(db, old.id)?.status).toBe('dismissed');
    expect(changes()[0]).toMatchObject({ message_id: null, told_at: null });
    const { heldChanged, logs } = h.state;
    h.t.withdraw(); // every tick while it is off
    expect(h.state).toMatchObject({ heldChanged, logs });

    h.end.listening = true;
    await h.deliver();
    expect(h.end.prompts).toEqual([]);
    found('main-2');
    await h.tick();
    expect(h.end.prompts.map(named)).toEqual([['main-1', 'main-2']]);
  });

  it('one already delivered is told, not withdrawn', async () => {
    const h = teller();
    h.end.listening = true;
    found('main-1');
    await h.tick();
    h.t.withdraw();
    expect(told()).toEqual(['main-1']);
    expect(rows()[0].status).toBe('delivered');
  });

  it("another sender's held mail to the Machine Manager is left alone", async () => {
    const h = teller();
    const other = mailbox.enqueue(db, { workspacePath: null, toAgent: MANAGER, body: 'hello', formattedMessage: 'hello', fromAgent: 'main', fromWorkspace: SHOP });
    found('main-1');
    await h.tick();
    h.t.withdraw();
    expect(held().map((row) => row.id)).toEqual([other.id]);
  });
});

/** A row of the made-up day (`fixtures/attention-day/changes.json`); `t` is from the day's start, as a Stuck start is. */
interface DayRow { t: string; ws: string; kind: DbAttentionChange['kind']; id: string; what: DbAttentionChange['what']; detail: string | null; title: string }
interface Day {
  counts: Record<string, number>;
  openAtStart: Array<{ ws: string; id: string }>;
  /** Requests sent the day before, each answered today: two the owner tracks. */
  requestsAtStart: Array<{ ws: string; id: string; tracked: boolean }>;
  rows: DayRow[];
}

const DAY: Day = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/attention-day/changes.json'), 'utf-8'));
const fromStart = (t: string): number => t.split(':').reduce((n, part) => n * 60 + Number(part), 0) * 1000;

/**
 * Tower's ticks over the whole day, every 5 s, each after the comparisons that found the rows due by then; the
 * Machine Manager is always listening. Returns the messages delivered to it, and the teller.
 */
async function replayDay(): Promise<{ prompts: string[]; teller: AttentionTeller }> {
  const start = now;
  const ruled = new Set<string>();
  const itemState = (id: string): string => JSON.stringify({ asked: 0, answers: 0, waits: !ruled.has(id) });
  const tracked = new Set(DAY.requestsAtStart.filter((r) => r.tracked).map((r) => r.id));
  const answered = new Set<string>();
  const requestState = (id: string): string =>
    JSON.stringify({ asked: 1, answers: answered.has(id) ? 1 : 0, waits: answered.has(id), ...(tracked.has(id) ? { tracked: start } : {}) });
  for (const { ws, id } of DAY.openAtStart) {
    recordComparison(db, `/w/${ws}`, { changes: [], put: [{ kind: 'item', item_id: id, title: `About ${id}`, state: itemState(id) }], remove: [] }, start);
  }
  for (const { ws, id } of DAY.requestsAtStart) {
    recordComparison(db, `/w/${ws}`, { changes: [], put: [{ kind: 'request', item_id: id, title: `About ${id}`, state: requestState(id) }], remove: [] }, start);
  }
  const record = (row: DayRow): void => {
    let { detail } = row;
    let state: string;
    if (row.kind === 'stuck') {
      const { since, why } = JSON.parse(row.detail ?? '') as { since: number; why?: string };
      detail = JSON.stringify({ since: start + since * 1000, ...(why === undefined ? {} : { why }) });
      state = JSON.stringify({ cause: 'asks', since: start + since * 1000 });
    } else if (row.kind === 'request') {
      if (row.what === 'answered') answered.add(row.id);
      state = requestState(row.id);
    } else {
      if (row.what === 'ruled' || row.what === 'worded') ruled.add(row.id);
      state = itemState(row.id);
    }
    const seen = { kind: row.kind, item_id: row.id, title: row.title, state };
    const gone = row.what === 'closed' || row.what === 'cleared';
    recordComparison(db, `/w/${row.ws}`, {
      changes: [{ kind: row.kind, itemId: row.id, itemKind: row.kind === 'item' ? 'decision' : null, what: row.what, detail, title: row.title }],
      put: gone ? [] : [seen],
      remove: gone ? [seen] : [],
    }, start + fromStart(row.t));
  };
  const h = teller();
  h.end.listening = true;
  let next = 0;
  while (now < start + 24 * 3_600_000) {
    while (next < DAY.rows.length && start + fromStart(DAY.rows[next].t) <= now + ATTENTION_GATHER_MS) record(DAY.rows[next++]);
    await h.tick();
  }
  return { prompts: h.end.prompts, teller: h.t };
}

/** What the teller before Issue #2448 wrote for the made-up day: this replay, run on it. Every change woke it. */
const DAY_MESSAGES_BEFORE = 144;

describe('Issue #2448 — a made-up day replayed', () => {
  it(`${DAY_MESSAGES_BEFORE} messages before, 50 now; none of them only riding, and none of its changes lost`, async () => {
    // Keep all 17,280 ticks and the real SQLite queries and transactions, but not the filesystem
    // overhead. This replay uses one connection and does not test durability across a reopen.
    db.close();
    db = new Database(':memory:');
    db.exec(GLOBAL_SCHEMA);
    now = Date.UTC(2026, 11, 15);
    const { prompts, teller: t } = await replayDay();
    expect(Object.values(DAY.counts).reduce((n, count) => n + count, 0)).toBe(193);
    expect(changes()).toHaveLength(193);
    expect(prompts).toHaveLength(50);
    for (const prompt of prompts) expect(lineWords(prompt).some((word) => word !== 'ALSO')).toBe(true);
    // An answer to a request the owner tracks wakes it; the one they do not track rides along.
    const answerLines = prompts.flatMap((prompt) => prompt.split('\n').filter((line) => / request · .*answered by main/.test(line)));
    expect(answerLines.map((line) => lineWords(line)[0])).toEqual(['ANSWERED', 'ANSWERED', 'ALSO']);
    // Told: named in a message that was delivered. The rest came after the last waking change, and wait for the next.
    const delivered = new Set(rows().filter((row) => row.status === 'delivered').map((row) => row.id));
    const [toldRows, untold] = [changes().filter((c) => c.told_at !== null), changes().filter((c) => c.told_at === null)];
    expect(toldRows.every((c) => c.message_id !== null && delivered.has(c.message_id))).toBe(true);
    expect(toldRows).toHaveLength(185);
    expect(untold.map((c) => c.what).sort()).toEqual(['closed', 'closed', 'closed', 'closed', 'edited', 'edited', 'ruled', 'ruled']);
    expect(t.untoldSince()).toBeNull();
  });
});

/** The word that starts each numbered line of a message: what woke it, or ALSO. */
const lineWords = (text: string): string[] => [...text.matchAll(/^\d+\. (\S+) /gm)].map((match) => match[1]);

/** Record `what` on item `id`, found `now`, with what is kept of the item then: nothing once it closed. */
function item(id: string, what: DbAttentionChange['what'], { waits = true, detail = null }: { waits?: boolean; detail?: string | null } = {}): void {
  const title = `About ${id}`;
  const seen = { kind: 'item' as const, item_id: id, title, state: JSON.stringify({ asked: 0, answers: 0, waits }) };
  const gone = what === 'closed';
  recordComparison(db, SHOP, {
    changes: [{ kind: 'item', itemId: id, itemKind: 'decision', what, detail, title }],
    put: gone ? [] : [seen],
    remove: gone ? [seen] : [],
  }, now);
}

/** Record a Stuck item's change (Spec 2294), found `now`, for a cause that began at `since`. */
function stuck(agent: string, what: 'appeared' | 'cause' | 'cleared', since = now): void {
  const id = `stuck.builder.${agent}`;
  const title = `builder ${agent}`;
  const seen = { kind: 'stuck' as const, item_id: id, title, state: JSON.stringify({ cause: what === 'cause' ? 'messages-held' : 'asks', since }) };
  const gone = what === 'cleared';
  recordComparison(db, SHOP, {
    changes: [{ kind: 'stuck', itemId: id, itemKind: null, what, detail: JSON.stringify(gone ? { since } : { since, why: 'Asks permission to run a command' }), title }],
    put: gone ? [] : [seen],
    remove: gone ? [seen] : [],
  }, now);
}

/** Record a change to the workspace's own list. */
function whole(what: DbAttentionChange['what'], detail: string | null): void {
  recordComparison(db, SHOP, {
    changes: [{ kind: 'workspace', itemId: '', itemKind: null, what, detail, title: '' }],
    put: [{ kind: 'workspace', item_id: '', title: '', state: JSON.stringify({ file: what === 'unreadable' ? 'unreadable' : 'read', items: true }) }],
    remove: [],
  }, now);
}

describe('Issue #2448 — what wakes the Machine Manager, and what rides along', () => {
  it.each<[string, () => void]>([
    ['an item closed', () => item('main-1', 'closed')],
    ['an item ruled with a listed word only', () => item('main-1', 'ruled', { waits: false, detail: 'yes' })],
    ['an item edited', () => item('main-1', 'edited')],
    ['an item answered', () => item('main-1', 'answered', { detail: 'main' })],
    ['a question asked', () => item('main-1', 'asked')],
    ['a Stuck item cleared', () => stuck('spir-1', 'cleared')],
    ['a request sent', () => request('request.0000000a', 'sent', false)],
    ['an answer to a request the owner does not track', () => request('request.0000000a', 'answered', false, true)],
    ['an answer to a tracked request the owner has replied to since', () => request('request.0000000a', 'answered', true, false)],
    ['a request replied to', () => request('request.0000000a', 'replied', false)],
    ['a request ended', () => request('request.0000000a', 'ended', false)],
    // Kinds the issue does not name ride too.
    ['an item filed that does not wait on the person', () => item('main-1', 'filed', { waits: false })],
    ['a request tracked', () => request('request.0000000a', 'tracked', true)],
    ['a Stuck item stuck now for another reason', () => stuck('spir-1', 'cause')],
    ['a workspace looked at for the first time', () => whole('first', JSON.stringify({ open: 3, waiting: 2 }))],
    ['a Decisions file that cannot be read', () => whole('unreadable', 'it is too large')],
    ['a Decisions file that can be read again', () => whole('readable', null)],
  ])('%s, alone, writes no message, and is not taken for nobody listening', async (_what, record) => {
    const h = teller();
    h.end.listening = true;
    record();
    for (let i = 0; i < 24; i++) await h.tick(ATTENTION_MESSAGE_SPACING_MS / 2);
    expect(rows()).toEqual([]);
    expect(told()).toEqual([]);
    expect(h.t.untoldSince()).toBeNull();
  });

  it.each<[string, string, number, () => void]>([
    ['an item newly waiting on the owner', 'WAITING', ATTENTION_GATHER_MS, () => item('main-1', 'filed')],
    ["a ruling in the owner's own words", 'WORDS', ATTENTION_GATHER_MS, () => item('main-1', 'worded', { waits: false, detail: 'Not before Friday.' })],
    ['an answer to a request the owner tracks', 'ANSWERED', ATTENTION_GATHER_MS, () => request('request.0000000a', 'answered', true, true)],
    ['a Stuck item still stuck after the short time', 'STUCK', STUCK_STILL_MS, () => stuck('spir-1', 'appeared')],
  ])('%s wakes the Machine Manager, its line marked %s, once %i ms have passed', async (_what, word, after, record) => {
    const h = teller();
    h.end.listening = true;
    record();
    const at = now;
    while (now + ATTENTION_GATHER_MS < at + after) await h.tick();
    expect(rows()).toEqual([]);
    await h.tick();
    expect(h.end.prompts.map(lineWords)).toEqual([[word]]);
    await h.tick();
    expect(told()).toHaveLength(1);
  });

  it('riding changes wait untold, then are carried in the next waking message, after it, and told with it', async () => {
    const h = teller();
    h.end.listening = true;
    item('main-1', 'closed');
    request('request.0000000a', 'answered', false);
    stuck('spir-1', 'appeared');
    now += 30_000;
    stuck('spir-1', 'cleared', now - 30_000);
    for (let i = 0; i < 20; i++) await h.tick(ATTENTION_MESSAGE_SPACING_MS / 2);
    expect(rows()).toEqual([]);
    item('main-2', 'filed');
    await h.tick();
    const [message] = h.end.prompts;
    expect(lineWords(message)).toEqual(['WAITING', 'ALSO', 'ALSO', 'ALSO']);
    expect(message).toMatch(/^1\. WAITING \[\w+\] shop · decision main-2 · filed, waits on the person: "About main-2"$/m);
    expect(message).toMatch(/^2\. ALSO \[\w+\] shop · stuck since \S+ · builder spir-1 · appeared: Asks permission to run a command, then cleared$/m);
    expect(message).toMatch(/^3\. ALSO \[\w+\] shop · decision main-1 · closed: "About main-1"$/m);
    await h.tick();
    expect(told()).toEqual(['main-1', 'request.0000000a', 'stuck.builder.spir-1', 'stuck.builder.spir-1', 'main-2']);
  });

  it('a Stuck item that clears inside the time wakes nobody', async () => {
    const h = teller();
    h.end.listening = true;
    stuck('spir-1', 'appeared');
    const since = now;
    await h.tick(STUCK_STILL_MS - 15_000);
    stuck('spir-1', 'cleared', since);
    for (let i = 0; i < 20; i++) await h.tick(ATTENTION_MESSAGE_SPACING_MS / 2);
    expect(rows()).toEqual([]);
    expect(h.t.untoldSince()).toBeNull();
  });

  it('a Stuck item that cleared and came back is timed from its return', async () => {
    const h = teller();
    h.end.listening = true;
    stuck('spir-1', 'appeared');
    const first = now;
    now += 30_000;
    stuck('spir-1', 'cleared', first);
    now += 60_000;
    stuck('spir-1', 'appeared');
    const back = now;
    while (now + ATTENTION_GATHER_MS < back + STUCK_STILL_MS) await h.tick();
    expect(rows()).toEqual([]);
    await h.tick();
    expect(h.end.prompts.map(lineWords)).toEqual([['STUCK']]);
    expect(h.end.prompts[0]).toContain('appeared: Asks permission to run a command, then cleared, then appeared: ');
  });

  it('a Stuck item not yet past its time is in no message, and wakes one of its own when it is', async () => {
    const h = teller();
    h.end.listening = true;
    stuck('spir-1', 'appeared');
    const at = now;
    now += 10_000;
    item('main-1', 'filed');
    await h.tick();
    expect(h.end.prompts.map(lineWords)).toEqual([['WAITING']]);
    expect(h.end.prompts[0]).not.toContain('spir-1');
    while (now < at + STUCK_STILL_MS) await h.tick();
    expect(h.end.prompts.map(lineWords)).toEqual([['WAITING'], ['STUCK']]);
  });

  it('a held message is rewritten when a Stuck item in it comes to wake', async () => {
    const h = teller();
    stuck('spir-1', 'appeared');
    const at = now;
    now += 10_000;
    item('main-1', 'filed');
    await h.tick();
    expect(lineWords(held()[0].body)).toEqual(['WAITING']);
    expect(h.t.untoldSince()).toBe(at + 10_000);
    while (now < at + STUCK_STILL_MS) await h.tick();
    expect(held()).toHaveLength(1);
    expect(lineWords(held()[0].body)).toEqual(['STUCK', 'WAITING']);
  });

  it('an item filed and closed before any message is told once, as it ended, in the next message', async () => {
    const h = teller();
    h.end.listening = true;
    item('main-1', 'filed');
    now += 3000;
    item('main-1', 'closed');
    for (let i = 0; i < 4; i++) await h.tick(ATTENTION_MESSAGE_SPACING_MS / 2);
    expect(rows()).toEqual([]);
    item('main-2', 'filed');
    await h.tick();
    await h.tick(10 * ATTENTION_MESSAGE_SPACING_MS);
    expect(h.end.prompts).toHaveLength(1);
    expect(h.end.prompts[0]).toMatch(/^2\. ALSO \[\w+\] shop · decision main-1 · filed, then closed: "About main-1"$/m);
    expect(told()).toEqual(['main-1', 'main-1', 'main-2']);
  });

  it('a held message whose waking change was overtaken is withdrawn, and the change rides with the next', async () => {
    const h = teller();
    item('main-1', 'filed');
    await h.tick();
    const [first] = held();
    now += 1000;
    item('main-1', 'ruled', { waits: false, detail: 'yes' });
    await h.tick();
    expect(mailbox.getById(db, first.id)?.status).toBe('dismissed');
    expect(held()).toEqual([]);
    expect(changes().map((c) => [c.message_id, c.told_at])).toEqual([[null, null], [null, null]]);
    expect(h.state.logs.at(-1)).toBe('INFO [attention] the held message to the Machine Manager is withdrawn: no change in it wakes the Machine Manager any more, so its changes ride along with the next');

    h.end.listening = true;
    item('main-2', 'filed');
    await h.tick();
    expect(h.end.prompts.map(lineWords)).toEqual([['WAITING', 'ALSO']]);
    expect(h.end.prompts[0]).toContain('· decision main-1 · filed, then ruled `yes`: "About main-1"');
  });

  it('a held message waits for a newer waking change to gather, as for any newer change', async () => {
    const h = teller();
    item('main-1', 'filed');
    await h.tick();
    const [first] = held();
    item('main-2', 'filed');
    await h.tick(ATTENTION_GATHER_MS - 1000);
    expect(held()).toEqual([first]);
    await h.tick(1000);
    expect(held()[0].id).not.toBe(first.id);
    expect(lineWords(held()[0].body)).toEqual(['WAITING', 'WAITING']);
  });

  it('a held message is rewritten for a riding change newer than it, so it is up to date when delivered', async () => {
    const h = teller();
    item('main-1', 'filed');
    item('main-2', 'filed');
    await h.tick();
    const [first] = held();
    item('main-2', 'ruled', { waits: false, detail: 'no' });
    await h.tick();
    expect(held()[0].id).not.toBe(first.id);
    expect(held()[0].body).toContain('· decision main-2 · filed, then ruled `no`: "About main-2"');
    expect(lineWords(held()[0].body)).toEqual(['WAITING', 'ALSO']);
  });

  it("a receiver's own list: a kind not on it rides", async () => {
    const h = teller({ waking: ['stuck'] });
    h.end.listening = true;
    item('main-1', 'filed');
    for (let i = 0; i < 10; i++) await h.tick(ATTENTION_MESSAGE_SPACING_MS / 2);
    expect(rows()).toEqual([]);
    stuck('spir-1', 'appeared');
    await h.tick(STUCK_STILL_MS);
    expect(h.end.prompts.map(lineWords)).toEqual([['STUCK', 'ALSO']]);
  });
});
