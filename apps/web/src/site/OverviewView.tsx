/**
 * Issue #2060: the Overview tab, the one shown on load. Three blocks, top to bottom: the open
 * decisions, the teams, and the machine. Each block's heading and each of its rows switches to the
 * tab that holds it, at that row (`OverviewTarget`); nothing here is ruled, started, expanded or
 * filtered. Each block sits behind its own error boundary, and a read that failed says so in its
 * own block (`overview.ts`).
 */

import { useId } from 'react';
import type { ReactNode } from 'react';
import type { SiteDecisionsList } from './decisionsList.js';
import { MachineLine } from './MachineLineView.js';
import type { MachineLineInput } from './machineLine.js';
import { overviewDecisions, overviewTeams, STOPPED_GROUP_KEY } from './overview.js';
import type { OverviewNote, OverviewTarget } from './overview.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import type { ReadProblem } from './siteReads.js';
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
  /** Switch to a row's tab, landing on that row. */
  onGo: (target: OverviewTarget) => void;
  /** Switch to a tab. */
  onTab: (tab: OverviewTab) => void;
}

function Block({ heading, onHeading, children }: { heading: string; onHeading: () => void; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className="codev-site-overview__block" aria-labelledby={headingId}>
      <h2 id={headingId} className="codev-site-heading">
        <button type="button" className="codev-site-overview__link" onClick={onHeading}>{heading}</button>
      </h2>
      {children}
    </section>
  );
}

function Note({ note, show }: { note: OverviewNote | null; show: boolean }) {
  if (note === null || !show) return null;
  return <p className="codev-site-note" role={note.alert ? 'alert' : 'status'}>{note.text}</p>;
}

function Line({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <li>
      <button type="button" className="codev-site-overview__line" onClick={onClick}>{children}</button>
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
    <Block heading={model.heading} onHeading={() => onTab('decisions')}>
      <Note note={model.note} show={showReadProblems} />
      {model.empty && <p className="codev-site-empty">No decisions are open.</p>}
      {model.lines.length > 0 && (
        <ul className="codev-site-overview__lines">
          {model.lines.map((line) => (
            <Line key={line.key} onClick={() => onGo({ tab: 'decisions', key: line.key })}>
              <span className="codev-site-overview__ref">{line.ref}</span>
              <span className="codev-site-overview__text">{line.title}</span>
              {line.age && <span className="codev-site-muted codev-site-nowrap">{line.age}</span>}
            </Line>
          ))}
          {model.more && (
            <Line onClick={() => onTab('decisions')}>
              <span className="codev-site-muted">{model.more}</span>
            </Line>
          )}
        </ul>
      )}
    </Block>
  );
}

function TeamsBlock({ tree, problem, showReadProblems, onGo, onTab }: {
  tree: SiteTree | null;
  problem: ReadProblem | null;
  showReadProblems: boolean;
  onGo: OverviewViewProps['onGo'];
  onTab: OverviewViewProps['onTab'];
}) {
  const model = overviewTeams(tree, problem, formatReadTime);
  const go = (key: string) => onGo({ tab: 'workspaces', key });
  const hasLines = model.asking.length > 0 || model.teams.length > 0 || model.stopped !== null;
  return (
    <Block heading={model.heading} onHeading={() => onTab('workspaces')}>
      <Note note={model.note} show={showReadProblems} />
      {model.noneRunning && <p className="codev-site-empty">No {SITE_NOUN.one} is running.</p>}
      {hasLines && (
        <ul className="codev-site-overview__lines">
          {model.asking.map((line) => (
            <Line key={line.key} onClick={() => go(line.key)}>
              <StateGlyph glyph="asking" label="Asking" />
              <span className="codev-site-overview__ref">{line.who}</span>
              {line.detail && <span className="codev-site-asking">{line.detail}</span>}
            </Line>
          ))}
          {model.teams.map((team) => (
            <Line key={team.key} onClick={() => go(team.key)}>
              <span className="codev-site-overview__name">{team.name}</span>
              {team.decisionsChip && <span className="codev-site-chip" data-tone="attention">{team.decisionsChip}</span>}
              {team.askingChip && <span className="codev-site-chip" data-tone="attention">{team.askingChip}</span>}
              {team.agents && <span className="codev-site-muted codev-site-nowrap">{team.agents}</span>}
            </Line>
          ))}
          {model.stopped && (
            <Line onClick={() => go(STOPPED_GROUP_KEY)}>
              <span className="codev-site-muted">{model.stopped}</span>
            </Line>
          )}
        </ul>
      )}
    </Block>
  );
}

function MachineBlock({ input, onTab }: { input: MachineLineInput; onTab: OverviewViewProps['onTab'] }) {
  return (
    <Block heading="Machine" onHeading={() => onTab('machine')}>
      <MachineLine input={input} onMachineDetails={() => onTab('machine')} />
    </Block>
  );
}

export function OverviewView(props: OverviewViewProps) {
  const { showReadProblems, onGo, onTab } = props;
  return (
    <div className="codev-site-overview">
      <SectionBoundary name="Decisions block">
        <DecisionsBlock list={props.decisions} problem={props.decisionsProblem} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name={`${capitalized(SITE_NOUN.many)} block`}>
        <TeamsBlock tree={props.tree} problem={props.agentsProblem} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name="machine line">
        <MachineBlock input={props.machine} onTab={onTab} />
      </SectionBoundary>
    </div>
  );
}
