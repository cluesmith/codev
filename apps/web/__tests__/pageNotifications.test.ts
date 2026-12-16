/**
 * Spec 2296: this browser's notifications, with a stand-in for each kind of browser and for Tower: whether
 * they are on here, the press that turns them on, when what waits is asked for, what is shown, and what is
 * reported back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsManagerState, TakenNotification } from '@cluesmith/codev-types';
import { browserName } from '../src/pane/notifications/browserName.js';
import {
  ASK_AGAIN_MS,
  BROWSER_ID_KEY,
  CANNOT_SHOW_KEY,
  NOTIFICATION_REQUEST_TIMEOUT_MS,
  SHOWN_AFTER_MS,
  createPageNotifications,
  type PageNotificationsDeps,
  type PressTarget,
  type ShowOptions,
} from '../src/pane/notifications/pageNotifications.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const flush = () => vi.advanceTimersByTimeAsync(0);

const ID = 'browser-0001';

interface Request { method: string; path: string; body: Record<string, unknown>; headers: Record<string, string> }

/** A stand-in Tower: the browsers it has on, what waits for one, and every request made of it. */
function towerDouble() {
  const tower = {
    on: new Set<string>(),
    waits: [] as TakenNotification[],
    /** Those a browser failed to show: given again only for the page's own message. */
    failed: [] as TakenNotification[],
    manager: 'listening' as NotificationsManagerState,
    requests: [] as Request[],
    /** Answers in place of the usual one when it returns something. */
    instead: null as null | ((request: Request) => Promise<Response> | Response | undefined),
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const given = new Map<string, TakenNotification>();
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    expect(url.startsWith('./api/notifications/')).toBe(true);
    const request: Request = {
      method: init.method!,
      path: url.slice('./api/notifications/'.length),
      body: JSON.parse(init.body as string),
      headers: init.headers as Record<string, string>,
    };
    tower.requests.push(request);
    const other = tower.instead?.(request);
    if (other !== undefined) {
      return Promise.race([other, new Promise<never>((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))))]);
    }
    if (request.path.startsWith('targets/')) {
      const id = request.path.slice('targets/'.length);
      if (request.body.on) tower.on.add(id);
      else tower.on.delete(id);
      return json(200, { ok: true, on: request.body.on });
    }
    if (request.path === 'take') {
      const forPage = request.body.as === 'page';
      if (!forPage && !tower.on.has(request.body.browser as string)) return json(409, { ok: false, code: 'target-off', message: 'This browser does not have notifications on.' });
      const notifications = [...(forPage ? tower.failed.splice(0) : []), ...tower.waits.splice(0)];
      for (const one of notifications) given.set(one.id, one);
      return json(200, { notifications, manager: tower.manager });
    }
    if (request.body.state === 'failed') tower.failed.push(given.get(request.path.split('/')[0])!);
    return json(200, { ok: true });
  };
  const paths = () => tower.requests.map((r) => `${r.method} ${r.path}`);
  const reports = () => tower.requests.filter((r) => r.path.endsWith('/report')).map((r) => [r.path.split('/')[0], r.body.state, ...(r.body.reason === undefined ? [] : [r.body.reason])]);
  const takes = (as = 'browser-tab') => tower.requests.filter((r) => r.path === 'take' && r.body.as === as).length;
  return { tower, fetch, json, paths, reports, takes };
}

type Kind = 'shows' | 'absent' | 'throws' | 'never says' | 'fails';

/** A stand-in for a browser's `Notification`, of one kind. */
function browserDouble(kind: Kind, permission: NotificationPermission, answers: NotificationPermission = 'granted') {
  const made: Array<{ title: string; options: ShowOptions; notification: FakeNotification }> = [];
  const closed: string[] = [];
  const requested = vi.fn(async () => {
    FakeNotification.permission = answers;
    return answers;
  });
  class FakeNotification {
    static permission: NotificationPermission = permission;
    static requestPermission = requested;
    onshow: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclick: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    constructor(private readonly title: string, options: ShowOptions = {}) {
      if (kind === 'throws') throw new TypeError('Illegal constructor');
      made.push({ title, options, notification: this });
      if (kind === 'shows') queueMicrotask(() => this.onshow?.(new Event('show')));
      if (kind === 'fails') queueMicrotask(() => this.onerror?.(new Event('error')));
    }
    close() {
      closed.push(this.title);
      this.onclose?.(new Event('close'));
    }
  }
  return { api: kind === 'absent' ? null : FakeNotification, made, closed, requested, set: (next: NotificationPermission) => { FakeNotification.permission = next; } };
}

function storageDouble(initial: Record<string, string> = {}) {
  const kept = new Map(Object.entries(initial));
  return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
}

interface Setup {
  kind?: Kind;
  permission?: NotificationPermission;
  answers?: NotificationPermission;
  stored?: Record<string, string>;
  deps?: Partial<PageNotificationsDeps>;
  /** Tower has this browser on, under {@link ID}, and it may show them. */
  on?: boolean;
  /** The page has its tabs, so it also asks for what its own message shows. */
  tabs?: boolean;
}

