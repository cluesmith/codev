/**
 * Spec 2136, plan phase 8: the state line (R7.1, SC1.25): the turn's teamwork word with its elapsed time
 * while working, chosen from the agent and the turn's start; plain words otherwise and in the
 * accessible name.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationStateEvent } from '@cluesmith/codev-types';
import { StateLine, stateLineText } from '../../src/conversation/StateLine.js';
import { TEAMWORK_WORDS, teamworkWord } from '../../src/conversation/model/teamwork.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');

function state(change: Partial<ConversationStateEvent>): ConversationStateEvent {
  return { type: 'state', activity: 'working', since: NOW - 12_000, turnStart: NOW - 12_000, needsInput: null, ...change };
}

describe('stateLineText', () => {
  it('working: the turn\'s word and elapsed time; the accessible name plain', () => {
    const line = stateLineText(state({}), 'builder-x', NOW);
    expect(line).toEqual({ kind: 'working', text: `${teamworkWord('builder-x', NOW - 12_000)} · 12 s`, name: 'Working, 12 seconds' });
    expect(TEAMWORK_WORDS).toContain(line.text.split(' · ')[0]);
    expect(stateLineText(state({ since: NOW - 64_000, turnStart: NOW - 64_000 }), 'b', NOW).name).toBe('Working, 1 minute 4 seconds');
  });

  it('the word comes from the turn\'s start, not from when working last began; an older Tower\'s `since` stands in', () => {
    const turn = NOW - 60_000;
    const afterPermission = stateLineText(state({ since: NOW - 2_000, turnStart: turn }), 'b', NOW);
    expect(afterPermission.text.startsWith(`${teamworkWord('b', turn)} · `)).toBe(true);
    // The elapsed time is the turn's.
    expect(afterPermission.text.endsWith('1 min 0 s')).toBe(true);
    const older = stateLineText(state({ since: NOW - 5_000, turnStart: undefined }), 'b', NOW);
    expect(older.text).toBe(`${teamworkWord('b', NOW - 5_000)} · 5 s`);
    // Working with no time at all: the plain word.
    expect(stateLineText(state({ since: null, turnStart: null }), 'b', NOW)).toEqual({ kind: 'working', text: 'Working', name: 'Working' });
  });

  it('counts from when the turn began, not from a line typed into it (issue #2340)', () => {
    const began = NOW - 43_000;
    const typed = NOW - 30_000;
    const line = stateLineText(state({ since: began, turnStart: typed, turnBegan: began }), 'b', NOW);
    expect(line.text).toBe(`${teamworkWord('b', began)} · 43 s`);
    expect(line.name).toBe('Working, 43 seconds');
  });

  it('idle with a background task running stays idle, the task in words beside it (Issue #2336)', () => {
    expect(stateLineText(state({ activity: 'idle', backgroundWork: true }), 'b', NOW))
      .toEqual({ kind: 'idle', text: 'Idle · background task running', name: 'Idle, background task running' });
    expect(stateLineText(state({ activity: 'needs-input', backgroundWork: true }), 'b', NOW).text).toBe('Needs you');
  });

  it('needs input, idle, and not known yet keep plain words', () => {
    expect(stateLineText(state({ activity: 'needs-input', needsInput: { kind: 'permission', tool: 'Bash' } }), 'b', NOW).text).toBe('Needs you: permission for Bash');
    expect(stateLineText(state({ activity: 'needs-input', needsInput: { kind: 'permission' } }), 'b', NOW).text).toBe('Needs you: a permission');
    expect(stateLineText(state({ activity: 'needs-input', needsInput: { kind: 'question', tool: 'AskUserQuestion' } }), 'b', NOW).text).toBe('Needs you: a question');
    expect(stateLineText(state({ activity: 'needs-input', needsInput: null }), 'b', NOW).text).toBe('Needs you');
    expect(stateLineText(state({ activity: 'idle' }), 'b', NOW)).toEqual({ kind: 'idle', text: 'Idle', name: 'Idle' });
    expect(stateLineText(state({ activity: null }), 'b', NOW).text).toBe('State not known yet');
    expect(stateLineText(null, null, NOW).text).toBe('State not known yet');
  });
});

describe('StateLine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('ticks every second while working, keeping its word, and is not a live region', () => {
    render(<StateLine state={state({})} agentId="builder-x" />);
    const word = teamworkWord('builder-x', NOW - 12_000);
    const line = screen.getByRole('group', { name: 'Working, 12 seconds' });
    expect(line).toHaveTextContent(`${word} · 12 s`);
    expect(line.closest('[aria-live]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByRole('group', { name: 'Working, 13 seconds' })).toHaveTextContent(`${word} · 13 s`);
  });
});
