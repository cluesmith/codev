import type { Tab } from '../hooks/useTabs.js';
import { deleteTab } from '../lib/api.js';

export const TAB_ICONS: Record<Tab['type'], string> = {
  work: '📋',
  architect: '🏛️',
  builder: '🔨',
  shell: '💻',
  file: '📄',
  activity: '⚡',
  files: '📁',
  analytics: '📊',
  team: '👥',
  decisions: '⚖️',
};

/** A tab's title: its label, and what its numbers count ("Attention: 2 waiting on you, 1 stuck, 1 responding"). */
function tabTitle({ label, count, stuck, responding }: Tab): string {
  const counts = [
    ...(count === undefined ? [] : [`${count} waiting on you`]),
    ...(stuck === undefined ? [] : [`${stuck} stuck`]),
    ...(responding === undefined ? [] : [`${responding} responding`]),
  ];
  return counts.length === 0 ? label : `${label}: ${counts.join(', ')}`;
}

interface TabBarProps {
  tabs: Tab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onRefresh: () => void;
}

export function TabBar({ tabs, activeTabId, onSelectTab, onRefresh }: TabBarProps) {
  const handleClose = async (e: React.MouseEvent, tab: Tab) => {
    e.stopPropagation();
    try {
      // Server expects the full prefixed ID (shell-<id>, builder-<id>, file-<id>)
      await deleteTab(tab.id);
      onRefresh();
    } catch (err) {
      console.error('Failed to close tab:', err);
    }
  };

  return (
    <div className="tab-bar" role="tablist" aria-label="Content tabs">
      {tabs.map(tab => (
        <button
          key={tab.id}
          role="tab"
          aria-selected={tab.id === activeTabId}
          className={`tab ${tab.id === activeTabId ? 'tab-active' : ''}`}
          onClick={() => onSelectTab(tab.id)}
          title={tabTitle(tab)}
        >
          <span className="tab-icon" aria-hidden="true">{TAB_ICONS[tab.type]}</span>
          <span className="tab-label">{tab.label}</span>
          {tab.count !== undefined && <span className="tab-count">{tab.count}</span>}
          {tab.stuck !== undefined && <span className="tab-stuck">{tab.stuck} stuck</span>}
          {tab.responding !== undefined && <span className="tab-responding">{tab.responding} responding</span>}
          {tab.closable && (
            <span
              className="tab-close"
              onClick={(e) => handleClose(e, tab)}
              role="button"
              aria-label={`Close ${tab.label}`}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleClose(e as unknown as React.MouseEvent, tab);
                }
              }}
            >
              &times;
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
