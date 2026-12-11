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
import { NO_INPUT_BOX_WORDS } from '@cluesmith/codev-sdk/hold-verdict';
import { formatLivenessWarning } from '../servers/mailbox-wiring.js';

const base = { workspacePath: '/ws/codev', toAgent: 'main', streak: 10 };

describe('formatLivenessWarning (#2015)', () => {
  // Issue #2214: both used to be called a drifted profile, which is only one thing such a screen may
  // be, so they carry the words every other surface gives this hold.
  it.each(['no-composer-marker', 'no-region-end'])('a recognized app with no input box found (%s) is named as that, not as an unrecognized app', (detail) => {
    const w = formatLivenessWarning({ ...base, reason: 'busy', detail, noInputBox: true });
    expect(w.log).toContain(`held busy:${detail} for 10 consecutive checks: ${NO_INPUT_BOX_WORDS}`);
    expect(`${w.log} ${w.title} ${w.body}`).not.toMatch(/no-profile|unrecognized/);
    expect(w.title).toBe('Messages held: no input box found');
  });

  it('a run only partly on a screen with no input box claims no "for a while" (Issue #2214)', () => {
    const w = formatLivenessWarning({ ...base, reason: 'busy', detail: 'no-composer-marker' });
    expect(w.log).toContain("Tower could not verify its screen on 10 consecutive checks, the last busy:no-composer-marker; 'afx inbox' lists its messages");
    expect(w.title).toBe('Messages held: screen not verified');
    expect(`${w.log} ${w.title} ${w.body}`).not.toMatch(/no input box|for a while|unrecognized/);
  });

  it('an unmatched app keeps the unrecognized-app warning', () => {
    const w = formatLivenessWarning({ ...base, reason: 'no-profile' });
    expect(w.log).toContain('held no-profile for 10 consecutive checks');
    expect(w.log).toContain('unrecognized app');
    expect(w.title).toBe('Message delivery blocked (unrecognized app)');
  });
});
