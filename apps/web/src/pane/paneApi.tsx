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
import { SiteManagerPane } from './SiteManagerPane.js';
import { createSiteManagerStore } from './siteManagerStore.js';

/**
 * Spec 2045: the Site tab's view, mounted by the Tower page into the tab's panel. `host` is what the
 * view does through the page; `update` hands it what the page reads (any part of `SiteViewInput`,
 * before or after mounting); `nudge` says an event arrived on the page's one stream, so the agents
 * may have changed.
 */
export interface CodevSitePaneApi {
  mount(element: HTMLElement, host: SiteViewHost): void;
  update(input: Partial<SiteViewInput>): void;
  nudge(): void;
}

/**
 * What the pane's script gives the page that hosts it (Spec 2041), as `window.codevSiteManagerPane`,
 * the bundle's one global: `mount` renders the Site Manager's pane into an element, once; `update`
 * hands it the Site Manager's state from the page's status poll (`/api/status`'s `siteManager`),
 * before or after mounting; `site` is the Site tab's view (Spec 2045).
 */
export interface CodevSiteManagerPaneApi {
  mount(element: HTMLElement): void;
  update(state: SiteManagerState | null): void;
  site: CodevSitePaneApi;
}

const HOST_METHODS = ['openIde', 'startWorkspace', 'selectTab'] as const;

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
  return {
    mount(element, host) {
      if (root !== null) throw new Error('The Site view is already mounted');
      checkHost(host);
      const reads = createSiteReads({
        fetch: (url, init) => window.fetch(url, init),
        authHeaders: getAuthHeaders,
        baseUrl: getApiBase(),
      });
      nudge = () => reads.nudge();
      root = createRoot(element);
      root.render(
        <SiteView
          host={host}
          input={input}
          reads={reads}
          clock={createAgeClock()}
          expansion={createExpansionMemory(browserStorage())}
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
