/**
 * The one message that tells the Machine Manager what changed on the Attention page (Spec 2296): a line
 * for each item with what happened to it, how many items wait on the person now, and the person's
 * notification rules, quoted. Pure, but for a Stuck item's start, which is written in this computer's time.
 *
 * Each line begins with a fixed word for its kind (Issue #2448, `wake.ts`): the kind that woke the receiver,
 * or `ALSO` for one riding along. The waking lines come first.
 *
 * Items' titles, agents' names and the rules are other people's words. Each is on its line here, behind a
 * number or a `> `, without control characters, so none can end the message or pass for part of it.
 */

import type { DbAttentionChange } from '../../db/types.js';
import { attentionItemCode } from '../../utils/attention-item-code.js';
import { oneLine } from '../../utils/one-line.js';
import type { FirstCounts } from './compare.js';
import { NOTIFICATION_RULES_FILE, type NotificationRules } from './rules.js';
import { stuckDetail } from './snapshot.js';
import { changedItemKey, RIDING_WORD, WAKING_WORDS, type WakingKind } from './wake.js';

/** The most items one message names. */
export const MAX_MESSAGE_ITEMS = 50;
/** The longest message, in bytes, under the inbox's own limit. The frame around it is counted in. */
export const MAX_MESSAGE_BYTES = 40 * 1024;
/** The longest line of an item, in bytes; its code and its workspace are never cut. */
export const MAX_LINE_BYTES = 600;
/** How many of an item's changes its line tells: the latest ones. */
export const MAX_LINE_CHANGES = 5;

/** Room for the inbox's frame around the message. */
const FRAME_BYTES = 256;
/** The longest item id a line shows, in characters. Nothing limits what an id in a Decisions file holds. */
const MAX_SHOWN_ID = 60;
/** How many workspaces whose file cannot be read are named beside the count. */
const MAX_UNREADABLE_NAMED = 3;

/**
 * An untold change, whether its item waits on the person now, whether it is a request tracked now (Spec 2299),
 * and the kind it wakes the receiver as, or null when it rides along (Issue #2448).
 */
export type UntoldChange = DbAttentionChange & { waits: boolean; tracked: boolean; wakes: WakingKind | null };

/** How many items and requests wait on the person now, over the running workspaces. */
export interface WaitingNow {
  count: number;
  /** The workspaces whose Decisions file could not be read, so their items are not in the count. */
  unreadable: string[];
}

export interface AttentionMessageInput {
  /** Every untold change, in the order Tower found them. At least one. */
  changes: readonly UntoldChange[];
  waiting: WaitingNow;
  rules: NotificationRules;
  /** A workspace's name, for reading; its path when it has none. */
  nameOf(workspacePath: string): string;
}

export interface AttentionMessage {
  body: string;
  /** The changes it tells: those of the items it names. */
  changeIds: number[];
  /** How many items it names, and how many are left for the next message. */
  items: number;
  left: number;
}

/** One item, request, Stuck item or workspace, with its untold changes in order. */
interface ChangedItem {
  latest: UntoldChange;
  changes: UntoldChange[];
}

/** The order waking lines come in, before every riding one. */
const WAKING_ORDER: readonly WakingKind[] = ['stuck', 'waiting', 'words', 'answered'];

/** The kind an item's line wakes the receiver as; null when all its changes ride. */
function lineWakes({ changes }: ChangedItem): WakingKind | null {
  return WAKING_ORDER.find((kind) => changes.some((change) => change.wakes === kind)) ?? null;
}

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** `text` in at most `max` bytes, ending in `…` when it was cut. The cut never splits a character. */
function cutToBytes(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  const ellipsis = '…';
  let kept = '';
  let size = bytes(ellipsis);
  if (size > max) return '';
  for (const character of text) {
    size += bytes(character);
    if (size > max) break;
    kept += character;
  }
  return `${kept.trimEnd()}${ellipsis}`;
}

