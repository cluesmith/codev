/**
 * Spec 2045, Issue #2060: the Tower page's view of the site, across three of its tabs. Overview (the
 * root's own element) holds the critical lines of the others: the open decisions, the teams, the
 * machine line (R1). Decisions holds the Decisions list (R2–R4); Teams the tree with its filter
 * (R5–R8d) and the footer with the state legend and where team actions are asked for (R17). Both are
 * drawn into the page's own panels for those tabs, through portals, so the three share one set of
 * reads and one clock.
 *
 * The page hands it the machine reading, the cloud status, the peer warnings, which tab is selected,
 * whether the tabs are shown and whether its event stream is up (`SiteInputStore`); the view owns its
 * two site reads (`SiteReads`) and the clock its ages are worded against (`AgeClock`), and tells the
 * page what the Decisions and Teams tabs' labels carry (`host.showTabCounts`).
 *
 * Each section sits behind its own error boundary, so a section that cannot be drawn says so and
 * the others stay usable: the page is the person's way in to every team.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { buildDecisionsList, openDecisionCounts, sameDecisionCounts } from './decisionsList.js';
import { DecisionsPanel } from './DecisionsPanel.js';
import { OverviewView } from './OverviewView.js';
import type { OverviewTab } from './OverviewView.js';
import { siteTabCounts } from './overview.js';
import type { OverviewTarget } from './overview.js';
import type { AgeClock } from './ageClock.js';
import type { ExpansionMemory } from './siteExpansion.js';
import type { SiteInputStore, SiteViewHost } from './siteInput.js';
import { SITE_NOUN } from './siteNoun.js';
import { readProblem, readProblemText } from './siteReads.js';
import type { SiteReads } from './siteReads.js';
import { buildSiteTree } from './siteTree.js';
import { SiteTreeSection } from './SiteTreeView.js';
import { formatReadTime, SectionBoundary, StateGlyph } from './SiteParts.js';

function Legend() {
  return (
    <footer className="codev-site-footer">
      <ul className="codev-site-legend" aria-label="States">
        <li><StateGlyph glyph="working" label={null} />Working</li>
        <li><StateGlyph glyph="asking" label={null} />Asking</li>
        <li><StateGlyph glyph="idle" label={null} />Idle</li>
        <li><StateGlyph glyph="stopped" label={null} />Stopped</li>
      </ul>
      <p className="codev-site-footer__ask">To add, stop, restart or remove a {SITE_NOUN.one}, ask the Site Manager on the left.</p>
    </footer>
  );
}

/** The page's panels the view draws its Decisions and Teams tabs into. */
export interface SiteViewPanels {
  decisions: HTMLElement;
  workspaces: HTMLElement;
}

/** The tabs whose content shows the open decisions: the decisions read runs only while one is shown (R4). */
const DECISIONS_TABS: ReadonlySet<string | null> = new Set(['overview', 'decisions']);

export interface SiteViewProps {
  host: SiteViewHost;
  input: SiteInputStore;
  reads: SiteReads;
  clock: AgeClock;
  expansion: ExpansionMemory;
  panels: SiteViewPanels;
}

