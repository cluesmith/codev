/**
 * `afx attention answer` and `afx attention show` (Spec 2209): the questions the owner asks on an
 * Attention item. An architect answers one, which puts the answer under the question on the item;
 * `show` prints an item's questions and answers, and for a closed one all that Tower kept of it (Spec
 * 2303, `attention-history.ts`). Both take a request's id too (Spec 2269): the owner's request to
 * `main`, whose thread is all in Tower. `afx attention requests` lists the workspace's. `afx attention
 * track` sets one aside and has the Machine Manager follow it; `afx attention tracked` prints every
 * workspace's tracked ones (Spec 2299). `afx attention ice` and `unice` park items for the owner and bring
 * them back (Spec 2496).
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  isFollowupId,
  isRequestId,
  requestTitleLine,
  type AddressBookWorkspace,
  type DecisionQaEntry,
  type DecisionRequest,
  type DecisionRequests,
  type DecisionItem,
  type DecisionThread,
  type DecisionsDocument,
  type MachineDecisionsReport,
} from '@cluesmith/codev-types';
import type { DecisionsRefusal, DecisionsRouteResult } from '@cluesmith/codev-sdk/tower-client';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { shellWord } from '../../lib/shell-quote.js';
import { getTowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { logger } from '../utils/logger.js';
import { olderTowerError } from '../utils/older-tower.js';
import { isSameWorkspace } from '../utils/workspace-address.js';
import { parseDayOrInstant } from '../utils/instant.js';
import { closedEntries, iceLines, loggedItem, renderEntries, renderFollowup, stamp } from './attention-history.js';
import { detectSender, detectWorkspaceRoot } from './send.js';

export interface AttentionAnswerOptions {
  id: string;
  /** The question's number, as typed; absent for a follow-up. */
  number?: string;
  /** The answer, or `file` to read it from. */
  answer?: string;
  file?: string;
}

const ARCHITECT_PREFIX = 'architect:';

/** The architect of this terminal and its workspace. Throws in any other terminal. */
function answeringArchitect(action = "An architect answers the owner's questions"): { name: string; workspace: string } {
  const { from, workspace } = detectSender();
  if (!from.startsWith(ARCHITECT_PREFIX)) {
    const terminal = from === 'architect' ? 'a plain shell'
      : from === MACHINE_MANAGER_ADDRESS ? "the Machine Manager's terminal"
      : `the terminal of builder ${from}`;
    throw new Error(`${action}, and this is ${terminal}. Run it from an architect's terminal.`);
  }
  if (workspace === undefined) throw new Error('This directory is in no workspace. Run it from the workspace root.');
  return { name: from.slice(ARCHITECT_PREFIX.length), workspace };
}

function answerText({ answer, file }: AttentionAnswerOptions): string {
  if ((answer === undefined) === (file === undefined)) {
    throw new Error("Give the answer once: in quotes after the question's number, or in a file with --file <path>.");
  }
  if (file === undefined) return answer!;
  return readTextFile(file);
}

