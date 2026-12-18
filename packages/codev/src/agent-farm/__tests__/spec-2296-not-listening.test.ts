/**
 * Spec 2296: Tower's own notification, that the Machine Manager is not listening: when it is sent, that it is
 * sent once until a message has been delivered, and that the limit only delays it. The changes, the message
 * that waits in the inbox, and the notifications are the real ones on a real `global.db` schema in a temporary
 * folder; the clock and the rules are the test's. Each look is a tick of Tower's timer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordComparison } from '../db/attention-changes.js';
import { dismissHeldWithKey } from '../db/mailbox.js';
import { recordNotification, towerNotificationStands, waitingFor } from '../db/notifications.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { DbNotification } from '../db/types.js';
import { ATTENTION_TICK_MS } from '../servers/attention/comparer.js';
import { NOT_LISTENING_MS, NOT_LISTENING_TEXT, NotListening, WATCHED_MS, type NotListeningDeps } from '../servers/attention/not-listening.js';
import type { NotificationRules } from '../servers/attention/rules.js';
import { ATTENTION_MESSAGE_KEY, AttentionTeller } from '../servers/attention/tell.js';
import { MACHINE_MANAGER_WAKING } from '../servers/attention/wake.js';
import { NotificationService } from '../servers/notifications.js';

const MINUTE = 60_000;
const RULE: NotificationRules = { state: 'text', text: 'Notify me of everything.', cut: false };

let tmpDir: string;
let db: Database.Database;
let now: number;
let start: number;

beforeEach(() => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2296-not-listening-')));
  db = new Database(path.join(tmpDir, 'global.db'));
  db.exec(GLOBAL_SCHEMA);
  start = now = Date.UTC(2026, 11, 14, 18);
});
afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** Record a change Tower found `now`. */
function found(id: string): void {
  const title = `About ${id}`;
  recordComparison(db, '/w/shop', {
    changes: [{ kind: 'item', itemId: id, itemKind: 'decision', what: 'filed', detail: null, title }],
    put: [{ kind: 'item', item_id: id, title, state: JSON.stringify({ asked: 0, answers: 0, waits: true }) }],
    remove: [],
  }, now);
}

/** Spec 2299: record that the person tracked request `id`, found `now`. */
function tracked(id: string): void {
  const title = `About ${id}`;
  recordComparison(db, '/w/shop', {
    changes: [{ kind: 'request', itemId: id, itemKind: null, what: 'tracked', detail: null, title }],
    put: [{ kind: 'request', item_id: id, title, state: JSON.stringify({ asked: 1, answers: 1, waits: false, tracked: now }) }],
    remove: [],
  }, now);
}

/** A run of Tower whose Machine Manager gets no message. Another one on the same database is a restart. */
function tower(rules: NotificationRules = RULE, over: Partial<NotListeningDeps> = {}) {
  const state = { rules, read: vi.fn(), logs: [] as string[] };
  const readRules = async (): Promise<NotificationRules> => (state.read(), state.rules);
  const log = (level: string, message: string): void => void state.logs.push(`${level} ${message}`);
  const teller = new AttentionTeller({
    db: () => db, now: () => now, waking: MACHINE_MANAGER_WAKING, rules: async () => state.rules, names: () => (workspacePath) => workspacePath, terminalId: () => null, deliver: () => {}, heldChanged: () => {}, log: () => {},
  });
  const service = new NotificationService({
    db: () => db, now: () => now, running: () => [], decisions: async () => [],
    threads: () => { throw new Error('no workspace is read'); },
    stuck: async () => { throw new Error('no workspace is read'); },
    names: () => (workspacePath) => workspacePath, managerState: () => 'stopped', setting: () => ({ on: true }), announce: () => {}, log: () => {},
  });
  const notListening = new NotListening({
    now: () => now, rules: readRules, stands: () => towerNotificationStands(db), send: (text) => service.record({ text, from: 'tower' }), log, ...over,
  });
  /** One tick: the message to the Machine Manager, then the look. */
  const tick = async (): Promise<void> => {
    now += ATTENTION_TICK_MS;
    await teller.tell(() => ({ count: 1, unreadable: [] }));
    await notListening.look({ since: teller.untoldSince(), trackedSince: () => teller.trackedUntoldSince() });
  };
  /** Tick until `at`, the last tick falling on it. */
  const until = async (at: number): Promise<void> => {
    while (now < at) await tick();
  };
  return { state, tick, until };
}

