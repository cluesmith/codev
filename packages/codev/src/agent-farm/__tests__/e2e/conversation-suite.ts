/**
 * What the conversation view's real-Tower suites share (Spec 2136's `spec-2136-conversation.test.ts`,
 * Spec 2141's `spec-2141-input.test.ts`): the site a scratch Tower is served from through the prefix
 * stand-in, and the checks every test ends with.
 */

import { expect, type BrowserContext } from '@playwright/test';
import { towerKey, type ConversationTower } from './conversation-towers.js';
import { CLIENT_CLOSED_REQUEST, startPrefixStandIn } from './prefix-stand-in.js';
import { STAND_IN_TOWERS, outsideIn, violationsIn, type ConversationSite } from './conversation-tower-driver.js';

/** A scratch Tower, served under `/t/<tower>/` by a stand-in of its own. */
export async function siteFor(tower: ConversationTower): Promise<ConversationSite> {
  const standIn = await startPrefixStandIn({ towerPort: tower.port, tower: STAND_IN_TOWERS.main, towers: [...STAND_IN_TOWERS.other] });
  return { url: tower.url, key: towerKey(tower), home: tower.dirs.home, root: tower.workspaces, standIn };
}

/** Where the stand-in's records stood when a test began. */
export interface Mark {
  requests: number;
  refused: number;
}

export function mark(site: ConversationSite): Mark {
  return { requests: site.standIn.requests.length, refused: site.standIn.refused.length };
}

/**
 * The checks on what a test did through the stand-in, and in its pages (Spec 2136's SC1.16, Spec 2141's
 * SC2.15): nothing refused by the stand-in, no request outside the prefix, no answer of 400 or more
 * other than a request the browser abandoned (499), and no content-policy violation.
 */
export async function expectClean(site: ConversationSite, from: Mark, contexts: readonly BrowserContext[]): Promise<void> {
  expect(site.standIn.refused.slice(from.refused), 'paths the stand-in refused').toEqual([]);
  const failed = site.standIn.requests.slice(from.requests).filter(request => request.status >= 400 && request.status !== CLIENT_CLOSED_REQUEST);
  expect(failed, 'answers of 400 or more').toEqual([]);
  for (const context of contexts) {
    expect(outsideIn(context), 'requests outside the prefix').toEqual([]);
    expect(await violationsIn(context), 'content-policy violations').toEqual([]);
  }
}
