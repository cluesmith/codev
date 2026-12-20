/**
 * Spec 2045 (R5–R8d): the Workspaces section: its header with the filter, and the tree, workspace →
 * architect → builder, on React Aria's `Tree` (a `treegrid`). Arrows move between rows, Right and
 * Left open and close them (or move to the parent), Home and End go to the first and last row, and
 * Tab enters a row's links and buttons (`keyboardNavigationBehavior="tab"`).
 *
 * The rows are `machineTree.ts`'s model, keyed by its row keys, so a live update changes rows in place
 * and React Aria keeps focus on its row.
 *
 * Expansion (R8b, R8d): what the person opens or closes is remembered (`machineExpansion.ts`); the rest
 * follows the defaults, except that a live update never closes a row that is open on screen: a
 * workspace that stops working stays open until the person closes it. While the filter is used,
 * opening and closing apply to the filtered view only, and clearing it restores what was there.
 *
 * Issue #2061: the header's Add opens a form in place for a directory to launch; each running
 * workspace's row has a Stop, which asks in the row first and is settled by what the next agents
 * read shows (`MachineView.tsx`). Restart and Remove stay with the Machine Manager.
 *
 * Issue #2376: a host that shows the Machine Manager on a page of its own gives its row
 * (`machineManager`), first in the tree: its name, its state in the words its pane uses, and the
 * terminal icon, the name and the icon opening that page in another tab. It has no Start, Stop or
 * editor icon. The tab's texts that name the Machine Manager link to that page too.
 *
 * Issue #2344: a host that embeds these views may give no Start, Stop or Add (each prop optional
 * alone, its act absent with it), may sit at another address than the Tower's own page and show
 * workspaces whose routes do not share one base (`workspaceBase`), and may know the IDE per workspace
 * (`ideFor`). Absent, each is as on Codev's own page, which gives all three acts.
 *
 * Issue #2492: a host may put a button of its own on each architect and builder row (`agentAction`) and
 * render content under the row, inside its cell (`agentContent`), for example the agent's live session.
 * The section holds no open state for them: what is open is what the host returns. Keys, presses and
 * focus inside the content stay there and never reach the tree. Absent, or returning null, the row
 * renders as it did before.
 */

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, SyntheticEvent } from 'react';
import { Button, Link, Tree, TreeItem, TreeItemContent } from 'react-aria-components';
import type { Key } from 'react-aria-components';
import ChevronRight from 'lucide-react/icons/chevron-right';
import type { MachineArchitectRow, MachineBuilderRow, MachineIdeAvailability } from '@cluesmith/codev-types';
import { machineManagerStateWord } from '../pane/machineManagerWord.js';
import { ADOPTED_TEXT, stopQuestion } from './machineActions.js';
import { filterMachineTree, machineManagerMatches, normalizeMachineFilter } from './machineFilter.js';
import { capitalized, MACHINE_NOUN } from './machineNoun.js';
import { isRememberedRowKey, machineExpandedKeys } from './machineExpansion.js';
import type { ExpansionMemory } from './machineExpansion.js';
import type {
  MachineAgentStatus,
  MachineArchitectNode,
  MachineBuilderNode,
  MachineFinishedFold,
  MachineManagerRow,
  MachineStoppedGroup,
  MachineStoppedWorkspaceNode,
  MachineTree as MachineTreeModel,
  MachineWorkspaceNode,
} from './machineTree.js';
import { MACHINE_MANAGER_NAME, machineRowKey, machineRowPlace } from './machineTree.js';
import {
  architectDashboardTarget,
  architectIdeTarget,
  builderDashboardTarget,
  builderIdeTarget,
  dashboardBase,
  workspaceDashboardTarget,
  workspaceIdeTarget,
} from './targets.js';
import { ideAvailability, MachineManagerIcon, MachineManagerMention, NEW_TAB, OpenIcons, StateGlyph } from './MachineParts.js';

/** Issue #2492: the workspace an agent row belongs to. */
export interface MachineAgentWorkspaceRef {
  path: string;
  name: string;
}

/**
 * Issue #2492: an agent row, as both of a host's agent hooks receive it: its kind, its stable key (the
 * tree's row key, `machineRowKey`), its workspace, its node and the agents read's row it was built from
 * (an architect's is null when it is not running).
 */
