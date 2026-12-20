/**
 * Spec 2045 (R2–R4): the Attention tab's one list of everything waiting on the owner on this Tower
 * (the Decisions tab before Spec 2209), and under it the requests being answered (Issue #2295), each row
 * expanding in place to the workspace tab's own card and ruling form.
 *
 * - **By kind** (Spec 2209, D5): operational, tasks, decisions, information, each under its heading
 *   and count, oldest first within it; an empty group is not shown.
 * - **Stuck terminals** (Spec 2294) come above every other group, oldest first, each as the workspace
 *   tab's own card, open as it stands: why, what to do there, and Open. Open unfolds the agent's session
 *   under its card (`StuckSession`, Issue #2401), one at a time, and the button reads Close. The person
 *   folds it, nothing else does: a new read, the menu or a press elsewhere leaves it open, its card where
 *   it was when opened, saying what became of it, and the page holding still around it. The Machine
 *   Manager's belongs to no workspace, so it shows only with every workspace's, and its Open shows its own pane.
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
 * - **After a ruling is done** (Issue #2431), whichever workspace's: one polite line under the heading,
 *   what went and how many still wait in the whole list, and, if the focus was in its card or nowhere,
 *   the next decision row takes it: its card when open, else its toggle; with none, the list.
 * - **A decision row's card** (Issue #2431): Esc in it closes the row, keeping the draft, and puts the
 *   focus on the row's toggle; a closed row whose card holds the owner's unsent ruling says `Not sent`.
 * - **Requests** (Spec 2269): a form at the top sends a request to the `main` of the workspace chosen
 *   in its selector; every running workspace's open requests are rows: the answered ones, which wait on
 *   the owner, in a Requests group above the kind groups, and those being answered in a Responding group
 *   under them all (Issue #2295), each opening in place to the request's card, whose reply and Done go through that
 *   workspace's host and store. The requests an action returns stand in for that workspace's until the
 *   next read (asked for at once), so a sent request shows without waiting for it.
 * - **Tracking** (Spec 2299): the requests the owner set aside, of every running workspace, in a
 *   collapsed group at the end. Their rows are open in it, so opening the group shows each request; one
 *   can be folded. The menu narrows it, and no count takes it in.
 * - **On ice** (Spec 2496): the items the owner put on ice, of every running workspace, in a collapsed
 *   group directly above Tracking, each row saying since and until when, with Bring back, and opening to
 *   the item's card. The menu narrows it, and no count takes it in. **Put on ice…** in the header puts
 *   several of one workspace's open items on ice at once: the menu's workspace, or one chosen in its dialog.
 * - **Where a workspace is** (Issue #2344): one base per workspace (`workspaceBase`, by default under
 *   `baseUrl`) carries its routes (its host, a stuck session's) and every link to it, and the IDE's
 *   availability can be given per workspace (`ideFor`), for a host that embeds these views. The panel
 *   shows no workspace path anywhere: a path is only a map key and an option's value, so such a host
 *   can key workspaces its own way.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import ChevronRight from 'lucide-react/icons/chevron-right';
import type { DecisionRequests, DecisionsDocument, MachineDecisionsReport, MachineDecisionsWorkspace, MachineIdeAvailability } from '@cluesmith/codev-types';
import {
  decisionsFileProblemText,
  DecisionCard,
  DecisionsHostProvider,
  FollowupDetails,
  HeldDrafts,
  PendingWord,
  RequestCard,
  RequestForm,
  StuckCard,
  attentionCounts,
  attentionCountsShort,
  decisionCardDomId,
  iceManyChoices,
  iceWhen,
  offersIce,
  doneLine,
  focusIsFree,
  isResponding,
  nextFocusKey,
  useRequestForm,
  useRulingState,
  waitsOnOwner,
} from '@cluesmith/codev-workspace-views';
import type { DecisionsViewHost, RulingDone, SendRequest } from '@cluesmith/codev-workspace-views';
import type { ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { getAuthHeaders, servedWebKey } from '../lib/api.js';
import { createDecisionsHost } from '../lib/decisionsHost.js';
import {
  buildDecisionsList,
  decisionRef,
  decisionsMenu,
  initialDecisionExpansion,
  listCounts,
  narrowDecisionsList,
  requestRowKey,
  requestTargets,
  rulingInputs,
  withStuckRow,
} from './decisionsList.js';
import type { MachineDecisionRow, MachineDecisionsList, MachineDecisionsNote, MachineFollowupRow, MachineRequestRow, MachineStuckRow, RequestTarget } from './decisionsList.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import { readProblem, readProblemText } from './machineReads.js';
import type { ReadSnapshot } from './machineReads.js';
import { finePointer, sessionOf, sessionWords, StuckSession } from './StuckSession.js';
import type { OpenedSession } from './StuckSession.js';
import { dashboardBase, decisionDashboardTarget, decisionIdeTarget, stuckDashboardTarget } from './targets.js';
import { formatReadTime, ideAvailability, NEW_TAB, OpenIcons } from './MachineParts.js';
import { IceManyDialog } from './IceManyDialog.js';
import type { IceWorkspace } from './IceManyDialog.js';

export interface DecisionsPanelProps {
  snapshot: ReadSnapshot<MachineDecisionsReport>;
  /** The time ages are worded against (epoch ms). */
  now: number;
  /** From the agents read, for every workspace unless `ideFor` is given; null before it has answered. */
  ide: MachineIdeAvailability | null;
  onOpenIde: (folder: string) => void;
  /** A ruling was written: read the decisions again at once. */
  onRuled: () => void;
  /** Spec 2294: show the Machine Manager's pane: the Open of its stuck terminal. */
  onShowMachineManager: () => void;
  /** Spec 2294: the conversation view's setting on this page, for a session opened here. */
  conversationSetting: ConversationSettingStore;
  /**
   * Issue #2401: the conversation view's setting for the workspace at `path`, asked for when its session is
   * first opened and kept for its base. Default: `conversationSetting`, for every workspace.
   */
  conversationSettingFor?: (path: string) => ConversationSettingStore;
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
      if (requests) {
        const { followups, ...requestOnly } = requests;
        next = { ...next, requests: requestOnly, followups };
      }
      return next;
    }),
  };
}

