/**
 * Spec 2045 (R2–R4): the Attention tab's one list of everything waiting on the owner on this Tower
 * (the Decisions tab before Spec 2209), and under it the requests being answered (Issue #2295), each row
 * expanding in place to the workspace tab's own card and ruling form.
 *
 * - **By kind** (Spec 2209, D5): operational, tasks, decisions, information, each under its heading
 *   and count, oldest first within it; an empty group is not shown.
 * - **Stuck terminals** (Spec 2294) come above every other group, oldest first, each as the workspace
 *   tab's own card, open as it stands: why, what to do there, and Open. Open shows the agent's session in
 *   place of the list (`StuckSession`), which stays mounted behind it with its drafts, and is put back
 *   where it was scrolled to. The Machine Manager's belongs to no workspace, so it shows only with every
 *   workspace's, and its Open shows its own pane.
 *
 * - **The workspace menu** (Spec 2209, D5), when more than one workspace has something waiting. It is
 *   not remembered: a reload shows everything. It gives way: a row the Overview sends the person to
 *   is shown whatever the menu hid, and a chosen workspace with nothing left shows everything again.
 *
 * - **One draft store per workspace.** Each workspace's items are ruled through that workspace's
 *   host (`./workspace/<enc>/api/decisions/…`) with the tab's own `useRulingState`, held by one
 *   `WorkspaceRulingScope` per workspace. Rows from different workspaces interleave (oldest first),
 *   so a scope renders its cards into its rows' bodies through portals: the card, its form and its
 *   draft live in the component that owns the store, and sit in the page where the row is.
 * - **Held drafts** of every workspace sit at the top of the list, named with their workspace.
 * - **After a ruling** the document the rule route returns stands in for that workspace until the
 *   next read (asked for at once), so the ruled item leaves the list without waiting for it.
 * - A workspace that leaves the read (it stopped) keeps its store, and its unsent drafts are held at
 *   the top with Discard (R3): its items left the list.
 * - **Requests** (Spec 2269): a form at the top sends a request to the `main` of the workspace chosen
 *   in its selector; every running workspace's open requests are rows: the answered ones, which wait on
 *   the owner, in a Requests group above the kind groups, and those being answered in a Responding group
 *   under them all (Issue #2295), each opening in place to the request's card, whose reply and Done go through that
 *   workspace's host and store. The requests an action returns stand in for that workspace's until the
 *   next read (asked for at once), so a sent request shows without waiting for it.
 * - **Tracking** (Spec 2299): the requests the owner set aside, of every running workspace, in a
 *   collapsed group at the end. Their rows are open in it, so opening the group shows each request; one
 *   can be folded. The menu narrows it, and no count takes it in.
 * - **The coordinator question** (Spec 2388) comes first, above the request form, while this Tower asks
 *   it (`CoordinatorQuestion`), and is counted with what waits. It belongs to no workspace, so it shows
 *   only with every workspace's. Once answered here it is hidden at once, and stays hidden while a read
 *   still asks it under the registration just answered (one from before the answer); under another
 *   registration it is a new question.
 *   When Tower could not tell whether it is asked (its cloud config could not be read), a note names
 *   the file and why, first among the read's notes, and every item still shows.
 * - **Where a workspace is** (Issue #2344): one base per workspace (`workspaceBase`, by default under
 *   `baseUrl`) carries its routes (its host, a stuck session's) and every link to it, and the IDE's
 *   availability can be given per workspace (`ideFor`), for a host that embeds these views. The panel
 *   shows no workspace path anywhere: a path is only a map key and an option's value, so such a host
 *   can key workspaces its own way.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChevronRight from 'lucide-react/icons/chevron-right';
import type { DecisionRequests, DecisionsDocument, MachineCoordinatorQuestion, MachineDecisionsReport, MachineDecisionsWorkspace, MachineIdeAvailability } from '@cluesmith/codev-types';
import {
  DECISIONS_FILE_PROBLEM_TEXT,
  DecisionCard,
  DecisionsHostProvider,
  HeldDrafts,
  PendingWord,
  RequestCard,
  RequestForm,
  StuckCard,
  attentionCounts,
  attentionCountsShort,
  isResponding,
  useRequestForm,
  useRulingState,
  waitsOnOwner,
} from '@cluesmith/codev-workspace-views';
import type { DecisionsViewHost, SendRequest } from '@cluesmith/codev-workspace-views';
import type { ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { getAuthHeaders } from '../lib/api.js';
import type { DecisionsEndpoint } from '../lib/api.js';
import { createDecisionsHost } from '../lib/decisionsHost.js';
import { CoordinatorQuestion } from './CoordinatorQuestion.js';
import { registrationKey } from './coordinatorQuestionWords.js';
import {
  COORDINATOR_ROW_KEY,
  buildDecisionsList,
  decisionRef,
  decisionsMenu,
  initialDecisionExpansion,
  listCounts,
  narrowDecisionsList,
  requestRowKey,
  requestTargets,
  rulingInputs,
} from './decisionsList.js';
import type { MachineDecisionRow, MachineDecisionsList, MachineDecisionsNote, MachineRequestRow, MachineStuckRow, RequestTarget } from './decisionsList.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import { readProblem, readProblemText } from './machineReads.js';
import type { ReadSnapshot } from './machineReads.js';
import { sessionOf, StuckSession } from './StuckSession.js';
import type { OpenedSession } from './StuckSession.js';
import { dashboardBase, decisionDashboardTarget, decisionIdeTarget } from './targets.js';
import { formatReadTime, ideAvailability, NEW_TAB, OpenIcons } from './MachineParts.js';

export interface DecisionsPanelProps {
  snapshot: ReadSnapshot<MachineDecisionsReport>;
  /** The time ages are worded against (epoch ms). */
  now: number;
  /** From the agents read, for every workspace unless `ideFor` is given; null before it has answered. */
  ide: MachineIdeAvailability | null;
  onOpenIde: (folder: string) => void;
  /** A ruling was written: read the decisions again at once. */
  onRuled: () => void;
  /**
   * Spec 2388: the coordinator question was answered here. The host takes it out of every read it draws
   * from while the read still asks under that registration (`withoutAnsweredQuestion`), so it goes from
   * this panel, the Overview and the label at once, and a read from before the answer brings it back to
   * none of them. The panel then asks for a read (`onRuled`).
   */
  onCoordinatorAnswered: (question: MachineCoordinatorQuestion) => void;
  /** Spec 2294: show the Machine Manager's pane: the Open of its stuck terminal. */
  onShowMachineManager: () => void;
  /** Spec 2294: the conversation view's setting on this page, for a session opened here. */
  conversationSetting: ConversationSettingStore;
  /** Whether the Attention tab is in view: a session opened here streams its conversation only then. */
  active: boolean;
  /** False while the page says once that Tower cannot be reached: the read's own line is then not repeated. */
  showReadProblem: boolean;
  /** The Tower page's base for workspace routes, ending in `/`; default `./`. */
  baseUrl?: string;
  /**
   * Issue #2344: the base (ending in `/`) of a workspace's routes and of every link to it, by its
   * path: its host and a stuck session's routes, and each row's link. Default:
   * `baseUrl + 'workspace/' + encodeWorkspacePath(path) + '/'` (`dashboardBase`). A stuck session's
   * terminal socket takes only the base's path, on this page's own origin.
   */
  workspaceBase?: (path: string) => string;
  /** Issue #2344: the IDE's availability for the workspace at `path`. Default: `ide`, for every workspace. */
  ideFor?: (path: string) => MachineIdeAvailability | null;
  /**
   * Issue #2060: a row the Overview, or a notification (Spec 2296), sent the person to: it opens, comes into
   * view and takes the focus, once for each `seq`; with `focusIfFree`, only a focus that is nowhere.
   */
  reveal?: { key: string; seq: number; focusIfFree?: boolean } | null;
  /** Spec 2296: why the item a notification led to has no row here; null when nothing is to be said. */
  notFound?: string | null;
}