export type MachineAgentRowRef =
  | { kind: 'architect'; key: string; workspace: MachineAgentWorkspaceRef; node: MachineArchitectNode; row: MachineArchitectRow | null }
  | { kind: 'builder'; key: string; workspace: MachineAgentWorkspaceRef; node: MachineBuilderNode; row: MachineBuilderRow };

/** Issue #2492: the button a host puts on an agent row. */
export interface MachineAgentAction {
  /** Its accessible name ("Open the session of builder-aspir-42"). Required and non-empty. */
  label: string;
  /** What it shows; the label when absent. */
  content?: ReactNode;
  onPress: () => void;
  /** Given: it reports whether the row's content is open (`aria-expanded`), and names it (`aria-controls`) while open. */
  expanded?: boolean;
  isDisabled?: boolean;
}

interface RowContext {
  /** The IDE's availability for the workspace at `path`. */
  ideFor: (path: string) => MachineIdeAvailability;
  /** The base, ending in `/`, of every link to the workspace at `path`. */
  baseFor: (path: string) => string;
  onOpenIde: (folder: string) => void;
  starts: ReadonlyMap<string, StartState>;
  /** Null when the host gives no Start. */
  onStart: ((path: string) => void) | null;
  /** Whether the host gives Stop. */
  canStop: boolean;
  stops: ReadonlyMap<string, StopState>;
  /** The row of a workspace added on this visit whose directory Tower adopted. */
  adoptedKey: string | null;
  onAskStop: (ws: MachineWorkspaceNode) => void;
  /** Put the row back; `refocus` returns the focus to its Stop (Cancel, Escape), not when the focus moved away. */
  onCancelStop: (ws: MachineWorkspaceNode, refocus: boolean) => void;
  onConfirmStop: (ws: MachineWorkspaceNode) => void;
  /** Issue #2492: the host's button for an agent row; null when it gives none. */
  agentAction: ((agent: MachineAgentRowRef) => MachineAgentAction | null) | null;
  /** Issue #2492: the host's content under an agent row; null when it gives none. */
  agentContent: ((agent: MachineAgentRowRef) => ReactNode | null) | null;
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
    <div className={`codev-machine-row codev-machine-row--${kind}`} data-level={level} data-row-key={rowKey} title={title}>
      {children}
      {icons}
    </div>
  );
}

function Chevron({ hasChildItems }: { hasChildItems: boolean }) {
  if (!hasChildItems) return <span className="codev-machine-chevron-space" aria-hidden="true" />;
  return (
    <Button slot="chevron" className="codev-machine-chevron">
      <ChevronRight aria-hidden="true" focusable="false" size={14} />
    </Button>
  );
}

/** "Working · 2 min": the word in the state's colour, then what it asks or left running, and its age. */
function StateText({ status }: { status: MachineAgentStatus }) {
  const rest = [status.ask, status.background, status.age].filter((part): part is string => !!part).join(' · ');
  return (
    <span className="codev-machine-state">
      <span className="codev-machine-state__word" data-glyph={status.glyph}>{status.word}</span>
      {rest && <span className="codev-machine-muted"> · {rest}</span>}
    </span>
  );
}

/** Issue #2492: an event from inside a row's content goes no further, so the tree never acts on it. */
function stopAtSlot(event: SyntheticEvent) {
  event.stopPropagation();
}

/**
 * Issue #2492: a key from inside a row's content goes no further, save Tab: the row hands Tab on as it
 * does from its own controls, so Tab from the content's last stop leaves the tree, as it does from a
 * closed row's last icon, rather than landing on the next row's links (the tree is one tab stop).
 */
function stopKeyAtSlot(event: ReactKeyboardEvent) {
  if (event.key !== 'Tab') event.stopPropagation();
}

/**
 * Issue #2492: an architect's or builder's row with what its host gives for it: the action before the
 * row's open icons, and the content under the row's line, in the same cell, at full width. Rendered from
 * the row's `TreeItemContent`, so the hooks are asked only for a row that is drawn. With neither, the
 * row's markup is what it was before the hooks.
 */