function page({ kind = 'shows', permission, answers, stored, deps = {}, on = false, tabs = false }: Setup = {}) {
  const tower = towerDouble();
  const browser = browserDouble(kind, permission ?? (on ? 'granted' : 'default'), answers);
  const storage = storageDouble(stored ?? (on ? { [BROWSER_ID_KEY]: ID } : {}));
  if (on) tower.tower.on.add(ID);
  const looks = new Set<() => void>();
  const seen = { visible: true };
  const opened: PressTarget[] = [];
  let made = 0;
  const all: PageNotificationsDeps = {
    secure: true,
    notificationApi: () => browser.api as unknown as ReturnType<PageNotificationsDeps['notificationApi']>,
    name: 'Chrome on Mac',
    userAgent: 'Chrome/1',
    storage,
    newId: () => `new-browser-${++made}`,
    fetch: tower.fetch,
    authHeaders: () => ({ 'codev-tower-key': 'k' }),
    baseUrl: './',
    pagePath: '/t/home/',
    visibility: {
      visible: () => seen.visible,
      subscribe(listener) {
        looks.add(listener);
        return () => { looks.delete(listener); };
      },
    },
    hasTabs: () => tabs,
    open: (target) => { opened.push(target); },
    ...deps,
  };
  const notifications = createPageNotifications(all);
  const look = (visible: boolean) => {
    seen.visible = visible;
    for (const listener of looks) listener();
  };
  const waiting = () => notifications.towerEvent({ type: 'notification-waiting' });
  return { ...tower, browser, storage, notifications, look, waiting, opened, here: () => notifications.get().here, deps: all };
}

let nth = 0;
function taken(fields: Partial<TakenNotification> = {}): TakenNotification {
  nth += 1;
  return { id: `n${nth}`, at: '2026-12-14T18:00:00.000Z', title: `shop · main-${nth}`, text: `Words ${nth}`, workspace: '/w/shop', item: `main-${nth}`, ...fields };
}

