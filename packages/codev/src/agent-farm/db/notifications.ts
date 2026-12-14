/**
 * The notifications sent to the person, the browsers that show them, and what became of each in each browser
 * (Spec 2296): every read and write of the `notifications`, `notification_targets` and `notification_shows`
 * tables, but for removing a workspace's rows with its others (`servers/workspace-removal.ts`) and
 * respelling its path (`canonicalize-workspace-paths.ts`).
 *
 * Each function takes the database explicitly, as `db/mailbox.ts` does, and `workspace_path` is a key the
 * caller has already canonicalized. Times are epoch ms.
 */

import type Database from 'better-sqlite3';
import { NOTIFICATION_LIMITS, type NotificationChannel, type NotificationShowState } from '@cluesmith/codev-types';
import type { DbNotification, DbNotificationShow, DbNotificationTarget } from './types.js';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long a notification waits for a browser that has not shown it. */
export const NOTIFICATION_WAIT_MS = DAY_MS;
/** How long a tab has to report one it was given, before it is offered again. */
export const NOTIFICATION_TAKE_MS = 30 * 1000;
/** How long a notification is kept, and a browser that has not been seen. */
export const NOTIFICATION_RETENTION_MS = 30 * DAY_MS;

/** The two windows of the limit. */
const LIMIT_WINDOWS = [
  { name: 'tenMinutes', ms: 10 * MINUTE_MS, max: NOTIFICATION_LIMITS.tenMinutes },
  { name: 'day', ms: DAY_MS, max: NOTIFICATION_LIMITS.day },
] as const;

export type NotificationLimitWindow = (typeof LIMIT_WINDOWS)[number]['name'];

/**
 * The rows a window counts, newest first. One from after `now`, sent before the clock was set back, counts
 * only within the window's own length, so a clock that was once a year ahead does not stop them for a year.
 */
const IN_WINDOW = 'FROM notifications WHERE at > @now - @ms AND at < @now + @ms';

/** Which windows are full, with when each next has room; the one that has room last comes first. */
function fullWindows(db: Database.Database, now: number): Array<{ window: NotificationLimitWindow; retryAt: number }> {
  return LIMIT_WINDOWS.flatMap(({ name, ms, max }) => {
    // The window has room again once the `max`th newest has left it.
    const row = db.prepare(`SELECT at ${IN_WINDOW} ORDER BY at DESC LIMIT 1 OFFSET @skip`).get({ now, ms, skip: max - 1 }) as { at: number } | undefined;
    return row === undefined ? [] : [{ window: name, retryAt: row.at + ms }];
  }).sort((a, b) => b.retryAt - a.retryAt);
}

/** How many more may be sent now, in each window. */
export function remainingNotifications(db: Database.Database, now: number): Record<NotificationLimitWindow, number> {
  const left = ({ ms, max }: (typeof LIMIT_WINDOWS)[number]): number => {
    const { sent } = db.prepare(`SELECT COUNT(*) AS sent ${IN_WINDOW}`).get({ now, ms }) as { sent: number };
    return Math.max(0, max - sent);
  };
  return { tenMinutes: left(LIMIT_WINDOWS[0]), day: left(LIMIT_WINDOWS[1]) };
}

export type RecordNotificationResult = { recorded: true } | { recorded: false; window: NotificationLimitWindow; retryAt: number };

/** Record a notification unless the limit is reached. The counts and the row are one transaction, so two at once cannot pass it. */
export function recordNotification(db: Database.Database, notification: Omit<DbNotification, 'ended_at'>): RecordNotificationResult {
  return db
    .transaction((): RecordNotificationResult => {
      const [full] = fullWindows(db, notification.at);
      if (full !== undefined) return { recorded: false, ...full };
      db.prepare(
        `INSERT INTO notifications (id, at, sender, workspace_path, item_id, title, text)
         VALUES (@id, @at, @sender, @workspace_path, @item_id, @title, @text)`,
      ).run(notification);
      return { recorded: true };
    })
    .immediate();
}

