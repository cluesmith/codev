import type { DecisionQaEntry } from '@cluesmith/codev-types';
import { DecisionsMarkdown } from './DecisionsMarkdown.js';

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

function EntryTime({ entry, text }: { entry: DecisionQaEntry; text: string }) {
  if (entry.instant === undefined) return <span className="decisions-thread-time">{text}</span>;
  return <time className="decisions-thread-time" dateTime={entry.instant} title={entry.time}>{text}</time>;
}

/** What an unanswered question is waiting for. */
function QuestionState({ entry }: { entry: Asked }) {
  if (!isRecorded(entry)) return <div className="decisions-thread-awaiting">Awaiting an answer</div>;
  const { to, delivery, deliveryReason } = entry;
  if (delivery === 'dismissed') return <div className="decisions-thread-awaiting">{to} did not get this. Ask again.</div>;
  if (delivery === 'held') {
    return <div className="decisions-thread-awaiting">{deliveryReason === undefined ? `Sending to ${to}…` : `Not yet with ${to}: ${deliveryReason}`}</div>;
  }
  return <div className="decisions-thread-awaiting">Waiting for {to}'s answer · asked <EntryTime entry={entry} text={askedWhen(entry)} /></div>;
}

/** Whether the state under a question says when it was asked, so that its label need not. */
function stateSaysWhen(entry: DecisionQaEntry): boolean {
  return entry.kind === 'asked' && isRecorded(entry) && !entry.answered && entry.delivery !== 'held' && entry.delivery !== 'dismissed';
}

function entryLabel(entry: DecisionQaEntry): string {
  if (entry.kind === 'asked') return 'You asked';
  return isRecorded(entry) ? entry.name : `${entry.name}'s answer`;
}

/** Whether a later answer to the same question replaces this one (Issue #2248). */
function isSuperseded(entry: DecisionQaEntry): boolean {
  return entry.kind === 'answer' && entry.superseded === true;
}

/**
 * An item's questions and answers, in the order Tower gives them: the ones the hub pasted into its
 * file, then (Spec 2209) each question asked on the page with its answers after it. Both are
 * rendered as the item's body is, so a script or raw tag in either does not run. An answer a later
 * one replaces stays where it is, dimmed and struck through, and says so beside its time.
 */
export function Thread({ entries }: { entries: readonly DecisionQaEntry[] }) {
  return (
    <ol className="decisions-thread" aria-label="Questions and answers">
      {entries.map((entry, index) => (
        <li key={index} className={`decisions-thread-entry decisions-thread-${entry.kind}${isSuperseded(entry) ? ' decisions-thread-superseded' : ''}`}>
          <div className="decisions-thread-label">
            <span className="decisions-thread-who">{entryLabel(entry)}</span>
            {!stateSaysWhen(entry) && <><span className="decisions-thread-dot" aria-hidden="true">·</span><EntryTime entry={entry} text={entryTime(entry)} /></>}
            {isSuperseded(entry) && <><span className="decisions-thread-dot" aria-hidden="true">·</span><span className="decisions-thread-superseded-tag">Superseded</span></>}
          </div>
          <DecisionsMarkdown source={entry.markdown} />
          {entry.kind === 'asked' && !entry.answered && <QuestionState entry={entry} />}
        </li>
      ))}
    </ol>
  );
}