function AgentRow({ agent, ctx, openIcons, children }: {
  agent: MachineAgentRowRef;
  ctx: RowContext;
  openIcons: ReactNode;
  /** The row's line, given its icons. */
  children: (icons: ReactNode) => ReactNode;
}) {
  const slotId = useId();
  const action = ctx.agentAction?.(agent) ?? null;
  const content = ctx.agentContent?.(agent) ?? null;
  const unnamed = action !== null && action.label.trim() === '';
  useEffect(() => {
    if (unnamed) console.error(`MachineTreeSection: the agent action for row ${agent.key} has an empty label, so it is not rendered.`);
  }, [unnamed, agent.key]);
  const shown = unnamed ? null : action;
  const icons = shown === null ? openIcons : (
    <span className="codev-machine-row__actions">
      <Button
        className="codev-machine-button codev-machine-agent-action"
        aria-label={shown.label}
        aria-expanded={shown.expanded}
        aria-controls={shown.expanded === true && content !== null ? slotId : undefined}
        isDisabled={shown.isDisabled}
        onPress={shown.onPress}
      >
        {shown.content ?? shown.label}
      </Button>
      {openIcons}
    </span>
  );
  return (
    <>
      {children(icons)}
      {content !== null && (
        <div
          id={slotId}
          className="codev-machine-agent-slot"
          // A press on the content's own area focuses the content, not the row around it (the nearest
          // focusable element the browser would otherwise give it to). Not a tab stop.
          tabIndex={-1}
          onKeyDown={stopKeyAtSlot}
          onKeyUp={stopKeyAtSlot}
          onPointerDown={stopAtSlot}
          onPointerUp={stopAtSlot}
          onMouseDown={stopAtSlot}
          onMouseUp={stopAtSlot}
          onClick={stopAtSlot}
          onFocus={stopAtSlot}
        >
          {content}
        </div>
      )}
    </>
  );
}

function workspaceRef(ws: MachineWorkspaceNode): MachineAgentWorkspaceRef {
  return { path: ws.path, name: ws.name };
}

function BuilderItem({ ws, builder, ctx }: { ws: MachineWorkspaceNode; builder: MachineBuilderNode; ctx: RowContext }) {
  const dashboard = builderDashboardTarget(ws, ctx.baseFor(ws.path), builder);
  return (
    <TreeItem id={builder.key} textValue={builder.id} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level }) => (
          <AgentRow
            agent={{ kind: 'builder', key: builder.key, workspace: workspaceRef(ws), node: builder, row: builder.row }}
            ctx={ctx}
            openIcons={<OpenIcons dashboard={dashboard} ide={builderIdeTarget(builder, ctx.ideFor(ws.path))} onOpenIde={ctx.onOpenIde} />}
          >
            {(icons) => (
              <Row
                rowKey={builder.key}
                kind="builder"
                level={level}
                icons={icons}
              >
                <span className="codev-machine-chevron-space" aria-hidden="true" />
                {/* The builder's state word is its glyph's name and tooltip, not printed (R7). */}
                <StateGlyph glyph={builder.status.glyph} label={builder.status.text} />
                <div className="codev-machine-row__main">
                  <Link className="codev-machine-row__name codev-machine-mono" href={dashboard.href} {...NEW_TAB}>{builder.id}</Link>
                  {builder.issueTitle && <span className="codev-machine-row__title">{builder.issueTitle}</span>}
                  {builder.status.ask && <span className="codev-machine-asking">{builder.status.ask}</span>}
                  {builder.status.background && <span className="codev-machine-muted codev-machine-nowrap">{builder.status.background}</span>}
                  <span className="codev-machine-row__facts">
                    {/* Spec 2458: the builder's estimate inside the phase's own span, so the two never part. */}
                    <span className="codev-machine-muted codev-machine-nowrap">
                      {builder.phase}
                      {builder.estimate !== null && (
                        <>
                          {' · '}
                          <span className="codev-machine-visually-hidden">builder's estimate </span>
                          {`${builder.estimate}%`}
                        </>
                      )}
                    </span>
                    {builder.gate && <span className="codev-machine-chip">{builder.gate.text}</span>}
                    {builder.pr && <span className="codev-machine-chip">{builder.pr.text}</span>}
                  </span>
                </div>
              </Row>
            )}
          </AgentRow>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

function FinishedFoldItem({ ws, fold, ctx }: { ws: MachineWorkspaceNode; fold: MachineFinishedFold; ctx: RowContext }) {
  return (
    <TreeItem id={fold.key} textValue={fold.label} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <Row rowKey={fold.key} kind="fold" level={level}>
            <Chevron hasChildItems={hasChildItems} />
            <span className="codev-machine-row__main codev-machine-muted">{fold.label}</span>
          </Row>
        )}
      </TreeItemContent>
      {fold.builders.map((builder) => <BuilderItem key={builder.key} ws={ws} builder={builder} ctx={ctx} />)}
    </TreeItem>
  );
}

