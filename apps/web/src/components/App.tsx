import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react';
import { formatCopyNotice, type StuckTerminal, type WorkspaceCopyOf } from '@cluesmith/codev-types';
import { launchTag } from '@cluesmith/codev-sdk/builder-helpers';
import { LaunchIcon } from '@cluesmith/codev-workspace-views';
import { useBuilderStatus } from '../hooks/useBuilderStatus.js';
import { useTabs, type Tab } from '../hooks/useTabs.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { useOverview } from '../hooks/useOverview.js';
import { useBuildReload } from '../hooks/useBuildReload.js';
import { usePersonActs } from '../hooks/usePersonActs.js';
import { MOBILE_BREAKPOINT } from '../lib/constants.js';
import { getTerminalWsPath, createFileTab, fetchInbox, fetchWaitingForPeer, removeArchitect as removeArchitectApi } from '../lib/api.js';
import { readActiveArchitect, writeActiveArchitect } from '../lib/architectPersistence.js';
import { focusShownTerminal } from '../lib/focusTerminal.js';
import { SplitPane } from './SplitPane.js';
import { TabBar } from './TabBar.js';
import { ArchitectTabStrip } from './ArchitectTabStrip.js';
import { Terminal } from './Terminal.js';
import { WorkView } from './WorkView.js';
import { HeldCountBadge } from './HeldCountBadge.js';
import { MobileLayout } from './MobileLayout.js';
import { FileViewer } from './FileViewer.js';
import { AnalyticsView } from './AnalyticsView.js';
import { TeamView } from './TeamView.js';
import { DecisionsView } from './DecisionsView.js';
import { AgentPane } from './AgentPane.js';
import { useConversationSetting } from '../conversation/useConversationSetting.js';
import type { PaneId } from '../conversation/streams.js';
import type { TabMode } from '../conversation/storage.js';


/** Spec 443: Build the overview title string with optional hostname. */
export function buildOverviewTitle(hostname?: string, workspaceName?: string): string {
  const h = hostname?.trim();
  const w = workspaceName?.trim();
  if (h && w && h.toLowerCase() !== w.toLowerCase()) {
    return `${w} on ${h} overview`;
  }
  if (w) {
    return `${w} overview`;
  }
  return 'overview';
}

/**
 * Spec 2104 (C1): the copy label, naming the original's Tower and the export time, shown while
 * the workspace is a copy not yet cut over; nothing otherwise.
 */
export function CopyLabel({ copyOf, className }: { copyOf: WorkspaceCopyOf | null | undefined; className: string }) {
  if (!copyOf) return null;
  const notice = formatCopyNotice(copyOf);
  return (
    <span className={className} data-testid="copy-label" title={`This workspace is a ${notice}. Run afx workspace cutover on this machine to make it the live one.`}>
      {notice}
    </span>
  );
}

