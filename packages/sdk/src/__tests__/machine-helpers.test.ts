/**
 * Spec 2045: the helpers behind the Tower page's Machine view — the age in words, what an agent is doing
 * (including at a porch gate, where Tower serves `blocked` ahead of the agent's own activity), and
 * when a builder counts as finished. Pure — no host.
 */

import { describe, it, expect } from 'vitest';
import type { ServedAgentState } from '@cluesmith/codev-types';
import {
  IDLE_WAITING_THRESHOLD_MS,
  agentAttentionState,
  formatAge,
  formatAgeWords,
  isMachineFinishedBuilder,
  machineActivityState,
} from '../builder-helpers.js';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SINCE = ago(10 * 60_000);
const FRESH = ago(60_000);
const STALE = ago(IDLE_WAITING_THRESHOLD_MS + 60_000);

function served(state: ServedAgentState['state'], over: Partial<ServedAgentState> = {}): ServedAgentState {
  return {
    state,
    since: SINCE,
    source: 'harness',
    alive: true,
    activity: null,
    activityAt: null,
    backgroundWork: false,
    ...over,
  };
}

describe('formatAgeWords — formatAge in words (Spec 2045)', () => {
  it('reads "just now" under a minute, as formatAge does', () => {
    expect(formatAgeWords(ago(0), NOW)).toBe('just now');
    expect(formatAgeWords(ago(59_999), NOW)).toBe('just now');
  });
  it('reads minutes, hours, then days at the same boundaries as formatAge', () => {
    expect(formatAgeWords(ago(60_000), NOW)).toBe('1 min');
    expect(formatAgeWords(ago(12 * 60_000), NOW)).toBe('12 min');
    expect(formatAgeWords(ago(59 * 60_000), NOW)).toBe('59 min');
    expect(formatAgeWords(ago(60 * 60_000), NOW)).toBe('1 h');
    expect(formatAgeWords(ago(23 * 3_600_000), NOW)).toBe('23 h');
    expect(formatAgeWords(ago(24 * 3_600_000), NOW)).toBe('1 d');
    expect(formatAgeWords(ago(3 * 86_400_000), NOW)).toBe('3 d');
  });
  it('returns null where formatAge does', () => {
    expect(formatAgeWords(null, NOW)).toBeNull();
    expect(formatAgeWords('not-a-date', NOW)).toBeNull();
    expect(formatAgeWords(new Date(NOW + 60_000).toISOString(), NOW)).toBeNull();
  });
  it('leaves the compact form as it was', () => {
    expect(formatAge(ago(12 * 60_000), NOW)).toBe('12m');
    expect(formatAge(ago(2 * 3_600_000), NOW)).toBe('2h');
  });
});

describe('machineActivityState — each served state (Spec 2045)', () => {
  it('reads a fresh working as working, from the state\'s since', () => {
    expect(machineActivityState(served('working'), FRESH, NOW)).toEqual({ state: 'working', since: SINCE });
  });
  it('reads a stale working as idle, aged from its last output', () => {
    expect(machineActivityState(served('working'), STALE, NOW)).toEqual({ state: 'idle', since: STALE });
  });
  it('reads idle with background work running as idle, with the work beside it (Issue #2336)', () => {
    expect(machineActivityState(served('idle', { backgroundWork: true }), FRESH, NOW)).toEqual({ state: 'idle', since: SINCE, backgroundWork: true });
  });
  it('reads an older Tower\'s working with background work as idle too, aged from its last output', () => {
    expect(machineActivityState(served('working', { backgroundWork: true, activityAt: FRESH }), FRESH, NOW))
      .toEqual({ state: 'idle', since: FRESH, backgroundWork: true });
  });
  it('says nothing of background work on an agent that asks or exited', () => {
    expect(machineActivityState(served('needs-input', { backgroundWork: true }), FRESH, NOW)).not.toHaveProperty('backgroundWork');
    expect(machineActivityState(served('dead', { alive: false, backgroundWork: true }), FRESH, NOW)).not.toHaveProperty('backgroundWork');
  });
  it('reads needs-input as asking, with what it asks', () => {
    const needsInput = { kind: 'permission' as const, tool: 'Bash', summary: 'npm run deploy:preview' };
    expect(machineActivityState(served('needs-input', { activity: 'needs-input', needsInput }), FRESH, NOW))
      .toEqual({ state: 'asking', since: SINCE, needsInput });
  });
  it('reads needs-input with no detail as asking, with none', () => {
    expect(machineActivityState(served('needs-input'), FRESH, NOW)).toEqual({ state: 'asking', since: SINCE });
  });
  it('reads idle as idle, from the state\'s since', () => {
    expect(machineActivityState(served('idle'), FRESH, NOW)).toEqual({ state: 'idle', since: SINCE });
  });
  it('trusts a served working when there is no PTY clock, or an unreadable one', () => {
    expect(machineActivityState(served('working'), null, NOW)).toEqual({ state: 'working', since: SINCE });
    expect(machineActivityState(served('working'), 'not-a-date', NOW)).toEqual({ state: 'working', since: SINCE });
  });
  it('reads dead as exited', () => {
    expect(machineActivityState(served('dead', { alive: false }), STALE, NOW)).toEqual({ state: 'exited', since: SINCE });
  });
});

