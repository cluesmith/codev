/**
 * Spec 2045 Phase 5 (R9, R10): each icon's target, locally and under Codev Cloud's `/t/<tower>/`
 * prefix, and for rows with no live terminal behind them. Issue #2344: every target is built on the
 * workspace's base, `dashboardBase` by default, under the page's base when it is given.
 */
import { describe, it, expect } from 'vitest';
import { decodeWorkspacePath, encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import {
  architectDashboardTarget,
  architectIdeTarget,
  builderDashboardTarget,
  builderIdeTarget,
  dashboardBase,
  decisionDashboardTarget,
  decisionIdeTarget,
  workspaceDashboardTarget,
  workspaceIdeTarget,
} from '../../src/machine/targets.js';

const WS = { path: '/Users/dev/codev', name: 'codev' };
const WINDOWS_WS = { path: 'C:\\Users\\dev\\shop api', name: 'shop api' };
const LOCAL = 'http://localhost:4100/';
const CLOUD = 'https://cloud.codevos.ai/t/my-tower/';
const IDE_UP = { available: true, reason: null };
const IDE_DOWN = { available: false, reason: 'The Codev IDE server is not running' };
const BASE = dashboardBase(WS.path);

/** Where an href leads from the Tower page at `page`. */
function resolve(href: string, page: string): URL {
  return new URL(href, page);
}

function workspaceOf(url: URL, prefix: string): string {
  const match = new RegExp(`^${prefix}workspace/([^/]+)/$`).exec(url.pathname);
  if (!match) throw new Error(`not a workspace dashboard URL: ${url.pathname}`);
  return decodeWorkspacePath(match[1]);
}

describe('dashboard targets', () => {
  it("open the workspace's dashboard, relative to the page, locally and under the prefix", () => {
    const target = workspaceDashboardTarget(WS, BASE);
    expect(target.label).toBe("Open codev's dashboard");
    expect(target.href.startsWith('./workspace/')).toBe(true);
    const local = resolve(target.href, LOCAL);
    expect(workspaceOf(local, '/')).toBe(WS.path);
    expect(local.search).toBe('');
    const cloud = resolve(target.href, CLOUD);
    expect(cloud.origin).toBe('https://cloud.codevos.ai');
    expect(workspaceOf(cloud, '/t/my-tower/')).toBe(WS.path);
  });

  it("keep a Windows path whole in the dashboard's address", () => {
    expect(workspaceOf(resolve(dashboardBase(WINDOWS_WS.path), LOCAL), '/')).toBe(WINDOWS_WS.path);
  });

  it("put the workspace's dashboard under the page's base when one is given (Issue #2344)", () => {
    expect(dashboardBase(WS.path)).toBe(`./workspace/${encodeWorkspacePath(WS.path)}/`);
    expect(dashboardBase(WS.path, './')).toBe(dashboardBase(WS.path));
    expect(dashboardBase(WS.path, '/t/my-tower/')).toBe(`/t/my-tower/workspace/${encodeWorkspacePath(WS.path)}/`);
  });

  it('build every target on the base they are given, whatever it is (Issue #2344)', () => {
    const base = 'https://elsewhere.example/w/7/';
    expect(workspaceDashboardTarget(WS, base).href).toBe(base);
    expect(architectDashboardTarget(WS, base, { name: 'main', tabId: 'architect', hasTerminal: true }).href).toBe(`${base}?tab=architect`);
    expect(builderDashboardTarget(WS, base, { id: 'a-1', tabId: 'builder-a-1', hasTerminal: true }).href).toBe(`${base}?tab=builder-a-1`);
    expect(builderDashboardTarget(WS, base, { id: 'a-1', tabId: null, hasTerminal: false }).href).toBe(base);
    expect(decisionDashboardTarget({ workspaceName: 'codev', itemId: 'main-96' }, base).href).toBe(`${base}?tab=decisions&item=main-96`);
    expect(decisionDashboardTarget({ workspaceName: 'codev', itemId: '' }, base).href).toBe(`${base}?tab=decisions`);
  });

  it("open an architect's terminal at its tab", () => {
    const main = architectDashboardTarget(WS, BASE, { name: 'main', tabId: 'architect', hasTerminal: true });
    expect(main.label).toBe("Open main's terminal in the dashboard");
    expect(resolve(main.href, CLOUD).searchParams.get('tab')).toBe('architect');
    const review = architectDashboardTarget(WS, BASE, { name: 'review', tabId: 'architect:review', hasTerminal: true });
    const url = resolve(review.href, CLOUD);
    expect(url.searchParams.get('tab')).toBe('architect:review');
    expect(workspaceOf(url, '/t/my-tower/')).toBe(WS.path);
  });

  it("open a builder's terminal at its tab", () => {
    const target = builderDashboardTarget(WS, BASE, { id: 'aspir-2045', tabId: 'builder-aspir-2045', hasTerminal: true });
    expect(target.label).toBe("Open aspir-2045's terminal in the dashboard");
    expect(resolve(target.href, LOCAL).searchParams.get('tab')).toBe('builder-aspir-2045');
  });

  it("open the workspace's dashboard, named so, for rows with no live terminal", () => {
    const plain = workspaceDashboardTarget(WS, BASE);
    expect(architectDashboardTarget(WS, BASE, { name: null, tabId: null, hasTerminal: false })).toEqual(plain);
    expect(architectDashboardTarget(WS, BASE, { name: 'ghost', tabId: null, hasTerminal: false })).toEqual(plain);
    expect(architectDashboardTarget(WS, BASE, { name: 'main', tabId: 'architect', hasTerminal: false })).toEqual(plain);
    expect(builderDashboardTarget(WS, BASE, { id: 'a-1', tabId: null, hasTerminal: false })).toEqual(plain);
    expect(builderDashboardTarget(WS, BASE, { id: 'a-1', tabId: 'builder-a-1', hasTerminal: false })).toEqual(plain);
  });

  it('open the Attention tab at the item for an Attention row', () => {
    const target = decisionDashboardTarget({ workspaceName: 'codev', itemId: 'main-96' }, BASE);
    expect(target.label).toBe("Open main-96 in codev's Attention tab");
    for (const [page, prefix] of [[LOCAL, '/'], [CLOUD, '/t/my-tower/']] as const) {
      const url = resolve(target.href, page);
      expect(workspaceOf(url, prefix)).toBe(WS.path);
      expect(url.searchParams.get('tab')).toBe('decisions');
      expect(url.searchParams.get('item')).toBe('main-96');
    }
  });

  it('open the Attention tab alone for an item with no id', () => {
    const target = decisionDashboardTarget({ workspaceName: 'codev', itemId: '' }, BASE);
    expect(target.label).toBe("Open codev's Attention tab");
    const url = resolve(target.href, LOCAL);
    expect(url.searchParams.get('tab')).toBe('decisions');
    expect(url.searchParams.has('item')).toBe(false);
  });

  it('carry an item id that needs escaping intact', () => {
    const url = resolve(decisionDashboardTarget({ workspaceName: 'codev', itemId: 'a&b=c #1' }, BASE).href, LOCAL);
    expect(url.searchParams.get('item')).toBe('a&b=c #1');
  });
});

describe('Codev IDE targets', () => {
  it('open the workspace for workspace, architect and Decisions rows', () => {
    const expected = { folder: WS.path, label: 'Open codev in the Codev IDE', disabledReason: null };
    expect(workspaceIdeTarget(WS, IDE_UP)).toEqual(expected);
    expect(architectIdeTarget(WS, IDE_UP)).toEqual(expected);
    expect(decisionIdeTarget({ workspacePath: WS.path, workspaceName: 'codev' }, IDE_UP)).toEqual(expected);
  });

  it("open the builder's worktree for a builder row", () => {
    expect(builderIdeTarget({ id: 'aspir-2045', worktreePath: '/Users/dev/codev/.builders/aspir-2045' }, IDE_UP)).toEqual({
      folder: '/Users/dev/codev/.builders/aspir-2045',
      label: "Open aspir-2045's worktree in the Codev IDE",
      disabledReason: null,
    });
  });

  it('are disabled with the reason when the IDE server is not available', () => {
    expect(workspaceIdeTarget(WS, IDE_DOWN).disabledReason).toBe('The Codev IDE server is not running');
    expect(builderIdeTarget({ id: 'a-1', worktreePath: '/w/a-1' }, IDE_DOWN).disabledReason).toBe('The Codev IDE server is not running');
    expect(workspaceIdeTarget(WS, { available: false, reason: null }).disabledReason).toBe('The Codev IDE is not available.');
  });
});
