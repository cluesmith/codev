/**
 * Spec 2045 (R5–R8d): the Workspaces section: its header with the filter, and the tree, workspace →
 * architect → builder, on React Aria's `Tree` (a `treegrid`). Arrows move between rows, Right and
 * Left open and close them (or move to the parent), Home and End go to the first and last row, and
 * Tab enters a row's links and buttons (`keyboardNavigationBehavior="tab"`).
 *
 * The rows are `siteTree.ts`'s model, keyed by its row keys, so a live update changes rows in place
 * and React Aria keeps focus on its row.
 *
 * Expansion (R8b, R8d): what the person opens or closes is remembered (`siteExpansion.ts`); the rest
 * follows the defaults, except that a live update never closes a row that is open on screen: a
 * workspace that stops working stays open until the person closes it. While the filter is used,
 * opening and closing apply to the filtered view only, and clearing it restores what was there.
 *
 * Issue #2061: the header's Add opens a form in place for a directory to launch; each running
 * workspace's row has a Stop, which asks in the row first and is settled by what the next agents
 * read shows (`SiteView.tsx`). Restart and Remove stay with the Site Manager.
 */

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Button, Link, Tree, TreeItem, TreeItemContent } from 'react-aria-components';
import type { Key } from 'react-aria-components';
import ChevronRight from 'lucide-react/icons/chevron-right';
import type { SiteIdeAvailability } from '@cluesmith/codev-types';
import { ADOPTED_TEXT, stopQuestion } from './siteActions.js';
import { filterSiteTree, normalizeSiteFilter } from './siteFilter.js';
import { capitalized, SITE_NOUN } from './siteNoun.js';
import { isRememberedRowKey, siteExpandedKeys } from './siteExpansion.js';
import type { ExpansionMemory } from './siteExpansion.js';
import type {
  SiteAgentStatus,
  SiteArchitectNode,
  SiteBuilderNode,
  SiteFinishedFold,
  SiteStoppedGroup,
  SiteStoppedWorkspaceNode,
  SiteTree as SiteTreeModel,
  SiteWorkspaceNode,
} from './siteTree.js';
import { siteRowPlace } from './siteTree.js';
import {
  architectDashboardTarget,
  architectIdeTarget,
  builderDashboardTarget,
  builderIdeTarget,
  workspaceDashboardTarget,
  workspaceIdeTarget,
} from './targets.js';
import { IDE_NOT_KNOWN_YET, NEW_TAB, OpenIcons, StateGlyph } from './SiteParts.js';

interface RowContext {
  ide: SiteIdeAvailability;
  onOpenIde: (folder: string) => void;
  starts: ReadonlyMap<string, StartState>;
  onStart: (path: string) => void;
  stops: ReadonlyMap<string, StopState>;
  /** The row of a workspace added on this visit whose directory Tower adopted. */
  adoptedKey: string | null;
  onAskStop: (ws: SiteWorkspaceNode) => void;
  /** Put the row back; `refocus` returns the focus to its Stop (Cancel, Escape), not when the focus moved away. */
  onCancelStop: (ws: SiteWorkspaceNode, refocus: boolean) => void;
  onConfirmStop: (ws: SiteWorkspaceNode) => void;
}

interface StartState {
  pending: boolean;
  error: string | null;
}

/** A running workspace's stop: asking in its row, on its way (until a read shows it stopped), or not done, with why. */
type StopState = { phase: 'asking' } | { phase: 'stopping' } | { phase: 'failed'; error: string };

/** A row's layout: the chevron (or its space), then what wraps, then the icons, kept on the right (R21). */
function Row({ rowKey, kind, level, title, children, icons }: {
  /** The tree row's key, so the row can be found to bring it into view (Issue #2060). */
  rowKey: string;
  kind: string;
  level: number;
  title?: string;
  children: ReactNode;
  icons?: ReactNode;
}) {
  return (
    <div className={`codev-site-row codev-site-row--${kind}`} data-level={level} data-row-key={rowKey} title={title}>
      {children}
      {icons}
    </div>
  );
}

function Chevron({ hasChildItems }: { hasChildItems: boolean }) {
  if (!hasChildItems) return <span className="codev-site-chevron-space" aria-hidden="true" />;
  return (
    <Button slot="chevron" className="codev-site-chevron">
      <ChevronRight aria-hidden="true" focusable="false" size={14} />
    </Button>
  );
}

