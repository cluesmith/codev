/**
 * What the conversation view's real-Tower suites share (Spec 2136's `spec-2136-conversation.test.ts`,
 * Spec 2141's `spec-2141-input.test.ts`): the site a scratch Tower is served from through the prefix
 * stand-in, and the checks every test ends with. And a line and a key sent on a socket of the test's own,
 * which Spec 2245's `spec-2245-machine-conversation.test.ts` uses too, for the line channel's scope.
 */

import { expect, type BrowserContext } from '@playwright/test';
import WebSocket from 'ws';
import { towerKey, type ConversationTower } from './conversation-towers.js';
import { CLIENT_CLOSED_REQUEST, startPrefixStandIn } from './prefix-stand-in.js';
import { STAND_IN_TOWERS, outsideIn, violationsIn, type ConversationSite } from './conversation-tower-driver.js';

/** A scratch Tower, served under `/t/<tower>/` by a stand-in of its own. */
export async function siteFor(tower: ConversationTower): Promise<ConversationSite> {
  const standIn = await startPrefixStandIn({ towerPort: tower.port, tower: STAND_IN_TOWERS.main, towers: [...STAND_IN_TOWERS.other] });
  return { url: tower.url, key: towerKey(tower), home: tower.dirs.home, agentFarm: tower.dirs.agentFarm, root: tower.workspaces, standIn };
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
 * other than a request the browser abandoned (499), and no content-policy violation. `expected` names the
 * requests a test means Tower to refuse (Spec 2337: an upload that is not an image, answered 415).
 */
export async function expectClean(
  site: ConversationSite,
  from: Mark,
  contexts: readonly BrowserContext[],
  expected: (request: { path: string }) => boolean = () => false,
): Promise<void> {
  expect(site.standIn.refused.slice(from.refused), 'paths the stand-in refused').toEqual([]);
  const failed = site.standIn.requests.slice(from.requests).filter(request => request.status >= 400 && request.status !== CLIENT_CLOSED_REQUEST && !expected(request));
  expect(failed, 'answers of 400 or more').toEqual([]);
  for (const context of contexts) {
    expect(outsideIn(context), 'requests outside the prefix').toEqual([]);
    expect(await violationsIn(context), 'content-policy violations').toEqual([]);
  }
}

/**
 * A `line`, and with `withKey` a `key` (Stop), sent to a terminal on a socket of the test's own,
 * straight to Tower with its key: what Tower answers each (`key` null when none was sent). `workspace`
 * is the encoded workspace whose route the socket comes by, or null for the root route (the machine's).
 * `waitMs` is how long each answer is waited for: longer where Tower may wait out a resize's quiet
 * before answering (a Codex agent's terminal, Spec 2414 R4.4).
 */
export async function lineAndKey(
  site: Pick<ConversationSite, 'url' | 'key'>,
  terminalId: string,
  line: string,
  withKey: boolean,
  workspace: string | null,
  waitMs = 3_000,
): Promise<{ line: string; key: string | null }> {
  const route = workspace === null ? '' : `/workspace/${workspace}`;
  const socket = new WebSocket(`${site.url.replace(/^http/, 'ws')}${route}/ws/terminal/${encodeURIComponent(terminalId)}`, ['codev.tower.v1', `codev-key.${site.key}`]);
  socket.binaryType = 'nodebuffer';
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  const answers: Array<{ type: string; payload: { id: number; status: string } }> = [];
  socket.on('message', (raw: Buffer) => {
    if (raw[0] !== 0) return;
    try {
      const message = JSON.parse(raw.subarray(1).toString('utf8')) as { type: string; payload: { id: number; status: string } };
      if (message.type === 'line-result' || message.type === 'key-result') answers.push(message);
    } catch {
      // Not a control message the test reads.
    }
  });
  const send = (type: string, payload: object) => socket.send(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify({ type, payload }))]));
  const answer = async (type: string): Promise<string | null> => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const found = answers.find(candidate => candidate.type === type);
      if (found !== undefined) return found.payload.status;
      if (Date.now() > deadline) return null;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  try {
    send('line-hello', {});
    send('line', { id: 1, text: line });
    const lineStatus = await answer('line-result');
    if (withKey) send('key', { id: 1, key: 'escape' });
    return { line: lineStatus ?? 'unanswered', key: withKey ? (await answer('key-result')) ?? 'unanswered' : null };
  } finally {
    socket.close();
  }
}
