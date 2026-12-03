/**
 * Spec 2045: the Tower page's Site tab, top to bottom (the spec's Desired State): the machine line
 * (R1), the Decisions list (R2–R4), the Workspaces tree with its filter (R5–R8d), and the footer
 * with the state legend and where workspace actions are asked for (R17).
 *
 * The page hands it the machine reading, the cloud status, the peer warnings, whether the tab is
 * shown and whether its event stream is up (`SiteInputStore`); the view owns its two site reads
 * (`SiteReads`) and the clock its ages are worded against (`AgeClock`).
 *
 * Each section sits behind its own error boundary, so a section that cannot be drawn says so and
 * the others stay usable: the page is the person's way in to every workspace.
 */

import { Component, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { openDecisionCounts, sameDecisionCounts } from './decisionsList.js';
import { DecisionsPanel } from './DecisionsPanel.js';
import { MachineLine } from './MachineLineView.js';
import type { AgeClock } from './ageClock.js';
import type { ExpansionMemory } from './siteExpansion.js';
import type { SiteInputStore, SiteViewHost } from './siteInput.js';
import { readProblem, readProblemText } from './siteReads.js';
import type { SiteReads } from './siteReads.js';
import { buildSiteTree } from './siteTree.js';
import { SiteTreeSection } from './SiteTreeView.js';
import { formatReadTime, StateGlyph } from './SiteParts.js';

class SectionBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`The Site view's ${this.props.name} could not be shown:`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <p className="codev-site-note codev-site-note--error" role="alert">
          The {this.props.name} could not be shown: {this.state.error.message}
        </p>
      );
    }
    return this.props.children;
  }
}

function Legend() {
  return (
    <footer className="codev-site-footer">
      <ul className="codev-site-legend" aria-label="States">
        <li><StateGlyph glyph="working" label={null} />Working</li>
        <li><StateGlyph glyph="asking" label={null} />Asking</li>
        <li><StateGlyph glyph="idle" label={null} />Idle</li>
        <li><StateGlyph glyph="stopped" label={null} />Stopped</li>
      </ul>
      <p className="codev-site-footer__ask">To add, stop, restart or remove a workspace, ask the Site Manager on the left.</p>
    </footer>
  );
}

export interface SiteViewProps {
  host: SiteViewHost;
  input: SiteInputStore;
  reads: SiteReads;
  clock: AgeClock;
  expansion: ExpansionMemory;
}

export function SiteView({ host, input, reads, clock, expansion }: SiteViewProps) {
  const page = useSyncExternalStore(input.subscribe, input.get);
  const state = useSyncExternalStore(reads.subscribe, reads.getState);
  const tick = useSyncExternalStore(clock.subscribe, clock.now);

  useEffect(() => {
    reads.start();
    return () => reads.stop();
  }, [reads]);
  useEffect(() => {
    reads.setSiteShown(page.shown);
  }, [reads, page.shown]);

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

  // R13a: with the page's stream down and the latest read reaching nothing, Tower is unreachable:
  // said once here, not by each read.
  const unreachable = state.unreachable !== null && page.streamConnected === false ? state.unreachable : null;
  const agentsProblem = readProblem(state.agents);
  const ide = state.agents.data?.ide ?? null;

  const startWorkspace = async (path: string) => {
    await host.startWorkspace(path);
    reads.nudge();
  };

  return (
    <div className="codev-site">
      {unreachable && (
        <p className="codev-site-note codev-site-note--error" role="alert">
          Tower cannot be reached: {unreachable.reason}.
          {state.agents.readAt !== null && ` What is shown is as read at ${formatReadTime(state.agents.readAt)}.`}
        </p>
      )}
      <SectionBoundary name="machine line">
        <MachineLine
          input={{ reading: page.reading, error: page.readError, cloud: page.cloud, peers: page.peers }}
          onMachineDetails={() => host.selectTab('machine')}
        />
      </SectionBoundary>
      <div className="codev-site-body">
        <SectionBoundary name="Decisions list">
          <DecisionsPanel
            snapshot={state.decisions}
            now={decisionsNow}
            ide={ide}
            onOpenIde={(folder) => host.openIde(folder)}
            onRuled={() => reads.decisionsChanged()}
            showReadProblem={unreachable === null}
          />
        </SectionBoundary>
        <SectionBoundary name="workspace tree">
          <SiteTreeSection
            tree={tree}
            problemText={unreachable === null && agentsProblem ? readProblemText("the site's agents", agentsProblem, formatReadTime) : null}
            firstReadFailed={agentsProblem?.kind === 'first-failed'}
            showReading={unreachable === null}
            ide={ide}
            memory={expansion}
            onOpenIde={(folder) => host.openIde(folder)}
            onStartWorkspace={startWorkspace}
          />
        </SectionBoundary>
        <Legend />
      </div>
    </div>
  );
}
