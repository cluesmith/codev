/**
 * An open page loads itself again after Tower is updated (Issue #2375). Tower writes the build it
 * serves into the page's shell (`window.__CODEV_BUILD__`) and names its build in every `connected`
 * frame of the event stream. When the two differ, the page reloads at a moment when nothing is lost.
 * One rule for both pages: the dashboard (`App`) and Tower's own page, through its pane script.
 *
 * - **Safe** when all hold: no text or attached picture not yet sent, in any box on the page; no dialog
 *   open; no request in flight that changes something (any method but GET and HEAD: a read cut short is
 *   read again by the reloaded page, and a stream never ends); and no key, tap or scroll for 30 seconds,
 *   or the page is hidden. Until then it tries again every few seconds, and at once when hidden.
 * - **A box that may hold unsent text does.** Every textarea, text-like input and editable element
 *   counts, filters and read-only ones included, except: one inside a dialog that is not shown (a closed
 *   dialog fills its boxes again as it opens, and an open one holds the reload anyway); and xterm's own
 *   textarea, whose text is already the terminal's, where the reloaded page finds it, while a composition
 *   not yet committed to it does count. What is kept outside a box's value is marked `data-codev-unsent`:
 *   the conversation view's attached pictures, an Attention card's chosen word.
 * - **Once per build value**, remembered in `sessionStorage`: a page that still differs after reloading
 *   for that value stays as it is. Storage that cannot be read or written means no reload.
 * - **A value missing on either side** (an older Tower, a build with no stamp) means no reload.
 * - **Tower answers first**: the page's own address is read before the reload, so a Tower gone again
 *   leaves the page as it is, to try later, rather than the browser's error page.
 *
 * Nothing is shown.
 */

/** How long with no key, tap or scroll before a shown page may reload. */
export const IDLE_MS = 30_000;
/** How often a page waiting to reload looks again. */
export const RETRY_MS = 5_000;
/** The build value a page last reloaded for, in `sessionStorage`. */
export const RELOADED_FOR_KEY = 'codev-reloaded-for-build';
/** Marks an element holding something not yet sent that is no box's value. */
export const UNSENT_ATTRIBUTE = 'data-codev-unsent';

const BOX_SELECTOR = 'textarea, input, [contenteditable]:not([contenteditable="false"])';
const DIALOG_SELECTOR = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
const UNSENT_SELECTOR = `[${UNSENT_ATTRIBUTE}], .xterm .composition-view.active`;
/** Inputs that hold no typed text. */
const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
/**
 * A person's keys, taps and scrolls. Their scrolling arrives as a wheel, a touch, a key or a pointer on a
 * scrollbar; `scroll` itself is left out, as the page scrolls on its own too (a terminal following its
 * output), and a page busy that way would never be quiet.
 */
const ACTIVITY_EVENTS = ['keydown', 'input', 'pointerdown', 'touchstart', 'touchmove', 'wheel'];

/** What the rule reads of the page. */
export interface PageState {
  /** Some box holds text, or a picture is attached, not yet sent. */
  unsent: boolean;
  dialogOpen: boolean;
  /** Requests that change something, not yet answered. */
  requestsInFlight: number;
  /** Since the last key, tap or scroll. */
  idleMs: number;
  hidden: boolean;
}

export function safeToReload(state: PageState): boolean {
  return !state.unsent && !state.dialogOpen && state.requestsInFlight === 0 && (state.hidden || state.idleMs >= IDLE_MS);
}

