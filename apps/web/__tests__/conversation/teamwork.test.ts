/**
 * Spec 2136, phase 5: the teamwork word (R7.1; SC1.25, model half).
 */

import { describe, expect, it } from 'vitest';
import { TEAMWORK_WORDS, teamworkWord } from '../../src/conversation/model/teamwork';

describe('the teamwork word', () => {
  it('holds R7.1\'s twenty words, the owner\'s eight first', () => {
    expect(TEAMWORK_WORDS).toEqual([
      'Coordinating', 'Concurring', 'Aligning', 'Storming', 'Norming', 'Forming', 'Performing', 'Cooperating',
      'Collaborating', 'Conferring', 'Syncing', 'Convening', 'Harmonising', 'Teaming up', 'Huddling', 'Rallying',
      'Pairing', 'Partnering', 'Liaising', 'Brainstorming',
    ]);
  });

  it('is from the list, and the same for the same agent and turn start', () => {
    const start = Date.parse('2026-12-09T10:00:00.000Z');
    const word = teamworkWord('builder-spir-2136', start);
    expect(TEAMWORK_WORDS).toContain(word);
    for (let i = 0; i < 10; i++) expect(teamworkWord('builder-spir-2136', start)).toBe(word);
  });

  it('may differ for a new turn, and for another agent', () => {
    const start = Date.parse('2026-12-09T10:00:00.000Z');
    const byTurn = new Set(Array.from({ length: 40 }, (_, turn) => teamworkWord('architect', start + turn * 60_000)));
    expect(byTurn.size).toBeGreaterThan(1);
    const byAgent = new Set(Array.from({ length: 40 }, (_, n) => teamworkWord(`builder-${n}`, start)));
    expect(byAgent.size).toBeGreaterThan(1);
  });

  it('reaches every word over many turns', () => {
    const seen = new Set<string>();
    for (let turn = 0; turn < 2000; turn++) seen.add(teamworkWord('architect', 1_765_000_000_000 + turn * 7919));
    expect(seen).toEqual(new Set(TEAMWORK_WORDS));
  });
});