function firstCounts(change: DbAttentionChange): FirstCounts {
  return JSON.parse(change.detail ?? '') as FirstCounts;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A Stuck item's start in this computer's time, `14:02`, with its day when that is not the day `at` is on. */
function sinceTime(since: number, at: number): string {
  const start = new Date(since);
  const found = new Date(at);
  const time = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
  const sameDay = start.getFullYear() === found.getFullYear() && start.getMonth() === found.getMonth() && start.getDate() === found.getDate();
  return sameDay ? time : `${start.getDate()} ${MONTHS[start.getMonth()]} ${time}`;
}

/** When an item on ice comes back by itself (Spec 2496), in this computer's time: `21 Dec 2026 09:00`. */
function iceUntilTime(until: string): string {
  const at = new Date(until);
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  return `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()} ${time}`;
}

/** What one change was, in a few words. */
function happened(change: UntoldChange): string {
  const { what, detail } = change;
  switch (what) {
    case 'asked':
      return 'the person asked a question';
    case 'answered':
      return detail === null ? 'answered' : `answered by ${detail}`;
    case 'ruled':
      return detail === null ? 'ruled' : `ruled \`${detail.replace(/`/g, "'")}\``;
    case 'worded':
      return detail === null ? "ruled in the person's own words" : `ruled in the person's own words, beginning \`${detail.replace(/`/g, "'")}\``;
    case 'replied':
      return 'the person replied';
    case 'tracked':
      return 'the person tracked it';
    case 'iced':
      return detail === null ? 'the person put it on ice until they say' : `the person put it on ice until ${iceUntilTime(detail)}`;
    case 'thawed':
      return 'back from ice';
    case 'ended':
      return detail === 'tracked' ? 'ended, no longer tracked' : 'ended';
    case 'appeared':
      return `appeared: ${stuckDetail(detail).why ?? 'no reason given'}`;
    case 'cause':
      return `stuck now for another reason: ${stuckDetail(detail).why ?? 'no reason given'}`;
    case 'cleared':
      return 'cleared';
    case 'unreadable':
      return `its Decisions file cannot be read: ${detail ?? 'no reason given'}`;
    case 'readable':
      return 'its Decisions file can be read again';
    case 'first': {
      const { open, waiting } = firstCounts(change);
      return `looked at for the first time: ${open} open, ${waiting} ${waiting === 1 ? 'waits' : 'wait'} on the person`;
    }
    case 'filed':
    case 'edited':
    case 'closed':
    case 'sent':
      return what;
  }
}

/** The items changed, in the order the message names them. */
function inOrder(changes: readonly UntoldChange[]): ChangedItem[] {
  const items = new Map<string, ChangedItem>();
  for (const change of changes) {
    const key = changedItemKey(change);
    const item = items.get(key);
    if (item === undefined) items.set(key, { latest: change, changes: [change] });
    else {
      item.changes.push(change);
      item.latest = change;
    }
  }
  // What wakes the receiver, by kind; then, riding, Stuck items, what waits on the person, and the rest. In a
  // group, the longest unchanged first.
  const group = (item: ChangedItem): number => {
    const wakes = lineWakes(item);
    if (wakes !== null) return WAKING_ORDER.indexOf(wakes);
    const { latest, changes: own } = item;
    if (latest.kind === 'stuck') return WAKING_ORDER.length;
    return WAKING_ORDER.length + (latest.waits || own.some((change) => change.what === 'first' && firstCounts(change).waiting > 0) ? 1 : 2);
  };
  return [...items.values()].sort((a, b) => group(a) - group(b) || a.latest.id - b.latest.id);
}

/** What kind of thing it is, and the id its workspace knows it by. */
function described(change: UntoldChange): string {
  // Every line about a request the person tracks says so, and no other line does.
  if (change.kind === 'request') return change.tracked ? 'request · tracked' : 'request';
  if (change.kind !== 'item') return change.kind;
  const id = oneLine(change.item_id, MAX_SHOWN_ID);
  // An unknown kind is a fault in the file, which the page shows; here the item is simply an item.
  return `${change.item_kind === null || change.item_kind === 'unknown' ? 'item' : change.item_kind} ${id}`;
}

function itemLine(n: number, item: ChangedItem, workspace: string): string {
  const { latest, changes } = item;
  const told = changes.slice(-MAX_LINE_CHANGES).map(happened);
  const before = changes.length - told.length;
  const history = [...(before === 0 ? [] : [plural(before, 'earlier change')]), ...told].join(', then ');
  const wakes = lineWakes(item);
  const word = wakes === null ? RIDING_WORD : WAKING_WORDS[wakes];
  // The workspace's own line is about its whole list, so there is no item to name by a code.
  if (latest.kind === 'workspace') {
    const head = `${n}. ${word} ${workspace}`;
    return head + cutToBytes(` · ${history}`, MAX_LINE_BYTES - bytes(head));
  }
  const head = `${n}. ${word} [${attentionItemCode(latest.workspace_path, latest.item_id)}] ${workspace}`;
  // A Stuck item (Spec 2294) is named by its terminal, and what happened says why.
  if (latest.kind === 'stuck') {
    const since = sinceTime(stuckDetail(latest.detail).since, latest.at);
    return head + cutToBytes(` · stuck since ${since} · ${latest.title} · ${history}`, MAX_LINE_BYTES - bytes(head));
  }
  const rest = ` · ${described(latest)} · ${history}${latest.waits ? ', waits on the person' : ''}: "${latest.title}"`;
  return head + cutToBytes(rest, MAX_LINE_BYTES - bytes(head));
}

