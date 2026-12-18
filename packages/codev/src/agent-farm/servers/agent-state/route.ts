/**
 * `POST /api/agent-lifecycle`: the one write-only agent-state route (Spec 1595,
 * Constraint 16).
 *
 * An agent's lifecycle reporter posts one `AgentLifecycleEvent` per harness hook.
 * The route validates it strictly against the contract and its limits, resolves
 * the launch identity to the agent Tower knows, applies it to the in-memory
 * store, and answers an empty 204. A `machine-manager` report (Spec 2245) is
 * applied to the machine-scope store instead, never the workspace one, and only
 * while a Machine Manager run is current. It writes nothing else: no PTY, no mailbox,
 * no database. There is no read route; state is served on the overview.
 *
 * Auth is the existing `isRequestAllowed` choke point in `handleRequest`; this
 * route is not on the public allowlist. A rejection is a 4xx carrying only an
 * error code. The reporter ignores every response.
 */

import type http from 'node:http';
import { isAbsolute } from 'node:path';
import type {
  AgentLaunchIdentity,
  AgentLifecycleEvent,
  AgentLifecycleEventName,
  NeedsInputDetail,
  WorkspaceLaunchIdentity,
} from '@cluesmith/codev-types';
import { readBody, BodyTooLargeError, refuseOversizedBody } from '../../utils/server-utils.js';
import type { AgentStateStore } from './store.js';
import type { ResolvedAgent } from './identity.js';
import type { MachineApplyOutcome } from './machine-scope.js';

/** Request body cap, in bytes. */
export const MAX_LIFECYCLE_BODY_BYTES = 8192;
export const MAX_PATH_LENGTH = 4096;
export const MAX_NAME_LENGTH = 128;
export const MAX_SESSION_ID_LENGTH = 128;
export const MAX_TOOL_LENGTH = 64;
export const MAX_SUMMARY_LENGTH = 200;

const EVENT_NAMES: ReadonlySet<string> = new Set<AgentLifecycleEventName>([
  'session-started',
  'turn-started',
  'tool-activity',
  'needs-input',
  'turn-ended',
]);
/** The kinds an agent may report. `dialog` is not one: Tower reads it off the screen (Issue #2146). */
const NEEDS_INPUT_KINDS: ReadonlySet<string> = new Set<NeedsInputDetail['kind']>(['permission', 'question', 'other']);
const EVENT_KEYS: ReadonlySet<string> = new Set(['agent', 'sessionId', 'event', 'at', 'needsInput', 'backgroundWork', 'subagent', 'record']);
const BUILDER_KEYS: ReadonlySet<string> = new Set(['kind', 'worktreePath']);
const ARCHITECT_KEYS: ReadonlySet<string> = new Set(['kind', 'workspacePath', 'name']);
const MACHINE_MANAGER_KEYS: ReadonlySet<string> = new Set(['kind']);
const DETAIL_KEYS: ReadonlySet<string> = new Set(['kind', 'tool', 'summary']);

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

export interface AgentLifecycleDeps {
  /** The workspace store. */
  store: AgentStateStore;
  resolve: (identity: WorkspaceLaunchIdentity) => ResolvedAgent | null;
  /** Spec 2245: the machine-scope holder, which takes `machine-manager` reports. */
  machine: { apply(event: AgentLifecycleEvent): MachineApplyOutcome };
  /** Issue #2274: where a report that did not take effect is logged. */
  log?: (level: 'WARN', message: string) => void;
  /**
   * Spec 2410 (R13.4): where each report received is logged, set only when Tower runs with `CODEV_DEBUG`, for
   * the real-session check's capture (`receivedReportLine`). Undefined: nothing is logged for a report taken.
   */
  traceReceived?: (line: string) => void;
  /** The live terminal of a resolved agent, for that line; null when it has none. */
  terminalOf?: (agent: ResolvedAgent) => string | null;
  /**
   * Issue #2274: whether the report's session is positively not the named agent's
   * (`foreign-session.ts`). Such a report is refused and changes nothing.
   */
  foreign?: (identity: WorkspaceLaunchIdentity, event: AgentLifecycleEvent) => boolean;
  now?: () => number;
}

/** Issue #2274: the shortest time between two lines for the same agent and reason. */
export const UNAPPLIED_LOG_EVERY_MS = 60_000;

const unappliedLogged = new Map<string, number>();

/** Tests: forget which reports were logged. */
export function resetUnappliedLog(): void {
  unappliedLogged.clear();
}

/**
 * Spec 2410 (R13.4): how the line Tower logs for a report received begins, under `CODEV_DEBUG`. Codex's format
 * check (`harnesses/codex/format-check.ts`) reads the JSON after it.
 */
export const RECEIVED_REPORT_MARKER = 'Lifecycle report received: ';

