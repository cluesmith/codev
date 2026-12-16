/**
 * The person's notification rules (Spec 2296): `notification-rules.md` in the Machine Manager's own
 * directory, which the Machine Manager writes in the person's words. Tower quotes the file in each message of
 * changes and does not interpret it, so a file that cannot be read is never taken for one with no rules.
 */

import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { normalizeRemoteBody } from '../../peer/contract.js';
import { oneLine } from '../../utils/one-line.js';

export const NOTIFICATION_RULES_FILE = 'notification-rules.md';
/** How much of the file a message quotes, in bytes. */
export const MAX_QUOTED_RULES_BYTES = 4 * 1024;
/** The longest reason given for a file that cannot be read, in characters. */
const MAX_REASON = 300;

/** What the file holds. */
export type NotificationRules =
  /** `cut`: it holds more than {@link MAX_QUOTED_RULES_BYTES}, and `text` is its beginning. */
  | { state: 'text'; text: string; cut: boolean }
  /** There is no file, or nothing in it. */
  | { state: 'none' }
  | { state: 'unreadable'; reason: string };

/** The rules in `home`, the Machine Manager's directory. Never throws: a failure is an answer of its own. */
export async function readNotificationRules(home: string): Promise<NotificationRules> {
  try {
    return await readRules(path.join(home, NOTIFICATION_RULES_FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'none' };
    return { state: 'unreadable', reason: oneLine(err instanceof Error ? err.message : String(err), MAX_REASON) };
  }
}

async function readRules(file: string): Promise<NotificationRules> {
  // Looked at before it is opened: opening a pipe would wait for a writer that may never come.
  if (!(await fsp.stat(file)).isFile()) return { state: 'unreadable', reason: 'it is not a file' };
  const handle = await fsp.open(file, 'r');
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(MAX_QUOTED_RULES_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    bytes = buffer.subarray(0, length);
  } finally {
    await handle.close();
  }

  const cut = bytes.length > MAX_QUOTED_RULES_BYTES;
  let decoded: string;
  try {
    // A character that the cut falls inside is left out, not an error.
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, MAX_QUOTED_RULES_BYTES), { stream: cut });
  } catch {
    return { state: 'unreadable', reason: 'it is not UTF-8 text' };
  }
  const text = normalizeRemoteBody(decoded).trim();
  if (text !== '') return { state: 'text', text, cut };
  return cut ? { state: 'unreadable', reason: 'its first 4 KB hold no text' } : { state: 'none' };
}
