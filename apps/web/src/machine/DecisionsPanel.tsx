/**
 * Spec 2045 (R2–R4): the Attention tab's one list of everything waiting on the owner on this Tower
 * (the Decisions tab before Spec 2209), each row expanding in place to the workspace tab's own card
 * and ruling form.
 *
 * - **By kind** (Spec 2209, D5): operational, tasks, decisions, information, each under its heading
 *   and count, oldest first within it; an empty group is not shown.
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
 */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChevronRight from 'lucide-react/icons/chevron-right';
import type { DecisionsDocument, MachineDecisionsReport, MachineDecisionsWorkspace, MachineIdeAvailability } from '@cluesmith/codev-types';
import {
  DECISIONS_FILE_PROBLEM_TEXT,
  DecisionCard,
  DecisionsHostProvider,
  HeldDrafts,
  PendingWord,
  useRulingState,
} from '@cluesmith/codev-workspace-views';
import type { DecisionsViewHost } from '@cluesmith/codev-workspace-views';
import { getAuthHeaders } from '../lib/api.js';
import { createDecisionsHost } from '../lib/decisionsHost.js';
import { buildDecisionsList, decisionRef, decisionsMenu, initialDecisionExpansion, narrowDecisionsList, rulingInputs } from './decisionsList.js';
import type { MachineDecisionRow, MachineDecisionsList, MachineDecisionsNote } from './decisionsList.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import { readProblem, readProblemText } from './machineReads.js';
import type { ReadSnapshot } from './machineReads.js';
import { dashboardBase, decisionDashboardTarget, decisionIdeTarget } from './targets.js';
import { formatReadTime, IDE_NOT_KNOWN_YET, NEW_TAB, OpenIcons } from './MachineParts.js';

export interface DecisionsPanelProps {
  snapshot: ReadSnapshot<MachineDecisionsReport>;
  /** The time ages are worded against (epoch ms). */
  now: number;
  /** From the agents read; null before it has answered. */
  ide: MachineIdeAvailability | null;
  onOpenIde: (folder: string) => void;
  /** A ruling was written: read the decisions again at once. */
  onRuled: () => void;
  /** False while the page says once that Tower cannot be reached: the read's own line is then not repeated. */
  showReadProblem: boolean;
  /** The Tower page's base for workspace routes, ending in `/`; default `./`. */
  baseUrl?: string;
  /**
   * Issue #2060: a row the Overview sent the person to: it opens, comes into view and takes the
   * focus, once for each `seq`.
   */
  reveal?: { key: string; seq: number } | null;
}

/** A row with what its card needs beyond the list's model. */
interface PanelRow extends MachineDecisionRow {
  /** Whether its card carries the item's anchor: the first card of its id in its file (`decisionCardKeys`). */
  anchored: boolean;
}

/** The report, with a workspace's open section replaced by the document a ruling returned. */
function patchedReport(report: MachineDecisionsReport, patch: ReadonlyMap<string, DecisionsDocument>): MachineDecisionsReport {
  if (patch.size === 0) return report;
  return {
    ...report,
    workspaces: report.workspaces.map((ws) => {
      const doc = patch.get(ws.path);
      if (!doc) return ws;
      const { ruledMarkdown: _ruled, ...open } = doc;
      return { ...ws, hasFile: true, filePath: open.path, open, reason: null };
    }),
  };
}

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

function WorkspaceRulingScope({ path, name, workspace, host, rows, expanded, slots, heldSlot, onDocument, onHolds }: {
  path: string;
  name: string;
  /** Its entry in the latest read; null after it left the read (it stopped). */
  workspace: MachineDecisionsWorkspace | null;
  host: DecisionsViewHost;
  rows: readonly PanelRow[];
  expanded: ReadonlySet<string>;
  slots: ReadonlyMap<string, HTMLElement>;
  heldSlot: HTMLElement | undefined;
  onDocument: (doc: DecisionsDocument) => void;
  /** #2244: whether this workspace holds a draft or question at the top of the list. */
  onHolds: (path: string, holds: boolean) => void;
}) {
  const inputs = rulingInputs(workspace);
  const store = useRulingState(inputs.doc, inputs.gone, host, onDocument);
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
    </DecisionsHostProvider>
  );
}

