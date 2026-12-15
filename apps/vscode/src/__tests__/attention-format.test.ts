/**
 * Spec 1595: the wait vocabulary shared by the Tower view and the contextual panel. Pure and
 * vscode-free, so it runs under the vitest `__tests__/` harness.
 */

import { describe, it, expect } from 'vitest';
import { describeAttention, describeWait, waitWord } from '../views/attention-format.js';

describe('waitWord', () => {
  it('names each served wait', () => {
    expect(waitWord('needs-input')).toBe('needs input');
    expect(waitWord('dead')).toBe('agent exited');
    expect(waitWord('idle')).toBe('idle');
  });

  it('keeps the PTY-silence fallback (no served state) a generic wait, not a served idle', () => {
    expect(waitWord(undefined)).toBe('waiting');
  });
});

describe('describeWait', () => {
  it('tints needs-input as a warning and dead as an error, each with its own icon', () => {
    expect(describeWait('needs-input', null)).toEqual({ icon: 'question', color: 'list.warningForeground', text: 'needs input' });
    expect(describeWait('dead', null)).toEqual({ icon: 'debug-disconnect', color: 'list.errorForeground', text: 'agent exited' });
    expect(describeWait(undefined, null)).toEqual({ icon: 'clock', text: 'waiting' });
  });

  it('says an idle builder\'s own background task still runs, with the same icon and no colour (Issue #2336)', () => {
    expect(describeWait('idle', null, true)).toEqual({ icon: 'clock', text: 'waiting · background task running' });
    const waiting = [{ builderId: 'air-1', issueId: null, issueTitle: null, state: 'idle' as const, since: null, backgroundWork: true as const }];
    const summary = { pendingGates: [], waiting, architects: [], heldTotal: 0, heldEscalated: false, heldMail: [], queuedFeedback: [], isEmpty: false };
    expect(describeAttention(summary)).toEqual({ icon: 'clock', text: 'waiting · background task running' });
  });
});