/** "Working · 2 min": the word in the state's colour, then what it asks and its age. */
function StateText({ status }: { status: SiteAgentStatus }) {
  const rest = [status.ask, status.age].filter((part): part is string => !!part).join(' · ');
  return (
    <span className="codev-site-state">
      <span className="codev-site-state__word" data-glyph={status.glyph}>{status.word}</span>
      {rest && <span className="codev-site-muted"> · {rest}</span>}
    </span>
  );
}

function BuilderItem({ ws, builder, ctx }: { ws: SiteWorkspaceNode; builder: SiteBuilderNode; ctx: RowContext }) {
  const dashboard = builderDashboardTarget(ws, builder);
  return (
    <TreeItem id={builder.key} textValue={builder.id} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level }) => (
          <Row
            rowKey={builder.key}
            kind="builder"
            level={level}
            icons={<OpenIcons dashboard={dashboard} ide={builderIdeTarget(builder, ctx.ide)} onOpenIde={ctx.onOpenIde} />}
          >
            <span className="codev-site-chevron-space" aria-hidden="true" />
            {/* The builder's state word is its glyph's name and tooltip, not printed (R7). */}
            <StateGlyph glyph={builder.status.glyph} label={builder.status.text} />
            <div className="codev-site-row__main">
              <Link className="codev-site-row__name codev-site-mono" href={dashboard.href} {...NEW_TAB}>{builder.id}</Link>
              {builder.issueTitle && <span className="codev-site-row__title">{builder.issueTitle}</span>}
              {builder.status.ask && <span className="codev-site-asking">{builder.status.ask}</span>}
              <span className="codev-site-row__facts">
                <span className="codev-site-muted codev-site-nowrap">{builder.phase}</span>
                {builder.gate && <span className="codev-site-chip">{builder.gate.text}</span>}
                {builder.pr && <span className="codev-site-chip">{builder.pr.text}</span>}
              </span>
            </div>
          </Row>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

function FinishedFoldItem({ ws, fold, ctx }: { ws: SiteWorkspaceNode; fold: SiteFinishedFold; ctx: RowContext }) {
  return (
    <TreeItem id={fold.key} textValue={fold.label} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <Row rowKey={fold.key} kind="fold" level={level}>
            <Chevron hasChildItems={hasChildItems} />
            <span className="codev-site-row__main codev-site-muted">{fold.label}</span>
          </Row>
        )}
      </TreeItemContent>
      {fold.builders.map((builder) => <BuilderItem key={builder.key} ws={ws} builder={builder} ctx={ctx} />)}
    </TreeItem>
  );
}

function ArchitectItem({ ws, architect, ctx }: { ws: SiteWorkspaceNode; architect: SiteArchitectNode; ctx: RowContext }) {
  const dashboard = architectDashboardTarget(ws, architect);
  const label = architect.name ?? 'no architect';
  return (
    <TreeItem id={architect.key} textValue={label} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <Row
            rowKey={architect.key}
            kind="architect"
            level={level}
            icons={<OpenIcons dashboard={dashboard} ide={architectIdeTarget(ws, ctx.ide)} onOpenIde={ctx.onOpenIde} />}
          >
            <Chevron hasChildItems={hasChildItems} />
            {/* Its state is printed beside it, so the glyph is not read out as well. */}
            {architect.status
              ? <StateGlyph glyph={architect.status.glyph} label={null} />
              : <span className="codev-site-glyph-space" aria-hidden="true" />}
            <div className="codev-site-row__main">
              {architect.name !== null
                ? <Link className="codev-site-row__name" href={dashboard.href} {...NEW_TAB}>{architect.name}</Link>
                : <span className="codev-site-row__name codev-site-muted">no architect</span>}
              {architect.name !== null && <span className="codev-site-role">architect</span>}
              {architect.status && <StateText status={architect.status} />}
            </div>
          </Row>
        )}
      </TreeItemContent>
      {architect.builders.map((builder) => <BuilderItem key={builder.key} ws={ws} builder={builder} ctx={ctx} />)}
      {architect.finished && <FinishedFoldItem ws={ws} fold={architect.finished} ctx={ctx} />}
    </TreeItem>
  );
}

