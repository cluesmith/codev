/**
 * Spec 2296: when Tower writes its message of Attention changes to the Machine Manager, what it replaces, and
 * what counts as told. The inbox, the changes and the delivery through the gate are the real ones, on a real
 * `global.db` schema in a temporary folder; the clock, the rules and the terminal are the test's.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordComparison } from '../db/attention-changes.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import type { DbAttentionChange, DbMailbox } from '../db/types.js';
import type { WaitingNow } from '../servers/attention/message.js';
import type { NotificationRules } from '../servers/attention/rules.js';
import { ATTENTION_GATHER_MS, ATTENTION_MESSAGE_KEY, ATTENTION_MESSAGE_SPACING_MS, AttentionTeller, type AttentionTellerDeps } from '../servers/attention/tell.js';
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

/** Record a change Tower found `now`, with the item as it was then compared. */
function found(id: string, what: DbAttentionChange['what'] = 'filed', waits = false): void {
  const title = `About ${id}`;
  recordComparison(db, SHOP, {
    changes: [{ kind: 'item', itemId: id, itemKind: 'decision', what, detail: null, title }],
    put: [{ kind: 'item', item_id: id, title, state: JSON.stringify({ asked: 0, answers: 0, waits }) }],
    remove: [],
  }, now);
}

/** Spec 2299: record request `id` as Tower compared it `now`, tracked or not, and what happened to it. */
function request(id: string, what: DbAttentionChange['what'], tracked: boolean): void {
  const title = `About ${id}`;
  const state = { asked: 1, answers: 1, waits: false, ...(tracked ? { tracked: now } : {}) };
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
    found('main-1');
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
