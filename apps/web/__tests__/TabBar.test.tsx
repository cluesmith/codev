import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { TabBar, TAB_ICONS } from '../src/components/TabBar.js';
import type { Tab } from '../src/hooks/useTabs.js';

vi.mock('../src/lib/api.js', () => ({
  getWebKey: () => null,
  deleteTab: vi.fn(() => Promise.resolve()),
}));

afterEach(cleanup);

const mockTabs: Tab[] = [
  { id: 'work', type: 'work', label: 'Work', closable: false },
  { id: 'files', type: 'files', label: 'Files', closable: false },
  { id: 'shell-1', type: 'shell', label: 'Shell 1', closable: true, utilId: 'U1' },
];

describe('TabBar', () => {
  it('renders all tabs', () => {
    render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={() => {}} onRefresh={() => {}} />,
    );
    expect(screen.getByText('Work')).toBeTruthy();
    expect(screen.getByText('Files')).toBeTruthy();
    expect(screen.getByText('Shell 1')).toBeTruthy();
  });

  it('highlights active tab', () => {
    render(
      <TabBar tabs={mockTabs} activeTabId="files" onSelectTab={() => {}} onRefresh={() => {}} />,
    );
    const filesTab = screen.getByText('Files').closest('button');
    expect(filesTab?.getAttribute('aria-selected')).toBe('true');
  });

  it('calls onSelectTab when tab clicked', () => {
    const onSelect = vi.fn();
    render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={onSelect} onRefresh={() => {}} />,
    );
    fireEvent.click(screen.getByText('Files'));
    expect(onSelect).toHaveBeenCalledWith('files');
  });

  it('shows close button only for closable tabs', () => {
    render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={() => {}} onRefresh={() => {}} />,
    );
    const closeButtons = screen.getAllByRole('button', { name: /Close/ });
    expect(closeButtons.length).toBe(1);
  });
});

describe('TabBar counts (Spec 2209)', () => {
  it("shows a tab's count beside its label, and says what it counts in the title", () => {
    render(
      <TabBar
        tabs={[...mockTabs, { id: 'decisions', type: 'decisions', label: 'Attention', closable: false, count: 5 }]}
        activeTabId="work"
        onSelectTab={() => {}}
        onRefresh={() => {}}
      />,
    );
    const tab = screen.getByRole('tab', { name: /Attention/ });
    expect(tab.textContent).toContain('Attention5');
    expect(tab.querySelector('.tab-count')?.textContent).toBe('5');
    expect(tab.getAttribute('title')).toBe('Attention: 5 waiting on you');
  });

  it.each([
    ['beside the count', { count: 5, responding: 1 }, 'Attention51 responding', 'Attention: 5 waiting on you, 1 responding'],
    ['alone', { responding: 2 }, 'Attention2 responding', 'Attention: 2 responding'],
    ['after the stuck terminals (Spec 2294)', { count: 3, stuck: 2, responding: 1 }, 'Attention32 stuck1 responding', 'Attention: 3 waiting on you, 2 stuck, 1 responding'],
  ])('shows the requests being answered %s, in words (Issue #2295)', (_where, counts, text, title) => {
    render(
      <TabBar
        tabs={[{ id: 'decisions', type: 'decisions', label: 'Attention', closable: false, ...counts }]}
        activeTabId="decisions"
        onSelectTab={() => {}}
        onRefresh={() => {}}
      />,
    );
    const tab = screen.getByRole('tab', { name: /Attention/ });
    expect(tab.textContent).toContain(text);
    expect(tab.getAttribute('title')).toBe(title);
  });

  it('shows the stuck terminals alone, in their own word (Spec 2294)', () => {
    render(
      <TabBar
        tabs={[{ id: 'decisions', type: 'decisions', label: 'Attention', closable: false, stuck: 2 }]}
        activeTabId="decisions"
        onSelectTab={() => {}}
        onRefresh={() => {}}
      />,
    );
    const tab = screen.getByRole('tab', { name: /Attention/ });
    expect(tab.querySelector('.tab-stuck')?.textContent).toBe('2 stuck');
    expect(tab.querySelector('.tab-count')).toBeNull();
    expect(tab.getAttribute('title')).toBe('Attention: 2 stuck');
  });

  it('shows no number on a tab without a count', () => {
    render(
      <TabBar
        tabs={[{ id: 'decisions', type: 'decisions', label: 'Attention', closable: false }]}
        activeTabId="decisions"
        onSelectTab={() => {}}
        onRefresh={() => {}}
      />,
    );
    const tab = screen.getByRole('tab', { name: /Attention/ });
    expect(tab.querySelector('.tab-count')).toBeNull();
    expect(tab.getAttribute('title')).toBe('Attention');
  });
});

