import { useId, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { DecisionFollowup, DecisionQaEntry } from '@cluesmith/codev-types';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';
import { isRequestId } from './itemId.js';
import { respondingLabel } from './requests.js';

type Asked = Extract<DecisionQaEntry, { kind: 'asked' }>;

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

/** How many midnights, in the viewer's zone, lie between an instant and now. */
function daysAgo(instant: Date): number {
  const midnight = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return (midnight(new Date()) - midnight(instant)) / DAY_MS;
}

/** An entry's time in the viewer's clock: the time alone for one of today's, or one written with no date. */
function entryTime({ time, instant, timeOnly }: DecisionQaEntry): string {
  if (instant === undefined) return time;
  return instantTime(instant, timeOnly);
}

export function instantTime(instant: string, timeOnly = false): string {
  const at = new Date(instant);
  if (timeOnly || daysAgo(at) === 0) return at.toLocaleString(undefined, CLOCK);
  const year: Intl.DateTimeFormatOptions = at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
  return at.toLocaleString(undefined, { ...DAY, ...year, ...CLOCK });
}

/** When a question still waiting was asked: "2:05 PM", "yesterday", "40 days ago". */
function askedWhen(entry: Asked): string {
  const days = entry.instant === undefined ? 0 : daysAgo(new Date(entry.instant));
  if (days < 1) return entryTime(entry);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** Whether Tower recorded the entry, rather than the hub pasting it into the file. */
function isRecorded(entry: DecisionQaEntry): boolean {
  return entry.number !== undefined;
}

/**
 * Issue #2268: whether a question is with its architect, waiting for the answer: recorded, unanswered,
 * and neither held nor dismissed by the inbox. Only such a question is shown as pending.
 */
export function isPendingQuestion(entry: DecisionQaEntry): entry is Asked & { number: number } {
  return entry.kind === 'asked' && isRecorded(entry) && !entry.answered && entry.delivery !== 'held' && entry.delivery !== 'dismissed';
}

/** Issue #2268: the words a pending question may show, one per question. */
export const PENDING_WORDS = ['Consulting', 'Debating', 'Considering', 'Deliberating', 'Conferring', 'Pondering', 'Weighing'] as const;

/**
 * The word a pending question shows: picked by its item and number, so it looks chosen at random but
 * stays the same for that question on every read, and wherever the question is drawn.
 */
export function pendingWord(itemId: string, number: number): string {
  // FNV-1a over the item and number.
  let hash = 0x811c9dc5;
  for (const char of `${itemId}#${number}`) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193);
  }
  return PENDING_WORDS[(hash >>> 0) % PENDING_WORDS.length];
}

/**
 * A pending question's word and three dots drawn one by one (still, with reduced motion). A screen
 * reader hears `label`, what the line said before the word: who the question waits for. A pointer
 * resting on the word shows it too. With `showLabel` (a request's, Issue #2295) everyone reads it, after
 * the word.
 */
export function PendingWord({ itemId, number, label, showLabel = false }: { itemId: string; number: number; label: string; showLabel?: boolean }) {
  return (
    <span className="decisions-pending">
      <span aria-hidden="true" title={label}>{pendingWord(itemId, number)}<span className="decisions-pending-dots">…</span></span>
      {showLabel ? <><span aria-hidden="true"> · </span>{label}</> : <span className="decisions-visually-hidden">{label}</span>}
    </span>
  );
}

function EntryTime({ entry, text }: { entry: DecisionQaEntry; text: string }) {
  if (entry.instant === undefined) return <span className="decisions-thread-time">{text}</span>;
  return <time className="decisions-thread-time" dateTime={entry.instant} title={entry.time}>{text}</time>;
}

/**
 * What an unanswered question is waiting for. A request's (Issue #2295) says who is responding, never
 * that it waits; `passedOver`, a later question of the request has its answer, so nobody is. Spec 2338
 * (D9): on an `ended` topic's card nobody is answering either, and nothing is still being sent: it had no
 * answer, and says when it was asked unless its label already does.
 */
