import type { OverviewCache } from '../../agent-farm/servers/overview.js';

/**
 * For tests that step the forge cache through its TTLs one build at a time: drop Tower's shared
 * overview builds (Issue #2036 shares a settled build for 1 s) before every `getOverview` call.
 */
export function unshared(cache: OverviewCache): OverviewCache {
  const getOverview = cache.getOverview.bind(cache);
  cache.getOverview = (...args) => {
    cache.dropSharedBuilds();
    return getOverview(...args);
  };
  return cache;
}
