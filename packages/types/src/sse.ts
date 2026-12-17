/**
 * SSE event types emitted by Tower at /api/events.
 */

export type SSEEventType =
  | 'overview-changed'
  | 'notification'
  | 'builder-spawned'
  | 'mailbox-escalation'
  | 'conversation-view-setting'
  | 'machine-manager-not-ready'
  | 'notification-waiting'
  | 'connected'
  | 'heartbeat';

export interface SSENotification {
  type: string;
  title: string;
  body: string;
  workspace?: string;
}

/**
 * Payload carried in the `body` field of a `builder-spawned` notification.
 * JSON-stringified on the wire; parse before use.
 */
export interface BuilderSpawnedPayload {
  terminalId: string;
  roleId: string;
  workspacePath: string;
}

/**
 * Payload carried in the `body` field of a `conversation-view-setting` notification (Spec 2136,
 * R13.5). JSON-stringified on the wire; parse before use. Broadcast to every open page of every
 * workspace when the owner turns the conversation view on or off, so it applies at once everywhere.
 */
export interface ConversationViewSettingPayload {
  conversationView: 'on' | 'off';
}

/**
 * Payload carried in the `body` field of a `mailbox-escalation` notification
 * (Spec 1313, Phase 7). JSON-stringified on the wire; parse before use. Emitted when
 * a held message crosses the escalation age — a VISIBILITY signal only (it moves the
 * dashboard/VSCode indicator into its attention state); it never triggers delivery.
 * Carries no message body (ids + metadata only, per the spec's redaction rule).
 */
export interface MailboxEscalationPayload {
  workspacePath: string;
  toAgent: string;
  mailboxId: string;
  /** How long the row had been held when it escalated, in ms. */
  ageMs: number;
  /** Why it is held: 'busy' | 'no-profile' | 'no-live-pty' (null if unset). */
  reason: string | null;
  /**
   * The render gate's detail behind a `busy` reason (Issue #1482):
   * `'user-text'` (a draft/menu occupies the composer — a human is at the line, and the hold
   * clears when they finish) | `'tower-frame'` (Issue #2427 — the line starts with a message
   * Tower delivered to that agent, unsubmitted; it does NOT clear by itself, and a person
   * submits or clears it) | `'recent-input'` (Issue #1473 — the composer is EMPTY but was
   * touched within the input-settle window; also self-clearing) | `'composer-redraw'` (Issue
   * #1664 — the composer is EMPTY but its rendered region moved within the settle window; also
   * self-clearing) | `'no-region-end'` |
   * `'no-composer-marker'` (the classifier could not verify the composer at all — a drifted
   * profile, a torn frame, or Tower's dimensions diverging from the real PTY; this hold does
   * NOT clear on its own). Spec 2104 (F1): `'first-run:folder-trust'` | `'first-run:onboarding'` |
   * `'first-run:bypass-permissions-warning'` | `'sign-in'` — a harness first-run screen the gate
   * positively identified; it clears once a person answers it (worded by the sdk's
   * `firstRunWords`).
   * `null` for a non-gate hold.
   *
   * `recent-input` and `composer-redraw` DO reach this payload: escalation is age-based, so a
   * row held long enough escalates whatever the detail says, and a consumer switching on the
   * older three-value vocabulary would meet a fourth and a fifth.
   *
   * REQUIRED, matching `HeldMessage.detail` and this payload's own `reason` (maintainer
   * review, PR #1604). Optionality here would have governed the PRODUCER's obligation, not a
   * consumer's tolerance — a client that ignores the field reads `undefined` either way, and
   * the wire is unchanged. There is exactly one producer (`broadcastEscalation`), it always
   * sets the field, and requiring it means a future producer has to decide rather than
   * silently omit the diagnostic.
   */
  detail: string | null;
}