/**
 * A notification still waits, as far as the database knows: not ended, recent enough, and pressed in no
 * browser. Whether its item has closed is its caller's to ask.
 */
const WAITS = `n.ended_at IS NULL AND n.at > @now - ${NOTIFICATION_WAIT_MS}
  AND NOT EXISTS (SELECT 1 FROM notification_shows p WHERE p.notification_id = n.id AND p.state = 'pressed')`;

/**
 * The notifications that wait for `browser`, oldest first, to be shown as `channel`: those it was never
 * given, those a tab of it took {@link NOTIFICATION_TAKE_MS} ago and never reported, and, for the page's own
 * message, those the browser failed to show.
 */
export function waitingFor(db: Database.Database, browser: string, channel: NotificationChannel, now: number): DbNotification[] {
  return db
    .prepare(
      `SELECT n.* FROM notifications n
         LEFT JOIN notification_shows s ON s.notification_id = n.id AND s.browser = @browser
        WHERE ${WAITS}
          AND (s.state IS NULL
            OR (s.state = 'taken' AND (s.at <= @now - ${NOTIFICATION_TAKE_MS} OR s.at > @now))
            OR (s.state = 'failed' AND s.channel = 'browser-tab' AND @channel = 'page'))
        ORDER BY n.at, n.rowid`,
    )
    .all({ browser, channel, now }) as DbNotification[];
}

/**
 * Whether Tower's own notification stands: it was sent and has not been ended. Tower sends only one kind, that
 * the Machine Manager is not listening.
 */
export function towerNotificationStands(db: Database.Database): boolean {
  return db.prepare("SELECT 1 FROM notifications WHERE sender = 'tower' AND ended_at IS NULL LIMIT 1").get() !== undefined;
}

/** Tower's own notification is no longer true: it waits for no browser, and the next one may be sent. */
export function endTowerNotification(db: Database.Database, now: number): void {
  db.prepare("UPDATE notifications SET ended_at = ? WHERE sender = 'tower' AND ended_at IS NULL").run(now);
}

/** One tab of a browser, asking for what waits. */
export interface NotificationTaker {
  browser: string;
  name: string;
  channel: NotificationChannel;
}

/**
 * Give `taker` those of `ids` that still wait for its browser, or null when it asks to show them as the
 * browser's own and the browser is not on. A browser that is on was seen now, whether or not any waits. One
 * transaction, so of two tabs that ask together one is given them and the other none.
 */
export function takeNotifications(db: Database.Database, taker: NotificationTaker, ids: ReadonlySet<string>, now: number): DbNotification[] | null {
  const { browser, name, channel } = taker;
  return db
    .transaction((): DbNotification[] | null => {
      const on = db.prepare('UPDATE notification_targets SET last_seen_at = ?, name = ? WHERE browser = ?').run(now, name, browser).changes > 0;
      if (!on && channel === 'browser-tab') return null;
      const taken = waitingFor(db, browser, channel, now).filter((notification) => ids.has(notification.id));
      // A row there before keeps its `reason`: why the browser could not show it itself.
      const take = db.prepare(
        `INSERT INTO notification_shows (notification_id, browser, name, channel, state, at) VALUES (?, ?, ?, ?, 'taken', ?)
         ON CONFLICT (notification_id, browser) DO UPDATE SET name = excluded.name, channel = excluded.channel, state = excluded.state, at = excluded.at`,
      );
      for (const notification of taken) take.run(notification.id, browser, name, channel, now);
      return taken;
    })
    .immediate();
}

/** How far each state is. A report changes a row only to a later one, so a `closed` that follows a press does not hide it. */
const PROGRESS: Record<NotificationShowState, number> = { taken: 0, failed: 1, shown: 2, closed: 3, pressed: 4 };

