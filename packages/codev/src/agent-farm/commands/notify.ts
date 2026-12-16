/**
 * `afx notify [<text>] [--item <code>] [--file <path>]` and `afx notify --status` (Spec 2296): a notification
 * to the person, and what became of the last ones. Nothing here names a channel: where a notification shows
 * is in Tower's answer.
 *
 * - The Machine Manager runs it, and the person from a plain shell. An architect's or a builder's terminal is
 *   refused, so that one place decides what may interrupt the person. That is read from the terminal, as
 *   `afx whoami` does. An identity that cannot be settled is an error, never the person.
 * - Tower puts the text on one line, holds it to its length and the limit, and finds the item by its code.
 *   The words are sent as they were given, and Tower's refusal is printed as it came.
 * - Exit 0 once Tower has recorded it, shown or waiting; 1 for a refusal, with its reason.
 */

import { readFileSync } from 'node:fs';
import {
  MAX_NOTIFICATION_TEXT,
  NOTIFICATION_LIMITS,
  type NotificationShownOn,
  type NotificationsResponse,
  type NotifyRequest,
  type NotifyResponse,
  type RecentNotification,
} from '@cluesmith/codev-types';
import type { NotificationsFailure } from '@cluesmith/codev-sdk/tower-client';
import { getTowerClient } from '../lib/tower-client.js';
import { printJson, printJsonError } from '../utils/json-output.js';
import { logger } from '../utils/logger.js';
import { towerFailureError } from '../utils/older-tower.js';
import { ago } from './machine-render.js';
import { resolveIdentity, WhoamiError } from './whoami.js';

export interface NotifyOptions {
  text?: string;
  /** An Attention item's code, as the messages to the Machine Manager and `afx machine attention` print it. */
  item?: string;
  /** A file that holds the text. */
  file?: string;
  status?: boolean;
  json?: boolean;
}

/** The longest text sent to Tower, in bytes: far more than one of {@link MAX_NOTIFICATION_TEXT} characters takes. */
const MAX_TEXT_BYTES = 16 * 1024;

const NOT_YOURS =
  "Notifications are the Machine Manager's. Put what the person must see on the Attention page; the Machine Manager is told of it.";
const TURN_ON = 'To turn them on: the Attention tab of the Tower page, "Turn on notifications in this browser".';
const SENDER_WORDS = { manager: 'the Machine Manager', person: 'the person', tower: 'Tower' } as const;

/** Tower refused it, with the code and time it gave. */
class NotifyRefused extends Error {
  constructor(failure: NotificationsFailure) {
    super(failure.error);
    this.details = {
      ...(failure.code === undefined ? {} : { code: failure.code }),
      ...(failure.retryAt === undefined ? {} : { retryAt: failure.retryAt }),
    };
  }
  readonly details: Record<string, unknown>;
}

/** `afx notify`. Sets the exit code, and never throws. */
export async function notify(options: NotifyOptions): Promise<void> {
  try {
    const from = sender();
    if (options.status) await printStatus(options);
    else await send(from, options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) printJsonError(message, err instanceof NotifyRefused ? err.details : {});
    else logger.error(message);
    process.exitCode = 1;
  }
}

/** Who runs this: the Machine Manager, or the person, whose shell has no agent's identity. Throws for anyone else. */
function sender(): NotifyRequest['from'] {
  let type: ReturnType<typeof resolveIdentity>['type'];
  try {
    type = resolveIdentity().type;
  } catch (err) {
    if (err instanceof WhoamiError && err.kind === 'none') return 'person';
    throw err;
  }
  if (type !== 'machine-manager') throw new Error(NOT_YOURS);
  return 'manager';
}

/** The text given, in either way; undefined with none. */
function givenText({ text, file }: NotifyOptions): string | undefined {
  if (text !== undefined && file !== undefined) throw new Error('Give the text on the command line or with --file, not both.');
  const given = file === undefined ? text : readText(file);
  if (given !== undefined && Buffer.byteLength(given, 'utf8') > MAX_TEXT_BYTES) {
    throw new Error(`The text is over ${MAX_TEXT_BYTES / 1024} KB; a notification takes at most ${MAX_NOTIFICATION_TEXT} characters.`);
  }
  return given;
}

