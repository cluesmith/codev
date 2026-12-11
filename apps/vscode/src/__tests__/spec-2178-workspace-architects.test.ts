/**
 * Spec 2178 (R7): the Workspace view's Architects list shows each architect's profile name, and the
 * profile with its harness in its tooltip, from the launch fields Tower serves with its terminal.
 * An older Tower's entries, and the fallback `main` row, show nothing new.
 */

import { describe, it, expect, vi } from 'vitest';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void) => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener); } };
    };
    fire = (e: T) => { this.listeners.forEach(l => l(e)); };
    dispose = () => {};
  }
  class TreeItem {
    id?: string;
    tooltip?: string;
    description?: string;
    contextValue?: string;
    iconPath?: unknown;
    command?: unknown;
    constructor(public label: string, public collapsibleState?: number) {}
  }
  class ThemeIcon { constructor(public id: string, public color?: unknown) {} }
  class ThemeColor { constructor(public id: string) {} }
  return {
    EventEmitter: FakeEventEmitter,
    TreeItem,
    ThemeIcon,
    ThemeColor,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    Uri: { parse: (s: string) => ({ toString: () => s }) },
    workspace: { getConfiguration: () => ({ get: (_key: string, def: unknown) => def }) },
  };
});

const { WorkspaceProvider } = await import('../views/workspace.js');

const noEvent = () => ({ dispose() {} });

type Terminal = TowerWorkspaceStatus['terminals'][number];

function architectTerminal(name: string, extra: Partial<Terminal> = {}): Terminal {
  const id = name === 'main' ? 'architect' : `architect:${name}`;
  return { type: 'architect', id, label: name, url: '', active: true, architectName: name, ...extra };
}

/** The Architects section's rows for a workspace whose status serves `terminals` (null: no answer). */
async function architectRows(terminals: Terminal[] | null) {
  const status = terminals === null ? null : { path: '/work/codev', name: 'codev', active: true, terminals };
  const connectionManager = {
    getState: () => 'connected',
    getWorkspacePath: () => '/work/codev',
    getWindowRoot: () => '/work/codev',
    getBuilderWorktree: () => null,
    getClient: () => ({ getWorkspaceStatus: async () => status }),
    onStateChange: noEvent,
    onSSEEvent: noEvent,
  };
  const terminalManager = { listDevTerminals: () => [], onDidChangeDevTerminals: noEvent };
  const view = new WorkspaceProvider(connectionManager as never, terminalManager as never);
  return view.getChildren({ id: 'workspace-architects-root' } as never);
}

describe('Workspace view Architects: the profile on every row (Spec 2178 R7)', () => {
  it('shows each architect\'s profile name when it is out of the ordinary (#2226), and both values in its tooltip', async () => {
    const rows = await architectRows([
      architectTerminal('main', { profile: 'default', harness: 'claude', launchUnreadable: null }),
      architectTerminal('review', { profile: 'agy', harness: 'agy', launchUnreadable: null }),
      architectTerminal('old', { profile: null, harness: null, launchUnreadable: null }),
    ]);
    expect(rows.map(r => [r.label, r.description, r.tooltip])).toEqual([
      ['MAIN', undefined, 'Open the main architect terminal\nProfile: default · claude'],
      ['REVIEW', 'agy', 'Open the review architect terminal\nProfile: agy · agy'],
      ['OLD', undefined, 'Open the old architect terminal\nProfile: unrecorded'],
    ]);
  });

  it('says a record that could not be read is unreadable', async () => {
    const [row] = await architectRows([
      architectTerminal('main', { profile: null, harness: null, launchUnreadable: 'the architect rows could not be read: locked' }),
    ]);
    expect(row.description).toBe('unreadable');
    expect(row.tooltip).toBe('Open the main architect terminal\nProfile: launch record unreadable: the architect rows could not be read: locked');
  });

  it('shows nothing new for an older Tower, or for the fallback row', async () => {
    const [older] = await architectRows([architectTerminal('main')]);
    expect(older.description).toBeUndefined();
    expect(older.tooltip).toBe('Open the main architect terminal');
    const [fallback] = await architectRows(null);
    expect(fallback.label).toBe('MAIN');
    expect(fallback.description).toBeUndefined();
  });
});
