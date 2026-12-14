/**
 * Issue #2060, Spec 2093: the Overview tab, the one shown on load. Blocks, top to bottom, in the
 * owner's order (Spec 2093 R0): the machine (its load and memory charts over 24 h, then the machine
 * line's disk, version and warnings), the open decisions, the harnesses (sign-in, plan, account and
 * quota), and the workspaces (their asking agents, then a table with a row per running workspace, its
 * agents, the tokens its agents used and the owner's time on it, and "All"). Each block's heading and each of its rows
 * switches to the tab that holds it, at that row (`OverviewTarget`); nothing here is ruled,
 * started, expanded or filtered. Each is an ordinary link, in tab order (Enter follows it). Each block sits behind its
 * own error boundary, and a read that failed says so in its own block (`overview.ts`).
 */

import { useId } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { MachineUsageReport } from '@cluesmith/codev-types';
import { decisionKindName } from '@cluesmith/codev-workspace-views';
import type { MachineDecisionsList } from './decisionsList.js';
import { harnessesView } from './harnesses.js';
import type { HarnessesFormat, QuotaWindowView } from './harnesses.js';
import { LoadChart } from './LoadChart.js';
import { machineChartsView } from './machineCharts.js';
import { MachineLine } from './MachineLineView.js';
import type { MachineLineInput } from './machineLine.js';
import { overviewDecisions, overviewWorkspaces } from './overview.js';
import type { OverviewFigure, OverviewNote, OverviewTarget } from './overview.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import type { ReadProblem, ReadSnapshot } from './machineReads.js';
import type { MachineTree } from './machineTree.js';
import { formatReadTime, SectionBoundary, StateGlyph } from './MachineParts.js';

/** A tab of the page the Overview switches to. */
export type OverviewTab = 'decisions' | 'workspaces' | 'machine';

export interface OverviewViewProps {
  decisions: MachineDecisionsList | null;
  decisionsProblem: ReadProblem | null;
  tree: MachineTree | null;
  agentsProblem: ReadProblem | null;
  /** False while the page says once that Tower cannot be reached: each read's own line is then not repeated. */
  showReadProblems: boolean;
  machine: MachineLineInput;
  /** Spec 2093: the usage read, for the Machine block's charts, the Harnesses block's quota and the table's Tokens and Your time. */
  usage: ReadSnapshot<MachineUsageReport>;
  /** Switch to a row's tab, landing on that row. */
  onGo: (target: OverviewTarget) => void;
  /** Switch to a tab. */
  onTab: (tab: OverviewTab) => void;
}

/**
 * A link to one of the page's tabs. Its address is that tab's panel (`#machine-tab-panel-<tab>`, the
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
  return <a className={className} href={`#machine-tab-panel-${tab}`} onClick={follow}>{children}</a>;
}

function Block({ heading, tab, onTab, children }: {
  heading: string;
  tab: OverviewTab;
  onTab: OverviewViewProps['onTab'];
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className="codev-machine-overview__block" aria-labelledby={headingId}>
      <h2 id={headingId} className="codev-machine-heading">
        <TabLink tab={tab} className="codev-machine-overview__link" onFollow={() => onTab(tab)}>{heading}</TabLink>
      </h2>
      {children}
    </section>
  );
}

function Note({ note, show }: { note: OverviewNote | null; show: boolean }) {
  if (note === null || !show) return null;
  return <p className="codev-machine-note" role={note.alert ? 'alert' : 'status'}>{note.text}</p>;
}

function Line({ tab, onFollow, children }: { tab: OverviewTab; onFollow: () => void; children: ReactNode }) {
  return (
    <li>
      <TabLink tab={tab} className="codev-machine-overview__line" onFollow={onFollow}>{children}</TabLink>
    </li>
  );
}

function DecisionsBlock({ list, problem, showReadProblems, onGo, onTab }: {
  list: MachineDecisionsList | null;
  problem: ReadProblem | null;
  showReadProblems: boolean;
  onGo: OverviewViewProps['onGo'];
  onTab: OverviewViewProps['onTab'];
}) {
  const model = overviewDecisions(list, problem, formatReadTime);
  return (
    <Block heading={model.heading} tab="decisions" onTab={onTab}>
      <Note note={model.note} show={showReadProblems} />
      {model.empty && <p className="codev-machine-empty">Nothing needs your attention.</p>}
      {model.lines.length > 0 && (
        <ul className="codev-machine-overview__lines">
          {model.lines.map((line) => (
            <Line key={line.key} tab="decisions" onFollow={() => onGo({ tab: 'decisions', key: line.key })}>
              <span className="codev-machine-overview__ref">{line.ref}</span>
              <span className="codev-machine-overview__text">{line.title}</span>
              {/* The kind and age together, one unit: never split across two lines (architect, 2026-12-11). */}
              <span className="codev-machine-overview__meta">
                <span className="codev-machine-decision__kind codev-machine-nowrap" data-kind={line.kind}>
                  {line.kind === 'request' ? 'Request' : decisionKindName(line.kind)}
                </span>
                {line.age && <span className="codev-machine-muted codev-machine-nowrap">{line.age}</span>}
              </span>
            </Line>
          ))}
          {model.more && (
            <Line tab="decisions" onFollow={() => onTab('decisions')}>
              <span className="codev-machine-muted">{model.more}</span>
            </Line>
          )}
        </ul>
      )}
    </Block>
  );
}

