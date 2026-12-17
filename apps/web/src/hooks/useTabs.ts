import { useState, useCallback, useEffect, useRef } from 'react';
import { launchLabel, type LaunchLabel } from '@cluesmith/codev-sdk/builder-helpers';
import type { DashboardState, ArchitectState } from '../lib/api.js';
import type { OverviewAttention } from '@cluesmith/codev-types';
import { usePersonActs } from './usePersonActs.js';

export interface Tab {
  id: string;
  type: 'work' | 'files' | 'architect' | 'builder' | 'shell' | 'file' | 'activity' | 'analytics' | 'team' | 'decisions';
  label: string;
  closable: boolean;
  terminalId?: string;
  projectId?: string;
  utilId?: string;
  annotationId?: string;
  filePath?: string;
  persistent?: boolean;
  /**
   * Spec 761: the architect's stable name (when type === 'architect').
   * Carries the architect identity independently of the tab `id`/`label`,
   * so consumers (deep-link parsing, localStorage persistence) don't need
   * to parse it out of the `id` string.
   */
  architectName?: string;
  /**
   * Spec 2178 (R7): what the architect was started on (when type === 'architect'); null from a
   * Tower that serves no launch fields.
   */
  launch?: LaunchLabel | null;
  /**
   * Spec 2136 (R2.1): the harness Tower identifies an architect's or builder's agent as running
   * (`claude`, `codex`, `agy`), or null/absent; the conversation view is offered only for `claude`.
   */
  harness?: string | null;
  /**
   * Spec 2209: what waits on the owner there, beside the label; on the Decisions tab alone, and only
   * when something waits.
   */
  count?: number;
  /** Issue #2295: the requests an architect is still answering, beside `count`; only when there are any. */
  responding?: number;
  /** Spec 2294: the workspace's stuck terminals, beside `count` and never in it; only when there are any. */
  stuck?: number;
}

/**
 * Spec 761: derive the tab `id` for an architect entry.
 *
 * The first architect (always `architects[0]`, which is `main` when
 * present per Phase 1's ordering) keeps the bare `'architect'` id so the
 * single-architect dashboard DOM is identical to the pre-761 baseline AND
 * `main`'s id is stable across the N=1 ↔ N>1 transition. Subsequent
 * architects use `architect:<name>` ids.
 */
function architectTabId(index: number, name: string): string {
  return index === 0 ? 'architect' : `architect:${name}`;
}

function buildArchitectTabs(state: DashboardState | null): Tab[] {
  // Prefer the new `architects` collection; fall back to the scalar
  // `architect` (wrapped as a one-element array) for any momentary deploy-
  // window where dashboard.js is newer than the server response.
  const architects: ArchitectState[] = state?.architects
    ?? (state?.architect ? [state.architect] : []);
  // Spec 786 / Issue #764: when there's only ONE architect registered, the
  // tab label is the literal 'Architect' (pre-#762 behaviour). This avoids
  // surfacing the internal 'main' identifier in single-architect workspaces
  // where the user has no concept of named architects. When N>1, fall back
  // to per-architect names so siblings are distinguishable.
  const soloArchitect = architects.length === 1;
  return architects.map((a, index) => {
    // Deploy-window safety: scalar architect from an older server response
    // may lack `name`. Default to 'main' so the label and architectName are
    // never undefined.
    const name = a.name ?? 'main';
    return {
      id: architectTabId(index, name),
      type: 'architect' as const,
      label: soloArchitect ? 'Architect' : name,
      // Spec 786 Phase 4: 'main' is workspace-defining and non-closable;
      // siblings always show a close button (with confirmation prompt
      // handled in App.tsx).
      closable: name !== 'main',
      terminalId: a.terminalId,
      persistent: a.persistent,
      architectName: name,
      // Not `a.harness`: on this route that is the harness Tower sees running (Spec 2136).
      launch: launchLabel({ ...a, harness: a.launchHarness }),
      harness: a.harness,
    };
  });
}

