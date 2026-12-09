import { describe, it, expect } from 'vitest';
import { DECISIONS_API as SERVED } from '@cluesmith/codev-types';
import { DECISIONS_API } from '../host.js';

/**
 * #2155: a host compares a Tower's `decisionsApi` with the number these views export. The views keep
 * it as a literal (they import codev-types as types only), so this holds it to the one Tower serves.
 */
describe('DECISIONS_API', () => {
  it('is the version of the decisions routes Tower serves', () => {
    expect(DECISIONS_API).toBe(SERVED);
  });
});
