/**
 * Spec 2045: what the Tower page hands the Site view through `codevSiteManagerPane.site.update`,
 * and what the view does through the page (`host`). The page keeps its one event stream, its
 * status poll and its `/api/site` reading; the view keeps its two site reads (`siteReads.ts`).
 */

import type { SiteStatus, TunnelStatus } from '@cluesmith/codev-types';
import type { MachinePeerWarnings } from './machineLine.js';

/** What the view asks of the page. */
export interface SiteViewHost {
  /**
   * Open the Codev IDE on `folder` in another tab: the page's own `openIde`, which keeps the
   * key-gated cookie mint (and the cloud's direct path) in one place.
   */
  openIde(folder: string): void;
  /** Start the stopped workspace at `path`, as the page's Start does. Rejects with the reason a start failed. */
  startWorkspace(path: string): Promise<void>;
  /** Show the page's tab `id` (the machine line's "Machine details" selects `machine`). */
  selectTab(id: string): void;
}

export interface SiteViewInput {
  /** The last good `/api/site` reading and when it was taken (ISO 8601); null before the first. */
  reading: { site: SiteStatus; readAt: string } | null;
  /** Why the latest `/api/site` read failed; null when it succeeded. */
  readError: string | null;
  /** Codev Cloud's status as the page header reads it; null when the page has none. */
  cloud: Pick<TunnelStatus, 'registered' | 'state'> | null;
  /** The Peers panel's warnings; null when it has not read them (or is not shown). */
  peers: MachinePeerWarnings | null;
  /** Whether the Site tab is the one shown: the decisions read runs only while it is. */
  shown: boolean;
  /**
   * Whether the page's event stream is connected; null while not known. With it down and the
   * latest site read reaching nothing, the view says once that Tower cannot be reached (R13a).
   */
  streamConnected: boolean | null;
}

export const INITIAL_SITE_INPUT: SiteViewInput = {
  reading: null,
  readError: null,
  cloud: null,
  peers: null,
  shown: false,
  streamConnected: null,
};

export interface SiteInputStore {
  get(): SiteViewInput;
  /** Merge `patch` into what the page last handed over. */
  update(patch: Partial<SiteViewInput>): void;
  subscribe(listener: () => void): () => void;
}

const INPUT_KEYS = new Set<string>(Object.keys(INITIAL_SITE_INPUT));

export function createSiteInputStore(): SiteInputStore {
  let current = INITIAL_SITE_INPUT;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    update(patch) {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new TypeError('The Site view takes an object of what changed');
      }
      const unknown = Object.keys(patch).filter((key) => !INPUT_KEYS.has(key));
      if (unknown.length > 0) throw new TypeError(`The Site view does not take ${unknown.join(', ')}`);
      current = { ...current, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
