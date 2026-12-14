/**
 * Spec 2045 Phase 6, Issue #2060: a section of the Machine view that cannot be drawn says so in a line,
 * and the others stay. The machine line's case is driven with a bad reading in `MachineView.test.tsx`;
 * here the Decisions list, the Workspaces tree and the Overview's Workspaces block are made to throw.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, within } from '@testing-library/react';

vi.mock('../../src/machine/DecisionsPanel.js', () => ({
  DecisionsPanel: () => { throw new Error('the decisions broke'); },
}));
vi.mock('../../src/machine/MachineTreeView.js', () => ({
  MachineTreeSection: () => { throw new Error('the tree broke'); },
}));
vi.mock('../../src/machine/overview.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/machine/overview.js')>(),
  overviewWorkspaces: () => { throw new Error('the workspaces block broke'); },
}));

import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { MachineView } from '../../src/machine/MachineView.js';
import { createMachineInputStore } from '../../src/machine/machineInput.js';
import type { MachineReads, MachineReadsState } from '../../src/machine/machineReads.js';
import { createExpansionMemory } from '../../src/machine/machineExpansion.js';
import { NOW } from './fixtures.js';

afterEach(cleanup);

function idleReads(): MachineReads {
  const state: MachineReadsState = {
    agents: { data: null, readAt: null, failure: null },
    decisions: { data: null, readAt: null, failure: null },
    usage: { data: null, readAt: null, failure: null },
    unreachable: null,
  };
  return {
    getState: () => state,
    subscribe: () => () => {},
    start: () => {},
    stop: () => {},
    nudge: () => {},
    setMachineShown: () => {},
    setOverviewShown: () => {},
    decisionsChanged: () => {},
    readAgentsAgain: async () => state.agents,
  };
}

describe('Spec 2045 Phase 6: the Machine view\'s section boundaries', () => {
  it('says which section could not be shown, on its own tab, and keeps the rest', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const panels = { decisions: document.createElement('div'), workspaces: document.createElement('div') };
    document.body.append(panels.decisions, panels.workspaces);
    const { container: overview } = render(
      <MachineView
        host={{ openIde: () => {}, startWorkspace: async () => ({}), stopWorkspace: async () => {}, selectTab: () => {}, showTabCounts: () => {}, showMachineManager: () => {}, showFallback: () => {} }}
        input={createMachineInputStore()}
        reads={idleReads()}
        clock={{ now: () => NOW, subscribe: () => () => {} }}
        expansion={createExpansionMemory(null)}
        panels={panels}
        conversationSetting={new ConversationSettingStore({ read: () => new Promise(() => {}), write: async (value) => value })}
      />,
    );
    const alerts = (element: HTMLElement) => within(element).queryAllByRole('alert').map((alert) => alert.textContent);
    expect(alerts(overview)).toEqual(['The Workspaces block could not be shown: the workspaces block broke']);
    expect(alerts(panels.decisions)).toEqual(['The Attention list could not be shown: the decisions broke']);
    expect(alerts(panels.workspaces)).toEqual(['The workspace tree could not be shown: the tree broke']);
    expect(within(overview).getByRole('heading', { name: 'Attention' })).toBeInTheDocument();
    expect(within(overview).getByRole('link', { name: 'Machine details' })).toBeInTheDocument();
    expect(within(panels.workspaces).getByRole('list', { name: 'States' })).toBeInTheDocument();
    panels.decisions.remove();
    panels.workspaces.remove();
  });
});
