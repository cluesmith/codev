/**
 * The box's two buttons, compact (Spec 2141 C3, C5, D1; the architect's request after step 5): an
 * up-arrow for **Send** and a square for **Stop**, each about 44 px on a phone, so the box takes the
 * rest of the row. Their accessible names and titles stay "Send" and "Stop".
 *
 * Stop is always drawn in its place, enabled while the agent works (D1), and while this page's own line
 * with images is sending, which it then cancels (Spec 2337 R5.1, R4.8). After a press it is **stopping**
 * (C3): busy, and taking no press, until the agent's state changes, the line is cancelled, or
 * `STOP_WATCH_MS` passes. Stopping is a state of the button itself (`aria-busy`, a hollow pulsing
 * square), never words needing width, so nothing in the row moves or resizes.
 */

import { useId } from 'react';

/**
 * Send. `why`: what keeps it from going while it is disabled (Spec 2337 R3.6: an image uploading or not
 * uploaded, too many images), as its accessible description.
 */
export function SendButton({ disabled, why = null, onSend }: { disabled: boolean; why?: string | null; onSend(): void }) {
  const describedBy = useId();
  const said = disabled && why !== null;
  return (
    <>
      <button
        type="button"
        className="cv-control cv-input-send"
        aria-label="Send"
        title={said ? why : 'Send'}
        aria-describedby={said ? describedBy : undefined}
        disabled={disabled}
        onClick={onSend}
      >
        <svg className="cv-input-icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">
          <path d="M8 13.5V2.5M3 7.5 8 2.5l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {said && <span id={describedBy} className="cv-sr-only">{why}</span>}
    </>
  );
}

export function StopButton({ enabled, stopping, onStop }: { enabled: boolean; stopping: boolean; onStop(): void }) {
  return (
    <button
      type="button"
      className="cv-control cv-input-stop"
      aria-label="Stop"
      title="Stop"
      aria-busy={stopping}
      data-stopping={stopping ? 'true' : undefined}
      disabled={!enabled || stopping}
      onClick={onStop}
    >
      <svg className="cv-input-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
      </svg>
    </button>
  );
}