/**
 * A figure cell (Spec 2093): the figure, or what is said in its place, muted, with why as its
 * tooltip; a token figure's tooltip splits it by harness and kind.
 */
function FigureCell({ figure }: { figure: OverviewFigure }) {
  return (
    <td className={figure.known ? 'codev-machine-overview__figure' : 'codev-machine-overview__figure codev-machine-muted'} title={figure.title ?? undefined}>
      {figure.text}
    </td>
  );
}

function WorkspacesBlock({ tree, problem, usage, showReadProblems, onGo, onTab }: {
  tree: MachineTree | null;
  problem: ReadProblem | null;
  usage: ReadSnapshot<MachineUsageReport>;
  showReadProblems: boolean;
  onGo: OverviewViewProps['onGo'];
  onTab: OverviewViewProps['onTab'];
}) {
  const model = overviewWorkspaces(tree, problem, formatReadTime, usage);
  const go = (key: string) => onGo({ tab: 'workspaces', key });
  return (
    <Block heading={model.heading} tab="workspaces" onTab={onTab}>
      <Note note={model.note} show={showReadProblems} />
      <Note note={model.usageNote} show={showReadProblems} />
      {model.noneRunning && <p className="codev-machine-empty">No {MACHINE_NOUN.one} is running.</p>}
      {model.asking.length > 0 && (
        <ul className="codev-machine-overview__lines">
          {model.asking.map((line) => (
            <Line key={line.key} tab="workspaces" onFollow={() => go(line.key)}>
              <StateGlyph glyph="asking" label="Asking" />
              <span className="codev-machine-overview__ref">{line.who}</span>
              {line.detail && <span className="codev-machine-asking">{line.detail}</span>}
            </Line>
          ))}
        </ul>
      )}
      {model.rows.length > 0 && (
        <table className="codev-machine-overview__table" aria-label={capitalized(MACHINE_NOUN.many)}>
          <thead>
            <tr>
              <th scope="col">{capitalized(MACHINE_NOUN.one)}</th>
              <th scope="col">Agents</th>
              <th scope="col" className="codev-machine-overview__figure">{model.tokensHeading}</th>
              <th scope="col" className="codev-machine-overview__figure">Your time</th>
            </tr>
          </thead>
          <tbody>
            {model.rows.map((row) => {
              const name = (
                <>
                  <span className="codev-machine-overview__name">{row.name}</span>
                  {row.decisionsChip && <span className="codev-machine-chip" data-tone="attention">{row.decisionsChip}</span>}
                  {row.respondingChip && <span className="codev-machine-chip">{row.respondingChip}</span>}
                  {row.askingChip && <span className="codev-machine-chip" data-tone="attention">{row.askingChip}</span>}
                </>
              );
              const rowKey = row.key;
              const noAgents = row.counts === null || row.counts.architects + row.counts.builders === 0;
              return (
                <tr key={`${row.kind}:${row.path ?? ''}`} data-workspace-row={row.name} data-row-kind={row.kind}>
                  <th scope="row">
                    {rowKey === null
                      ? <span className="codev-machine-overview__cell-text">{name}</span>
                      : <TabLink tab="workspaces" className="codev-machine-overview__cell-link" onFollow={() => go(rowKey)}>{name}</TabLink>}
                  </th>
                  <td className={noAgents ? 'codev-machine-muted' : undefined}>{row.agents}</td>
                  <FigureCell figure={row.tokens} />
                  <FigureCell figure={row.time} />
                </tr>
              );
            })}
          </tbody>
          {model.total && (
            <tfoot>
              <tr data-row-kind="total">
                <th scope="row">All</th>
                <td />
                <FigureCell figure={model.total.tokens} />
                <FigureCell figure={model.total.time} />
              </tr>
            </tfoot>
          )}
        </table>
      )}
      {(model.tokensNote || model.timeNote) && (
        <p className="codev-machine-muted codev-machine-overview__table-note">
          {[model.tokensNote, model.timeNote].filter((part): part is string => part !== null).join(' ')}
        </p>
      )}
    </Block>
  );
}

/** Spec 2093 (R6): the load and memory charts, or what the usage read says in their place. */
function MachineCharts({ usage, showReadProblems }: { usage: ReadSnapshot<MachineUsageReport>; showReadProblems: boolean }) {
  const model = machineChartsView(usage, formatReadTime);
  return (
    <>
      <Note note={model.note} show={showReadProblems} />
      {model.charts !== null && (
        <div className="codev-machine-charts">
          {model.charts.map((chart) => <LoadChart key={chart.key} chart={chart} />)}
        </div>
      )}
    </>
  );
}