function readTextFile(file: string): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${(err as Error).message}`);
  }
}

type TowerClient = ReturnType<typeof getTowerClient>;

/** A client of the running Tower, or an error that says it is not running. */
async function runningTower(): Promise<TowerClient> {
  const client = getTowerClient();
  await requireTower(client);
  return client;
}

/** Throws, saying what to do, unless Tower is running. */
export async function requireTower(client: TowerClient): Promise<void> {
  const tower = await checkTower(client);
  if (tower.state !== 'running') throw new Error(tower.message);
}

/** The workspace this directory is in. `orElse` ends the error's advice when it is in none. */
function thisWorkspace(orElse = ''): string {
  const workspace = detectWorkspaceRoot();
  if (workspace === null) throw new Error(`This directory is in no workspace. Run it from the workspace root${orElse}.`);
  return workspace;
}

/**
 * Tower's answer to one of these commands, or an error that says what to do. `lacks` says what a
 * Tower older than the route does not do, finishing "it …".
 */
async function fromTower<V extends { ok: true } | DecisionsRefusal>(
  request: (client: TowerClient) => Promise<DecisionsRouteResult<V>>,
  lacks = 'takes no questions on Attention items',
): Promise<Extract<V, { ok: true }>> {
  return accepted(answered(await request(await runningTower()), lacks));
}

/** The body Tower answered with, a refusal included, or an error that says what to do ({@link fromTower}). */
export function answered<T>(result: DecisionsRouteResult<T>, lacks: string): T {
  if (result.kind === 'unreachable') throw new Error(`Tower did not answer: ${result.error}.`);
  if (result.kind === 'unreadable') {
    if (result.status === 404) throw new Error(olderTowerError(lacks));
    throw new Error(`Tower answered with an error (HTTP ${result.status}).`);
  }
  return result.verdict;
}

/** An answer that is not a refusal; a refusal's message is the error. */
export function accepted<V extends { ok: true } | { ok: false; message: string }>(verdict: V): Extract<V, { ok: true }> {
  if (!verdict.ok) throw new Error(verdict.message);
  return verdict as Extract<V, { ok: true }>;
}

export async function attentionAnswer(options: AttentionAnswerOptions): Promise<void> {
  if (isFollowupId(options.id)) {
    if (options.number !== undefined || options.answer !== undefined || options.file === undefined) {
      throw new Error('Post news with afx attention answer <followup-id> --file <file>, without a question number.');
    }
    const { name, workspace } = answeringArchitect('Only an architect posts follow-up news');
    const answer = readTextFile(options.file);
    await fromTower((client) => client.answerDecision(workspace, { id: options.id, answer, from: name }), 'does not take follow-up news');
    logger.success(`Posted news on ${options.id}.`);
    return;
  }
  const number = Number(options.number);
  if (options.number === undefined) {
    throw new Error(`Give the question's number: afx attention show ${shellWord(options.id)} lists them.`);
  }
  if (!/^\d+$/.test(options.number) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`'${options.number}' is not a question's number; afx attention show ${shellWord(options.id)} lists them.`);
  }
  const answer = answerText(options);
  const { name, workspace } = answeringArchitect();
  const verdict = await fromTower((client) => client.answerDecision(workspace, { id: options.id, number, answer, from: name }));
  // Tower reads back an item's answer in the document, and a request's (Spec 2269) in its thread.
  const qa = 'thread' in verdict ? verdict.thread.qa : verdict.document.items.find((item) => item.id === options.id)?.qa ?? [];
  const answers = qa.filter((entry): entry is Answer => entry.kind === 'answer' && entry.number === number);
  const { level, text } = answeredMessage(options.id, number, answers, { name, text: answer });
  logger[level](text);
}

export async function attentionFollow({ title, owes, due, file }: { title: string; owes: string; due?: string; file?: string }): Promise<void> {
  const { name, workspace } = answeringArchitect('Only an architect opens a follow-up');
  const text = file === undefined ? undefined : readTextFile(file);
  const result = await fromTower((client) => client.openDecisionFollowup(workspace, {
    from: name, title, owes, ...(due !== undefined && { due }),
    ...(text !== undefined && { text }),
  }), 'does not keep architect follow-ups');
  console.log(result.id);
}

export async function attentionDone({ id }: { id: string }): Promise<void> {
  if (!isFollowupId(id)) throw new Error('Name the follow-up to end: afx attention done <followup-id>.');
  const { name, workspace } = answeringArchitect('Only its architect ends a follow-up from the terminal');
  await fromTower((client) => client.endDecisionFollowup(workspace, { id, from: name }), 'does not keep architect follow-ups');
  logger.success(`Ended ${id}.`);
}

type Answer = Extract<DecisionQaEntry, { kind: 'answer' }>;

/**
 * What `afx attention answer` says once Tower has the answer, from the question's answers as Tower
 * read them back after recording it (Issue #2248): the latest is the question's answer, and each
 * earlier one shows as superseded. The owner reads an item's on the item, and a request's in the
 * request's thread (Spec 2269).
 */
