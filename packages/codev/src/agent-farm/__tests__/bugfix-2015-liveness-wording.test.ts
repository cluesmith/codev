/**
 * The liveness warning names the hold it is about (Issue #2015).
 *
 * Every message to an agy 1.5.x agent held as `busy:no-composer-marker`: agy was recognized and
 * its profile resolved, but the profile's colours no longer matched the screen. The liveness
 * warning still said `held no-profile` and "unrecognized app", which points the reader at a
 * missing profile rather than a drifted one. The warning now states the verdict that crossed the
 * threshold and the defect that verdict means.
 */
import { describe, it, expect } from 'vitest';
import { formatLivenessWarning } from '../servers/mailbox-wiring.js';

const base = { workspacePath: '/ws/codev', toAgent: 'main', streak: 10 };

describe('formatLivenessWarning (#2015)', () => {
  it('a recognized app with no composer on screen is a drifted profile, not an unrecognized app', () => {
    const w = formatLivenessWarning({ ...base, reason: 'busy', detail: 'no-composer-marker' });
    expect(w.log).toContain('held busy:no-composer-marker for 10 consecutive checks');
    expect(w.log).toContain('recognized app, but its composer was not found on screen');
    expect(w.log).toContain('drifted');
    expect(`${w.log} ${w.title} ${w.body}`).not.toMatch(/no-profile|unrecognized/);
    expect(w.title).toBe('Mailbox: delivery blocked (composer not found)');
  });

  it('a composer with no lower bound says so', () => {
    const w = formatLivenessWarning({ ...base, reason: 'busy', detail: 'no-region-end' });
    expect(w.log).toContain('held busy:no-region-end');
    expect(w.log).toContain('its composer has no rule or status line beneath it');
    expect(w.log).not.toMatch(/no-profile|unrecognized/);
  });

  it('an unmatched app keeps the unrecognized-app warning', () => {
    const w = formatLivenessWarning({ ...base, reason: 'no-profile' });
    expect(w.log).toContain('held no-profile for 10 consecutive checks');
    expect(w.log).toContain('unrecognized app');
    expect(w.title).toBe('Mailbox: delivery blocked (unrecognized app)');
  });
});