function buildTabs(
  state: DashboardState | null,
  showDecisions: boolean,
  attention: OverviewAttention | null | undefined,
  stuckTerminals: number | undefined,
): Tab[] {
  const tabs: Tab[] = [
    { id: 'work', type: 'work', label: 'Work', closable: false },
  ];

  // Issue #1861: the Attention tab (Decisions before Spec 2209) sits right after Work — what waits on
  // the owner is the most time-sensitive thing on the dashboard. Its id stays `decisions`.
  if (showDecisions) {
    const tab: Tab = { id: 'decisions', type: 'decisions', label: 'Attention', closable: false };
    // Spec 2209: the overview's one count, the same number the Tower page and the Cockpit give. None
    // when nothing waits, when the file cannot be read, and from a Tower that serves no count.
    const waiting = attention?.waiting ?? 0;
    if (waiting > 0) tab.count = waiting;
    // Spec 2294: no number while the file is gone or cannot be read, as the tab then lists none.
    const stuck = attention?.hasFile ? stuckTerminals ?? 0 : 0;
    if (stuck > 0) tab.stuck = stuck;
    const responding = attention?.responding ?? 0;
    if (responding > 0) tab.responding = responding;
    tabs.push(tab);
  }

  tabs.push({ id: 'analytics', type: 'analytics', label: 'Analytics', closable: false, persistent: true });

  if (state?.teamEnabled) {
    tabs.push({ id: 'team', type: 'team', label: 'People', closable: false });
  }

  tabs.push(...buildArchitectTabs(state));

  for (const builder of state?.builders ?? []) {
    tabs.push({
      id: builder.id,
      type: 'builder',
      label: builder.name || builder.id,
      closable: true,
      projectId: builder.id,
      terminalId: builder.terminalId,
      persistent: builder.persistent,
      harness: builder.harness,
    });
  }

  for (const util of state?.utils ?? []) {
    // Skip stale utils with no running process and no terminal session
    if (!util.terminalId && (!util.pid || util.pid === 0)) continue;
    tabs.push({
      id: util.id,
      type: 'shell',
      label: util.name || `Shell ${util.id}`,
      closable: true,
      utilId: util.id,
      terminalId: util.terminalId,
      persistent: util.persistent,
    });
  }

  for (const ann of state?.annotations ?? []) {
    const fileName = ann.file.split('/').pop() ?? ann.file;
    tabs.push({
      id: ann.id,
      type: 'file',
      label: fileName,
      closable: true,
      annotationId: ann.id,
      filePath: ann.file,
    });
  }

  return tabs;
}

/**
 * The tab a `?tab=` deep link names among `tabs`. Spec 761: `architect:<name>` is the architect of
 * that name; otherwise a tab's id. With `loose` (the ordinary layout), an architect:<name> none has is
 * the first architect (as the bare `?tab=architect` gives), and a type names the first tab of it.
 * Issue #2357: a fullscreen page is not loose, so it never stands another agent in for its own.
 */
function findLinkedTab(tabs: Tab[], link: string, loose: boolean): Tab | undefined {
  if (link.startsWith('architect:')) {
    const name = link.slice('architect:'.length);
    const archTab = tabs.find(t => t.type === 'architect' && t.architectName === name)
      ?? (loose ? tabs.find(t => t.type === 'architect') : undefined);
    if (archTab) return archTab;
  }
  return tabs.find(t => t.id === link || (loose && t.type === link));
}

/**
 * Issue #2357: the `tab=` of a fullscreen page's address (`fullscreen=1`, as App reads it), or null on
 * any other page; '' when it names none. A fullscreen page can send what a person types, so it never
 * moves to another agent by itself: the bare `architect`, the first architect elsewhere, is main here.
 */
function readFullscreenLink(): string | null {
  const params = new URLSearchParams(window.location.search);
  if (params.get('fullscreen') !== '1') return null;
  const link = params.get('tab') ?? '';
  return link === 'architect' ? 'architect:main' : link;
}

/**
 * The dashboard's tabs. `attention` is the overview's (Spec 2209): the Decisions tab's number; absent
 * before the overview's first answer and from an older Tower. `stuck` is the overview's too (Spec 2294).
 */