export function answeredMessage(
  id: string,
  number: number,
  answers: readonly Answer[],
  given: { name: string; text: string },
): { level: 'success' | 'warn'; text: string } {
  const superseded = answers.filter((entry) => entry.superseded).length;
  const answered = `Answered question ${number} on ${id}`;
  const where = isRequestId(id) ? "in the request's thread" : 'on the item';
  if (superseded === 0) return { level: 'success', text: `${answered}; the owner sees it ${where}.` };
  const latest = answers.find((entry) => !entry.superseded);
  // Tower records an architect's same answer to a question once: given again, the one recorded stays where it is.
  if (latest?.name !== given.name || latest.markdown !== given.text) {
    return {
      level: 'warn',
      text: `You gave this answer to question ${number} on ${id} before, and a later answer replaces it, so it still shows as superseded. To give it again, change its words.`,
    };
  }
  const earlier = superseded === 1 ? 'the earlier answer, which now shows' : `the ${superseded} earlier answers, which now show`;
  return { level: 'success', text: `${answered}. It replaces ${earlier} as superseded ${where}.` };
}

/** What an entry's first line says about a question still waiting. */
function waitingNote(entry: Extract<DecisionQaEntry, { kind: 'asked' }>): string {
  if (entry.answered) return '';
  if (entry.delivery === 'dismissed') return ' (its message was dismissed, so nobody got it)';
  if (entry.delivery === 'held') return ` (not yet delivered${entry.deliveryReason ? `: ${entry.deliveryReason}` : ''})`;
  return ' (no answer yet)';
}

/** One item's thread, or a request's (Spec 2269), as `afx attention show` prints it. */
export function renderThread(thread: DecisionThread): string[] {
  // An item closes when it leaves `## Open`; the owner ends a request with Done.
  const ended = isRequestId(thread.id) ? 'done' : 'closed';
  return [`${thread.id} (${thread.open ? 'open' : ended})`, ...iceLines(thread.ice ?? []), ...renderQa(thread.qa)];
}

/** A thread's questions and answers, each after a blank line. */
export function renderQa(qa: readonly DecisionQaEntry[]): string[] {
  const lines: string[] = [];
  if (qa.length === 0) lines.push('', 'No questions.');
  for (const entry of qa) {
    const which = entry.number === undefined ? '' : ` ${entry.number}`;
    lines.push('', entry.kind === 'asked'
      ? `Question${which}${entry.to === undefined ? '' : ` to ${entry.to}`}, ${entry.time}${waitingNote(entry)}:`
      : `${entry.name}'s answer${entry.number === undefined ? '' : ` to question ${entry.number}`}, ${entry.time}${entry.superseded ? ' (superseded)' : ''}:`);
    lines.push(...entry.markdown.split('\n').map((line) => `  ${line}`.trimEnd()));
  }
  return lines;
}

/** Tower's workspaces and their address names. */
async function addressBook(client: TowerClient): Promise<AddressBookWorkspace[]> {
  const book = await client.getAddressBook();
  if (!book.ok) throw new Error(book.unknownRoute ? olderTowerError('has no address book') : book.error);
  return book.result.workspaces;
}

/**
 * The workspace `--workspace` names, by its name as `afx workspace list` prints it or by its full path,
 * when it is running (Spec 2299); null when it is not, or Tower lists none by that name: then what Tower
 * kept of it is read instead (Spec 2303), which knows a stopped workspace and a removed one too.
 */
async function runningNamedWorkspace(client: TowerClient, named: string): Promise<string | null> {
  const workspaces = await addressBook(client);
  const found = path.isAbsolute(named)
    ? workspaces.find((workspace) => isSameWorkspace(workspace.path, path.resolve(named)))
    : workspaces.find((workspace) => workspace.addressName === named.toLowerCase());
  return found !== undefined && found.running ? found.path : null;
}

