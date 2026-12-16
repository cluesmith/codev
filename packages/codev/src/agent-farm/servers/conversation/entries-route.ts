/**
 * "Show earlier" (Spec 2136, R13.2): `GET api/conversation/{terminalId}/entries?before={cursor}&limit={n}`,
 * for an agent on any harness the view reads, by its harness's definition (Spec 2410, R2). An agent no
 * definition reads is `404 NOT_CLAUDE_CODE` (the name kept on the wire).
 *
 * The entries before the cursor in the agent's current session's record, oldest first, at most `n`
 * items (n ≤ 300, `CONVERSATION_WINDOW_ITEMS`) and a window's bytes, as `ConversationEntriesPage`:
 * `cursor` is the position of the first entry sent, for the next page back. A cursor for another
 * session or file, or one no longer on a line boundary, is `409` (R3.6): the page reloads its window.
 * A misfit read on the way is reported beside the entries (`misfit`), as the stream reports one.
 *
 * With the setting off, `403` and nothing read. Answers are JSON; nothing logged carries record text.
 */

import type http from 'node:http';
import { CONVERSATION_WINDOW_ITEMS, type ConversationEntriesPage } from '@cluesmith/codev-types';
import { decodeCursor } from './record-reader.js';
import { currentSessionId, findRecord, rememberedSession } from './session-record.js';
import { isConversationViewOn } from './setting.js';
import { conversationHarnesses, readFailure, type ConversationDeps } from './stream.js';
import type { TerminalLookup } from './agents.js';

function answer(res: http.ServerResponse, status: number, body: object, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** `limit` as given: absent is a window's worth; anything but a whole number from 1 to 300 is null. */
export function parsePageLimit(text: string | null): number | null {
  if (text === null) return CONVERSATION_WINDOW_ITEMS;
  if (!/^\d{1,4}$/.test(text)) return null;
  const limit = Number(text);
  return limit >= 1 && limit <= CONVERSATION_WINDOW_ITEMS ? limit : null;
}

export async function handleConversationEntries(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: ConversationDeps,
  workspacePath: string,
  terminalId: string,
  url: URL,
): Promise<void> {
  if (req.method !== 'GET') {
    answer(res, 405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET' });
    return;
  }
  if (!isConversationViewOn(deps.log, deps.setting)) {
    answer(res, 403, { error: 'SETTING_OFF' });
    return;
  }
  let lookup: TerminalLookup;
  try {
    lookup = deps.agents.lookup(workspacePath, terminalId);
  } catch (err) {
    deps.log('WARN', `conversation: cannot identify the agent of terminal ${terminalId} (${readFailure(err)})`);
    answer(res, 500, { error: 'AGENT_UNREADABLE' });
    return;
  }
  if (!lookup.found) {
    answer(res, 404, { error: 'NOT_FOUND' });
    return;
  }
  if (lookup.agent === null) {
    answer(res, 404, { error: 'NOT_AN_AGENT' });
    return;
  }
  const agent = lookup.agent;
  const definition = conversationHarnesses(deps).forAgent(agent);
  if (definition === null) {
    answer(res, 404, { error: 'NOT_CLAUDE_CODE' });
    return;
  }

  const before = url.searchParams.get('before');
  if (before === null) {
    answer(res, 400, { error: 'MISSING_CURSOR' });
    return;
  }
  const cursor = decodeCursor(before);
  if (cursor === null) {
    answer(res, 400, { error: 'INVALID_CURSOR' });
    return;
  }
  const limit = parsePageLimit(url.searchParams.get('limit'));
  if (limit === null) {
    answer(res, 400, { error: 'INVALID_LIMIT' });
    return;
  }

  // Only the current session's record is paged: a cursor for any other is stale, read or not.
  const remembered = await rememberedSession(agent, deps.store, definition, deps.remembered);
  const sessionId = currentSessionId(agent, deps.store, deps.follow, definition, remembered);
  if (sessionId === null || cursor.sessionId !== sessionId) {
    answer(res, 409, { error: 'CURSOR_STALE' });
    return;
  }
  const path = findRecord(definition, agent, sessionId, deps.store, deps.counters, remembered);
  if (path === null) {
    answer(res, 409, { error: 'CURSOR_STALE' });
    return;
  }

  const lease = deps.registry.acquire(path, sessionId, definition);
  let page: Awaited<ReturnType<typeof lease.reader.before>>;
  try {
    page = await lease.reader.before(before, limit);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      answer(res, 409, { error: 'CURSOR_STALE' });
      return;
    }
    deps.log('WARN', `conversation: cannot read the record of session ${sessionId} for ${agent.kind} ${agent.id} (${readFailure(err)})`);
    answer(res, 500, { error: 'RECORD_UNREADABLE' });
    return;
  } finally {
    lease.release();
  }
  if ('refused' in page) {
    answer(res, page.refused === 'invalid' ? 400 : 409, { error: page.refused === 'invalid' ? 'INVALID_CURSOR' : 'CURSOR_STALE' });
    return;
  }
  const body: ConversationEntriesPage = {
    entries: page.entries,
    cursor: page.earliest,
    hasEarlier: page.hasEarlier,
    ...(page.misfit === undefined ? {} : { misfit: { reason: page.misfit.reason, version: page.misfit.version } }),
  };
  answer(res, 200, body);
}
