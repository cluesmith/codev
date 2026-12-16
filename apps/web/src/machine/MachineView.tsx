/**
 * Spec 2045, Issue #2060: the Tower page's view of the machine, across three of its tabs. Overview (the
 * root's own element) holds the critical lines of the others: the machine, the open decisions, the
 * workspaces (Spec 2093 R0). Decisions holds the Decisions list (R2–R4); Workspaces the tree with
 * its filter, Add and each running workspace's Stop (R5–R8d, Issue #2061), and the footer with the
 * state legend and where the other workspace actions are asked for (R17), and, where the page gives it,
 * the Machine Manager's row (Issue #2376). Both are drawn into the page's own panels for those tabs,
 * through portals, so the three share one set of reads and one clock.
 *
 * The page hands it the machine reading, the cloud status, the peer warnings, which tab is selected,
 * whether the tabs are shown and whether its event stream is up (`MachineInputStore`); the view owns its
 * machine reads (`MachineReads`) and the clock its ages are worded against (`AgeClock`), and tells the
 * page what the Attention tab's label carries (`host.showTabCounts`).
 *
 * Spec 2296: an item a notification led to (`openItem`) opens as a row the Overview sends the person to does,
 * once a decisions read that began after the press has answered; one with no row is said in a line.
 *
 * Each section sits behind its own error boundary, so a section that cannot be drawn says so and
 * the others stay usable: the page is the person's way in to every workspace.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { MachineDecisionsReport } from '@cluesmith/codev-types';
import type { ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { buildDecisionsList, coordinatorQuestionCount, decisionsWaiting, openDecisionCounts, respondingCounts, respondingRequestCount, sameDecisionCounts } from './decisionsList.js';
import type { MachineDecisionsList } from './decisionsList.js';
import { DecisionsPanel } from './DecisionsPanel.js';
import { OverviewView } from './OverviewView.js';
import type { OverviewTab } from './OverviewView.js';
import { machineTabCounts } from './overview.js';
import { ADDED_UNNAMED_TEXT, addRefusedText, stopRefusedText, stopSeenProblem } from './machineActions.js';
import type { OverviewTarget } from './overview.js';
import type { AgeClock } from './ageClock.js';
import type { ExpansionMemory } from './machineExpansion.js';
import type { MachineInputStore, MachineViewHost, WorkspaceLaunch } from './machineInput.js';
import { MACHINE_NOUN } from './machineNoun.js';
import { readProblem, readProblemText } from './machineReads.js';
import type { MachineReads } from './machineReads.js';
import { buildMachineTree, machineRowKey } from './machineTree.js';
import { registrationKey, withoutAnsweredQuestion } from './coordinatorQuestionWords.js';
import { findOpenItem, type ItemAddress } from './openItem.js';
import { MachineTreeSection } from './MachineTreeView.js';
import { formatReadTime, MachineManagerMention, SectionBoundary, StateGlyph } from './MachineParts.js';

/** Issue #2376: `managerHref` is the Machine Manager's page, which the footer links to; null for none. */
function Legend({ managerHref }: { managerHref: string | null }) {
  return (
    <footer className="codev-machine-footer">
      <ul className="codev-machine-legend" aria-label="States">
        <li><StateGlyph glyph="working" label={null} />Working</li>
        <li><StateGlyph glyph="asking" label={null} />Asking</li>
        <li><StateGlyph glyph="idle" label={null} />Idle</li>
        <li><StateGlyph glyph="stopped" label={null} />Stopped</li>
      </ul>
      <p className="codev-machine-footer__ask">To restart or remove a {MACHINE_NOUN.one}, ask <MachineManagerMention href={managerHref} />.</p>
    </footer>
  );
}

/** The page's panels the view draws its Decisions and Workspaces tabs into. */
export interface MachineViewPanels {
  decisions: HTMLElement;
  workspaces: HTMLElement;
}

/** The tabs whose content shows the open decisions: they are read every 2 s while one is shown (R4). */
const DECISIONS_TABS: ReadonlySet<string | null> = new Set(['overview', 'decisions']);

/** Spec 2296: a press on a notification, until its item is landed on or the person leaves the tab. */
interface Press extends ItemAddress {
  /** The decisions as read when it was pressed: they may be older than what the notification is about. */
  held: MachineDecisionsReport | null;
  /** Where the focus was. */
  focus: Element | null;
  /** A read after the press found no such item: the line says so, and a later read that has it opens nothing. */
  missed: boolean;
}