export function App() {
  const { state, refresh } = useBuilderStatus();
  // Spec 1313 Phase 8: workspace held-mail count for the header indicator. useOverview
  // is a self-contained SSE hook (shared EventSource) that refetches on overview-changed,
  // so heldCount / mailboxEscalated stay live without extra wiring. Spec 1967 adds the two
  // counts of mail from and for other Towers, from the same overview, and Spec 2209 the Decisions
  // tab's number.
  const { data: overview } = useOverview();
  const { tabs, activeTab, activeTabId, selectTab, decisionsFocusItem, consumeDecisionsFocusItem, tabMissing } = useTabs(state, overview?.attention, overview?.stuck);
  // Spec 2136 (R2.3, R2.7): the conversation view's setting, read once per page load and kept current.
  const conversationSetting = useConversationSetting();
  const isMobile = useMediaQuery(`(max-width: ${MOBILE_BREAKPOINT}px)`);
  const [collapsedPane, setCollapsedPane] = useState<'left' | 'right' | null>(null);
  // Spec 761: desktop left-pane architect selection is independent of the
  // global activeTabId so the right pane keeps its own content while the
  // user flips between architect terminals on the left. Persisted by name
  // across reloads via localStorage.
  const [activeArchitectName, setActiveArchitectName] = useState<string | null>(
    () => readActiveArchitect(),
  );
  // Issue #2409: the left pane stays on the architect it shows. The one picked on an earlier visit, not
  // there when the page first lists its architects, does not take it when it appears later. One that goes away while shown
  // (its workspace stopped, say) is shown again when it comes back, unless the person pressed or typed
  // somewhere in the meantime: then the architect standing in for it is theirs.
  const architectNames = tabs.flatMap(t => (t.type === 'architect' && t.architectName ? [t.architectName] : []));
  const [architectsSeen, setArchitectsSeen] = useState(false);
  if (!architectsSeen && architectNames.length > 0) {
    setArchitectsSeen(true);
    if (!architectNames.includes(activeArchitectName ?? '')) setActiveArchitectName(architectNames[0]);
  }
  usePersonActs(() => {
    if (architectsSeen && !architectNames.includes(activeArchitectName ?? '')) setActiveArchitectName(architectNames[0] ?? null);
  });

  // Spec 786 Phase 4: confirmation-modal state for the remove-architect flow.
  // ArchitectTabStrip's close button fires `onRequestRemove(name)`; App.tsx
  // opens this modal with the target name. Confirm → call removeArchitect RPC.
  // Cancel → close modal without action.
  const [pendingRemoveArchitect, setPendingRemoveArchitect] = useState<string | null>(null);
  const [removingArchitect, setRemovingArchitect] = useState(false);
  const [removeArchitectError, setRemoveArchitectError] = useState<string | null>(null);

  // Spec 761: when activeTabId (driven by useTabs) lands on an architect —
  // via deep link (?tab=architect:<name>), the fallback when the active tab
  // goes away, or a press on a phone — sync that into the independent
  // left-pane state so the left pane reflects the selection. (Strip clicks
  // set activeArchitectName directly without touching activeTabId.)
  useEffect(() => {
    if (activeTab?.type === 'architect' && activeTab.architectName) {
      setActiveArchitectName(activeTab.architectName);
    }
  }, [activeTab?.id, activeTab?.type, activeTab?.architectName]);

  // Issue #2349: on a desktop an architect is shown in the left pane, so when one becomes the active tab
  // (started again, newly added, linked to, or after the active tab closed) the right pane stays on the
  // tab it had, or on Work once that tab is gone. On a phone there is one pane, and the architect shows in it.
  const [lastContentTabId, setLastContentTabId] = useState('work');
  if (activeTab && activeTab.type !== 'architect' && activeTab.id !== lastContentTabId) setLastContentTabId(activeTab.id);
  const contentTab = !isMobile && activeTab?.type === 'architect'
    ? tabs.find(t => t.id === lastContentTabId) ?? tabs[0]
    : activeTab;

  // Spec 2294: a stuck terminal's Open on the Attention tab shows that agent's tab. On a wide screen an
  // architect's tab is its own pane, beside this one, which keeps showing Attention: the cursor goes to its
  // terminal, as it may have been on screen all along. A tab this page has not heard of yet is read for
  // and opened when it arrives (Issue #2409): that one tab, forgotten if the person goes elsewhere first.
  // The handler is one function for the life of the page, as the Decisions view needs of its host.
  const [awaitedTabId, setAwaitedTabId] = useState<string | null>(null);
  const openSessionRef = useRef<(tabId: string | null) => void>(() => {});
  openSessionRef.current = (tabId) => {
    const tab = tabs.find(t => t.id === tabId);
    setAwaitedTabId(tab ? null : tabId);
    if (!tab) {
      void refresh();
    } else if (tab.type === 'architect' && tab.architectName && !isMobile) {
      setActiveArchitectName(tab.architectName);
      writeActiveArchitect(tab.architectName);
      setCollapsedPane(pane => (pane === 'left' ? null : pane));
      requestAnimationFrame(() => focusShownTerminal(document.querySelector('.split-left')));
    } else {
      selectTab(tab.id);
    }
  };
  const openSession = useCallback((terminal: StuckTerminal) => openSessionRef.current(terminal.tabId), []);
  const tabIds = tabs.map(t => t.id).join(',');
  useEffect(() => {
    if (awaitedTabId !== null && tabs.some(t => t.id === awaitedTabId)) openSessionRef.current(awaitedTabId);
  }, [tabIds, awaitedTabId]);
  useEffect(() => setAwaitedTabId(null), [activeTabId, activeArchitectName]);

  // Bugfix #205: Track which terminal tabs have been visited at least once.
  // Terminals are only mounted on first visit, then kept alive (hidden via CSS)
  // to avoid WebSocket reconnection and ring-buffer replay on tab switches.
  const [activatedTerminals, setActivatedTerminals] = useState<Set<string>>(new Set());

  // Spec 0092: Store pending initial line numbers for file tabs (not persisted server-side)
  const pendingFileLinesRef = useRef<Map<string, number>>(new Map());

  // Spec 0092 + 0101: Handle file path clicks from terminal output
  const handleFileOpen = useCallback(async (path: string, line?: number, _column?: number, terminalId?: string) => {
    try {
      const result = await createFileTab(path, line, terminalId);
      // Store the line number for when FileViewer renders
      if (line && line > 0) {
        pendingFileLinesRef.current.set(result.id, line);
      }
      refresh();
      // useTabs will auto-select the new tab
    } catch (err) {
      console.error('Failed to open file:', err);
    }
  }, [refresh]);

  // Spec 443: Build display title with hostname prefix
  const overviewTitle = buildOverviewTitle(state?.hostname, state?.workspaceName);

  // Set document title with hostname + workspace name (no emoji - favicon provides the icon)
  useEffect(() => {
    document.title = overviewTitle;
  }, [overviewTitle]);

  // Check for fullscreen mode from URL — read synchronously to avoid a
  // layout switch (desktop → fullscreen) that unmounts/remounts Terminal
  // components, killing in-flight WebSocket handshakes.
  const [isFullscreen] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get('fullscreen') === '1';
  });
  // Issue #2354: `view=conversation`, with `fullscreen=1` only, opens its agent tab on the conversation
  // where that view is offered; any other value, or none, leaves the tab on the view remembered.
  const [fullscreenOpensOn] = useState<TabMode | undefined>(() => {
    const urlParams = new URLSearchParams(window.location.search);
    return isFullscreen && urlParams.get('view') === 'conversation' ? 'conversation' : undefined;
  });
  // Issue #2375: a reload for a new build comes back to the tab shown; a fullscreen page's address names it.
  useBuildReload(isFullscreen ? null : contentTab?.id ?? null);

  // Bugfix #205: Mark terminal tabs as activated when first selected
  useEffect(() => {
    if (!activeTab) return;
    const isTerminal = activeTab.type === 'architect' || activeTab.type === 'builder' || activeTab.type === 'shell';
    if (isTerminal) {
      setActivatedTerminals(prev => {
        if (prev.has(activeTab.id)) return prev;
        const next = new Set(prev);
        next.add(activeTab.id);
        return next;
      });
    }
  }, [activeTab?.id, activeTab?.type]);

  const renderAnnotation = (tab: { annotationId?: string; initialLine?: number }) => {
    if (!tab.annotationId || !state) return <div className="no-terminal">No file viewer</div>;
    const ann = state.annotations.find(a => a.id === tab.annotationId);
    if (!ann) return <div className="no-terminal">Annotation not found</div>;
    // Spec 0092: Check for pending line number from terminal file link click
    const pendingLine = pendingFileLinesRef.current.get(tab.annotationId);
    if (pendingLine !== undefined) {
      // Clear after reading (one-time deep link)
      pendingFileLinesRef.current.delete(tab.annotationId);
    }
    return <FileViewer tabId={tab.annotationId} initialLine={pendingLine ?? tab.initialLine} />;
  };

  // Spec 2136: an architect's or builder's tab renders through AgentPane (its terminal, and the
  // conversation view for a Claude Code agent); any other tab is a bare Terminal.
  const renderAgentOrTerminal = useCallback((
    tab: Tab,
    wsPath: string,
    pane: PaneId,
    active: boolean,
    toolbarExtra?: ReactNode,
    opensOn?: TabMode,
  ) => {
    if ((tab.type === 'architect' || tab.type === 'builder') && tab.terminalId) {
      return (
        <AgentPane
          tabId={tab.id}
          terminalId={tab.terminalId}
          harness={tab.harness}
          pane={pane}
          active={active}
          setting={conversationSetting}
          wsPath={wsPath}
          onFileOpen={handleFileOpen}
          persistent={tab.persistent}
          toolbarExtra={toolbarExtra}
          onPermanentClose={refresh}
          opensOn={opensOn}
        />
      );
    }
    return (
      <Terminal
        wsPath={wsPath}
        onFileOpen={handleFileOpen}
        persistent={tab.persistent}
        toolbarExtra={toolbarExtra}
        onPermanentClose={refresh}
      />
    );
  }, [conversationSetting, handleFileOpen, refresh]);

  // Bugfix #205: Render persistent terminal tabs (kept mounted, shown/hidden via CSS).
  //
  // Spec 761: this is the extracted helper that drives both panes. The left
  // pane uses it for architect tabs when N > 1, the right pane uses it for
  // builder+shell tabs as today. The caller passes the `activeId` so the
  // left pane (architect strip) can drive visibility independently of the
  // global `activeTabId`. `toolbarExtra` is threaded onto the active terminal
  // only — passing it to all would render multiple copies of the collapse
  // buttons.
  //
  // Spec 2136: `pane` is the pane its agents stream in, and `paneShown` whether that pane is on
  // screen (not collapsed).
  const renderPersistentTerminals = useCallback((
    tabsToRender: Tab[],
    activeId: string | null,
    pane: PaneId,
    paneShown: boolean,
    toolbarExtra?: ReactNode,
  ) => {
    return tabsToRender.map(tab => {
      const wsPath = getTerminalWsPath(tab);
      const isActive = activeId === tab.id;
      return (
        <div
          key={tab.id}
          className="terminal-tab-pane"
          data-tab-id={tab.id}
          style={{ display: isActive ? undefined : 'none' }}
        >
          {wsPath
            ? renderAgentOrTerminal(tab, wsPath, pane, isActive && paneShown, isActive ? toolbarExtra : undefined)
            : <div className="no-terminal">No terminal session</div>
          }
        </div>
      );
    });
  }, [renderAgentOrTerminal]);

  const renderPersistentContent = (terminalTypes: string[], pane: PaneId, paneShown: boolean) => {
    const persistentTabs = tabs.filter(t =>
      terminalTypes.includes(t.type) && activatedTerminals.has(t.id)
    );

    return (
      <>
        {renderPersistentTerminals(persistentTabs, contentTab?.id ?? null, pane, paneShown)}
        <div style={{ display: contentTab?.type === 'work' ? undefined : 'none', height: '100%' }}>
          <WorkView state={state} onRefresh={refresh} onSelectTab={selectTab} />
        </div>
        <div style={{ display: contentTab?.type === 'analytics' ? undefined : 'none', height: '100%' }}>
          <AnalyticsView isActive={contentTab?.type === 'analytics'} />
        </div>
        {state?.teamEnabled && (
          <div style={{ display: contentTab?.type === 'team' ? undefined : 'none', height: '100%' }}>
            <TeamView isActive={contentTab?.type === 'team'} />
          </div>
        )}
        {/* Spec 1819: mounted for as long as the tab exists, so drafts survive tab switches. */}
        {tabs.some(t => t.type === 'decisions') && (
          // Issue #2443: the Attention surface's root, which carries its colours and type.
          <div className="codev-attention" style={{ display: contentTab?.type === 'decisions' ? undefined : 'none', height: '100%' }}>
            <DecisionsView
              isActive={contentTab?.type === 'decisions'}
              workspaceName={state?.workspaceName}
              focusItem={decisionsFocusItem}
              onFocusItemConsumed={consumeDecisionsFocusItem}
              onOpenSession={openSession}
            />
          </div>
        )}
        {contentTab?.type === 'file' && renderAnnotation(contentTab)}
      </>
    );
  };

  // Fullscreen mode: show only the active terminal, no chrome.
  // Render nothing until the correct tab is selected to avoid a brief
  // desktop-layout render that mounts a Terminal (creating a WebSocket)
  // only to unmount it one frame later when activeTabId switches,
  // killing the WebSocket before its handshake completes.
  // Issue #2354: an agent's tab is drawn through AgentPane, as in the other layouts, in the page's one
  // pane (as on a phone); a shell stays a bare Terminal. Keyed by tab, so another tab starts afresh.
  if (isFullscreen) {
    if (activeTab && (activeTab.type === 'architect' || activeTab.type === 'builder' || activeTab.type === 'shell')) {
      const wsPath = getTerminalWsPath(activeTab);
      return (
        <div className="fullscreen-terminal" key={activeTab.id}>
          {wsPath
            ? renderAgentOrTerminal(activeTab, wsPath, 'phone', true, undefined, fullscreenOpensOn)
            : <div className="no-terminal">No terminal session</div>}
        </div>
      );
    }
    // Issue #2357: its tab is not here (none named, none of that name, or gone since): one line.
    if (tabMissing) {
      return <div className="fullscreen-terminal"><div className="fullscreen-missing">This address names no open tab.</div></div>;
    }
    // Waiting for tab selection — render empty container to avoid layout flash
    return <div className="fullscreen-terminal" />;
  }

  if (isMobile) {
    return (
      <div className="mobile-wrapper">
        <CopyLabel copyOf={state?.copyOf} className="copy-label copy-label--banner" />
        <MobileLayout
          tabs={tabs}
          activeTabId={activeTabId}
          onSelectTab={selectTab}
          onRefresh={refresh}
        >
          {renderPersistentContent(['architect', 'builder', 'shell'], 'phone', true)}
        </MobileLayout>
      </div>
    );
  }

  // Desktop: architect terminal(s) on left, tabbed content on right.
  // Spec 761: multiple architects render as a tab strip inside the left
  // pane. When N == 1 the strip is omitted (Issue #2409: in the same tree,
  // so the terminal is not remounted when a second architect is added).
  const architectTabs = tabs.filter(t => t.type === 'architect');
  const architectTab = architectTabs[0];

  // Bugfix #524: Tri-state collapse buttons — one button per side that cycles
  // through full-width → 50/50 → collapsed. Uses onPointerDown+preventDefault
  // to avoid stealing xterm focus, with onClick for keyboard activation.
  const handleLeftCollapse = () => {
    // If architect is full-width (work collapsed), reduce to 50/50
    // If 50/50, collapse architect
    setCollapsedPane(collapsedPane === 'right' ? null : 'left');
  };
  const handleRightCollapse = () => {
    // If work is full-width (architect collapsed), reduce to 50/50
    // If 50/50, collapse work
    setCollapsedPane(collapsedPane === 'left' ? null : 'right');
  };

  // Spec 2178 (R7): one architect has no tab strip, so the program it was started on shows in its
  // toolbar, as an icon, whenever it has a record (Issue #2229); several show theirs in their tabs.
  const soloLaunch = architectTabs.length === 1 ? launchTag(architectTab?.launch) : null;

  // Left button: visible when architect is visible (not collapsed)
  // Right button: visible when work is not collapsed
  const architectToolbarExtra = (
    <>
      {soloLaunch && <LaunchIcon tag={soloLaunch} className="architect-profile" />}
      {collapsedPane !== 'left' && (
        <button
          className="terminal-control-btn"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleLeftCollapse}
          title={collapsedPane === 'right' ? 'Restore split layout' : 'Collapse architect panel'}
          aria-label={collapsedPane === 'right' ? 'Restore split layout' : 'Collapse architect panel'}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="3" y1="2" x2="3" y2="14" />
            <path d="M12 5l-4 3 4 3" />
          </svg>
        </button>
      )}
      {collapsedPane !== 'right' && (
        <button
          className="terminal-control-btn"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleRightCollapse}
          title="Collapse work panel"
          aria-label="Collapse work panel"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="13" y1="2" x2="13" y2="14" />
            <path d="M4 5l4 3-4 3" />
          </svg>
        </button>
      )}
    </>
  );

  // Spec 761:
  //   - N == 0: existing empty-state.
  //   - N >= 1: persistent terminals via renderPersistentTerminals, so switching
  //     tabs flips visibility instead of unmounting WebSockets; a tab strip
  //     above them when N > 1. Issue #2409: one tree for both, so the first
  //     architect's terminal (and its keyboard focus) survives a second
  //     architect being added.
  //
  // The "active architect" for the left pane is tracked in `activeArchitectName`
  // (independent of `activeTabId`), so flipping a builder/work tab on the
  // right doesn't blank the architect on the left. Defaults to the first
  // architect (architects[0] === 'main' when present per Phase 1 ordering).
  let leftPane: ReactNode;
  if (architectTabs.length === 0) {
    leftPane = <div className="no-architect">No architect terminal</div>;
  } else {
    const activeArchitectTabId = (architectTabs.find(t => t.architectName === activeArchitectName) ?? architectTab).id;
    leftPane = (
      <div className="architect-pane">
        {architectTabs.length > 1 && (
          <ArchitectTabStrip
            tabs={architectTabs}
            activeTabId={activeArchitectTabId}
            onSelectTab={(id) => {
              const picked = architectTabs.find(t => t.id === id);
              if (picked?.architectName) {
                setActiveArchitectName(picked.architectName);
                writeActiveArchitect(picked.architectName);
              }
            }}
            onRequestRemove={(name) => {
              // Spec 786 Phase 4: open the confirmation modal. The modal
              // shows in-flight builders count (informational, non-blocking
              // per OQ-A). User can Confirm (calls the API) or Cancel.
              setPendingRemoveArchitect(name);
              setRemoveArchitectError(null);
            }}
          />
        )}
        <div className="architect-pane-body">
          {renderPersistentTerminals(architectTabs, activeArchitectTabId, 'left', collapsedPane !== 'left', architectToolbarExtra)}
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title-group">
          <h1 className="app-title">
            {overviewTitle}
          </h1>
          <CopyLabel copyOf={state?.copyOf} className="copy-label" />
        </div>
        <div className="header-controls">
          <HeldCountBadge
            count={overview?.heldCount ?? 0}
            heldForReleaseCount={overview?.heldForReleaseCount ?? 0}
            waitingForPeerCount={overview?.waitingForPeerCount ?? 0}
            escalated={overview?.mailboxEscalated ?? false}
            loadMessages={fetchInbox}
            loadWaitingForPeer={fetchWaitingForPeer}
          />
          {state?.version && <span className="header-version">v{state.version}{state.commit && ` (${state.commit})`}</span>}
        </div>
      </header>
      <div className="app-body">
        <SplitPane
          left={leftPane}
          right={
            <div className="right-panel">
              <TabBar
                tabs={tabs.filter(t => t.type !== 'architect')}
                activeTabId={contentTab?.id ?? ''}
                onSelectTab={selectTab}
                onRefresh={refresh}
              />
              <div className="tab-content" role="tabpanel">
                {renderPersistentContent(['builder', 'shell'], 'right', collapsedPane !== 'right')}
              </div>
            </div>
          }
          collapsedPane={collapsedPane}
          onExpandLeft={() => setCollapsedPane(null)}
          onExpandRight={() => setCollapsedPane(null)}
        />
      </div>
      {pendingRemoveArchitect && (
        <RemoveArchitectModal
          name={pendingRemoveArchitect}
          inFlightBuilders={(state?.builders ?? []).filter(b => b.spawnedByArchitect === pendingRemoveArchitect)}
          submitting={removingArchitect}
          error={removeArchitectError}
          onCancel={() => {
            if (removingArchitect) return;
            setPendingRemoveArchitect(null);
            setRemoveArchitectError(null);
          }}
          onConfirm={async () => {
            if (removingArchitect) return;
            setRemovingArchitect(true);
            setRemoveArchitectError(null);
            try {
              const result = await removeArchitectApi(pendingRemoveArchitect);
              if (result.success) {
                setPendingRemoveArchitect(null);
                // Refresh state so the removed sibling's tab disappears.
                refresh();
              } else {
                setRemoveArchitectError(result.error ?? 'Failed to remove architect.');
              }
            } catch (err) {
              setRemoveArchitectError(err instanceof Error ? err.message : String(err));
            } finally {
              setRemovingArchitect(false);
            }
          }}
        />
      )}
    </div>
  );
}