/** A row with what its card needs beyond the list's model. */
interface PanelRow extends MachineDecisionRow {
  /** Whether its card carries the item's anchor: the first card of its id in its file (`decisionCardKeys`). */
  anchored: boolean;
}

/** What a workspace's actions returned since the report was read, by workspace path. */
interface ReportPatch {
  report: MachineDecisionsReport;
  /** The document a ruling or a question returned. */
  docs: ReadonlyMap<string, DecisionsDocument>;
  /** Spec 2269: the requests a request, a reply, a Done or a Track returned. */
  requests: ReadonlyMap<string, DecisionRequests>;
}

/**
 * The report, with a workspace's open section replaced by the document a ruling returned, and (Spec
 * 2269) its requests by those a request action returned. A requests patch sets the requests and nothing
 * else: a workspace with no file, or one that could not be read, keeps what the read said of its file.
 */
function patchedReport(report: MachineDecisionsReport, patch: Omit<ReportPatch, 'report'>): MachineDecisionsReport {
  if (patch.docs.size === 0 && patch.requests.size === 0) return report;
  return {
    ...report,
    workspaces: report.workspaces.map((ws) => {
      const doc = patch.docs.get(ws.path);
      const requests = patch.requests.get(ws.path);
      let next = ws;
      if (doc) {
        const { ruledMarkdown: _ruled, requests: _requests, stuck: _stuck, ...open } = doc;
        next = { ...next, hasFile: true, filePath: open.path, open, reason: null };
      }
      if (requests) next = { ...next, requests };
      return next;
    }),
  };
}

const NO_PATCH: Omit<ReportPatch, 'report'> = { docs: new Map(), requests: new Map() };

/** The list, each row with whether its card carries the item's anchor. */
type PanelList = Omit<MachineDecisionsList, 'rows' | 'groups'> & {
  rows: PanelRow[];
  groups: Array<Omit<MachineDecisionsList['groups'][number], 'items'> & { items: PanelRow[] }>;
};

function panelList(list: MachineDecisionsList): PanelList {
  // The anchor of an id is its first row listed in its workspace (a ruled first occurrence is not listed).
  const anchorKey = (row: MachineDecisionRow) => JSON.stringify([row.workspacePath, row.item.id]);
  const firstListed = new Map<string, number>();
  for (const row of list.rows) {
    const first = firstListed.get(anchorKey(row));
    if (first === undefined || row.position < first) firstListed.set(anchorKey(row), row.position);
  }
  const panelRow = (row: MachineDecisionRow): PanelRow => ({ ...row, anchored: firstListed.get(anchorKey(row)) === row.position });
  return {
    notes: list.notes,
    requests: list.requests,
    tracked: list.tracked,
    stuck: list.stuck,
    coordinator: list.coordinator,
    rows: list.rows.map(panelRow),
    groups: list.groups.map((group) => ({ ...group, items: group.items.map(panelRow) })),
  };
}