/**
 * The row's question before a stop (Issue #2061), in place, with no dialog: Stop and Cancel, the
 * focus on Cancel. Cancel, Escape, or the focus leaving the question puts the row back.
 */
function StopConfirm({ ws, ctx }: { ws: SiteWorkspaceNode; ctx: RowContext }) {
  const questionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <span
      className="codev-site-confirm"
      role="group"
      aria-labelledby={questionId}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        ctx.onCancelStop(ws, true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) ctx.onCancelStop(ws, false);
      }}
    >
      <span id={questionId} className="codev-site-confirm__question">{stopQuestion(ws.name, ws.architectCount, ws.builderCount)}</span>
      <Button className="codev-site-button codev-site-button--danger" onPress={() => ctx.onConfirmStop(ws)}>Stop</Button>
      <Button ref={cancel} className="codev-site-button" onPress={() => ctx.onCancelStop(ws, true)}>Cancel</Button>
    </span>
  );
}

function WorkspaceItem({ ws, ctx }: { ws: SiteWorkspaceNode; ctx: RowContext }) {
  const dashboard = workspaceDashboardTarget(ws);
  const stop = ctx.stops.get(ws.path);
  const stopping = stop?.phase === 'stopping';
  const ide = workspaceIdeTarget(ws, ctx.ide);
  return (
    <TreeItem id={ws.key} textValue={ws.name} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems, isExpanded }) => (
          <Row
            rowKey={ws.key}
            kind="workspace"
            level={level}
            title={ws.path}
            icons={(
              <span className="codev-site-row__actions">
                {stop?.phase !== 'asking' && (
                  <Button
                    className="codev-site-button codev-site-stop"
                    aria-label={`Stop ${ws.name}`}
                    isDisabled={stopping}
                    onPress={() => ctx.onAskStop(ws)}
                  >
                    {stopping ? 'Stopping…' : 'Stop'}
                  </Button>
                )}
                <OpenIcons
                  dashboard={dashboard}
                  ide={stopping ? { ...ide, disabledReason: `The ${SITE_NOUN.one} is stopping.` } : ide}
                  onOpenIde={ctx.onOpenIde}
                />
              </span>
            )}
          >
            <Chevron hasChildItems={hasChildItems} />
            <div className="codev-site-row__main">
              <Link className="codev-site-row__name codev-site-row__name--workspace" href={dashboard.href} {...NEW_TAB}>{ws.name}</Link>
              <span className="codev-site-muted">
                {ws.summary}{!isExpanded && ws.idle ? ` · ${ws.idle}` : ''}
              </span>
              {ws.decisionsChip && <span className="codev-site-chip" data-tone="attention">{ws.decisionsChip}</span>}
              {ws.askingChip && <span className="codev-site-chip" data-tone="attention">{ws.askingChip}</span>}
              {ws.error && <span className="codev-site-row__error">Its agents could not all be read: {ws.error}</span>}
              {ctx.adoptedKey === ws.key && <span className="codev-site-row__note">{ADOPTED_TEXT}</span>}
              {stop?.phase === 'asking' && <StopConfirm ws={ws} ctx={ctx} />}
              {stop?.phase === 'failed' && <span className="codev-site-row__error" role="alert">{stop.error}</span>}
            </div>
          </Row>
        )}
      </TreeItemContent>
      {ws.architects.map((architect) => <ArchitectItem key={architect.key} ws={ws} architect={architect} ctx={ctx} />)}
    </TreeItem>
  );
}