describe('Spec 2296: whether notifications are on in this browser', () => {
  it('a browser never asked is off: nothing is asked of it or of Tower', async () => {
    const p = page();
    p.notifications.start();
    await flush();
    expect(p.here()).toBe('off');
    expect(p.browser.requested).not.toHaveBeenCalled();
    expect(p.tower.requests).toEqual([]);
    expect(p.storage.kept.size).toBe(0);
  });

  it('a permission given long ago turns nothing on', async () => {
    const p = page({ permission: 'granted' });
    p.notifications.start();
    await flush();
    expect(p.here()).toBe('off');
    expect(p.tower.requests).toEqual([]);
    expect(p.browser.made).toEqual([]);
  });

  it('each browser that cannot: not https first, no Notification, refused earlier, and one that threw before', async () => {
    for (const [setup, here] of [
      [{ deps: { secure: false } }, 'not-secure'],
      [{ kind: 'absent', deps: { secure: false } }, 'not-secure'],
      [{ kind: 'absent' }, 'cannot-show'],
      [{ permission: 'denied' }, 'blocked'],
      [{ permission: 'granted', stored: { [CANNOT_SHOW_KEY]: 'Chrome/1' } }, 'cannot-show'],
      // A newer version of it is tried again.
      [{ permission: 'granted', stored: { [CANNOT_SHOW_KEY]: 'Chrome/0' } }, 'off'],
    ] as Array<[Setup, string]>) {
      const p = page(setup);
      p.notifications.start();
      await flush();
      expect(p.here(), JSON.stringify(setup)).toBe(here);
      expect(p.tower.requests).toEqual([]);
      expect(p.browser.requested).not.toHaveBeenCalled();
    }
  });

  it('on when Tower says so, with whether the Machine Manager is choosing any', async () => {
    const p = page({ on: true });
    p.tower.manager = 'not-told';
    expect(p.here()).toBe('unread');
    p.notifications.start();
    await flush();
    expect(p.notifications.get()).toEqual({ here: 'on', manager: 'not-told', justTurnedOn: false, busy: false, error: null, waited: [] });
    expect(p.tower.requests).toEqual([{
      method: 'POST', path: 'take', body: { browser: ID, name: 'Chrome on Mac', as: 'browser-tab' },
      headers: { 'Content-Type': 'application/json', 'codev-tower-key': 'k' },
    }]);
  });

  it('off when Tower says it is not on, as after another tab turned it off or 30 days unseen', async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    expect(p.here()).toBe('on');
    p.tower.on.clear();
    p.look(true);
    await flush();
    expect(p.notifications.get()).toMatchObject({ here: 'off', manager: null, error: null });
  });

  it('on again without a press when another tab of this browser turned them on', async () => {
    const p = page({ permission: 'granted', stored: { [BROWSER_ID_KEY]: ID } });
    p.notifications.start();
    await flush();
    expect(p.here()).toBe('off');
    p.tower.on.add(ID);
    p.tower.waits.push(taken());
    p.waiting();
    await flush();
    expect(p.here()).toBe('on');
    expect(p.browser.made).toHaveLength(1);
  });

  it('permission withdrawn: the line says so, and Tower is told once', async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    p.browser.set('denied');
    p.look(true);
    await flush();
    expect(p.here()).toBe('blocked');
    expect(p.paths()).toEqual(['POST take', `PUT targets/${ID}`]);
    expect(p.tower.on.size).toBe(0);
    p.browser.set('default');
    p.look(true);
    await flush();
    expect(p.here()).toBe('off');
    expect(p.tower.requests).toHaveLength(2);
  });

  it('told again when the first telling failed, and after another withdrawal', async () => {
    const p = page({ on: true });
    p.browser.set('denied');
    p.tower.instead = () => p.json(500, {});
    p.notifications.start();
    await flush();
    expect(p.here()).toBe('blocked');
    p.tower.instead = null;
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
    expect(p.tower.on.size).toBe(0);
    // Allowed again, and turned on in another tab; then withdrawn again.
    p.browser.set('granted');
    p.tower.on.add(ID);
    p.look(true);
    await flush();
    expect(p.here()).toBe('on');
    p.browser.set('denied');
    p.look(true);
    await flush();
    expect(p.tower.on.size).toBe(0);
  });

  it('a first read that fails says it could not be read, and why; then the answer replaces that', async () => {
    const p = page({ on: true });
    for (const [instead, why] of [
      [() => p.json(500, { message: 'Tower is starting' }), 'Tower is starting'],
      [() => p.json(503, 'x'), 'Tower answered 503'],
      [() => p.json(404, { error: 'Not found' }), 'Tower answered 404'],
      [() => Promise.reject(new Error('Failed to fetch')), 'Tower could not be reached (Failed to fetch)'],
      [() => p.json(200, { notifications: [] }), "Tower's answer was not in the expected form"],
      [() => p.json(200, { notifications: [{ id: 1 }], manager: 'listening' }), "Tower's answer was not in the expected form"],
      [() => p.json(200, { notifications: [], manager: 'asleep' }), "Tower's answer was not in the expected form"],
    ] as Array<[() => Response | Promise<Response>, string]>) {
      p.tower.instead = instead;
      p.notifications.start();
      p.look(true);
      await flush();
      expect(p.notifications.get()).toMatchObject({ here: 'unread', error: `Whether notifications are on in this browser could not be read: ${why}.` });
    }
    p.tower.instead = null;
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
    expect(p.notifications.get()).toMatchObject({ here: 'on', error: null });
  });

  it('a read that fails later changes nothing said of this browser', async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    p.tower.instead = () => p.json(500, {});
    p.look(true);
    await flush();
    expect(p.notifications.get()).toMatchObject({ here: 'on', error: null });
  });

  it('no answer within the limit is a failure', async () => {
    const p = page({ on: true });
    p.tower.instead = () => new Promise(() => {});
    p.notifications.start();
    await vi.advanceTimersByTimeAsync(NOTIFICATION_REQUEST_TIMEOUT_MS);
    expect(p.notifications.get().error).toBe('Whether notifications are on in this browser could not be read: Tower did not answer within 10 seconds.');
  });
});