/**
 * Spec 786 Phase 4: confirmation modal for `remove-architect`.
 *
 * Shows the architect name and any in-flight builders that were spawned by
 * this architect (informational only — removal proceeds anyway per OQ-A;
 * builders fall back to `main` routing afterwards).
 */
interface RemoveArchitectModalProps {
  name: string;
  inFlightBuilders: Array<{ id?: string; name?: string }>;
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

function RemoveArchitectModal({ name, inFlightBuilders, submitting, error, onCancel, onConfirm }: RemoveArchitectModalProps) {
  return (
    <div className="remove-architect-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="remove-arch-title">
      <div className="remove-architect-modal">
        <h2 id="remove-arch-title">Remove architect <code>{name}</code>?</h2>
        {inFlightBuilders.length > 0 ? (
          <p>
            <strong>{inFlightBuilders.length} in-flight builder{inFlightBuilders.length === 1 ? '' : 's'}</strong>{' '}
            spawned by <code>{name}</code>:
            {' '}{inFlightBuilders.map(b => b.name || b.id).filter(Boolean).join(', ')}.
            {' '}They&rsquo;ll continue running and fall back to <code>main</code> for routing.
          </p>
        ) : (
          <p>This architect has no in-flight builders.</p>
        )}
        {error && <p className="remove-architect-error" role="alert">{error}</p>}
        <div className="remove-architect-modal-actions">
          <button type="button" onClick={onCancel} disabled={submitting}>Cancel</button>
          <button type="button" onClick={onConfirm} disabled={submitting} className="primary">
            {submitting ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </div>
    </div>
  );
}
