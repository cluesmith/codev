/**
 * The dashboard as the Decisions view's host (Spec 1963): the decisions routes through lib/api.ts,
 * with the key, and links and full-size images in new browser tabs. Spec 2045: the same host for
 * any workspace's routes, so the Tower page's Machine list rules each workspace's items as its
 * dashboard does.
 */

import type { DecisionsViewHost } from '@cluesmith/codev-workspace-views';
import {
  fetchDecisionImage,
  fetchDecisions,
  fetchDecisionsHistory,
  fetchDecisionsHistoryTopic,
  getAuthHeaders,
  postDecisionQuestion,
  postDecisionRequest,
  postDecisionRequestDone,
  postDecisionRequestTrack,
  postDecisionRuling,
  postDecisionsIce,
  postDecisionsUnice,
} from './api.js';
import type { DecisionsEndpoint } from './api.js';
import { getApiBase } from './constants.js';

const EXTERNAL_LINK_RE = /^https?:\/\//i;

/** How long a full-size image page stays openable after the click that made it. */
const FULL_SIZE_PAGE_MS = 60_000;

function openInNewTab(url: string) {
  window.open(url, '_blank', 'noopener');
}

/**
 * Open an image full size in a new tab. A workspace image is shown on a page holding only an
 * `<img>` of it: an object URL is of the dashboard's origin, so an image opened from it as a
 * document could run scripts as the dashboard, and a page cannot open an SVG's `data:` URL (#2084).
 */
function openFullSize({ src, alt }: { src: string; alt: string }) {
  if (EXTERNAL_LINK_RE.test(src)) {
    openInNewTab(src);
    return;
  }
  if (!src.startsWith('blob:') && !src.startsWith('data:image/svg+xml;')) return;
  const page = document.implementation.createHTMLDocument(alt || 'Image');
  const full = page.createElement('img');
  full.alt = alt;
  full.src = src;
  page.body.append(full);
  const pageUrl = URL.createObjectURL(new Blob([`<!doctype html>${page.documentElement.outerHTML}`], { type: 'text/html' }));
  openInNewTab(pageUrl);
  setTimeout(() => URL.revokeObjectURL(pageUrl), FULL_SIZE_PAGE_MS);
}

/**
 * Spec 2045: the Decisions host for the workspace whose routes are under `baseUrl` (ending in `/`:
 * the dashboard's own `./`, or `./workspace/<enc>/` from the Tower page), sending `authHeaders()`
 * with each request. Make one per workspace and keep it: the view keys its effects on the host.
 */
export function createDecisionsHost(baseUrl: string, authHeaders: () => Record<string, string>): DecisionsViewHost {
  if (!baseUrl.endsWith('/')) {
    throw new Error(`A decisions host's base URL must end in "/": ${JSON.stringify(baseUrl)}`);
  }
  const endpoint: DecisionsEndpoint = { base: baseUrl, authHeaders };
  return {
    read: () => fetchDecisions(endpoint),
    rule: request => postDecisionRuling(request, endpoint),
    ask: request => postDecisionQuestion(request, endpoint),
    // Specs 2269, 2299: the owner's requests to the workspace's main, their Done and their Track.
    sendRequest: body => postDecisionRequest(body, endpoint),
    endRequest: id => postDecisionRequestDone(id, endpoint),
    trackRequest: body => postDecisionRequestTrack(body, endpoint),
    // Spec 2496: Put on ice and Bring back.
    iceItems: body => postDecisionsIce(body, endpoint),
    uniceItems: body => postDecisionsUnice(body, endpoint),
    // Spec 2338: History, in place of the Closed list. The Tower page's Machine list draws no History of its own.
    history: q => fetchDecisionsHistory(q, endpoint),
    historyTopic: key => fetchDecisionsHistoryTopic(key, endpoint),
    image: (path, signal) => fetchDecisionImage(path, signal, endpoint),
    openExternal: openInNewTab,
    showImage: openFullSize,
  };
}

export const dashboardDecisionsHost: DecisionsViewHost = createDecisionsHost(getApiBase(), getAuthHeaders);