/** Stable ref callbacks that record where each keyed element is, for the portals. */
function useSlots() {
  const [slots, setSlots] = useState<ReadonlyMap<string, HTMLElement>>(() => new Map());
  const callbacks = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const refFor = useCallback((key: string) => {
    let callback = callbacks.current.get(key);
    if (!callback) {
      const own: (element: HTMLElement | null) => void = (element) => {
        // A row that is gone drops its callback, so the map holds only rows on screen. (Only its own:
        // a later callback for the same key, made after this one was let go, stays.)
        if (element === null && callbacks.current.get(key) === own) callbacks.current.delete(key);
        setSlots((prev) => {
          if (element === null) {
            if (!prev.has(key)) return prev;
            const next = new Map(prev);
            next.delete(key);
            return next;
          }
          return prev.get(key) === element ? prev : new Map(prev).set(key, element);
        });
      };
      callback = own;
      callbacks.current.set(key, callback);
    }
    return callback;
  }, []);
  return { slots, refFor };
}

function WorkspaceRulingScope({ path, name, workspace, host, rows, requestRows, trackedRows, expanded, slots, heldSlot, onTrackedFocus, onDocument, onRequests, onHolds }: {
  path: string;
  name: string;
  /** Its entry in the latest read; null after it left the read (it stopped). */
  workspace: MachineDecisionsWorkspace | null;
  host: DecisionsViewHost;
  rows: readonly PanelRow[];
  /** Spec 2269: its open requests' rows. */
  requestRows: readonly MachineRequestRow[];
  /** Spec 2299: its tracked requests' rows; each shows its card wherever its row gives it a place, which a folded one does not. */
  trackedRows: readonly MachineRequestRow[];
  expanded: ReadonlySet<string>;
  slots: ReadonlyMap<string, HTMLElement>;
  heldSlot: HTMLElement | undefined;
  /** Spec 2299: the owner is at work in a tracked request's card. */
  onTrackedFocus: (row: MachineRequestRow) => void;
  onDocument: (doc: DecisionsDocument) => void;
  /** Spec 2269: the requests a reply, a Done or a Track returned. */
  onRequests: (requests: DecisionRequests) => void;
  /** #2244: whether this workspace holds a draft, question or reply at the top of the list. */
  onHolds: (path: string, holds: boolean) => void;
}) {
  const inputs = rulingInputs(workspace);
  const store = useRulingState(inputs.doc, inputs.gone, host, onDocument, { requests: inputs.requests, onRequests });
  const holds = store.ruling.held.length > 0;
  // Before paint: the list above must never show "Nothing needs your attention." beside a held card, even for a frame.
  useLayoutEffect(() => {
    onHolds(path, holds);
    return () => onHolds(path, false);
  }, [path, holds, onHolds]);
  return (
    <DecisionsHostProvider host={host}>
      {heldSlot && (store.ruling.held.length > 0 || store.ruling.sentWithRuling.length > 0) && createPortal(
        <HeldDrafts
          held={store.ruling.held}
          domId={store.heldDomId}
          onDiscard={store.onDiscard}
          send={store.heldSend}
          sent={store.ruling.sentWithRuling}
          scope={name}
        />,
        heldSlot,
      )}
      {rows.map((row) => {
        const slot = expanded.has(row.key) ? slots.get(row.key) : undefined;
        if (!slot) return null;
        return createPortal(
          <DecisionCard item={row.item} ruling={store.ruling} handlers={store.handlers} scope={path} anchored={row.anchored} />,
          slot,
          row.key,
        );
      })}
      {requestRows.map((row) => {
        const slot = expanded.has(row.key) ? slots.get(row.key) : undefined;
        if (!slot) return null;
        return createPortal(
          <RequestCard request={row.request} to={inputs.requests?.to ?? null} ruling={store.ruling} handlers={store.handlers} />,
          slot,
          row.key,
        );
      })}
      {trackedRows.map((row) => {
        const slot = slots.get(row.key);
        if (!slot) return null;
        return createPortal(
          <div onFocus={() => onTrackedFocus(row)}>
            <RequestCard request={row.request} to={inputs.requests?.to ?? null} ruling={store.ruling} handlers={store.handlers} aside />
          </div>,
          slot,
          row.key,
        );
      })}
    </DecisionsHostProvider>
  );
}

