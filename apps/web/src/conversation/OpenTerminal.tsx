/**
 * Where the view hands the person the terminal (Spec 2136, R4.3, R4.4, R11.2): what Tower cut, what
 * it withheld, and a block the view cannot draw each say so, with **Open terminal**, which switches the
 * tab to its terminal. The view's host gives the switch to `ConversationList`, which requires it.
 */

import { createContext, useContext } from 'react';
import { formatBytes } from './time.js';

export const OpenTerminalContext = createContext<(() => void) | null>(null);

export function OpenTerminalButton() {
  const openTerminal = useContext(OpenTerminalContext);
  if (openTerminal === null) throw new Error('Open terminal drawn outside a ConversationList');
  return <button type="button" className="cv-control cv-open-terminal" onClick={openTerminal}>Open terminal</button>;
}

/** A line saying what is only in the terminal, with Open terminal beside it. */
export function TerminalNote({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`cv-terminal-note${className === undefined ? '' : ` ${className}`}`}>
      <span>{text}</span>
      <OpenTerminalButton />
    </div>
  );
}

/** R4.4's sentence for a text Tower withheld whole. */
export const WITHHELD_TEXT = 'Hidden: this text holds a Claude Code reminder that could not be separated safely.';

/** R11.2's words for a block the view does not draw. */
export const TERMINAL_ONLY_TEXT = 'Shown only in the terminal.';

/** An image: Tower passes only its place (R4.3). */
export const IMAGE_TEXT = 'An image: shown only in the terminal.';

/** The same, of a prompt's image `number` (Spec 2337 R6.4): a prompt may hold several. */
export function imageText(number: number): string {
  return `Image ${number}: shown only in the terminal.`;
}

/** R4.3's mark where Tower cut a value: the bytes it did not send. */
export function CutMark({ bytes }: { bytes: number }) {
  return <TerminalNote className="cv-cut" text={`Cut here: ${formatBytes(bytes)} more in the terminal.`} />;
}
