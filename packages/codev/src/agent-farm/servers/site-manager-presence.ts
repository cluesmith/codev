/**
 * What the mail path knows of the Site Manager (Spec 2041): its live terminal and its state.
 *
 * The mail path (the resolvers in `tower-messages.ts`, the delivery wiring in
 * `mailbox-wiring.ts`) needs both, and `site-manager.ts` imports the delivery wiring for its
 * readiness reads, so the mail path cannot import it back without a cycle. The Site Manager's
 * module registers itself here when Tower starts it and clears itself at shutdown; until then
 * there is no Site Manager on this Tower as far as mail is concerned, which is what a Tower
 * without one (and a unit test that never starts it) should see.
 */

import type { SiteManagerState } from '@cluesmith/codev-types';

/** How the Site Manager's module answers the mail path. */
export interface SiteManagerPresence {
  /** Its terminal while it is live, else null. */
  terminalId(): string | null;
  /** Its lifecycle state, as `/api/site-manager` reports it. */
  state(): SiteManagerState;
}

let presence: SiteManagerPresence | null = null;

/** Called by the Site Manager's module: itself at start, null at shutdown. */
export function setSiteManagerPresence(next: SiteManagerPresence | null): void {
  presence = next;
}

/** The Site Manager as the mail path sees it, or null when this Tower runs none. */
export function siteManagerPresence(): SiteManagerPresence | null {
  return presence;
}

/**
 * What a sender is told beside a held message to the Site Manager, and what the held-mail
 * notice to its senders says, while it cannot take mail (Spec 2041, R1): it is not ready
 * (waiting on a prompt in its terminal, often a folder-trust or sign-in prompt), starting,
 * stopped or failed. Null when it is running, whatever the hold: then the hold's own reason
 * says why. The hold's reason itself is unchanged (`busy` or `no-live-pty`); this is words for
 * a person, beside it. While it is not ready at a first-run screen the render gate named (Spec
 * 2104 F1), its state's reason is that screen's words (`notReadyReason`), so the note names it.
 */
export function siteManagerHoldNote(state: SiteManagerState): string | null {
  const why = state.reason === null ? '' : `: ${state.reason}`;
  switch (state.state) {
    case 'not-ready':
      return `The Site Manager is not ready${why}. Messages to it are delivered once it reaches its ready prompt.`;
    case 'not-signed-in':
      // Spec 2104 S1: its reason names the sign-in command.
      return `The Site Manager has not started${why}. Messages to it are delivered once it has started and reached its ready prompt.`;
    case 'starting':
      return 'The Site Manager is starting. Messages to it are delivered once it reaches its ready prompt.';
    case 'stopped':
      return `The Site Manager is stopped${why}. Messages to it are delivered once it is started: afx manager start.`;
    case 'failed':
      return `The Site Manager failed${why}. Messages to it are delivered once it is started again: afx manager start.`;
    case 'off':
      // Mail to a Site Manager that is off is refused, never held; nothing to add to a hold.
      return null;
    case 'running':
      return null;
  }
}
