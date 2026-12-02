/**
 * Issue #2036: concurrent misses for one builder share a single diff computation (four git
 * spawns), as PR loads already did.
 */

import { describe, it, expect, vi } from 'vitest';

const getBuilderChanges = vi.hoisted(() => vi.fn());

vi.mock('vscode', () => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (l: (e: T) => void) => { this.listeners.push(l); return { dispose() {} }; };
    fire = (e: T) => { this.listeners.forEach(l => l(e)); };
    dispose = () => {};
  }
  return { EventEmitter: FakeEventEmitter };
});
vi.mock('../commands/view-diff.js', () => ({
  getBuilderChanges,
  getPullRequestChanges: vi.fn(),
  planResources: (changes: unknown[]) => changes.map(() => ({})),
}));
vi.mock('../views/builder-file-tree-item.js', () => ({ builderFileResourceUri: (w: string, p: string) => ({ toString: () => `${w}/${p}` }) }));
vi.mock('../views/pull-request-file-tree-item.js', () => ({ pullRequestFileResourceUri: () => ({ toString: () => '' }) }));
vi.mock('../pr-refs.js', () => ({ ensurePullRequestHead: vi.fn(), isFullCommitSha: () => true }));

const { BuilderDiffCache } = await import('../views/builder-diff-cache.js');

describe('BuilderDiffCache.getDiff in-flight dedupe', () => {
  it('two concurrent misses for one builder share one computation', async () => {
    let release!: (v: unknown) => void;
    getBuilderChanges.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const cache = new BuilderDiffCache();
    const a = cache.getDiff('b1', '/wt');
    const b = cache.getDiff('b1', '/wt');
    release({ baseRef: 'abc', changes: [{ status: 'M', oldPath: null, path: 'f.ts' }], binaryPaths: new Set() });
    const [ra, rb] = await Promise.all([a, b]);
    expect(getBuilderChanges).toHaveBeenCalledTimes(1);
    expect(ra).toBe(rb);
    expect(ra.files).toHaveLength(1);
  });

  it('different builders compute separately, and a later miss after invalidate computes again', async () => {
    getBuilderChanges.mockReset();
    getBuilderChanges.mockResolvedValue({ baseRef: 'abc', changes: [], binaryPaths: new Set() });
    const cache = new BuilderDiffCache();
    await Promise.all([cache.getDiff('b1', '/wt1'), cache.getDiff('b2', '/wt2')]);
    expect(getBuilderChanges).toHaveBeenCalledTimes(2);
    cache.invalidate('b1');
    await cache.getDiff('b1', '/wt1');
    expect(getBuilderChanges).toHaveBeenCalledTimes(3);
  });
});

describe('BuilderDiffCache decorations', () => {
  it('a recompute that finds the same file list fires no decoration change; a changed status does', async () => {
    getBuilderChanges.mockReset();
    getBuilderChanges.mockResolvedValue({ baseRef: 'abc', changes: [{ status: 'M', oldPath: null, path: 'f.ts' }], binaryPaths: new Set() });
    const cache = new BuilderDiffCache(0);          // TTL 0: every call recomputes, as each refresh tick does
    const fired: unknown[][] = [];
    cache.onDidChangeDecorations(uris => fired.push(uris));
    await cache.getDiff('b1', '/wt');
    expect(fired).toHaveLength(1);                  // first time: the file gains its decoration
    await cache.getDiff('b1', '/wt');
    expect(fired).toHaveLength(1);                  // same list: nothing to repaint
    getBuilderChanges.mockResolvedValue({ baseRef: 'abc', changes: [{ status: 'A', oldPath: null, path: 'f.ts' }], binaryPaths: new Set() });
    await cache.getDiff('b1', '/wt');
    expect(fired).toHaveLength(2);
  });
});

