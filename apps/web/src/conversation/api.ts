/**
 * The conversation view's requests (Spec 2136, R12.1, R13): the setting's `GET` and `PUT`, the
 * conversation stream's URL, a page back, and a command's explanation (Spec 2289). Every
 * URL is relative to the page's base (`apiUrl`), so the view works under Codev Cloud's path prefix;
 * every request carries Tower's key. A conversation shown on a page that is not its workspace's own is
 * read from that workspace's `base` (Spec 2294).
 *
 * A response that is not what the wire contract says is an error, never read as a value.
 */

import {
  CONVERSATION_WINDOW_ITEMS,
  EXPLAIN_TIMEOUT_MS,
  type ConversationEntriesPage,
  type ConversationExplainReply,
  type ConversationExplainRequest,
  type ConversationViewSettingValue,
} from '@cluesmith/codev-types';
import { apiUrl, getAuthHeaders } from '../lib/api.js';
import { NO_ANSWER, refusalLine } from './explain/words.js';

/** The SSE event type Tower broadcasts on `api/events` when the setting changes (R13.5). */
export const SETTING_EVENT = 'conversation-view-setting';

function isSettingValue(value: unknown): value is ConversationViewSettingValue {
  return value === 'on' || value === 'off';
}

/** `{ "conversationView": "on" | "off" }`, or null for anything else. */
function settingOf(body: unknown): ConversationViewSettingValue | null {
  if (typeof body !== 'object' || body === null) return null;
  const value = (body as { conversationView?: unknown }).conversationView;
  return isSettingValue(value) ? value : null;
}

async function settingFrom(response: Response, what: string): Promise<ConversationViewSettingValue> {
  if (!response.ok) throw new Error(`${what}: Tower answered ${response.status}`);
  const value = settingOf(await response.json());
  if (value === null) throw new Error(`${what}: Tower's answer is not a setting`);
  return value;
}

/** The setting, read from Tower. Throws when it cannot be read. */
export async function fetchConversationSetting(): Promise<ConversationViewSettingValue> {
  const response = await fetch(apiUrl('api/conversation-view/setting'), { headers: getAuthHeaders() });
  return settingFrom(response, 'Reading the conversation view setting');
}

/** Turn the view on or off for every agent and every device; the value Tower holds after. Throws on failure. */
export async function putConversationSetting(value: ConversationViewSettingValue): Promise<ConversationViewSettingValue> {
  const response = await fetch(apiUrl('api/conversation-view/setting'), {
    method: 'PUT',
    headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationView: value }),
  });
  return settingFrom(response, `Turning the conversation view ${value}`);
}

/**
 * The setting a `conversation-view-setting` event on `api/events` announces (its `body` is the
 * JSON payload), or null when the payload is another event or not a setting.
 */
export function settingFromEvent(payload: unknown): ConversationViewSettingValue | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { type, body } = payload as { type?: unknown; body?: unknown };
  if (type !== SETTING_EVENT || typeof body !== 'string') return null;
  try {
    return settingOf(JSON.parse(body));
  } catch {
    return null;
  }
}

/** Whether a payload on `api/events` is Tower's `connected` frame, sent first on every connection. */
export function isConnectedEvent(payload: unknown): boolean {
  return typeof payload === 'object' && payload !== null && (payload as { type?: unknown }).type === 'connected';
}

/** The stream of one terminal's conversation, resuming after `after` when given (R3.7, R13.1). */
export function conversationStreamUrl(terminalId: string, after: string | null, base?: string): string {
  const query = after === null ? '' : `?after=${encodeURIComponent(after)}`;
  return apiUrl(`api/conversation/${encodeURIComponent(terminalId)}/stream${query}`, base);
}

/** A page back: the entries before `before`, or `stale` when Tower refused the cursor (`409`, R3.6). */
export type EarlierPage = { kind: 'page'; page: ConversationEntriesPage } | { kind: 'stale' };

function isPage(body: unknown): body is ConversationEntriesPage {
  if (typeof body !== 'object' || body === null) return false;
  const page = body as Partial<ConversationEntriesPage>;
  return Array.isArray(page.entries) && typeof page.cursor === 'string' && typeof page.hasEarlier === 'boolean';
}

/** "Show earlier" (R5.11, R13.2). Throws when the page cannot be read. */
export async function fetchEarlier(terminalId: string, before: string, signal?: AbortSignal, base?: string): Promise<EarlierPage> {
  const query = `before=${encodeURIComponent(before)}&limit=${CONVERSATION_WINDOW_ITEMS}`;
  const response = await fetch(apiUrl(`api/conversation/${encodeURIComponent(terminalId)}/entries?${query}`, base), {
    headers: getAuthHeaders(),
    signal,
  });
  if (response.status === 409) return { kind: 'stale' };
  if (!response.ok) throw new Error(`Reading earlier entries: Tower answered ${response.status}`);
  const body: unknown = await response.json();
  if (!isPage(body)) throw new Error("Reading earlier entries: Tower's answer is not a page");
  return { kind: 'page', page: body };
}

/** A command's explanation, or the one line saying why there is none. */
export type ExplainResult = { explanation: string } | { failure: string };

/** How long the page waits: Tower gives the model {@link EXPLAIN_TIMEOUT_MS} and then answers itself. */
const EXPLAIN_WAIT_MS = EXPLAIN_TIMEOUT_MS + 10_000;

function isExplanation(body: unknown): body is ConversationExplainReply {
  if (typeof body !== 'object' || body === null) return false;
  const { explanation } = body as { explanation?: unknown };
  return typeof explanation === 'string' && explanation.trim() !== '';
}

/** Ask Tower to explain a shell command (Spec 2289, R2, R6.3). Never throws: every failure is its line. */
export async function explainCommand(command: string): Promise<ExplainResult> {
  const request: ConversationExplainRequest = { command };
  try {
    const response = await fetch(apiUrl('api/conversation-view/explain'), {
      method: 'POST',
      headers: { ...getAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(EXPLAIN_WAIT_MS),
    });
    const body: unknown = await response.json();
    if (!response.ok) return { failure: refusalLine(body) };
    return isExplanation(body) ? { explanation: body.explanation } : { failure: NO_ANSWER };
  } catch {
    // No connection, no answer in time, or one that is not JSON.
    return { failure: NO_ANSWER };
  }
}
