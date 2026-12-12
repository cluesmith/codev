/**
 * The box's notice (Spec 2136 R7.3, R8.8, R8.9; Spec 2141 details 1, 2 and 5; plan phases 5 and 6): one
 * line above the box's row saying why a line was not sent, what became of a key, or that Claude Code's
 * input box holds text after a Stop, with **Clear it** and **Open terminal** where they help. Above the
 * row, so the row keeps its place (D1).
 */

import type { BoxNotice } from './notices.js';

export interface InputNoticeProps {
  notice: BoxNotice;
  openTerminal(): void;
  /** Clear Claude Code's input box (R7.3): the person's explicit action. */
  clearIt(): void;
  /** A key from this notice is in flight: its buttons take no press. */
  pressing: boolean;
  dismiss(): void;
}

export function InputNotice({ notice, openTerminal, clearIt, pressing, dismiss }: InputNoticeProps) {
  return (
    <div className="cv-input-notice" role="status">
      <span className="cv-input-notice-text">{notice.text}</span>
      <span className="cv-input-notice-actions">
        {notice.clearIt === true && (
          <button type="button" className="cv-control" disabled={pressing} onClick={clearIt}>Clear it</button>
        )}
        {notice.openTerminal && (
          <button type="button" className="cv-control" onClick={openTerminal}>Open terminal</button>
        )}
        <button type="button" className="cv-control" aria-label="Dismiss" onClick={dismiss}>×</button>
      </span>
    </div>
  );
}
