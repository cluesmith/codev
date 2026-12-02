/**
 * Issue #2036: `WorkspaceScope` skips only events that provably belong to another workspace, and
 * resolves paths once per distinct spelling, never per event.
 */

import { describe, it, expect, vi } from 'vitest';
import { WorkspaceScope, eventWorkspace } from '../sse-workspace-scope.js';

function envelope(workspace?: unknown): string {
  return JSON.stringify({ type: 'overview-changed', title: 't', body: 'b', ...(workspace !== undefined ? { workspace } : {}) });
}

/** A resolver that knows a fixed set of paths and fails (null) for the rest. */
function resolver(known: Record<string, string>) {
  return vi.fn((p: string) => known[p] ?? null);
}

describe('eventWorkspace', () => {
  it('reads a non-empty string workspace, else null', () => {
    expect(eventWorkspace(envelope('/a'))).toBe('/a');
    expect(eventWorkspace(envelope())).toBeNull();
    expect(eventWorkspace(envelope(''))).toBeNull();
    expect(eventWorkspace(envelope(42))).toBeNull();
    expect(eventWorkspace('not json')).toBeNull();
    expect(eventWorkspace(undefined)).toBeNull();
  });
});

describe('WorkspaceScope', () => {
  it('skips an event for a different, resolvable workspace', () => {
    const scope = new WorkspaceScope(() => '/own', resolver({ '/own': 'own', '/other': 'other' }));
    expect(scope.isForOtherWorkspace(envelope('/other'))).toBe(true);
  });

  it('keeps an event for another spelling of its own workspace', () => {
    const scope = new WorkspaceScope(() => '/own', resolver({ '/own': 'own', '/link-to-own': 'own' }));
    expect(scope.isForOtherWorkspace(envelope('/link-to-own'))).toBe(false);
  });

  it('fails open in every doubtful case', () => {
    const known = { '/own': 'own', '/other': 'other' };
    const cases: Array<[string, () => string | null, string | undefined]> = [
      ['unparseable envelope', () => '/own', 'not json'],
      ['no envelope', () => '/own', undefined],
      ['no workspace named', () => '/own', envelope()],
      ['window without a workspace', () => null, envelope('/other')],
      ['envelope path does not resolve', () => '/own', envelope('/remote-only')],
      ['window path does not resolve', () => '/gone', envelope('/other')],
    ];
    for (const [label, own, data] of cases) {
      const scope = new WorkspaceScope(own, resolver(known));
      expect(scope.isForOtherWorkspace(data), label).toBe(false);
    }
  });

  it('resolves once per distinct spelling and once per own-path change, not per event', () => {
    let own = '/own';
    const resolve = resolver({ '/own': 'own', '/own2': 'own2', '/other': 'other' });
    const scope = new WorkspaceScope(() => own, resolve);
    for (let i = 0; i < 50; i++) { scope.isForOtherWorkspace(envelope('/other')); }
    expect(resolve).toHaveBeenCalledTimes(2);
    own = '/own2';
    for (let i = 0; i < 50; i++) { scope.isForOtherWorkspace(envelope('/other')); }
    expect(resolve).toHaveBeenCalledTimes(3);
  });
});
