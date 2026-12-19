/**
 * Spec 2303: the checks of an archive's Attention history, the optional `attention` part of
 * `rows.json`. It is untrusted, like the other parts: exact columns, each of its type; the fixed words;
 * times a date can hold; and answers and ended requests only for questions that are there.
 *
 * A text here may be as long as the archive allows as a whole: the log keeps an item entire, and the
 * other parts' limit on one value does not apply to it.
 */

import { FOLLOWUP_TITLE_MAX, FOLLOWUP_OWES_MAX, isFollowupLine, isRequestId, type RowRule } from '@cluesmith/codev-types';
import { DEFAULT_ARCHITECT_NAME, validateArchitectName } from '../../utils/architect-name.js';

/** Say one thing wrong with a row (`items #3`), or with the part as a whole (null). */
export type RefuseAttention = (row: string | null, rule: RowRule, sentence: string) => void;

/** The last time a JavaScript date can hold, in epoch ms: a later one cannot be printed. */
const MAX_TIME = 8_640_000_000_000_000;

type Check = { holds: (value: unknown) => boolean; rule: RowRule; must: string; optional?: true };

const TEXT: Check = { holds: (v) => typeof v === 'string', rule: 'type', must: 'must be text' };
const NAME: Check = { holds: (v) => typeof v === 'string' && v !== '', rule: 'type', must: 'must be text, and not empty' };
const TIME: Check = {
  holds: (v) => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= MAX_TIME,
  rule: 'type',
  must: 'must be a time in whole milliseconds since 1970',
};
const NUMBER: Check = { holds: (v) => Number.isSafeInteger(v) && (v as number) >= 1, rule: 'type', must: "must be a question's number, from 1" };
const LIST: Check = { holds: Array.isArray, rule: 'shape', must: 'must be a list' };

const orNull = (check: Check): Check => ({ ...check, holds: (v) => v === null || check.holds(v), must: `${check.must}, or null` });
const oneOf = (...words: string[]): Check => ({
  holds: (v) => typeof v === 'string' && words.includes(v),
  rule: 'enum',
  must: `must be one of ${words.join(', ')}`,
});

const PART = { items: LIST, thread: LIST, requestsDone: LIST, followups: { ...LIST, optional: true } } as const;
const ITEM = { item_id: NAME, first_seen_at: TIME, left_at: orNull(TIME), closing_line: orNull(TEXT), texts: LIST, rulings: LIST };
const ITEM_TEXT = { at: TIME, kind: oneOf('decision', 'task', 'information', 'operational', 'unknown'), title: TEXT, text: TEXT };
const ITEM_RULING = { at: TIME, route: oneOf('tab', 'file'), word: orNull(NAME), text: TEXT, lifted_at: orNull(TIME) };
const THREAD = { item_id: NAME, number: NUMBER, kind: oneOf('question', 'answer'), agent: NAME, text: TEXT, at: TIME };
const REQUEST_DONE = { item_id: NAME, at: TIME };
const line = (max: number): Check => ({
  holds: (value) => isFollowupLine(value, max), rule: 'type', must: `must be a nonblank line of at most ${max} characters`,
});
const FOLLOWUP = {
  item_id: {
    holds: (v) => typeof v === 'string' && v.length === 17 && /^followup\.[0-9a-f]{8}$/.test(v),
    rule: 'type', must: 'must be a follow-up id',
  },
  architect: { holds: (v) => typeof v === 'string' && v === v.trim() && (v === DEFAULT_ARCHITECT_NAME || validateArchitectName(v) === null), rule: 'type', must: 'must be an architect name' },
  title: line(FOLLOWUP_TITLE_MAX),
  owes: line(FOLLOWUP_OWES_MAX),
  opened_at: TIME,
  due_at: orNull({ holds: (v) => Number.isSafeInteger(v) && Math.abs(v as number) <= MAX_TIME, rule: 'type', must: 'must be a time' }),
  ended_at: orNull(TIME),
  due_noticed_at: orNull(TIME),
  posts: LIST,
} satisfies Record<string, Check>;
const POST = { kind: oneOf('reply', 'news'), text: NAME, at: TIME };

