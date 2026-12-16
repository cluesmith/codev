/**
 * Spec 2296: the notifications this browser shows while the Tower page is open in a tab of it: whether they
 * are on here, turning them on and off, and taking what waits from Tower, showing it and reporting back.
 *
 * - **Whether they are on is Tower's to say** (`target-off`). The page keeps only a random id, which the
 *   browser's tabs share, and asks under it whenever the browser allows notifications. So a permission given
 *   long ago turns nothing on, and a tab needs no word from another to know.
 * - **Permission is asked only in `turnOn`**, which the press of the button calls. Nothing else asks.
 * - **What waits** is asked for on starting, each time the page's stream connects, when Tower says that one
 *   waits, when the page is looked at again, and a while after an ask that failed. One ask at a time: one
 *   wanted while another is on its way is made after it, since a take gives only what was there when it began.
 * - **A browser that cannot show one from a page** is found by trying: its constructor is absent, or throws.
 * - **What waits shows in the page itself** (`waited`, drawn by `WaitedMessage`) where the browser does not show
 *   it: notifications are off or it cannot, or it failed to show that one. Only a page that can be seen, with
 *   its tabs, asks for those, and asking turns nothing on.
 * - **A press** tells Tower, and leads where the notification does (`open`): its item, or the Attention tab for
 *   several shown as one, or only the page.
 * - **A report that could not be sent** is sent before the next take, so Tower offers nothing again that was
 *   shown.
 *
 * Every URL is relative to the page's directory (`baseUrl`), so it works under a path prefix. The browser,
 * its storage, fetch, the timers and the page's visibility are handed in, so this is tested without one.
 */

import {
  NOTIFICATION_WAITING_EVENT,
  type MachineManagerState,
  type MachineManagerStateName,
  type NotificationChannel,
  type NotificationReportRequest,
  type NotificationsManagerState,
  type NotificationTakeResponse,
  type TakenNotification,
} from '@cluesmith/codev-types';

/** Where the browser keeps the random id its tabs share. */
export const BROWSER_ID_KEY = 'codev-tower-browser';
/** Where it keeps that it threw at its first notification: its own name and version, so a newer one is tried again. */
export const CANNOT_SHOW_KEY = 'codev-tower-cannot-notify';

/** A request with no answer by then has failed. */
export const NOTIFICATION_REQUEST_TIMEOUT_MS = 10_000;
/** How long after an ask that failed the next is made, with nothing else asking for one. */
export const ASK_AGAIN_MS = 30_000;
/** One that the browser has said nothing of by then is taken as shown: some never say. */
export const SHOWN_AFTER_MS = 3_000;
/** More than this many that waited together show as one; the page's own message has a line for this many. */
export const MOST_SHOWN_APART = 3;

/** Where a press leads: an item, the Attention tab, or only the page, which comes forward in any case. */
export type PressTarget = { to: 'item'; workspace: string; item: string } | { to: 'attention' } | { to: 'page' };

/** A notification the browser shows. */
export interface ShownNotification {
  onshow: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onclick: ((event: Event) => void) | null;
  onclose: ((event: Event) => void) | null;
  close(): void;
}

/** `renotify` is missing from TypeScript's own type. */
export type ShowOptions = NotificationOptions & { renotify?: boolean };

/** The browser's `Notification`. */
export interface NotificationApi {
  new (title: string, options?: ShowOptions): ShownNotification;
  readonly permission: NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
}

export interface PageNotificationsDeps {
  /** Whether the page came over https, or from this computer. */
  secure: boolean;
  /** The browser's `Notification`; null when it has none. */
  notificationApi: () => NotificationApi | null;
  /** What this browser is called, for a person. */
  name: string;
  userAgent: string;
  /** Null when the browser refuses it. */
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** A new browser id: 8 to 64 letters, digits and dashes. */
  newId: () => string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  authHeaders: () => Record<string, string>;
  /** The page's directory, relative: `./`. */
  baseUrl: string;
  /** The page's directory as the browser sees it (`/`, `/t/<tower>/`): two Towers may share an origin, and so its notifications. */
  pagePath: string;
  visibility: { visible(): boolean; subscribe(listener: () => void): () => void };
  /** Whether the page has its tabs, the Attention tab among them: `?pane=manager` has none. */
  hasTabs: () => boolean;
  /** Bring the page forward, and show `target` in it. Called from within the press. */
  open: (target: PressTarget) => void;
}

/** One line of the page's own message. */
export interface WaitedNotification {
  /** The latest about its item. */
  notification: TakenNotification;
  /** Those it stands for: itself, and earlier ones about the same item. */
  ids: readonly string[];
}

