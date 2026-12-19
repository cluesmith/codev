/**
 * Issue #2492: the tree's markup before the host's agent hooks existed, pinned. With neither hook, or with
 * hooks that return null for every row, the section renders this byte for byte. The fixture has running
 * workspaces with architects and builders, a finished fold opened, the stopped group opened, and the
 * Machine Manager's row; the filter is empty. Ids that React and React Aria generate are renumbered in
 * order of appearance, so the file does not depend on how many ids were made before.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { MachineAgentsReport } from '@cluesmith/codev-types';
import { MachineTreeSection } from '../../src/machine/MachineTreeView.js';
import type { MachineTreeSectionProps } from '../../src/machine/MachineTreeView.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import { createExpansionMemory, MACHINE_EXPANSION_STORAGE_KEY } from '../../src/machine/machineExpansion.js';
import { agentsReport, ago, architect, builder, MIN, NOW, served, workspace } from './fixtures.js';

afterEach(cleanup);

/** Written only when `UPDATE_BASELINE=1`; otherwise read and compared. */
const BASELINE = join(dirname(fileURLToPath(import.meta.url)), '__baselines__', 'machine-tree.html');

function baseline(markup: string): string {
  if (process.env.UPDATE_BASELINE === '1') {
    mkdirSync(dirname(BASELINE), { recursive: true });
    writeFileSync(BASELINE, markup);
  }
  return readFileSync(BASELINE, 'utf8');
}

function baselineReport(): MachineAgentsReport {
  return agentsReport([
    workspace('alpha', {
      architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) }), architect('review')],
      builders: [
        builder('aspir-2045', { agentState: served('idle'), blockedGate: 'pr', blockedSince: ago(12 * MIN), pr: { number: 2051, merged: false, draft: false }, estimate: 70 }),
        builder('air-2044', { protocolPhase: 'implement', phase: 'phase_2', planPhases: [{ id: 'phase_1', title: 'One', status: 'complete' }, { id: 'phase_2', title: 'Two', status: 'in_progress' }] }),
        builder('bugfix-7', { protocolPhase: 'verified', phase: 'verified', agentState: served('idle') }),
        builder('aspir-1990', { spawnedByArchitect: 'review', agentState: served('idle') }),
        builder('spir-12', { spawnedByArchitect: 'gone' }),
      ],
    }),
    workspace('beta', { architects: [architect('main', { agentState: served('needs-input'), lastDataAt: ago(MIN) })] }),
    workspace('gamma', { running: false }),
    workspace('delta', { running: false }),
  ]);
}

/** The fold under alpha's main, and the stopped group, opened as a person would have left them. */
function openedStorage() {
  const opened = {
    [machineRowKey.finished('/Users/dev/alpha', 'main')]: true,
    [machineRowKey.stoppedGroup]: true,
  };
  const data = new Map([[MACHINE_EXPANSION_STORAGE_KEY, JSON.stringify(opened)]]);
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}

function baselineProps(): MachineTreeSectionProps {
  const report = baselineReport();
  return {
    tree: buildMachineTree({ agents: report, openDecisions: new Map([['/Users/dev/alpha', 2]]), now: NOW }),
    problemText: null,
    firstReadFailed: false,
    showReading: true,
    ide: report.ide,
    memory: createExpansionMemory(openedStorage()),
    onOpenIde: () => {},
    onStartWorkspace: async () => {},
    onAddWorkspace: async () => {},
    onStopWorkspace: async () => {},
    machineManager: {
      state: { state: 'running', harness: 'claude', reason: null, readinessKnown: true, address: 'manager', since: '2026-12-02T00:00:00.000Z', terminalId: 'term-1' },
      href: 'https://tower.example/manager',
    },
  };
}

/** Attributes whose values are ids, or lists of ids. */
const ID_ATTRIBUTES = ['id', 'for', 'data-collection', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant'];

/** The section's markup with every generated id renumbered in order of appearance. */
function normalizedMarkup(container: HTMLElement): string {
  const copy = container.cloneNode(true) as HTMLElement;
  const ids = new Map<string, string>();
  const renumber = (value: string) => value.split(/\s+/).filter(Boolean).map((token) => {
    if (!ids.has(token)) ids.set(token, `id-${ids.size + 1}`);
    return ids.get(token);
  }).join(' ');
  for (const element of [copy, ...copy.querySelectorAll('*')]) {
    for (const name of ID_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value !== null) element.setAttribute(name, renumber(value));
    }
  }
  return `${copy.innerHTML.replace(/></g, '>\n<')}\n`;
}

describe('Issue #2492: the tree as it rendered before the agent hooks, unchanged without them', () => {
  it('renders the pinned markup', () => {
    const { container } = render(<MachineTreeSection {...baselineProps()} />);
    const markup = normalizedMarkup(container);
    expect(markup).toBe(baseline(markup));
  });

  it('renders it byte for byte with agent hooks that return null for every row', () => {
    const asked: string[] = [];
    const { container } = render(
      <MachineTreeSection
        {...baselineProps()}
        agentAction={(agent) => { asked.push(agent.key); return null; }}
        agentContent={() => null}
      />,
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(normalizedMarkup(container)).toBe(baseline(normalizedMarkup(container)));
  });
});