function isBuildValue(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/**
 * The build value to reload for, or null: when either side names none, when they are the same, or
 * when this page already reloaded once for the Tower's value (`reloadedFor`).
 */
export function buildToReloadFor(pageBuild: unknown, towerBuild: unknown, reloadedFor: string | null): string | null {
  if (!isBuildValue(pageBuild) || !isBuildValue(towerBuild)) return null;
  if (towerBuild === pageBuild || towerBuild === reloadedFor) return null;
  return towerBuild;
}

/** Laid out: not `display: none`, nor inside an element that is. */
function shown(element: Element): boolean {
  return element.getClientRects().length > 0;
}

function boxHoldsText(box: HTMLElement): boolean {
  if (box.classList.contains('xterm-helper-textarea')) return false;
  const dialog = box.closest(DIALOG_SELECTOR);
  if (dialog !== null && !shown(dialog)) return false;
  if (box instanceof HTMLTextAreaElement) return box.value !== '';
  if (box instanceof HTMLInputElement) {
    if (box.type === 'file') return (box.files?.length ?? 0) > 0;
    return !NOT_TEXT.has(box.type) && box.value !== '';
  }
  return (box.textContent ?? '') !== '';
}

/** Whether any box on the page holds text, or a picture is attached, not yet sent. */
export function holdsUnsent(doc: Document): boolean {
  if (doc.querySelector(UNSENT_SELECTOR) !== null) return true;
  return Array.from(doc.querySelectorAll<HTMLElement>(BOX_SELECTOR)).some(boxHoldsText);
}

export function dialogOpen(doc: Document): boolean {
  return Array.from(doc.querySelectorAll(DIALOG_SELECTOR)).some(shown);
}

/**
 * Counts the page's requests that change something while they run, by wrapping its `fetch` (every page
 * request goes through it). Returns the count's reader.
 */
export function countRequests(win: Window & typeof globalThis): () => number {
  let inFlight = 0;
  const original = win.fetch.bind(win);
  win.fetch = (input, init) => {
    const method = (init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method === 'GET' || method === 'HEAD') return original(input, init);
    inFlight += 1;
    const done = () => {
      inFlight -= 1;
    };
    const answer = original(input, init);
    answer.then(done, done);
    return answer;
  };
  return () => inFlight;
}

/** Notes every key, tap and scroll. Returns when the last one was, from `now`. */
export function trackActivity(win: Window, now: () => number = Date.now): () => number {
  let last = now();
  const mark = () => {
    last = now();
  };
  for (const type of ACTIVITY_EVENTS) win.addEventListener(type, mark, { capture: true, passive: true });
  return () => last;
}

/** The page's `sessionStorage`, as the watch uses it. */
export type ReloadMemory = Pick<Storage, 'getItem' | 'setItem'>;

export interface BuildWatchEnv {
  /** The build the page was loaded from, as Tower wrote it into the shell. */
  pageBuild: unknown;
  /** Null when the browser refuses it. */
  memory: ReloadMemory | null;
  state(): PageState;
  /** Whether Tower answers for the page's own address now. */
  reachable(): Promise<boolean>;
  reload(): void;
}

export interface BuildWatch {
  /** A frame from the page's event stream: `connected` names the Tower's build; any other is ignored. */
  onEvent(payload: unknown): void;
  /** Try now, if a reload is waiting (the page was just hidden). */
  attempt(): void;
}

function towerBuildOf(payload: unknown): { build: unknown } | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const frame = payload as { type?: unknown; build?: unknown };
  return frame.type === 'connected' ? { build: frame.build } : null;
}

/** Notes the value about to be reloaded for; false when it cannot be, and the page must not reload. */
function remember(memory: ReloadMemory | null, build: string): boolean {
  if (memory === null) return false;
  try {
    memory.setItem(RELOADED_FOR_KEY, build);
    return true;
  } catch {
    return false;
  }
}

export function createBuildWatch(env: BuildWatchEnv): BuildWatch {
  let waiting: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let checking = false;

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const later = () => {
    clearTimer();
    timer = setTimeout(attempt, RETRY_MS);
  };

  function attempt(): void {
    clearTimer();
    if (waiting === null || checking) return;
    if (!safeToReload(env.state())) {
      later();
      return;
    }
    checking = true;
    const target = waiting;
    void env.reachable().then(
      (ok) => {
        checking = false;
        // Tower may have named another value, or the page changed, while Tower was asked.
        if (waiting !== target || !ok || !safeToReload(env.state())) {
          later();
          return;
        }
        waiting = null;
        if (remember(env.memory, target)) env.reload();
      },
      () => {
        checking = false;
        later();
      },
    );
  }

  return {
    onEvent(payload) {
      const frame = towerBuildOf(payload);
      if (frame === null) return;
      let reloadedFor: string | null;
      try {
        if (env.memory === null) throw new Error('no session storage');
        reloadedFor = env.memory.getItem(RELOADED_FOR_KEY);
      } catch {
        waiting = null;
        clearTimer();
        return;
      }
      waiting = buildToReloadFor(env.pageBuild, frame.build, reloadedFor);
      attempt();
    },
    attempt,
  };
}

declare global {
  interface Window {
    /** Issue #2375: the build Tower served this page from, written into its shell. */
    __CODEV_BUILD__?: string;
  }
}

let pageWatch: BuildWatch | null = null;

function sessionMemory(): ReloadMemory | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** How long Tower has to answer for the page's address before the page tries again later. */
const ANSWER_MS = 10_000;

/** Whether Tower answers for the page's address: the reload would then load it. */
async function pageAnswers(): Promise<boolean> {
  try {
    const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ANSWER_MS) : undefined;
    const response = await fetch(window.location.href, { cache: 'no-store', signal });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/** The page's watch, once its entry has made it. */
export function currentBuildWatch(): BuildWatch | null {
  return pageWatch;
}

/**
 * This page's one watch, made on first use: the page's own requests counted, its keys, taps and
 * scrolls noted, and a try whenever it is hidden. `reload` loads the page again.
 */
export function pageBuildWatch(reload: () => void): BuildWatch {
  if (pageWatch !== null) return pageWatch;
  const requestsInFlight = countRequests(window);
  const lastActivity = trackActivity(window);
  const watch = createBuildWatch({
    pageBuild: window.__CODEV_BUILD__,
    memory: sessionMemory(),
    state: () => ({
      unsent: holdsUnsent(document),
      dialogOpen: dialogOpen(document),
      requestsInFlight: requestsInFlight(),
      idleMs: Date.now() - lastActivity(),
      hidden: document.visibilityState === 'hidden',
    }),
    reachable: pageAnswers,
    reload,
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') watch.attempt();
  });
  pageWatch = watch;
  return watch;
}
