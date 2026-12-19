/**
 * What changed on one workspace's Attention list since Tower last compared it (Spec 2296): the rows kept
 * then and the list now go in, and the changes to tell and the rows to keep come out. Pure.
 *
 * It finds differences, not history: an item edited three times since is `edited` once, and one filed and
 * closed since is not seen.
 */

import type { StuckTerminal } from '@cluesmith/codev-types';
import type { AttentionKind, AttentionWhat, DbAttentionSeen } from '../../db/types.js';
import { oneLine } from '../../utils/one-line.js';
import {
  MAX_ATTENTION_REASON,
  stuckLabel,
  stuckState,
  type AttentionEntries,
  type AttentionEntry,
  type AttentionSnapshot,
  type AttentionState,
  type StuckDetail,
  type StuckState,
} from './snapshot.js';

/** A row of `attention_seen`, without its workspace. */
export type SeenEntry = Omit<DbAttentionSeen, 'workspace_path'>;

/** A change to record. */
export interface AttentionChange {
  kind: AttentionKind;
  itemId: string;
  itemKind: string | null;
  what: AttentionWhat;
  detail: string | null;
  title: string;
}

/** What a comparison found, and what it leaves for the next one. */
export interface Comparison {
  changes: AttentionChange[];
  /** Rows to add or replace: only those that differ from what is kept. */
  put: SeenEntry[];
  /** Rows of items, requests and Stuck items that are no longer open. */
  remove: SeenEntry[];
}

/** The counts of a first comparison, as its change's `detail` holds them. */
export interface FirstCounts {
  open: number;
  waiting: number;
}

/** What the workspace's own row says. */
interface ListState {
  /** Whether its Decisions file could be read when last compared. */
  file: 'read' | 'unreadable';
  /** Whether its items were ever compared; until then they are counted, not told one by one. */
  items: boolean;
}

const LIST_ID = '';

function listChange(what: AttentionWhat, detail: string | null): AttentionChange {
  return { kind: 'workspace', itemId: LIST_ID, itemKind: null, what, detail, title: '' };
}

function seenEntry(entry: AttentionEntry): SeenEntry {
  return { kind: entry.kind, item_id: entry.id, title: entry.title, state: JSON.stringify(entry.state) };
}

/** Whether an item or a request waits on the person now, from its row's `state`; one that is gone does not. */
export function entryWaits(state: string | null): boolean {
  return state !== null && (JSON.parse(state) as Partial<AttentionState>).waits === true;
}

/** Whether a request is tracked now (Spec 2299), from its row's `state`; one that is gone is not. */
export function entryTracked(state: string | null): boolean {
  return state !== null && (JSON.parse(state) as Partial<AttentionState>).tracked !== undefined;
}

function firstChange(...lists: AttentionEntries[]): AttentionChange[] {
  const counts: FirstCounts = {
    open: lists.reduce((n, list) => n + list.open, 0),
    waiting: lists.reduce((n, list) => n + list.waiting, 0),
  };
  return counts.open === 0 ? [] : [listChange('first', JSON.stringify(counts))];
}

/** What happened to one item or request, in the order it happened; `before` is null for a new one. */
function entryChanges(before: AttentionState | null, entry: AttentionEntry): AttentionChange[] {
  const { state, now } = entry;
  const isItem = entry.kind === 'item';
  const change = (what: AttentionWhat, detail: string | null = null): AttentionChange =>
    ({ kind: entry.kind, itemId: entry.id, itemKind: state.item?.kind ?? null, what, detail, title: entry.title });

  // A request's first words are the request itself.
  const asked = state.asked > (before?.asked ?? (isItem ? 0 : 1));
  const answered = state.answers > (before?.answers ?? 0);
  const thread = [
    ...(asked ? [change(isItem ? 'asked' : 'replied')] : []),
    ...(answered ? [change('answered', now.answeredBy)] : []),
  ];
  if (now.questionLast) thread.reverse();
  // Spec 2299: a Track pressed since. One set aside was tracked after every answer it has; otherwise an answer came after.
  const track = state.tracked !== undefined && state.tracked !== before?.tracked ? [change('tracked')] : [];
  const followed = now.setAside ? [...thread, ...track] : [...track, ...thread];

  const was = before?.item;
  const is = state.item;
  const ruled = is !== undefined && is.word !== null && is.word !== (was?.word ?? null);
  const edited = is !== undefined && was !== undefined && (
    is.text !== was.text
    || (is.word === null && was.word !== null)
    // A question or an answer added to the file is told as that.
    || (is.fileQa !== was.fileQa && !asked && !answered)
  );
  // Spec 2496: put on ice since, or back from it while still open. One that got a word since is told as that
  // alone: a word ends its time on ice.
  const iced = state.iced !== undefined && state.iced !== before?.iced;
  const thawed = before?.iced !== undefined && state.iced === undefined && !ruled;
  return [
    ...(before === null ? [change(isItem ? 'filed' : 'sent')] : []),
    ...(edited ? [change('edited')] : []),
    ...followed,
    ...(ruled ? [change(now.ownWords ? 'worded' : 'ruled', now.word)] : []),
    ...(thawed ? [change('thawed')] : []),
    ...(iced ? [change('iced', now.iceUntil)] : []),
  ];
}

