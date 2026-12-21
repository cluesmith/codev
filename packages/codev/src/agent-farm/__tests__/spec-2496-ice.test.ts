/**
 * Spec 2496: the owner's times on ice, stored beside the Attention log's stays. Real files' text through
 * the real log writer, on a temporary database with the real schema.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { keepForRemovedWorkspace, recordList } from '../db/attention-log.js';
import {
  claimDueIce,
  dueIce,
  endAnswered,
  iceItems,
  iceNow,
  icePeriods,
  uniceItems,
  type IceEvent,
} from '../db/attention-ice.js';
import { loggedList } from '../servers/decisions/logged-list.js';

const WS = '/w/shop';
const DAY = 86_400_000;

let db: Database.Database;
let clock: number;
let saved: IceEvent[][];
const save = (events: readonly IceEvent[]) => { saved.push([...events]); };

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  clock = 0;
  saved = [];
});

afterEach(() => db.close());

const item = (id: string, body = 'Body.', ruling = '') => `### ${id} · About ${id}\n\n${body}\n\n**Your word:** \`yes\` / \`no\`${ruling ? `\n${ruling}` : ''}\n`;

/** Record a file holding `items` a second after the last; its time. */
function record(items: string[]): number {
  clock += 1000;
  recordList(db, WS, loggedList(`## Open\n\n${items.join('\n')}\n## Ruled\n\n`), { now: clock });
  return clock;
}

const ice = (ids: string[], until: number | null = null, now = clock) => iceItems(db, { workspacePath: WS, ids, until, now }, save);
const onIce = (now = clock) => [...iceNow(db, WS, now).keys()];
const endings = (id: string) => icePeriods(db, WS, id).map((p) => p.endedBy);

describe('Spec 2496 — putting items on ice', () => {
  it('records each id and hands its lines to save once, in one call', () => {
    record([item('web-4'), item('web-5')]);
    const result = ice(['web-4', 'web-5'], clock + DAY);
    expect(result).toEqual({ ok: true, outcomes: new Map([['web-4', 'recorded'], ['web-5', 'recorded']]) });
    expect(saved).toEqual([[{ kind: 'on', itemId: 'web-4', until: clock + DAY }, { kind: 'on', itemId: 'web-5', until: clock + DAY }]]);
    expect(onIce()).toEqual(['web-4', 'web-5']);
    expect(iceNow(db, WS, clock).get('web-4')).toEqual({ since: clock, until: clock + DAY });
  });

  it('a repeat records and saves nothing', () => {
    record([item('web-4')]);
    ice(['web-4']);
    saved = [];
    expect(ice(['web-4'])).toEqual({ ok: true, outcomes: new Map([['web-4', 'already']]) });
    expect(saved).toEqual([]);
    expect(icePeriods(db, WS, 'web-4')).toHaveLength(1);
  });

  it('a batch with an id not yet recorded writes nothing, a valid id before it included', () => {
    record([item('web-4')]);
    expect(ice(['web-4', 'web-9'])).toEqual({ ok: false, unsettled: 'web-9' });
    expect(saved).toEqual([]);
    expect(onIce()).toEqual([]);
  });

  it('a save that throws undoes the whole batch', () => {
    record([item('web-4'), item('web-5')]);
    expect(() => iceItems(db, { workspacePath: WS, ids: ['web-4', 'web-5'], until: null, now: clock }, () => { throw new Error('inbox full'); }))
      .toThrow('inbox full');
    expect(onIce()).toEqual([]);
    expect(icePeriods(db, WS, 'web-4')).toEqual([]);
  });

  it('refuses an id under ## Open twice, and never shows such an id on ice', () => {
    record([item('web-4'), item('web-4', 'Other.')]);
    expect(ice(['web-4'])).toEqual({ ok: false, unsettled: 'web-4' });
  });

  it('a park after the date came but before the sweep claims the old record first, with its line', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    saved = [];
    const later = clock + 1000;
    expect(onIce(later)).toEqual([]);
    expect(ice(['web-4'], null, later)).toEqual({ ok: true, outcomes: new Map([['web-4', 'recorded']]) });
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'date' }, { kind: 'on', itemId: 'web-4', until: null }]]);
    expect(endings('web-4')).toEqual(['date', null]);
  });
});

