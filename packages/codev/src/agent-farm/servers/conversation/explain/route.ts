/**
 * `POST api/conversation-view/explain` (Spec 2289, R2), under every workspace's base and at Tower's root.
 *
 * The first reason that applies is the answer, in R2.2's order: the method, the view's setting, the
 * configuration (read once per request, as it is then), the body, the command's length, and then what
 * the explainer says. Who is asking (the workspace, the agent) is not passed on: nothing needs it.
 */

import type http from 'node:http';
import {
  EXPLAIN_COMMAND_MAX_BYTES,
  type ConversationExplainError,
  type ConversationExplainErrorCode,
  type ConversationExplainReply,
  type ConversationExplainRequest,
} from '@cluesmith/codev-types';
import { BodyTooLargeError, readBody, refuseOversizedBody } from '../../../utils/server-utils.js';
import { isConversationViewOn, type ConversationViewSettingStore } from '../setting.js';
import type { ConversationLog } from '../stream.js';
import { explainSettingProblem, type ExplainConfigRead } from './config.js';
import type { Explainer } from './explainer.js';

/**
 * The largest request body read. Any command within the cap fits, however its characters are escaped in
 * JSON (six bytes for one at most), so a larger body can only hold one that is too long.
 */
export const EXPLAIN_REQUEST_MAX_BYTES = 128 * 1024;

export interface ExplainRouteDeps {
  log: ConversationLog;
  setting: ConversationViewSettingStore;
  /** The configuration as it is now; it has logged a file that cannot be read. */
  config: () => ExplainConfigRead;
  explainer: Pick<Explainer, 'explain'>;
}

const STATUS: Record<ConversationExplainErrorCode, number> = {
  METHOD_NOT_ALLOWED: 405,
  SETTING_OFF: 403,
  NOT_CONFIGURED: 403,
  CONFIG_INVALID: 500,
  INVALID_BODY: 400,
  COMMAND_TOO_LONG: 413,
  LOOKS_SECRET: 422,
  BUSY: 503,
  PROVIDER_REFUSED: 502,
  PROVIDER_UNREACHABLE: 502,
  PROVIDER_TIMEOUT: 504,
  ANSWER_UNUSABLE: 502,
};

function answer(res: http.ServerResponse, status: number, body: ConversationExplainReply | ConversationExplainError, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function refuse(res: http.ServerResponse, refusal: ConversationExplainError, headers?: Record<string, string>): void {
  answer(res, STATUS[refusal.error], refusal, headers);
}

/** The request's body, exactly `{ "command": "<text>" }` with more than white space in it, or null. */
function parseRequest(raw: string): ConversationExplainRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== 'command') return null;
  const { command } = value as { command: unknown };
  return typeof command === 'string' && command.trim() !== '' ? { command } : null;
}

export async function handleConversationExplain(req: http.IncomingMessage, res: http.ServerResponse, deps: ExplainRouteDeps): Promise<void> {
  if (req.method !== 'POST') return refuse(res, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' });
  if (!isConversationViewOn(deps.log, deps.setting)) return refuse(res, { error: 'SETTING_OFF' });

  const read = deps.config();
  if (read.state === 'absent') return refuse(res, { error: 'NOT_CONFIGURED' });
  if (read.state === 'unreadable') return refuse(res, { error: 'CONFIG_INVALID', setting: 'explainCommands' });
  if (read.state === 'invalid') {
    deps.log('WARN', `conversation: explain: ${explainSettingProblem(read.setting, read.problem)}`);
    return refuse(res, { error: 'CONFIG_INVALID', setting: read.setting });
  }

  let raw: string;
  try {
    raw = await readBody(req, EXPLAIN_REQUEST_MAX_BYTES);
  } catch (err) {
    if (!(err instanceof BodyTooLargeError)) return refuse(res, { error: 'INVALID_BODY' });
    // Refused so that the client receives the 413 while it is still sending (#2161).
    refuseOversizedBody(req, res, { error: 'COMMAND_TOO_LONG' } satisfies ConversationExplainError, STATUS.COMMAND_TOO_LONG);
    return;
  }
  const request = parseRequest(raw);
  if (request === null) return refuse(res, { error: 'INVALID_BODY' });
  if (Buffer.byteLength(request.command) > EXPLAIN_COMMAND_MAX_BYTES) return refuse(res, { error: 'COMMAND_TOO_LONG' });

  // A page that has gone away does not stop the call: its answer is kept for the next ask (R4.4).
  const outcome = await deps.explainer.explain(read.config, request.command);
  if ('error' in outcome) refuse(res, outcome);
  else answer(res, 200, outcome);
}
