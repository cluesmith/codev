/**
 * Spec 2045 Phase 4 (R10), end to end in the dashboard: `?tab=decisions&item=<id>` opens the
 * Decisions tab and, once the tab's first document has arrived, scrolls that item's card into view
 * and focuses it. The real App, useTabs, Decisions wrapper, shared view and host run; only the
 * page's other views and `fetch` are faked.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import type { DashboardState, DecisionItem, DecisionsDocument } from '@cluesmith/codev-types';

const storageMap = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => storageMap.set(key, value),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear(),
    get length() { return storageMap.size; },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
  },
  writable: true,
});

const mockUseBuilderStatus = vi.fn();
vi.mock('../src/hooks/useBuilderStatus.js', () => ({
  useBuilderStatus: () => mockUseBuilderStatus(),
}));
vi.mock('../src/hooks/useMediaQuery.js', () => ({
  useMediaQuery: () => false,
}));
vi.mock('../src/components/Terminal.js', () => ({
  Terminal: ({ wsPath }: { wsPath: string }) => <div data-testid={`terminal-${wsPath}`} />,
}));
vi.mock('../src/components/WorkView.js', () => ({
  WorkView: () => <div data-testid="work-view" />,
}));
vi.mock('../src/components/AnalyticsView.js', () => ({
  AnalyticsView: () => <div data-testid="analytics-view" />,
}));
vi.mock('../src/components/FileViewer.js', () => ({
  FileViewer: () => <div data-testid="file-viewer" />,
}));
vi.mock('../src/components/SplitPane.js', () => ({
  SplitPane: ({ left, right }: { left: React.ReactNode; right: React.ReactNode }) => (
    <div><div>{left}</div><div>{right}</div></div>
  ),
}));

import { App } from '../src/components/App.js';

function makeItem(id: string, question: string): DecisionItem {
  return {
    id,
    stamp: null,
    question,
    bodyMarkdown: '',
    options: [],
    currentRuling: '',
    qa: [],
    fingerprint: `fp-${id}`,
    problems: [],
    writable: true,
  };
}

const DOC: DecisionsDocument = {
  path: 'codev/state/pending-decisions.md',
  version: 'v1',
  items: [makeItem('main-2', 'Raise the timeout?'), makeItem('main-3', 'Merge PR 51?')],
  ruledMarkdown: '',
  problems: [],
};

const STATE: DashboardState = {
  architect: null,
  architects: [{ name: 'main', port: 0, pid: 1, terminalId: 'term-main', persistent: false }],
  builders: [],
  utils: [],
  annotations: [],
  decisionsEnabled: true,
};

const BASE = '/workspace/Vd29ya3NwYWNl/';

/** What the decisions route answers, in order; the last answer repeats. */
let decisionsReplies: Array<() => Response>;
let scrolled: Element[];

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  scrolled = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value(this: Element) { scrolled.push(this); },
  });
  decisionsReplies = [() => json(200, { ok: true, document: DOC })];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url) => {
    if (String(url).endsWith('api/decisions')) {
      const reply = decisionsReplies.length > 1 ? decisionsReplies.shift()! : decisionsReplies[0];
      return reply();
    }
    // Every other read the page makes (the overview) is not under test.
    return json(404, { error: 'not in this test' });
  }));
  mockUseBuilderStatus.mockReturnValue({ state: STATE, refresh: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  storageMap.clear();
  mockUseBuilderStatus.mockReset();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  window.history.replaceState({}, '', BASE);
});

describe('App — the Decisions item deep link (R10)', () => {
  it('opens the Decisions tab and focuses the named card once it is loaded', async () => {
    window.history.replaceState({}, '', `${BASE}?tab=decisions&item=main-3`);
    render(<App />);

    expect(screen.getByRole('tab', { name: /Decisions/ })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.search).toBe('');
    const target = await screen.findByRole('article', { name: 'Merge PR 51?' });
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(scrolled).toEqual([target]);
  });

  it('opens the tab alone for an id the file does not hold', async () => {
    window.history.replaceState({}, '', `${BASE}?tab=decisions&item=main-9`);
    render(<App />);

    await screen.findByRole('article', { name: 'Merge PR 51?' });
    expect(screen.getByRole('tab', { name: /Decisions/ })).toHaveAttribute('aria-selected', 'true');
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the target through a failed first read and focuses the card on the next', async () => {
    decisionsReplies = [
      () => json(500, { error: 'boom' }),
      () => json(200, { ok: true, document: DOC }),
    ];
    window.history.replaceState({}, '', `${BASE}?tab=decisions&item=main-3`);
    render(<App />);

    await screen.findByRole('alert');
    expect(scrolled).toEqual([]);

    // The view's next poll (2 s) reads the file.
    const target = await screen.findByRole('article', { name: 'Merge PR 51?' }, { timeout: 10_000 });
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(scrolled).toEqual([target]);
  }, 15_000);
});
