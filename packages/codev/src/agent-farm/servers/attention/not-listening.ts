/**
 * Tower's one notification of its own (Spec 2296): that the Machine Manager is not listening, so nothing
 * applies the person's rules. Without it they would take the silence for "nothing happened".
 *
 * - It is sent once a change has waited untold for {@link NOT_LISTENING_MS} and there is a rule, or the rules
 *   cannot be read, or the change is to a request the person tracks (Spec 2299), which needs no rule. With no
 *   rule and no tracked request the person expects nothing. A change counts only once a message is due for it
 *   (`tell.ts`): one that rides along waits untold by design (Issue #2448).
 * - It is sent once, until a message is delivered to the Machine Manager, which ends it (`tell.ts`). Both are
 *   in the database, so a restart of Tower does not send it again.
 * - Refused by the limit, it is sent when the limit allows the next.
 * - After a start, a sleep, or a time when the Machine Manager was turned off, an old change proves nothing
 *   yet: the message that tells it is still on its way. So Tower must first have looked for
 *   {@link WATCHED_MS} without a break.
 *
 * What it reads and does is handed in, as is the clock.
 */

import { passed } from '../../utils/passed.js';
import type { NotificationRules } from './rules.js';

/** How long a change waits untold before the person is told that nobody is listening. */
export const NOT_LISTENING_MS = 15 * 60 * 1000;
/** How long Tower must have looked without a break. */
export const WATCHED_MS = 2 * 60 * 1000;
/** A look this long after the one before is a break: Tower, or its computer, was not running, or it was off. */
export const WATCH_BREAK_MS = 60 * 1000;
/** How soon the rules are read again when there were none. */
export const RULES_AGAIN_MS = 60 * 1000;

export const NOT_LISTENING_TEXT =
  'The Machine Manager is not listening, so you are not being notified of changes. Open this page to see why.';

/** When the changes not yet told were found. */
export interface UntoldTimes {
  /** When the first was found; null when the Machine Manager was told of all. */
  since: number | null;
  /** When the first to a request tracked now was found, or null: read only when there is no rule. */
  trackedSince(): number | null;
}

export interface NotListeningDeps {
  /** Epoch ms. */
  now(): number;
  /** The person's rules as they are now. */
  rules(): Promise<NotificationRules>;
  /** Whether the last one still stands: no message has been delivered since. */
  stands(): boolean;
  /** Send it. A refusal says when the next may be sent, in epoch ms. */
  send(text: string): Promise<{ ok: true } | { ok: false; message: string; retryAt?: number }>;
  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void;
}

export class NotListening {
  /** Since when Tower has looked without a break, and when it last did. */
  private watch: { since: number; last: number } | null = null;
  /** Nothing is read or sent before this. */
  private notBefore = 0;

  constructor(private readonly deps: NotListeningDeps) {}

  /** One look, at the end of each comparison. */
  async look(untold: UntoldTimes): Promise<void> {
    const now = this.deps.now();
    if (this.watch === null || now < this.watch.last || now - this.watch.last > WATCH_BREAK_MS) {
      this.watch = { since: now, last: now };
      this.notBefore = 0;
    }
    this.watch.last = now;

    if (untold.since === null || !passed(untold.since, NOT_LISTENING_MS, now)) return;
    if (now - this.watch.since < WATCHED_MS || now < this.notBefore || this.deps.stands()) return;
    if ((await this.deps.rules()).state === 'none') {
      const tracked = untold.trackedSince();
      if (tracked === null || !passed(tracked, NOT_LISTENING_MS, now)) {
        this.notBefore = now + RULES_AGAIN_MS;
        return;
      }
    }
    const sent = await this.deps.send(NOT_LISTENING_TEXT);
    if (sent.ok) return;
    if (sent.retryAt === undefined) throw new Error(`the notification that the Machine Manager is not listening was refused: ${sent.message}`);
    this.notBefore = sent.retryAt;
    this.deps.log('WARN', `[attention] the Machine Manager is not listening, and the limit on notifications does not allow saying so before ${new Date(sent.retryAt).toISOString()}`);
  }
}
