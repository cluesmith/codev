/**
 * Spec 2496: the lines an item's architect is sent when the owner puts it on ice and when it comes off,
 * one line per item, the lines for one architect in one message. Pure: who the architect is comes in.
 *
 *   ON ICE web-4: parked by the owner, not answered, until 2026-12-22 08:00 UTC
 *   OFF ICE web-4: brought back by the owner
 *
 * The owner's own act, framed as their words from the Attention tab by whoever saves it; it asks for
 * nothing, so it carries no reply command.
 */

import type { IceEvent } from '../../db/attention-ice.js';

/** An instant as the lines and Tower's recorded entries write it: `2026-12-22 08:00 UTC`. */
export function utcMinute(epochMs: number): string {
  const iso = new Date(epochMs).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

const OFF_WORDS = {
  owner: 'brought back by the owner',
  date: 'its date came',
  answered: 'answered by the owner',
} as const;

/** One event's line. */
export function iceLine(event: IceEvent): string {
  if (event.kind === 'on') {
    const until = event.until === null ? '' : `, until ${utcMinute(event.until)}`;
    return `ON ICE ${event.itemId}: parked by the owner, not answered${until}`;
  }
  return `OFF ICE ${event.itemId}: ${OFF_WORDS[event.endedBy]}`;
}

/** One message's text for each architect, in the events' order; events whose item has no architect are left out. */
export function iceMessages(events: readonly IceEvent[], architectOf: (itemId: string) => string | null): Map<string, string> {
  const lines = new Map<string, string[]>();
  for (const event of events) {
    const to = architectOf(event.itemId);
    if (to === null) continue;
    const of = lines.get(to);
    if (of) of.push(iceLine(event));
    else lines.set(to, [iceLine(event)]);
  }
  return new Map([...lines].map(([to, list]) => [to, list.join('\n')]));
}
