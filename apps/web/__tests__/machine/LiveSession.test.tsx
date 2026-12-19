/**
 * Issue #2492: `LiveSession`, a live session from its identity alone: the loading line until the terminal's
 * code has loaded, then the session (`AgentPane`) with the identity's terminal, its tab (the terminal's id
 * when it has none) and harness, through the workspace's routes, named by the identity's name.
 *
 * The loader is a stand-in whose loads the test answers; the pane records its props.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';

const loader = vi.hoisted(() => ({
  asked: [] as Array<{ resolve: (component: unknown) => void; reject: (err: unknown) => void }>,
  props: [] as Array<Record<string, unknown>>,
}));
vi.mock('../../src/machine/agentPaneLoader.js', () => ({
  loadedAgentPane: () => null,
  loadAgentPane: () => new Promise((resolve, reject) => { loader.asked.push({ resolve, reject }); }),
  reloadPage: () => {},
}));

import { LiveSession } from '../../src/machine/StuckSession.js';
import type { LiveSessionIdentity } from '../../src/machine/StuckSession.js';

function LoadedPane(props: Record<string, unknown>) {
  loader.props.push(props);
  return <div data-testid="agent-pane" />;
}

class NoResizeObserver {
  observe() {}
  disconnect() {}
}

const BASE = `./workspace/${encodeWorkspacePath('/Users/dev/alpha')}/`;

beforeEach(() => {
  loader.asked.length = 0;
  loader.props.length = 0;
  vi.stubGlobal('ResizeObserver', NoResizeObserver);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSession(session: LiveSessionIdentity) {
  const onGone = vi.fn();
  render(
    <LiveSession
      session={session}
      id="session-1"
      base={BASE}
      settingStore={new ConversationSettingStore({ read: async () => 'off', write: async (value) => value })}
      active
      onGone={onGone}
    />,
  );
  expect(screen.getByRole('status').textContent).toBe('Loading the terminal…');
  expect(loader.asked).toHaveLength(1);
  await act(async () => { loader.asked[0].resolve(LoadedPane); });
  return { onGone };
}

describe('Issue #2492: LiveSession', () => {
  it("renders the session of the identity's terminal, its tab and harness, named by its name", async () => {
    const { onGone } = await renderSession({ terminalId: 'term-7', tabId: 'builder-aspir-42', harness: 'codex', name: 'aspir-42' });
    expect(screen.getByTestId('agent-pane')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    const props = loader.props.at(-1)!;
    expect(props.terminalId).toBe('term-7');
    expect(props.tabId).toBe('builder-aspir-42');
    expect(props.harness).toBe('codex');
    expect(props.workspaceBase).toBe(BASE);
    expect(String(props.wsPath)).toContain('term-7');
    expect(props.autoFocus).toBe(true);
    expect(props.onPermanentClose).toBe(onGone);
    const section = screen.getByRole('region', { name: 'aspir-42' });
    expect(section.id).toBe('session-1');
  });

  it("uses the terminal's id as its tab when it has none, and passes an unknown harness as null", async () => {
    await renderSession({ terminalId: 'term-8', tabId: null, harness: null, name: 'main' });
    const props = loader.props.at(-1)!;
    expect(props.tabId).toBe('term-8');
    expect(props.harness).toBeNull();
  });
});
