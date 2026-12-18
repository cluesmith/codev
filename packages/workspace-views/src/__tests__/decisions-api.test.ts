import { describe, it, expect } from 'vitest';
import {
  DECISIONS_API as SERVED,
  DECISIONS_HISTORY_LIMIT as TOWER_HISTORY_LIMIT,
  DECISIONS_HISTORY_QUERY_MAX as TOWER_HISTORY_QUERY_MAX,
  FOLLOWUP_ID_PREFIX as TOWER_FOLLOWUP_ID_PREFIX,
  REQUEST_ID_PREFIX as TOWER_REQUEST_ID_PREFIX,
  isRequestId as towerIsRequestId,
  isFollowupId as towerIsFollowupId,
  requestTitleLine as towerRequestTitleLine,
  type DecisionsHistoryResponse as TowerHistoryResponse,
  type DecisionsHistoryTopicResponse as TowerHistoryTopicResponse,
  type DecisionsReadResponse as TowerReadResponse,
  type DecisionsRequestsResponse as TowerRequestsResponse,
  type DecisionsRuleResponse as TowerRuleResponse,
} from '@cluesmith/codev-types';
import {
  DECISIONS_API,
  DECISIONS_HISTORY_LIMIT,
  DECISIONS_HISTORY_QUERY_MAX,
  type DecisionHistoryResult,
  type DecisionHistoryTopicResult,
  type DecisionRequestResult,
  type DecisionRuleResult,
  type DecisionRulingResult,
  type DecisionsHistoryResponse,
  type DecisionsHistoryTopicResponse,
  type DecisionsReadResponse,
  type DecisionsRequestsResponse,
  type DecisionsRuleResponse,
  type DecisionsViewHost,
} from '../host.js';
import type { DecisionRuleResult as DecisionRuleResultFromIndex, DecisionsViewHost as DecisionsViewHostFromIndex } from '../index.js';
import { FOLLOWUP_ID_PREFIX, REQUEST_ID_PREFIX, isFollowupId, isRequestId } from '../components/decisions/itemId.js';
import { requestTitle } from '../components/decisions/requests.js';

/**
 * #2155: a host compares a Tower's `decisionsApi` with the number these views export. The views keep
 * it as a literal (they import codev-types as types only), so this holds it to the one Tower serves.
 */
describe('DECISIONS_API', () => {
  it('is the version of the decisions routes Tower serves', () => {
    expect(DECISIONS_API).toBe(SERVED);
  });
});

/**
 * Issue #2431: `rule()` may answer `not-known`, and a host written before it, whose `rule()` answers only
 * `document | refused | error`, still satisfies the interface unchanged. `pnpm check-types` fails if it
 * stops holding, or if the new kind is not exported from both entry points.
 */
describe("rule()'s result", () => {
  it('takes a host of the kinds before not-known, unchanged', async () => {
    const rule = async (): Promise<DecisionRulingResult> => ({ kind: 'error', message: 'Not connected to Tower. The ruling was not sent.' });
    const read: DecisionsViewHost['read'] = async () => ({ kind: 'error', message: 'unused' });
    const image: DecisionsViewHost['image'] = async () => ({ kind: 'not-loaded', message: 'unused' });
    const before: DecisionsViewHost = { read, rule, image };
    const fromIndex: DecisionsViewHostFromIndex = before;
    expect(await fromIndex.rule({ id: 'main-1', fingerprint: 'fp' })).toEqual({ kind: 'error', message: 'Not connected to Tower. The ruling was not sent.' });
  });

  it('has a not-known kind with the host\'s message, the same type from either entry point', () => {
    const notKnown: DecisionRuleResult = { kind: 'not-known', message: 'Could not reach Tower: Request timeout' };
    const same: DecisionRuleResultFromIndex = notKnown;
    expect(same.kind).toBe('not-known');
  });
});

/**
 * #2155: the response shapes a host gets from `host.js` leave a refusal's `code` open, so a newer
 * Tower's code is not a type error; and everything Tower answers today still fits them. `pnpm
 * check-types` fails if either stops holding.
 */
describe('the response shapes a host gets', () => {
  it('take a code this version does not know, and everything Tower answers', () => {
    const newer: DecisionsReadResponse = { ok: false, code: 'a-code-from-a-newer-tower', message: 'Newer.' };
    const tower = (read: TowerReadResponse, rule: TowerRuleResponse): [DecisionsReadResponse, DecisionsRuleResponse] => [read, rule];
    const forwarded = (reply: DecisionsRuleResponse): DecisionRulingResult | null =>
      reply.ok ? null : { kind: 'refused', code: reply.code, message: reply.message };
    expect(forwarded(newer)).toEqual({ kind: 'refused', code: 'a-code-from-a-newer-tower', message: 'Newer.' });
    expect(typeof tower).toBe('function');
  });
});

/**
 * Spec 2269: the views keep their own copy of the request id test (they import codev-types as types
 * only), so this holds it to the one Tower uses.
 */
describe('a request id', () => {
  it('begins with the prefix Tower makes', () => {
    expect(REQUEST_ID_PREFIX).toBe(TOWER_REQUEST_ID_PREFIX);
  });

  it.each(['request.3f9a2c1b', 'request.', 'request.x', 'main-1', 'request-3', 'requests.1', ''])('%j is judged as Tower judges it', (id) => {
    expect(isRequestId(id)).toBe(towerIsRequestId(id));
  });
});

