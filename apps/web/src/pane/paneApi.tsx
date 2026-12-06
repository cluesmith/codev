import { createRoot, type Root } from 'react-dom/client';
import type { SiteManagerState } from '@cluesmith/codev-types';
import { getAuthHeaders } from '../lib/api.js';
import { getApiBase } from '../lib/constants.js';
import { createAgeClock } from '../site/ageClock.js';
import { createExpansionMemory } from '../site/siteExpansion.js';
import type { ExpansionStorage } from '../site/siteExpansion.js';
import { createSiteInputStore } from '../site/siteInput.js';
import type { SiteViewHost, SiteViewInput } from '../site/siteInput.js';
import { createSiteReads } from '../site/siteReads.js';
import { SiteView } from '../site/SiteView.js';
import type { SiteViewPanels } from '../site/SiteView.js';
import { SiteManagerPane } from './SiteManagerPane.js';
import { createSiteManagerStore } from './siteManagerStore.js';

/**
 * Spec 2045, Issue #2060: the Site view, mounted by the Tower page into its Overview, Decisions and
 * Workspaces tabs' panels (`panels`), one view with one set of reads. `host` is what the view does
 * through the page; `update` hands it what the page reads (any part of `SiteViewInput`, before or
 * after mounting); `nudge` says an event arrived on the page's one stream, so the agents may have
 * changed; `unmount` takes the view down once the page has replaced it with its fallback (R19b), so
 * its reads stop.
 */
export interface CodevSitePaneApi {
  mount(panels: SiteViewMountPanels, host: SiteViewHost): void;
  update(input: Partial<SiteViewInput>): void;
  nudge(): void;
  unmount(): void;
}

/**
 * What the pane's script gives the page that hosts it (Spec 2041), as `window.codevSiteManagerPane`,
 * the bundle's one global: `mount` renders the Site Manager's pane into an element, once; `update`
 * hands it the Site Manager's state from the page's status poll (`/api/status`'s `siteManager`),
 * before or after mounting; `site` is the Site view (Spec 2045; its three tabs since #2060).
 */
export interface CodevSiteManagerPaneApi {
  mount(element: HTMLElement): void;
  update(state: SiteManagerState | null): void;
  site: CodevSitePaneApi;
}

/** The page's panels for the view's three tabs. */
export interface SiteViewMountPanels extends SiteViewPanels {
  overview: HTMLElement;
}

const HOST_METHODS = ['openIde', 'startWorkspace', 'stopWorkspace', 'selectTab', 'showTabCounts', 'showFallback'] as const;
const PANEL_NAMES = ['overview', 'decisions', 'workspaces'] as const;

function checkPanels(panels: unknown): asserts panels is SiteViewMountPanels {
  if (panels === null || typeof panels !== 'object') throw new TypeError("The Site view needs its tabs' panels");
  const missing = PANEL_NAMES.filter((name) => !((panels as Record<string, unknown>)[name] instanceof HTMLElement));
  if (missing.length > 0) throw new TypeError(`The Site view's panels lack ${missing.join(', ')}`);
}

function checkHost(host: unknown): asserts host is SiteViewHost {
  if (host === null || typeof host !== 'object') throw new TypeError('The Site view needs a host object');
  const missing = HOST_METHODS.filter((name) => typeof (host as Record<string, unknown>)[name] !== 'function');
  if (missing.length > 0) throw new TypeError(`The Site view's host lacks ${missing.join(', ')}`);
}

/** The browser's storage for remembered expansion; none when the browser refuses it (the choices then last for the page). */
function browserStorage(): ExpansionStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function createSitePaneApi(): CodevSitePaneApi {
  const input = createSiteInputStore();
  let root: Root | null = null;
  let nudge: (() => void) | null = null;
  // React has taken the view down after a failure nothing caught (and the page is told).
  let failed = false;
  return {
    mount(panels, host) {
      if (root !== null) throw new Error('The Site view is already mounted');
      checkPanels(panels);
      checkHost(host);
      const reads = createSiteReads({
        fetch: (url, init) => window.fetch(url, init),
        authHeaders: getAuthHeaders,
        baseUrl: getApiBase(),
      });
      nudge = () => reads.nudge();
      root = createRoot(panels.overview, {
        // A failure no section's boundary catches unmounts the whole view (its reads stop with it).
        // React reports it here, after `mount` has returned, so the page's try/catch around `mount`,
        // `update` and `nudge` never sees it: the page is told, and shows its fallback (R19b).
        onUncaughtError: (error) => {
          console.error('The Site view failed:', error);
          if (failed) return;
          failed = true;
          host.showFallback(error instanceof Error ? error.message : String(error));
        },
      });
      root.render(
        <SiteView
          host={host}
          input={input}
          reads={reads}
          clock={createAgeClock()}
          expansion={createExpansionMemory(browserStorage())}
          panels={{ decisions: panels.decisions, workspaces: panels.workspaces }}
        />,
      );
    },
    update(patch) {
      input.update(patch);
    },
    nudge() {
      // Before mounting there is nothing to read yet: the first read happens on mounting.
      nudge?.();
    },
    unmount() {
      // The view's reads stop with it (its effects' cleanup). It is not mounted again. After a
      // failure React has already taken it down, and the page may be asking from within that report.
      if (!failed) root?.unmount();
      nudge = null;
    },
  };
}

export function createSiteManagerPaneApi(): CodevSiteManagerPaneApi {
  const store = createSiteManagerStore();
  let root: Root | null = null;
  return {
    mount(element) {
      if (root !== null) throw new Error('The Site Manager pane is already mounted');
      root = createRoot(element);
      root.render(<SiteManagerPane store={store} />);
    },
    update(state) {
      store.set(state);
    },
    site: createSitePaneApi(),
  };
}
