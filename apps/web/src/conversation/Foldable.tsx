/**
 * What folds in the conversation (Spec 2136, R5.2, R5.5, R5.13, R14.2):
 *
 * - `Foldable`: an item's one line, a button reporting its state with `aria-expanded` and opened or
 *   closed with a click, Enter or Space; its body is drawn only while it is open.
 * - `ClippedLines` / `ClippedText` / `ClippedPlain`: the size rule inside an opened item: a text
 *   longer than `SIZE_RULE_LINES` lines shows its first `SIZE_RULE_LINES` and "Show all (N more lines)".
 *   (`ClippedMarkdown`, in `MarkdownText.tsx`, applies it to markdown.)
 */

import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { isOpen, type Foldable as FoldableItem, type FoldState } from './model/fold.js';
import { CutMark } from './OpenTerminal.js';

export interface FoldContextValue {
  fold: FoldState;
  toggleItem(item: FoldableItem): void;
}

export const FoldContext = createContext<FoldContextValue | null>(null);

function useFold(): FoldContextValue {
  const value = useContext(FoldContext);
  if (value === null) throw new Error('Foldable used outside a FoldContext');
  return value;
}

export interface FoldableProps {
  item: FoldableItem;
  /** The closed line (R5.14's third column): also the button's text while open, unless `openSummary` is given. */
  summary: ReactNode;
  /** What the button shows while the item is open; defaults to `summary`. */
  openSummary?: ReactNode;
  /** The button's accessible name while open, when `openSummary` draws no text of its own. */
  openLabel?: string;
  /** A failed call: marked on the line so it is never hidden (R5.5). */
  error?: boolean;
  /** The opened item's body, drawn only while open. */
  children: () => ReactNode;
}

export function Foldable({ item, summary, openSummary, openLabel, error = false, children }: FoldableProps) {
  const { fold, toggleItem } = useFold();
  const open = isOpen(fold, item);
  const bodyId = useId();
  const shown = open && openSummary !== undefined ? openSummary : summary;
  // Open with no line of its own (a reply): the button is the chevron alone, beside the body.
  const iconOnly = shown === null;
  return (
    <div className={`cv-foldable${open ? ' cv-open' : ''}`}>
      <button
        type="button"
        className={`cv-toggle${iconOnly ? ' cv-toggle-icon' : ''}${error ? ' cv-error' : ''}`}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        aria-label={open && openLabel !== undefined ? openLabel : undefined}
        onClick={() => toggleItem(item)}
      >
        <span className="cv-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        <span className="cv-summary">{shown}</span>
        {error && <span className="cv-error-mark">Error</span>}
      </button>
      {open && <div className="cv-body" id={bodyId}>{children()}</div>}
    </div>
  );
}

// --- The size rule (R5.5) ---

/** An opened item shows at most this many lines of a text before "Show all". */
export const SIZE_RULE_LINES = 20;

/** A text's lines; one line break at its very end ends its last line and starts none. */
export function textLines(text: string): string[] {
  if (text === '') return [];
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

export function showAllLabel(more: number): string {
  return `Show all (${more} more line${more === 1 ? '' : 's'})`;
}

export function ClippedLines<T>({ lines, render }: { lines: readonly T[]; render: (shown: readonly T[]) => ReactNode }) {
  const [all, setAll] = useState(false);
  const more = lines.length - SIZE_RULE_LINES;
  if (all || more <= 0) return <>{render(lines)}</>;
  return (
    <>
      {render(lines.slice(0, SIZE_RULE_LINES))}
      <button type="button" className="cv-show-all" onClick={() => setAll(true)}>{showAllLabel(more)}</button>
    </>
  );
}

/** A text as preformatted lines, in a box that scrolls sideways on its own, with the size rule. */
export function ClippedText({ text, cut, className }: { text: string; cut?: number | null; className?: string }) {
  return (
    <>
      <ClippedLines lines={textLines(text)} render={shown => <Pre className={className}>{shown.join('\n')}</Pre>} />
      {cut != null && cut > 0 && <CutMark bytes={cut} />}
    </>
  );
}

/** A text as plain wrapped lines (no box), with the size rule and its cut mark. */
export function ClippedPlain({ text, cut, className }: { text: string; cut?: number | null; className?: string }) {
  return (
    <>
      <ClippedLines
        lines={textLines(text)}
        render={shown => <p className={`cv-plain${className === undefined ? '' : ` ${className}`}`}>{shown.join('\n')}</p>}
      />
      {cut != null && cut > 0 && <CutMark bytes={cut} />}
    </>
  );
}

/**
 * A short text inline (a label, a state word), with the size rule should it hold many lines, and the
 * cut's mark after it when Tower cut it (R4.3). The mark is a block: give a cut only where one may sit.
 */
export function ClippedInline({ text, cut, className }: { text: string; cut?: number | null; className?: string }) {
  return (
    <>
      <ClippedLines
        lines={textLines(text)}
        render={shown => <span className={`cv-plain${className === undefined ? '' : ` ${className}`}`}>{shown.join('\n')}</span>}
      />
      {cut != null && cut > 0 && <CutMark bytes={cut} />}
    </>
  );
}

/** Preformatted text. Focusable, so a line wider than the box scrolls by keyboard (R14.2). */
export function Pre({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={`cv-pre${className === undefined ? '' : ` ${className}`}`} tabIndex={0}>{children}</pre>;
}