function waitingLine({ count, unreadable }: WaitingNow, nameOf: (workspacePath: string) => string): string {
  if (unreadable.length === 0) return `Waiting on the person now: ${count}.`;
  const named = unreadable.slice(0, MAX_UNREADABLE_NAMED).map(nameOf);
  const more = unreadable.length - named.length;
  const names = [...named, ...(more === 0 ? [] : [`${more} more`])].join(', ');
  return `Waiting on the person now: ${count}, without ${names}: ${unreadable.length === 1 ? 'its Decisions file' : 'their Decisions files'} cannot be read.`;
}

const NOTIFY_COMMAND = 'afx notify --item <its code in brackets> "<one line for the person>"';

/** The sentence on the tracked requests (Spec 2299), by the numbers of their lines; none when none is named. */
function trackedSentence(lines: readonly number[]): string[] {
  if (lines.length === 0) return [];
  const which = lines.length === 1 ? `Line ${lines[0]} is` : `Lines ${lines.slice(0, -1).join(', ')} and ${lines.at(-1)} are`;
  const it = lines.length === 1 ? 'it' : 'them';
  return [`${which} tracked: the person asked to be told what happens next on ${it}. That needs no rule; use judgment.`];
}

/** The person's rules, and what to do with the changes above. `tracked`: the lines about a request tracked now. */
function rulesPart(rules: NotificationRules, withoutCode: boolean, tracked: readonly number[]): string {
  const onTracked = trackedSentence(tracked);
  const run = onTracked.length === 0 ? [] : [`To notify the person, run: ${NOTIFY_COMMAND}`];
  if (rules.state === 'none') {
    if (onTracked.length === 0) return 'The person has given no notification rule, so none of this calls for a notification.';
    return ['The person has given no notification rule, so only the tracked requests here can call for one.', ...onTracked, ...run].join('\n');
  }
  if (rules.state === 'unreadable') {
    return [`The person's rules could not be read: ${rules.reason}. Tell the person; do not assume there are none.`, ...onTracked, ...run].join('\n');
  }
  const source = rules.cut ? `the first 4 KB of ${NOTIFICATION_RULES_FILE}; read the rest there` : NOTIFICATION_RULES_FILE;
  return [
    `The person's notification rules (${source}):`,
    ...rules.text.split('\n').map((line) => `> ${line}`.trimEnd()),
    '',
    `If a change above matches a rule, run: ${NOTIFY_COMMAND}`,
    ...onTracked,
    ...(withoutCode ? ['A line with no code is about a whole workspace: leave out --item, and name the workspace.'] : []),
    'Otherwise send none.',
  ].join('\n');
}

/**
 * The message for `changes`: as many items as fit, at least one, and what is left over said. The items it
 * does not name are told in the next message.
 */
export function attentionMessage({ changes, waiting, rules, nameOf }: AttentionMessageInput): AttentionMessage {
  const name = (workspacePath: string): string => oneLine(nameOf(workspacePath), Infinity);
  const items = inOrder(changes);
  // The heading counts changes, not items: one item's line may tell several.
  const heading = (n: number): string => `ATTENTION: ${plural(n, 'change')} on the Attention page`;
  const changesIn = (named: readonly ChangedItem[]): number => named.reduce((n, item) => n + item.changes.length, 0);
  const leftLine = (n: number): string =>
    `And ${n} more ${n === 1 ? 'item' : 'items'} changed, named in the next message.`;
  const withoutCode = items.some((item) => item.latest.kind === 'workspace');
  const trackedOf = (named: readonly ChangedItem[]): number[] =>
    named.flatMap((item, i) => (item.latest.kind === 'request' && item.latest.tracked ? [i + 1] : []));
  const ending = (named: readonly ChangedItem[]): string =>
    [waitingLine(waiting, name), rulesPart(rules, withoutCode, trackedOf(named))].join('\n\n');

  // Everything but the items' lines, at its longest, so adding a line never pushes it past the limit. The
  // ending names the tracked lines among those that fit, which are among these.
  const around = bytes([heading(changes.length), '', '', leftLine(items.length), '', ending(items.slice(0, MAX_MESSAGE_ITEMS))].join('\n'));
  let room = MAX_MESSAGE_BYTES - FRAME_BYTES - around;
  const lines: string[] = [];
  for (const item of items.slice(0, MAX_MESSAGE_ITEMS)) {
    const line = itemLine(lines.length + 1, item, name(item.latest.workspace_path));
    room -= bytes(line) + 1;
    if (room < 0 && lines.length > 0) break;
    lines.push(line);
  }
  const left = items.length - lines.length;
  return {
    body: [heading(changesIn(items.slice(0, lines.length))), '', ...lines, ...(left === 0 ? [] : [leftLine(left)]), '', ending(items.slice(0, lines.length))].join('\n'),
    changeIds: items.slice(0, lines.length).flatMap((item) => item.changes.map((change) => change.id)),
    items: lines.length,
    left,
  };
}