function StoppedWorkspaceItem({ ws, ctx }: { ws: SiteStoppedWorkspaceNode; ctx: RowContext }) {
  const start = ctx.starts.get(ws.path);
  return (
    <TreeItem id={ws.key} textValue={ws.name} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level }) => (
          <Row rowKey={ws.key} kind="stopped-workspace" level={level} title={ws.path}>
            <span className="codev-site-chevron-space" aria-hidden="true" />
            <div className="codev-site-row__main">
              <span className="codev-site-row__name">{ws.name}</span>
              {ws.decisionsChip && <span className="codev-site-chip" data-tone="attention">{ws.decisionsChip}</span>}
              {start?.error && <span className="codev-site-row__error" role="alert">Could not start it: {start.error}</span>}
            </div>
            <Button
              className="codev-site-button"
              aria-label={`Start ${ws.name}`}
              isDisabled={start?.pending === true}
              onPress={() => ctx.onStart(ws.path)}
            >
              {start?.pending ? 'Starting…' : 'Start'}
            </Button>
          </Row>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

function StoppedGroupItem({ group, ctx }: { group: SiteStoppedGroup; ctx: RowContext }) {
  return (
    <TreeItem id={group.key} textValue={group.label} className="codev-site-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <Row rowKey={group.key} kind="stopped-group" level={level}>
            <Chevron hasChildItems={hasChildItems} />
            <span className="codev-site-row__main codev-site-muted">{group.label}</span>
          </Row>
        )}
      </TreeItemContent>
      {group.workspaces.map((ws) => <StoppedWorkspaceItem key={ws.key} ws={ws} ctx={ctx} />)}
    </TreeItem>
  );
}

/**
 * Issue #2061: the header's Add form, in place: a directory on Tower's machine, Add and Cancel. A
 * refusal keeps the form and the path and says, in the view's words, why; Escape or Cancel closes it
 * (not while adding).
 */
function AddForm({ onAdd, onClose }: { onAdd: (path: string) => Promise<void>; onClose: () => void }) {
  const fieldId = useId();
  const adoptId = useId();
  const cloneId = useId();
  const errorId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [path, setPath] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { field.current?.focus(); }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const typed = path.trim();
    if (pending || typed === '') return;
    setPending(true);
    setError(null);
    onAdd(typed).then(
      () => onClose(),
      (err: unknown) => {
        setPending(false);
        setError(errorMessage(err));
        field.current?.focus();
      },
    );
  };
  return (
    <form
      className="codev-site-add"
      aria-label={`Add a ${SITE_NOUN.one}`}
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || pending) return;
        event.preventDefault();
        onClose();
      }}
    >
      <label className="codev-site-add__label" htmlFor={fieldId}>Directory on Tower's machine</label>
      <div className="codev-site-add__line">
        <input
          id={fieldId}
          ref={field}
          className="codev-site-filter__input codev-site-add__input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="~/Development/project"
          value={path}
          aria-describedby={[adoptId, cloneId, ...(error ? [errorId] : [])].join(' ')}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setPath(event.target.value)}
        />
        <Button type="submit" className="codev-site-button" isPending={pending} isDisabled={!pending && path.trim() === ''}>
          {pending ? 'Adding…' : 'Add'}
        </Button>
        <Button className="codev-site-button" isDisabled={pending} onPress={onClose}>Cancel</Button>
      </div>
      <p id={adoptId} className="codev-site-add__hint">A directory without codev/ is adopted: Codev's files are added to it.</p>
      <p id={cloneId} className="codev-site-add__hint">To clone a repository first, ask the Site Manager.</p>
      {error && <p id={errorId} className="codev-site-row__error" role="alert">{error}</p>}
    </form>
  );
}

export interface SiteTreeSectionProps {
  /** The tree; null before the first agents read has answered. */
  tree: SiteTreeModel | null;
  /** What the agents read's failure line says; null when there is nothing to say (or it is said once above). */
  problemText: string | null;
  /** Whether the agents read has failed before any answer. */
  firstReadFailed: boolean;
  /** Whether to say the agents are being read while there is no tree (not while Tower is said to be unreachable). */
  showReading: boolean;
  ide: SiteIdeAvailability | null;
  memory: ExpansionMemory;
  onOpenIde: (folder: string) => void;
  /** Start a stopped workspace; rejects with why it could not. */
  onStartWorkspace: (path: string) => Promise<void>;
  /** Issue #2061: add the directory at `path` as a workspace; rejects with why Tower refused it. */
  onAddWorkspace: (path: string) => Promise<void>;
  /**
   * Issue #2061: stop the running workspace at `path`, after its row's confirmation. Resolves once a
   * read shows it stopped; rejects with the row's line when Tower refused it or the read did not.
   */
  onStopWorkspace: (path: string) => Promise<void>;
  /** The row of a workspace added on this visit whose directory Tower adopted; null for none. */
  adoptedKey?: string | null;
  /**
   * Issue #2060: a row the Overview sent the person to, for this visit (null once they leave the
   * tab): its ancestors open, and it too when it has rows under it, without touching what is
   * remembered; a filter that would hide it is cleared; it comes into view and takes the focus,
   * once for each `seq`. Issue #2061: with `focusIfFree` (a landing after Add or Stop, which a read
   * settles later) it takes the focus only if the person has not moved it on meanwhile.
   */
  reveal?: { key: string; seq: number; focusIfFree?: boolean } | null;
}

