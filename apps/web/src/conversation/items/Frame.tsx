/**
 * Every item's frame (Spec 2136, R5.9, R5.12): one block in the single column, with one of the looks
 * (the person's prompt, the agent, a message, or quiet), the item's time in its tooltip, and an
 * accessible name saying who or what it is and when ("You, 14:02").
 */

import type { ReactNode } from 'react';
import type { ClosedLine } from '../model/defaults.js';
import { fullTime, shortTime } from '../time.js';

/** The three looks R5.12 asks to be told apart, and a quiet one for lines that are not conversation. */
export type Look = 'prompt' | 'agent' | 'message' | 'error' | 'quiet';

export interface FrameProps {
  /** The row's id and kind, also written on the element for tests and later phases' anchoring. */
  id: string;
  kind: string;
  timestamp: string | null;
  look: Look;
  /** Who or what the item is; the time is added. */
  label: string;
  children: ReactNode;
}

/** "You, 14:02": an item's accessible name. */
function itemName(label: string, timestamp: string | null): string {
  const time = timestamp === null ? '' : shortTime(timestamp);
  return time === '' ? label : `${label}, ${time}`;
}

export function Frame({ id, kind, timestamp, look, label, children }: FrameProps) {
  const title = timestamp === null ? undefined : fullTime(timestamp) || undefined;
  return (
    <article
      className={`cv-item cv-look-${look}`}
      aria-label={itemName(label, timestamp)}
      title={title}
      data-kind={kind}
      data-item-id={id}
    >
      {children}
    </article>
  );
}

/**
 * A closed item's one line: its label, then its detail, then a sent message's verdict. Only the detail
 * gives way when the line is too long; a kept label and the verdict are never cut (ruling B(1)).
 * `whole`: the detail is drawn whole, wrapped over as many lines as it takes (an opened heading).
 */
export function ClosedLineView({ line, whole = false }: { line: ClosedLine; whole?: boolean }) {
  const detailClass = `cv-line-detail${line.words === true ? ' cv-line-words' : ''}${whole ? ' cv-line-whole' : ''}`;
  return (
    <>
      <span className={`cv-line-label${line.keepLabel === true ? ' cv-line-kept' : ''}`}>{line.label}</span>
      {line.detail !== '' && <span className={detailClass}>{line.detail}</span>}
      {/* The space is for the text read aloud or copied; between flex items it is not drawn. */}
      {line.verdict !== undefined && <>{' '}<span className="cv-line-verdict">· {line.verdict}</span></>}
    </>
  );
}
