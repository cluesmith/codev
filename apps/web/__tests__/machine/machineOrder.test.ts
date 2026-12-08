/**
 * Spec 2045 Phase 5 (R8a): the order of workspaces, architects, builders and stopped workspaces.
 */
import { describe, it, expect } from 'vitest';
import {
  compareArchitectNames,
  compareBuilders,
  compareStoppedWorkspaces,
  compareText,
  compareWorkspaces,
  workspaceActivityTime,
} from '../../src/machine/machineOrder.js';
import type { BuilderOrderFacts, WorkspaceOrderFacts } from '../../src/machine/machineOrder.js';
import { HOUR, MIN, NOW, ago } from './fixtures.js';

function ws(name: string, extra: Partial<WorkspaceOrderFacts> = {}): WorkspaceOrderFacts {
  return { name, path: `/w/${name}`, decisions: 0, asking: 0, activityAt: null, ...extra };
}

const names = <T extends { name: string }>(list: T[]) => list.map((x) => x.name);

describe('workspace order', () => {
  it('puts open decisions first, then an agent asking, then the most recent activity', () => {
    const list = [
      ws('recent', { activityAt: NOW - MIN }),
      ws('asking', { asking: 1, activityAt: NOW - HOUR }),
      ws('older', { activityAt: NOW - HOUR }),
      ws('decisions', { decisions: 2, activityAt: NOW - 3 * HOUR }),
      ws('unknown'),
    ];
    expect(names([...list].sort(compareWorkspaces))).toEqual(['decisions', 'asking', 'recent', 'older', 'unknown']);
  });

  it('breaks ties by name, so working workspaces (activity = now) do not reshuffle', () => {
    const list = [ws('zeta', { activityAt: NOW }), ws('Alpha', { activityAt: NOW }), ws('beta', { activityAt: NOW })];
    expect(names([...list].sort(compareWorkspaces))).toEqual(['Alpha', 'beta', 'zeta']);
  });

  it('orders two with decisions by activity, not by how many', () => {
    const list = [ws('many', { decisions: 9, activityAt: NOW - HOUR }), ws('one', { decisions: 1, activityAt: NOW - MIN })];
    expect(names([...list].sort(compareWorkspaces))).toEqual(['one', 'many']);
  });

  it('orders unknown activity after any known one, then by name', () => {
    const list = [ws('b'), ws('a'), ws('c', { activityAt: NOW - 30 * 24 * HOUR })];
    expect(names([...list].sort(compareWorkspaces))).toEqual(['c', 'a', 'b']);
  });
});

describe('workspace activity time', () => {
  it('is now while any agent works', () => {
    expect(workspaceActivityTime([
      { state: 'idle', since: ago(HOUR) },
      { state: 'working', since: ago(5 * HOUR) },
    ], NOW)).toBe(NOW);
  });

  it('is otherwise the newest state change (idle, asking or exited)', () => {
    expect(workspaceActivityTime([
      { state: 'idle', since: ago(HOUR) },
      { state: 'exited', since: ago(10 * MIN) },
      { state: 'asking', since: ago(30 * MIN) },
    ], NOW)).toBe(NOW - 10 * MIN);
  });

  it('is null when no time is known', () => {
    expect(workspaceActivityTime([{ state: 'idle', since: null }], NOW)).toBeNull();
    expect(workspaceActivityTime([], NOW)).toBeNull();
  });
});

describe('architect order', () => {
  it('puts main first, then by name, and "no architect" last', () => {
    const list = [null, 'review', 'ide', 'main', 'Docs'];
    expect([...list].sort(compareArchitectNames)).toEqual(['main', 'Docs', 'ide', 'review', null]);
  });
});

describe('builder order', () => {
  it('is asking, then at a gate, then working, then idle, then exited; then by id', () => {
    const list: BuilderOrderFacts[] = [
      { id: 'idle-1', activity: 'idle', atGate: false },
      { id: 'exited-1', activity: 'exited', atGate: false },
      { id: 'work-2', activity: 'working', atGate: false },
      { id: 'gate-idle', activity: 'idle', atGate: true },
      { id: 'work-1', activity: 'working', atGate: false },
      { id: 'ask-gate', activity: 'asking', atGate: true },
      { id: 'ask-1', activity: 'asking', atGate: false },
    ];
    expect([...list].sort(compareBuilders).map((b) => b.id))
      .toEqual(['ask-1', 'ask-gate', 'gate-idle', 'work-1', 'work-2', 'idle-1', 'exited-1']);
  });

  it('orders ids by number within a protocol', () => {
    const list: BuilderOrderFacts[] = [
      { id: 'bugfix-100', activity: 'working', atGate: false },
      { id: 'bugfix-99', activity: 'working', atGate: false },
    ];
    expect([...list].sort(compareBuilders).map((b) => b.id)).toEqual(['bugfix-99', 'bugfix-100']);
  });
});

describe('stopped workspace order', () => {
  it('puts open decisions first, then the most recently used, then by name', () => {
    const list = [
      { name: 'old', path: '/w/old', decisions: 0, lastUsed: ago(30 * HOUR) },
      { name: 'never', path: '/w/never', decisions: 0, lastUsed: null },
      { name: 'fresh', path: '/w/fresh', decisions: 0, lastUsed: ago(HOUR) },
      { name: 'pending', path: '/w/pending', decisions: 1, lastUsed: null },
    ];
    expect(names([...list].sort(compareStoppedWorkspaces))).toEqual(['pending', 'fresh', 'old', 'never']);
  });
});

describe('text order', () => {
  it('is case-blind and numeric, and total', () => {
    expect(compareText('a', 'B')).toBeLessThan(0);
    expect(compareText('x-9', 'x-10')).toBeLessThan(0);
    expect(compareText('a', 'A')).not.toBe(0);
    expect(compareText('same', 'same')).toBe(0);
  });
});