/**
 * The line for a report received: the agent it names, its session, event, time and record path, and an ask's
 * kind; never an ask's tool or summary.
 */
export function receivedReportLine(event: AgentLifecycleEvent): string {
  const trace: Record<string, unknown> = { agent: event.agent, sessionId: event.sessionId, event: event.event, at: event.at };
  if (event.record !== undefined) trace.record = event.record;
  if (event.needsInput !== undefined) trace.needsInput = { kind: event.needsInput.kind };
  return `${RECEIVED_REPORT_MARKER}${JSON.stringify(trace)}`;
}

/** The agent a body names, for the log: its kind and name or path, nothing the agent wrote. */
function namedAgent(identity: AgentLaunchIdentity | null): string {
  if (identity === null) return 'an agent it does not name';
  switch (identity.kind) {
    case 'architect':
      return `architect '${identity.name}' of ${identity.workspacePath}`;
    case 'builder':
      return `builder at ${identity.worktreePath}`;
    default:
      return 'the Machine Manager';
  }
}

/** The most agent-and-reason pairs remembered; past it they are forgotten together. */
const UNAPPLIED_LOG_KEYS = 1_000;

/** A session's first eight characters, enough to tell conversations apart in a log line; never content. */
function sessionPrefix(sessionId: string): string {
  return `${sessionId.slice(0, 8)}…`;
}

/**
 * Issue #2274: a report Tower refused, or took without applying because it names another session
 * than the stored one (`STALE_SESSION`), is logged with its reason and the agent it names (and that
 * agent's terminal when Tower knows it, and for those two the session's prefix), never anything it
 * reported. At most once a minute for the same agent and reason, so a refusal repeated on every hook
 * stays one line.
 */
