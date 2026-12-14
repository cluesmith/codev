import { describe, it, expect } from 'vitest';
import {
  DECISIONS_API as SERVED,
  REQUEST_ID_PREFIX as TOWER_REQUEST_ID_PREFIX,
  STUCK_ID_PREFIX as TOWER_STUCK_ID_PREFIX,
  isRequestId as towerIsRequestId,
  isStuckId as towerIsStuckId,
  type DecisionsReadResponse as TowerReadResponse,
  type DecisionsRequestsResponse as TowerRequestsResponse,
  type DecisionsRuleResponse as TowerRuleResponse,
} from '@cluesmith/codev-types';
import {
  DECISIONS_API,
  type DecisionRequestResult,
  type DecisionRulingResult,
  type DecisionsReadResponse,
  type DecisionsRequestsResponse,
  type DecisionsRuleResponse,
  type DecisionsViewHost,
} from '../host.js';
import { REQUEST_ID_PREFIX, STUCK_ID_PREFIX, isRequestId, isStuckId } from '../components/decisions/itemId.js';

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

/** Spec 2294: the same for a stuck terminal's id. */
describe("a stuck terminal's id", () => {
  it('begins with the prefix Tower makes', () => {
    expect(STUCK_ID_PREFIX).toBe(TOWER_STUCK_ID_PREFIX);
  });

  it.each(['stuck.architect.main', 'stuck.manager', 'stuck.', 'stuck-1', 'main-1', 'request.x', ''])('%j is judged as Tower judges it', (id) => {
    expect(isStuckId(id)).toBe(towerIsStuckId(id));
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
