/**
 * Spec 2045 Phase 5 (R8a): the order of workspaces, architects and builders. Issue #2138: workspaces,
 * running and stopped alike, by the name the row shows, then by path.
 */
import { describe, it, expect } from 'vitest';
import {
  compareArchitectNames,
  compareBuilders,
  compareText,
  compareWorkspaces,
} from '../../src/machine/machineOrder.js';
import type { BuilderOrderFacts, WorkspaceOrderFacts } from '../../src/machine/machineOrder.js';

function ws(name: string, path = `/w/${name}`): WorkspaceOrderFacts {
  return { name, path };
}

const names = <T extends { name: string }>(list: T[]) => list.map((x) => x.name);
const byWorkspace = (list: WorkspaceOrderFacts[]) => [...list].sort(compareWorkspaces);

describe('workspace order (Issue #2138)', () => {
  it('is by the name the row shows', () => {
    expect(names(byWorkspace([ws('zebra'), ws('mango'), ws('kiwi'), ws('apple')]))).toEqual(['apple', 'kiwi', 'mango', 'zebra']);
  });

  it('is case-blind', () => {
    expect(names(byWorkspace([ws('zeta'), ws('Beta'), ws('alpha'), ws('Gamma')]))).toEqual(['alpha', 'Beta', 'Gamma', 'zeta']);
  });

  it('orders numbers by value', () => {
    expect(names(byWorkspace([ws('app10'), ws('app2'), ws('app1')]))).toEqual(['app1', 'app2', 'app10']);
  });

  it('breaks a tie of names by path, so two rows showing one name keep a stable order', () => {
    const list = [ws('codev', '/u/zed/codev'), ws('codev', '/u/amy/codev'), ws('codev', '/u/Max/codev')];
    expect(byWorkspace(list).map((w) => w.path)).toEqual(['/u/amy/codev', '/u/Max/codev', '/u/zed/codev']);
    expect(byWorkspace([...list].reverse())).toEqual(byWorkspace(list));
  });

  it('puts names differing only in case in one fixed order', () => {
    const list = [ws('Docs', '/p'), ws('docs', '/p')];
    expect(byWorkspace(list)).toEqual(byWorkspace([...list].reverse()));
    expect(compareWorkspaces(list[0], list[1])).not.toBe(0);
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

describe('text order', () => {
  it('is case-blind and numeric, and total', () => {
    expect(compareText('a', 'B')).toBeLessThan(0);
    expect(compareText('x-9', 'x-10')).toBeLessThan(0);
    expect(compareText('a', 'A')).not.toBe(0);
    expect(compareText('same', 'same')).toBe(0);
  });
});