describe('a follow-up id', () => {
  it('uses the same reserved prefix as Tower, without changing request ids', () => {
    expect(FOLLOWUP_ID_PREFIX).toBe(TOWER_FOLLOWUP_ID_PREFIX);
    for (const id of ['followup.3f9a2c1b', 'followup.', 'request.3f9a2c1b', 'main-1', '']) {
      expect(isFollowupId(id)).toBe(towerIsFollowupId(id));
      if (isFollowupId(id)) expect(isRequestId(id)).toBe(false);
    }
  });
});

/** Spec 2299: the Machine Manager is told of a request by the title the owner sees on its card. */
describe("a request's title", () => {
  it.each(['Look into it', '\n\n  Look into it  \nand more', 'Look\r\nmore', '', ' \n\t\n'])('of %j is the line Tower names it by', (words) => {
    const request = { id: 'request.3f9a2c1b', qa: [{ kind: 'asked' as const, markdown: words, time: '2026-12-14 14:02 UTC', answered: false }] };
    expect(requestTitle(request)).toBe(towerRequestTitleLine(words) ?? request.id);
  });
});

/**
 * Spec 2269: the request actions are optional, so a host written to the interface before them is
 * still a `DecisionsViewHost`, and the requests routes' answers fit what a host gets. `pnpm
 * check-types` fails if either stops holding.
 */
describe('the request actions', () => {
  it('leave a host written before them a DecisionsViewHost', () => {
    const before: DecisionsViewHost = {
      read: async () => ({ kind: 'not-found', message: 'none' }),
      rule: async () => ({ kind: 'error', message: 'none' }),
      ask: async () => ({ kind: 'error', message: 'none' }),
      image: async () => ({ kind: 'not-loaded', message: 'none' }),
    };
    expect(before.sendRequest).toBeUndefined();
    expect(before.endRequest).toBeUndefined();
    expect(before.trackRequest).toBeUndefined();
  });

  it('take a newer Tower\'s refusal code, and everything Tower answers', () => {
    const tower = (reply: TowerRequestsResponse): DecisionsRequestsResponse => reply;
    const forwarded = (reply: DecisionsRequestsResponse): DecisionRequestResult =>
      reply.ok ? { kind: 'requests', id: reply.id ?? '', requests: reply.requests } : { kind: 'refused', code: reply.code, message: reply.message };
    expect(forwarded({ ok: false, code: 'a-code-from-a-newer-tower', message: 'Newer.' }))
      .toEqual({ kind: 'refused', code: 'a-code-from-a-newer-tower', message: 'Newer.' });
    expect(forwarded(tower({ ok: false, code: 'request-done', message: 'Ended.' }))).toMatchObject({ code: 'request-done' });
  });
});

/**
 * Spec 2338 (D13): the views keep copies of Tower's History limits (they import codev-types as types
 * only), held to Tower's here; History is optional, so a host written before it is still a host; and
 * everything the History route answers fits what a host gets, a newer Tower's refusal code included.
 * `pnpm check-types` fails if a shape stops holding.
 */
describe('History', () => {
  it('keeps the limits Tower keeps', () => {
    expect(DECISIONS_HISTORY_LIMIT).toBe(TOWER_HISTORY_LIMIT);
    expect(DECISIONS_HISTORY_QUERY_MAX).toBe(TOWER_HISTORY_QUERY_MAX);
  });

  it('leaves a host written before it a DecisionsViewHost', () => {
    const before: DecisionsViewHost = {
      read: async () => ({ kind: 'not-found', message: 'none' }),
      rule: async () => ({ kind: 'error', message: 'none' }),
      image: async () => ({ kind: 'not-loaded', message: 'none' }),
    };
    expect(before.history).toBeUndefined();
    expect(before.historyTopic).toBeUndefined();
  });

  it("takes a newer Tower's refusal code, and everything Tower answers", () => {
    const topics = (reply: TowerHistoryResponse): DecisionsHistoryResponse => reply;
    const card = (reply: TowerHistoryTopicResponse): DecisionsHistoryTopicResponse => reply;
    const forwarded = (reply: DecisionsHistoryResponse): DecisionHistoryResult =>
      reply.ok ? { kind: 'topics', topics: reply.topics, more: reply.more } : { kind: 'refused', code: reply.code, message: reply.message };
    const forwardedCard = (reply: DecisionsHistoryTopicResponse): DecisionHistoryTopicResult =>
      reply.ok ? { kind: 'topic', topic: reply.topic } : { kind: 'refused', code: reply.code, message: reply.message };
    expect(forwarded({ ok: false, code: 'a-code-from-a-newer-tower', message: 'Newer.' }))
      .toEqual({ kind: 'refused', code: 'a-code-from-a-newer-tower', message: 'Newer.' });
    expect(forwarded(topics({ ok: true, topics: [], more: false }))).toEqual({ kind: 'topics', topics: [], more: false });
    expect(forwardedCard(card({ ok: false, code: 'not-found', message: 'Gone.' }))).toMatchObject({ code: 'not-found' });
  });
});
