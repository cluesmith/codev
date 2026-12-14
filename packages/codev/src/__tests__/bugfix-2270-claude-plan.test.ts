/**
 * #2270: the name Codev shows for a Claude login's plan. `subscriptionType` is `max` for both Max
 * and Ultra (the Max 20x plan, renamed), so the plan is named from `planTier` where it is known, and
 * a value Codev does not know is shown as reported, never mapped to a guess.
 */

import { describe, expect, it } from 'vitest';
import { claudePlanName, planTierFromRateLimitTier } from '../lib/claude-plan.js';

describe('#2270 — claudePlanName', () => {
  it.each([
    ['max', 'max_20x', 'Ultra'],
    ['max', 'max_5x', 'Max'],
    ['pro', undefined, 'Pro'],
    ['team', undefined, 'Team'],
    ['enterprise', undefined, 'Enterprise'],
  ])('the known pair %s / %s is named %s', (subscriptionType, planTier, name) => {
    expect(claudePlanName({ subscriptionType, planTier })).toBe(name);
  });

  it('a planTier the table does not know falls through to the subscription\'s name', () => {
    expect(claudePlanName({ subscriptionType: 'pro', planTier: 'pro_2x' })).toBe('Pro');
    expect(claudePlanName({ subscriptionType: 'team', planTier: 'max_5x' })).toBe('Team');
    expect(claudePlanName({ subscriptionType: 'enterprise', planTier: 'max_20x' })).toBe('Enterprise');
  });

  it('`max` with no known tier stays `max` as reported: it is Max or Ultra', () => {
    expect(claudePlanName({ subscriptionType: 'max' })).toBe('max');
    expect(claudePlanName({ subscriptionType: 'max', planTier: null })).toBe('max');
    expect(claudePlanName({ subscriptionType: 'max', planTier: 'max_40x' })).toBe('max');
    expect(claudePlanName({ subscriptionType: 'max', planTier: 'constructor' })).toBe('max');
  });

  it('a subscriptionType Codev does not know is shown as reported', () => {
    expect(claudePlanName({ subscriptionType: 'studio' })).toBe('studio');
    expect(claudePlanName({ subscriptionType: 'studio', planTier: 'max_20x' })).toBe('studio');
    expect(claudePlanName({ subscriptionType: 'toString' })).toBe('toString');
  });

  it('no subscriptionType: no plan, whatever the tier', () => {
    expect(claudePlanName({ planTier: 'max_20x' })).toBeNull();
    expect(claudePlanName({ subscriptionType: null, planTier: planTierFromRateLimitTier('default_claude_max_20x') })).toBeNull();
    expect(claudePlanName({})).toBeNull();
    expect(claudePlanName({ subscriptionType: '', planTier: '' })).toBeNull();
  });
});

describe('#2270 — the credentials file\'s rateLimitTier', () => {
  it('stands for the planTier `claude auth status` reports, for the known tiers only', () => {
    expect(planTierFromRateLimitTier('default_claude_max_20x')).toBe('max_20x');
    expect(planTierFromRateLimitTier('default_claude_max_5x')).toBe('max_5x');
    expect(planTierFromRateLimitTier('default_claude_zero')).toBeNull();
    expect(planTierFromRateLimitTier('default_claude_max_40x')).toBeNull();
    expect(planTierFromRateLimitTier(undefined)).toBeNull();
  });

  it('names the same login as `claude auth status` does', () => {
    const fromStatus = claudePlanName({ subscriptionType: 'max', planTier: 'max_20x' });
    const fromCredential = claudePlanName({ subscriptionType: 'max', planTier: planTierFromRateLimitTier('default_claude_max_20x') });
    expect(fromCredential).toBe(fromStatus);
    expect(fromCredential).toBe('Ultra');
  });
});