const NO_PATCH: Omit<ReportPatch, 'report'> = { docs: new Map(), requests: new Map() };

/** The list, each row with whether its card carries the item's anchor. */
type PanelList = Omit<MachineDecisionsList, 'rows' | 'groups' | 'iced'> & {
  rows: PanelRow[];
  iced: PanelRow[];
  groups: Array<Omit<MachineDecisionsList['groups'][number], 'items'> & { items: PanelRow[] }>;
};

function panelList(list: MachineDecisionsList): PanelList {
  // The anchor of an id is its first row listed in its workspace (a ruled first occurrence is not listed).
  const anchorKey = (row: MachineDecisionRow) => JSON.stringify([row.workspacePath, row.item.id]);
  const firstListed = new Map<string, number>();
  for (const row of [...list.rows, ...list.iced]) {
    const first = firstListed.get(anchorKey(row));
    if (first === undefined || row.position < first) firstListed.set(anchorKey(row), row.position);
  }
  const panelRow = (row: MachineDecisionRow): PanelRow => ({ ...row, anchored: firstListed.get(anchorKey(row)) === row.position });
  return {
    notes: list.notes,
    requests: list.requests,
    tracked: list.tracked,
    followups: list.followups,
    stuck: list.stuck,
    rows: list.rows.map(panelRow),
    iced: list.iced.map(panelRow),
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

/** Issue #2431: no item's ruling unsent. */
const NONE_UNSENT: ReadonlySet<string> = new Set();

/** Issue #2431: Esc, unless an IME composition takes it or something in the card already has. */
function isEscape(event: KeyboardEvent): boolean {
  return event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229;
}

function WorkspaceRulingScope({ path, name, workspace, host, rows, icedRows, requestRows, trackedRows, followupRows, expanded, slots, heldSlot, onTrackedFocus, onDocument, onRequests, onHolds, onUnsent, onRulingDone, onEscape }: {
  path: string;
  name: string;
  /** Its entry in the latest read; null after it left the read (it stopped). */
  workspace: MachineDecisionsWorkspace | null;
  host: DecisionsViewHost;
  rows: readonly PanelRow[];
  /** Spec 2496: its items on ice' rows, each showing its card while open. */
  icedRows: readonly PanelRow[];
  /** Spec 2269: its open requests' rows. */
  requestRows: readonly MachineRequestRow[];
  /** Spec 2299: its tracked requests' rows; each shows its card wherever its row gives it a place, which a folded one does not. */
  trackedRows: readonly MachineRequestRow[];
  followupRows: readonly MachineFollowupRow[];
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
  /** Issue #2431: the items of this workspace holding the owner's unsent ruling (`RulingStore.unsent`). */
  onUnsent: (path: string, ids: ReadonlySet<string>) => void;
  /** Issue #2431: rulings of this workspace found done. */
  onRulingDone: (path: string, done: readonly RulingDone[]) => void;
  /** Issue #2431: Esc in the card of the decision row `rowKey`. */
  onEscape: (rowKey: string) => void;
}) {
  const inputs = rulingInputs(workspace);
  const doneHere = useCallback((done: readonly RulingDone[]) => onRulingDone(path, done), [path, onRulingDone]);
  const store = useRulingState(inputs.doc, inputs.gone, host, onDocument, { requests: inputs.requests, onRequests }, { onRulingDone: doneHere });
  const holds = store.ruling.held.length > 0;
  // Before paint: the list above must never show "Nothing needs your attention." beside a held card, even for a frame.
  useLayoutEffect(() => {
    onHolds(path, holds);
    return () => onHolds(path, false);
  }, [path, holds, onHolds]);
  // Before paint too, so a row that closes says `Not sent` in the frame it closes.
  useLayoutEffect(() => {
    onUnsent(path, store.unsent);
    return () => onUnsent(path, NONE_UNSENT);
  }, [path, store.unsent, onUnsent]);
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
      {[...rows, ...icedRows].map((row) => {
        const slot = expanded.has(row.key) ? slots.get(row.key) : undefined;
        if (!slot) return null;
        // Issue #2431: Esc anywhere in the card closes its row; the draft stays in this store.
        const onKeyDown = (event: KeyboardEvent) => {
          if (!isEscape(event)) return;
          event.preventDefault();
          onEscape(row.key);
        };
        return createPortal(
          <div onKeyDown={onKeyDown}>
            <DecisionCard item={row.item} ruling={store.ruling} handlers={store.handlers} scope={path} anchored={row.anchored} workspace={row.workspaceName} />
          </div>,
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
      {followupRows.map((row) => {
        const slot = slots.get(row.key);
        if (!slot) return null;
        return createPortal(
          <RequestCard followup={row.followup} to={row.followup.architect} ruling={store.ruling} handlers={store.handlers} aside />,
          slot,
          row.key,
        );
      })}
    </DecisionsHostProvider>
  );
}

function DecisionRowView({ row, expanded, unsent, onToggle, bodyRef, base, ide, onOpenIde }: {
  row: PanelRow;
  expanded: boolean;
  /** Issue #2431: its card holds the owner's unsent ruling: said while the row is closed. */
  unsent: boolean;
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
        {/* Issue #2443: open, the card's head says the question, the workspace and the id, so the row says them
            no more; it keeps its fold control and its two buttons, the main column left empty between them. */}
        <div className="codev-machine-decision__main">
          {!expanded && (
            <>
              <a className="codev-machine-decision__ref" href={dashboard.href} {...NEW_TAB} title={dashboard.label}>{ref}</a>
              {/* The question opens the row too, for a pointer; the button before it is the control. */}
              <span className="codev-machine-decision__question" onClick={onToggle}>{row.item.question}</span>
              <span className="codev-machine-decision__meta">
                {unsent && <span className="codev-machine-decision__unsent codev-machine-nowrap">Not sent</span>}
                {row.recommendation && <span className="codev-machine-muted codev-machine-nowrap">{row.recommendation}</span>}
                {row.age && <span className="codev-machine-muted codev-machine-nowrap">{row.age}</span>}
                {row.asked && (
                  <span className={row.asked === 'answered' ? 'codev-machine-decision__answered' : 'codev-machine-muted'}>
                    {row.pending === null ? row.asked : <PendingWord itemId={row.item.id} number={row.pending} label={row.asked} />}
                  </span>
                )}
              </span>
            </>
          )}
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
 * Spec 2496: an item on ice: its workspace and id, its question, since and until when, and Bring back. It opens in
 * place to the item's card, where it can be read, answered or asked about.
 */
function IcedRowView({ row, expanded, onToggle, bodyRef, bringingBack, refusal, onBringBack }: {
  row: PanelRow;
  expanded: boolean;
  onToggle: () => void;
  bodyRef: (element: HTMLElement | null) => void;
  bringingBack: boolean;
  refusal: string | undefined;
  onBringBack: () => void;
}) {
  const bodyId = useId();
  const ref = decisionRef(row);
  const when = row.item.onIce ? iceWhen(row.item.onIce) : null;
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
          <span className="codev-machine-decision__ref">{ref}</span>
          <span className="codev-machine-decision__question" onClick={onToggle}>{row.item.question}</span>
          {when && (
            <span className="codev-machine-decision__meta">
              <span className="codev-machine-muted codev-machine-nowrap">{when.since}</span>
              <span className="codev-machine-muted codev-machine-nowrap">{when.until}</span>
            </span>
          )}
        </div>
        <button
          type="button"
          className="codev-machine-decision__bring-back"
          aria-disabled={bringingBack ? 'true' : undefined}
          onClick={() => { if (!bringingBack) onBringBack(); }}
        >
          {bringingBack ? 'Bringing back…' : 'Bring back'}
        </button>
      </div>
      {refusal && <p className="codev-machine-note" role="alert">{refusal}</p>}
      {expanded && <div id={bodyId} className="codev-machine-decision__body" ref={bodyRef} />}
    </li>
  );
}

/**
 * Spec 2269: one of the owner's requests, open or tracked: its workspace, the first line of its first words, its
 * age and where it stands (the pending word while main has it, as an item's row shows a question, and
 * beside it that main is responding, Issue #2295).
 * It opens in place to the request's card, whose heading then says the words (Issue #2459): the open row
 * keeps its workspace and age.
 */
function RequestRowView({ row, expanded, onToggle, bodyRef, base, ide, onOpenIde }: {
  row: MachineRequestRow | MachineFollowupRow;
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
  const request = 'request' in row ? row : null;
  const followup = 'followup' in row ? row.followup : null;
  const state = expanded ? null : request?.state ?? null;
  const dashboard = decisionDashboardTarget({ workspaceName: row.workspaceName, itemId: '' }, base);
  return (
    <li className="codev-machine-decision codev-machine-request" data-row-key={row.key} data-expanded={expanded ? 'true' : undefined}>
      <div className="codev-machine-decision__row">
        <button
          type="button"
          className="codev-machine-chevron"
          aria-expanded={expanded}
          aria-controls={expanded ? bodyId : undefined}
          aria-label={`${expanded ? 'Hide' : 'Show'} ${row.workspaceName}'s ${followup ? 'follow-up' : 'request'}: ${row.title}`}
          onClick={onToggle}
        >
          <ChevronRight aria-hidden="true" focusable="false" size={14} />
        </button>
        <div className="codev-machine-decision__main">
          <a className="codev-machine-decision__ref" href={dashboard.href} {...NEW_TAB} title={dashboard.label}>{row.workspaceName}</a>
          {/* The words open the row too, for a pointer; the button before it is the control. Open, the card says
              them, so the row does not say them again (Issue #2459); its fold control still names the request. */}
          {!expanded && <span className="codev-machine-decision__question" onClick={onToggle}>{row.title}</span>}
          <span className="codev-machine-decision__meta">
            {request?.age && <span className="codev-machine-muted codev-machine-nowrap">{request.age}</span>}
            {request && state && (
              <span className={state === 'answered' ? 'codev-machine-decision__answered' : 'codev-machine-muted'}>
                {request.pending === null ? state : <PendingWord itemId={request.request.id} number={request.pending} label={state} showLabel />}
              </span>
            )}
          </span>
          {followup && !expanded && <FollowupDetails {...followup} />}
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

/** Issue #2401: the session open under its card, and what its card needs. */
interface OpenStuck {
  opened: OpenedSession;
  /** The agent's row in the latest list, every workspace's; null when it has none. */
  row: MachineStuckRow | null;
  /** Tower told its terminal it knows the session no more. */
  gone: boolean;
  /** The session's element's id. */
  id: string;
  base: string;
  settingStore: ConversationSettingStore;
  active: boolean;
  onClose: () => void;
  onGone: () => void;
}

/** Issue #2401: an open session's id, the same for the same session whatever the list says of it. */
function openedId(opened: Pick<OpenedSession, 'key' | 'terminalId'>): string {
  return JSON.stringify([opened.key, opened.terminalId]);
}

/**
 * Spec 2294: the stuck terminals as a group of their own, oldest first, with how many; nothing for none.
 * Issue #2401: the one whose session is open stays in it, where it was when opened, until it is folded.
 * Every card keeps its element whatever else arrives or goes, so the open one is never moved or drawn again.
 */
function StuckGroup({ rows, open, onShowMachineManager, onOpenSession, openLinkFor }: {
  rows: readonly MachineStuckRow[];
  open: OpenStuck | null;
  onShowMachineManager: () => void;
  onOpenSession: (row: MachineStuckRow) => void;
  /** Issue #2403: where Open goes, in a new tab, for a row whose session this page cannot show; null for one it can. */
  openLinkFor: (row: MachineStuckRow) => string | null;
}) {
  const listed = open === null ? rows : withStuckRow(rows, {
    key: open.opened.key,
    workspacePath: open.opened.workspacePath,
    workspaceName: open.row?.workspaceName ?? null,
    terminal: open.opened.terminal,
    name: open.opened.name,
    age: null,
    terminalOverTunnel: open.row?.terminalOverTunnel ?? false,
  });
  if (listed.length === 0) return null;
  return (
    <div className="codev-machine-decisions__group" data-kind="stuck" role="group" aria-label="Stuck">
      <h3 className="codev-machine-decisions__group-heading">
        Stuck
        <span className="codev-machine-decisions__group-count">{rows.length}</span>
      </h3>
      <ul className="codev-machine-decisions__stuck">
        {listed.map((row) => {
          const shown = open !== null && row.key === open.opened.key ? open : null;
          const words = shown && sessionWords(shown.opened, shown.row, shown.gone);
          const link = shown || row.workspacePath === null ? null : openLinkFor(row);
          return (
            <li key={row.key} data-row-key={row.key}>
              <StuckCard
                // Open: the agent's latest row while it has one, its words in place of why once it is not stuck.
                terminal={shown ? (shown.row?.terminal ?? shown.opened.terminal) : row.terminal}
                name={row.name}
                scope={row.workspacePath ?? ''}
                onOpen={row.workspacePath === null ? onShowMachineManager : link === null ? () => onOpenSession(row) : undefined}
                {...(link !== null && { openHref: link })}
                session={row.workspacePath === null || link !== null ? undefined : shown && words ? {
                  open: true,
                  controls: shown.id,
                  onClose: shown.onClose,
                  said: words.state === 'stuck' ? null : { state: words.state, text: words.text },
                } : { open: false }}
              />
              {shown && (
                <StuckSession
                  key={openedId(shown.opened)}
                  opened={shown.opened}
                  id={shown.id}
                  base={shown.base}
                  settingStore={shown.settingStore}
                  active={shown.active}
                  onGone={shown.onGone}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The element `element` scrolls in: its nearest scroll container, or the page's. */
function scrollContainerOf(element: HTMLElement): HTMLElement {
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(around).overflowY)) return around;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** How far down its scroll container's content `element` starts: what scrolling does not change. */
function contentTop(element: HTMLElement, scroller: HTMLElement): number {
  const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
  return element.getBoundingClientRect().top - top + scroller.scrollTop;
}

/** A workspace's note: its file could not be read, or a problem of it. Issue #2437: the Overview says the same line. */
export function NoteLine({ note }: { note: MachineDecisionsNote }) {
  return (
    <p className="codev-machine-note" role="note">
      <span className="codev-machine-note__scope">{note.workspaceName}:</span>{' '}
      {note.kind === 'unreadable'
        ? <>its Decisions file could not be read: {note.reason}</>
        : decisionsFileProblemText(note.problem, note.outsideOpen)}
    </p>
  );
}

export function DecisionsPanel({ snapshot, now, ide, onOpenIde, onRuled, onShowMachineManager, conversationSetting, conversationSettingFor, active, showReadProblem, baseUrl = './', workspaceBase, ideFor, reveal = null, notFound = null }: DecisionsPanelProps) {
  const headingId = useId();
  const menuId = useId();
  const sessionId = useId();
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

  // Issue #2431: each workspace's items holding the owner's unsent ruling, for the closed rows' `Not sent`.
  const [unsent, setUnsent] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const onUnsent = useCallback((path: string, ids: ReadonlySet<string>) => setUnsent((prev) => {
    if (ids.size === 0 ? !prev.has(path) : prev.get(path) === ids) return prev;
    const next = new Map(prev);
    if (ids.size === 0) next.delete(path);
    else next.set(path, ids);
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
  // Spec 2294: the session opened from the Stuck group, under its card (Issue #2401); a reload forgets it.
  const [session, setSession] = useState<OpenedSession | null>(null);
  // The open session Tower told its terminal it knows no more, by `openedId`.
  const [gone, setGone] = useState<string | null>(null);
  if (reveal !== null && reveal.seq !== revealed?.seq) {
    setRevealed(reveal);
    setExpanded((prev) => new Set(prev ?? []).add(reveal.key));
    // Spec 2299: a tracked request's row is open unless it was folded.
    setFolded((prev) => (prev.has(reveal.key) ? new Set([...prev].filter((key) => key !== reveal.key)) : prev));
    // The menu gives way to a row it hid.
    const target = [...(view?.rows ?? []), ...(view?.iced ?? []), ...(view?.requests ?? []), ...(view?.tracked ?? []), ...(view?.stuck ?? [])].find((row) => row.key === reveal.key);
    if (target !== undefined && chosen !== null && target.workspacePath !== chosen) setChosen(null);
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
  const rowElement = (key: string) => [...sectionRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []]
    .find((element) => element.dataset.rowKey === key) ?? null;
  // Issue #2401: one session open at a time: opening another folds the first.
  // Opened afresh, a session Tower knew no more before is asked about again by its terminal.
  const openSession = (row: MachineStuckRow) => {
    const opened = sessionOf(row);
    if (opened === null) return;
    setGone(null);
    setSession(opened);
  };
  // Opened, its card's top comes to the top of the view, the session under it, and without a fine pointer
  // the focus goes to Close. With everything above it scrolled past, whatever goes from above it later can
  // be made up for (`holdStill`). Folded, the focus goes back to the card's Open, or to the list when the
  // card left with it, and the page stays where it is.
  const shownSession = useRef<OpenedSession | null>(null);
  useLayoutEffect(() => {
    const was = shownSession.current;
    shownSession.current = session;
    if (session !== null && was !== null && openedId(session) === openedId(was)) return;
    if (session !== null) {
      const item = rowElement(session.key);
      item?.scrollIntoView({ block: 'start' });
      if (!finePointer()) item?.querySelector<HTMLElement>('.decisions-stuck-card button')?.focus({ preventScroll: true });
      return;
    }
    if (was === null) return;
    (rowElement(was.key)?.querySelector<HTMLElement>('button') ?? sectionRef.current)?.focus({ preventScroll: true });
  }, [session]);
  // Issue #2401: the open session holds still while the list changes around it. Where its item starts in
  // the scroll container's content is kept, with where the person had the container scrolled; when the
  // item moves, the container is scrolled from there by as far. From there, not from where it is now: a
  // list made shorter above the item may have been scrolled back to its new end by the browser already.
  // A scroll that does not move the item in the content is the person's (or this one's), and is kept. The
  // browser's own anchoring is off meanwhile (machine.css), so the two never both move it. Whatever moves
  // the item is made up for, also what the person grows above it (the request form's box as they type):
  // the open session is what stays put.
  const held = useRef<{ id: string; top: number; scroll: number } | null>(null);
  // Its row's element and scroll container, kept: it runs on every scroll, and the row stays the same
  // element while open.
  const heldRow = useRef<{ item: HTMLElement; scroller: HTMLElement } | null>(null);
  const holdStill = useCallback(() => {
    const open = shownSession.current;
    let row = heldRow.current;
    if (open === null) row = null;
    else if (row === null || !row.item.isConnected || row.item.dataset.rowKey !== open.key) {
      const item = rowElement(open.key);
      row = item === null ? null : { item, scroller: scrollContainerOf(item) };
    }
    heldRow.current = row;
    if (open === null || row === null) {
      held.current = null;
      return;
    }
    const { item, scroller } = row;
    // Hidden (its tab not shown), nothing is laid out and every box measures 0: what was held stays held,
    // and the list is found where it was when shown again.
    const box = item.getBoundingClientRect();
    if (box.width === 0 && box.height === 0) return;
    let top = contentTop(item, scroller);
    const before = held.current?.id === openedId(open) ? held.current : null;
    if (before !== null && Math.abs(top - before.top) >= 1) {
      scroller.scrollTop = before.scroll + (top - before.top);
      top = contentTop(item, scroller);
    }
    held.current = { id: openedId(open), top, scroll: scroller.scrollTop };
  }, []);
  useLayoutEffect(holdStill);
  useEffect(() => {
    const section = sectionRef.current;
    if (session === null || section === null) return;
    // What changes without this panel drawing again (a workspace's held drafts, a card's wording) moves it
    // too; a scroll is recorded, or, if the item moved first, made up for.
    const observer = new ResizeObserver(holdStill);
    observer.observe(section);
    const scroller = scrollContainerOf(section);
    const scrolled = scroller === document.scrollingElement ? window : scroller;
    scrolled.addEventListener('scroll', holdStill, { passive: true });
    return () => {
      observer.disconnect();
      scrolled.removeEventListener('scroll', holdStill);
    };
  }, [session, holdStill]);
  const open = expanded ?? new Set<string>();
  const toggled = (keys: ReadonlySet<string> | null, key: string) => {
    const next = new Set(keys ?? []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  };
  const toggle = (key: string) => setExpanded((prev) => toggled(prev, key));
  // Issue #2431: Esc in a decision row's card closes the row; once it has, its toggle takes the focus.
  const escapedRow = useRef<string | null>(null);
  const onEscape = useCallback((key: string) => {
    escapedRow.current = key;
    // Always a new set, so the panel draws again and the focus moves even for a row already closing.
    setExpanded((prev) => {
      const next = new Set(prev ?? []);
      next.delete(key);
      return next;
    });
  }, []);
  useLayoutEffect(() => {
    const key = escapedRow.current;
    if (key === null) return;
    escapedRow.current = null;
    rowElement(key)?.querySelector<HTMLElement>('.codev-machine-chevron')?.focus();
  });
  // One the owner is at work in opens in the list too when an answer brings it back, so a reply being typed goes on there.
  const onTrackedFocus = useCallback((row: MachineRequestRow) => {
    setExpanded((prev) => new Set(prev ?? []).add(requestRowKey('open', row.workspacePath, row.request.id)));
  }, []);

  // One host per workspace, kept: the card keys its effects on its host. Kept by its base, so a
  // workspace whose base changes gets a host on its new routes.
  const baseFor = useCallback((path: string) => (workspaceBase ? workspaceBase(path) : dashboardBase(path, baseUrl)), [workspaceBase, baseUrl]);
  // Issue #2403: a page Tower served with its key opens every session inline, whatever the report says; any
  // other page (a host's, such as Codev Cloud's), only one whose workspace's Tower takes its terminal's socket
  // through the tunnel without the key. Otherwise Open is a link to the agent's tab, and no socket is tried.
  const servedKey = servedWebKey() !== null;
  const openLinkFor = (row: MachineStuckRow): string | null => {
    if (servedKey || row.terminalOverTunnel || row.workspacePath === null || row.workspaceName === null) return null;
    return stuckDashboardTarget({ workspaceName: row.workspaceName, terminal: row.terminal }, baseFor(row.workspacePath)).href;
  };
  // Issue #2401: the conversation setting's store for a workspace, asked for once for its base.
  const settingStores = useRef(new Map<string, ConversationSettingStore>());
  const settingFor = (path: string) => {
    if (!conversationSettingFor) return conversationSetting;
    const base = baseFor(path);
    let store = settingStores.current.get(base);
    if (!store) {
      store = conversationSettingFor(path);
      settingStores.current.set(base, store);
    }
    return store;
  };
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
  // Spec 2269: the form's request goes to the chosen workspace's main through that workspace's host.
  const sendRequest = useCallback<SendRequest>(async (path, body) => {
    const host = hostFor(path);
    if (!host.sendRequest) throw new Error('this page sends no requests');
    const result = await host.sendRequest(body);
    if (result.kind === 'requests') onRequestsFor(path)(result.requests);
    return result;
  }, [hostFor, onRequestsFor]);

  // Spec 2496: Bring back from a row of the On ice group, and Put on ice… for several at once, through the
  // workspace's host; the document either returns stands in for that workspace until the next read.
  const [bringingBack, setBringingBack] = useState<ReadonlySet<string>>(() => new Set());
  const [iceRefusals, setIceRefusals] = useState<ReadonlyMap<string, string>>(() => new Map());
  const bringBack = async (row: PanelRow) => {
    const host = hostFor(row.workspacePath);
    setBringingBack((prev) => new Set(prev).add(row.key));
    setIceRefusals((prev) => {
      const next = new Map(prev);
      next.delete(row.key);
      return next;
    });
    let refusal: string | null;
    try {
      if (!host.uniceItems) throw new Error('this page brings nothing back');
      const result = await host.uniceItems({ ids: [row.item.id] });
      if (result.kind === 'document') onDocumentFor(row.workspacePath)(result.document);
      refusal = result.kind === 'document' ? null : result.message;
    } catch (err) {
      refusal = `It could not be brought back: ${err instanceof Error ? err.message : String(err)}`;
    }
    setBringingBack((prev) => new Set([...prev].filter((key) => key !== row.key)));
    if (refusal !== null) setIceRefusals((prev) => new Map(prev).set(row.key, refusal));
  };
  const [icingMany, setIcingMany] = useState(false);
  // The workspaces Put on ice… can take from: the menu's, or every one with open items from a Tower that keeps ice.
  const iceWorkspaces: IceWorkspace[] = (effective?.workspaces ?? [])
    .filter((ws) => (chosen === null || ws.path === chosen) && ws.open !== null && offersIce(ws.open.items) && iceManyChoices(ws.open.items).length > 0)
    .map((ws) => ({ path: ws.path, name: ws.name, items: ws.open?.items ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  const putOnIce = async (path: string, ids: string[], until: string | undefined): Promise<string | null> => {
    const host = hostFor(path);
    try {
      if (!host.iceItems) throw new Error('this page puts nothing on ice');
      const result = await host.iceItems({ ids, ...(until !== undefined && { until }) });
      if (result.kind === 'document') {
        onDocumentFor(path)(result.document);
        return null;
      }
      // All or none: nothing went, and the list is read again to show what is now so.
      onRuledRef.current();
      return result.message;
    } catch (err) {
      return `Nothing was put on ice: ${err instanceof Error ? err.message : String(err)}`;
    }
  };

  // Issue #2295: what waits, and what is being answered, in the whole list.
  const counts = view === null ? null : listCounts(view);
  const countsText = counts && attentionCounts(counts);

  // Issue #2431: rulings the workspaces' stores found done, kept until the effect below, which React runs
  // after the stores' own (they are this panel's children).
  const doneToSay = useRef<Array<{ path: string; done: RulingDone }>>([]);
  const onRulingDone = useCallback((path: string, done: readonly RulingDone[]) => {
    for (const entry of done) doneToSay.current.push({ path, done: entry });
  }, []);
  const [doneSaid, setDoneSaid] = useState<{ text: string; count: number } | null>(null);
  // The decision rows as the last commit showed them: the order from before the ruling, whenever it is told.
  const rowsShown = shown?.rows;
  const rowsBefore = useRef<readonly PanelRow[]>([]);
  useEffect(() => {
    const done = doneToSay.current;
    if (done.length > 0 && view !== null) {
      doneToSay.current = [];
      setDoneSaid((prev) => ({ text: doneLine(done.map((entry) => entry.done), listCounts(view).waiting), count: (prev?.count ?? 0) + 1 }));
      const before = rowsBefore.current;
      const shownNow = new Map((rowsShown ?? []).map((row) => [row.key, row]));
      const takesWord = (key: string) => shownNow.get(key)?.item.writable === true;
      // Only one card can have held the focus, so at most one ruling's move is taken: the last that may.
      let next: string | null | undefined;
      for (const { path, done: entry } of done) {
        if (!focusIsFree(document.getElementById(decisionCardDomId(entry.id, path)), sectionRef.current)) continue;
        const doneRow = before.find((row) => row.workspacePath === path && row.item.id === entry.id && row.anchored);
        next = doneRow === undefined ? null : nextFocusKey(before.map((row) => row.key), doneRow.key, takesWord);
      }
      if (next !== undefined) {
        // The next row's card when it is open, else its toggle; with none, the list, which is not scrolled to.
        const nextRow = next === null ? null : rowElement(next);
        const target = (next !== null && open.has(next) ? nextRow?.querySelector<HTMLElement>('.decisions-card') : null)
          ?? nextRow?.querySelector<HTMLElement>('.codev-machine-chevron');
        if (target) target.focus();
        else sectionRef.current?.focus({ preventScroll: true });
      }
    }
    rowsBefore.current = rowsShown ?? [];
  });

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

  const openStuck: OpenStuck | null = session === null ? null : {
    opened: session,
    row: view?.stuck.find((row) => row.key === session.key) ?? null,
    gone: gone === openedId(session),
    id: sessionId,
    base: baseFor(session.workspacePath),
    settingStore: settingFor(session.workspacePath),
    active,
    onClose: () => setSession(null),
    onGone: () => setGone(openedId(session)),
  };

  return (
    <section
      className="codev-machine-decisions"
      aria-labelledby={headingId}
      ref={sectionRef}
      tabIndex={-1}
      data-session-open={session === null ? undefined : ''}
    >
      <header className="codev-machine-decisions__header">
        <h2 id={headingId} className="codev-machine-heading">Attention</h2>
        {countsText && <span className="codev-machine-decisions__count">· {countsText}</span>}
        <span className="codev-machine-muted codev-machine-decisions__about">by kind, oldest first</span>
        {iceWorkspaces.length > 0 && (
          <button type="button" className="codev-machine-decisions__ice-many" onClick={() => setIcingMany(true)}>Put on ice…</button>
        )}
      </header>
      {/* Once open it stays until closed, even when no open item is left, so a refusal is seen, and it never
          reopens by itself when items come back. */}
      {icingMany && (
        <IceManyDialog workspaces={iceWorkspaces} onPut={putOnIce} onClose={() => setIcingMany(false)} />
      )}
      {/* Issue #2431: there before any ruling, so the line is said when it comes; each line a new node, so the same words are said again. */}
      <p className="codev-machine-decisions__done" role="status">{doneSaid && <span key={doneSaid.count}>{doneSaid.text}</span>}</p>
      <div aria-live="polite">
        {notFound !== null && <p ref={notFoundRef} className="codev-machine-note">{notFound}</p>}
      </div>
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
      {/* Issue #2437: never beside a note that the file holds items it does not show. */}
      {view && view.rows.length === 0 && view.requests.length === 0 && view.stuck.length === 0 && holding.size === 0 && session === null
        && !view.notes.some((note) => note.kind === 'file-problem' && note.problem === 'items-outside-open') && (
        <p className="codev-machine-empty">Nothing needs your attention.</p>
      )}
      {/* Spec 2294: above everything that waits: an agent is stopped until someone acts. */}
      {shown && <StuckGroup rows={shown.stuck} open={openStuck} onShowMachineManager={onShowMachineManager} onOpenSession={openSession} openLinkFor={openLinkFor} />}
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
                unsent={unsent.get(row.workspacePath)?.has(row.item.id) === true}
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
      {shown && shown.iced.length > 0 && (
        <details className="codev-machine-decisions__tracking codev-machine-decisions__on-ice">
          <summary className="codev-machine-decisions__group-heading">
            On ice <span className="codev-machine-decisions__group-count">{shown.iced.length}</span>
          </summary>
          <ul className="codev-machine-decisions__list">
            {shown.iced.map((row) => (
              <IcedRowView
                key={row.key}
                row={row}
                expanded={open.has(row.key)}
                onToggle={() => toggle(row.key)}
                bodyRef={refFor(row.key)}
                bringingBack={bringingBack.has(row.key)}
                refusal={iceRefusals.get(row.key)}
                onBringBack={() => { void bringBack(row); }}
              />
            ))}
          </ul>
        </details>
      )}
      {shown && shown.tracked.length + shown.followups.length > 0 && (
        <details className="codev-machine-decisions__tracking">
          <summary className="codev-machine-decisions__group-heading">
            Tracking <span className="codev-machine-decisions__group-count">{shown.tracked.length + shown.followups.length}</span>
          </summary>
          <ul className="codev-machine-decisions__list">
            {[...shown.tracked, ...shown.followups].map((row) => (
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
          icedRows={view?.iced.filter((row) => row.workspacePath === path) ?? []}
          requestRows={view?.requests.filter((row) => row.workspacePath === path) ?? []}
          trackedRows={view?.tracked.filter((row) => row.workspacePath === path) ?? []}
          followupRows={view?.followups.filter((row) => row.workspacePath === path) ?? []}
          expanded={open}
          slots={slots}
          heldSlot={slots.get(`held:${path}`)}
          onTrackedFocus={onTrackedFocus}
          onDocument={onDocumentFor(path)}
          onRequests={onRequestsFor(path)}
          onHolds={onHolds}
          onUnsent={onUnsent}
          onRulingDone={onRulingDone}
          onEscape={onEscape}
        />
      ))}
    </section>
  );
}
