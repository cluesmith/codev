/**
 * Issue #2375: an open page loads itself again when the Tower it reconnected to runs another build, at
 * a moment when nothing is lost. The rule (`lib/buildReload.ts`): what holds a reload back, once per
 * build value, never with a value missing; and what the page reads to know it is safe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import {
  IDLE_MS,
  RELOADED_FOR_KEY,
  RETRY_MS,
  buildToReloadFor,
  countRequests,
  createBuildWatch,
  dialogOpen,
  holdsUnsent,
  safeToReload,
  trackActivity,
  type PageState,
  type ReloadMemory,
} from '../src/lib/buildReload.js';
import { Attachments } from '../src/conversation/input/AttachmentStrip.js';

const QUIET: PageState = { unsent: false, dialogOpen: false, requestsInFlight: 0, idleMs: IDLE_MS, hidden: false };

describe('safeToReload', () => {
  it('is safe with nothing held, after 30 seconds without a key, tap or scroll', () => {
    expect(safeToReload(QUIET)).toBe(true);
  });

  it.each([
    ['text or a picture not yet sent', { unsent: true }],
    ['a dialog open', { dialogOpen: true }],
    ['a request in flight', { requestsInFlight: 1 }],
    ['a key, tap or scroll under 30 seconds ago', { idleMs: IDLE_MS - 1 }],
  ])('is held back by %s', (_what, held) => {
    expect(safeToReload({ ...QUIET, ...held })).toBe(false);
  });

  it('a hidden page does not wait for quiet, and is held back by all the rest', () => {
    expect(safeToReload({ ...QUIET, idleMs: 0, hidden: true })).toBe(true);
    expect(safeToReload({ ...QUIET, hidden: true, unsent: true })).toBe(false);
    expect(safeToReload({ ...QUIET, hidden: true, dialogOpen: true })).toBe(false);
    expect(safeToReload({ ...QUIET, hidden: true, requestsInFlight: 2 })).toBe(false);
  });
});

describe('buildToReloadFor', () => {
  it("is the Tower's value when it differs from the page's", () => {
    expect(buildToReloadFor('a1', 'b2', null)).toBe('b2');
  });

  it('is none for the same build', () => {
    expect(buildToReloadFor('a1', 'a1', null)).toBeNull();
  });

  it.each([
    ['the page names none (a build with no stamp)', undefined, 'b2'],
    ['the page names an empty value', '', 'b2'],
    ['Tower names none (an older Tower)', 'a1', undefined],
    ['Tower names an empty value', 'a1', ''],
    ['Tower names something not a value', 'a1', 42],
  ])('is none when %s', (_why, page, tower) => {
    expect(buildToReloadFor(page, tower, null)).toBeNull();
  });

  it('is none for a value the page has reloaded for once, and the next one is reloaded for', () => {
    expect(buildToReloadFor('a1', 'b2', 'b2')).toBeNull();
    expect(buildToReloadFor('a1', 'c3', 'b2')).toBe('c3');
  });
});

/** A page's frames, its state and its memory, with the reload counted. */
function harness(options: { pageBuild?: unknown; memory?: ReloadMemory | null } = {}) {
  const state: PageState = { ...QUIET };
  const stored = new Map<string, string>();
  const memory: ReloadMemory = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => {
      stored.set(key, value);
    },
  };
  const reload = vi.fn();
  const reachable = vi.fn(async () => true);
  const watch = createBuildWatch({
    pageBuild: 'pageBuild' in options ? options.pageBuild : 'a1',
    memory: options.memory === undefined ? memory : options.memory,
    state: () => state,
    reachable,
    reload,
  });
  return { state, stored, reload, reachable, watch };
}