export async function attentionShow({ id, workspace: named }: { id: string; workspace?: string }): Promise<void> {
  const here = named === undefined ? thisWorkspace(', or name one with --workspace') : null;
  const client = await runningTower();
  const workspace = here ?? await runningNamedWorkspace(client, named!);
  if (workspace === null) {
    for (const line of await loggedItem(client, named!, id)) console.log(line);
    return;
  }
  const verdict = answered(await client.getDecisionThread(workspace, id), 'takes no questions on Attention items');
  if (isFollowupId(id)) {
    if (!verdict.ok && verdict.code === 'workspace-stopped') {
      for (const line of await loggedItem(client, workspace, id)) console.log(line);
      return;
    }
    const { thread } = accepted(verdict);
    if (thread.followup === undefined) throw new Error(olderTowerError('does not show architect follow-ups'));
    for (const line of renderFollowup(thread.followup)) console.log(line);
    return;
  }
  // Spec 2303: what left the open list is in the log. A request's thread is whole as it is, and an item's
  // that is open is on the page. `heading-missing`: not open, and never asked about.
  const closed = verdict.ok ? !verdict.thread.open : verdict.code === 'heading-missing';
  const logged = closed && !isRequestId(id) ? await closedEntries(client, workspace, id) : [];
  const lines = logged.length > 0 ? renderEntries(logged) : renderThread(accepted(verdict).thread);
  for (const line of lines) console.log(line);
}

type Asked = Extract<DecisionQaEntry, { kind: 'asked' }>;

/** The owner's first and latest words on a request. */
function ownersWords(request: DecisionRequest): { first: Asked; latest: Asked } {
  const asked = request.qa.filter((entry): entry is Asked => entry.kind === 'asked');
  const first = asked[0];
  const latest = asked.at(-1);
  // Tower records a request with the owner's first words, so this is a fault, not an empty request.
  if (first === undefined || latest === undefined) throw new Error(`Tower sent request ${request.id} without the owner's words.`);
  return { first, latest };
}

/** When a request was tracked, as a thread's own times are written: `2026-12-14 14:02 UTC`. */
const trackedTime = (trackedAt: string): string => `${trackedAt.slice(0, 16).replace('T', ' ')} UTC`;

/**
 * Where a request stands while its latest question has no answer (Issue #2295): who is responding to
 * it, never that it waits; or that its message has not reached them, or never will.
 */
function unansweredState(latest: Asked): string {
  const to = latest.to ?? 'main';
  if (latest.delivery === 'dismissed') return `${to} did not get question ${latest.number}`;
  if (latest.delivery === 'held') return `question ${latest.number} is not yet with ${to}${latest.deliveryReason ? `: ${latest.deliveryReason}` : ''}`;
  return `${to} is responding to question ${latest.number}`;
}

/**
 * The workspace's requests (Spec 2269), as `afx attention requests` prints them: the open ones, then
 * under "Tracking" those the owner set aside (Spec 2299), which an architect may still owe an answer.
 * In each part those `main` is responding to come first, then those waiting on the owner (answered, or
 * never received), each oldest first. For each, its id, where it stands (with the question owed), when
 * it started and was tracked, and the first line of the owner's latest words.
 */
export function renderRequests(requests: DecisionRequests): string[] {
  const tracked = requests.tracked ?? [];
  const followups = requests.followups ?? [];
  const lines = requests.open.length === 0 ? ['No open requests.'] : requestLines(requests.open);
  if (tracked.length + followups.length > 0) lines.push(...(requests.open.length === 0 ? [''] : []), 'Tracking', '', ...requestLines(tracked));
  for (const followup of followups) lines.push(...renderFollowup(followup), '');
  if (requests.open.length + tracked.length > 0) {
    lines.push('Answer one: afx attention answer <id> <n> --file <file>. Print its thread: afx attention show <id>.');
  }
  if (followups.length > 0) lines.push('Post follow-up news: afx attention answer <followup-id> --file <file>.');
  return lines;
}