function ArchitectItem({ ws, architect, ctx }: { ws: MachineWorkspaceNode; architect: MachineArchitectNode; ctx: RowContext }) {
  const dashboard = architectDashboardTarget(ws, ctx.baseFor(ws.path), architect);
  const label = architect.name ?? 'no architect';
  return (
    <TreeItem id={architect.key} textValue={label} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <AgentRow
            agent={{ kind: 'architect', key: architect.key, workspace: workspaceRef(ws), node: architect, row: architect.row }}
            ctx={ctx}
            openIcons={<OpenIcons dashboard={dashboard} ide={architectIdeTarget(ws, ctx.ideFor(ws.path))} onOpenIde={ctx.onOpenIde} />}
          >
            {(icons) => (
              <Row
                rowKey={architect.key}
                kind="architect"
                level={level}
                icons={icons}
              >
                <Chevron hasChildItems={hasChildItems} />
                {/* Its state is printed beside it, so the glyph is not read out as well. */}
                {architect.status
                  ? <StateGlyph glyph={architect.status.glyph} label={null} />
                  : <span className="codev-machine-glyph-space" aria-hidden="true" />}
                <div className="codev-machine-row__main">
                  {architect.name !== null
                    ? <Link className="codev-machine-row__name" href={dashboard.href} {...NEW_TAB}>{architect.name}</Link>
                    : <span className="codev-machine-row__name codev-machine-muted">no architect</span>}
                  {architect.name !== null && <span className="codev-machine-role">architect</span>}
                  {architect.status && <StateText status={architect.status} />}
                  {architect.notStarted !== null && <span className="codev-machine-state codev-machine-muted">{architect.notStarted}</span>}
                </div>
              </Row>
            )}
          </AgentRow>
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
function StopConfirm({ ws, ctx }: { ws: MachineWorkspaceNode; ctx: RowContext }) {
  const questionId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <span
      className="codev-machine-confirm"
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
      <span id={questionId} className="codev-machine-confirm__question">{stopQuestion(ws.name, ws.architectCount, ws.builderCount)}</span>
      <Button className="codev-machine-button codev-machine-button--danger" onPress={() => ctx.onConfirmStop(ws)}>Stop</Button>
      <Button ref={cancel} className="codev-machine-button" onPress={() => ctx.onCancelStop(ws, true)}>Cancel</Button>
    </span>
  );
}

function WorkspaceItem({ ws, ctx }: { ws: MachineWorkspaceNode; ctx: RowContext }) {
  const dashboard = workspaceDashboardTarget(ws, ctx.baseFor(ws.path));
  const stop = ctx.stops.get(ws.path);
  const stopping = stop?.phase === 'stopping';
  const ide = workspaceIdeTarget(ws, ctx.ideFor(ws.path));
  return (
    <TreeItem id={ws.key} textValue={ws.name} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems, isExpanded }) => (
          <Row
            rowKey={ws.key}
            kind="workspace"
            level={level}
            title={ws.path}
            icons={(
              <span className="codev-machine-row__actions">
                {ctx.canStop && stop?.phase !== 'asking' && (
                  <Button
                    className="codev-machine-button codev-machine-stop"
                    aria-label={`Stop ${ws.name}`}
                    isDisabled={stopping}
                    onPress={() => ctx.onAskStop(ws)}
                  >
                    {stopping ? 'Stopping…' : 'Stop'}
                  </Button>
                )}
                <OpenIcons
                  dashboard={dashboard}
                  ide={stopping ? { ...ide, disabledReason: `The ${MACHINE_NOUN.one} is stopping.` } : ide}
                  onOpenIde={ctx.onOpenIde}
                />
              </span>
            )}
          >
            <Chevron hasChildItems={hasChildItems} />
            <div className="codev-machine-row__main">
              <Link className="codev-machine-row__name codev-machine-row__name--workspace" href={dashboard.href} {...NEW_TAB}>{ws.name}</Link>
              <span className="codev-machine-muted">
                {ws.summary}{!isExpanded && ws.idle ? ` · ${ws.idle}` : ''}
              </span>
              {ws.decisionsChip && <span className="codev-machine-chip" data-tone="attention">{ws.decisionsChip}</span>}
              {ws.respondingChip && <span className="codev-machine-chip">{ws.respondingChip}</span>}
              {ws.error && <span className="codev-machine-row__error">Its agents could not all be read: {ws.error}</span>}
              {ctx.adoptedKey === ws.key && <span className="codev-machine-row__note">{ADOPTED_TEXT}</span>}
              {stop?.phase === 'asking' && <StopConfirm ws={ws} ctx={ctx} />}
              {stop?.phase === 'failed' && <span className="codev-machine-row__error" role="alert">{stop.error}</span>}
            </div>
          </Row>
        )}
      </TreeItemContent>
      {ws.architects.map((architect) => <ArchitectItem key={architect.key} ws={ws} architect={architect} ctx={ctx} />)}
    </TreeItem>
  );
}