describe('Spec 2296: turning them on and off', () => {
  it('the press asks the browser, turns this browser on at Tower under a new id, shows the first one, then asks what waits', async () => {
    const p = page();
    p.notifications.start();
    await flush();
    p.tower.waits.push(taken({ id: 'waited', title: 'shop · main-9' }));
    const pressed = p.notifications.turnOn();
    // Before anything is awaited, or the browser would take it as no press.
    expect(p.browser.requested).toHaveBeenCalledTimes(1);
    await pressed;
    expect(p.storage.kept.get(BROWSER_ID_KEY)).toBe('new-browser-1');
    expect(p.tower.requests[0]).toMatchObject({ method: 'PUT', path: 'targets/new-browser-1', body: { on: true, name: 'Chrome on Mac' } });
    expect(p.browser.made.map((m) => m.title)).toEqual(['Notifications are on']);
    expect(p.notifications.get()).toMatchObject({ here: 'on', justTurnedOn: true, busy: false, error: null });
    await flush();
    expect(p.browser.made.map((m) => m.title)).toEqual(['Notifications are on', 'shop · main-9']);
    expect(p.notifications.get()).toMatchObject({ here: 'on', manager: 'listening', justTurnedOn: true });
    // Nothing of the first one is reported: Tower knows no such notification.
    expect(p.reports()).toEqual([['waited', 'shown']]);
  });

  it('allowed already: turned on with nothing asked of the browser, under the id it has', async () => {
    const p = page({ permission: 'granted', stored: { [BROWSER_ID_KEY]: ID } });
    await p.notifications.turnOn();
    expect(p.browser.requested).not.toHaveBeenCalled();
    expect(p.tower.on).toEqual(new Set([ID]));
    expect(p.here()).toBe('on');
  });

  it('an id that Tower would not take is replaced', async () => {
    const p = page({ permission: 'granted', stored: { [BROWSER_ID_KEY]: 'a b' } });
    p.notifications.start();
    await flush();
    expect(p.tower.requests).toEqual([]);
    await p.notifications.turnOn();
    expect(p.tower.on).toEqual(new Set(['new-browser-1']));
  });

  it('refused: blocked, and Tower is not asked; closed without an answer: still off', async () => {
    const refused = page({ answers: 'denied' });
    await refused.notifications.turnOn();
    expect(refused.here()).toBe('blocked');
    expect(refused.tower.requests).toEqual([]);
    expect(refused.browser.made).toEqual([]);

    const closed = page({ answers: 'default' });
    closed.notifications.start();
    await flush();
    await closed.notifications.turnOn();
    expect(closed.notifications.get()).toMatchObject({ here: 'off', error: null, busy: false });
    expect(closed.tower.requests).toEqual([]);
  });

  it('a browser that throws at its first one cannot show any: said here, remembered, and Tower has it off again', async () => {
    const p = page({ kind: 'throws' });
    p.notifications.start();
    await p.notifications.turnOn();
    await flush();
    expect(p.notifications.get()).toMatchObject({ here: 'cannot-show', justTurnedOn: false });
    expect(p.paths()).toEqual(['PUT targets/new-browser-1', 'PUT targets/new-browser-1']);
    expect(p.tower.on.size).toBe(0);
    expect(p.storage.kept.get(CANNOT_SHOW_KEY)).toBe('Chrome/1');
  });

  it('Tower refuses, or cannot be reached: said beside the button, nothing shown, and the next press starts afresh', async () => {
    const p = page({ permission: 'granted' });
    p.notifications.start();
    await flush();
    p.tower.instead = () => Promise.reject(new Error('Failed to fetch'));
    await p.notifications.turnOn();
    expect(p.notifications.get()).toMatchObject({ here: 'off', busy: false, error: 'Notifications could not be turned on: Tower could not be reached (Failed to fetch).' });
    expect(p.browser.made).toEqual([]);
    p.tower.instead = null;
    // An answer that it is off takes nothing from what the press said.
    p.look(true);
    await flush();
    expect(p.notifications.get().error).not.toBeNull();
    await p.notifications.turnOn();
    expect(p.notifications.get()).toMatchObject({ here: 'on', error: null });
  });

  it('a browser whose permission request fails says why', async () => {
    const p = page();
    p.browser.requested.mockRejectedValue(new Error('not from a press'));
    await p.notifications.turnOn();
    expect(p.notifications.get().error).toBe('Notifications could not be turned on: not from a press.');
    expect(p.tower.requests).toEqual([]);
  });

  it('a browser that stores nothing is not turned on: each tab of it would be a browser of its own', async () => {
    const refuses = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    for (const storage of [null, refuses]) {
      const p = page({ permission: 'granted', deps: { storage } });
      p.notifications.start();
      await p.notifications.turnOn();
      expect(p.notifications.get()).toMatchObject({ here: 'off', error: 'Notifications could not be turned on: this browser does not let the page store anything.' });
      expect(p.tower.requests).toEqual([]);
    }
  });

  it('two presses turn it on once', async () => {
    const p = page();
    await Promise.all([p.notifications.turnOn(), p.notifications.turnOn()]);
    expect(p.paths().filter((path) => path.startsWith('PUT'))).toHaveLength(1);
    expect(p.browser.made).toHaveLength(1);
  });

  it('Turn off: Tower is told, and the line says so; when it cannot be, they are still on and it says why', async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    p.tower.instead = () => p.json(500, {});
    await p.notifications.turnOff();
    expect(p.notifications.get()).toMatchObject({ here: 'on', busy: false, error: 'Notifications could not be turned off: Tower answered 500.' });
    p.tower.instead = null;
    await p.notifications.turnOff();
    expect(p.tower.on.size).toBe(0);
    expect(p.notifications.get()).toMatchObject({ here: 'off', manager: null, error: null });
    await flush();
    expect(p.here()).toBe('off');
  });

  it('an answer that was on its way when Turn off was pressed does not turn the line on again', async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    let answer!: (response: Response) => void;
    p.tower.instead = (request) => (request.path === 'take' ? new Promise((resolve) => { answer = resolve; }) : undefined);
    p.look(true);
    await flush();
    const off = p.notifications.turnOff();
    expect(p.notifications.get().busy).toBe(true);
    p.tower.instead = null;
    answer(p.json(200, { notifications: [], manager: 'listening' }));
    await off;
    await flush();
    expect(p.here()).toBe('off');
  });
});

