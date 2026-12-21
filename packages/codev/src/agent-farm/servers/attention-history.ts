// The kept Attention log, read back (Spec 2303): `GET /api/machine/attention-history`.
//
// Entries are the items of `db/attention-log.ts` and the requests of `db/attention-thread.ts`, of every
// workspace Tower has a record of: running, stopped or removed. Which entries are answered, and in
// what order, is decided on ids and times alone; texts are read only for those. One read transaction
// covers it all, so an export is the state of one moment.

import { icePeriodsOfStays } from '../db/attention-ice.js';
import { icePeriod } from './decisions/thread.js';
import type http from 'node:http';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  ATTENTION_HISTORY_MAX_LIMIT,
  isFollowupId,
  isRequestId,
  type AttentionHistoryEntry,
  type AttentionHistoryOutcome,
  type AttentionHistoryQuery,
  type AttentionHistoryRefusalCode,
  type AttentionHistoryResponse,
  type AttentionHistoryWorkspace,
} from '@cluesmith/codev-types';
import {
  isRemovedWorkspaceKey,
  readItemRulings,
  readItemTexts,
  readItemTimes,
  readLoggedWorkspaceKeys,
  readRemovedWorkspaces,
  removedWorkspaceKey,
  type ItemTimes,
} from '../db/attention-log.js';
import { findFollowupRows, followupWithPosts, postsOf, type DbFollowup } from '../db/attention-followups.js';
import { readRequestTimes, readThreads, type RequestTimes } from '../db/attention-thread.js';
import type { DbAttentionRemovedWorkspace, DbAttentionThread } from '../db/types.js';
import { isOverTunnel, notOverTunnelMessage } from '../lib/tunnel-client.js';
import { getRegisteredWorkspaces } from '../state.js';
import { parseInstant } from '../utils/instant.js';
import { findRegisteredWorkspace, type RegisteredWorkspace } from '../utils/workspace-address.js';
import { normalizeWorkspacePath, workspaceKey } from '../utils/workspace-path.js';
import { recordedEntries } from './decisions/thread.js';

type Refusal = Extract<AttentionHistoryResponse, { ok: false }>;

const STATUS: Record<AttentionHistoryRefusalCode, number> = {
  'invalid-request': 400,
  'workspace-unknown': 404,
  'workspace-ambiguous': 409,
};

const refusal = (code: AttentionHistoryRefusalCode, message: string): Refusal => ({ ok: false, code, message });

const PARAMETERS = new Set(['workspace', 'id', 'since', 'limit', 'open']);

/** The route's parameters, each checked for its form. Nothing unknown, empty or given twice is taken. */
export function readHistoryQuery(params: URLSearchParams): { ok: true; query: AttentionHistoryQuery } | Refusal {
  const query: AttentionHistoryQuery = {};
  for (const name of new Set(params.keys())) {
    if (!PARAMETERS.has(name)) return refusal('invalid-request', `"${name}" is not a parameter of the Attention history.`);
    const [value, ...more] = params.getAll(name);
    if (value === '' || more.length > 0) return refusal('invalid-request', `"${name}" must be given once, with a value.`);
    if (name === 'workspace' || name === 'id') {
      query[name] = value;
    } else if (name === 'since') {
      if (parseInstant(value) === null) return refusal('invalid-request', '"since" must be an ISO 8601 time with its zone, such as 2026-12-01T09:00:00Z.');
      query.since = value;
    } else if (name === 'limit') {
      const limit = Number(value);
      if (!/^\d+$/.test(value) || limit < 1 || limit > ATTENTION_HISTORY_MAX_LIMIT) {
        return refusal('invalid-request', `"limit" must be a whole number from 1 to ${ATTENTION_HISTORY_MAX_LIMIT}.`);
      }
      query.limit = limit;
    } else {
      if (value !== '1') return refusal('invalid-request', '"open" must be 1.');
      query.open = true;
    }
  }
  return { ok: true, query };
}