describe('machineActivityState — at a gate, the agent keeps its own activity (Spec 2045)', () => {
  const ACTIVITY_AT = ago(3 * 60_000);
  const gated = (over: Partial<ServedAgentState>) => served('blocked', { source: 'tower', ...over });

  it('reads a reported working as working, aged from the report', () => {
    expect(machineActivityState(gated({ activity: 'working', activityAt: ACTIVITY_AT }), FRESH, NOW))
      .toEqual({ state: 'working', since: ACTIVITY_AT });
  });
  it('reads an ended turn with background work running as idle, with the work beside it (Issue #2336)', () => {
    expect(machineActivityState(gated({ activity: 'idle', activityAt: ACTIVITY_AT, backgroundWork: true }), FRESH, NOW))
      .toEqual({ state: 'idle', since: ACTIVITY_AT, backgroundWork: true });
  });
  it('applies the staleness rule to a reported working, still aged from the report', () => {
    expect(machineActivityState(gated({ activity: 'working', activityAt: ACTIVITY_AT }), STALE, NOW))
      .toEqual({ state: 'idle', since: ACTIVITY_AT });
  });
  it('reads a reported needs-input as asking, with what it asks', () => {
    const needsInput = { kind: 'question' as const };
    expect(machineActivityState(gated({ activity: 'needs-input', activityAt: ACTIVITY_AT, needsInput }), FRESH, NOW))
      .toEqual({ state: 'asking', since: ACTIVITY_AT, needsInput });
  });
  it('reads a reported idle as idle', () => {
    expect(machineActivityState(gated({ activity: 'idle', activityAt: ACTIVITY_AT }), FRESH, NOW))
      .toEqual({ state: 'idle', since: ACTIVITY_AT });
  });
  it('reads an exited process as exited, whatever it last reported', () => {
    expect(machineActivityState(gated({ alive: false, activity: 'working', activityAt: ACTIVITY_AT }), FRESH, NOW))
      .toEqual({ state: 'exited', since: ACTIVITY_AT });
  });
  it('with no report and no output yet, reads working, aged from the gate', () => {
    expect(machineActivityState(gated({}), null, NOW)).toEqual({ state: 'working', since: SINCE });
  });
  it('with no report, classifies by the PTY-silence rule and ages from the gate', () => {
    expect(machineActivityState(gated({}), FRESH, NOW)).toEqual({ state: 'working', since: SINCE });
    expect(machineActivityState(gated({}), STALE, NOW)).toEqual({ state: 'idle', since: SINCE });
  });
  it('leaves the attention classifier\'s blocked as it was', () => {
    const builder = {
      id: 'b', issueId: null, issueTitle: null, phase: 'review', protocolPhase: 'review', mode: 'strict' as const,
      gates: {}, worktreePath: '/w', roleId: 'b', protocol: 'aspir', planPhases: [], progress: 0,
      blocked: 'pr', blockedGate: 'pr', blockedSince: SINCE, startedAt: null, idleMs: 0, lastDataAt: FRESH,
      spawnedByArchitect: null, area: 'uncategorized', prReady: true,
      agentState: gated({ activity: 'working', activityAt: ACTIVITY_AT }),
    };
    expect(agentAttentionState(builder, NOW)).toBe('blocked');
  });
});

describe('machineActivityState — no served state: the PTY-silence rule (Spec 2045)', () => {
  it('reads an agent silent past the threshold as idle, from its last output', () => {
    expect(machineActivityState(null, STALE, NOW)).toEqual({ state: 'idle', since: STALE });
  });
  it('reads an agent with recent output as working', () => {
    expect(machineActivityState(undefined, FRESH, NOW)).toEqual({ state: 'working', since: FRESH });
  });
  it('reads an agent with no output yet as working, age unknown', () => {
    expect(machineActivityState(null, null, NOW)).toEqual({ state: 'working', since: null });
  });
});

describe('isMachineFinishedBuilder (Spec 2045)', () => {
  it('folds a complete or verified builder', () => {
    expect(isMachineFinishedBuilder({ phase: 'complete', exited: false, merged: false })).toBe(true);
    expect(isMachineFinishedBuilder({ phase: 'phase_3', protocolPhase: 'verified', exited: false, merged: false })).toBe(true);
  });
  it('folds a builder that exited with its PR merged', () => {
    expect(isMachineFinishedBuilder({ phase: 'review', exited: true, merged: true })).toBe(true);
  });
  it('keeps a builder that exited with its PR open, or is alive with it merged', () => {
    expect(isMachineFinishedBuilder({ phase: 'review', exited: true, merged: false })).toBe(false);
    expect(isMachineFinishedBuilder({ phase: 'verify', exited: false, merged: true })).toBe(false);
  });
});