export function SiteView({ host, input, reads, clock, expansion, panels }: SiteViewProps) {
  const page = useSyncExternalStore(input.subscribe, input.get);
  const state = useSyncExternalStore(reads.subscribe, reads.getState);
  const tick = useSyncExternalStore(clock.subscribe, clock.now);

  useEffect(() => {
    reads.start();
    return () => reads.stop();
  }, [reads]);
  const decisionsShown = page.shown && DECISIONS_TABS.has(page.tab);
  useEffect(() => {
    reads.setSiteShown(decisionsShown);
  }, [reads, decisionsShown]);

  // Ages and stale states are judged at the latest of the clock's tick and the read's own time, so a
  // fresh answer is never aged against a tick up to half a minute old.
  const agentsNow = Math.max(tick, state.agents.readAt ?? 0);
  const decisionsNow = Math.max(tick, state.decisions.readAt ?? 0);

  // Each decisions read (every 2 s while shown) is a new object; the counts it gives are kept while
  // they are the same, so the tree is not rebuilt for a read that changed nothing.
  const freshCounts = useMemo(
    () => openDecisionCounts(state.decisions.data, page.reading?.site ?? null),
    [state.decisions.data, page.reading],
  );
  const [counts, setCounts] = useState(freshCounts);
  if (counts !== freshCounts && !sameDecisionCounts(counts, freshCounts)) setCounts(freshCounts);
  const tree = useMemo(
    () => (state.agents.data === null ? null : buildSiteTree({ agents: state.agents.data, openDecisions: counts, now: agentsNow })),
    [state.agents.data, counts, agentsNow],
  );
  // The Overview's block and the Decisions label count the open decisions as last read, without the
  // Decisions tab's ruled document laid over them (deliberately: one list, from the read). A ruling
  // shows in them on the read it starts (`onRuled` below), a moment later.
  const decisionsList = useMemo(
    () => (state.decisions.data === null ? null : buildDecisionsList(state.decisions.data, decisionsNow)),
    [state.decisions.data, decisionsNow],
  );

  // The Decisions and Teams tabs' labels carry what is waiting there.
  const tabCounts = siteTabCounts(decisionsList, tree);
  useEffect(() => {
    host.showTabCounts({ decisions: tabCounts.decisions, workspaces: tabCounts.workspaces });
  }, [host, tabCounts.decisions, tabCounts.workspaces]);

  // A row the Overview sent the person to, for the visit to its tab: it ends when another tab is selected.
  const seq = useRef(0);
  const [landing, setLanding] = useState<(OverviewTarget & { seq: number }) | null>(null);
  const [visitTab, setVisitTab] = useState(page.tab);
  if (page.tab !== visitTab) {
    setVisitTab(page.tab);
    if (landing !== null && page.tab !== landing.tab) setLanding(null);
  }
  const go = (target: OverviewTarget) => {
    seq.current += 1;
    setLanding({ ...target, seq: seq.current });
    host.selectTab(target.tab);
  };
  const showTab = (tab: OverviewTab) => host.selectTab(tab);

  // R13a: with the page's stream down and the latest read reaching nothing, Tower is unreachable:
  // said once on each tab, not by each read.
  const unreachable = state.unreachable !== null && page.streamConnected === false ? state.unreachable : null;
  const agentsProblem = readProblem(state.agents);
  const ide = state.agents.data?.ide ?? null;
  const unreachableNote = unreachable && (
    <p className="codev-site-note codev-site-note--error" role="alert">
      Tower cannot be reached: {unreachable.reason}.
      {state.agents.readAt !== null && ` What is shown is as read at ${formatReadTime(state.agents.readAt)}.`}
    </p>
  );

  const startWorkspace = async (path: string) => {
    await host.startWorkspace(path);
    reads.nudge();
  };

  return (
    <>
      <div className="codev-site">
        {unreachableNote}
        <div className="codev-site-body">
          <OverviewView
            decisions={decisionsList}
            decisionsProblem={readProblem(state.decisions)}
            tree={tree}
            agentsProblem={agentsProblem}
            showReadProblems={unreachable === null}
            machine={{ reading: page.reading, error: page.readError, cloud: page.cloud, peers: page.peers }}
            onGo={go}
            onTab={showTab}
          />
        </div>
      </div>
      {createPortal(
        <div className="codev-site">
          {unreachableNote}
          <div className="codev-site-body">
            <SectionBoundary name="Decisions list">
              <DecisionsPanel
                snapshot={state.decisions}
                now={decisionsNow}
                ide={ide}
                onOpenIde={(folder) => host.openIde(folder)}
                onRuled={() => reads.decisionsChanged()}
                showReadProblem={unreachable === null}
                reveal={landing?.tab === 'decisions' ? landing : null}
              />
            </SectionBoundary>
          </div>
        </div>,
        panels.decisions,
      )}
      {createPortal(
        <div className="codev-site">
          {unreachableNote}
          <div className="codev-site-body">
            <SectionBoundary name={`${SITE_NOUN.one} tree`}>
              <SiteTreeSection
                tree={tree}
                problemText={unreachable === null && agentsProblem ? readProblemText("the site's agents", agentsProblem, formatReadTime) : null}
                firstReadFailed={agentsProblem?.kind === 'first-failed'}
                showReading={unreachable === null}
                ide={ide}
                memory={expansion}
                onOpenIde={(folder) => host.openIde(folder)}
                onStartWorkspace={startWorkspace}
                reveal={landing?.tab === 'workspaces' ? landing : null}
              />
            </SectionBoundary>
            <Legend />
          </div>
        </div>,
        panels.workspaces,
      )}
    </>
  );
}