/** What the log knows of its workspaces: those Tower still has, by key, and those removed. */
class LoggedWorkspaces {
  /** Every workspace Tower has a row for, and any other that has something logged. */
  private readonly present: RegisteredWorkspace[];
  private readonly names: Map<string, string | null>;
  private readonly removed: Map<string, DbAttentionRemovedWorkspace>;

  constructor(db: Database.Database) {
    const registered = getRegisteredWorkspaces(db);
    this.names = new Map(registered.map((w) => [workspaceKey(w.workspacePath), w.explicitName]));
    const unregistered = readLoggedWorkspaceKeys(db)
      .filter((key) => !isRemovedWorkspaceKey(key) && !this.names.has(workspaceKey(key)))
      .map((workspacePath) => ({ workspacePath, explicitName: null }));
    this.present = [...registered, ...unregistered];
    this.removed = new Map(readRemovedWorkspaces(db).map((row) => [removedWorkspaceKey(row.id), row]));
  }

  /** The workspace a stored key stands for. */
  describe(key: string): AttentionHistoryWorkspace {
    const removed = this.removed.get(key);
    if (removed !== undefined) return { path: removed.workspace_path, name: removed.name, removedAt: iso(removed.removed_at) };
    // A kept row always has its workspace's: both are written in the removal's one transaction.
    if (isRemovedWorkspaceKey(key)) throw new Error(`The Attention log has rows under ${key}, which names no removed workspace`);
    return { path: key, name: loggedWorkspaceName(key, this.names.get(workspaceKey(key)) ?? null), removedAt: null };
  }

  removedAt(key: string): number | null {
    return this.removed.get(key)?.removed_at ?? null;
  }

  /** The stored keys `written` means: the one workspace Tower has by that name or path, and every removed one that had it. */
  keysOf(written: string): { ok: true; keys: string[] } | Refusal {
    if (path.isAbsolute(written)) {
      const spellings = new Set([written, normalizeWorkspacePath(written)]);
      const keys = [...this.present.map((w) => w.workspacePath).filter((p) => spellings.has(p)), ...this.removedKeys((w) => spellings.has(w.workspace_path))];
      if (keys.length === 0) return refusal('workspace-unknown', `Tower has no record of a workspace at ${written}.`);
      return { ok: true, keys };
    }
    const found = findRegisteredWorkspace(written, this.present);
    if (!found.ok && found.code === 'AMBIGUOUS') return refusal('workspace-ambiguous', found.message);
    const removed = this.removedKeys((w) => w.name.toLowerCase() === written.toLowerCase());
    if (!found.ok && removed.length === 0) return refusal('workspace-unknown', found.message);
    return { ok: true, keys: [...(found.ok ? [normalizeWorkspacePath(found.workspacePath)] : []), ...removed] };
  }

  private removedKeys(matches: (workspace: DbAttentionRemovedWorkspace) => boolean): string[] {
    return [...this.removed].filter(([, workspace]) => matches(workspace)).map(([key]) => key);
  }
}

/** A workspace's name in the log: its explicit address name, else its directory's. `--workspace` takes either back. */
export function loggedWorkspaceName(workspacePath: string, explicitName: string | null): string {
  return explicitName ?? path.basename(workspacePath);
}

/** An entry chosen for the answer, before its texts are read. History (Spec 2338) orders its topics by these too. */
export interface Chosen {
  outcome: AttentionHistoryOutcome;
  at: number;
  startedAt: number;
  endedAt: number | null;
  source: { type: 'item'; times: ItemTimes } | { type: 'request'; times: RequestTimes };
}

type LogChosen = Chosen | (Omit<Chosen, 'source'> & { source: { type: 'followup'; row: DbFollowup } });

/** How an entry ended and the time it is listed by, the first that applies (the spec's table). */
export function chosenItem(times: ItemTimes, removedAt: number | null): Chosen {
  const endedAt = times.leftAt ?? removedAt;
  const common = { startedAt: times.startedAt, endedAt, source: { type: 'item', times } as const };
  if (endedAt === null) return { ...common, outcome: 'open', at: times.startedAt };
  if (times.rulingAt !== null) return { ...common, outcome: 'ruled', at: times.rulingAt };
  return { ...common, outcome: times.leftAt === null ? 'workspace-removed' : 'closed', at: endedAt };
}