function StoppedWorkspaceItem({ ws, ctx }: { ws: MachineStoppedWorkspaceNode; ctx: RowContext }) {
  const start = ctx.starts.get(ws.path);
  const { onStart } = ctx;
  return (
    <TreeItem id={ws.key} textValue={ws.name} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level }) => (
          <Row rowKey={ws.key} kind="stopped-workspace" level={level} title={ws.path}>
            <span className="codev-machine-chevron-space" aria-hidden="true" />
            <div className="codev-machine-row__main">
              <span className="codev-machine-row__name">{ws.name}</span>
              {start?.error && <span className="codev-machine-row__error" role="alert">Could not start it: {start.error}</span>}
            </div>
            {onStart && (
              <Button
                className="codev-machine-button"
                aria-label={`Start ${ws.name}`}
                isDisabled={start?.pending === true}
                onPress={() => onStart(ws.path)}
              >
                {start?.pending ? 'Starting…' : 'Start'}
              </Button>
            )}
          </Row>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

/** Issue #2376: the Machine Manager's row: its name and state, and its page by the name or the icon. */
function MachineManagerItem({ row }: { row: MachineManagerRow }) {
  const word = machineManagerStateWord(row.state);
  return (
    <TreeItem id={machineRowKey.machineManager} textValue={MACHINE_MANAGER_NAME} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level }) => (
          <Row rowKey={machineRowKey.machineManager} kind="machine-manager" level={level} icons={<MachineManagerIcon href={row.href} />}>
            <span className="codev-machine-chevron-space" aria-hidden="true" />
            <div className="codev-machine-row__main">
              <Link className="codev-machine-row__name codev-machine-row__name--workspace" href={row.href} {...NEW_TAB}>{MACHINE_MANAGER_NAME}</Link>
              {word !== null && <span className="codev-machine-muted">{word}</span>}
            </div>
          </Row>
        )}
      </TreeItemContent>
    </TreeItem>
  );
}