function DecisionRowView({ row, expanded, onToggle, bodyRef, ide, onOpenIde }: {
  row: PanelRow;
  expanded: boolean;
  onToggle: () => void;
  bodyRef: (element: HTMLElement | null) => void;
  ide: MachineIdeAvailability;
  onOpenIde: (folder: string) => void;
}) {
  const bodyId = useId();
  const ref = decisionRef(row);
  // An open row shows its questions themselves.
  const asked = expanded ? null : row.asked;
  const dashboard = decisionDashboardTarget({ workspacePath: row.workspacePath, workspaceName: row.workspaceName, itemId: row.item.id });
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

function NoteLine({ note }: { note: MachineDecisionsNote }) {
  return (
    <p className="codev-machine-note" role="note">
      <span className="codev-machine-note__scope">{note.workspaceName}:</span>{' '}
      {note.kind === 'unreadable'
        ? <>its Decisions file could not be read: {note.reason}</>
        : DECISIONS_FILE_PROBLEM_TEXT[note.problem]}
    </p>
  );
}

export function DecisionsPanel({ snapshot, now, ide, onOpenIde, onRuled, showReadProblem, baseUrl = './', reveal = null }: DecisionsPanelProps) {
  const headingId = useId();
  const menuId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const report = snapshot.data;

  // After a ruling, the returned document for that workspace, until the next read replaces the report.
  const [patch, setPatch] = useState<{ report: MachineDecisionsReport; docs: ReadonlyMap<string, DecisionsDocument> } | null>(null);
  const effective = useMemo(
    () => (report === null ? null : patchedReport(report, patch?.report === report ? patch.docs : new Map())),
    [report, patch],
  );
  const list = useMemo(() => (effective === null ? null : buildDecisionsList(effective, now)), [effective, now]);
  const view = useMemo(() => (list === null ? null : panelList(list)), [list]);
  const menu = useMemo(() => (list === null ? [] : decisionsMenu(list)), [list]);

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
  if (expanded === null && view !== null && view.rows.length > 0) setExpanded(initialDecisionExpansion(view));
  // A row the Overview sent the person to opens, beside what is open already.
  const [revealed, setRevealed] = useState<{ key: string; seq: number } | null>(null);
  if (reveal !== null && reveal.seq !== revealed?.seq) {
    setRevealed(reveal);
    setExpanded((prev) => new Set(prev ?? []).add(reveal.key));
    // The menu gives way to a row it hid.
    const target = view?.rows.find((row) => row.key === reveal.key);
    if (target !== undefined && chosen !== null && target.workspacePath !== chosen) setChosen(null);
  }
  useEffect(() => {
    if (revealed === null) return;
    const row = [...sectionRef.current?.querySelectorAll<HTMLElement>('[data-row-key]') ?? []]
      .find((element) => element.dataset.rowKey === revealed.key);
    // An item ruled or gone since the Overview listed it: the tab alone is shown.
    if (!row) return;
    row.scrollIntoView({ block: 'start' });
    row.querySelector<HTMLElement>('.codev-machine-chevron')?.focus({ preventScroll: true });
  }, [revealed]);
  const open = expanded ?? new Set<string>();
  const toggle = (key: string) => setExpanded((prev) => {
    const next = new Set(prev ?? []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  // One host per workspace, kept: the card keys its effects on its host.
  const hosts = useRef(new Map<string, DecisionsViewHost>());
  const hostFor = (path: string) => {
    let host = hosts.current.get(path);
    if (!host) {
      host = createDecisionsHost(dashboardBase(path).replace(/^\.\//, baseUrl), getAuthHeaders);
      hosts.current.set(path, host);
    }
    return host;
  };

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
          setPatch((prev) => ({
            report: current,
            docs: new Map(prev?.report === current ? prev.docs : []).set(path, doc),
          }));
        }
        onRuledRef.current();
      };
      documentCallbacks.current.set(path, callback);
    }
    return callback;
  };

  const { slots, refFor } = useSlots();
  const problem = readProblem(snapshot);
  const shownIde = ide ?? IDE_NOT_KNOWN_YET;
  const byName = [...known.entries()].sort(([pathA, a], [pathB, b]) => a.localeCompare(b) || pathA.localeCompare(pathB));
  const workspaces = new Map((effective?.workspaces ?? []).map((ws) => [ws.path, ws]));

  return (
    <section className="codev-machine-decisions" aria-labelledby={headingId} ref={sectionRef}>
      <header className="codev-machine-decisions__header">
        <h2 id={headingId} className="codev-machine-heading">Attention</h2>
        {view && <span className="codev-machine-decisions__count">· {view.rows.length} waiting</span>}
        <span className="codev-machine-muted codev-machine-decisions__about">everything waiting on you, by kind, oldest first</span>
      </header>
      {menu.length > 0 && view && (
        <div className="codev-machine-decisions__menu">
          <label className="codev-machine-filter" htmlFor={menuId}>
            <span className="codev-machine-muted">{capitalized(MACHINE_NOUN.one)}</span>
            <select
              id={menuId}
              className="codev-machine-filter__input"
              value={chosen ?? ''}
              onChange={(event) => setChosen(event.target.value === '' ? null : event.target.value)}
            >
              <option value="">All {MACHINE_NOUN.many} ({view.rows.length})</option>
              {menu.map((ws) => <option key={ws.path} value={ws.path}>{ws.name} ({ws.waiting})</option>)}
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
      {view && view.rows.length === 0 && holding.size === 0 && <p className="codev-machine-empty">Nothing needs your attention.</p>}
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
                ide={shownIde}
                onOpenIde={onOpenIde}
              />
            ))}
          </ul>
        </div>
      ))}
      {byName.map(([path, name]) => (
        <WorkspaceRulingScope
          key={path}
          path={path}
          name={name}
          workspace={workspaces.get(path) ?? null}
          host={hostFor(path)}
          rows={view?.rows.filter((row) => row.workspacePath === path) ?? []}
          expanded={open}
          slots={slots}
          heldSlot={slots.get(`held:${path}`)}
          onDocument={onDocumentFor(path)}
          onHolds={onHolds}
        />
      ))}
    </section>
  );
}