describe('Spec 2496 — what takes an item off ice', () => {
  it('Bring back ends it once, with one line', () => {
    record([item('web-4')]);
    ice(['web-4']);
    saved = [];
    expect(uniceItems(db, { workspacePath: WS, ids: ['web-4'], now: clock }, save)).toEqual(['web-4']);
    expect(uniceItems(db, { workspacePath: WS, ids: ['web-4'], now: clock }, save)).toEqual([]);
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'owner' }]]);
    expect(onIce()).toEqual([]);
  });

  it('its date takes it off in every read at once; the sweep claims it once', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    expect(onIce(clock + 499)).toEqual(['web-4']);
    expect(onIce(clock + 500)).toEqual([]);
    saved = [];
    const due = dueIce(db, clock + 500);
    expect(due.map((d) => d.itemId)).toEqual(['web-4']);
    expect(claimDueIce(db, due[0], save)).toBe(true);
    expect(claimDueIce(db, due[0], save)).toBe(false);
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'date' }]]);
    expect(dueIce(db, clock + DAY)).toEqual([]);
  });

  it('a Bring back racing the date: only one of them ends it', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    const due = dueIce(db, clock + 600);
    saved = [];
    // After the date it is no longer on ice: Bring back claims it as its date did, with that line, and the sweep finds it gone.
    expect(uniceItems(db, { workspacePath: WS, ids: ['web-4'], now: clock + 600 }, save)).toEqual([]);
    expect(claimDueIce(db, due[0], save)).toBe(false);
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'date' }]]);
    expect(icePeriods(db, WS, 'web-4')).toMatchObject([{ endedBy: 'date', endedAt: clock + 500 }]);
  });

  it('a ruling after the date but before the sweep: the date ended it, and its line is the date\'s', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    saved = [];
    expect(endAnswered(db, { workspacePath: WS, itemId: 'web-4', now: clock + 600 }, save)).toBe(false);
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'date' }]]);
    expect(icePeriods(db, WS, 'web-4')).toMatchObject([{ endedBy: 'date', endedAt: clock + 500 }]);
    expect(dueIce(db, clock + DAY)).toEqual([]);
  });

  it('a word written by hand after the date: recorded as ended by its date, with no line', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    saved = [];
    const iced = clock;
    record([item('web-4', 'Body.', '`yes`')]);
    expect(icePeriods(db, WS, 'web-4')).toMatchObject([{ endedBy: 'date', endedAt: iced + 500 }]);
    expect(saved).toEqual([]);
  });

  it('the rule route\'s claim ends it as answered, with its line', () => {
    record([item('web-4')]);
    ice(['web-4']);
    saved = [];
    expect(endAnswered(db, { workspacePath: WS, itemId: 'web-4', now: clock }, save)).toBe(true);
    expect(saved).toEqual([[{ kind: 'off', itemId: 'web-4', endedBy: 'answered' }]]);
    expect(endings('web-4')).toEqual(['answered']);
  });

  it('closing ends it for good: a stay the log reopens with the same text is not on ice', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + DAY);
    record([]);
    expect(endings('web-4')).toEqual(['closed']);
    record([item('web-4')]);
    expect(onIce()).toEqual([]);
    // Closed before its date: the sweep never claims it.
    expect(dueIce(db, clock + 2 * DAY)).toEqual([]);
  });

  it('a new stay under the same id is not on ice', () => {
    record([item('web-4')]);
    ice(['web-4']);
    record([]);
    record([item('web-4', 'A new text.')]);
    expect(onIce()).toEqual([]);
  });

  it('a word written by hand ends it as answered, with no line', () => {
    record([item('web-4')]);
    ice(['web-4']);
    saved = [];
    record([item('web-4', 'Body.', '`yes`')]);
    expect(endings('web-4')).toEqual(['answered']);
    expect(saved).toEqual([]);
  });

  it('an edit of the item keeps it on ice', () => {
    record([item('web-4')]);
    ice(['web-4']);
    record([item('web-4', 'Rewritten body.')]);
    expect(onIce()).toEqual(['web-4']);
  });

  it('a later duplicate of the id hides it from what is on ice, and keeps its record', () => {
    record([item('web-4')]);
    ice(['web-4']);
    record([item('web-4'), item('web-4', 'Other.')]);
    expect(onIce()).toEqual([]);
    expect(endings('web-4')).toEqual([null]);
    record([item('web-4')]);
    expect(onIce()).toEqual(['web-4']);
  });
});

describe('Spec 2496 — ice where the log moves', () => {
  it('a removed workspace keeps its times on ice as history, owed to nobody', () => {
    record([item('web-4')]);
    ice(['web-4'], clock + 500);
    keepForRemovedWorkspace(db, WS, { name: 'shop', now: clock, id: 'gone' });
    expect(icePeriods(db, 'removed:gone', 'web-4')).toHaveLength(1);
    expect(dueIce(db, clock + DAY)).toEqual([]);
    expect(iceNow(db, WS, clock)).toEqual(new Map());
  });

  it('a respelled path carries its times on ice with the stays', () => {
    record([item('web-4')]);
    ice(['web-4']);
    // What path canonicalization does to the log (canonicalize-workspace-paths.ts lists attention_item).
    db.prepare('UPDATE attention_item SET workspace_path = ? WHERE workspace_path = ?').run('/w/Shop', WS);
    expect([...iceNow(db, '/w/Shop', clock).keys()]).toEqual(['web-4']);
  });
});