function StoppedGroupItem({ group, ctx }: { group: MachineStoppedGroup; ctx: RowContext }) {
  return (
    <TreeItem id={group.key} textValue={group.label} className="codev-machine-tree__item">
      <TreeItemContent>
        {({ level, hasChildItems }) => (
          <Row rowKey={group.key} kind="stopped-group" level={level}>
            <Chevron hasChildItems={hasChildItems} />
            <span className="codev-machine-row__main codev-machine-muted">{group.label}</span>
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
function AddForm({ onAdd, onClose, managerHref }: {
  onAdd: (path: string) => Promise<void>;
  onClose: () => void;
  /** Issue #2376: the Machine Manager's page, which the hint links to; null for none. */
  managerHref: string | null;
}) {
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
      className="codev-machine-add"
      aria-label={`Add a ${MACHINE_NOUN.one}`}
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || pending) return;
        event.preventDefault();
        onClose();
      }}
    >
      <label className="codev-machine-add__label" htmlFor={fieldId}>Directory on Tower's machine</label>
      <div className="codev-machine-add__line">
        <input
          id={fieldId}
          ref={field}
          className="codev-machine-filter__input codev-machine-add__input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="~/Development/project"
          value={path}
          aria-describedby={[adoptId, cloneId, ...(error ? [errorId] : [])].join(' ')}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setPath(event.target.value)}
        />
        <Button type="submit" className="codev-machine-button" isPending={pending} isDisabled={!pending && path.trim() === ''}>
          {pending ? 'Adding…' : 'Add'}
        </Button>
        <Button className="codev-machine-button" isDisabled={pending} onPress={onClose}>Cancel</Button>
      </div>
      <p id={adoptId} className="codev-machine-add__hint">A directory without codev/ is adopted: Codev's files are added to it.</p>
      <p id={cloneId} className="codev-machine-add__hint">To clone a repository first, ask <MachineManagerMention href={managerHref} />.</p>
      {error && <p id={errorId} className="codev-machine-row__error" role="alert">{error}</p>}
    </form>
  );
}

export interface MachineTreeSectionProps {
  /** The tree; null before the first agents read has answered. */
  tree: MachineTreeModel | null;
  /** What the agents read's failure line says; null when there is nothing to say (or it is said once above). */
  problemText: string | null;
  /** Whether the agents read has failed before any answer. */
  firstReadFailed: boolean;
  /** Whether to say the agents are being read while there is no tree (not while Tower is said to be unreachable). */
  showReading: boolean;
  /** The IDE's availability for every workspace, unless `ideFor` is given; null before the agents read has said it. */
  ide: MachineIdeAvailability | null;
  memory: ExpansionMemory;
  onOpenIde: (folder: string) => void;
  /**
   * Start a stopped workspace; rejects with why it could not. Issue #2344: absent, no Start on
   * stopped rows, for a host that embeds these views and gives none. Codev's own page gives it.
   */
  onStartWorkspace?: (path: string) => Promise<void>;
  /**
   * Issue #2061: add the directory at `path` as a workspace; rejects with why Tower refused it.
   * Issue #2344: absent, no Add button and no Add form. Codev's own page gives it.
   */
  onAddWorkspace?: (path: string) => Promise<void>;
  /**
   * Issue #2061: stop the running workspace at `path`, after its row's confirmation. Resolves once a
   * read shows it stopped; rejects with the row's line when Tower refused it or the read did not.
   * Issue #2344: absent, no Stop and no confirmation on running rows. Codev's own page gives it.
   */
  onStopWorkspace?: (path: string) => Promise<void>;
  /**
   * Issue #2344: the base (ending in `/`) of a workspace's routes and of every link to it, by its
   * path: every dashboard link the section draws (workspace, architect, builder, the terminal icon)
   * is built from it. Default: `./workspace/<enc>/` (`dashboardBase`).
   */
  workspaceBase?: (path: string) => string;
  /** Issue #2344: the IDE's availability for the workspace at `path`. Default: `ide`, for every workspace. */
  ideFor?: (path: string) => MachineIdeAvailability | null;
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
  /**
   * Issue #2376: the Machine Manager's row, first in the tree, from a host that shows the Machine
   * Manager on a page of its own: its state and that page. Absent or null, there is no row, and the
   * texts name the Machine Manager without a link.
   */
  machineManager?: MachineManagerRow | null;
  /**
   * Issue #2492: a button of the host's on an architect's or builder's row, before its open icons; null
   * for none on that row. Asked for every agent row drawn (its parents open, the filter not hiding it),
   * finished builders included, on every render: keep it cheap and pure. A label empty after trimming is
   * a host's bug: no button, and one `console.error` naming the row. Absent: no button on any row.
   */
  agentAction?: (agent: MachineAgentRowRef) => MachineAgentAction | null;
  /**
   * Issue #2492: content of the host's under an architect's or builder's row, in its cell at full width,
   * while the host says it is open; null for none. Asked as `agentAction` is. Keys, presses and focus
   * inside it do not reach the tree, save Tab, which moves on as from the row's own controls and leaves
   * the tree after the content's last stop; a press on the content's own area focuses the content, not
   * the row. Content that takes Tab itself gives its own way out. A row the
   * filter hides or whose parent closes takes its content down with it. Absent: nothing under any row.
   */
  agentContent?: (agent: MachineAgentRowRef) => ReactNode | null;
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
 * filter, the Add form), from a host's content under an agent row (Issue #2492: its own buttons
 * included), or from elsewhere on the page (the Machine Manager's terminal).
 */
function focusIsFree(section: HTMLElement): boolean {
  const active = section.ownerDocument.activeElement;
  if (active === null || active === section.ownerDocument.body) return true;
  if (!section.contains(active)) return false;
  if (active.closest('.codev-machine-agent-slot') !== null) return false;
  return !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable));
}

