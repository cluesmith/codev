/**
 * Spec 2496: the owner's times on ice, every read and write of `attention_item_ice`. A record belongs to
 * one stay of an item in the Attention log (`attention_item`), so an edit of the item keeps it and a new
 * stay under the same id does not. An item is **on ice now** when its one open stay has a record not
 * ended whose date, if it has one, has not come. Each function takes the database explicitly, and
 * `workspacePath` is a key the caller has already canonicalized, as in `db/attention-log.ts`.
 *
 * The lines to the item's architect are the caller's: each write that changes something hands its
 * events to `save` inside its own transaction, so a line that cannot be saved undoes the write.
 */

import type Database from 'better-sqlite3';
import { REMOVED_KEY_PREFIX } from './attention-log.js';
import type { IceEndedBy } from './types.js';

/** What changed, for the line it gives the item's architect. */
export type IceEvent =
  | { kind: 'on'; itemId: string; until: number | null }
  | { kind: 'off'; itemId: string; endedBy: Exclude<IceEndedBy, 'closed'> };

/** Saves the lines of `events`; called inside the transaction that records them. Throws to undo it. */
export type IceSave = (events: readonly IceEvent[]) => void;

/** An item on ice now. */
export interface IceNow {
  /** Epoch ms. */
  since: number;
  /** Epoch ms; null: until the owner says. */
  until: number | null;
}

/** One time on ice, as `show` and `history` print it. */
export interface IcePeriodRow extends IceNow {
  endedAt: number | null;
  endedBy: IceEndedBy | null;
}

interface OpenRecord {
  id: number;
  until: number | null;
}

function openStays(db: Database.Database, workspacePath: string, itemId: string): number[] {
  return (db
    .prepare('SELECT id FROM attention_item WHERE workspace_path = ? AND item_id = ? AND left_at IS NULL ORDER BY id')
    .all(workspacePath, itemId) as Array<{ id: number }>).map((row) => row.id);
}

function openRecord(db: Database.Database, stay: number): OpenRecord | undefined {
  return db.prepare('SELECT id, until FROM attention_item_ice WHERE item = ? AND ended_at IS NULL').get(stay) as OpenRecord | undefined;
}

/** Whether a record not ended is on ice at `now`: its date, if any, has not come. */
function holds(record: Pick<OpenRecord, 'until'>, now: number): boolean {
  return record.until === null || record.until > now;
}

/** End a record not yet ended; whether this call ended it. */
function end(db: Database.Database, record: number, at: number, by: IceEndedBy): boolean {
  return db
    .prepare('UPDATE attention_item_ice SET ended_at = ?, ended_by = ? WHERE id = ? AND ended_at IS NULL')
    .run(at, by, record).changes === 1;
}

/** The outcome of a park: each id recorded or already on ice, or the first id with no single open stay. */
export type IceItemsResult =
  | { ok: true; outcomes: Map<string, 'recorded' | 'already'> }
  | { ok: false; unsettled: string };

/**
 * Put `ids` on ice from `now` until `until` (null: until the owner says), all or nothing. Each id must have
 * exactly one open stay; the first that has not is returned and nothing is written. A record whose date
 * has come but was not yet claimed is claimed first (`date`, with its line). One already on ice is left as
 * it is.
 */
export function iceItems(
  db: Database.Database,
  { workspacePath, ids, until, now }: { workspacePath: string; ids: readonly string[]; until: number | null; now: number },
  save: IceSave,
): IceItemsResult {
  return db.transaction((): IceItemsResult => {
    const stays = new Map<string, number>();
    for (const id of ids) {
      const open = openStays(db, workspacePath, id);
      if (open.length !== 1) return { ok: false, unsettled: id };
      stays.set(id, open[0]);
    }
    const events: IceEvent[] = [];
    const outcomes = new Map<string, 'recorded' | 'already'>();
    const insert = db.prepare('INSERT INTO attention_item_ice (item, since, until) VALUES (?, ?, ?)');
    for (const [id, stay] of stays) {
      const record = openRecord(db, stay);
      if (record !== undefined && holds(record, now)) {
        outcomes.set(id, 'already');
        continue;
      }
      if (record !== undefined && end(db, record.id, record.until ?? now, 'date')) {
        events.push({ kind: 'off', itemId: id, endedBy: 'date' });
      }
      insert.run(stay, now, until);
      events.push({ kind: 'on', itemId: id, until });
      outcomes.set(id, 'recorded');
    }
    if (events.length > 0) save(events);
    return { ok: true, outcomes };
  }).immediate();
}

/**
 * End the records of `ids` that are on ice now, as `endedBy`; the ids it ended, with their lines saved. A record
 * whose date has come but that the sweep has not claimed yet is claimed here as `date`, with its own line, as
 * {@link iceItems} does: its architect was promised that line, and it is not among the ids returned.
 */
function endOnIce(
  db: Database.Database,
  { workspacePath, ids, now }: { workspacePath: string; ids: readonly string[]; now: number },
  endedBy: 'owner' | 'answered',
  save: IceSave,
): string[] {
  return db.transaction((): string[] => {
    const ended: string[] = [];
    const events: IceEvent[] = [];
    for (const id of ids) {
      for (const stay of openStays(db, workspacePath, id)) {
        const record = openRecord(db, stay);
        if (record === undefined) continue;
        if (!holds(record, now)) {
          if (end(db, record.id, record.until ?? now, 'date')) events.push({ kind: 'off', itemId: id, endedBy: 'date' });
        } else if (end(db, record.id, now, endedBy) && !ended.includes(id)) {
          ended.push(id);
          events.push({ kind: 'off', itemId: id, endedBy });
        }
      }
    }
    if (events.length > 0) save(events);
    return ended;
  }).immediate();
}