describe('Spec 2296: when the page asks for what waits', () => {
  it("on starting, when the page's stream connects, when one waits, when the page is looked at; for nothing else", async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    expect(p.takes()).toBe(1);
    p.notifications.towerEvent({ type: 'connected' });
    await flush();
    expect(p.takes()).toBe(2);
    p.waiting();
    await flush();
    expect(p.takes()).toBe(3);
    p.look(false);
    await flush();
    expect(p.takes()).toBe(3);
    p.look(true);
    await flush();
    expect(p.takes()).toBe(4);
    for (const payload of [null, undefined, 'connected', 7, [], {}, { type: 'overview-changed' }, { type: 'info', title: 'x', body: 'y' }]) p.notifications.towerEvent(payload);
    await vi.advanceTimersByTimeAsync(10 * ASK_AGAIN_MS);
    expect(p.takes()).toBe(4);
  });

  it('a hidden tab that is on asks too, so it shows from behind other windows', async () => {
    const p = page({ on: true });
    p.look(false);
    p.notifications.start();
    await flush();
    p.tower.waits.push(taken());
    p.waiting();
    await flush();
    expect(p.browser.made).toHaveLength(1);
  });

  it('an event that comes while it is asking is asked for afterwards, once, however many came', async () => {
    const p = page({ on: true });
    let answer!: (response: Response) => void;
    p.tower.instead = () => new Promise((resolve) => { answer = resolve; });
    p.notifications.start();
    await flush();
    expect(p.takes()).toBe(1);
    p.waiting();
    p.waiting();
    p.waiting();
    await flush();
    expect(p.takes()).toBe(1);
    p.tower.instead = null;
    p.tower.waits.push(taken({ id: 'late' }));
    answer(p.json(200, { notifications: [], manager: 'listening' }));
    await flush();
    expect(p.takes()).toBe(2);
    expect(p.reports()).toEqual([['late', 'shown']]);
  });

  it("one that failed while Tower could not be reached is made again when the stream returns", async () => {
    const p = page({ on: true });
    p.notifications.start();
    await flush();
    p.tower.instead = () => Promise.reject(new Error('Failed to fetch'));
    p.waiting();
    await flush();
    expect(p.browser.made).toEqual([]);
    p.tower.instead = null;
    p.tower.waits.push(taken());
    p.notifications.towerEvent({ type: 'connected' });
    await flush();
    expect(p.browser.made).toHaveLength(1);
    // The one that was due after the failure is not made as well.
    const takes = p.takes();
    await vi.advanceTimersByTimeAsync(2 * ASK_AGAIN_MS);
    expect(p.takes()).toBe(takes);
  });

  it('and a while later when nothing else asks', async () => {
    const p = page({ on: true });
    p.tower.instead = () => p.json(500, {});
    p.notifications.start();
    await flush();
    expect(p.takes()).toBe(1);
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS - 1);
    expect(p.takes()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(p.takes()).toBe(2);
  });

  it("when the Machine Manager's state changes while they are on, for what the line says of it", async () => {
    const p = page({ on: true });
    const manager = (state: string | null) => p.notifications.managerChanged(state === null ? null : ({ state } as never));
    p.notifications.start();
    await flush();
    manager('running');
    manager('running');
    await flush();
    expect(p.takes()).toBe(1);
    p.tower.manager = 'not-listening';
    manager('failed');
    await flush();
    expect(p.notifications.get().manager).toBe('not-listening');
    p.tower.manager = 'off';
    manager(null);
    await flush();
    expect(p.notifications.get().manager).toBe('off');
    expect(p.takes()).toBe(3);

    const off = page();
    off.notifications.start();
    off.notifications.managerChanged({ state: 'running' } as never);
    off.notifications.managerChanged({ state: 'failed' } as never);
    await flush();
    expect(off.tower.requests).toEqual([]);
  });

  it('stopped: it asks no more, also after a failure or a look', async () => {
    const p = page({ on: true });
    p.tower.instead = () => p.json(500, {});
    p.notifications.start();
    await flush();
    p.notifications.stop();
    p.look(true);
    p.waiting();
    await vi.advanceTimersByTimeAsync(2 * ASK_AGAIN_MS);
    expect(p.takes()).toBe(1);
  });
});