/** The keys of the rows that have rows under them: the only ones that can be open. */
function rowsWithChildren(tree: MachineTreeModel): Set<string> {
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

export function MachineTreeSection({
  tree, problemText, firstReadFailed, showReading, ide, memory, onOpenIde, onStartWorkspace, onAddWorkspace, onStopWorkspace,
  adoptedKey = null, reveal = null, machineManager = null, workspaceBase, ideFor, agentAction, agentContent,
}: MachineTreeSectionProps) {
  const headingId = useId();
  const filterId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState('');
  const remembered = useSyncExternalStore(memory.subscribe, memory.get);

  const [landing, setLanding] = useState<Landing | null>(null);
  if (reveal === null && landing !== null) setLanding(null);
  if (reveal !== null && reveal.seq !== landing?.seq && tree !== null) {
    const place = machineRowPlace(tree, reveal.key);
    const filteredNow = filterMachineTree(tree, query);
    if (place !== null && filteredNow !== null && machineRowPlace(filteredNow.tree, reveal.key) === null) setQuery('');
    const open = place === null ? [] : [...place.ancestors, ...(place.hasChildren ? [reveal.key] : [])];
    setLanding({ seq: reveal.seq, key: reveal.key, open: new Set(open), focusIfFree: reveal.focusIfFree === true });
  }

  const filtered = useMemo(() => (tree === null ? null : filterMachineTree(tree, query)), [tree, query]);
  const shown = filtered?.tree ?? tree;

  // While filtering: what the person opens or closes in the filtered view, dropped when the query changes.
  const normalized = normalizeMachineFilter(query);
  const [filterChoices, setFilterChoices] = useState<{ query: string; open: ReadonlyMap<string, boolean> }>({ query: '', open: new Map() });
  const choices = filterChoices.query === normalized ? filterChoices.open : new Map<string, boolean>();

  // Rows open on screen without the filter, so a live update never closes one (R8d).
  const onScreen = useRef<ReadonlySet<string>>(new Set());
  const { expanded, base } = useMemo(() => {
    if (shown === null) return { expanded: new Set<string>(), base: new Set<string>() };
    let open: Set<string>;
    if (filtered) {
      open = machineExpandedKeys(shown, remembered, filtered.expand);
      for (const [key, isOpen] of choices) {
        if (isOpen) open.add(key);
        else open.delete(key);
      }
    } else {
      open = machineExpandedKeys(shown, remembered);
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
    if (shown === null || machineRowPlace(shown, landing.key) === null) {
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
    if (shown === null || machineRowPlace(shown, focusAfter.current.key) === null) {
      focusAfter.current = null;
      return;
    }
    const focus = (): boolean => {
      const want = focusAfter.current;
      if (want === null) return true;
      const marker = [...section.querySelectorAll<HTMLElement>('[data-row-key]')].find((element) => element.dataset.rowKey === want.key);
      const target = want.on === 'stop' ? marker?.querySelector<HTMLElement>('.codev-machine-stop') : marker?.closest<HTMLElement>('[role="row"]');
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
    ideFor: (path) => ideAvailability(path, ide, ideFor),
    baseFor: workspaceBase ?? ((path) => dashboardBase(path)),
    onOpenIde,
    starts,
    onStart: onStartWorkspace
      ? (path) => {
        setStart(path, { pending: true, error: null });
        onStartWorkspace(path).then(
          () => setStart(path, null),
          (err: unknown) => setStart(path, { pending: false, error: errorMessage(err) }),
        );
      }
      : null,
    canStop: onStopWorkspace !== undefined,
    stops,
    adoptedKey,
    onAskStop: (ws) => setStop(ws.path, () => ({ phase: 'asking' })),
    onCancelStop: (ws, refocus) => {
      if (stops.get(ws.path)?.phase !== 'asking') return;
      if (refocus) focusAfter.current = { key: ws.key, on: 'stop' };
      setStop(ws.path, (current) => (current?.phase === 'asking' ? null : current ?? null));
    },
    onConfirmStop: (ws) => {
      if (!onStopWorkspace) return;
      focusAfter.current = { key: ws.key, on: 'row' };
      setStop(ws.path, () => ({ phase: 'stopping' }));
      onStopWorkspace(ws.path).then(
        () => setStop(ws.path, () => null),
        (err: unknown) => setStop(ws.path, () => ({ phase: 'failed', error: errorMessage(err) })),
      );
    },
    agentAction: agentAction ?? null,
    agentContent: agentContent ?? null,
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

  // Issue #2376: the Machine Manager's row is shown whatever the agents read says, so it is the way to it.
  const managerRow = machineManager !== null && machineManagerMatches(query) ? machineManager : null;
  const nothingMatches = filtered !== null && filtered.matches === 0 && managerRow === null;
  const nothingRunning = shown !== null && !filtered && shown.running.length === 0;
  const workspaceRows = shown !== null && (shown.running.length > 0 || shown.stopped.workspaces.length > 0);
  const managerHref = machineManager?.href ?? null;

  return (
    <section className="codev-machine-workspaces" aria-labelledby={headingId} ref={sectionRef}>
      <header className="codev-machine-workspaces__header">
        <h2 id={headingId} className="codev-machine-heading">{capitalized(MACHINE_NOUN.many)}</h2>
        {tree && <span className="codev-machine-muted">{tree.counts}</span>}
        <span className="codev-machine-spacer" />
        {onAddWorkspace && !adding && (
          <Button ref={addButton} className="codev-machine-button" aria-label={`Add a ${MACHINE_NOUN.one}`} onPress={() => setAdding(true)}>Add</Button>
        )}
        <label className="codev-machine-filter" htmlFor={filterId}>
          <span className="codev-machine-muted">Filter</span>
          <input
            id={filterId}
            className="codev-machine-filter__input"
            type="search"
            placeholder={`${MACHINE_NOUN.one}, agent or issue`}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </header>
      {onAddWorkspace && adding && <AddForm onAdd={onAddWorkspace} onClose={closeAdd} managerHref={managerHref} />}
      {problemText && (
        <p className="codev-machine-note" role={firstReadFailed ? 'alert' : 'status'}>{problemText}</p>
      )}
      {shown === null && !problemText && showReading && <p className="codev-machine-note">Reading the machine's agents…</p>}
      {nothingMatches && <p className="codev-machine-empty" role="status">Nothing matches “{query.trim()}”.</p>}
      {nothingRunning && (
        <p className="codev-machine-empty">
          No {MACHINE_NOUN.one} is running. To start one, {onAddWorkspace ? 'use Add above or ask' : 'ask'} <MachineManagerMention href={managerHref} />
          {shown.stopped.count > 0 && onStartWorkspace ? ', or use its Start button below.' : '.'}
        </p>
      )}
      {(managerRow !== null || workspaceRows) && (
        <Tree
          aria-labelledby={headingId}
          className="codev-machine-tree"
          keyboardNavigationBehavior="tab"
          selectionMode="none"
          expandedKeys={expanded}
          onExpandedChange={onExpandedChange}
        >
          {managerRow !== null && <MachineManagerItem row={managerRow} />}
          {shown?.running.map((ws) => <WorkspaceItem key={ws.key} ws={ws} ctx={ctx} />)}
          {shown !== null && shown.stopped.workspaces.length > 0 && <StoppedGroupItem group={shown.stopped} ctx={ctx} />}
        </Tree>
      )}
    </section>
  );
}