/** Bring `ids` back (`owner`). One not on ice now is left to whatever ends it, and is not returned. */
export function uniceItems(
  db: Database.Database,
  press: { workspacePath: string; ids: readonly string[]; now: number },
  save: IceSave,
): string[] {
  return endOnIce(db, press, 'owner', save);
}

/** The rule route's claim, before the log records the ruling: end the item's time on ice as `answered`. */
export function endAnswered(
  db: Database.Database,
  { workspacePath, itemId, now }: { workspacePath: string; itemId: string; now: number },
  save: IceSave,
): boolean {
  return endOnIce(db, { workspacePath, ids: [itemId], now }, 'answered', save).length > 0;
}

/** The log's hook: a stay that left the open list ends its time on ice (`closed`), with no line. */
export function endIceOnLeave(db: Database.Database, stay: number, now: number): void {
  const record = openRecord(db, stay);
  if (record !== undefined) end(db, record.id, now, 'closed');
}

/**
 * The log's hook: a word recorded under a stay's line ends its time on ice (`answered`), with no line. One whose
 * date had already come ended then (`date`), whether or not the sweep got to it.
 */
export function endIceOnRuling(db: Database.Database, stay: number, now: number): void {
  const record = openRecord(db, stay);
  if (record === undefined) return;
  if (holds(record, now)) end(db, record.id, now, 'answered');
  else end(db, record.id, record.until ?? now, 'date');
}

/** A record whose date has come, not yet claimed, of a stay still open. */
export interface DueIce {
  id: number;
  until: number;
  workspacePath: string;
  itemId: string;
}

/**
 * Every record whose date has come by `now`, not yet claimed, of a stay still open in a workspace not removed;
 * oldest date first.
 */
export function dueIce(db: Database.Database, now: number): DueIce[] {
  return db
    .prepare(
      `SELECT ice.id, ice.until, i.workspace_path AS workspacePath, i.item_id AS itemId
       FROM attention_item_ice ice JOIN attention_item i ON i.id = ice.item
       WHERE ice.ended_at IS NULL AND ice.until IS NOT NULL AND ice.until <= ? AND i.left_at IS NULL
         AND i.workspace_path NOT LIKE ?
       ORDER BY ice.until, ice.id`,
    )
    // A removed workspace's kept stays (Spec 2303) are history: no line is owed to anyone there.
    .all(now, `${REMOVED_KEY_PREFIX}%`) as DueIce[];
}

/** Claim one due record (`date`) and save its line, in one transaction; whether this call claimed it. */
export function claimDueIce(db: Database.Database, due: DueIce, save: IceSave): boolean {
  return db.transaction((): boolean => {
    if (!end(db, due.id, due.until, 'date')) return false;
    save([{ kind: 'off', itemId: due.itemId, endedBy: 'date' }]);
    return true;
  }).immediate();
}

/**
 * The workspace's items on ice at `now`, by id. An id with more than one open stay (the same id twice
 * under `## Open`) is left out: nothing tells its items apart.
 */
export function iceNow(db: Database.Database, workspacePath: string, now: number): Map<string, IceNow> {
  const rows = db
    .prepare(
      `SELECT i.item_id AS itemId, ice.since, ice.until
       FROM attention_item i JOIN attention_item_ice ice ON ice.item = i.id AND ice.ended_at IS NULL
       WHERE i.workspace_path = ? AND i.left_at IS NULL AND (ice.until IS NULL OR ice.until > ?)
         AND (SELECT COUNT(*) FROM attention_item j
              WHERE j.workspace_path = i.workspace_path AND j.item_id = i.item_id AND j.left_at IS NULL) = 1`,
    )
    .all(workspacePath, now) as Array<{ itemId: string } & IceNow>;
  return new Map(rows.map(({ itemId, since, until }) => [itemId, { since, until }]));
}

/** Every time on ice of `itemId` in the workspace, over all its stays, oldest first. */
export function icePeriods(db: Database.Database, workspacePath: string, itemId: string): IcePeriodRow[] {
  return db
    .prepare(
      `SELECT ice.since, ice.until, ice.ended_at AS endedAt, ice.ended_by AS endedBy
       FROM attention_item_ice ice JOIN attention_item i ON i.id = ice.item
       WHERE i.workspace_path = ? AND i.item_id = ?
       ORDER BY ice.since, ice.id`,
    )
    .all(workspacePath, itemId) as IcePeriodRow[];
}

/** The times on ice of each of `stays`, oldest first, by stay. */
export function icePeriodsOfStays(db: Database.Database, stays: readonly number[]): Map<number, IcePeriodRow[]> {
  const byStay = new Map<number, IcePeriodRow[]>();
  const read = db.prepare(
    'SELECT since, until, ended_at AS endedAt, ended_by AS endedBy FROM attention_item_ice WHERE item = ? ORDER BY since, id',
  );
  for (const stay of stays) {
    const rows = read.all(stay) as IcePeriodRow[];
    if (rows.length > 0) byStay.set(stay, rows);
  }
  return byStay;
}
