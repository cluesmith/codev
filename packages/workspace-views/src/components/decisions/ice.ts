/**
 * Spec 2496: putting open items on ice, in words and days: what a card and a row say of an item on ice, the
 * day a date field gives as the instant it comes back, and the batch's choices. Pure: no React.
 */
import type { DecisionItem, ItemOnIce } from '@cluesmith/codev-types';
import { architectOfItemId } from './itemId.js';
import { isWaiting } from './kinds.js';

/** How a day is said on ice: "Dec 22, 2026", in the viewer's zone. */
const ICE_DAY_FORMAT: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };

/** An instant's day, as said on ice. */
export function iceDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, ICE_DAY_FORMAT);
}

/** "on ice since Dec 20, 2026" and "until Dec 22, 2026" or "until you say". */
export function iceWhen(onIce: ItemOnIce): { since: string; until: string } {
  return {
    since: `on ice since ${iceDay(onIce.since)}`,
    until: onIce.until === null ? 'until you say' : `until ${iceDay(onIce.until)}`,
  };
}

/** A local day as a date field holds it: `YYYY-MM-DD`. */
export function localDay(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** The day after `now`'s, the earliest a date field offers. */
export function tomorrowOf(now: Date): string {
  return localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
}

/**
 * The instant an item put on ice until `day` (`YYYY-MM-DD`) comes back: 00:00 of that day in this browser's
 * zone. A day that is today or earlier, or not a day, is refused here, before any request.
 */
export function untilOfDay(day: string, now: Date): { ok: true; until: string } | { ok: false; message: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return { ok: false, message: 'Choose the day it comes back.' };
  const at = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (localDay(at) !== day) return { ok: false, message: 'Choose the day it comes back.' };
  if (day <= localDay(now)) return { ok: false, message: 'Choose a day after today.' };
  return { ok: true, until: at.toISOString() };
}

/** One of the batch's choices: which open items it takes. */
export interface IceManyChoice {
  key: string;
  /** "All open items (3)", "web's open items (2)". */
  label: string;
  ids: string[];
}

/**
 * The batch's choices for a workspace's items: all its open items (those that wait on the owner, not on ice),
 * and, where more than one architect has some, each architect's (the one its id names, else main), by name.
 * Empty when none is open.
 */
export function iceManyChoices(items: readonly Pick<DecisionItem, 'id' | 'currentRuling' | 'onIce'>[]): IceManyChoice[] {
  const open = [...new Set(items.filter(isWaiting).map(item => item.id).filter(id => id !== ''))];
  if (open.length === 0) return [];
  const byArchitect = new Map<string, string[]>();
  for (const id of open) {
    const architect = architectOfItemId(id) ?? 'main';
    byArchitect.set(architect, [...(byArchitect.get(architect) ?? []), id]);
  }
  const choices: IceManyChoice[] = [{ key: 'all', label: `All open items (${open.length})`, ids: open }];
  if (byArchitect.size > 1) {
    for (const [architect, ids] of [...byArchitect].sort(([a], [b]) => a.localeCompare(b))) {
      choices.push({ key: `architect:${architect}`, label: `${architect}'s open items (${ids.length})`, ids });
    }
  }
  return choices;
}

/** Whether a document's items can be put on ice: they carry `onIce` (an older Tower's do not). */
export function offersIce(items: readonly Pick<DecisionItem, 'onIce'>[]): boolean {
  return items.some(item => item.onIce !== undefined);
}

/** What the batch form holds: the choice, and until a day (`day`) or until the owner says. */
export interface IceManyValue {
  choice: string;
  dated: boolean;
  day: string;
}

export const ICE_MANY_START: IceManyValue = { choice: 'all', dated: false, day: '' };

/** The batch's request from what the form holds, or why it cannot go. */
export function iceManyRequest(
  choices: readonly IceManyChoice[],
  value: IceManyValue,
  now: Date,
): { ok: true; ids: string[]; until?: string } | { ok: false; message: string } {
  const choice = choices.find(entry => entry.key === value.choice);
  if (!choice) return { ok: false, message: 'Choose which items.' };
  if (!value.dated) return { ok: true, ids: choice.ids };
  const until = untilOfDay(value.day, now);
  return until.ok ? { ok: true, ids: choice.ids, until: until.until } : until;
}