const sent = (): DbNotification[] => db.prepare("SELECT * FROM notifications WHERE sender = 'tower' ORDER BY rowid").all() as DbNotification[];
/** The held message reaches the Machine Manager's prompt. */
const deliverHeld = (): void => void expect(db.prepare("UPDATE mailbox SET status = 'delivered', resolved_at = ? WHERE status = 'held'").run(now).changes).toBe(1);

describe('Spec 2296 — Tower says that the Machine Manager is not listening', () => {
  it('once a change has waited 15 minutes, not at 14, and once only', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + 14 * MINUTE);
    expect(sent()).toEqual([]);
    await t.until(start + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await t.tick();
    expect(sent()).toEqual([expect.objectContaining({ at: start + NOT_LISTENING_MS, sender: 'tower', title: 'Codev', text: NOT_LISTENING_TEXT, workspace_path: null, item_id: null, ended_at: null })]);
    // Later changes and hours add no second.
    found('main-2');
    await t.until(start + 3 * 60 * MINUTE);
    expect(sent()).toHaveLength(1);
    expect(t.state.read).toHaveBeenCalledTimes(1);
  });

  it('a delivered message ends it, so that no browser is given it any more, and allows the next', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + 20 * MINUTE);
    expect(waitingFor(db, 'laptop-0001', 'browser-tab', now)).toHaveLength(1);
    deliverHeld();
    await t.tick();
    expect(sent().map((row) => row.ended_at)).toEqual([now]);
    expect(waitingFor(db, 'laptop-0001', 'browser-tab', now)).toEqual([]);

    // With nothing untold there is nothing to say, however long it takes.
    await t.until(now + 60 * MINUTE);
    expect(sent()).toHaveLength(1);
    found('main-2');
    const again = now;
    await t.until(again + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    expect(sent()).toHaveLength(1);
    await t.tick();
    expect(sent().map((row) => [row.at, row.ended_at === null])).toEqual([[start + NOT_LISTENING_MS, false], [again + NOT_LISTENING_MS, true]]);
  });

  it('a message the person dismissed does not end it: nobody listened', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + 20 * MINUTE);
    dismissHeldWithKey(db, null, ATTENTION_MESSAGE_KEY, now);
    await t.tick();
    expect(sent().map((row) => row.ended_at)).toEqual([null]);
    found('main-2');
    await t.until(now + 20 * MINUTE);
    expect(sent()).toHaveLength(1);
  });

  it('a message delivered just before the look counts, though no tick has settled it', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    deliverHeld();
    await t.tick();
    expect(sent()).toEqual([]);
  });

  it('with no rule it says nothing; a rule written later is found within a minute', async () => {
    const t = tower({ state: 'none' });
    found('main-1');
    await t.until(start + 30 * MINUTE);
    expect(sent()).toEqual([]);
    // It does not read the rules at every tick for that.
    expect(t.state.read).toHaveBeenCalledTimes(16);
    t.state.rules = RULE;
    await t.until(now + MINUTE);
    expect(sent()).toHaveLength(1);
  });

  it('with no rule, a change to a tracked request needs none: sent once it has waited, counted from it (Spec 2299)', async () => {
    const t = tower({ state: 'none' });
    found('main-1');
    await t.until(start + 10 * MINUTE);
    tracked('request.0000000a');
    const trackedAt = now;
    await t.until(start + NOT_LISTENING_MS + 2 * MINUTE);
    expect(sent()).toEqual([]);
    await t.until(trackedAt + NOT_LISTENING_MS + MINUTE);
    expect(sent()).toHaveLength(1);
  });

  it('rules that cannot be read are not taken for none', async () => {
    const t = tower({ state: 'unreadable', reason: 'EACCES' });
    found('main-1');
    await t.until(start + NOT_LISTENING_MS);
    expect(sent()).toHaveLength(1);
  });

  it('refused by the limit, it is sent at the time the refusal names, and logged once', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + 10 * MINUTE);
    const full = now;
    for (let i = 0; i < 10; i++) {
      expect(recordNotification(db, { id: `n${i}`, at: full, sender: 'manager', workspace_path: null, item_id: null, title: 'x', text: 'x' })).toEqual({ recorded: true });
    }
    await t.until(full + 10 * MINUTE - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await t.tick();
    expect(sent().map((row) => row.at)).toEqual([full + 10 * MINUTE]);
    expect(t.state.read).toHaveBeenCalledTimes(2);
    expect(t.state.logs).toEqual([
      'WARN [attention] the Machine Manager is not listening, and the limit on notifications does not allow saying so before 2026-12-14T18:20:00.000Z',
    ]);
  });

  it('a refusal for any other reason is a fault, and is thrown', async () => {
    const t = tower(RULE, { send: async () => ({ ok: false, message: 'The text has no words in it.' }) });
    found('main-1');
    await t.until(start + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    await expect(t.tick()).rejects.toThrow('was refused: The text has no words in it.');
  });
});