/** Whether `value` is an object of exactly these columns, each as its check wants it; says what is not. */
function hasColumns<C extends Record<string, Check>>(
  value: unknown,
  columns: C,
  row: string | null,
  refuse: RefuseAttention,
  shown: (text: string) => string,
): value is Record<keyof C, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse(row, 'shape', 'is not an object');
    return false;
  }
  let good = true;
  const bad = (rule: RowRule, sentence: string): void => {
    refuse(row, rule, sentence);
    good = false;
  };
  for (const key of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(columns, key)) bad('unknown-column', `has the column "${shown(key)}", which import does not carry`);
  }
  for (const [column, check] of Object.entries(columns)) {
    if (!Object.prototype.hasOwnProperty.call(value, column)) {
      if (!check.optional) bad('missing-column', `has no "${column}" column`);
    }
    else if (!check.holds((value as Record<string, unknown>)[column])) bad(check.rule, `"${column}" ${check.must}`);
  }
  return good;
}

/** Check the `attention` part, saying everything that is wrong with it. `shown` makes a value safe to print. */
export function checkAttention(part: unknown, refuse: RefuseAttention, shown: (text: string) => string): void {
  if (!hasColumns(part, PART, null, refuse, shown)) return;

  (part.items as unknown[]).forEach((item, i) => {
    const row = `items #${i + 1}`;
    if (!hasColumns(item, ITEM, row, refuse, shown)) return;
    if (item.closing_line !== null && item.left_at === null) refuse(row, 'reference', 'has a closing line, though it never left the list');
    const texts = item.texts as unknown[];
    if (texts.length === 0) refuse(row, 'shape', 'has no text');
    texts.forEach((text, j) => hasColumns(text, ITEM_TEXT, `${row} text #${j + 1}`, refuse, shown));
    (item.rulings as unknown[]).forEach((ruling, j) => hasColumns(ruling, ITEM_RULING, `${row} ruling #${j + 1}`, refuse, shown));
  });

  // Keys are JSON, so no id can be written to read as another id and number.
  const questions = new Set<string>();
  const asked = new Set<string>();
  const answers = new Map<string, { row: string; question: string }>();
  (part.thread as unknown[]).forEach((entry, i) => {
    const row = `thread #${i + 1}`;
    if (!hasColumns(entry, THREAD, row, refuse, shown)) return;
    const question = JSON.stringify([entry.item_id, entry.number]);
    if (entry.kind === 'question') {
      if (questions.has(question)) refuse(row, 'duplicate', `is another question ${entry.number} on ${shown(entry.item_id as string)}`);
      questions.add(question);
      asked.add(entry.item_id as string);
      return;
    }
    const answer = JSON.stringify([entry.item_id, entry.number, entry.agent, entry.text]);
    if (answers.has(answer)) refuse(row, 'duplicate', `is the same answer as ${answers.get(answer)!.row}`);
    else answers.set(answer, { row, question });
  });
  for (const { row, question } of answers.values()) {
    if (!questions.has(question)) refuse(row, 'reference', 'answers a question that is not in the archive');
  }

  const ended = new Set<string>();
  (part.requestsDone as unknown[]).forEach((entry, i) => {
    const row = `requestsDone #${i + 1}`;
    if (!hasColumns(entry, REQUEST_DONE, row, refuse, shown)) return;
    const id = entry.item_id as string;
    if (!isRequestId(id) || !asked.has(id)) refuse(row, 'reference', `ends ${shown(id)}, which is no request in the archive`);
    if (ended.has(id)) refuse(row, 'duplicate', `ends ${shown(id)} again`);
    ended.add(id);
  });

  const followupIds = new Set<unknown>();
  ((part.followups as unknown[] | undefined) ?? []).forEach((entry, i) => {
    const row = `followups #${i + 1}`;
    if (!hasColumns(entry, FOLLOWUP, row, refuse, shown)) return;
    if (followupIds.has(entry.item_id)) refuse(row, 'duplicate', 'has a follow-up id used twice');
    followupIds.add(entry.item_id);
    if (entry.due_at === null && entry.due_noticed_at !== null) refuse(row, 'reference', 'was reminded without a due date');
    (entry.posts as unknown[]).forEach((post, j) => hasColumns(post, POST, `${row} post #${j + 1}`, refuse, shown));
  });
}
