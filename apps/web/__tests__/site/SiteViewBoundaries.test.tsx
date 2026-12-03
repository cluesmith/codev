/**
 * Spec 2045 Phase 6: a section of the Site view that cannot be drawn says so in a line, and the
 * others stay. The machine line's case is driven with a bad reading in `SiteView.test.tsx`; here the
 * Decisions list and the Workspaces tree are made to throw.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('../../src/site/DecisionsPanel.js', () => ({
  DecisionsPanel: () => { throw new Error('the decisions broke'); },
}));
vi.mock('../../src/site/SiteTreeView.js', () => ({
  SiteTreeSection: () => { throw new Error('the tree broke'); },
}));

import { SiteView } from '../../src/site/SiteView.js';
import { createSiteInputStore } from '../../src/site/siteInput.js';
import type { SiteReads, SiteReadsState } from '../../src/site/siteReads.js';
import { createExpansionMemory } from '../../src/site/siteExpansion.js';
import { NOW } from './fixtures.js';

afterEach(cleanup);

function idleReads(): SiteReads {
  const state: SiteReadsState = {
    agents: { data: null, readAt: null, failure: null },
    decisions: { data: null, readAt: null, failure: null },
    unreachable: null,
  };
  return {
    getState: () => state,
    subscribe: () => () => {},
    start: () => {},
    stop: () => {},
    nudge: () => {},
    setSiteShown: () => {},
    decisionsChanged: () => {},
  };
}

describe('Spec 2045 Phase 6: the Site view\'s section boundaries', () => {
  it('says which section could not be shown, and keeps the machine line and the footer', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <SiteView
        host={{ openIde: () => {}, startWorkspace: async () => {}, selectTab: () => {}, showFallback: () => {} }}
        input={createSiteInputStore()}
        reads={idleReads()}
        clock={{ now: () => NOW, subscribe: () => () => {} }}
        expansion={createExpansionMemory(null)}
      />,
    );
    expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      'The Decisions list could not be shown: the decisions broke',
      'The workspace tree could not be shown: the tree broke',
    ]);
    expect(screen.getByRole('button', { name: 'Machine details' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'States' })).toBeInTheDocument();
  });
});