/** `fresh`, or the last one while both hold the same counts, so that what is built from it is not rebuilt. */
function useKeptCounts(fresh: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const [counts, setCounts] = useState(fresh);
  if (counts !== fresh && !sameDecisionCounts(counts, fresh)) setCounts(fresh);
  return counts;
}

export interface MachineViewProps {
  host: MachineViewHost;
  input: MachineInputStore;
  reads: MachineReads;
  clock: AgeClock;
  expansion: ExpansionMemory;
  panels: MachineViewPanels;
  /** Spec 2294: the conversation view's setting, the page's one store, for a session opened on the Attention tab. */
  conversationSetting: ConversationSettingStore;
}

export function MachineView({ host, input, reads, clock, expansion, panels, conversationSetting }: MachineViewProps) {
  const page = useSyncExternalStore(input.subscribe, input.get);
  const state = useSyncExternalStore(reads.subscribe, reads.getState);
  const tick = useSyncExternalStore(clock.subscribe, clock.now);

  // What is shown is said before the reads start, so that the first decisions read is made once.
  const decisionsShown = page.shown && DECISIONS_TABS.has(page.tab);
  useEffect(() => {
    reads.setMachineShown(decisionsShown);
  }, [reads, decisionsShown]);
  // Spec 2093 (R10): the usage read (the Machine charts) runs only while the Overview is shown.
  const overviewShown = page.shown && page.tab === 'overview';
  useEffect(() => {
    reads.setOverviewShown(overviewShown);
  }, [reads, overviewShown]);
  useEffect(() => {
    reads.start();
    return () => reads.stop();
  }, [reads]);

  // Ages and stale states are judged at the latest of the clock's tick and the read's own time, so a
  // fresh answer is never aged against a tick up to half a minute old.
  const agentsNow = Math.max(tick, state.agents.readAt ?? 0);
  const decisionsNow = Math.max(tick, state.decisions.readAt ?? 0);

  // Spec 2388: the registration (`registrationKey`) whose coordinator question was answered on this page.
  // Every part of the view draws from the report without that question while a read still asks under it,
  // so the Attention panel, the Overview and the label lose it together at the answer, and a read from
  // before the answer, or a failed read after it, brings it back to none of them. A new registration's
  // question shows.
  const [answeredUnder, setAnsweredUnder] = useState<string | null>(null);
  const decisions = useMemo(() => {
    const data = state.decisions.data === null ? null : withoutAnsweredQuestion(state.decisions.data, answeredUnder);
    return data === state.decisions.data ? state.decisions : { ...state.decisions, data };
  }, [state.decisions, answeredUnder]);

  // #2250: the decisions read is the 2 s one only while Overview or Attention is shown (R4); elsewhere
  // its last answer can be up to 15 s old (Spec 2294). `/api/machine`, which the page reads on every tab,
  // carries each running workspace's count too. While one of those two tabs is shown and the decisions
  // read has answered since, and its latest read did not fail, it gives the counts (it is the one a
  // ruling re-reads); otherwise whichever of the two answered last does.
  const [whenShown, setWhenShown] = useState({ shown: decisionsShown, readAt: state.decisions.readAt });
  if (whenShown.shown !== decisionsShown) setWhenShown({ shown: decisionsShown, readAt: state.decisions.readAt });
  const answeredWhileShown = decisionsShown && state.decisions.failure === null && state.decisions.readAt !== whenShown.readAt;
  const machineReadAt = page.reading === null ? null : Date.parse(page.reading.readAt);
  const countsFromDecisions = decisions.data !== null
    && (answeredWhileShown || machineReadAt === null || (state.decisions.readAt ?? 0) >= machineReadAt);

  // Each decisions read (every 2 s while shown) is a new object; the counts it gives are kept while
  // they are the same, so the tree is not rebuilt for a read that changed nothing.
  const freshCounts = useMemo(
    () => openDecisionCounts(countsFromDecisions ? decisions.data : null, page.reading?.machine ?? null),
    [countsFromDecisions, decisions.data, page.reading],
  );
  const counts = useKeptCounts(freshCounts);
  // Issue #2295: the requests being answered, from the same read, kept in the same way.
  const freshResponding = useMemo(
    () => respondingCounts(countsFromDecisions ? decisions.data : null, page.reading?.machine ?? null),
    [countsFromDecisions, decisions.data, page.reading],
  );
  const respondingByPath = useKeptCounts(freshResponding);
  const tree = useMemo(
    () => (state.agents.data === null ? null : buildMachineTree({ agents: state.agents.data, openDecisions: counts, responding: respondingByPath, now: agentsNow })),
    [state.agents.data, counts, respondingByPath, agentsNow],
  );
  // The Overview's block and the Decisions label (while the decisions read gives the counts) count the
  // open decisions as last read, without the Decisions tab's ruled document laid over them
  // (deliberately: one list, from the read). A ruling shows in them on the read it starts (`onRuled`
  // below), a moment later.
  const decisionsList = useMemo(
    () => (decisions.data === null ? null : buildDecisionsList(decisions.data, decisionsNow)),
    [decisions.data, decisionsNow],
  );

  // The Attention tab's label carries what is waiting there: the list's number while the decisions read
  // gives the counts, else the sum of the workspaces' counts from `/api/machine` (#2250). Only the
  // decisions read tells what is stuck (Spec 2294), so that number is always its last answer's; so is
  // whether the coordinator question is asked (Spec 2388), which `/api/machine` does not carry: the sum adds it.
  const labelCount = (inList: (list: MachineDecisionsList) => number, byPath: ReadonlyMap<string, number>, besides = 0) =>
    countsFromDecisions ? (decisionsList === null ? 0 : inList(decisionsList)) : [...byPath.values()].reduce((sum, n) => sum + n, besides);
  const tabCounts = machineTabCounts(
    labelCount(decisionsWaiting, counts, coordinatorQuestionCount(decisions.data?.coordinatorQuestion)),
    decisionsList?.stuck.length ?? 0,
    labelCount(respondingRequestCount, respondingByPath),
  );
  useEffect(() => {
    host.showTabCounts({ decisions: tabCounts.decisions, stuck: tabCounts.stuck, responding: tabCounts.responding });
  }, [host, tabCounts.decisions, tabCounts.stuck, tabCounts.responding]);

  // A row the Overview sent the person to, for the visit to its tab: it ends when another tab is selected.
  const seq = useRef(0);
  // `focusIfFree`: a landing that follows an act answered later (Add, Stop, a press whose read was late) takes
  // the focus only if the person has not moved it on meanwhile; a visit from the Overview always takes it.
  const [landing, setLanding] = useState<(OverviewTarget & { seq: number; focusIfFree: boolean }) | null>(null);
  // Issue #2061: a workspace added on this visit to the Workspaces tab: its row's key, whether Tower adopted
  // its directory, and whether a read has shown it running yet (its row is then landed on).
  const [added, setAdded] = useState<{ key: string; adopted: boolean; shown: boolean } | null>(null);
  const [press, setPress] = useState<Press | null>(null);
  const [visitTab, setVisitTab] = useState(page.tab);
  if (page.tab !== visitTab) {
    setVisitTab(page.tab);
    if (landing !== null && page.tab !== landing.tab) setLanding(null);
    if (added !== null) setAdded(null);
    if (press !== null) setPress(null);
  }
  const land = (target: OverviewTarget, focusIfFree = false) => {
    seq.current += 1;
    setLanding({ ...target, seq: seq.current, focusIfFree });
  };
  const go = (target: OverviewTarget) => {
    land(target);
    host.selectTab(target.tab);
  };
  const showTab = (tab: OverviewTab) => host.selectTab(tab);

  // Spec 2296: a press asks for a read of its own, which drops any answer already on its way: that one may be
  // older than the item. The first good read after it decides; one that fails leaves the press waiting.
  const { openItem } = page;
  const pressed = useRef(0);
  useEffect(() => {
    if (openItem === null || openItem.seq === pressed.current) return;
    pressed.current = openItem.seq;
    const { workspace, item } = openItem;
    setPress({ workspace, item, held: reads.getState().decisions.data, focus: document.activeElement, missed: false });
    reads.decisionsChanged();
  }, [openItem, reads]);
  const found = press === null || decisionsList === null || state.decisions.data === null || state.decisions.data === press.held
    ? null
    : findOpenItem(press, state.decisions.data, decisionsList, state.agents.data);
  const foundKey = found?.kind === 'row' ? found.key : null;
  // A file that could not be read has not answered for its items.
  const missing = found !== null && (found.kind === 'gone' || found.kind === 'stopped');
  useEffect(() => {
    if (press === null) return;
    if (foundKey !== null) {
      // After a read that was long in coming the person may be writing elsewhere: the focus then stays there.
      if (!press.missed) land({ tab: 'decisions', key: foundKey }, document.activeElement !== press.focus);
      setPress(null);
    } else if (missing && !press.missed) {
      setPress({ ...press, missed: true });
    }
  }, [press, foundKey, missing]);

  // R13a: with the page's stream down and the latest read reaching nothing, Tower is unreachable:
  // said once on each tab, not by each read.
  const unreachable = state.unreachable !== null && page.streamConnected === false ? state.unreachable : null;
  const agentsProblem = readProblem(state.agents);
  const ide = state.agents.data?.ide ?? null;
  const unreachableNote = unreachable && (
    <p className="codev-machine-note codev-machine-note--error" role="alert">
      Tower cannot be reached: {unreachable.reason}.
      {state.agents.readAt !== null && ` What is shown is as read at ${formatReadTime(state.agents.readAt)}.`}
    </p>
  );

  const startWorkspace = async (path: string) => {
    await host.startWorkspace(path);
    reads.nudge();
  };

  // Add: the route's answer names the workspace by its key, and its row is landed on (open, in view,
  // focused if the focus is still free) once a read shows it running, on this visit only.
  const addWorkspace = async (path: string) => {
    let answer: WorkspaceLaunch;
    try {
      answer = await host.startWorkspace(path);
    } catch (err) {
      throw new Error(addRefusedText(err instanceof Error ? err.message : String(err)));
    }
    reads.nudge();
    if (typeof answer?.workspacePath !== 'string') throw new Error(ADDED_UNNAMED_TEXT);
    if (input.get().tab === 'workspaces') setAdded({ key: machineRowKey.workspace(answer.workspacePath), adopted: answer.adopted === true, shown: false });
  };
  useEffect(() => {
    if (added === null || added.shown || tree === null || !tree.running.some((ws) => ws.key === added.key)) return;
    setAdded({ ...added, shown: true });
    land({ tab: 'workspaces', key: added.key }, true);
  }, [added, tree]);

  // Stop: settled only by the first agents read begun after Tower answered. Seen stopped, its row in
  // the stopped group is landed on; otherwise the promise rejects with the row's line.
  const stopWorkspace = async (path: string) => {
    try {
      await host.stopWorkspace(path);
    } catch (err) {
      throw new Error(stopRefusedText(err instanceof Error ? err.message : String(err)));
    }
    const problem = stopSeenProblem(await reads.readAgentsAgain(), path);
    if (problem !== null) throw new Error(problem);
    if (input.get().tab === 'workspaces') land({ tab: 'workspaces', key: machineRowKey.stoppedWorkspace(path) }, true);
  };

  return (
    <>
      <div className="codev-machine">
        {unreachableNote}
        <div className="codev-machine-body">
          <OverviewView
            decisions={decisionsList}
            decisionsProblem={readProblem(state.decisions)}
            tree={tree}
            agentsProblem={agentsProblem}
            showReadProblems={unreachable === null}
            machine={{ reading: page.reading, error: page.readError, cloud: page.cloud, peers: page.peers }}
            usage={state.usage}
            onGo={go}
            onTab={showTab}
          />
        </div>
      </div>
      {createPortal(
        <div className="codev-machine">
          {unreachableNote}
          <div className="codev-machine-body">
            <SectionBoundary name="Attention list">
              <DecisionsPanel
                snapshot={decisions}
                now={decisionsNow}
                ide={ide}
                onOpenIde={(folder) => host.openIde(folder)}
                onRuled={() => reads.decisionsChanged()}
                onCoordinatorAnswered={(question) => setAnsweredUnder(registrationKey(question.registration))}
                onShowMachineManager={() => host.showMachineManager()}
                conversationSetting={conversationSetting}
                active={page.shown && page.tab === 'decisions'}
                showReadProblem={unreachable === null}
                reveal={landing?.tab === 'decisions' ? landing : null}
                notFound={found !== null && found.kind !== 'row' ? found.text : null}
              />
            </SectionBoundary>
          </div>
        </div>,
        panels.decisions,
      )}
      {createPortal(
        <div className="codev-machine">
          {unreachableNote}
          <div className="codev-machine-body">
            <SectionBoundary name={`${MACHINE_NOUN.one} tree`}>
              <MachineTreeSection
                tree={tree}
                problemText={unreachable === null && agentsProblem ? readProblemText("the machine's agents", agentsProblem, formatReadTime) : null}
                firstReadFailed={agentsProblem?.kind === 'first-failed'}
                showReading={unreachable === null}
                ide={ide}
                memory={expansion}
                onOpenIde={(folder) => host.openIde(folder)}
                onStartWorkspace={startWorkspace}
                onAddWorkspace={addWorkspace}
                onStopWorkspace={stopWorkspace}
                adoptedKey={added?.adopted ? added.key : null}
                reveal={landing?.tab === 'workspaces' ? landing : null}
                machineManager={page.machineManager}
              />
            </SectionBoundary>
            <Legend managerHref={page.machineManager?.href ?? null} />
          </div>
        </div>,
        panels.workspaces,
      )}
    </>
  );
}