const connected = (build?: unknown) => ({ type: 'connected', id: 'c1', build });
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('createBuildWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reloads at once when Tower names another build and nothing holds it back, noting the value first', async () => {
    const page = harness();
    page.watch.onEvent(connected('b2'));
    await settle();
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.stored.get(RELOADED_FOR_KEY)).toBe('b2');
  });

  it('does not reload for the same build, a value missing on either side, or another frame', async () => {
    const page = harness();
    page.watch.onEvent(connected('a1'));
    page.watch.onEvent(connected());
    page.watch.onEvent({ type: 'overview-changed', build: 'b2' });
    page.watch.onEvent('not a frame');
    const stampless = harness({ pageBuild: undefined });
    stampless.watch.onEvent(connected('b2'));
    await settle(RETRY_MS * 3);
    expect(page.reload).not.toHaveBeenCalled();
    expect(stampless.reload).not.toHaveBeenCalled();
    expect(page.reachable).not.toHaveBeenCalled();
  });

  it.each([
    ['text not yet sent', { unsent: true }],
    ['a dialog open', { dialogOpen: true }],
    ['a request in flight', { requestsInFlight: 1 }],
    ['someone at the page', { idleMs: 0 }],
  ])('waits while %s, and reloads once that is gone', async (_what, held) => {
    const page = harness();
    Object.assign(page.state, held);
    page.watch.onEvent(connected('b2'));
    await settle(RETRY_MS * 3);
    expect(page.reload).not.toHaveBeenCalled();
    expect(page.stored.has(RELOADED_FOR_KEY)).toBe(false);
    Object.assign(page.state, QUIET);
    await settle(RETRY_MS);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('tries at once when the page is hidden, without waiting for quiet', async () => {
    const page = harness();
    page.state.idleMs = 0;
    page.watch.onEvent(connected('b2'));
    await settle();
    expect(page.reload).not.toHaveBeenCalled();
    page.state.hidden = true;
    page.watch.attempt();
    await settle();
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once for one value: a page reloaded for it that still differs stays as it is', async () => {
    const page = harness();
    page.stored.set(RELOADED_FOR_KEY, 'b2');
    page.watch.onEvent(connected('b2'));
    await settle(RETRY_MS * 3);
    expect(page.reload).not.toHaveBeenCalled();
    page.watch.onEvent(connected('c3'));
    await settle();
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.stored.get(RELOADED_FOR_KEY)).toBe('c3');
  });

  it('does not reload when the session storage cannot be had, read or written', async () => {
    const none = harness({ memory: null });
    const unreadable = harness({ memory: { getItem: () => { throw new Error('denied'); }, setItem: () => {} } });
    const unwritable = harness({ memory: { getItem: () => null, setItem: () => { throw new Error('quota'); } } });
    for (const page of [none, unreadable, unwritable]) page.watch.onEvent(connected('b2'));
    await settle(RETRY_MS * 3);
    expect(none.reload).not.toHaveBeenCalled();
    expect(unreadable.reload).not.toHaveBeenCalled();
    expect(unwritable.reload).not.toHaveBeenCalled();
  });

  it('waits while Tower does not answer for the page, and reloads once it does', async () => {
    const page = harness();
    page.reachable.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('network'));
    page.watch.onEvent(connected('b2'));
    await settle();
    expect(page.reload).not.toHaveBeenCalled();
    await settle(RETRY_MS);
    expect(page.reload).not.toHaveBeenCalled();
    await settle(RETRY_MS);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('looks again after asking Tower: text typed meanwhile holds it back', async () => {
    const page = harness();
    page.reachable.mockImplementationOnce(async () => {
      page.state.unsent = true;
      return true;
    });
    page.watch.onEvent(connected('b2'));
    await settle(RETRY_MS * 2);
    expect(page.reload).not.toHaveBeenCalled();
    page.state.unsent = false;
    await settle(RETRY_MS);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('a value Tower names while it is being asked is tried in its turn', async () => {
    const page = harness();
    let answer!: (ok: boolean) => void;
    page.reachable.mockImplementationOnce(() => new Promise<boolean>(resolve => {
      answer = resolve;
    }));
    page.watch.onEvent(connected('b2'));
    page.watch.onEvent(connected('c3'));
    answer(true);
    await settle();
    expect(page.reload).not.toHaveBeenCalled();
    await settle(RETRY_MS);
    expect(page.reload).toHaveBeenCalledTimes(1);
    expect(page.stored.get(RELOADED_FOR_KEY)).toBe('c3');
  });

  it("stops waiting when Tower names the page's own build again", async () => {
    const page = harness();
    page.state.unsent = true;
    page.watch.onEvent(connected('b2'));
    page.watch.onEvent(connected('a1'));
    page.state.unsent = false;
    await settle(RETRY_MS * 3);
    expect(page.reload).not.toHaveBeenCalled();
  });
});

describe('what the page holds', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  /** Laid out, as jsdom lays out nothing. */
  const showAsLaidOut = (element: Element) => {
    element.getClientRects = () => [{}] as unknown as DOMRectList;
  };

  it('nothing in any box holds nothing', () => {
    document.body.innerHTML = '<textarea></textarea><input type="text"><input type="search"><div contenteditable="true"></div>';
    expect(holdsUnsent(document)).toBe(false);
  });

  it.each([
    ['a textarea', '<textarea>half a reply</textarea>'],
    ['a text input', '<input type="text" value="~/Development/x">'],
    ['an input with no type', '<input value="x">'],
    ['a filter', '<input type="search" value="air">'],
    ['an editable element', '<div contenteditable="true">a note</div>'],
    ['whitespace alone', '<textarea> </textarea>'],
    ['a box hidden in a tab not shown', '<div style="display:none"><textarea>draft</textarea></div>'],
    ['pictures attached', '<ul data-codev-unsent=""><li>Image 1 of 1</li></ul>'],
    ['a read-only box (made so while its text is sent)', '<textarea readonly>sending this</textarea>'],
    ["a terminal's composition not yet committed", '<div class="xterm"><textarea class="xterm-helper-textarea"></textarea><div class="composition-view active">にほ</div></div>'],
  ])('%s holds text not yet sent', (_what, html) => {
    document.body.innerHTML = html;
    expect(holdsUnsent(document)).toBe(true);
  });

  it('a chosen file not yet sent counts', () => {
    document.body.innerHTML = '<input type="file">';
    const input = document.querySelector('input')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'x.png')] });
    expect(holdsUnsent(document)).toBe(true);
  });

  it.each([
    ['a checkbox', '<input type="checkbox" checked value="on">'],
    ['a button', '<input type="submit" value="Send">'],
    ["xterm's own textarea, whose text the terminal has", '<div class="xterm"><textarea class="xterm-helper-textarea">ls -la</textarea><div class="composition-view"></div></div>'],
    ['a contenteditable="false" element', '<div contenteditable="false">shown text</div>'],
  ])('%s holds nothing', (_what, html) => {
    document.body.innerHTML = html;
    expect(holdsUnsent(document)).toBe(false);
  });

  it("a closed dialog's boxes hold nothing (it fills them as it opens); an open dialog's do, and it is open", () => {
    document.body.innerHTML = '<div style="display:none"><div role="dialog" aria-modal="true"><input type="text" value="https://cloud.example"></div></div>';
    expect(holdsUnsent(document)).toBe(false);
    expect(dialogOpen(document)).toBe(false);
    showAsLaidOut(document.querySelector('[role="dialog"]')!);
    expect(holdsUnsent(document)).toBe(true);
    expect(dialogOpen(document)).toBe(true);
  });

  it.each([
    ['<div role="alertdialog"></div>'],
    ['<div aria-modal="true"></div>'],
  ])('%s shown is a dialog open', html => {
    document.body.innerHTML = html;
    showAsLaidOut(document.body.firstElementChild!);
    expect(dialogOpen(document)).toBe(true);
  });

  it("the conversation view's attached pictures are marked not yet sent, and are not once removed", () => {
    const image = { id: 1, kind: 'image' as const, file: new Blob(['x']), name: 'x.png', preview: 'blob:x', state: 'ready' as const, path: '/tmp/x.png' };
    const { rerender } = render(<Attachments attachments={[image]} remove={() => {}} retry={() => {}} />);
    expect(holdsUnsent(document)).toBe(true);
    rerender(<Attachments attachments={[]} remove={() => {}} retry={() => {}} />);
    expect(holdsUnsent(document)).toBe(false);
  });
});