function QuestionState({ itemId, entry, passedOver, ended }: { itemId: string; entry: Asked; passedOver: boolean; ended: boolean }) {
  if (ended) {
    return (
      <div className="decisions-thread-awaiting">
        No answer to this one{isPendingQuestion(entry) && <> · asked <EntryTime entry={entry} text={askedWhen(entry)} /></>}
      </div>
    );
  }
  if (!isRecorded(entry)) return <div className="decisions-thread-awaiting">Awaiting an answer</div>;
  const { to, delivery, deliveryReason } = entry;
  if (delivery === 'dismissed') return <div className="decisions-thread-awaiting">{to} did not get this. Ask again.</div>;
  if (delivery === 'held') {
    return <div className="decisions-thread-awaiting">{deliveryReason === undefined ? `Sending to ${to}…` : `Not yet with ${to}: ${deliveryReason}`}</div>;
  }
  const asked = <> · asked <EntryTime entry={entry} text={askedWhen(entry)} /></>;
  if (passedOver) return <div className="decisions-thread-awaiting">No answer to this one{asked}</div>;
  const isRequest = isRequestId(itemId);
  const label = isRequest ? respondingLabel(to ?? 'main') : `Waiting for ${to}'s answer`;
  return (
    <div className="decisions-thread-awaiting">
      <PendingWord itemId={itemId} number={entry.number!} label={label} showLabel={isRequest} />{asked}
    </div>
  );
}

function entryLabel(entry: DecisionQaEntry): string {
  if (entry.kind === 'asked') return 'You asked';
  return isRecorded(entry) ? entry.name : `${entry.name}'s answer`;
}

/** Whether a later answer to the same question replaces this one (Issue #2248). */
function isSuperseded(entry: DecisionQaEntry): boolean {
  return entry.kind === 'answer' && entry.superseded === true;
}

/** An instant to order answers by; -Infinity for one with none. */
function instantOf(entry: DecisionQaEntry): number {
  const at = entry.instant === undefined ? NaN : Date.parse(entry.instant);
  return Number.isNaN(at) ? -Infinity : at;
}

/**
 * Issue #2268: the entries a folded thread leaves out, by their place in it. The thread is read as
 * exchanges, in its order: a question and the answers after it (answers before any question are one
 * exchange of their own). An exchange folds when it is answered and holds neither the last question
 * nor the newest answer (the latest by its time, the later in the thread on a tie). An answer a later
 * one replaced folds wherever it is. A question still unanswered never folds: what it says may need
 * the person.
 */
export function foldedEntries(entries: readonly DecisionQaEntry[]): ReadonlySet<number> {
  // Each entry's exchange, named by the place of its question; -1 before any question.
  const exchangeOf: number[] = [];
  let lastQuestion = -1;
  let newest = -1;
  entries.forEach((entry, index) => {
    if (entry.kind === 'asked') lastQuestion = index;
    exchangeOf.push(lastQuestion);
    if (entry.kind === 'answer' && !isSuperseded(entry) && (newest === -1 || instantOf(entry) >= instantOf(entries[newest]))) newest = index;
  });
  const kept = new Set<number>();
  if (lastQuestion !== -1) kept.add(lastQuestion);
  if (newest !== -1) kept.add(exchangeOf[newest]);
  const folded = new Set<number>();
  entries.forEach((entry, index) => {
    const exchange = exchangeOf[index];
    const question = exchange === -1 ? undefined : entries[exchange] as Asked;
    const answered = question === undefined || question.answered;
    if (isSuperseded(entry) || (answered && !kept.has(exchange))) folded.add(index);
  });
  return folded;
}

/**
 * Issue #2459: whether the thread draws its first question, `open` or folded. A request's card says that
 * question's words in its heading only while the thread does not.
 */
export function showsFirstQuestion(entries: readonly DecisionQaEntry[], open: boolean): boolean {
  const first = entries.findIndex(entry => entry.kind === 'asked');
  return first !== -1 && (open || !foldedEntries(entries).has(first));
}

/** What the fold line says it holds: "3 earlier questions and answers", "1 earlier answer". */
export function foldedLabel(entries: readonly DecisionQaEntry[], folded: ReadonlySet<number>): string {
  const questions = [...folded].filter(index => entries[index].kind === 'asked').length;
  const count = folded.size;
  if (questions === 0) return `${count} earlier ${count === 1 ? 'answer' : 'answers'}`;
  if (questions === count) return `${count} earlier ${count === 1 ? 'question' : 'questions'}`;
  return `${count} earlier questions and answers`;
}

