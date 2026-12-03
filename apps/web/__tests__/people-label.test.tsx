/**
 * Issue #2060 (the owner's ruling, decision main-102): the dashboard's people view is labelled
 * People, so "team" means one thing on screen (on the Tower page a workspace's agents are a team).
 * Labels only: the tab's id and type stay `team`, as do the component, its hook and its route.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, renderHook, screen, cleanup } from '@testing-library/react';
import type { DashboardState } from '@cluesmith/codev-types';

const team = vi.hoisted(() => ({ value: { data: null as unknown, error: null as string | null, loading: false, refresh: () => {} } }));
vi.mock('../src/hooks/useTeam.js', () => ({ useTeam: () => team.value }));

import { useTabs } from '../src/hooks/useTabs.js';
import { TeamView } from '../src/components/TeamView.js';

afterEach(cleanup);

function makeState(overrides: Partial<DashboardState>): DashboardState {
  return { architect: null, architects: [], builders: [], utils: [], annotations: [], ...overrides };
}

describe('Issue #2060: the people view is labelled People', () => {
  it("the dashboard's tab reads People, its id and type still team", () => {
    const { result } = renderHook(() => useTabs(makeState({ teamEnabled: true })));
    expect(result.current.tabs.find((t) => t.type === 'team')).toEqual({ id: 'team', type: 'team', label: 'People', closable: false });
  });

  it('its heading reads People', () => {
    team.value = { data: { enabled: true, members: [], messages: [] }, error: null, loading: false, refresh: () => {} };
    render(<TeamView isActive />);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^People$/);
  });

  it('its loading line says people, not team', () => {
    team.value = { data: null, error: null, loading: true, refresh: () => {} };
    render(<TeamView isActive />);
    expect(screen.getByText('Loading people...')).toBeInTheDocument();
  });
});