function MachineBlock({ input, usage, showReadProblems, onTab }: {
  input: MachineLineInput;
  usage: ReadSnapshot<MachineUsageReport>;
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
        details={<TabLink tab="machine" className="codev-machine-machine__details" onFollow={() => onTab('machine')}>Machine details</TabLink>}
      />
    </Block>
  );
}

const HARNESS_FORMAT: HarnessesFormat = {
  time: formatReadTime,
  day: (epochMs) => new Date(epochMs).toLocaleDateString(undefined, { weekday: 'short' }),
};

/** A quota window's bar: the share used, filled from the left. */
function QuotaBar({ window }: { window: QuotaWindowView }) {
  if (window.fraction === null) return <span className="codev-machine-quota__bar" aria-hidden="true" />;
  return (
    <svg className="codev-machine-quota__bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">
      <rect className="codev-machine-quota__track" x="0" y="0" width="100" height="8" />
      <rect className="codev-machine-quota__fill" data-tone={window.tone} x="0" y="0" width={(window.fraction * 100).toFixed(1)} height="8" />
    </svg>
  );
}

/** Spec 2093 (R7): each installed harness's sign-in, plan, account and quota windows. */
function HarnessesBlock({ input, usage, showReadProblems, onTab }: {
  input: MachineLineInput;
  usage: ReadSnapshot<MachineUsageReport>;
  showReadProblems: boolean;
  onTab: OverviewViewProps['onTab'];
}) {
  const model = harnessesView({
    harnesses: input.reading?.machine.harnesses ?? null,
    harnessesError: input.reading === null ? input.error : null,
    usage,
  }, HARNESS_FORMAT);
  return (
    <Block heading="Harnesses" tab="machine" onTab={onTab}>
      <Note note={model.note} show={showReadProblems} />
      {model.rows.length > 0 && (
        <ul className="codev-machine-harnesses" aria-label="Harnesses">
          {model.rows.map((row) => (
            <li key={row.key} className="codev-machine-harness" data-harness={row.key}>
              <div className="codev-machine-harness__head">
                <span className="codev-machine-harness__name">{row.title}</span>
                <span className="codev-machine-harness__sign-in" data-tone={row.signInTone} title={row.signInDetail ?? undefined}>{row.signIn}</span>
                {row.signInNote && <span className="codev-machine-muted">({row.signInNote})</span>}
                {row.plan && <span>· {row.plan}</span>}
                {row.account && <span className="codev-machine-harness__account">· {row.account}</span>}
                {row.asOf && <span className="codev-machine-muted codev-machine-harness__as-of">{row.asOf}</span>}
              </div>
              {row.quotaNote && <p className="codev-machine-harness__note" data-tone={row.quotaTone}>{row.quotaNote}</p>}
              {row.groups.map((group) => (
                <div key={group.key} className="codev-machine-harness__group">
                  {group.name && <span className="codev-machine-harness__group-name">{group.name}</span>}
                  <ul className="codev-machine-quota" aria-label={group.name ? `${row.title} quota: ${group.name}` : `${row.title} quota`}>
                    {group.windows.map((w) => (
                      <li key={w.key} className="codev-machine-quota__window" data-tone={w.tone}>
                        <span className="codev-machine-quota__label">{w.label}</span>
                        <QuotaBar window={w} />
                        <span className="codev-machine-quota__used">{w.used}</span>
                        {w.reset && <span className="codev-machine-muted">· {w.reset}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {row.others.map((other) => (
                <p key={other.key} className="codev-machine-muted codev-machine-harness__other">
                  {other.text} <span className="codev-machine-harness__as-of">· {other.asOf}</span>
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
      {model.footnote && <p className="codev-machine-muted codev-machine-harnesses__footnote">{model.footnote}</p>}
    </Block>
  );
}

export function OverviewView(props: OverviewViewProps) {
  const { showReadProblems, onGo, onTab } = props;
  return (
    <div className="codev-machine-overview">
      <SectionBoundary name="machine line">
        <MachineBlock input={props.machine} usage={props.usage} showReadProblems={showReadProblems} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name="Attention block">
        <DecisionsBlock list={props.decisions} problem={props.decisionsProblem} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name="Harnesses block">
        <HarnessesBlock input={props.machine} usage={props.usage} showReadProblems={showReadProblems} onTab={onTab} />
      </SectionBoundary>
      <SectionBoundary name={`${capitalized(MACHINE_NOUN.many)} block`}>
        <WorkspacesBlock tree={props.tree} problem={props.agentsProblem} usage={props.usage} showReadProblems={showReadProblems} onGo={onGo} onTab={onTab} />
      </SectionBoundary>
    </div>
  );
}