export function chosenRequest(times: RequestTimes, removedAt: number | null): Chosen {
  const endedAt = times.doneAt ?? removedAt;
  const common = { startedAt: times.startedAt, endedAt, source: { type: 'request', times } as const };
  if (endedAt === null) return { ...common, outcome: 'open', at: times.startedAt };
  return { ...common, outcome: times.doneAt === null ? 'workspace-removed' : 'ended', at: endedAt };
}

function chosenFollowup(row: DbFollowup, removedAt: number | null): LogChosen {
  const endedAt = row.ended_at ?? removedAt;
  return {
    source: { type: 'followup', row },
    startedAt: row.opened_at,
    endedAt,
    at: endedAt ?? row.opened_at,
    outcome: endedAt === null ? 'open' : row.ended_at === null ? 'workspace-removed' : 'ended',
  };
}

/** Newest first. Equal times: items before requests, then the later row first, so two reads agree. */
export function newestFirst(a: Chosen, b: Chosen): number {
  if (a.at !== b.at) return b.at - a.at;
  if (a.source.type !== b.source.type) return a.source.type === 'item' ? -1 : 1;
  return b.source.times.row - a.source.times.row;
}

function logNewestFirst(a: LogChosen, b: LogChosen): number {
  if (a.at !== b.at) return b.at - a.at;
  if (a.source.type !== 'followup' && b.source.type !== 'followup') return newestFirst(a as Chosen, b as Chosen);
  if (a.source.type !== 'followup') return -1;
  if (b.source.type !== 'followup') return 1;
  return b.source.row.id - a.source.row.id;
}

/** What an item's entry is listed with as its word: for `ruled`, the word, or the first line of the comment when it names none. */
export function rulingWordOf(outcome: AttentionHistoryOutcome, times: Pick<ItemTimes, 'rulingWord' | 'rulingText'>): string | null {
  if (outcome !== 'ruled') return null;
  // `ruled` is chosen only for an entry with a standing ruling, which has its text.
  return times.rulingWord ?? times.rulingText!.split('\n')[0];
}

const iso = (at: number): string => new Date(at).toISOString();
const isoOrNull = (at: number | null): string | null => (at === null ? null : iso(at));

/** The log's entries for a checked query, or why it has none to give. */
export function readAttentionHistory(db: Database.Database, query: AttentionHistoryQuery): AttentionHistoryResponse {
  return db.transaction((): AttentionHistoryResponse => {
    const workspaces = new LoggedWorkspaces(db);
    let workspacePaths: string[] | null = null;
    if (query.workspace !== undefined) {
      const found = workspaces.keysOf(query.workspace);
      if (!found.ok) return found;
      workspacePaths = found.keys;
    }
    const filter = { workspacePaths, itemId: query.id ?? null };
    const since = query.since === undefined ? null : parseInstant(query.since);
    const all = [
      ...readItemTimes(db, filter).map((times) => chosenItem(times, workspaces.removedAt(times.workspacePath))),
      ...readRequestTimes(db, filter).map((times) => chosenRequest(times, workspaces.removedAt(times.workspacePath))),
      ...findFollowupRows(db, filter).map((row) => chosenFollowup(row, workspaces.removedAt(row.workspace_path))),
    ]
      .filter((entry) => (query.open === true || entry.outcome !== 'open') && (since === null || entry.at >= since))
      .sort(logNewestFirst);
    const chosen = query.limit === undefined ? all : all.slice(0, query.limit);
    return { ok: true, entries: withWords(db, chosen, workspaces), more: chosen.length < all.length };
  })();
}