function logUnapplied(deps: AgentLifecycleDeps, code: string, identity: AgentLaunchIdentity | null, agent: ResolvedAgent | null, sessionId?: string): void {
  if (deps.log === undefined) return;
  const named = namedAgent(identity);
  const key = `${code}\0${named}`;
  const now = (deps.now ?? Date.now)();
  const last = unappliedLogged.get(key);
  if (last !== undefined && now - last < UNAPPLIED_LOG_EVERY_MS) return;
  if (unappliedLogged.size >= UNAPPLIED_LOG_KEYS) unappliedLogged.clear();
  unappliedLogged.set(key, now);
  let terminal: string | null = null;
  if (agent !== null) {
    try {
      terminal = deps.terminalOf?.(agent) ?? null;
    } catch {
      terminal = null;
    }
  }
  const session = sessionId === undefined ? '' : `, session ${sessionPrefix(sessionId)}`;
  deps.log('WARN', `Lifecycle report not applied (${code}) for ${named}${terminal === null ? '' : ` (terminal ${terminal})`}${session}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every(key => allowed.has(key));
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function isPlainText(value: unknown, maxLength: number): value is string {
  return isBoundedString(value, maxLength) && !CONTROL_CHARACTERS.test(value);
}

function isAbsolutePath(value: unknown): value is string {
  return isPlainText(value, MAX_PATH_LENGTH) && isAbsolute(value);
}

function parseIdentity(value: unknown): AgentLaunchIdentity | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'builder') {
    if (!hasOnlyKeys(value, BUILDER_KEYS) || !isAbsolutePath(value.worktreePath)) return null;
    return { kind: 'builder', worktreePath: value.worktreePath };
  }
  if (value.kind === 'architect') {
    if (!hasOnlyKeys(value, ARCHITECT_KEYS) || !isAbsolutePath(value.workspacePath)) return null;
    if (!isPlainText(value.name, MAX_NAME_LENGTH)) return null;
    return { kind: 'architect', workspacePath: value.workspacePath, name: value.name };
  }
  if (value.kind === 'machine-manager') {
    if (!hasOnlyKeys(value, MACHINE_MANAGER_KEYS)) return null;
    return { kind: 'machine-manager' };
  }
  return null;
}

function parseDetail(value: unknown): NeedsInputDetail | null {
  if (!isRecord(value) || !hasOnlyKeys(value, DETAIL_KEYS)) return null;
  if (typeof value.kind !== 'string' || !NEEDS_INPUT_KINDS.has(value.kind)) return null;
  const detail: NeedsInputDetail = { kind: value.kind as NeedsInputDetail['kind'] };
  if (value.tool !== undefined) {
    if (!isPlainText(value.tool, MAX_TOOL_LENGTH)) return null;
    detail.tool = value.tool;
  }
  if (value.summary !== undefined) {
    if (!isPlainText(value.summary, MAX_SUMMARY_LENGTH)) return null;
    detail.summary = value.summary;
  }
  return detail;
}

/**
 * Validate a parsed body against the `AgentLifecycleEvent` contract, or `null`.
 * Strict: unknown keys anywhere are rejected, `needsInput` is accepted only on a
 * `needs-input` event, `backgroundWork` only on `turn-ended`, `subagent` (only ever `true`,
 * Issue #2336) only on `tool-activity`, and `record` (an absolute
 * path, Spec 2136) on any event: Issue #2274 checks every report's session against it.
 */
export function parseLifecycleEvent(value: unknown): AgentLifecycleEvent | null {
  if (!isRecord(value) || !hasOnlyKeys(value, EVENT_KEYS)) return null;
  const agent = parseIdentity(value.agent);
  if (agent === null) return null;
  if (!isPlainText(value.sessionId, MAX_SESSION_ID_LENGTH)) return null;
  if (typeof value.event !== 'string' || !EVENT_NAMES.has(value.event)) return null;
  if (typeof value.at !== 'number' || !Number.isFinite(value.at) || value.at <= 0) return null;

  const event: AgentLifecycleEvent = {
    agent,
    sessionId: value.sessionId,
    event: value.event as AgentLifecycleEventName,
    at: value.at,
  };
  if (value.needsInput !== undefined) {
    if (event.event !== 'needs-input') return null;
    const detail = parseDetail(value.needsInput);
    if (detail === null) return null;
    event.needsInput = detail;
  }
  if (value.backgroundWork !== undefined) {
    if (event.event !== 'turn-ended' || typeof value.backgroundWork !== 'boolean') return null;
    event.backgroundWork = value.backgroundWork;
  }
  if (value.subagent !== undefined) {
    if (event.event !== 'tool-activity' || value.subagent !== true) return null;
    event.subagent = true;
  }
  if (value.record !== undefined) {
    if (!isAbsolutePath(value.record)) return null;
    event.record = value.record;
  }
  return event;
}

function reject(res: http.ServerResponse, status: number, code: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: code }));
}

/** Handle one lifecycle report. Auth has already passed in `handleRequest`. */
export async function handleAgentLifecycle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  deps: AgentLifecycleDeps,
): Promise<void> {
  let raw: string;
  try {
    raw = await readBody(req, MAX_LIFECYCLE_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      logUnapplied(deps, 'BODY_TOO_LARGE', null, null);
      refuseOversizedBody(req, res, { error: 'BODY_TOO_LARGE' });
    } else {
      logUnapplied(deps, 'UNREADABLE_BODY', null, null);
      reject(res, 400, 'UNREADABLE_BODY');
    }
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logUnapplied(deps, 'INVALID_JSON', null, null);
    reject(res, 400, 'INVALID_JSON');
    return;
  }

  const event = parseLifecycleEvent(parsed);
  if (event === null) {
    logUnapplied(deps, 'INVALID_EVENT', isRecord(parsed) ? parseIdentity(parsed.agent) : null, null);
    reject(res, 400, 'INVALID_EVENT');
    return;
  }
  deps.traceReceived?.(receivedReportLine(event));

  if (event.agent.kind === 'machine-manager') {
    // Machine scope (Spec 2245): its own store, never resolved as a workspace agent.
    const outcome = deps.machine.apply(event);
    if (outcome === 'no-run') {
      logUnapplied(deps, 'UNKNOWN_AGENT', event.agent, null);
      reject(res, 404, 'UNKNOWN_AGENT');
      return;
    }
    if (outcome === 'future') {
      logUnapplied(deps, 'AT_IN_FUTURE', event.agent, null);
      reject(res, 400, 'AT_IN_FUTURE');
      return;
    }
    res.writeHead(204);
    res.end();
    return;
  }

  const agent = deps.resolve(event.agent);
  if (agent === null) {
    logUnapplied(deps, 'UNKNOWN_AGENT', event.agent, null);
    reject(res, 404, 'UNKNOWN_AGENT');
    return;
  }

  // 409, never 400: the reporter sends a refused 400 again without its record, which would pass.
  if (deps.foreign?.(event.agent, event) === true) {
    logUnapplied(deps, 'FOREIGN_SESSION', event.agent, agent, event.sessionId);
    reject(res, 409, 'FOREIGN_SESSION');
    return;
  }

  const storedSession = deps.store.get(agent.workspacePath, agent.agentId)?.sessionId;
  const applied = deps.store.apply(agent.workspacePath, agent.agentId, event);
  if (applied === 'future') {
    logUnapplied(deps, 'AT_IN_FUTURE', event.agent, agent);
    reject(res, 400, 'AT_IN_FUTURE');
    return;
  }
  // Answered as taken, as it always was. Out of order within a session is routine (parallel tool
  // calls); one naming another session than the stored one is worth a line.
  if (applied === 'stale' && storedSession !== event.sessionId) logUnapplied(deps, 'STALE_SESSION', event.agent, agent, event.sessionId);

  res.writeHead(204);
  res.end();
}
