/**
 * Spec 2458: `afx machine agents` (and `--tower`) prints a builder's own estimate in its line, after
 * the phase phrase, in place of the computed progress; with no figure, no percentage at all. A read
 * from a Tower older than Spec 2458 carries no `estimate` field, and prints as unset.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PeerAgentsBuilder, PeerAgentsRead } from '@cluesmith/codev-types';
import { renderMachineAgents } from '../commands/machine-render.js';

function builder(id: string, overrides: Partial<PeerAgentsBuilder> = {}): PeerAgentsBuilder {
  return {
    id,
    issueId: '42',
    protocol: 'aspir',
    phase: 'estimate_readers',
    protocolPhase: 'implement',
    progress: 35,
    blockedGate: null,
    blockedSince: null,
    spawnedByArchitect: 'main',
    pr: null,
    agentState: null,
    ...overrides,
  };
}

function read(...builders: PeerAgentsBuilder[]): PeerAgentsRead {
  return {
    generatedAt: '2026-12-18T10:00:00.000Z',
    workspaces: [{ path: '/w/a', name: 'a', running: true, unreadable: false, architects: [], builders }],
  };
}

/** The builder's own line under Workspaces. */
function lineOf(lines: string[], id: string): string {
  const line = lines.find((l) => l.trimStart().startsWith(`${id}: `));
  if (line === undefined) throw new Error(`no line for ${id} in:\n${lines.join('\n')}`);
  return line.trim();
}

describe("Spec 2458: the builder line in `afx machine agents`", () => {
  it('prints the figure after the phase phrase when the builder has set one', () => {
    const lines = renderMachineAgents(read(builder('aspir-1', { estimate: 40 })));
    expect(lineOf(lines, 'aspir-1')).toBe('aspir-1: issue 42, aspir implement (estimate_readers), 40%');
  });

  it('prints 0% and 100% as said: 0 is a figure, not "unset"', () => {
    const lines = renderMachineAgents(read(builder('aspir-0', { estimate: 0 }), builder('aspir-100', { estimate: 100 })));
    expect(lineOf(lines, 'aspir-0')).toContain(', 0%');
    expect(lineOf(lines, 'aspir-100')).toContain(', 100%');
  });

  it('prints no percentage when the figure is null', () => {
    const lines = renderMachineAgents(read(builder('aspir-2', { estimate: null })));
    expect(lineOf(lines, 'aspir-2')).toBe('aspir-2: issue 42, aspir implement (estimate_readers)');
  });

  it("prints no percentage for an older Tower's builder, which carries no estimate field", () => {
    const lines = renderMachineAgents(read(builder('aspir-3')));
    expect(lineOf(lines, 'aspir-3')).not.toMatch(/\d+%/);
  });

  it('never prints the computed progress, set or unset', () => {
    const lines = renderMachineAgents(read(builder('aspir-4', { estimate: 70, progress: 35 }), builder('aspir-5', { estimate: null, progress: 35 })));
    expect(lines.join('\n')).not.toContain('35%');
    expect(lineOf(lines, 'aspir-4')).toContain('70%');
  });

  it('keeps the rest of the line in order: the figure before the gate, the state and the PR', () => {
    const lines = renderMachineAgents(read(builder('aspir-6', {
      estimate: 90,
      blockedGate: 'pr',
      blockedSince: '2026-12-18T09:00:00.000Z',
      pr: { number: 7, merged: false },
    })));
    expect(lineOf(lines, 'aspir-6')).toBe('aspir-6: issue 42, aspir implement (estimate_readers), 90%, waiting at pr, PR 7');
  });

  it('no longer reads the computed progress (a pin on the source)', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'commands', 'machine-render.ts'), 'utf8');
    expect(source).not.toMatch(/\.progress\b/);
  });
});