describe('Spec 2296 — and a break in the watch', () => {
  let running: ReturnType<typeof tower>;

  it('after a restart it is not sent again', async () => {
    found('main-1');
    await tower().until(start + 20 * MINUTE);
    expect(sent()).toHaveLength(1);
    await tower().until(now + 60 * MINUTE);
    expect(sent()).toHaveLength(1);
  });

  it('a restart in between does not start the 15 minutes again', async () => {
    found('main-1');
    await tower().until(start + 10 * MINUTE);
    await tower().until(start + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await tower().until(start + NOT_LISTENING_MS + WATCHED_MS + ATTENTION_TICK_MS);
    expect(sent()).toHaveLength(1);
  });

  it.each<[string, () => ReturnType<typeof tower>]>([
    ['Tower was down', () => tower()],
    ['the computer slept, or the Machine Manager was off', () => running],
  ])('%s for hours: an old change gets time to be told first', async (_what, after) => {
    running = tower();
    found('main-1');
    await running.until(start + 5 * MINUTE);
    now += 8 * 60 * MINUTE;
    const t = after();
    await t.until(now + MINUTE);
    expect(sent()).toEqual([]);
    deliverHeld();
    await t.until(now + 10 * MINUTE);
    expect(sent()).toEqual([]);
  });

  it('and is told about after two minutes when nobody listens then either', async () => {
    const t = tower();
    found('main-1');
    await t.until(start + 5 * MINUTE);
    now += 8 * 60 * MINUTE;
    await t.tick();
    const back = now;
    await t.until(back + WATCHED_MS - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await t.tick();
    expect(sent()).toHaveLength(1);
  });

  it('a clock set back while it waits for the limit does not hold it for as long as the clock was ahead', async () => {
    const t = tower(RULE, { send: vi.fn(async () => ({ ok: false as const, message: 'full', retryAt: now + 10 * MINUTE })) });
    found('main-1');
    await t.until(start + NOT_LISTENING_MS);
    expect(t.state.read).toHaveBeenCalledTimes(1);
    now -= 24 * 60 * MINUTE;
    await t.until(now + WATCHED_MS + 2 * ATTENTION_TICK_MS);
    expect(t.state.read).toHaveBeenCalledTimes(2);
  });
});

describe('Issue #2448 — changes that ride along wait untold by design', () => {
  /** Record that item `id` was edited, found `now`: a change that rides along. */
  function edited(id: string): void {
    const title = `About ${id}`;
    recordComparison(db, '/w/shop', {
      changes: [{ kind: 'item', itemId: id, itemKind: 'decision', what: 'edited', detail: null, title }],
      put: [{ kind: 'item', item_id: id, title, state: JSON.stringify({ asked: 0, answers: 1, waits: true }) }],
      remove: [],
    }, now);
  }

  it('hours of them say nothing; a waking change after them is timed from when it was found', async () => {
    const t = tower();
    edited('main-1');
    await t.until(start + 3 * 60 * MINUTE);
    expect(sent()).toEqual([]);
    const at = now;
    found('main-2');
    await t.until(at + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await t.tick();
    expect(sent()).toHaveLength(1);
  });

  it('with no rule, a change to a tracked request alone says nothing; it counts once a waking change is due', async () => {
    const t = tower({ state: 'none' });
    tracked('request.0000000a');
    await t.until(start + 3 * 60 * MINUTE);
    expect(sent()).toEqual([]);
    const at = now;
    found('main-1');
    await t.until(at + NOT_LISTENING_MS - ATTENTION_TICK_MS);
    expect(sent()).toEqual([]);
    await t.tick();
    expect(sent()).toHaveLength(1);
  });
});