describe('TabBar icons', () => {
  it('renders icon for each tab type', () => {
    const allTypeTabs: Tab[] = [
      { id: 'w', type: 'work', label: 'Work', closable: false },
      { id: 'a', type: 'architect', label: 'Architect', closable: false },
      { id: 'b', type: 'builder', label: 'Builder', closable: true, projectId: 'p1' },
      { id: 's', type: 'shell', label: 'Shell', closable: true, utilId: 'u1' },
      { id: 'f', type: 'file', label: 'test.ts', closable: true, annotationId: 'a1' },
      { id: 'act', type: 'activity', label: 'Activity', closable: false },
      { id: 'fs', type: 'files', label: 'Files', closable: false },
      { id: 'an', type: 'analytics', label: 'Analytics', closable: false },
    ];

    const { container } = render(
      <TabBar tabs={allTypeTabs} activeTabId="w" onSelectTab={() => {}} onRefresh={() => {}} />,
    );

    const iconSpans = container.querySelectorAll('.tab-icon');
    expect(iconSpans.length).toBe(8);

    expect(iconSpans[0].textContent).toBe(TAB_ICONS.work);
    expect(iconSpans[1].textContent).toBe(TAB_ICONS.architect);
    expect(iconSpans[2].textContent).toBe(TAB_ICONS.builder);
    expect(iconSpans[3].textContent).toBe(TAB_ICONS.shell);
    expect(iconSpans[4].textContent).toBe(TAB_ICONS.file);
    expect(iconSpans[5].textContent).toBe(TAB_ICONS.activity);
    expect(iconSpans[6].textContent).toBe(TAB_ICONS.files);
    expect(iconSpans[7].textContent).toBe(TAB_ICONS.analytics);
  });

  it('icon spans have aria-hidden="true"', () => {
    const { container } = render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={() => {}} onRefresh={() => {}} />,
    );

    const iconSpans = container.querySelectorAll('.tab-icon');
    for (const icon of iconSpans) {
      expect(icon.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('icon appears before label in DOM order', () => {
    const { container } = render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={() => {}} onRefresh={() => {}} />,
    );

    const firstTab = container.querySelector('.tab');
    const children = firstTab!.children;
    expect(children[0].className).toBe('tab-icon');
    expect(children[1].className).toBe('tab-label');
  });

  it('TAB_ICONS covers all tab types', () => {
    const expectedTypes: Tab['type'][] = ['work', 'files', 'architect', 'builder', 'shell', 'file', 'activity', 'analytics'];
    for (const type of expectedTypes) {
      expect(TAB_ICONS[type]).toBeTruthy();
      expect(typeof TAB_ICONS[type]).toBe('string');
    }
  });

  it('TAB_ICONS uses emoji instead of static Unicode symbols', () => {
    // Regression: issue #507 - tab icons should be colorful emoji, not static monochrome symbols
    const staticSymbols = ['\u25C8', '\u25B6', '\u2692', '\u2261', '\u2630', '\u223F', '$'];
    for (const type of Object.keys(TAB_ICONS) as Tab['type'][]) {
      const icon = TAB_ICONS[type];
      for (const symbol of staticSymbols) {
        expect(icon).not.toBe(symbol);
      }
    }
  });

  it('close button works with icons present', async () => {
    const { deleteTab } = await import('../src/lib/api.js');
    const onRefresh = vi.fn();

    render(
      <TabBar tabs={mockTabs} activeTabId="work" onSelectTab={() => {}} onRefresh={onRefresh} />,
    );

    const closeButton = screen.getByRole('button', { name: /Close Shell 1/ });
    fireEvent.click(closeButton);

    await waitFor(() => {
      expect(deleteTab).toHaveBeenCalledWith('shell-1');
      expect(onRefresh).toHaveBeenCalled();
    });
  });
});