/**
 * - `unread`: Tower has not said yet.
 * - `not-secure`: neither https nor this computer. `cannot-show`: this browser shows none from a page.
 * - `blocked`: the person, or the browser, refused this page.
 */
export type NotificationsHere = 'unread' | 'off' | 'on' | 'not-secure' | 'cannot-show' | 'blocked';

export interface PageNotificationsState {
  here: NotificationsHere;
  /** While they are on: whether the Machine Manager is choosing any. Null until Tower has said. */
  manager: NotificationsManagerState | null;
  /** They were turned on here, in this tab, so the first one has just shown. */
  justTurnedOn: boolean;
  /** Tower is being told to turn them on or off. */
  busy: boolean;
  /** Why the last press, or the first read, failed. */
  error: string | null;
  /** What the page shows in its own message, oldest first; empty for no message. */
  waited: readonly WaitedNotification[];
}

export interface PageNotifications {
  get(): PageNotificationsState;
  subscribe(listener: () => void): () => void;
  /** Ask for what waits, and keep asking at the moments above. */
  start(): void;
  stop(): void;
  /** Ask the browser's permission, then turn them on. Call it from the press's own handler. */
  turnOn(): Promise<void>;
  turnOff(): Promise<void>;
  /** An event from the page's stream, its own `connected` among them. */
  towerEvent(payload: unknown): void;
  /** The Machine Manager's state from the page's status poll. When it changes, Tower is asked again whether any is being chosen. */
  managerChanged(state: MachineManagerState | null): void;
  /** The page's own message has been drawn with these. */
  waitedShown(shown: readonly WaitedNotification[]): void;
  /** A line of it was pressed: it leads to its item, and the line goes. */
  openWaited(one: WaitedNotification): void;
  /** It was closed. */
  closeWaited(): void;
}

type Answer =
  | { kind: 'ok'; body: unknown }
  /** Tower will not do this, and asking again changes nothing. */
  | { kind: 'refused'; code: string | null; reason: string }
  | { kind: 'failed'; reason: string };

type Report = { browser: string } & Pick<NotificationReportRequest, 'state' | 'reason'>;

const MANAGER_STATES: readonly NotificationsManagerState[] = ['listening', 'not-listening', 'off', 'not-told'];

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isTaken(value: unknown): value is TakenNotification {
  const stringOrNull = (field: unknown) => field === null || typeof field === 'string';
  return isRecord(value)
    && ['id', 'at', 'title', 'text'].every((key) => typeof value[key] === 'string')
    && stringOrNull(value.workspace) && stringOrNull(value.item);
}

function isTakeResponse(value: unknown): value is NotificationTakeResponse {
  return isRecord(value)
    && Array.isArray(value.notifications) && value.notifications.every(isTaken)
    && MANAGER_STATES.some((state) => state === value.manager);
}

async function refusal(response: Response): Promise<{ code: string | null; message: string | null }> {
  try {
    const body: unknown = await response.json();
    if (!isRecord(body)) return { code: null, message: null };
    return {
      code: typeof body.code === 'string' ? body.code : null,
      message: typeof body.message === 'string' && body.message !== '' ? body.message : null,
    };
  } catch {
    return { code: null, message: null };
  }
}

/** Where a notification leads. */
export function targetOf({ workspace, item }: TakenNotification): PressTarget {
  return workspace === null || item === null ? { to: 'page' } : { to: 'item', workspace, item };
}

/** What a notification is about: a later one about the same item takes the place of the earlier. */
function aboutKey(one: TakenNotification): string {
  return JSON.stringify(one.workspace === null || one.item === null ? ['one', one.id] : ['item', one.workspace, one.item]);
}

