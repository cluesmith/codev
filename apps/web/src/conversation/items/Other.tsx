/**
 * The conversation's other items and rows (Spec 2136, R5.1, R5.3, R5.9, R8.10, R11.2): a slash
 * command with its output, "Compacted", "Interrupted", "Shown only in the terminal", a queued line,
 * and the quiet rows: a time line, the session divider, "N steps hidden" (Issue #2258).
 */

import { createContext, useContext } from 'react';
import { splitAttached, uploadShownName } from '@cluesmith/codev-types';
import { closedLine } from '../model/defaults.js';
import { hiddenRunText } from '../model/items.js';
import { ProgramContext } from '../program.js';
import type {
  CompactedItem,
  HiddenRunRow,
  InterruptedItem,
  QueuedItem,
  ReturnedToTerminal,
  SessionDividerRow,
  SlashItem,
  TerminalOnlyItem,
  TimeLineRow,
} from '../model/items.js';
import { receivedMessageLine } from '../model/messages.js';
import { LineFiles } from '../input/boxPrompts.js';
import { ClippedText, Foldable } from '../Foldable.js';
import { IMAGE_TEXT, TerminalNote, WITHHELD_TEXT } from '../OpenTerminal.js';
import { fullTime } from '../time.js';
import { ClosedLineView, Frame } from './Frame.js';

export function SlashView({ item }: { item: SlashItem }) {
  const line = closedLine(item);
  if (line === null) return null;
  const output = item.output;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="quiet" label={`Command ${line.label}`}>
      <Foldable item={item} summary={<ClosedLineView line={line} />} error={line.error}>
        {() => output === null ? <p className="cv-note">No output recorded yet.</p>
          : output.withheld ? <TerminalNote text={WITHHELD_TEXT} />
            : output.text === '' && output.cut === null ? <p className="cv-note">No output.</p>
              : <ClippedText text={output.text} cut={output.cut} className={output.stream === 'stderr' ? 'cv-result-error' : undefined} />}
      </Foldable>
    </Frame>
  );
}

export function CompactedView({ item }: { item: CompactedItem }) {
  const { compactionNote } = useContext(ProgramContext);
  const summary = item.summary;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="quiet" label="Compacted">
      <Foldable item={item} summary={<span className="cv-line-label">Compacted</span>}>
        {() => summary === null ? <p className="cv-note">{compactionNote}</p> : (
          <>
            {summary.text !== '' && <ClippedText text={summary.text} />}
            {summary.withheld && <TerminalNote text={PART_WITHHELD_TEXT} />}
          </>
        )}
      </Foldable>
    </Frame>
  );
}

export function InterruptedView({ item }: { item: InterruptedItem }) {
  const label = item.forToolUse ? 'Interrupted during a tool call' : 'Interrupted';
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="quiet" label={label}>
      <p className="cv-quiet-line">{label}</p>
    </Frame>
  );
}

/** R4.4's sentence for the part of a text Tower withheld when the rest was sent. */
const PART_WITHHELD_TEXT = 'Part of this text is hidden: it holds a Claude Code reminder that could not be separated safely.';

const TERMINAL_ONLY: Record<TerminalOnlyItem['block'], string> = {
  unknown: 'A part of the reply the view cannot draw: shown only in the terminal.',
  image: IMAGE_TEXT,
  withheld: WITHHELD_TEXT,
  'too-large': 'Too large to show here: shown only in the terminal.',
};

export function TerminalOnlyView({ item }: { item: TerminalOnlyItem }) {
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look="quiet" label="Shown only in the terminal">
      <TerminalNote className="cv-quiet-line" text={TERMINAL_ONLY[item.block]} />
    </Frame>
  );
}

export function QueuedView({ item }: { item: QueuedItem }) {
  // A line's documents (Issue #2460) are drawn by name, as in a prompt, never as Tower's paths.
  const written = item.message ? { text: '', documents: [] } : splitAttached(item.content);
  const text = item.message
    ? item.parts.map(part => (part.type === 'message' ? receivedMessageLine(part.message) : part.text)).join('; ')
    : written.text;
  return (
    <Frame id={item.id} kind={item.kind} timestamp={item.timestamp} look={item.message ? 'message' : 'prompt'} label="Queued line">
      <p className="cv-queued"><span className="cv-line-label">Queued</span> <span className="cv-plain">{text}</span></p>
      {written.documents.length > 0 && <LineFiles files={written.documents.map(file => ({ name: uploadShownName(file), size: null }))} />}
    </Frame>
  );
}

/** Claude Code took the queued lines back into its own input box (R8.10). */
export function ReturnedView({ returned }: { returned: ReturnedToTerminal }) {
  const text = `${returned.lines === 1 ? 'The queued line was' : `${returned.lines} queued lines were`} returned to Claude Code's input box in the terminal.`;
  return (
    <Frame id="returned" kind="returned" timestamp={returned.timestamp} look="quiet" label={text}>
      <p className="cv-quiet-line">{text}</p>
    </Frame>
  );
}

export function TimeLineView({ row }: { row: TimeLineRow }) {
  const time = fullTime(row.timestamp);
  return (
    <Frame id={row.id} kind={row.kind} timestamp={null} look="quiet" label={time === '' ? 'Later' : time}>
      <p className="cv-time-line">{time}</p>
    </Frame>
  );
}

export function SessionDividerView({ row }: { row: SessionDividerRow }) {
  return (
    <Frame id={row.id} kind={row.kind} timestamp={null} look="quiet" label="New session">
      <p className="cv-divider">New session</p>
    </Frame>
  );
}

/** Shows a hidden run in place, by its items' ids: the list's, for its "N steps hidden" lines. */
export const OpenRunContext = createContext<((itemIds: readonly string[]) => void) | null>(null);

/** A run of items the person has not chosen to show: one quiet line, which shows the run in place. */
export function HiddenRunView({ row }: { row: HiddenRunRow }) {
  const openRun = useContext(OpenRunContext);
  if (openRun === null) throw new Error('HiddenRunView used outside an OpenRunContext');
  const text = hiddenRunText(row.itemIds.length);
  return (
    <Frame id={row.id} kind={row.kind} timestamp={null} look="quiet" label={text}>
      <button type="button" className="cv-hidden-run" title="Show them here" onClick={() => openRun(row.itemIds)}>
        {/* A folded line's closed triangle, so on a phone, where there is no hover, it reads as something that opens. */}
        <span className="cv-chevron" aria-hidden="true">▸</span>
        {text}
      </button>
    </Frame>
  );
}