/** The chosen entries with their texts, rulings, questions and answers. */
function withWords(db: Database.Database, chosen: readonly LogChosen[], workspaces: LoggedWorkspaces): AttentionHistoryEntry[] {
  // Each workspace's threads in one read, whatever the number of its entries.
  const idsOf = new Map<string, Set<string>>();
  const followupRows: number[] = [];
  for (const { source } of chosen) {
    if (source.type === 'followup') {
      followupRows.push(source.row.id);
      continue;
    }
    const { workspacePath, itemId } = source.times;
    // Spec 2269: an item the file gives a request's id shows no request's thread.
    if (source.type === 'item' && (isRequestId(itemId) || isFollowupId(itemId))) continue;
    const ids = idsOf.get(workspacePath) ?? new Set();
    idsOf.set(workspacePath, ids.add(itemId));
  }
  const threads = new Map([...idsOf].map(([key, ids]) => [key, readThreads(db, key, [...ids])] as const));
  const postsByRow = postsOf(db, followupRows);
  const threadOf = ({ workspacePath, itemId }: ItemTimes | RequestTimes): DbAttentionThread[] => threads.get(workspacePath)?.get(itemId) ?? [];

  return chosen.map(({ source, outcome, at, startedAt, endedAt }): AttentionHistoryEntry => {
    if (source.type === 'followup') {
      const row = source.row;
      const followup = followupWithPosts(row, postsByRow.get(row.id) ?? []);
      return {
        type: 'followup', id: followup.id, title: followup.title, workspace: workspaces.describe(row.workspace_path),
        outcome, at: iso(at), startedAt: iso(startedAt), endedAt: isoOrNull(endedAt),
        kind: null, word: null, texts: [], rulings: [], closingLine: null, qa: [], followup,
      };
    }
    const { workspacePath, itemId } = source.times;
    const common = {
      type: source.type,
      id: itemId,
      workspace: workspaces.describe(workspacePath),
      outcome,
      at: iso(at),
      startedAt: iso(startedAt),
      endedAt: isoOrNull(endedAt),
    };
    if (source.type === 'request') {
      const rows = threadOf(source.times);
      return { ...common, title: requestTitle(itemId, rows), kind: null, word: null, texts: [], rulings: [], closingLine: null, qa: recordedEntries(db, rows) };
    }
    const { times } = source;
    const texts = readItemTexts(db, times.row);
    const last = texts.at(-1);
    // An entry is written with its first text, in one transaction.
    if (last === undefined) throw new Error(`Attention log entry ${times.row} has no text`);
    return {
      ...common,
      title: last.title,
      kind: last.kind,
      word: rulingWordOf(outcome, times),
      texts: texts.map((text) => ({ at: iso(text.at), text: text.text })),
      rulings: readItemRulings(db, times.row).map((ruling) => ({
        at: iso(ruling.at),
        route: ruling.route,
        word: ruling.word,
        text: ruling.text,
        liftedAt: isoOrNull(ruling.lifted_at),
      })),
      closingLine: times.closingLine,
      qa: (isRequestId(itemId) || isFollowupId(itemId)) ? [] : recordedEntries(db, threadOf(times)),
      ice: (icePeriodsOfStays(db, [times.row]).get(times.row) ?? []).map(icePeriod),
    };
  });
}

/** A request's title as the page has it (the views' `requestTitle`): the first line of the owner's first words, else its id. */
export function requestTitle(id: string, rows: readonly DbAttentionThread[]): string {
  const first = rows.find((row) => row.kind === 'question');
  return first?.text.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? id;
}

/** `GET /api/machine/attention-history`: the local key's alone, and never through Codev Cloud's tunnel. */
export function handleAttentionHistory(
  req: Pick<http.IncomingMessage, 'headers'>,
  res: http.ServerResponse,
  url: URL,
  db: () => Database.Database,
): void {
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (isOverTunnel(req)) {
    return send(403, { error: 'NOT_OVER_TUNNEL', message: notOverTunnelMessage('Reading the Attention history') });
  }
  const parsed = readHistoryQuery(url.searchParams);
  const answer = parsed.ok ? readAttentionHistory(db(), parsed.query) : parsed;
  send(answer.ok ? 200 : STATUS[answer.code], answer);
}