describe('countRequests', () => {
  it('counts a request that changes something until it is answered, and never a read', async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET' && !(input instanceof Request)) return Promise.resolve(new Response('read'));
      return new Promise<Response>(resolve => {
        answer = resolve;
      });
    });
    const win = { fetch } as unknown as Window & typeof globalThis;
    const inFlight = countRequests(win);

    await win.fetch('/api/state');
    expect(inFlight()).toBe(0);

    const sent = win.fetch('/api/send', { method: 'post' });
    expect(inFlight()).toBe(1);
    answer(new Response('ok'));
    await sent;
    expect(inFlight()).toBe(0);

    const failed = win.fetch(new Request('http://tower.test/api/x', { method: 'DELETE' }));
    expect(inFlight()).toBe(1);
    answer(new Response('', { status: 500 }));
    await failed;
    expect(inFlight()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('counts a request that fails to reach Tower as answered', async () => {
    const win = { fetch: vi.fn(() => Promise.reject(new TypeError('network'))) } as unknown as Window & typeof globalThis;
    const inFlight = countRequests(win);
    await expect(win.fetch('/api/send', { method: 'POST' })).rejects.toThrow('network');
    expect(inFlight()).toBe(0);
  });
});

describe('trackActivity', () => {
  it.each(['keydown', 'pointerdown', 'touchstart', 'touchmove', 'wheel', 'input'])('a %s anywhere on the page is activity', type => {
    let now = 1_000;
    const last = trackActivity(window, () => now);
    now = 5_000;
    document.body.innerHTML = '<div><textarea></textarea></div>';
    document.querySelector('textarea')!.dispatchEvent(new Event(type, { bubbles: false }));
    expect(last()).toBe(5_000);
  });

  it("the page's own scrolling is not (a terminal following its output)", () => {
    let now = 1_000;
    const last = trackActivity(window, () => now);
    now = 5_000;
    document.body.innerHTML = '<div class="xterm-viewport"></div>';
    document.querySelector('.xterm-viewport')!.dispatchEvent(new Event('scroll'));
    expect(last()).toBe(1_000);
  });
});