function readText(file: string): string {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (err) {
    throw new Error(`The file could not be read: ${(err as Error).message}`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`The file is not UTF-8 text: ${file}`);
  }
}

/** What to say of a call to Tower that failed. */
function failed(failure: NotificationsFailure): Error {
  return failure.code === undefined ? towerFailureError(failure, 'has no /api/notifications') : new NotifyRefused(failure);
}

async function send(from: NotifyRequest['from'], options: NotifyOptions): Promise<void> {
  const text = givenText(options);
  const answer = await getTowerClient().notifyPerson({
    ...(text === undefined ? {} : { text }),
    ...(options.item === undefined ? {} : { item: options.item }),
    from,
  });
  if (!answer.ok) {
    // Asked and not answered, it may have been recorded all the same.
    if (answer.unanswered && !answer.notRunning) {
      throw new Error(`Tower did not answer (${answer.error}), so the notification may or may not have been sent. \`afx notify --status\` lists it if it was.`);
    }
    throw failed(answer);
  }
  if (options.json) printJson(answer.result);
  else console.log(sentLine(answer.result));
}

function browserWords({ name, channel }: NotificationShownOn): string {
  return channel === 'page' ? `${name} (in the page only)` : name;
}

/** What became of one just sent. */
function sentLine({ state, shown, targets }: NotifyResponse): string {
  if (state === 'shown') return `Shown on: ${shown.map(browserWords).join(', ')}.`;
  if (targets > 0) return 'Waiting: no open Tower page has shown it. It shows when one opens, for up to 24 hours.';
  return `Waiting, and no browser has notifications on. It shows inside the Tower page when that is opened. ${TURN_ON}`;
}

async function printStatus(options: NotifyOptions): Promise<void> {
  if (options.text !== undefined || options.item !== undefined || options.file !== undefined) {
    throw new Error('--status sends nothing: give it without a text, --item or --file.');
  }
  const answer = await getTowerClient().getNotifications();
  if (!answer.ok) throw failed(answer);
  if (options.json) printJson(answer.notifications);
  else for (const line of statusLines(answer.notifications)) console.log(line);
}

function statusLines({ targets, recent, remaining }: NotificationsResponse): string[] {
  const { tenMinutes, day } = NOTIFICATION_LIMITS;
  return [
    ...(targets.length === 0
      ? [`No browser has notifications on. ${TURN_ON}`]
      : ['Browsers with notifications on:', ...targets.map((target) => `  ${browserWords(target)}: turned on ${ago(target.addedAt)}, last seen ${ago(target.lastSeenAt)}`)]),
    '',
    `More may be sent now: ${Math.min(remaining.tenMinutes, remaining.day)}. The limit is ${tenMinutes} in any 10 minutes and ${day} in any 24 hours.`,
    '',
    ...(recent.length === 0 ? ['No notification was sent in the last 30 days.'] : ['The last notifications, newest first:', ...recent.flatMap(recentLines)]),
  ];
}

function recentLines(notification: RecentNotification): string[] {
  return [
    `  ${ago(notification.at)}, from ${SENDER_WORDS[notification.from]}: ${notification.title}`,
    `    ${notification.text}`,
    `    ${outcome(notification)}`,
  ];
}

/** What became of a notification: whether it still waits, and what each browser said of it. */
function outcome({ state, shows }: RecentNotification): string {
  const told = shows.map((show): string => {
    const browser = browserWords(show);
    switch (show.state) {
      case 'taken':
        return `given to ${browser} ${ago(show.at)}, which has not said whether it showed it`;
      case 'failed':
        return `${browser} could not show it: ${show.reason ?? 'no reason given'}`;
      case 'shown':
      case 'pressed':
      case 'closed':
        return `${show.state} on ${browser} ${ago(show.at)}`;
    }
  });
  if (state === 'waiting') told.unshift('waiting for a Tower page to show it');
  if (state === 'not-shown') told.unshift('not shown, and no longer waiting');
  return told.join('; ');
}
