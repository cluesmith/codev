/**
 * Tower's notifications to the person (Spec 2296): it records one, holds it to the limit, tells the open
 * Tower pages that one waits, gives it to one tab of each browser, and says what became of it. The routes are
 * in `notification-routes.ts`; what is kept is in `db/notifications.ts`.
 *
 * - The event that says one waits carries none of its words, and neither does Tower's log.
 * - One about an Attention item stops waiting once that item has closed, or a Stuck item (Spec 2294) once it
 *   has cleared. A Decisions file that cannot be read, or whose workspace is stopped, says nothing about its
 *   items, so theirs still wait.
 * - Only running workspaces are read, through the parse cache the page's reads use.
 */

import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  MAX_NOTIFICATION_TEXT,
  NOTIFICATION_LIMITS,
  NOTIFICATION_WAITING_EVENT,
  isStuckId,
  type MachineManagerStateName,
  type NotificationChannel,
  type NotificationReportRequest,
  type NotificationSender,
  type NotificationShownOn,
  type NotificationsManagerState,
  type NotificationsResponse,
  type NotificationTakeRequest,
  type NotificationTakeResponse,
  type NotifyResponse,
  type StuckTerminal,
} from '@cluesmith/codev-types';
import { requestStatus } from '../db/attention-thread.js';
import { getGlobalDb } from '../db/index.js';
import {
  addNotificationTarget,
  isUnreported,
  NOTIFICATION_TAKE_MS,
  notificationTargets,
  pruneNotifications,
  readShows,
  recentNotifications,
  recordNotification,
  remainingNotifications,
  removeNotificationTarget,
  reportNotification,
  takeNotifications,
  waitingFor,
  type NotificationLimitWindow,
} from '../db/notifications.js';
import type { DbNotification, DbNotificationShow } from '../db/types.js';
import { getRegisteredWorkspaces } from '../state.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { oneLine } from '../utils/one-line.js';
import { printableAddressName } from '../utils/workspace-address.js';
import { AttentionChangesSettingReader, type AttentionChangesSetting } from './attention/settings.js';
import { MAX_ATTENTION_REASON, itemEntries, requestEntries, stuckLabel, type AttentionEntry } from './attention/snapshot.js';
import type { DecisionsFileRead } from './decisions/parse-cache.js';
import { recordedRequests, type ThreadReader } from './decisions/thread.js';
import { assertOneReadEach, towerDecisionsToCompare, towerThreadReader } from './machine-decisions.js';
import { machineManagerPresence } from './machine-manager-presence.js';
import { runningWorkspacePaths } from './tower-messages.js';

/** How long the sender waits for a browser to say it was shown. */
export const NOTIFY_WAIT_MS = 5_000;
/** When one that was taken and not reported is announced again: just after it waits again. */
export const NOTIFICATION_OFFER_AGAIN_MS = NOTIFICATION_TAKE_MS + 1_000;
/** How often old notifications and browsers are deleted. */
export const NOTIFICATION_PRUNE_MS = 60 * 60 * 1000;
/** How many notifications the status lists. */
export const RECENT_NOTIFICATIONS = 20;

/** The longest workspace name, item id and whole title of a notification, in characters. */
const MAX_SHOWN_WORKSPACE = 60;
const MAX_SHOWN_ID = 60;
const MAX_TITLE = 160;
/** The longest reason kept for one that a browser failed to show, in characters. */
const MAX_REASON = 200;
/** How many workspaces whose file cannot be read a refusal names. */
const MAX_UNREADABLE_NAMED = 3;

/** What the service reads and does, so a test can stand in for Tower and the clock. */
export interface NotificationServiceDeps {
  db(): Database.Database;
  /** Epoch ms. */
  now(): number;
  /** The running workspaces, as Tower's terminal map spells them. */
  running(): string[];
  /** Their Decisions files, one answer each, in order. */
  decisions(workspacePaths: readonly string[]): Promise<DecisionsFileRead[]>;
  /** Their requests; its `workspacePath` is the key the rows are kept under. */
  threads(workspacePath: string): ThreadReader;
  /** Their Stuck items (Spec 2294), one list each, in order, judged from what Tower holds in memory. */
  stuck(workspacePaths: readonly string[]): Promise<StuckTerminal[][]>;
  /** A lookup of workspaces' names as they are now: a workspace's path where it has none. */
  names(): (workspacePath: string) => string;
  /** The Machine Manager's state; null when this Tower has none. */
  managerState(): MachineManagerStateName | null;
  /** Whether it is told of changes. */
  setting(): AttentionChangesSetting;
  /** Tell every open page that a notification waits. */
  announce(event: { type: string; title: string; body: string }): void;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
}