/** Compare one list, of items or of requests, with its rows. */
function compareEntries(seen: readonly SeenEntry[], list: AttentionEntries): Comparison {
  const found: Comparison = { changes: [], put: [], remove: [] };
  const before = new Map(seen.map((row) => [row.item_id, row]));
  for (const entry of list.entries) {
    const row = before.get(entry.id);
    before.delete(entry.id);
    found.changes.push(...entryChanges(row === undefined ? null : (JSON.parse(row.state) as AttentionState), entry));
    const next = seenEntry(entry);
    if (row === undefined || row.title !== next.title || row.state !== next.state) found.put.push(next);
  }
  for (const row of before.values()) {
    const { item, tracked } = JSON.parse(row.state) as AttentionState;
    found.changes.push({
      kind: row.kind,
      itemId: row.item_id,
      itemKind: item?.kind ?? null,
      what: row.kind === 'request' ? 'ended' : 'closed',
      // A request leaves the lists only when it ends; one tracked until then is no longer tracked.
      detail: row.kind === 'request' && tracked !== undefined ? 'tracked' : null,
      title: row.title,
    });
    found.remove.push(row);
  }
  return found;
}

function merged(...comparisons: Comparison[]): Comparison {
  return {
    changes: comparisons.flatMap((c) => c.changes),
    put: comparisons.flatMap((c) => c.put),
    remove: comparisons.flatMap((c) => c.remove),
  };
}

/**
 * Compare a workspace's list with the rows kept of it. The first comparison of a workspace tells one line
 * with its counts, not one for each item, and nothing when nothing is open. It waits until the file has
 * settled, so that line counts everything.
 */
export function compareAttention(seen: readonly SeenEntry[], now: AttentionSnapshot): Comparison {
  const row = seen.find((entry) => entry.kind === 'workspace');
  const { file, requests } = now;
  const rowsOf = (kind: AttentionKind) => seen.filter((entry) => entry.kind === kind);
  const kept = (list: AttentionEntries): Comparison => ({ changes: [], put: list.entries.map(seenEntry), remove: [] });
  const listRow = (state: ListState): Comparison => {
    const next: SeenEntry = { kind: 'workspace', item_id: LIST_ID, title: '', state: JSON.stringify(state) };
    return { changes: [], put: row?.state === next.state ? [] : [next], remove: [] };
  };
  const changes = (...found: AttentionChange[]): Comparison => ({ changes: found, put: [], remove: [] });

  if (row === undefined) {
    if (file.state === 'unsettled') return changes();
    if (file.state === 'unreadable') {
      return merged(changes(listChange('unreadable', file.reason), ...firstChange(requests)), kept(requests), listRow({ file: 'unreadable', items: false }));
    }
    return merged(changes(...firstChange(file.items, requests)), kept(file.items), kept(requests), listRow({ file: 'read', items: true }));
  }

  const was = JSON.parse(row.state) as ListState;
  const ofRequests = compareEntries(rowsOf('request'), requests);
  if (file.state === 'unsettled') return ofRequests;
  if (file.state === 'unreadable') {
    const told = was.file === 'read' ? [listChange('unreadable', file.reason)] : [];
    return merged(changes(...told), ofRequests, listRow({ ...was, file: 'unreadable' }));
  }
  return merged(
    changes(...(was.file === 'unreadable' ? [listChange('readable', null)] : [])),
    was.items ? compareEntries(rowsOf('item'), file.items) : merged(changes(...firstChange(file.items)), kept(file.items)),
    ofRequests,
    listRow({ file: 'read', items: true }),
  );
}

/**
 * Compare a workspace's Stuck items (Spec 2294) with the rows kept of them. Each is told by itself, the first
 * time too: they are few, and each wants a person. One with a newer start cleared and came back, and is told
 * as appeared; one with another cause and the same start, or an earlier one, is told once with that cause.
 * The Machine Manager's own is never one: a message about it could arrive only once it is no longer stuck.
 */
export function compareStuck(seen: readonly SeenEntry[], stuck: readonly StuckTerminal[]): Comparison {
  const found: Comparison = { changes: [], put: [], remove: [] };
  const before = new Map(seen.filter((row) => row.kind === 'stuck').map((row) => [row.item_id, row]));
  const change = (itemId: string, title: string, what: AttentionWhat, detail: StuckDetail): AttentionChange =>
    ({ kind: 'stuck', itemId, itemKind: null, what, detail: JSON.stringify(detail), title });
  for (const terminal of stuck) {
    if (terminal.kind === 'machine-manager') continue;
    const row = before.get(terminal.id);
    before.delete(terminal.id);
    const state = stuckState(terminal);
    const title = stuckLabel(terminal);
    const was = row === undefined ? null : (JSON.parse(row.state) as StuckState);
    const told = { since: state.since, why: oneLine(terminal.why, MAX_ATTENTION_REASON) };
    if (was === null || state.since > was.since) found.changes.push(change(terminal.id, title, 'appeared', told));
    else if (state.cause !== was.cause) found.changes.push(change(terminal.id, title, 'cause', told));
    const next: SeenEntry = { kind: 'stuck', item_id: terminal.id, title, state: JSON.stringify(state) };
    if (row === undefined || row.title !== next.title || row.state !== next.state) found.put.push(next);
  }
  for (const row of before.values()) {
    const { since } = JSON.parse(row.state) as StuckState;
    found.changes.push(change(row.item_id, row.title, 'cleared', { since }));
    found.remove.push(row);
  }
  return found;
}
