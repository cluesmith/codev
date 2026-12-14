/**
 * The name Codev shows for a Claude login's plan (#2270): the one place that turns what the login
 * reports into a plan name, for every reader (`codev doctor`, consult's auth line, the machine
 * page, `afx machine`).
 *
 * `subscriptionType` alone cannot name the plan: it is `max` for both Max and Ultra. Anthropic
 * renamed the Max 20x plan to Ultra ("The Max 20x plan is now called the Ultra plan", help article
 * "What is the Ultra plan?", support.claude.com/en/articles/17728952), and Max 5x is now just Max
 * (claude.com/pricing). `claude auth status --json` tells them apart by `planTier`; Claude Code's
 * credentials file carries no `planTier`, only the `rateLimitTier` it is read from.
 *
 * A value the tables do not know is shown as reported, never mapped to a guess, so a tier Anthropic
 * adds later is not given the wrong name.
 */

/** The plan names of the `max` subscription, by `planTier`. */
const MAX_TIER_NAMES: Readonly<Record<string, string>> = {
  max_5x: 'Max',
  max_20x: 'Ultra',
};

/**
 * The plan names of the other subscriptions. `max` is absent on purpose: without a known tier it
 * is Max or Ultra, so it is shown as reported.
 */
const SUBSCRIPTION_NAMES: Readonly<Record<string, string>> = {
  pro: 'Pro',
  team: 'Team',
  enterprise: 'Enterprise',
};

/** The credentials file's `rateLimitTier`, by the `planTier` `claude auth status` reports for it. */
const RATE_LIMIT_TIERS: Readonly<Record<string, string>> = {
  default_claude_max_5x: 'max_5x',
  default_claude_max_20x: 'max_20x',
};

function known(table: Readonly<Record<string, string>>, key: string | null | undefined): string | null {
  return key && Object.hasOwn(table, key) ? table[key] : null;
}

/**
 * The name to show for a login reporting `subscriptionType` and `planTier`, or null when it reports
 * no subscription (an API key, say). A known `max` tier names the plan; otherwise the subscription's
 * name; otherwise the subscription as reported.
 */
export function claudePlanName(login: { subscriptionType?: string | null; planTier?: string | null }): string | null {
  const { subscriptionType, planTier } = login;
  if (!subscriptionType) return null;
  if (subscriptionType === 'max') return known(MAX_TIER_NAMES, planTier) ?? subscriptionType;
  return known(SUBSCRIPTION_NAMES, subscriptionType) ?? subscriptionType;
}

/**
 * The `planTier` for a credentials file's `rateLimitTier`, so the usage reader names a login as
 * `claude auth status` does; null for a tier not known to match one.
 */
export function planTierFromRateLimitTier(rateLimitTier: string | null | undefined): string | null {
  return known(RATE_LIMIT_TIERS, rateLimitTier);
}