function requestLines(requests: readonly DecisionRequest[]): string[] {
  const ordered = [
    ...requests.filter((request) => request.waitingOn === 'architect'),
    ...requests.filter((request) => request.waitingOn === 'owner'),
  ];
  return ordered.flatMap((request) => {
    const { first, latest } = ownersWords(request);
    const state = latest.answered ? 'answered, waiting on the owner' : unansweredState(latest);
    const tracked = request.trackedAt === undefined ? '' : ` · tracked ${trackedTime(request.trackedAt)}`;
    return [`${request.id} · ${state} · started ${first.time}${tracked}`, `  > ${latest.markdown.split('\n')[0]}`.trimEnd(), ''];
  });
}

export async function attentionRequests(): Promise<void> {
  const workspace = thisWorkspace();
  const { requests } = await fromTower((client) => client.getDecisionRequests(workspace), 'keeps no requests from the Attention page');
  for (const line of renderRequests(requests)) console.log(line);
}

/** `afx attention track` (Spec 2299): the owner's Track, covering every answer recorded so far. */
export async function attentionTrack({ id }: { id: string }): Promise<void> {
  const workspace = thisWorkspace();
  await fromTower((client) => client.trackDecisionRequest(workspace, { id }), 'tracks no requests');
  logger.success(`Tracked ${id}: it is in the owner's Tracking list until an architect answers it again, and the Machine Manager follows it.`);
}

/** When a request's first words were recorded, to sort by: the exact instant Tower sends, since `time` is only to the minute. */
const startedAt = (first: Asked): string => first.instant ?? first.time;

/**
 * Every tracked request not yet ended, as `afx attention tracked` prints them (Spec 2299): under each
 * running workspace's address name (its path where it has none), oldest first by when it was started,
 * its id, title, when it was tracked, whether it is set aside or back on the owner's list, and its
 * thread. Throws when the Tower is older than tracking.
 */
export function renderTracked(report: MachineDecisionsReport, workspaces: readonly AddressBookWorkspace[]): string[] {
  const lines: string[] = [];
  for (const { path: workspacePath, requests, followups = [] } of report.workspaces) {
    if (requests?.tracked === undefined) throw new Error(olderTowerError('tracks no requests'));
    const aside = new Set(requests.tracked);
    const tracked = [...requests.open, ...requests.tracked]
      .flatMap((request) => (request.trackedAt === undefined ? [] : [{ request, trackedAt: request.trackedAt, started: ownersWords(request).first }]))
      .sort((a, b) => (startedAt(a.started) < startedAt(b.started) ? -1 : startedAt(a.started) > startedAt(b.started) ? 1 : 0));
    if (tracked.length + followups.length === 0) continue;
    lines.push(workspaces.find((workspace) => isSameWorkspace(workspace.path, workspacePath))?.addressName ?? workspacePath, '');
    for (const { request, trackedAt, started } of tracked) {
      const where = aside.has(request) ? 'set aside' : "answered since, back on the owner's open list";
      lines.push(`${request.id} · ${requestTitleLine(started.markdown) ?? request.id} · tracked ${trackedTime(trackedAt)} · ${where}`);
      lines.push(...renderQa(request.qa).map((line) => (line === '' ? '' : `  ${line}`)), '');
    }
    for (const followup of followups) lines.push(...renderFollowup(followup), '');
  }
  if (lines.length === 0) lines.push('No tracked requests or follow-ups.');
  lines.push('Only running workspaces are read: Tracking in a stopped workspace is listed again once it runs.');
  return lines;
}

export async function attentionTracked(): Promise<void> {
  const client = await runningTower();
  const [read, workspaces] = await Promise.all([client.getMachineDecisions(), addressBook(client)]);
  if (!read.ok) throw new Error(read.unknownRoute ? olderTowerError('tracks no requests') : read.error);
  for (const line of renderTracked(read.report, workspaces)) console.log(line);
}

// --- Spec 2496: putting items on ice for the owner, and bringing them back ---