function DecisionRowView({ row, expanded, onToggle, bodyRef, base, ide, onOpenIde }: {
  row: PanelRow;
  expanded: boolean;
  onToggle: () => void;
  bodyRef: (element: HTMLElement | null) => void;
  /** Its workspace's base. */
  base: string;
  /** Its workspace's IDE availability. */
  ide: MachineIdeAvailability;
  onOpenIde: (folder: string) => void;
}) {
  const bodyId = useId();
  const ref = decisionRef(row);
  // An open row shows its questions themselves.
  const asked = expanded ? null : row.asked;
  const dashboard = decisionDashboardTarget({ workspaceName: row.workspaceName, itemId: row.item.id }, base);
  return (
    <li className="codev-machine-decision" data-row-key={row.key} data-expanded={expanded ? 'true' : undefined}>
      <div className="codev-machine-decision__row">
        <button
          type="button"
          className="codev-machine-chevron"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          aria-label={`${expanded ? 'Hide' : 'Show'} ${ref}`}
          onClick={onToggle}
        >
          <ChevronRight aria-hidden="true" focusable="false" size={14} />
        </button>
        <div className="codev-machine-decision__main">
          <a className="codev-machine-decision__ref" href={dashboard.href} {...NEW_TAB} title={dashboard.label}>{ref}</a>
          {/* The question opens the row too, for a pointer; the button before it is the control. */}
          <span className="codev-machine-decision__question" onClick={onToggle}>{row.item.question}</span>
          <span className="codev-machine-decision__meta">
            {row.recommendation && <span className="codev-machine-muted codev-machine-nowrap">{row.recommendation}</span>}
            {row.age && <span className="codev-machine-muted codev-machine-nowrap">{row.age}</span>}
            {asked && (
              <span className={asked === 'answered' ? 'codev-machine-decision__answered' : 'codev-machine-muted'}>
                {row.pending === null ? asked : <PendingWord itemId={row.item.id} number={row.pending} label={asked} />}
              </span>
            )}
          </span>
        </div>
        <OpenIcons
          dashboard={dashboard}
          ide={decisionIdeTarget({ workspacePath: row.workspacePath, workspaceName: row.workspaceName }, ide)}
          onOpenIde={onOpenIde}
        />
      </div>
      {expanded && <div id={bodyId} className="codev-machine-decision__body" ref={bodyRef} />}
    </li>
  );
}

/**
 * Spec 2269: one of the owner's requests, open or tracked: its workspace, the first line of its first words, its
 * age and where it stands (the pending word while main has it, as an item's row shows a question, and
 * beside it that main is responding, Issue #2295).
 * It opens in place to the request's card.
 */
function RequestRowView({ row, expanded, onToggle, bodyRef, base, ide, onOpenIde }: {
  row: MachineRequestRow;
  expanded: boolean;
  onToggle: () => void;
  bodyRef: (element: HTMLElement | null) => void;
  /** Its workspace's base. */
  base: string;
  /** Its workspace's IDE availability. */
  ide: MachineIdeAvailability;
  onOpenIde: (folder: string) => void;
}) {
  const bodyId = useId();
  // An open row shows its thread itself.
  const state = expanded ? null : row.state;
  const dashboard = decisionDashboardTarget({ workspaceName: row.workspaceName, itemId: '' }, base);
  return (
    <li className="codev-machine-decision codev-machine-request" data-row-key={row.key} data-expanded={expanded ? 'true' : undefined}>
      <div className="codev-machine-decision__row">
        <button
          type="button"
          className="codev-machine-chevron"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          aria-label={`${expanded ? 'Hide' : 'Show'} ${row.workspaceName}'s request: ${row.title}`}
          onClick={onToggle}
        >
          <ChevronRight aria-hidden="true" focusable="false" size={14} />
        </button>
        <div className="codev-machine-decision__main">
          <a className="codev-machine-decision__ref" href={dashboard.href} {...NEW_TAB} title={dashboard.label}>{row.workspaceName}</a>
          {/* The words open the row too, for a pointer; the button before it is the control. */}
          <span className="codev-machine-decision__question" onClick={onToggle}>{row.title}</span>
          <span className="codev-machine-decision__meta">
            {row.age && <span className="codev-machine-muted codev-machine-nowrap">{row.age}</span>}
            {state && (
              <span className={state === 'answered' ? 'codev-machine-decision__answered' : 'codev-machine-muted'}>
                {row.pending === null ? state : <PendingWord itemId={row.request.id} number={row.pending} label={state} showLabel />}
              </span>
            )}
          </span>
        </div>
        <OpenIcons
          dashboard={dashboard}
          ide={decisionIdeTarget({ workspacePath: row.workspacePath, workspaceName: row.workspaceName }, ide)}
          onOpenIde={onOpenIde}
        />
      </div>
      {expanded && <div id={bodyId} className="codev-machine-decision__body" ref={bodyRef} />}
    </li>
  );
}

/**
 * Spec 2269: the request form, with the workspace to send to chosen in its label. It offers the running
 * workspaces whose `main` is registered: one is chosen already; of several, none is until the owner
 * picks one, and Send waits for that, so a request never goes to a workspace the owner did not pick.
 * With none it is one line saying so.
 */