function ThreadEntry({ itemId, entry, passedOver, ended }: { itemId: string; entry: DecisionQaEntry; passedOver: boolean; ended: boolean }) {
  const superseded = isSuperseded(entry);
  return (
    <li className={`decisions-thread-entry decisions-thread-${entry.kind}${superseded ? ' decisions-thread-superseded' : ''}`}>
      <div className="decisions-thread-label">
        <span className="decisions-thread-who">{entryLabel(entry)}</span>
        {/* A pending question's state says when it was asked, so its label need not. */}
        {!isPendingQuestion(entry) && <><span className="decisions-thread-dot" aria-hidden="true">·</span><EntryTime entry={entry} text={entryTime(entry)} /></>}
        {superseded && <><span className="decisions-thread-dot" aria-hidden="true">·</span><span className="decisions-thread-superseded-tag">Superseded</span></>}
      </div>
      <DecisionsMarkdown source={entry.markdown} />
      {entry.kind === 'asked' && !entry.answered && <QuestionState itemId={itemId} entry={entry} passedOver={passedOver} ended={ended} />}
    </li>
  );
}

/**
 * An item's questions and answers, in the order Tower gives them: the ones the hub pasted into its
 * file, then (Spec 2209) each question asked on the page with its answers after it. Both are
 * rendered as the item's body is, so a script or raw tag in either does not run. An answer a later
 * one replaces is dimmed and struck through, and says so beside its time.
 *
 * Issue #2268: the thread shows the last question and the newest answer; the earlier exchanges
 * {@link foldedEntries} names sit behind one line that opens them in place, in the thread's order.
 * Open or folded lasts while the card is drawn: a new question or answer does not fold it again.
 *
 * Spec 2338 (D9): `ended`, the thread of a topic that has ended (a History card): a question with no
 * answer says so, never that someone is answering it.
 *
 * `fold`, open or folded and its setter, kept by the card (Issue #2459: a request's card reads it to say its
 * words once); without it the thread keeps its own.
 */
export function Thread({ itemId, entries = [], ended = false, followup, fold }: {
  itemId: string;
  entries?: readonly DecisionQaEntry[];
  ended?: boolean;
  fold?: [boolean, Dispatch<SetStateAction<boolean>>];
  followup?: Pick<DecisionFollowup, 'architect' | 'posts'>;
}) {
  const own = useState(false);
  const [open, setOpen] = fold ?? own;
  const listId = useId();
  if (followup !== undefined) {
    return (
      <div className="decisions-thread">
        <ol id={listId} className="decisions-thread-list" aria-label="Follow-up thread">
          {followup.posts.map((post, index) => (
            <li key={index} className={`decisions-thread-entry decisions-thread-${post.kind === 'reply' ? 'asked' : 'answer'}`}>
              <div className="decisions-thread-label">
                <span className="decisions-thread-who">{post.kind === 'reply' ? 'You replied' : followup.architect}</span>
                <span className="decisions-thread-dot" aria-hidden="true">·</span>
                <time className="decisions-thread-time" dateTime={post.at}>{instantTime(post.at)}</time>
              </div>
              <DecisionsMarkdown source={post.markdown} />
            </li>
          ))}
        </ol>
      </div>
    );
  }
  const folded = foldedEntries(entries);
  // A request is answered once its latest question is, whatever an earlier one lacks.
  const latest = entries.filter((entry): entry is Asked => entry.kind === 'asked').at(-1);
  const answered = isRequestId(itemId) && latest?.answered === true;
  return (
    <div className="decisions-thread">
      {folded.size > 0 && (
        <button type="button" className="decisions-thread-fold" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(was => !was)}>
          <span className="decisions-thread-fold-mark" aria-hidden="true">{open ? '▾' : '▸'}</span>
          {foldedLabel(entries, folded)}
        </button>
      )}
      <ol id={listId} className="decisions-thread-list" aria-label="Questions and answers">
        {entries.map((entry, index) => (open || !folded.has(index)) && <ThreadEntry key={index} itemId={itemId} entry={entry} passedOver={answered} ended={ended} />)}
      </ol>
    </div>
  );
}