export function useTabs(state: DashboardState | null, attention?: OverviewAttention | null, stuck?: number) {
  // Issue #2357: a fullscreen page shows the one tab its address names, found among the tabs as they
  // are on every render, and nothing else. Its address is left as it is, so a reload shows that tab
  // again; it is not moved to a new tab, and has no other to fall back to when its own is not there.
  const [fullscreenLink] = useState(readFullscreenLink);
  const fullscreen = fullscreenLink !== null;
  const [activeTabId, setActiveTabId] = useState<string>('work');
  const knownTabIds = useRef<Set<string> | null>(null);
  // Issue #2409: the tab the person was on when it went away (its workspace stopped, say), selected
  // again when it comes back, unless they pressed or typed somewhere in the meantime.
  const awayTabId = useRef<string | null>(null);
  usePersonActs(() => { awayTabId.current = null; });
  const urlTabHandled = useRef(false);
  // Spec 1819: the Decisions tab appears once the workspace reports its decisions
  // file, then stays for the page session — so a file that disappears while the tab
  // is open shows a not-found message (and any held drafts) rather than the tab
  // vanishing. A reload of a workspace without the file shows no tab.
  const [decisionsSeen, setDecisionsSeen] = useState(false);
  if (state?.decisionsEnabled === true && !decisionsSeen) setDecisionsSeen(true);
  // Spec 2045 (R10): the item a `?tab=decisions&item=<id>` link names, kept after the URL's
  // params are removed until the Decisions view has brought it into view.
  const [decisionsFocusItem, setDecisionsFocusItem] = useState<string | null>(null);
  const tabs = buildTabs(state, decisionsSeen || state?.decisionsEnabled === true, attention, stuck);

  // Handle URL ?tab= parameter on initial load (for deep linking from tower).
  //
  // Spec 761: this hook deliberately does NOT restore the persisted active
  // architect into `activeTabId`. The desktop left-pane architect selection
  // lives in App.tsx, which reads localStorage independently. The mobile
  // tradeoff is small: on reload, the active tab defaults to `'work'`
  // rather than restoring the previously-viewed architect.
  //
  // Issue #2357: not on a fullscreen page, whose tab is found on every render instead.
  useEffect(() => {
    if (fullscreen || urlTabHandled.current || state === null) return;

    const urlParams = new URLSearchParams(window.location.search);
    const tabParam = urlParams.get('tab');
    // Spec 761: an architect:<name> the workspace does not have gives the first architect.
    const linked = tabParam ? findLinkedTab(tabs, tabParam, true) : undefined;
    if (linked) {
      setActiveTabId(linked.id);
      const url = new URL(window.location.href);
      url.searchParams.delete('tab');
      if (linked.type === 'decisions') {
        const item = url.searchParams.get('item');
        if (item) setDecisionsFocusItem(item);
        url.searchParams.delete('item');
      }
      window.history.replaceState({}, '', url.toString());
    }
    urlTabHandled.current = true;
  }, [tabs, state, fullscreen]);

  // Show a file or shell tab created after page load: what a person opens on this page (a file from a
  // terminal or the file browser, a shell from its button) comes as one. Wait for real state (non-null)
  // before seeding known tabs — otherwise the empty first render seeds with just ['work'], and the
  // second render (with actual state) treats all existing tabs as "new".
  //
  // Issue #2409: a builder's or architect's tab that appears (created, added, started again) changes
  // nothing about what is shown; it is reached by pressing it. A file or shell this page opened is not
  // told apart from one another window or a command (`afx open`) opened, so every one is still shown.
  //
  // Issue #2357: not on a fullscreen page, which shows its own tab alone.
  useEffect(() => {
    if (fullscreen) return;
    const currentIds = new Set(tabs.map(t => t.id));
    if (knownTabIds.current === null) {
      if (state !== null) {
        knownTabIds.current = currentIds;
      }
      return;
    }
    for (const tab of tabs) {
      if (!knownTabIds.current.has(tab.id) && (tab.type === 'file' || tab.type === 'shell')) {
        // Where the person is now, as if pressed: a tab that went away does not take them from it.
        awayTabId.current = null;
        setActiveTabId(tab.id);
      }
    }
    // Spec 786 Phase 4: if the active tab disappeared (sibling architect
    // removed), fall back to `'architect'` — main's tab id per Spec 761's
    // first-architect-is-bare convention. The default fallback at `:203`
    // (`tabs[0]`) is order-dependent and points at the first architect, which
    // is *usually* main but isn't guaranteed during deploy-window state shape
    // transitions. The explicit `'architect'` fallback is robust.
    if (awayTabId.current !== null && currentIds.has(awayTabId.current)) {
      setActiveTabId(awayTabId.current);
      awayTabId.current = null;
    } else if (!currentIds.has(activeTabId)) {
      awayTabId.current ??= activeTabId;
      const mainTab = tabs.find(t => t.id === 'architect');
      if (mainTab) {
        setActiveTabId('architect');
      } else if (tabs.length > 0) {
        // Defensive: if main is somehow absent, fall back to the first tab.
        setActiveTabId(tabs[0].id);
      }
    }
    knownTabIds.current = currentIds;
  }, [tabs.map(t => t.id).join(','), state !== null, activeTabId, fullscreen]);

  const selectTab = useCallback((id: string) => {
    awayTabId.current = null;
    setActiveTabId(id);
  }, []);

  const consumeDecisionsFocusItem = useCallback(() => {
    setDecisionsFocusItem(null);
  }, []);

  // Issue #2357: a fullscreen page's tab, by the deep link's strict rules; until the first state it is
  // not missing, as there is nothing yet to find it among.
  const pageTab = fullscreenLink ? findLinkedTab(tabs, fullscreenLink, false) : undefined;
  const activeTab = (fullscreen ? pageTab : tabs.find(t => t.id === activeTabId)) ?? tabs[0];
  const tabMissing = fullscreen && state !== null && pageTab === undefined;

  return { tabs, activeTab, activeTabId, selectTab, decisionsFocusItem, consumeDecisionsFocusItem, tabMissing };
}
