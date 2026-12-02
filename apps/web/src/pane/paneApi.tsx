import { createRoot, type Root } from 'react-dom/client';
import type { SiteManagerState } from '@cluesmith/codev-types';
import { SiteManagerPane } from './SiteManagerPane.js';
import { createSiteManagerStore } from './siteManagerStore.js';

/**
 * What the pane's script gives the page that hosts it (Spec 2041), as `window.codevSiteManagerPane`:
 * `mount` renders the pane into an element, once; `update` hands it the Site Manager's state
 * from the page's status poll (`/api/status`'s `siteManager`), before or after mounting.
 */
export interface CodevSiteManagerPaneApi {
  mount(element: HTMLElement): void;
  update(state: SiteManagerState | null): void;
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
  };
}
