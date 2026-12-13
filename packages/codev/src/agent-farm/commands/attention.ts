/**
 * `afx attention answer` and `afx attention show` (Spec 2209): the questions the owner asks on an
 * Attention item. An architect answers one, which puts the answer under the question on the item;
 * `show` prints an item's questions and answers, also once it has closed.
 */

import { readFileSync } from 'node:fs';
import type { DecisionQaEntry, DecisionThread } from '@cluesmith/codev-types';
import type { DecisionsRefusal, DecisionsRouteResult } from '@cluesmith/codev-sdk/tower-client';
import { MACHINE_MANAGER_ADDRESS } from '@cluesmith/codev-sdk/address';
import { shellWord } from '../../lib/shell-quote.js';
import { getTowerClient } from '../lib/tower-client.js';
import { checkTower } from '../lib/tower-check.js';
import { logger } from '../utils/logger.js';
import { olderTowerError } from '../utils/older-tower.js';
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

/** Tower's answer to one of these commands, or an error that says what to do. */
async function fromTower<T extends { ok: true }>(
  request: (client: ReturnType<typeof getTowerClient>) => Promise<DecisionsRouteResult<T | DecisionsRefusal>>,
): Promise<T> {
  const client = getTowerClient();
  const tower = await checkTower(client);
  if (tower.state !== 'running') throw new Error(tower.message);
  const result = await request(client);
  if (result.kind === 'unreachable') throw new Error(`Tower did not answer: ${result.error}.`);
  if (result.kind === 'unreadable') {
    if (result.status === 404) throw new Error(olderTowerError('takes no questions on Attention items'));
    throw new Error(`Tower answered with an error (HTTP ${result.status}).`);
  }
  if (!result.verdict.ok) throw new Error(result.verdict.message);
  return result.verdict;
}

export async function attentionAnswer(options: AttentionAnswerOptions): Promise<void> {
  const number = Number(options.number);
  if (!/^\d+$/.test(options.number) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`'${options.number}' is not a question's number; afx attention show ${shellWord(options.id)} lists them.`);
  }
  const answer = answerText(options);
  const { name, workspace } = answeringArchitect();
  const { document } = await fromTower((client) => client.answerDecision(workspace, { id: options.id, number, answer, from: name }));
  const answers = document.items.find((item) => item.id === options.id)?.qa
    .filter((entry): entry is Answer => entry.kind === 'answer' && entry.number === number) ?? [];
  const { level, text } = answeredMessage(options.id, number, answers, { name, text: answer });
  logger[level](text);
}

type Answer = Extract<DecisionQaEntry, { kind: 'answer' }>;

/**
 * What `afx attention answer` says once Tower has the answer, from the question's answers as Tower
 * read them back after recording it (Issue #2248): the latest is the question's answer, and each
 * earlier one shows as superseded.
 */
export function answeredMessage(
  id: string,
  number: number,
  answers: readonly Answer[],
  given: { name: string; text: string },
): { level: 'success' | 'warn'; text: string } {
  const superseded = answers.filter((entry) => entry.superseded).length;
  const answered = `Answered question ${number} on ${id}`;
  if (superseded === 0) return { level: 'success', text: `${answered}; the owner sees it on the item.` };
  const latest = answers.find((entry) => !entry.superseded);
  // Tower records an architect's same answer to a question once: given again, the one recorded stays where it is.
  if (latest?.name !== given.name || latest.markdown !== given.text) {
    return {
      level: 'warn',
      text: `You gave this answer to question ${number} on ${id} before, and a later answer replaces it, so it still shows as superseded. To give it again, change its words.`,
    };
  }
  const earlier = superseded === 1 ? 'the earlier answer, which now shows' : `the ${superseded} earlier answers, which now show`;
  return { level: 'success', text: `${answered}. It replaces ${earlier} as superseded on the item.` };
}

/** What an entry's first line says about a question still waiting. */
function waitingNote(entry: Extract<DecisionQaEntry, { kind: 'asked' }>): string {
  if (entry.answered) return '';
  if (entry.delivery === 'dismissed') return ' (its message was dismissed, so nobody got it)';
  if (entry.delivery === 'held') return ` (not yet delivered${entry.deliveryReason ? `: ${entry.deliveryReason}` : ''})`;
  return ' (no answer yet)';
}

/** One item's thread, as `afx attention show` prints it. */
export function renderThread(thread: DecisionThread): string[] {
  const lines = [`${thread.id} (${thread.open ? 'open' : 'closed'})`];
  if (thread.qa.length === 0) lines.push('', 'No questions.');
  for (const entry of thread.qa) {
    const which = entry.number === undefined ? '' : ` ${entry.number}`;
    lines.push('', entry.kind === 'asked'
      ? `Question${which}${entry.to === undefined ? '' : ` to ${entry.to}`}, ${entry.time}${waitingNote(entry)}:`
      : `${entry.name}'s answer${entry.number === undefined ? '' : ` to question ${entry.number}`}, ${entry.time}${entry.superseded ? ' (superseded)' : ''}:`);
    lines.push(...entry.markdown.split('\n').map((line) => `  ${line}`.trimEnd()));
  }
  return lines;
}

export async function attentionShow({ id }: { id: string }): Promise<void> {
  const workspace = detectWorkspaceRoot();
  if (workspace === null) throw new Error('This directory is in no workspace. Run it from the workspace root.');
  const { thread } = await fromTower((client) => client.getDecisionThread(workspace, id));
  for (const line of renderThread(thread)) console.log(line);
}