/** A refusal, before it is put on the wire; `retryAt` is epoch ms. */
export type NotifyRefusal =
  | { ok: false; code: 'invalid' | 'item-not-open' | 'item-ambiguous'; message: string }
  | { ok: false; code: 'rate-limited'; message: string; retryAt: number };

/** What to send. `text` is as its sender wrote it; `item` is an item's code. */
export interface NotifyInput {
  text?: string;
  item?: string;
  from: NotificationSender;
}

/** A Stuck item (Spec 2294) as a notification names it: its terminal, and why as its own text. */
interface StuckEntry {
  kind: 'stuck';
  id: string;
  /** Why it is stuck. */
  title: string;
  /** Its terminal, as `builder spir-44`. */
  label: string;
}

/** An open item, request or Stuck item, with the workspace it is in. */
interface OpenItem {
  /** The key its rows are kept under. */
  workspacePath: string;
  entry: Pick<AttentionEntry, 'kind' | 'id' | 'title'> | StuckEntry;
}

const LIMIT_WORDS: Record<NotificationLimitWindow, string> = {
  tenMinutes: `${NOTIFICATION_LIMITS.tenMinutes} notifications in 10 minutes`,
  day: `${NOTIFICATION_LIMITS.day} notifications in 24 hours`,
};

/** "in 40 seconds", "in 7 minutes", "in 3 hours": rounded up, so that it is never too early. */
function inWords(ms: number): string {
  const [n, unit] = ms <= 60_000 ? [ms / 1000, 'second'] : ms <= 3_600_000 ? [ms / 60_000, 'minute'] : [ms / 3_600_000, 'hour'];
  const whole = Math.max(1, Math.ceil(n));
  return `in ${whole} ${unit}${whole === 1 ? '' : 's'}`;
}

function rateLimited(window: NotificationLimitWindow, retryAt: number, now: number): NotifyRefusal {
  return {
    ok: false,
    code: 'rate-limited',
    retryAt,
    message: `At most ${LIMIT_WORDS[window]} may be sent, and that many were. The next may be sent ${inWords(retryAt - now)}. Several changes fit in one notification.`,
  };
}

function hasShown(show: Pick<DbNotificationShow, 'state'>): boolean {
  return show.state !== 'taken' && show.state !== 'failed';
}

const iso = (at: number): string => new Date(at).toISOString();

export class NotificationService {
  private stopped = false;
  private pruneTimer: NodeJS.Timeout | null = null;
  /** The sends waiting for a browser to show theirs, by the notification's id. Each is called when one has. */
  private readonly waiting = new Map<string, () => void>();
  /** One timer for each take that is not yet old enough to be offered again. */
  private readonly offers = new Set<NodeJS.Timeout>();

  constructor(private readonly deps: NotificationServiceDeps) {}