/** A visit from the Overview: the rows it opens on top of the rest, until the person leaves the tab. */
interface Landing {
  seq: number;
  key: string;
  open: ReadonlySet<string>;
  focusIfFree: boolean;
}

/**
 * Whether a landing that follows a later answer may take the focus: only when the focus is nowhere,
 * or on this section's own buttons and rows, where the act left it. Not from a text field (the
 * filter, the Add form) or from elsewhere on the page (the Site Manager's terminal).
 */
function focusIsFree(section: HTMLElement): boolean {
  const active = section.ownerDocument.activeElement;
  if (active === null || active === section.ownerDocument.body) return true;
  if (!section.contains(active)) return false;
  return !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable));
}

/** The keys of the rows that have rows under them: the only ones that can be open. */
function rowsWithChildren(tree: SiteTreeModel): Set<string> {
  const keys = new Set<string>();
  for (const ws of tree.running) {
    if (ws.architects.length > 0) keys.add(ws.key);
    for (const architect of ws.architects) {
      if (architect.builders.length > 0 || architect.finished) keys.add(architect.key);
      if (architect.finished) keys.add(architect.finished.key);
    }
  }
  if (tree.stopped.workspaces.length > 0) keys.add(tree.stopped.key);
  return keys;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function SiteTreeSection({
  tree, problemText, firstReadFailed, showReading, ide, memory, onOpenIde, onStartWorkspace, onAddWorkspace, onStopWorkspace,
  adoptedKey = null, reveal = null,
}: SiteTreeSectionProps) {
  const headingId = useId();
  const filterId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const remembered = useSyncExternalStore(memory.subscribe, memory.get);

  const [landing, setLanding] = useState<Landing | null>(null);
  if (reveal === null && landing !== null) setLanding(null);
  if (reveal !== null && reveal.seq !== landing?.seq && tree !== null) {
    const place = siteRowPlace(tree, reveal.key);
    const filteredNow = filterSiteTree(tree, query);
    if (place !== null && filteredNow !== null && siteRowPlace(filteredNow.tree, reveal.key) === null) setQuery('');
    const open = place === null ? [] : [...place.ancestors, ...(place.hasChildren ? [reveal.key] : [])];
    setLanding({ seq: reveal.seq, key: reveal.key, open: new Set(open), focusIfFree: reveal.focusIfFree === true });
  }

  const filtered = useMemo(() => (tree === null ? null : filterSiteTree(tree, query)), [tree, query]);
  const shown = filtered?.tree ?? tree;

  // While filtering: what the person opens or closes in the filtered view, dropped when the query changes.
  const normalized = normalizeSiteFilter(query);
  const [filterChoices, setFilterChoices] = useState<{ query: string; open: ReadonlyMap<string, boolean> }>({ query: '', open: new Map() });
  const choices = filterChoices.query === normalized ? filterChoices.open : new Map<string, boolean>();

  // Rows open on screen without the filter, so a live update never closes one (R8d).
  const onScreen = useRef<ReadonlySet<string>>(new Set());
  const { expanded, base } = useMemo(() => {
    if (shown === null) return { expanded: new Set<string>(), base: new Set<string>() };
    let open: Set<string>;
    if (filtered) {
      open = siteExpandedKeys(shown, remembered, filtered.expand);
      for (const [key, isOpen] of choices) {
        if (isOpen) open.add(key);
        else open.delete(key);
      }
    } else {
      open = siteExpandedKeys(shown, remembered);
      for (const key of onScreen.current) {
        if (remembered.get(key) !== false) open.add(key);
      }
    }
    // Only a row with rows under it is open: an architect with no builders is a leaf, so Left from
    // it moves to its workspace rather than closing nothing.
    const parents = rowsWithChildren(shown);
    const withParents = (keys: Iterable<string>) => new Set([...keys].filter((key) => parents.has(key)));
    // What a visit from the Overview opens is on top, and is not kept on screen after the visit.
    return { expanded: withParents([...open, ...(landing?.open ?? [])]), base: withParents(open) };
  }, [shown, filtered, remembered, choices, landing]);
  useEffect(() => {
    if (!filtered) onScreen.current = base;
  }, [filtered, base]);

  // The row the Overview sent the person to comes into view and takes the focus, once it is on
  // screen: React Aria draws a tree's rows a render after the tree itself, so this waits for it.
  const focusedLanding = useRef<number | null>(null);
  useEffect(() => {
    const section = sectionRef.current;
    if (landing === null || focusedLanding.current === landing.seq || section === null) return;
    const land = (): boolean => {
      const marker = [...section.querySelectorAll<HTMLElement>('[data-row-key]')].find((element) => element.dataset.rowKey === landing.key);
      const row = marker?.closest<HTMLElement>('[role="row"]') ?? null;
      if (row === null) return false;
      focusedLanding.current = landing.seq;
      row.scrollIntoView({ block: 'start' });
      if (!landing.focusIfFree || focusIsFree(section)) row.focus({ preventScroll: true });
      return true;
    };
    if (land()) return;
    // A row the tree no longer has (it stopped, or its agent left): the tab alone is shown.
    if (shown === null || siteRowPlace(shown, landing.key) === null) {
      focusedLanding.current = landing.seq;
      return;
    }
    const observer = new MutationObserver(() => {
      if (land()) observer.disconnect();
    });
    observer.observe(section, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [landing, shown]);

  const onExpandedChange = (keys: Set<Key>) => {
    const changed = [...new Set([...expanded, ...keys as Set<string>])].filter((key) => expanded.has(key) !== keys.has(key));
    // A row the visit opened that the person opens or closes is theirs from then on.
    if (landing !== null && changed.some((key) => landing.open.has(key))) {
      setLanding({ ...landing, open: new Set([...landing.open].filter((key) => !changed.includes(key))) });
    }
    if (filtered) {
      const open = new Map(choices);
      for (const key of changed) open.set(key, keys.has(key));
      setFilterChoices({ query: normalized, open });
      return;
    }
    for (const key of changed) {
      if (isRememberedRowKey(key)) memory.set(key, keys.has(key));
    }
  };

  const [starts, setStarts] = useState<ReadonlyMap<string, StartState>>(() => new Map());
  const setStart = (path: string, state: StartState | null) => setStarts((prev) => {
    const next = new Map(prev);
    if (state) next.set(path, state);
    else next.delete(path);
    return next;
  });
  // Issue #2061: each running workspace's stop, and where the focus goes once its row has redrawn.
  const [stops, setStops] = useState<ReadonlyMap<string, StopState>>(() => new Map());
  const setStop = (path: string, update: (current: StopState | undefined) => StopState | null) => setStops((prev) => {
    const next = new Map(prev);
    const state = update(prev.get(path));
    if (state) next.set(path, state);
    else next.delete(path);
    return next;
  });
  // React Aria draws a row's new content a render after this one, so the focus waits for it.
  const focusAfter = useRef<{ key: string; on: 'row' | 'stop' } | null>(null);
  useEffect(() => {
    const section = sectionRef.current;
    if (focusAfter.current === null || section === null) return;
    // A row the tree no longer shows (it stopped meanwhile, or the filter hides it) takes nothing:
    // left armed, a later row with that key would take the focus long after the act.
    if (shown === null || siteRowPlace(shown, focusAfter.current.key) === null) {
      focusAfter.current = null;
      return;
    }
    const focus = (): boolean => {
      const want = focusAfter.current;
      if (want === null) return true;
      const marker = [...section.querySelectorAll<HTMLElement>('[data-row-key]')].find((element) => element.dataset.rowKey === want.key);
      const target = want.on === 'stop' ? marker?.querySelector<HTMLElement>('.codev-site-stop') : marker?.closest<HTMLElement>('[role="row"]');
      if (!target) return false;
      focusAfter.current = null;
      target.focus();
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(section, { childList: true, subtree: true });
    return () => observer.disconnect();
  });
  // A question or a refusal belongs to a running row: one whose workspace is no longer running is dropped.
  const running = tree?.running;
  useEffect(() => {
    const paths = new Set(running?.map((ws) => ws.path) ?? []);
    setStops((prev) => {
      const gone = [...prev].filter(([path, state]) => state.phase !== 'stopping' && !paths.has(path));
      if (gone.length === 0) return prev;
      const next = new Map(prev);
      for (const [path] of gone) next.delete(path);
      return next;
    });
  }, [running]);

  const ctx: RowContext = {
    ide: ide ?? IDE_NOT_KNOWN_YET,
    onOpenIde,
    starts,
    onStart: (path) => {
      setStart(path, { pending: true, error: null });
      onStartWorkspace(path).then(
        () => setStart(path, null),
        (err: unknown) => setStart(path, { pending: false, error: errorMessage(err) }),
      );
    },
    stops,
    adoptedKey,
    onAskStop: (ws) => setStop(ws.path, () => ({ phase: 'asking' })),
    onCancelStop: (ws, refocus) => {
      if (stops.get(ws.path)?.phase !== 'asking') return;
      if (refocus) focusAfter.current = { key: ws.key, on: 'stop' };
      setStop(ws.path, (current) => (current?.phase === 'asking' ? null : current ?? null));
    },
    onConfirmStop: (ws) => {
      focusAfter.current = { key: ws.key, on: 'row' };
      setStop(ws.path, () => ({ phase: 'stopping' }));
      onStopWorkspace(ws.path).then(
        () => setStop(ws.path, () => null),
        (err: unknown) => setStop(ws.path, () => ({ phase: 'failed', error: errorMessage(err) })),
      );
    },
  };

  // Issue #2061: the header's Add, and its form in place while open.
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);
  const closeAdd = () => {
    setAdding(false);
    focusAdd.current = true;
  };
  useEffect(() => {
    if (adding || !focusAdd.current) return;
    focusAdd.current = false;
    addButton.current?.focus();
  }, [adding]);

  const nothingMatches = filtered !== null && filtered.matches === 0;
  const nothingRunning = shown !== null && !filtered && shown.running.length === 0;

  return (
    <section className="codev-site-workspaces" aria-labelledby={headingId} ref={sectionRef}>
      <header className="codev-site-workspaces__header">
        <h2 id={headingId} className="codev-site-heading">{capitalized(SITE_NOUN.many)}</h2>
        {tree && <span className="codev-site-muted">{tree.counts}</span>}
        <span className="codev-site-spacer" />
        {!adding && (
          <Button ref={addButton} className="codev-site-button" aria-label={`Add a ${SITE_NOUN.one}`} onPress={() => setAdding(true)}>Add</Button>
        )}
        <label className="codev-site-filter" htmlFor={filterId}>
          <span className="codev-site-muted">Filter</span>
          <input
            id={filterId}
            className="codev-site-filter__input"
            type="search"
            placeholder={`${SITE_NOUN.one}, agent or issue`}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </header>
      {adding && <AddForm onAdd={onAddWorkspace} onClose={closeAdd} />}
      {problemText && (
        <p className="codev-site-note" role={firstReadFailed ? 'alert' : 'status'}>{problemText}</p>
      )}
      {shown === null && !problemText && showReading && <p className="codev-site-note">Reading the site's agents…</p>}
      {nothingMatches && <p className="codev-site-empty" role="status">Nothing matches “{query.trim()}”.</p>}
      {nothingRunning && (
        <p className="codev-site-empty">
          No {SITE_NOUN.one} is running. To start one, use Add above or ask the Site Manager on the left
          {shown.stopped.count > 0 ? ', or use its Start button below.' : '.'}
        </p>
      )}
      {shown !== null && !nothingMatches && (shown.running.length > 0 || shown.stopped.workspaces.length > 0) && (
        <Tree
          aria-labelledby={headingId}
          className="codev-site-tree"
          keyboardNavigationBehavior="tab"
          selectionMode="none"
          expandedKeys={expanded}
          onExpandedChange={onExpandedChange}
        >
          {shown.running.map((ws) => <WorkspaceItem key={ws.key} ws={ws} ctx={ctx} />)}
          {shown.stopped.workspaces.length > 0 && <StoppedGroupItem group={shown.stopped} ctx={ctx} />}
        </Tree>
      )}
    </section>
  );
}
