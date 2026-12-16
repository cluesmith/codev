import { useCallback, useEffect } from 'react';
import { currentBuildWatch } from '../lib/buildReload.js';
import { useSSE } from './useSSE.js';

/** The tab the dashboard shows, to come back to after a reload; null when its address names it. */
let tabAfterReload: string | null = null;

/**
 * Issue #2375: the dashboard's reload for a new build, back on the tab it showed. The tab goes in the
 * address as a `?tab=` link, which the reloaded page opens and then takes out again (`useTabs`), so the
 * address is as it was. Work is the tab a page opens on anyway.
 */
export function reloadOnTab(reload: () => void = () => window.location.reload()): void {
  if (tabAfterReload !== null && tabAfterReload !== 'work') {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tabAfterReload);
    window.history.replaceState(window.history.state, '', url);
  }
  reload();
}

/**
 * Hands the page's build watch (made by the entry, `main.tsx`) every frame of the event stream, in every
 * layout, and keeps the tab `reloadOnTab` comes back to.
 */
export function useBuildReload(tab: string | null): void {
  useEffect(() => {
    tabAfterReload = tab;
  }, [tab]);
  const onEvent = useCallback((payload?: unknown) => currentBuildWatch()?.onEvent(payload), []);
  useSSE(onEvent);
}