  start(): void {
    if (this.pruneTimer !== null || this.stopped) return;
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), NOTIFICATION_PRUNE_MS);
    this.pruneTimer.unref();
  }

  /** Stop for good. A send that is waiting answers at once, with what is so now. */
  stop(): void {
    this.stopped = true;
    if (this.pruneTimer !== null) clearInterval(this.pruneTimer);
    this.pruneTimer = null;
    for (const offer of this.offers) clearTimeout(offer);
    this.offers.clear();
    for (const done of [...this.waiting.values()]) done();
  }

  /** Record a notification and announce it, then wait for a browser to show it ({@link NOTIFY_WAIT_MS}). */
  async send(input: NotifyInput): Promise<NotifyResponse | NotifyRefusal> {
    const sent = await this.record(input);
    if (!sent.ok) return sent;
    await this.untilShown(sent.id);
    const db = this.deps.db();
    const shown = readShows(db, [sent.id]).filter(hasShown).map(({ name, channel }): NotificationShownOn => ({ name, channel }));
    return { ok: true, id: sent.id, state: shown.length > 0 ? 'shown' : 'waiting', shown, targets: notificationTargets(db).length };
  }

  /** Record a notification and announce it, without waiting for a browser. */
  async record(input: NotifyInput): Promise<{ ok: true; id: string } | NotifyRefusal> {
    const text = input.text === undefined ? null : oneLine(input.text, Infinity);
    if (text === null && input.item === undefined) {
      return { ok: false, code: 'invalid', message: 'A notification needs a text, an item, or both.' };
    }
    if (text === '') return { ok: false, code: 'invalid', message: 'The text has no words in it.' };
    const length = text === null ? 0 : [...text].length;
    if (length > MAX_NOTIFICATION_TEXT) {
      return { ok: false, code: 'invalid', message: `The text is ${length} characters long; a notification takes at most ${MAX_NOTIFICATION_TEXT}.` };
    }

    const found = input.item === undefined ? null : await this.findItem(input.item);
    if (found !== null && !found.ok) return found;
    const about = found?.item ?? null;

    const now = this.deps.now();
    const id = randomUUID();
    const result = recordNotification(this.deps.db(), {
      id,
      at: now,
      sender: input.from,
      workspace_path: about?.workspacePath ?? null,
      item_id: about?.entry.id ?? null,
      title: this.titleOf(input.from, about, text !== null),
      // With no text there is an item, and its own title is what there is to say.
      text: text ?? about!.entry.title,
    });
    if (!result.recorded) return rateLimited(result.window, result.retryAt, now);
    this.deps.log('INFO', `[notify] notification ${id} from ${input.from}, ${input.item === undefined ? 'about no item' : `item ${input.item}`}`);
    this.announce();
    return { ok: true, id };
  }

  /** Give one tab of a browser everything that waits for it; null when it asks as a browser that is on, and is not. */
  async take(request: NotificationTakeRequest): Promise<NotificationTakeResponse | null> {
    const { browser, name, as: channel } = request;
    const db = this.deps.db();
    const waiting = waitingFor(db, browser, channel, this.deps.now());
    const closed = await this.closedOf(waiting);
    // One recorded since is not among these: its own event makes the page ask again.
    const open = new Set(waiting.filter((notification) => !closed.has(notification.id)).map((notification) => notification.id));
    const now = this.deps.now();
    const taken = takeNotifications(db, { browser, name, channel }, open, now);
    if (taken === null) return null;
    if (taken.length > 0) this.offerAgain(browser, taken.map((notification) => notification.id), now);
    return {
      notifications: taken.map((notification) => ({
        id: notification.id,
        at: iso(notification.at),
        title: notification.title,
        text: notification.text,
        workspace: notification.workspace_path,
        item: notification.item_id,
      })),
      manager: this.manager(),
    };
  }

  /** What a tab says became of one it took. False when its browser was never given it. */
  report(id: string, report: NotificationReportRequest): boolean {
    const reason = report.state === 'failed' ? oneLine(report.reason ?? '', MAX_REASON) || null : null;
    if (!reportNotification(this.deps.db(), { id, browser: report.browser, state: report.state, reason }, this.deps.now())) return false;
    if (hasShown(report)) this.waiting.get(id)?.();
    return true;
  }

  /** Turn a browser's notifications on, under `name`, or off. */
  setTarget(browser: string, target: { on: true; name: string } | { on: false }): void {
    const db = this.deps.db();
    const channel: NotificationChannel = 'browser-tab';
    if (target.on) addNotificationTarget(db, { browser, name: target.name, channel }, this.deps.now());
    else removeNotificationTarget(db, browser);
  }

  /** The browsers that are on, the last notifications with what became of each, and how many more may be sent. */
  async status(): Promise<NotificationsResponse> {
    const db = this.deps.db();
    const now = this.deps.now();
    const recent = recentNotifications(db, RECENT_NOTIFICATIONS, now);
    const shows = new Map<string, DbNotificationShow[]>(recent.map((notification) => [notification.id, []]));
    for (const show of readShows(db, [...shows.keys()])) shows.get(show.notification_id)!.push(show);
    const unshown = recent.filter((notification) => notification.waits && !shows.get(notification.id)!.some(hasShown));
    const closed = await this.closedOf(unshown);
    const waits = new Set(unshown.filter((notification) => !closed.has(notification.id)));
    return {
      targets: notificationTargets(db).map((target) => ({
        name: target.name, channel: target.channel, addedAt: iso(target.added_at), lastSeenAt: iso(target.last_seen_at),
      })),
      recent: recent.map((notification) => ({
        id: notification.id,
        at: iso(notification.at),
        from: notification.sender,
        title: notification.title,
        text: notification.text,
        workspace: notification.workspace_path,
        item: notification.item_id,
        state: shows.get(notification.id)!.some(hasShown) ? 'shown' : waits.has(notification) ? 'waiting' : 'not-shown',
        shows: shows.get(notification.id)!.map(({ name, channel, state, at, reason }) => ({ name, channel, state, at: iso(at), reason })),
      })),
      remaining: remainingNotifications(db, now),
    };
  }

  /** Whether the Machine Manager is choosing notifications now. */
  private manager(): NotificationsManagerState {
    const state = this.deps.managerState();
    if (state === null || state === 'off') return 'off';
    if (state !== 'running' && state !== 'starting') return 'not-listening';
    const setting = this.deps.setting();
    // With a config that cannot be read nothing is compared, so it hears of no change.
    if ('error' in setting) return 'not-listening';
    return setting.on ? 'listening' : 'not-told';
  }

  /** The one open item or request, a tracked one included, that `code` names, over the running workspaces. */
  private async findItem(code: string): Promise<{ ok: true; item: OpenItem } | NotifyRefusal> {
    if (!/^[0-9a-f]{8}$/.test(code)) {
      return { ok: false, code: 'invalid', message: 'An item is named by its code: the 8 characters in brackets on its line, 0 to 9 and a to f.' };
    }
    const nameOf = this.deps.names();
    const found: OpenItem[] = [];
    const unreadable: string[] = [];
    const running = this.deps.running();
    const [reads, stuck] = await Promise.all([this.readWorkspaces(running), this.readStuck(running)]);
    for (const [i, [reader, read]] of reads.entries()) {
      const entries: Array<OpenItem['entry']> = [
        ...itemEntries(read.open?.items ?? []),
        ...requestEntries(recordedRequests(reader)),
        ...stuck[i].map((terminal): StuckEntry => ({ kind: 'stuck', id: terminal.id, title: oneLine(terminal.why, MAX_ATTENTION_REASON), label: stuckLabel(terminal) })),
      ];
      for (const entry of entries) {
        if (attentionItemCode(reader.workspacePath, entry.id) === code) found.push({ workspacePath: reader.workspacePath, entry });
      }
      if (read.open === null && read.hasFile !== false) unreadable.push(shownWorkspace(nameOf(reader.workspacePath)));
    }
    if (found.length === 1) return { ok: true, item: found[0] };
    if (found.length > 1) {
      const named = found.map(({ workspacePath, entry }) => `${shownWorkspace(nameOf(workspacePath))} · ${oneLine(entry.id, MAX_SHOWN_ID)}`);
      return { ok: false, code: 'item-ambiguous', message: `The code ${code} names more than one open item: ${named.join(', and ')}. Send the notification without it.` };
    }
    const unread = unreadable.length === 0
      ? ''
      : ` It may be in ${unreadable.slice(0, MAX_UNREADABLE_NAMED).join(', ')}${unreadable.length > MAX_UNREADABLE_NAMED ? ` or ${unreadable.length - MAX_UNREADABLE_NAMED} more` : ''}, whose Decisions file cannot be read now.`;
    return { ok: false, code: 'item-not-open', message: `No item on the Attention page has the code ${code}: it was dealt with, or its workspace is not running.${unread}` };
  }

  /** The ids of `notifications` whose item has closed. Reads only the running workspaces they name. */
  private async closedOf(notifications: readonly DbNotification[]): Promise<Set<string>> {
    const closed = new Set<string>();
    const inFile = new Map<string, DbNotification[]>();
    const stuck = new Map<string, DbNotification[]>();
    const add = (to: Map<string, DbNotification[]>, workspacePath: string, notification: DbNotification) =>
      to.set(workspacePath, [...(to.get(workspacePath) ?? []), notification]);
    for (const notification of notifications) {
      const { workspace_path: workspacePath, item_id: itemId } = notification;
      if (workspacePath === null || itemId === null) continue;
      // A Stuck item is judged from what Tower holds while its workspace runs.
      if (isStuckId(itemId)) {
        add(stuck, workspacePath, notification);
        continue;
      }
      // Requests are in Tower's own records, whether or not the workspace runs.
      const request = requestStatus(this.deps.db(), workspacePath, itemId);
      if (request === 'request-done') closed.add(notification.id);
      if (request === 'request-unknown') add(inFile, workspacePath, notification);
    }
    const runningOf = (named: Map<string, DbNotification[]>) => this.deps.running().filter((path) => named.has(this.deps.threads(path).workspacePath));
    if (inFile.size > 0) {
      for (const [reader, read] of await this.readWorkspaces(runningOf(inFile))) {
        if (read.open === null && read.hasFile !== false) continue;
        const open = new Set(read.open?.items.map((item) => item.id));
        for (const notification of inFile.get(reader.workspacePath)!) {
          if (!open.has(notification.item_id!)) closed.add(notification.id);
        }
      }
    }
    if (stuck.size > 0) {
      const running = runningOf(stuck);
      const lists = await this.readStuck(running);
      running.forEach((path, i) => {
        const now = new Set(lists[i].map((terminal) => terminal.id));
        for (const notification of stuck.get(this.deps.threads(path).workspacePath)!) {
          if (!now.has(notification.item_id!)) closed.add(notification.id);
        }
      });
    }
    return closed;
  }

  /** The Stuck items of `paths`, one list each; never the Machine Manager's own. */
  private async readStuck(paths: readonly string[]): Promise<StuckTerminal[][]> {
    const stuck = await this.deps.stuck(paths);
    if (stuck.length !== paths.length) throw new Error(`the Stuck items were read for ${stuck.length} workspaces, not the ${paths.length} asked for`);
    return stuck.map((list) => list.filter((terminal) => terminal.kind !== 'machine-manager'));
  }

  private async readWorkspaces(paths: readonly string[]): Promise<Array<[ThreadReader, DecisionsFileRead]>> {
    const reads = await this.deps.decisions(paths);
    assertOneReadEach(reads, paths.length);
    return paths.map((path, i) => [this.deps.threads(path), reads[i]]);
  }

  /** Who it is from, or the workspace and the item it is about. A request has no name of its own but its words. */
  private titleOf(from: NotificationSender, about: OpenItem | null, hasText: boolean): string {
    if (about === null) return from === 'manager' ? 'Machine Manager' : 'Codev';
    const { workspacePath, entry } = about;
    const request = hasText ? `request: ${entry.title}` : 'request';
    const item = entry.kind === 'stuck' ? `${entry.label} is stuck` : entry.kind === 'request' ? request : oneLine(entry.id, MAX_SHOWN_ID);
    return oneLine(`${shownWorkspace(this.deps.names()(workspacePath))} · ${item}`, MAX_TITLE);
  }

  /** Resolves once a browser has shown notification `id`, after {@link NOTIFY_WAIT_MS}, or when Tower stops. */
  private untilShown(id: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(done, NOTIFY_WAIT_MS);
      this.waiting.set(id, done);
    });
  }

  /** Say again that they wait, unless the tab that took them has reported by then. */
  private offerAgain(browser: string, ids: readonly string[], takenAt: number): void {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.offers.delete(timer);
      try {
        if (isUnreported(this.deps.db(), browser, ids, takenAt)) this.announce();
      } catch (err) {
        this.deps.log('ERROR', `[notify] whether a notification was shown could not be read: ${(err as Error).message}`);
      }
    }, NOTIFICATION_OFFER_AGAIN_MS);
    timer.unref();
    this.offers.add(timer);
  }

  /**
   * The words are for a page loaded before this version, which shows any event it does not know as a message
   * of its own. They say nothing of the notification.
   */
  private announce(): void {
    this.deps.announce({ type: NOTIFICATION_WAITING_EVENT, title: 'The Machine Manager has a notification', body: 'reload this page' });
  }

  private prune(): void {
    try {
      pruneNotifications(this.deps.db(), this.deps.now());
    } catch (err) {
      this.deps.log('ERROR', `[notify] old notifications could not be deleted: ${(err as Error).message}`);
    }
  }
}

