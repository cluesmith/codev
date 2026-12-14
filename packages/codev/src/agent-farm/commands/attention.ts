/**
 * `afx attention answer` and `afx attention show` (Spec 2209): the questions the owner asks on an
 * Attention item. An architect answers one, which puts the answer under the question on the item;
 * `show` prints an item's questions and answers, and for a closed one all that Tower kept of it (Spec
 * 2303, `attention-history.ts`). Both take a request's id too (Spec 2269): the owner's request to
 * `main`, whose thread is all in Tower. `afx attention requests` lists the workspace's open ones.
 */

import { readFileSync } from 'node:fs';
import { isRequestId, type DecisionQaEntry, type DecisionRequests, type DecisionThread } from '@cluesmith/codev-types';
import type { DecisionsRefusal, DecisionsRouteResult } from '@cluesmith/codev-sdk/tower-client';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { shellWord } from '../../lib/shell-quote.js';
import { getTowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { logger } from '../utils/logger.js';
import { olderTowerError } from '../utils/older-tower.js';
import { closedEntries, loggedItem, renderEntries } from './attention-history.js';
import { detectSender, detectWorkspaceRoot } from './send.js';

export interface AttentionAnswerOptions {
  id: string;
  /** The question's number, as typed. */
  number: string;
  /** The answer, or `file` to read it from. */
  answer?: string;
  file?: string;
}

const ARCHITECT_PREFIX = 'architect:';

/** The architect of this terminal and its workspace. Throws in any other terminal. */
function answeringArchitect(): { name: string; workspace: string } {
  const { from, workspace } = detectSender();
  if (!from.startsWith(ARCHITECT_PREFIX)) {
    const terminal = from === 'architect' ? 'a plain shell'
      : from === MACHINE_MANAGER_ADDRESS ? "the Machine Manager's terminal"
      : `the terminal of builder ${from}`;
    throw new Error(`An architect answers the owner's questions, and this is ${terminal}. Run it from an architect's terminal.`);
  }
  if (workspace === undefined) throw new Error('This directory is in no workspace. Run it from the workspace root.');
  return { name: from.slice(ARCHITECT_PREFIX.length), workspace };
}

function answerText({ answer, file }: AttentionAnswerOptions): string {
  if ((answer === undefined) === (file === undefined)) {
    throw new Error("Give the answer once: in quotes after the question's number, or in a file with --file <path>.");
  }
  if (file === undefined) return answer!;
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${(err as Error).message}`);
  }
}

/**
 * Tower's answer to one of these commands, or an error that says what to do. `lacks` says what a
 * Tower older than the route does not do, finishing "it …".
 */
async function fromTower<V extends { ok: true } | DecisionsRefusal>(
  request: (client: ReturnType<typeof getTowerClient>) => Promise<DecisionsRouteResult<V>>,
  lacks = 'takes no questions on Attention items',
): Promise<Extract<V, { ok: true }>> {
  const client = getTowerClient();
  await requireTower(client);
  return accepted(answered(await request(client), lacks));
}

/** Throws, saying what to do, unless Tower is running. */
export async function requireTower(client: ReturnType<typeof getTowerClient>): Promise<void> {
  const tower = await checkTower(client);
  if (tower.state !== 'running') throw new Error(tower.message);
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
  const number = Number(options.number);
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
  return [`${thread.id} (${thread.open ? 'open' : ended})`, ...renderQa(thread.qa)];
}

/** A thread's questions and answers, each after a blank line. */
export function renderQa(qa: readonly DecisionQaEntry[]): string[] {
  if (qa.length === 0) return ['', 'No questions.'];
  const lines: string[] = [];
  for (const entry of qa) {
    const which = entry.number === undefined ? '' : ` ${entry.number}`;
    lines.push('', entry.kind === 'asked'
      ? `Question${which}${entry.to === undefined ? '' : ` to ${entry.to}`}, ${entry.time}${waitingNote(entry)}:`
      : `${entry.name}'s answer${entry.number === undefined ? '' : ` to question ${entry.number}`}, ${entry.time}${entry.superseded ? ' (superseded)' : ''}:`);
    lines.push(...entry.markdown.split('\n').map((line) => `  ${line}`.trimEnd()));
  }
  return lines;
}

export async function attentionShow({ id, workspace: named }: { id: string; workspace?: string }): Promise<void> {
  const workspace = named === undefined ? detectWorkspaceRoot() : null;
  if (named === undefined && workspace === null) throw new Error('This directory is in no workspace. Run it from the workspace root, or name one with --workspace.');
  const client = getTowerClient();
  await requireTower(client);
  if (workspace === null) {
    for (const line of await loggedItem(client, named!, id)) console.log(line);
    return;
  }
  const verdict = answered(await client.getDecisionThread(workspace, id), 'takes no questions on Attention items');
  // Spec 2303: what left the open list is in the log. A request's thread is whole as it is, and an item's
  // that is open is on the page. `heading-missing`: not open, and never asked about.
  const closed = verdict.ok ? !verdict.thread.open : verdict.code === 'heading-missing';
  const logged = closed && !isRequestId(id) ? await closedEntries(client, workspace, id) : [];
  const lines = logged.length > 0 ? renderEntries(logged) : renderThread(accepted(verdict).thread);
  for (const line of lines) console.log(line);
}

type Asked = Extract<DecisionQaEntry, { kind: 'asked' }>;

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
 * The workspace's open requests (Spec 2269), as `afx attention requests` prints them: those `main` is
 * responding to first, then those waiting on the owner (answered, or never received), each oldest first. For each, its id, where it
 * stands (with the question owed), when it started and the first line of the owner's latest words.
 */
export function renderRequests(requests: DecisionRequests): string[] {
  if (requests.open.length === 0) return ['No open requests.'];
  const ordered = [
    ...requests.open.filter((request) => request.waitingOn === 'architect'),
    ...requests.open.filter((request) => request.waitingOn === 'owner'),
  ];
  const lines: string[] = [];
  for (const request of ordered) {
    const asked = request.qa.filter((entry): entry is Asked => entry.kind === 'asked');
    const first = asked[0];
    const latest = asked.at(-1);
    // Tower records a request with the owner's first words, so this is a fault, not an empty request.
    if (first === undefined || latest === undefined) throw new Error(`Tower sent request ${request.id} without the owner's words.`);
    const state = latest.answered ? 'answered, waiting on the owner' : unansweredState(latest);
    lines.push(`${request.id} · ${state} · started ${first.time}`, `  > ${latest.markdown.split('\n')[0]}`.trimEnd(), '');
  }
  lines.push('Answer one: afx attention answer <id> <n> --file <file>. Print its thread: afx attention show <id>.');
  return lines;
}

export async function attentionRequests(): Promise<void> {
  const workspace = detectWorkspaceRoot();
  if (workspace === null) throw new Error('This directory is in no workspace. Run it from the workspace root.');
  const { requests } = await fromTower((client) => client.getDecisionRequests(workspace), 'keeps no requests from the Attention page');
  for (const line of renderRequests(requests)) console.log(line);
}