/** Finishes "The running Tower is older than this CLI: it …". */
const NO_ICE = 'cannot put items on ice';

export interface AttentionIceOptions {
  ids: string[];
  /** `YYYY-MM-DD` (00:00 of that day here) or an ISO-8601 time with its zone. */
  until?: string;
  /** `--a-human-explicitly-approved-this`. */
  approved?: boolean;
}

/** `--until` as the ISO instant Tower takes; refused when malformed or not in the future. */
export function iceUntil(written: string, now = Date.now()): string {
  const ms = parseDayOrInstant(written);
  if (ms === null) {
    throw new Error(`--until takes a day (2026-12-22) or a time with its zone (2026-12-22T08:00:00Z), not '${written}'.`);
  }
  if (ms <= now) throw new Error(`--until ${written} is not in the future, so nothing was put on ice.`);
  return new Date(ms).toISOString();
}

/** The workspace's open items by id, as Tower reads them now; throws when Tower is older than ice. */
async function itemsById(client: TowerClient, workspace: string): Promise<Map<string, DecisionItem>> {
  const { document } = accepted(answered(await client.getDecisions(workspace), NO_ICE));
  return iceItemsOf(document);
}

/** Each item by id; an item without `onIce` comes from a Tower older than ice. */
function iceItemsOf(document: DecisionsDocument): Map<string, DecisionItem> {
  if (document.items.some((item) => item.onIce === undefined)) throw new Error(olderTowerError(NO_ICE));
  return new Map(document.items.map((item) => [item.id, item]));
}

/** "until 2026-12-22 08:00 UTC", or "until the owner says". */
const untilWords = (until: string | null): string => (until === null ? 'until the owner says' : `until ${stamp(until)}`);

/**
 * `afx attention ice` (Spec 2496): someone acting on the owner's word puts items on ice. Refused, before
 * anything is read, without the flag. All or none: Tower refuses the batch for any one item. An item
 * already on ice is left as it is, and said so.
 */
export async function attentionIce({ ids, until, approved }: AttentionIceOptions): Promise<void> {
  if (approved !== true) {
    throw new Error("Putting an item on ice is the owner's decision. Run it on their word only, with --a-human-explicitly-approved-this.");
  }
  const untilIso = until === undefined ? undefined : iceUntil(until);
  const workspace = thisWorkspace();
  const client = await runningTower();
  const before = await itemsById(client, workspace);
  const { document } = accepted(answered(
    await client.iceDecisionItems(workspace, { ids, ...(untilIso !== undefined && { until: untilIso }) }),
    NO_ICE,
  ));
  const after = iceItemsOf(document);
  for (const id of ids) {
    const onIce = after.get(id)?.onIce;
    if (!onIce) throw new Error(`Tower answered, but ${id} is not on ice in what it read back.`);
    const already = before.get(id)?.onIce;
    if (already) {
      logger.warn(`${id} was already on ice, ${untilWords(already.until)}; left as it is. To change its date, bring it back (afx attention unice ${shellWord(id)}) and put it on ice again.`);
    } else {
      logger.success(`Put ${id} on ice, ${untilWords(onIce.until)}: it no longer counts as waiting, and its architect is told.`);
    }
  }
}

/** `afx attention unice` (Spec 2496): bring items back from ice; one not on ice is said so and left as it is. */
export async function attentionUnice({ ids }: { ids: string[] }): Promise<void> {
  const workspace = thisWorkspace();
  const client = await runningTower();
  const before = await itemsById(client, workspace);
  const { document } = accepted(answered(await client.uniceDecisionItems(workspace, { ids }), NO_ICE));
  const after = iceItemsOf(document);
  for (const id of ids) {
    if (after.get(id)?.onIce) throw new Error(`Tower answered, but ${id} is still on ice in what it read back.`);
    if (before.get(id)?.onIce) logger.success(`Brought ${id} back from ice: it waits on the owner again, and its architect is told.`);
    else logger.info(`${id} was not on ice; nothing changed.`);
  }
}
