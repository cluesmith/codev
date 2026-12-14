/**
 * Notifications to the person (Spec 2296): what `afx notify` sends to Tower, what an open Tower page takes
 * from it and reports back, and Tower's refusals. The channel is a value in the answers, never part of what
 * a sender asks for, so a later channel adds a value here and nothing else.
 *
 *   POST /api/notifications                       NotifyRequest            → NotifyResponse
 *   GET  /api/notifications                                                → NotificationsResponse
 *   PUT  /api/notifications/targets/<browser id>  NotificationTargetRequest → NotificationTargetResponse
 *   POST /api/notifications/take                  NotificationTakeRequest  → NotificationTakeResponse
 *   POST /api/notifications/<id>/report           NotificationReportRequest → NotificationReportResponse
 *
 * A refusal is a {@link NotificationRefusal}. Times are ISO 8601.
 */

/** The longest text of a notification, in characters, once it is on one line. */
export const MAX_NOTIFICATION_TEXT = 300;

/** The most notifications in any 10 minutes, and in any 24 hours, whoever sent them. */
export const NOTIFICATION_LIMITS = { tenMinutes: 10, day: 100 } as const;

/**
 * The SSE event that says a notification waits. It carries no words of it: a page asks for what waits with
 * `POST /api/notifications/take`. A page must ask again after one that arrives while it is asking.
 */
export const NOTIFICATION_WAITING_EVENT = 'notification-waiting';

/** Who sent a notification: the Machine Manager, the person from a shell, or Tower itself. */
export type NotificationSender = 'manager' | 'person' | 'tower';

/** Where one was shown: by the browser, or as a message inside the Tower page. */
export type NotificationChannel = 'browser-tab' | 'page';

/** What became of a notification in one browser: given to one of its tabs, and then what that tab said. */
export type NotificationShowState = 'taken' | 'shown' | 'failed' | 'pressed' | 'closed';

export interface NotifyRequest {
  /** At least one of `text` and `item`. Tower puts the text on one line. */
  text?: string;
  /** The code of an open Attention item, as the messages to the Machine Manager print it. */
  item?: string;
  from: Exclude<NotificationSender, 'tower'>;
}

export interface NotificationShownOn {
  /** The browser's name, for reading: "Chrome on Mac". */
  name: string;
  channel: NotificationChannel;
}

/** Tower answers once a browser has shown it, or after 5 seconds with none. */
export interface NotifyResponse {
  ok: true;
  id: string;
  state: 'shown' | 'waiting';
  shown: NotificationShownOn[];
  /** How many browsers have notifications on. */
  targets: number;
}

/** A browser with notifications on. */
export interface NotificationTarget {
  name: string;
  channel: NotificationChannel;
  addedAt: string;
  lastSeenAt: string;
}

/** A notification as `afx notify --status` lists it. */
export interface RecentNotification {
  id: string;
  at: string;
  from: NotificationSender;
  title: string;
  text: string;
  /** The workspace's path and the item's id; both null when it is about no item. */
  workspace: string | null;
  item: string | null;
  /** `not-shown`: no browser showed it, and it waits for none any more. */
  state: 'shown' | 'waiting' | 'not-shown';
  shows: Array<NotificationShownOn & { state: NotificationShowState; at: string; reason: string | null }>;
}

export interface NotificationsResponse {
  targets: NotificationTarget[];
  /** The last 20, newest first. */
  recent: RecentNotification[];
  /** How many more may be sent now, in each window. */
  remaining: { tenMinutes: number; day: number };
}

/** Turns a browser's notifications on or off. The only request that does. */
export interface NotificationTargetRequest {
  on: boolean;
  /** Needed to turn them on. */
  name?: string;
}

export interface NotificationTargetResponse {
  ok: true;
  on: boolean;
}

export interface NotificationTakeRequest {
  /** The random id this browser keeps, which its tabs share. */
  browser: string;
  name: string;
  /** How this tab will show them. `browser-tab` is refused for a browser that is not on. */
  as: NotificationChannel;
}

/** A notification given to one tab of a browser, to show and then report. */
export interface TakenNotification {
  id: string;
  at: string;
  title: string;
  text: string;
  /** The workspace's path and the item's id, to open; both null when it is about no item. */
  workspace: string | null;
  item: string | null;
}

/**
 * Whether the Machine Manager is choosing notifications now. `not-listening`: it is stopped, failed, not
 * signed in or not ready, or the machine config cannot be read, so that it is told of no change. `not-told`:
 * it runs with `machineManager.attentionChanges` false.
 */
export type NotificationsManagerState = 'listening' | 'not-listening' | 'off' | 'not-told';

export interface NotificationTakeResponse {
  /** Everything that waits for the browser, oldest first, now taken by this tab. */
  notifications: TakenNotification[];
  manager: NotificationsManagerState;
}

export interface NotificationReportRequest {
  browser: string;
  state: Exclude<NotificationShowState, 'taken'>;
  /** Why it failed. */
  reason?: string;
}

export interface NotificationReportResponse {
  ok: true;
}

/**
 * - `invalid` (400): the request is not one Tower can act on; its message says why.
 * - `not-allowed` (403): sending is done on Tower's own machine, not through Codev Cloud.
 * - `target-off` (409): this browser does not have notifications on.
 * - `item-not-open` (409), `item-ambiguous` (409): the code names no open item, or more than one.
 * - `rate-limited` (429): {@link NOTIFICATION_LIMITS}; `retryAt` says when the next may be sent.
 */
export type NotificationRefusalCode = 'invalid' | 'not-allowed' | 'target-off' | 'item-not-open' | 'item-ambiguous' | 'rate-limited';

export interface NotificationRefusal {
  ok: false;
  code: NotificationRefusalCode;
  message: string;
  /** With `rate-limited` only. */
  retryAt?: string;
}