describe('Spec 2296: what is shown, and reported', () => {
  async function showing(notifications: TakenNotification[], kind: Kind = 'shows') {
    const p = page({ on: true, kind });
    p.tower.waits.push(...notifications);
    p.notifications.start();
    await flush();
    return p;
  }

  it('each with its title and words, staying until pressed or closed, and alerting again in the place of an earlier one', async () => {
    const p = await showing([taken({ id: 'a', title: 'shop · main-1', text: 'Which cover?', item: 'main-1' })]);
    expect(p.browser.made).toHaveLength(1);
    expect(p.browser.made[0]).toMatchObject({ title: 'shop · main-1', options: { body: 'Which cover?', requireInteraction: true, renotify: true } });
    expect(p.reports()).toEqual([['a', 'shown']]);
    expect(p.tower.requests.at(-1)!.body).toEqual({ browser: ID, state: 'shown' });
    expect(p.browser.closed).toEqual([]);
  });

  it("one tag for each item; one that is about no item has its own; and another Tower's on the same address never shares one", async () => {
    const p = await showing([taken({ item: 'main-1' }), taken({ item: 'main-1' }), taken({ workspace: null, item: null })]);
    p.tower.waits.push(taken({ workspace: '/w/books', item: 'main-1' }), taken({ workspace: null, item: null }));
    p.waiting();
    await flush();
    const tags = p.browser.made.map((m) => m.options.tag!);
    expect(tags[0]).toBe(tags[1]);
    expect(new Set(tags).size).toBe(4);

    const other = page({ on: true, deps: { pagePath: '/t/work/' } });
    other.tower.waits.push(taken({ item: 'main-1' }));
    other.notifications.start();
    await flush();
    expect(tags).not.toContain(other.browser.made[0].options.tag);
  });

  it('three show apart; more than three as one, whose press and closing are told of each', async () => {
    expect((await showing([taken(), taken(), taken()])).browser.made).toHaveLength(3);
    const five = [taken(), taken(), taken(), taken(), taken()];
    const p = await showing(five);
    expect(p.browser.made.map((m) => m.title)).toEqual(['5 notifications while this page was closed']);
    expect(p.reports()).toEqual(five.map((one) => [one.id, 'shown']));
    p.browser.made[0].notification.onclick!(new Event('click'));
    await flush();
    expect(p.reports().slice(5)).toEqual(five.map((one) => [one.id, 'pressed']));
  });

  it('a press leads to the item, to the Attention tab for several shown as one, or only to the page', async () => {
    const p = await showing([taken({ workspace: '/w/shop', item: 'main-1' }), taken({ workspace: null, item: null })]);
    for (const { notification } of p.browser.made) notification.onclick!(new Event('click'));
    expect(p.opened).toEqual([{ to: 'item', workspace: '/w/shop', item: 'main-1' }, { to: 'page' }]);

    const several = await showing([taken(), taken(), taken(), taken()]);
    several.browser.made[0].notification.onclick!(new Event('click'));
    expect(several.opened).toEqual([{ to: 'attention' }]);

    const first = page({ permission: 'granted' });
    await first.notifications.turnOn();
    first.browser.made[0].notification.onclick!(new Event('click'));
    expect(first.opened).toEqual([{ to: 'page' }]);
    expect(first.browser.closed).toEqual(['Notifications are on']);
  });

  it('a press closes it and is the last thing told of it; closing one unpressed is told as that', async () => {
    const p = await showing([taken({ id: 'a' }), taken({ id: 'b' })]);
    const [a, b] = p.browser.made.map((m) => m.notification);
    a.onclick!(new Event('click'));
    b.close();
    await flush();
    expect(p.browser.closed).toHaveLength(2);
    expect(p.reports()).toEqual([['a', 'shown'], ['b', 'shown'], ['a', 'pressed'], ['b', 'closed']]);
    await vi.advanceTimersByTimeAsync(SHOWN_AFTER_MS);
    expect(p.reports()).toHaveLength(4);
  });

  it('a browser that never says it showed one is taken to have, after 3 seconds', async () => {
    const p = await showing([taken({ id: 'a' })], 'never says');
    await vi.advanceTimersByTimeAsync(SHOWN_AFTER_MS - 1);
    expect(p.reports()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(p.reports()).toEqual([['a', 'shown']]);
  });

  it('a browser that fails to show one, or throws: failed, with why, and never shown as well', async () => {
    const fails = await showing([taken({ id: 'a' })], 'fails');
    await vi.advanceTimersByTimeAsync(SHOWN_AFTER_MS);
    expect(fails.reports()).toEqual([['a', 'failed', 'The browser would not show it.']]);
    const throws = await showing([taken({ id: 'a' })], 'throws');
    await vi.advanceTimersByTimeAsync(SHOWN_AFTER_MS);
    expect(throws.reports()).toEqual([['a', 'failed', 'Illegal constructor']]);
  });

  it('an error after it was shown does not take that back', async () => {
    const p = await showing([taken({ id: 'a' })]);
    p.browser.made[0].notification.onerror!(new Event('error'));
    await flush();
    expect(p.reports()).toEqual([['a', 'shown']]);
  });

  it('a report that could not be sent goes before the next take, so nothing is offered again; one Tower refuses is dropped', async () => {
    const p = page({ on: true });
    p.tower.waits.push(taken({ id: 'a' }));
    p.tower.instead = (request) => (request.path === 'a/report' ? p.json(500, {}) : undefined);
    p.notifications.start();
    await flush();
    p.browser.made[0].notification.onclick!(new Event('click'));
    await flush();
    const before = p.tower.requests.length;
    p.waiting();
    await flush();
    // Still failing: what waits is not asked for, since the same one might come again.
    expect(p.paths().slice(before)).toEqual(['POST a/report']);
    p.tower.instead = null;
    p.notifications.towerEvent({ type: 'connected' });
    await flush();
    expect(p.paths().slice(before + 1)).toEqual(['POST a/report', 'POST take']);
    expect(p.reports().at(-1)).toEqual(['a', 'pressed']);

    p.tower.waits.push(taken({ id: 'b' }));
    p.tower.instead = (request) => (request.path === 'b/report' ? p.json(400, { ok: false, code: 'invalid', message: 'not given' }) : undefined);
    p.waiting();
    await flush();
    const after = p.tower.requests.length;
    p.waiting();
    await flush();
    expect(p.paths().slice(after)).toEqual(['POST take']);
  });
});

describe("Spec 2296: the page's own message", () => {
  /** A page with its tabs, where this browser shows no notification itself. */
  async function opened(setup: Setup, ...waits: TakenNotification[]) {
    const p = page({ tabs: true, ...setup });
    p.tower.waits.push(...waits);
    p.notifications.start();
    await flush();
    const waited = () => p.notifications.get().waited;
    return { ...p, waited, ids: () => waited().map((one) => one.ids) };
  }

  it.each([
    ['off, never asked', {}, 'off'],
    ['off, allowed long ago', { permission: 'granted' }, 'off'],
    ['off, with an id', { permission: 'granted', stored: { [BROWSER_ID_KEY]: ID } }, 'off'],
    ['refused', { permission: 'denied' }, 'blocked'],
    ['without Notification', { kind: 'absent' }, 'cannot-show'],
    ['not on https', { deps: { secure: false } }, 'not-secure'],
  ] as Array<[string, Setup, string]>)('%s: what waited shows in the page, and nothing is turned on', async (_name, setup, here) => {
    const p = await opened(setup, taken({ id: 'a' }), taken({ id: 'b' }));
    expect(p.ids()).toEqual([['a'], ['b']]);
    expect(p.here()).toBe(here);
    expect(p.tower.on.size).toBe(0);
    expect(p.tower.requests.filter((r) => r.body.on === true)).toEqual([]);
    expect(p.browser.requested).not.toHaveBeenCalled();
    expect(p.browser.made).toEqual([]);
    const take = p.tower.requests.find((r) => r.body.as === 'page')!;
    expect(take.body).toEqual({ browser: p.storage.kept.get(BROWSER_ID_KEY), name: 'Chrome on Mac', as: 'page' });
  });

  it('a new id is kept for the next page and other tabs, and Tower is not told that it is off', async () => {
    const p = await opened({});
    expect(p.storage.kept.get(BROWSER_ID_KEY)).toBe('new-browser-1');
    p.look(true);
    await flush();
    expect(p.paths()).toEqual(['POST take', 'POST take']);
    expect(p.tower.requests.map((r) => r.body.browser)).toEqual(['new-browser-1', 'new-browser-1']);
  });

  it('a browser that keeps nothing has one id for as long as the page is open', async () => {
    const p = await opened({ deps: { storage: null } }, taken({ id: 'a' }));
    p.look(true);
    await flush();
    const asked = p.tower.requests.map((r) => r.body.browser);
    expect(asked).toHaveLength(2);
    expect(new Set(asked).size).toBe(1);
    expect(p.ids()).toEqual([['a']]);
  });

  it('a page that cannot be seen asks for nothing, and asks when it is looked at; one with no tabs never does', async () => {
    const p = page({ tabs: true });
    p.look(false);
    p.notifications.start();
    p.waiting();
    await flush();
    expect(p.tower.requests).toEqual([]);
    p.tower.waits.push(taken({ id: 'a' }));
    p.look(true);
    await flush();
    expect(p.notifications.get().waited).toHaveLength(1);

    const none = await opened({ tabs: false }, taken());
    expect(none.tower.requests).toEqual([]);
    expect(none.ids()).toEqual([]);
  });

  it('drawn, then closed: each is told once, and closing empties it', async () => {
    const p = await opened({}, taken({ id: 'a' }), taken({ id: 'b' }));
    expect(p.reports()).toEqual([]);
    p.notifications.waitedShown(p.waited());
    p.notifications.waitedShown(p.waited());
    await flush();
    expect(p.reports()).toEqual([['a', 'shown'], ['b', 'shown']]);
    p.notifications.closeWaited();
    await flush();
    expect(p.reports().slice(2)).toEqual([['a', 'closed'], ['b', 'closed']]);
    expect(p.ids()).toEqual([]);
    expect(p.opened).toEqual([]);
    for (const report of p.tower.requests.filter((r) => r.path.endsWith('/report'))) expect(report.body.browser).toBe('new-browser-1');
  });

  it('a line pressed leads to its item, is told as pressed, and goes; the others stay', async () => {
    const p = await opened({}, taken({ id: 'a', workspace: '/w/shop', item: 'main-1' }), taken({ id: 'b' }));
    p.notifications.openWaited(p.waited()[0]);
    await flush();
    expect(p.opened).toEqual([{ to: 'item', workspace: '/w/shop', item: 'main-1' }]);
    expect(p.reports()).toEqual([['a', 'pressed']]);
    expect(p.ids()).toEqual([['b']]);
  });

  it('a later one about the same item takes its place, last, and stands for both; one about no item never does', async () => {
    const p = await opened({}, taken({ id: 'a', item: 'main-1' }), taken({ id: 'b' }), taken({ id: 'x', workspace: null, item: null }));
    p.tower.waits.push(taken({ id: 'c', item: 'main-1', text: 'Answered' }), taken({ id: 'y', workspace: null, item: null }));
    p.waiting();
    await flush();
    expect(p.ids()).toEqual([['b'], ['x'], ['a', 'c'], ['y']]);
    expect(p.waited()[2].notification.text).toBe('Answered');
    p.notifications.openWaited(p.waited()[2]);
    await flush();
    expect(p.reports()).toEqual([['a', 'pressed'], ['c', 'pressed']]);
  });

  it('offered again because nothing was told of it in time, it is in the message once', async () => {
    const a = taken({ id: 'a' });
    const p = await opened({}, a);
    p.tower.waits.push(a);
    p.waiting();
    await flush();
    expect(p.ids()).toEqual([['a']]);
  });

  it('a browser that is on shows them itself; the page asks once on loading for one that an earlier page failed to show', async () => {
    const p = await opened({ on: true }, taken({ id: 'a' }));
    expect(p.browser.made).toHaveLength(1);
    expect(p.ids()).toEqual([]);
    expect([p.takes(), p.takes('page')]).toEqual([1, 1]);
    p.waiting();
    await flush();
    expect([p.takes(), p.takes('page')]).toEqual([2, 1]);

    const before = page({ on: true, tabs: true });
    before.tower.failed.push(taken({ id: 'b' }));
    before.notifications.start();
    await flush();
    expect(before.notifications.get()).toMatchObject({ here: 'on', waited: [{ ids: ['b'] }] });
  });

  it('one that the browser failed to show is shown in the page, once Tower knows, and when the page is looked at', async () => {
    const p = await opened({ on: true, kind: 'fails' });
    p.look(false);
    p.tower.waits.push(taken({ id: 'a' }));
    p.waiting();
    await flush();
    expect(p.reports()).toEqual([['a', 'failed', 'The browser would not show it.']]);
    expect(p.ids()).toEqual([]);
    p.look(true);
    await flush();
    expect(p.ids()).toEqual([['a']]);
    expect(p.here()).toBe('on');

    // In a page that is looked at, nothing more has to happen; nor when the first telling of it failed.
    for (const kind of ['fails', 'throws'] as const) {
      const seen = await opened({ on: true, kind });
      seen.tower.instead = (request) => (request.body.state === 'failed' ? seen.json(500, {}) : undefined);
      seen.tower.waits.push(taken({ id: 'b' }));
      seen.waiting();
      await flush();
      expect(seen.ids()).toEqual([]);
      seen.tower.instead = null;
      await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
      expect(seen.ids()).toEqual([['b']]);
    }
  });

  it('an ask that fails says nothing that is not so, and is made again', async () => {
    const p = page({ tabs: true });
    p.tower.waits.push(taken({ id: 'a' }));
    p.tower.instead = () => p.json(500, {});
    p.notifications.start();
    await flush();
    expect(p.notifications.get()).toMatchObject({ here: 'off', error: null, waited: [] });
    p.tower.instead = null;
    await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
    expect(p.notifications.get().waited).toHaveLength(1);
  });

  it('turning them on afterwards goes on under the same id', async () => {
    const p = await opened({}, taken({ id: 'a' }));
    await p.notifications.turnOn();
    await flush();
    expect(p.tower.on).toEqual(new Set(['new-browser-1']));
    expect(p.notifications.get()).toMatchObject({ here: 'on', waited: [{ ids: ['a'] }] });
  });
});

describe("Spec 2296: this browser's name, for a person", () => {
  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 0, 'Chrome on Mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', 0, 'Edge on Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', 0, 'Firefox on Linux'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15', 0, 'Safari on Mac'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15', 5, 'Safari on iPad'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1', 5, 'Safari on iPhone'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1', 5, 'Chrome on iPhone'],
    ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', 5, 'Chrome on Android'],
    ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36', 5, 'Samsung Internet on Android'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 OPR/124.0.0.0', 0, 'Opera on ChromeOS'],
    ['something else', 0, 'A browser'],
  ])('%s, %i touch points: %s', (userAgent, maxTouchPoints, name) => {
    expect(browserName({ userAgent, maxTouchPoints })).toBe(name);
  });
});