function shownWorkspace(name: string): string {
  return oneLine(name, MAX_SHOWN_WORKSPACE);
}

/** Tower's own: its database, its memory of the running workspaces, and the machine config. */
export function towerNotificationDeps(ports: Pick<NotificationServiceDeps, 'announce' | 'log' | 'stuck'>): NotificationServiceDeps {
  const setting = new AttentionChangesSettingReader();
  return {
    db: getGlobalDb,
    now: () => Date.now(),
    running: runningWorkspacePaths,
    decisions: towerDecisionsToCompare,
    threads: towerThreadReader,
    names: () => {
      const registered = getRegisteredWorkspaces();
      const running = runningWorkspacePaths();
      return (workspacePath) => printableAddressName(workspacePath, registered, running).name ?? workspacePath;
    },
    managerState: () => machineManagerPresence()?.state().state ?? null,
    setting: () => setting.read(),
    ...ports,
  };
}

let towerService: NotificationService | null = null;

/** Start Tower's notification service. Started before any request is answered, so the routes always have it. */
export function startNotifications(deps: NotificationServiceDeps): void {
  if (towerService !== null) return;
  towerService = new NotificationService(deps);
  towerService.start();
}

/** Stop it (Tower's shutdown). */
export function stopNotifications(): void {
  towerService?.stop();
  towerService = null;
}

/** Tower's notification service. Throws when it is not running: Tower is stopping. */
export function notificationService(): NotificationService {
  if (towerService === null) throw new Error("Tower's notification service is not running");
  return towerService;
}
