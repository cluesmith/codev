/**
 * The banner a tab shows when the view handed it to its terminal because Tower could not read its
 * session (Spec 2136, R10.6, R11.2): why, and "Try the conversation view again". It lies over the top
 * of the terminal rather than above it, so the terminal keeps its size (R2.6), and can be dismissed.
 * It is part of the dashboard's main chunk (the tab draws it with the view unloaded), so its look is
 * in `components/terminal.css`, not the view's stylesheet.
 */

import { CONVERSATION_RECORD_UNREADABLE } from '@cluesmith/codev-types';

export interface Misfit {
  reason: string;
  version: string;
}

/**
 * R11.2's sentence, naming the tab's program (Spec 2410, R7.8, R9.2); a record that could not be read at
 * all is said as that, not as a format.
 */
export function misfitText(misfit: Misfit | null, program = 'Claude Code'): string {
  if (misfit !== null && misfit.reason === CONVERSATION_RECORD_UNREADABLE) {
    return "The conversation view can't read this session's record. Showing the terminal.";
  }
  const version = misfit === null || misfit.version === '' || misfit.version === 'unknown' ? '' : ` ${misfit.version}`;
  return `The conversation view can't read this session: ${program}${version} writes something it doesn't recognise. Showing the terminal.`;
}

export function MisfitBanner({ misfit, program, onTryAgain, onDismiss }: {
  misfit: Misfit | null;
  /** The tab's program, as the types package's table names it. */
  program: string;
  onTryAgain(): void;
  onDismiss(): void;
}) {
  return (
    <div className="agent-pane-banner" role="alert">
      <p>{misfitText(misfit, program)}</p>
      <div className="agent-pane-banner-actions">
        <button type="button" className="conversation-control-action" onClick={onTryAgain}>Try the conversation view again</button>
        <button type="button" className="conversation-control-action" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}