export function createPageNotifications(deps: PageNotificationsDeps): PageNotifications {
  let state: PageNotificationsState = { here: 'unread', manager: null, justTurnedOn: false, busy: false, error: null, waited: [] };
  const listeners = new Set<() => void>();
  let running = false;
  let stopVisibility: (() => void) | null = null;
  let askTimer: ReturnType<typeof setTimeout> | null = null;

  function publish(patch: Partial<PageNotificationsState>): void {
    const next = { ...state, ...patch };
    if ((Object.keys(next) as Array<keyof PageNotificationsState>).every((key) => next[key] === state[key])) return;
    state = next;
    for (const listener of listeners) listener();
  }

  /** Where this browser stands. Away from `on`, what was said of it there goes. */
  function stand(here: NotificationsHere, manager: NotificationsManagerState | null = null): void {
    publish({
      here,
      manager: here === 'on' ? manager : null,
      justTurnedOn: here === 'on' && state.justTurnedOn,
      // Why a press failed stays beside its button; why the first read did goes once there is an answer.
      error: here === state.here ? state.error : null,
    });
  }

  // --- This browser -----------------------------------------------------------

  /** Kept beside the stored ones, for a browser that refuses storage. */
  let threw = false;

  function stored(key: string): string | null {
    try {
      return deps.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  function store(key: string, value: string): boolean {
    try {
      deps.storage?.setItem(key, value);
    } catch {
      return false;
    }
    return stored(key) === value;
  }

  /** This browser's id; null when it has none that Tower would take. */
  function storedId(): string | null {
    const id = stored(BROWSER_ID_KEY);
    return id !== null && /^[A-Za-z0-9-]{8,64}$/.test(id) ? id : null;
  }

  /** Why this browser can show none; null when it can, once the person allows it. */
  function hindrance(): 'not-secure' | 'cannot-show' | 'blocked' | null {
    if (!deps.secure) return 'not-secure';
    const api = deps.notificationApi();
    if (api === null || threw || stored(CANNOT_SHOW_KEY) === deps.userAgent) return 'cannot-show';
    return api.permission === 'denied' ? 'blocked' : null;
  }

  // --- Tower ------------------------------------------------------------------

  async function call(method: 'POST' | 'PUT', path: string, body: unknown): Promise<Answer> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), NOTIFICATION_REQUEST_TIMEOUT_MS);
    try {
      const response = await deps.fetch(`${deps.baseUrl}api/notifications/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...deps.authHeaders() },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (response.ok) return { kind: 'ok', body: await response.json() };
      const { code, message } = await refusal(response);
      const reason = message ?? `Tower answered ${response.status}`;
      return response.status < 500 ? { kind: 'refused', code, reason } : { kind: 'failed', reason };
    } catch (err) {
      const late = controller.signal.aborted;
      return { kind: 'failed', reason: late ? `Tower did not answer within ${NOTIFICATION_REQUEST_TIMEOUT_MS / 1000} seconds` : `Tower could not be reached (${messageOf(err)})` };
    } finally {
      clearTimeout(timeout);
    }
  }

  const putTarget = (browser: string, body: { on: true; name: string } | { on: false }): Promise<Answer> =>
    call('PUT', `targets/${encodeURIComponent(browser)}`, body);

  /** What Tower has not yet taken of what became of each notification: the latest for each. */
  const unsent = new Map<string, Report>();

  async function send(id: string): Promise<Answer['kind']> {
    const report = unsent.get(id);
    if (report === undefined) return 'ok';
    const { kind } = await call('POST', `${encodeURIComponent(id)}/report`, report);
    if (kind === 'failed') return kind;
    if (unsent.get(id) === report) unsent.delete(id);
    // Tower now keeps it for the page's own message.
    if (report.state === 'failed') mayOwePage = true;
    return kind;
  }

  function report(ids: readonly string[], what: Report): void {
    for (const id of ids) {
      unsent.set(id, what);
      void send(id).then((kind) => {
        if (kind === 'failed') askLater();
        else if (what.state === 'failed') ask();
      });
    }
  }

  // --- Showing ----------------------------------------------------------------

  /** Those on the screen. Some browsers forget a notification's handlers with the last reference to it. */
  const showing = new Set<ShownNotification>();

  /** Show one for `ids`, report what becomes of it, and lead a press of it to `target`. */
  function showOne(api: NotificationApi, browser: string, ids: readonly string[], target: PressTarget, title: string, options: ShowOptions): void {
    let said = false;
    let over = false;
    const say = (what: Pick<Report, 'state' | 'reason'>): void => {
      if (over) return;
      over = what.state !== 'shown';
      if (said && what.state === 'shown') return;
      said = true;
      clearTimeout(timer);
      report(ids, { browser, ...what });
    };
    const timer = setTimeout(() => say({ state: 'shown' }), SHOWN_AFTER_MS);
    let notification: ShownNotification;
    try {
      notification = new api(title, { ...options, requireInteraction: true, renotify: true });
    } catch (err) {
      say({ state: 'failed', reason: messageOf(err) });
      return;
    }
    showing.add(notification);
    notification.onshow = () => say({ state: 'shown' });
    notification.onerror = () => {
      showing.delete(notification);
      if (!said) say({ state: 'failed', reason: 'The browser would not show it.' });
    };
    notification.onclick = () => {
      say({ state: 'pressed' });
      deps.open(target);
      notification.close();
    };
    notification.onclose = () => {
      showing.delete(notification);
      say({ state: 'closed' });
    };
  }

  function show(api: NotificationApi, browser: string, taken: readonly TakenNotification[]): void {
    if (taken.length > MOST_SHOWN_APART) {
      showOne(api, browser, taken.map((one) => one.id), { to: 'attention' }, `${taken.length} notifications while this page was closed`, { tag: `${deps.pagePath} waited` });
      return;
    }
    for (const one of taken) {
      // A later one about the same item has the same tag, so the browser puts it in the earlier one's place.
      showOne(api, browser, [one.id], targetOf(one), one.title, { body: one.text, tag: `${deps.pagePath} ${aboutKey(one)}` });
    }
  }

  // --- The page's own message ---------------------------------------------------

  /** The id of a browser that keeps none, for as long as this page is open. */
  let unkeptId: string | null = null;
  /** The browser id each was taken under. */
  const takenAs = new Map<string, string>();
  /** Those that Tower was told are shown. */
  const toldShown = new Set<string>();

  function tell(ids: readonly string[], state: Exclude<Report['state'], 'failed'>): void {
    for (const id of ids) report([id], { browser: takenAs.get(id)!, state });
  }

  function addWaited(browser: string, taken: readonly TakenNotification[]): void {
    if (taken.length === 0) return;
    const waited = new Map(state.waited.map((one) => [aboutKey(one.notification), one]));
    for (const notification of taken) {
      takenAs.set(notification.id, browser);
      const about = aboutKey(notification);
      const ids = [...new Set([...(waited.get(about)?.ids ?? []), notification.id])];
      // The latest goes last, also when it takes the place of an earlier one.
      waited.delete(about);
      waited.set(about, { notification, ids });
    }
    publish({ waited: [...waited.values()] });
  }

  // --- Asking for what waits --------------------------------------------------

  /** What is done with Tower, one thing after another, so that no answer is older than the press before it. */
  let last: Promise<void> = Promise.resolve();

  function inTurn(act: () => Promise<void>): Promise<void> {
    const done = last.then(act);
    last = done.catch((err: unknown) => console.error('Notifications:', err));
    return done;
  }

  let wanted = false;

  function ask(): void {
    if (!running || wanted) return;
    wanted = true;
    void inTurn(async () => {
      wanted = false;
      if (running) await askNow();
    }).catch(() => {});
  }

  function askLater(): void {
    if (!running || askTimer !== null) return;
    askTimer = setTimeout(() => {
      askTimer = null;
      ask();
    }, ASK_AGAIN_MS);
  }

  function failed(reason: string): void {
    if (state.here === 'unread') publish({ error: `Whether notifications are on in this browser could not be read: ${reason}.` });
    askLater();
  }

  /** Whether Tower knows that this browser, which may not show any now, is off. */
  let toldOff = false;
  /**
   * Whether Tower may hold one that this browser, though on, failed to show. Not known on loading: an earlier
   * page may have failed to show one.
   */
  let mayOwePage = true;

  async function askNow(): Promise<void> {
    if (askTimer !== null) clearTimeout(askTimer);
    askTimer = null;

    const browser = storedId();
    const hindered = hindrance();
    const api = deps.notificationApi();
    const allowed = hindered === null && api !== null && api.permission === 'granted';
    if (!allowed || browser === null) stand(hindered ?? 'off');

    const sent = await Promise.all([...unsent.keys()].map(send));
    if (sent.includes('failed')) return failed('what was shown could not be reported to Tower');

    if (allowed && browser !== null) {
      const answer = await take(browser, 'browser-tab');
      if (answer.kind === 'failed') return failed(answer.reason);
      if (answer.kind === 'off') stand('off');
      else {
        toldOff = false;
        stand('on', answer.body.manager);
        show(api, browser, answer.body.notifications);
      }
    } else if (browser !== null && !toldOff) {
      // The permission may have been withdrawn while Tower has this browser on.
      if ((await putTarget(browser, { on: false })).kind === 'failed') return askLater();
      toldOff = true;
    }
    await askForPage();
  }

  /** What waits and the browser does not show, for the page's own message, while the page can be seen. */
  async function askForPage(): Promise<void> {
    if (!deps.visibility.visible() || !deps.hasTabs() || (state.here === 'on' && !mayOwePage)) return;
    // Tower never had a browser on whose id is made here.
    if (storedId() === null) toldOff = true;
    const browser = keptId() ?? (unkeptId ??= deps.newId());
    mayOwePage = false;
    const answer = await take(browser, 'page');
    if (answer.kind === 'ok') return addWaited(browser, answer.body.notifications);
    mayOwePage = true;
    if (answer.kind === 'failed') failed(answer.reason);
  }

  async function take(browser: string, as: NotificationChannel): Promise<{ kind: 'ok'; body: NotificationTakeResponse } | { kind: 'off' } | { kind: 'failed'; reason: string }> {
    const answer = await call('POST', 'take', { browser, name: deps.name, as });
    if (answer.kind === 'refused' && answer.code === 'target-off') return { kind: 'off' };
    if (answer.kind !== 'ok') return { kind: 'failed', reason: answer.reason };
    if (!isTakeResponse(answer.body)) return { kind: 'failed', reason: "Tower's answer was not in the expected form" };
    return { kind: 'ok', body: answer.body };
  }

  // --- On and off -------------------------------------------------------------

  /** This browser's id, made and kept when it has none; null when the browser keeps nothing. */
  function keptId(): string | null {
    const kept = storedId();
    if (kept !== null) return kept;
    const id = deps.newId();
    return store(BROWSER_ID_KEY, id) ? id : null;
  }

  async function turnOnNow(api: NotificationApi): Promise<void> {
    if (state.here === 'on') return;
    const refused = (reason: string): void => publish({ error: `Notifications could not be turned on: ${reason}.` });
    const browser = keptId();
    // Without it each tab would be a browser of its own, and a new one each time it loads.
    if (browser === null) return refused('this browser does not let the page store anything');
    const answer = await putTarget(browser, { on: true, name: deps.name });
    if (answer.kind !== 'ok') return refused(answer.reason);
    toldOff = false;
    try {
      const first = new api('Notifications are on', { tag: `${deps.pagePath} on` });
      showing.add(first);
      first.onclick = () => {
        deps.open({ to: 'page' });
        first.close();
      };
      first.onclose = () => showing.delete(first);
    } catch {
      threw = true;
      store(CANNOT_SHOW_KEY, deps.userAgent);
      // The ask that follows tells Tower that this browser is off.
      return stand('cannot-show');
    }
    publish({ here: 'on', manager: null, justTurnedOn: true, error: null });
  }

  /** The Machine Manager's state as the page last said it; undefined before the first. */
  let managerBefore: MachineManagerStateName | null | undefined;

  async function whileBusy(act: () => Promise<void>): Promise<void> {
    if (state.busy) return;
    publish({ busy: true, error: null });
    try {
      await inTurn(act);
    } finally {
      publish({ busy: false });
      ask();
    }
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (running) return;
      running = true;
      stopVisibility = deps.visibility.subscribe(() => {
        if (deps.visibility.visible()) ask();
      });
      ask();
    },
    stop() {
      running = false;
      stopVisibility?.();
      stopVisibility = null;
      if (askTimer !== null) clearTimeout(askTimer);
      askTimer = null;
    },
    async turnOn() {
      const api = deps.notificationApi();
      if (hindrance() === null && api !== null && api.permission === 'default') {
        try {
          await api.requestPermission();
        } catch (err) {
          publish({ error: `Notifications could not be turned on: ${messageOf(err)}.` });
          return;
        }
      }
      const hindered = hindrance();
      if (hindered !== null || api === null) return stand(hindered ?? 'cannot-show');
      // Closed without an answer: still off, and the button still there.
      if (api.permission !== 'granted') return;
      await whileBusy(() => turnOnNow(api));
    },
    async turnOff() {
      await whileBusy(async () => {
        const browser = storedId();
        const answer = browser === null ? null : await putTarget(browser, { on: false });
        if (answer !== null && answer.kind !== 'ok') return publish({ error: `Notifications could not be turned off: ${answer.reason}.` });
        stand('off');
      });
    },
    towerEvent(payload) {
      if (isRecord(payload) && (payload.type === 'connected' || payload.type === NOTIFICATION_WAITING_EVENT)) ask();
    },
    managerChanged(manager) {
      const before = managerBefore;
      managerBefore = manager?.state ?? null;
      if (before !== undefined && managerBefore !== before && state.here === 'on') ask();
    },
    waitedShown(shown) {
      const ids = shown.flatMap((one) => one.ids).filter((id) => !toldShown.has(id));
      for (const id of ids) toldShown.add(id);
      tell(ids, 'shown');
    },
    openWaited(one) {
      tell(one.ids, 'pressed');
      publish({ waited: state.waited.filter((other) => other !== one) });
      deps.open(targetOf(one.notification));
    },
    closeWaited() {
      tell(state.waited.flatMap((one) => one.ids), 'closed');
      publish({ waited: [] });
    },
  };
}
