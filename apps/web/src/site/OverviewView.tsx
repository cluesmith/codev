/**
 * Issue #2060, Spec 2093: the Overview tab, the one shown on load. Blocks, top to bottom, in the
 * owner's order (Spec 2093 R0): the machine (its load and memory charts over 24 h, then the machine
 * line's disk, version and warnings), the open decisions, and the workspaces (their asking agents,
 * then a table with a row per running workspace). Each block's heading and each of its rows
 * switches to the tab that holds it, at that row (`OverviewTarget`); nothing here is ruled,
 * started, expanded or filtered. Each is an ordinary link, in tab order (Enter follows it). Each block sits behind its
 * own error boundary, and a read that failed says so in its own block (`overview.ts`).
 */

import { useId } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { SiteUsageReport } from '@cluesmith/codev-types';
import type { SiteDecisionsList } from './decisionsList.js';
import { LoadChart } from './LoadChart.js';
import { machineChartsView } from './machineCharts.js';
import { MachineLine } from './MachineLineView.js';
import type { MachineLineInput } from './machineLine.js';
import { overviewDecisions, overviewWorkspaces } from './overview.js';
import type { OverviewNote, OverviewTarget } from './overview.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import type { ReadProblem, ReadSnapshot } from './siteReads.js';
import type { SiteTree } from './siteTree.js';
import { formatReadTime, SectionBoundary, StateGlyph } from './SiteParts.js';

/** A tab of the page the Overview switches to. */
export type OverviewTab = 'decisions' | 'workspaces' | 'machine';

export interface OverviewViewProps {
  decisions: SiteDecisionsList | null;
  decisionsProblem: ReadProblem | null;
  tree: SiteTree | null;
  agentsProblem: ReadProblem | null;
  /** False while the page says once that Tower cannot be reached: each read's own line is then not repeated. */
  showReadProblems: boolean;
  machine: MachineLineInput;
  /** Spec 2093: the usage read, for the Machine block's charts. */
  usage: ReadSnapshot<SiteUsageReport>;
  /** Switch to a row's tab, landing on that row. */
  onGo: (target: OverviewTarget) => void;
  /** Switch to a tab. */
  onTab: (tab: OverviewTab) => void;
}

/**
 * A link to one of the page's tabs. Its address is that tab's panel (`#site-tab-panel-<tab>`, the
 * page's ids); following it here switches to the tab through the page, landing where `onFollow` says.
 */
function TabLink({ tab, className, onFollow, children }: {
  tab: OverviewTab;
  className: string;
  onFollow: () => void;
  children: ReactNode;
}) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    onFollow();
  };
  return <a className={className} href={`#site-tab-panel-${tab}`} onClick={follow}>{children}</a>;
}

function Block({ heading, tab, onTab, children }: {
  heading: string;
  tab: OverviewTab;
  onTab: OverviewViewProps['onTab'];
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="codev-site-overview__block" aria-labelledby={headingId}>
      <h2 id={headingId} className="codev-site-heading">
        <TabLink tab={tab} className="codev-site-overview__link" onFollow={() => onTab(tab)}>{heading}</TabLink>
      </h2>
      {children}
    </section>
  );
}

function Note({ note, show }: { note: OverviewNote | null; show: boolean }) {
  if (note === null || !show) return null;
  return <p className="codev-site-note" role={note.alert ? 'alert' : 'status'}>{note.text}</p>;
}

function Line({ tab, onFollow, children }: { tab: OverviewTab; onFollow: () => void; children: ReactNode }) {
  return (
    <li>
      <TabLink tab={tab} className="codev-site-overview__line" onFollow={onFollow}>{children}</TabLink>
    </li>
  );
}

function DecisionsBlock({ list, problem, showReadProblems, onGo, onTab }: {
  list: SiteDecisionsList | null;
  problem: ReadProblem | null;
  showReadProblems: boolean;
  onGo: OverviewViewProps['onGo'];
  onTab: OverviewViewProps['onTab'];
}) {
  const model = overviewDecisions(list, problem, formatReadTime);
  return (
    <Block heading={model.heading} tab="decisions" onTab={onTab}>
      <Note note={model.note} show={showReadProblems} />
      {model.empty && <p className="codev-site-empty">No decisions are open.</p>}
      {model.lines.length > 0 && (
        <ul className="codev-site-overview__lines">
          {model.lines.map((line) => (
            <Line key={line.key} tab="decisions" onFollow={() => onGo({ tab: 'decisions', key: line.key })}>
              <span className="codev-site-overview__ref">{line.ref}</span>
              <span className="codev-site-overview__text">{line.title}</span>
              {line.age && <span className="codev-site-muted codev-site-nowrap">{line.age}</span>}
            </Line>
          ))}
          {model.more && (
            <Line tab="decisions" onFollow={() => onTab('decisions')}>
              <span className="codev-site-muted">{model.more}</span>
            </Line>
          )}
        </ul>
      )}
    </Block>
  );
}

