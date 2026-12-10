/**
 * The conversation view's setting (Spec 2136, R2.3, R13.5): one per Tower, held for its owner.
 *
 * Stored in `global.db`'s `owner_settings` under key `conversation-view`, value `on` or `off`; no
 * row means off. Never written to a workspace's `.codev/config.json` or to `~/.codev/config.json`.
 * Read and written through `GET` and `PUT api/conversation-view/setting`, served at Tower's root and
 * under every workspace's base with one value; a change is broadcast on `api/events` as
 * `conversation-view-setting`, so every open page of every workspace applies it at once.
 *
 * Tower's own view work (reading records, reading the screen mirror for the live card) runs only
 * while the setting is on, checked through `isConversationViewOn`.
 */

import { EventEmitter } from 'node:events';
import type http from 'node:http';
import type Database from 'better-sqlite3';
import type {
  ConversationViewSetting,
  ConversationViewSettingPayload,
  ConversationViewSettingValue,
} from '@cluesmith/codev-types';
import { getGlobalDb } from '../../db/index.js';
import { readBody, BodyTooLargeError, refuseOversizedBody } from '../../utils/server-utils.js';

/** The setting's key in `owner_settings`. */
export const CONVERSATION_VIEW_SETTING_KEY = 'conversation-view';

/** The SSE event type announcing a change. */
export const CONVERSATION_VIEW_SETTING_EVENT = 'conversation-view-setting';

/** Raised by `ConversationViewSettingStore` with the new value when the setting changes. */
export const CONVERSATION_VIEW_SETTING_CHANGED = 'changed';

/** The largest request body the setting's `PUT` reads. */
const MAX_SETTING_BODY_BYTES = 1024;

function isSettingValue(value: unknown): value is ConversationViewSettingValue {
  return value === 'on' || value === 'off';
}

/**
 * The setting, read from `owner_settings` once and kept in memory; a write updates both. Tower is
 * the only writer: a row changed by another process is not seen until Tower restarts. A row
 * holding anything but `on` or `off` is an error, never read as off, since something other than
 * Tower wrote it.
 */
export class ConversationViewSettingStore extends EventEmitter {
  private value: ConversationViewSettingValue | null = null;
  /** Whether a failed read has been logged by `isConversationViewOn` (once per store). */
  reportedUnreadable = false;

  constructor(private readonly db: () => Database.Database = getGlobalDb, private readonly now: () => number = Date.now) {
    super();
  }

  /** The current value. Throws when it cannot be read. */
  get(): ConversationViewSettingValue {
    if (this.value !== null) return this.value;
    const row = this.db()
      .prepare('SELECT value FROM owner_settings WHERE key = ?')
      .get(CONVERSATION_VIEW_SETTING_KEY) as { value: string } | undefined;
    if (row === undefined) {
      this.value = 'off';
    } else if (isSettingValue(row.value)) {
      this.value = row.value;
    } else {
      throw new Error(`owner_settings holds an unknown ${CONVERSATION_VIEW_SETTING_KEY} value`);
    }
    return this.value;
  }

  /**
   * Set the value. Returns true when it changed (the row was written, and `changed` raised), false
   * when it already held that value (nothing written). Throws when it cannot be read or written.
   */
  set(value: ConversationViewSettingValue): boolean {
    if (this.get() === value) return false;
    this.db()
      .prepare(`INSERT INTO owner_settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(CONVERSATION_VIEW_SETTING_KEY, value, this.now());
    this.value = value;
    this.emit(CONVERSATION_VIEW_SETTING_CHANGED, value);
    return true;
  }
}

/** Tower's one setting. */
export const conversationViewSetting = new ConversationViewSettingStore();

/**
 * Whether Tower does view work. A setting that cannot be read is treated as off, so nothing is
 * read from a record on an unknown setting; the failure is logged once.
 */
export function isConversationViewOn(
  log: (level: 'WARN', message: string) => void,
  setting: ConversationViewSettingStore = conversationViewSetting,
): boolean {
  try {
    return setting.get() === 'on';
  } catch (err) {
    if (!setting.reportedUnreadable) {
      setting.reportedUnreadable = true;
      log('WARN', `Conversation view setting could not be read; the view stays off: ${err instanceof Error ? err.message : String(err)}`);
    }
    return false;
  }
}

/** What the setting's route needs from Tower. */
export interface ConversationViewSettingRouteDeps {
  broadcastNotification: (notification: { type: string; title: string; body: string }) => void;
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  setting?: ConversationViewSettingStore;
}

function answer(res: http.ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** The setting's body, exactly `{ "conversationView": "on" | "off" }`, or null. */
export function parseSettingBody(value: unknown): ConversationViewSetting | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'conversationView') return null;
  const setting = (value as { conversationView: unknown }).conversationView;
  return isSettingValue(setting) ? { conversationView: setting } : null;
}

/** `GET` and `PUT api/conversation-view/setting`, at Tower's root or under a workspace's base. */
export async function handleConversationViewSetting(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: ConversationViewSettingRouteDeps,
): Promise<void> {
  const setting = deps.setting ?? conversationViewSetting;

  if (req.method === 'GET') {
    let value: ConversationViewSettingValue;
    try {
      value = setting.get();
    } catch (err) {
      deps.log('ERROR', `Conversation view setting could not be read: ${err instanceof Error ? err.message : String(err)}`);
      answer(res, 500, { error: 'SETTING_UNREADABLE' });
      return;
    }
    answer(res, 200, { conversationView: value } satisfies ConversationViewSetting);
    return;
  }

  if (req.method !== 'PUT') {
    answer(res, 405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, PUT' });
    return;
  }

  let raw: string;
  try {
    raw = await readBody(req, MAX_SETTING_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      // Refused so that the client receives the 413 while it is still sending (#2161).
      refuseOversizedBody(req, res, { error: 'BODY_TOO_LARGE' });
    } else {
      answer(res, 400, { error: 'UNREADABLE_BODY' });
    }
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    answer(res, 400, { error: 'INVALID_JSON' });
    return;
  }
  const body = parseSettingBody(parsed);
  if (body === null) {
    answer(res, 400, { error: 'INVALID_SETTING' });
    return;
  }

  let changed: boolean;
  try {
    changed = setting.set(body.conversationView);
  } catch (err) {
    deps.log('ERROR', `Conversation view setting could not be written: ${err instanceof Error ? err.message : String(err)}`);
    answer(res, 500, { error: 'SETTING_UNWRITABLE' });
    return;
  }
  if (changed) {
    const payload: ConversationViewSettingPayload = { conversationView: body.conversationView };
    deps.broadcastNotification({
      type: CONVERSATION_VIEW_SETTING_EVENT,
      title: 'Conversation view',
      body: JSON.stringify(payload),
    });
    deps.log('INFO', `Conversation view turned ${body.conversationView}`);
  }
  answer(res, 200, body);
}