function LandingRequestForm({ targets, send }: { targets: readonly RequestTarget[]; send: SendRequest }) {
  const form = useRequestForm(send);
  const [picked, setPicked] = useState<string | null>(null);
  if (targets.length === 0) {
    return <p className="decisions-ask-none decisions-request-none codev-machine-decisions__form">No running {MACHINE_NOUN.one} has a main architect.</p>;
  }
  const only = targets.length === 1 ? targets[0] : null;
  // A choice whose workspace stopped, or lost its main, is no choice: Send waits for another.
  const target = only ?? targets.find((t) => t.path === picked) ?? null;
  const selector = (
    <select
      className="codev-machine-filter__input codev-machine-decisions__target"
      aria-label={`${capitalized(MACHINE_NOUN.one)} to ask`}
      value={target?.path ?? ''}
      disabled={form.sending}
      onChange={(event) => setPicked(event.target.value === '' ? null : event.target.value)}
    >
      {only === null && <option value="">Choose a {MACHINE_NOUN.one}</option>}
      {targets.map((t) => <option key={t.path} value={t.path}>{t.name}</option>)}
    </select>
  );
  return (
    <div className="codev-machine-decisions__form">
      <RequestForm workspaceName={target?.name ?? null} to="main" target={target?.path ?? null} form={form} selector={selector} />
    </div>
  );
}