function WorkspacesBlock({ tree, problem, showReadProblems, onGo, onTab }: {
  tree: SiteTree | null;
  problem: ReadProblem | null;
  showReadProblems: boolean;
  onGo: OverviewViewProps['onGo'];
  onTab: OverviewViewProps['onTab'];
}) {
  const model = overviewWorkspaces(tree, problem, formatReadTime);
  const go = (key: string) => onGo({ tab: 'workspaces', key });
  return (
    <Block heading={model.heading} tab="workspaces" onTab={onTab}>
      <Note note={model.note} show={showReadProblems} />
      {model.noneRunning && <p className="codev-site-empty">No {SITE_NOUN.one} is running.</p>}
      {model.asking.length > 0 && (
        <ul className="codev-site-overview__lines">
          {model.asking.map((line) => (
            <Line key={line.key} tab="workspaces" onFollow={() => go(line.key)}>
              <StateGlyph glyph="asking" label="Asking" />
              <span className="codev-site-overview__ref">{line.who}</span>
              {line.detail && <span className="codev-site-asking">{line.detail}</span>}
            </Line>
          ))}
        </ul>
      )}
      {model.rows.length > 0 && (
        <table className="codev-site-overview__table" aria-label={capitalized(SITE_NOUN.many)}>
          <thead>
            <tr>
              <th scope="col">{capitalized(SITE_NOUN.one)}</th>
              <th scope="col">Agents</th>
            </tr>
          </thead>
          <tbody>
            {model.rows.map((row) => (
              <tr key={row.key} data-workspace-row={row.name}>
                <th scope="row">
                  <TabLink tab="workspaces" className="codev-site-overview__cell-link" onFollow={() => go(row.key)}>
                    <span className="codev-site-overview__name">{row.name}</span>
                    {row.decisionsChip && <span className="codev-site-chip" data-tone="attention">{row.decisionsChip}</span>}
                    {row.askingChip && <span className="codev-site-chip" data-tone="attention">{row.askingChip}</span>}
                  </TabLink>
                </th>
                <td className={row.counts.architects + row.counts.builders === 0 ? 'codev-site-muted' : undefined}>{row.agents}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Block>
  );
}

/** Spec 2093 (R6): the load and memory charts, or what the usage read says in their place. */
function MachineCharts({ usage, showReadProblems }: { usage: ReadSnapshot<SiteUsageReport>; showReadProblems: boolean }) {
  const model = machineChartsView(usage, formatReadTime);
  return (
    <>
      <Note note={model.note} show={showReadProblems} />
      {model.charts !== null && (
        <div className="codev-site-charts">
          {model.charts.map((chart) => <LoadChart key={chart.key} chart={chart} />)}
        </div>
      )}
    </>
  );
}

function MachineBlock({ input, usage, showReadProblems, onTab }: {
  input: MachineLineInput;
  usage: ReadSnapshot<SiteUsageReport>;
  showReadProblems: boolean;
  onTab: OverviewViewProps['onTab'];
}) {
  return (
    <Block heading="Machine" tab="machine" onTab={onTab}>
      <SectionBoundary name="Machine charts">
        <MachineCharts usage={usage} showReadProblems={showReadProblems} />
      </SectionBoundary>
      <MachineLine
        input={input}
        details={<TabLink tab="machine" className="codev-site-machine__details" onFollow={() => onTab('machine')}>Machine details</TabLink>}
      />
    </Block>
  );
}

export function OverviewView(props: OverviewViewProps) {
  const { showReadProblems, onGo, onTab } = props;
  return (
    <div className="codev-site-overview">
      <SectionBoundary name="machine line">
        <MachineBlock input={props.machine} usage={props.usage} showReadProblems={showReadProblems} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name="Decisions block">
        <DecisionsBlock list={props.decisions} problem={props.decisionsProblem} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name={`${capitalized(SITE_NOUN.many)} block`}>
        <WorkspacesBlock tree={props.tree} problem={props.agentsProblem} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
    </div>
  );
}