/** What a tab says became of a notification. False when its browser was never given it. */
export function reportNotification(
  db: Database.Database,
  report: { id: string; browser: string; state: Exclude<NotificationShowState, 'taken'>; reason: string | null },
  now: number,
): boolean {
  return db
    .transaction((): boolean => {
      const row = db
        .prepare('SELECT state FROM notification_shows WHERE notification_id = ? AND browser = ?')
        .get(report.id, report.browser) as Pick<DbNotificationShow, 'state'> | undefined;
      if (row === undefined) return false;
      if (PROGRESS[report.state] > PROGRESS[row.state]) {
        db.prepare('UPDATE notification_shows SET state = ?, at = ?, reason = COALESCE(?, reason) WHERE notification_id = ? AND browser = ?')
          .run(report.state, now, report.reason, report.id, report.browser);
      }
      return true;
    })
    .immediate();
}

/** Whether `browser` has said nothing yet of any of `ids`, which a tab of it took at `takenAt`. */
export function isUnreported(db: Database.Database, browser: string, ids: readonly string[], takenAt: number): boolean {
  return db
    .prepare("SELECT 1 FROM notification_shows WHERE browser = ? AND state = 'taken' AND at = ? AND notification_id IN (SELECT value FROM json_each(?)) LIMIT 1")
    .get(browser, takenAt, JSON.stringify(ids)) !== undefined;
}

/** What became of `ids` in each browser that was given one, in the order they came to it. */
export function readShows(db: Database.Database, ids: readonly string[]): DbNotificationShow[] {
  return db
    .prepare('SELECT * FROM notification_shows WHERE notification_id IN (SELECT value FROM json_each(?)) ORDER BY at, rowid')
    .all(JSON.stringify(ids)) as DbNotificationShow[];
}

/** The last `limit` notifications, newest first, each with whether it still waits, as {@link WAITS} says. */
export function recentNotifications(db: Database.Database, limit: number, now: number): Array<DbNotification & { waits: boolean }> {
  const rows = db
    .prepare(`SELECT n.*, (${WAITS}) AS waits FROM notifications n ORDER BY n.at DESC, n.rowid DESC LIMIT @limit`)
    .all({ limit, now }) as Array<DbNotification & { waits: number }>;
  return rows.map((row) => ({ ...row, waits: row.waits === 1 }));
}

/** The browsers with notifications on, in the order they were turned on. */
export function notificationTargets(db: Database.Database): DbNotificationTarget[] {
  return db.prepare('SELECT * FROM notification_targets ORDER BY added_at, rowid').all() as DbNotificationTarget[];
}

/** Turn a browser's notifications on. One that is on already keeps when it was added. */
export function addNotificationTarget(db: Database.Database, target: { browser: string; name: string; channel: NotificationChannel }, now: number): void {
  db.prepare(
    `INSERT INTO notification_targets (browser, name, channel, added_at, last_seen_at) VALUES (@browser, @name, @channel, @now, @now)
     ON CONFLICT (browser) DO UPDATE SET name = excluded.name, channel = excluded.channel, last_seen_at = excluded.last_seen_at`,
  ).run({ ...target, now });
}

/** Turn a browser's notifications off. */
export function removeNotificationTarget(db: Database.Database, browser: string): void {
  db.prepare('DELETE FROM notification_targets WHERE browser = ?').run(browser);
}

/** Delete the notifications sent {@link NOTIFICATION_RETENTION_MS} ago or earlier, with what became of them, and the browsers not seen since. */
export function pruneNotifications(db: Database.Database, now: number): void {
  const before = now - NOTIFICATION_RETENTION_MS;
  db.transaction(() => {
    db.prepare('DELETE FROM notification_shows WHERE notification_id IN (SELECT id FROM notifications WHERE at <= ?)').run(before);
    db.prepare('DELETE FROM notifications WHERE at <= ?').run(before);
    db.prepare('DELETE FROM notification_targets WHERE last_seen_at <= ?').run(before);
  }).immediate();
}