/** Spec 2294: the stuck terminals as a group of their own, oldest first, with how many; nothing for none. */
function StuckGroup({ rows, onShowMachineManager, onOpenSession }: {
  rows: readonly MachineStuckRow[];
  onShowMachineManager: () => void;
  onOpenSession: (row: MachineStuckRow) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="codev-machine-decisions__group" data-kind="stuck" role="group" aria-label="Stuck">
      <h3 className="codev-machine-decisions__group-heading">
        Stuck
        <span className="codev-machine-decisions__group-count">{rows.length}</span>
      </h3>
      <ul className="codev-machine-decisions__stuck">
        {rows.map((row) => (
          <li key={row.key} data-row-key={row.key}>
            <StuckCard
              terminal={row.terminal}
              name={row.name}
              scope={row.workspacePath ?? ''}
              onOpen={row.workspacePath === null ? onShowMachineManager : () => onOpenSession(row)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What is scrolled around `element`, and how far: the nearest element that is, or null at the top. */
function scrolledAround(element: HTMLElement | null): { scroller: HTMLElement; top: number } | null {
  for (let at = element; at !== null; at = at.parentElement) {
    if (at.scrollTop > 0) return { scroller: at, top: at.scrollTop };
  }
  return null;
}

function NoteLine({ note }: { note: MachineDecisionsNote }) {
  // Spec 2388: Tower could not tell whether the coordinator question is asked; the file, and why.
  if (note.kind === 'coordinator-unknown') {
    return (
      <p className="codev-machine-note" role="note">
        <span className="codev-machine-note__scope">Coordinator question:</span>{' '}
        not known, since {note.file} could not be read: {note.reason}
      </p>
    );
  }
  return (
    <p className="codev-machine-note" role="note">
      <span className="codev-machine-note__scope">{note.workspaceName}:</span>{' '}
      {note.kind === 'unreadable'
        ? <>its Decisions file could not be read: {note.reason}</>
        : DECISIONS_FILE_PROBLEM_TEXT[note.problem]}
    </p>
  );
}

export function DecisionsPanel({ snapshot, now, ide, onOpenIde, onRuled, onCoordinatorAnswered, onShowMachineManager, conversationSetting, active, showReadProblem, baseUrl = './', workspaceBase, ideFor, reveal = null, notFound = null }: DecisionsPanelProps) {
  const headingId = useId();
  const menuId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const report = snapshot.data;

  // After a ruling, the returned document for that workspace, and after a request action its returned
  // requests (Spec 2269), until the next read replaces the report.
  const [patch, setPatch] = useState<ReportPatch | null>(null);
  const effective = useMemo(
    () => (report === null ? null : patchedReport(report, patch?.report === report ? patch : NO_PATCH)),
    [report, patch],
  );
  const list = useMemo(() => (effective === null ? null : buildDecisionsList(effective, now)), [effective, now]);
  const view = useMemo(() => (list === null ? null : panelList(list)), [list]);
  const menu = useMemo(() => (list === null ? [] : decisionsMenu(list)), [list]);
  const targets = useMemo(() => (effective === null ? null : requestTargets(effective)), [effective]);

  // The workspace menu's choice; null for every workspace. Not remembered: a reload clears it. Once the
  // chosen workspace has nothing left (or the menu is gone), everything shows again.
  const [chosen, setChosen] = useState<string | null>(null);
  if (chosen !== null && list !== null && !menu.some((ws) => ws.path === chosen)) setChosen(null);
  const shown = useMemo(() => (list === null ? null : panelList(narrowDecisionsList(list, chosen))), [list, chosen]);

  // #2244: the workspaces holding something at the top: while any does, the list never says nothing needs attention.
  const [holding, setHolding] = useState<ReadonlySet<string>>(() => new Set());
  const onHolds = useCallback((path: string, holds: boolean) => setHolding((prev) => {
    if (prev.has(path) === holds) return prev;
    const next = new Set(prev);
    if (holds) next.add(path);
    else next.delete(path);
    return next;
  }), []);

  // Every workspace seen while the page is open, so a store outlives its workspace's absence from a read.
  const [known, setKnown] = useState<ReadonlyMap<string, string>>(() => new Map());
  const unseen = (report?.workspaces ?? []).filter((ws) => known.get(ws.path) !== ws.name);
  if (unseen.length > 0) {
    const next = new Map(known);
    for (const ws of unseen) next.set(ws.path, ws.name);
    setKnown(next);
  }

  // The first row is open when the first list with items holds one (R3), so a lone decision arriving
  // on an empty list opens; after that, what the person opens.
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null);
  if (expanded === null && view !== null && view.rows.length + view.requests.length > 0) setExpanded(initialDecisionExpansion(view));
  // Spec 2299: a tracked request's row is open in its group unless it was folded.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  // A row the Overview sent the person to opens, beside what is open already.
  const [revealed, setRevealed] = useState<DecisionsPanelProps['reveal']>(null);
  // Spec 2294: the session opened from the Stuck group, in place of the list; a reload forgets it.
  const [session, setSession] = useState<OpenedSession | null>(null);
  if (reveal !== null && reveal.seq !== revealed?.seq) {
    setRevealed(reveal);
    // The person chose a row of the list: the list is shown.
    setSession(null);
    setExpanded((prev) => new Set(prev ?? []).add(reveal.key));
    // Spec 2299: a tracked request's row is open unless it was folded.
    setFolded((prev) => (prev.has(reveal.key) ? new Set([...prev].filter((key) => key !== reveal.key)) : prev));
    // The menu gives way to a row it hid, and to the coordinator question, which is in no workspace.
    const target = [...(view?.rows ?? []), ...(view?.requests ?? []), ...(view?.tracked ?? []), ...(view?.stuck ?? [])].find((row) => row.key === reveal.key);
    if (target !== undefined && chosen !== null && target.workspacePath !== chosen) setChosen(null);
    if (reveal.key === COORDINATOR_ROW_KEY && chosen !== null) setChosen(null);
  }
  // Spec 2296: a press for an item with no row shows the list too, whose top says why.
  const [saidNotFound, setSaidNotFound] = useState<string | null>(null);
  if (notFound !== saidNotFound) {
    setSaidNotFound(notFound);
    if (notFound !== null) setSession(null);
  }
  useEffect(() => {
    if (!revealed) return;
    const row = [...sectionRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []]
      .find((element) => element.dataset.rowKey === revealed.key);
    // An item ruled or gone since the Overview listed it: the tab alone is shown.
    if (!row) return;
    // Spec 2299: the Tracking group is shut until opened; a row in it that the person is sent to opens it.
    const group = row.closest('details');
    if (group !== null && !group.open) group.open = true;
    row.scrollIntoView({ block: 'start' });
    const { activeElement, body } = document;
    if (revealed.focusIfFree && activeElement !== null && activeElement !== body) return;
    // Spec 2388: the coordinator question takes the focus itself; its first press is Allow…, which only asks again.
    // It is ringed while it holds that focus, as a stuck terminal's card is: a script's focus is not reliably visible.
    if (revealed.key === COORDINATOR_ROW_KEY) {
      row.setAttribute('data-linked', '');
      row.addEventListener('blur', () => row.removeAttribute('data-linked'), { once: true });
      row.focus({ preventScroll: true });
      return;
    }
    const control = row.querySelector<HTMLElement>('.codev-machine-chevron');
    if (control !== null) {
      control.focus({ preventScroll: true });
      return;
    }
    // Spec 2294: a stuck terminal's card opens nothing: it is ringed itself, as the workspace tab rings a linked card.
    const card = row.querySelector<HTMLElement>('.decisions-card');
    if (card === null) return;
    card.setAttribute('data-linked', '');
    card.addEventListener('blur', () => card.removeAttribute('data-linked'), { once: true });
    card.focus({ preventScroll: true });
  }, [revealed]);
  // The line is at the list's top, which the person may have scrolled away from. It does not take the focus.
  const notFoundRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notFound !== null) notFoundRef.current?.scrollIntoView({ block: 'center' });
  }, [notFound]);
  // The list as the person left it for a session: where it was scrolled to, and the row they opened.
  const left = useRef<{ key: string; scrolled: ReturnType<typeof scrolledAround> } | null>(null);
  const openSession = (row: MachineStuckRow) => {
    const opened = sessionOf(row);
    if (opened === null) return;
    left.current = { key: row.key, scrolled: scrolledAround(sectionRef.current) };
    setSession(opened);
  };
  useLayoutEffect(() => {
    const was = left.current;
    if (session !== null || was === null) return;
    left.current = null;
    if (was.scrolled !== null) was.scrolled.scroller.scrollTop = was.scrolled.top;
    // Back on the Open that was pressed, or on the list when its row has gone.
    const row = [...sectionRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []].find((element) => element.dataset.rowKey === was.key);
    (row?.querySelector<HTMLElement>('button') ?? sectionRef.current)?.focus({ preventScroll: true });
  }, [session]);
  const open = expanded ?? new Set<string>();
  const toggled = (keys: ReadonlySet<string> | null, key: string) => {
    const next = new Set(keys ?? []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const toggle = (key: string) => setExpanded((prev) => toggled(prev, key));
  // One the owner is at work in opens in the list too when an answer brings it back, so a reply being typed goes on there.
  const onTrackedFocus = useCallback((row: MachineRequestRow) => {
    setExpanded((prev) => new Set(prev ?? []).add(requestRowKey('open', row.workspacePath, row.request.id)));
  }, []);

  // One host per workspace, kept: the card keys its effects on its host. Kept by its base, so a
  // workspace whose base changes gets a host on its new routes.
  const baseFor = useCallback((path: string) => (workspaceBase ? workspaceBase(path) : dashboardBase(path, baseUrl)), [workspaceBase, baseUrl]);
  const hosts = useRef(new Map<string, DecisionsViewHost>());
  const hostFor = useCallback((path: string) => {
    const base = baseFor(path);
    let host = hosts.current.get(base);
    if (!host) {
      host = createDecisionsHost(base, getAuthHeaders);
      hosts.current.set(base, host);
    }
    return host;
  }, [baseFor]);

  const reportRef = useRef(report);
  reportRef.current = report;
  const onRuledRef = useRef(onRuled);
  onRuledRef.current = onRuled;
  const documentCallbacks = useRef(new Map<string, (doc: DecisionsDocument) => void>());
  const onDocumentFor = (path: string) => {
    let callback = documentCallbacks.current.get(path);
    if (!callback) {
      callback = (doc) => {
        const current = reportRef.current;
        if (current !== null) {
          setPatch((prev) => {
            const kept = prev?.report === current ? prev : NO_PATCH;
            return { report: current, docs: new Map(kept.docs).set(path, doc), requests: kept.requests };
          });
        }
        onRuledRef.current();
      };
      documentCallbacks.current.set(path, callback);
    }
    return callback;
  };
  // Spec 2269: the requests a request, a reply, a Done or a Track returned, for that workspace alone.
  const requestsCallbacks = useRef(new Map<string, (requests: DecisionRequests) => void>());
  const onRequestsFor = useCallback((path: string) => {
    let callback = requestsCallbacks.current.get(path);
    if (!callback) {
      callback = (requests) => {
        const current = reportRef.current;
        if (current !== null) {
          setPatch((prev) => {
            const kept = prev?.report === current ? prev : NO_PATCH;
            return { report: current, docs: kept.docs, requests: new Map(kept.requests).set(path, requests) };
          });
        }
        onRuledRef.current();
      };
      requestsCallbacks.current.set(path, callback);
    }
    return callback;
  }, []);
  // Spec 2388: the coordinator question is answered at Tower's own routes, under the page's base, with the pane's key.
  const towerEndpoint = useMemo<DecisionsEndpoint>(() => ({ base: baseUrl, authHeaders: getAuthHeaders }), [baseUrl]);
  const onCoordinatorAnsweredRef = useRef(onCoordinatorAnswered);
  onCoordinatorAnsweredRef.current = onCoordinatorAnswered;
  const answered = useCallback((question: MachineCoordinatorQuestion) => {
    // The host stops asking under that registration everywhere it draws the report, this panel included.
    onCoordinatorAnsweredRef.current(question);
    // The block is gone: the focus stays in the section rather than on nothing.
    sectionRef.current?.focus({ preventScroll: true });
    onRuledRef.current();
  }, []);

  // Spec 2269: the form's request goes to the chosen workspace's main through that workspace's host.
  const sendRequest = useCallback<SendRequest>(async (path, body) => {
    const host = hostFor(path);
    if (!host.sendRequest) throw new Error('this page sends no requests');
    const result = await host.sendRequest(body);
    if (result.kind === 'requests') onRequestsFor(path)(result.requests);
    return result;
  }, [hostFor, onRequestsFor]);

  // Issue #2295: what waits, and what is being answered, in the whole list.
  const counts = view === null ? null : listCounts(view);
  const countsText = counts && attentionCounts(counts);

  const { slots, refFor } = useSlots();
  const problem = readProblem(snapshot);
  const ideOf = (path: string) => ideAvailability(path, ide, ideFor);
  const byName = [...known.entries()].sort(([pathA, a], [pathB, b]) => a.localeCompare(b) || pathA.localeCompare(pathB));
  const workspaces = new Map((effective?.workspaces ?? []).map((ws) => [ws.path, ws]));
  /** Spec 2269: some of the requests as a group of their own, with how many; nothing for none. */
  const requestGroup = (kind: string, heading: string, rows: readonly MachineRequestRow[]) => rows.length > 0 && (
    <div className="codev-machine-decisions__group" data-kind={kind} role="group" aria-label={heading}>
      <h3 className="codev-machine-decisions__group-heading">
        {heading}
        <span className="codev-machine-decisions__group-count">{rows.length}</span>
      </h3>
      <ul className="codev-machine-decisions__list">
        {rows.map((row) => (
          <RequestRowView
            key={row.key}
            row={row}
            expanded={open.has(row.key)}
            onToggle={() => toggle(row.key)}
            bodyRef={refFor(row.key)}
            base={baseFor(row.workspacePath)}
            ide={ideOf(row.workspacePath)}
            onOpenIde={onOpenIde}
          />
        ))}
      </ul>
    </div>
  );

  return (
    <>
    {session !== null && (
      <StuckSession
        key={`${session.key} ${session.terminalId}`}
        opened={session}
        row={view?.stuck.find((row) => row.key === session.key) ?? null}
        base={baseFor(session.workspacePath)}
        settingStore={conversationSetting}
        active={active}
        onBack={() => setSession(null)}
      />
    )}
    <section className="codev-machine-decisions" aria-labelledby={headingId} ref={sectionRef} tabIndex={-1} hidden={session !== null}>
      <header className="codev-machine-decisions__header">
        <h2 id={headingId} className="codev-machine-heading">Attention</h2>
        {countsText && <span className="codev-machine-decisions__count">· {countsText}</span>}
        <span className="codev-machine-muted codev-machine-decisions__about">by kind, oldest first</span>
      </header>
      <div aria-live="polite">
        {notFound !== null && <p ref={notFoundRef} className="codev-machine-note">{notFound}</p>}
      </div>
      {/* Spec 2388: above everything else on the tab; another registration or coordinator is a new block, never a half-confirmed one. */}
      {shown?.coordinator && (
        <CoordinatorQuestion
          key={`${registrationKey(shown.coordinator.registration)} ${shown.coordinator.towerId}`}
          question={shown.coordinator}
          endpoint={towerEndpoint}
          onAnswered={answered}
        />
      )}
      {targets && <LandingRequestForm targets={targets} send={sendRequest} />}
      {menu.length > 0 && counts && (
        <div className="codev-machine-decisions__menu">
          <label className="codev-machine-filter" htmlFor={menuId}>
            <span className="codev-machine-muted">{capitalized(MACHINE_NOUN.one)}</span>
            <select
              id={menuId}
              className="codev-machine-filter__input"
              value={chosen ?? ''}
              onChange={(event) => setChosen(event.target.value === '' ? null : event.target.value)}
            >
              <option value="">All {MACHINE_NOUN.many} ({attentionCountsShort(counts) ?? 0})</option>
              {/* A workspace with only tracked requests is offered, and counts nothing. */}
              {menu.map((ws) => <option key={ws.path} value={ws.path}>{ws.name} ({attentionCountsShort(ws) ?? 0})</option>)}
            </select>
          </label>
        </div>
      )}
      {showReadProblem && problem && (
        <p className="codev-machine-note" role={problem.kind === 'first-failed' ? 'alert' : 'status'}>
          {readProblemText('what waits on you', problem, formatReadTime)}
        </p>
      )}
      {view === null && problem === null && showReadProblem && <p className="codev-machine-note">Reading what waits on you…</p>}
      {byName.map(([path]) => <div key={path} className="codev-machine-decisions__held" ref={refFor(`held:${path}`)} />)}
      {view && view.notes.map((note) => <NoteLine key={note.key} note={note} />)}
      {view && view.rows.length === 0 && view.requests.length === 0 && view.stuck.length === 0 && view.coordinator === null && holding.size === 0 && (
        <p className="codev-machine-empty">Nothing needs your attention.</p>
      )}
      {/* Spec 2294: above everything that waits: an agent is stopped until someone acts. */}
      {shown && <StuckGroup rows={shown.stuck} onShowMachineManager={onShowMachineManager} onOpenSession={openSession} />}
      {/* Issue #2295: what needs the owner comes first; the requests being answered come after all of it. */}
      {shown && requestGroup('requests', 'Requests', shown.requests.filter(waitsOnOwner))}
      {shown && shown.groups.map((group) => (
        <div key={group.kind} className="codev-machine-decisions__group" data-kind={group.kind} role="group" aria-label={group.heading}>
          <h3 className="codev-machine-decisions__group-heading">
            {group.heading}
            <span className="codev-machine-decisions__group-count">{group.items.length}</span>
          </h3>
          <ul className="codev-machine-decisions__list">
            {group.items.map((row) => (
              <DecisionRowView
                key={row.key}
                row={row}
                expanded={open.has(row.key)}
                onToggle={() => toggle(row.key)}
                bodyRef={refFor(row.key)}
                base={baseFor(row.workspacePath)}
                ide={ideOf(row.workspacePath)}
                onOpenIde={onOpenIde}
              />
            ))}
          </ul>
        </div>
      ))}
      {shown && requestGroup('responding', 'Responding', shown.requests.filter(isResponding))}
      {shown && shown.tracked.length > 0 && (
        <details className="codev-machine-decisions__tracking">
          <summary className="codev-machine-decisions__group-heading">
            Tracking <span className="codev-machine-decisions__group-count">{shown.tracked.length}</span>
          </summary>
          <ul className="codev-machine-decisions__list">
            {shown.tracked.map((row) => (
              <RequestRowView
                key={row.key}
                row={row}
                expanded={!folded.has(row.key)}
                onToggle={() => setFolded((prev) => toggled(prev, row.key))}
                bodyRef={refFor(row.key)}
                base={baseFor(row.workspacePath)}
                ide={ideOf(row.workspacePath)}
                onOpenIde={onOpenIde}
              />
            ))}
          </ul>
        </details>
      )}
      {byName.map(([path, name]) => (
        <WorkspaceRulingScope
          key={path}
          path={path}
          name={name}
          workspace={workspaces.get(path) ?? null}
          host={hostFor(path)}
          rows={view?.rows.filter((row) => row.workspacePath === path) ?? []}
          requestRows={view?.requests.filter((row) => row.workspacePath === path) ?? []}
          trackedRows={view?.tracked.filter((row) => row.workspacePath === path) ?? []}
          expanded={open}
          slots={slots}
          heldSlot={slots.get(`held:${path}`)}
          onTrackedFocus={onTrackedFocus}
          onDocument={onDocumentFor(path)}
          onRequests={onRequestsFor(path)}
          onHolds={onHolds}
        />
      ))}
    </section>
    </>
  );
}
