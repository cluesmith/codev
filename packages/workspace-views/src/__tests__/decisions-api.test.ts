import { describe, it, expect } from 'vitest';
import {
  DECISIONS_API as SERVED,
  type DecisionsReadResponse as TowerReadResponse,
  type DecisionsRuleResponse as TowerRuleResponse,
} from '@cluesmith/codev-types';
import {
  DECISIONS_API,
  type DecisionRulingResult,
  type DecisionsReadResponse,
  type DecisionsRuleResponse,
} from '../host.js';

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
