/**
 * Experiment 2122: the Tower half of the chat wrapper prototype (candidate (a)). EXPERIMENT CODE:
 * the write-up (codev/experiments/2122-chat-wrapper/notes.md) is the deliverable; nothing here is
 * meant to ship as is.
 *
 * Claude Code keeps running in its PTY, untouched. This module only READS what it already records
 * (the session transcript, `~/.claude/projects/<cwd>/<session>.jsonl`) and relays two things the
 * experiment's own hook (`codev/experiments/2122-chat-wrapper/harness/answer-hook.cjs`, installed
 * in the scratch workspace's `.claude/settings.json`) asks:
 *
 *   GET  /api/experiments/chat/<terminalId>/stream   NDJSON stream for the page: the transcript's
 *        lines from the start, then as they are appended; the agent's served state; pending asks.
 *   POST /api/experiments/chat/<terminalId>/answer   the page answers a pending ask.
 *   POST /api/experiments/chat/ask                   the hook, blocking: a permission request or
 *        a question. Answered at once with no decision when no page is watching that agent, so
 *        the terminal app shows its own dialog exactly as today.
 *   POST /api/experiments/chat/session               the hook, async: the session's transcript
 *        path (SessionStart, UserPromptSubmit), which also follows `/clear` to the new file; a
 *        UserPromptSubmit is passed to the page as `submitted` (Claude Code took a line).
 *
 * Every route sits behind the same local key as the rest of Tower (`isRequestAllowed`).
 */

import * as fs from 'node:fs';
import * as http from 'node:http';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentLaunchIdentity } from '@cluesmith/codev-types';
import { getArchitects, getBuilder } from '../../state.js';
import { getTerminalManager, getWorkspaceTerminals } from '../tower-terminals.js';
import { sessionProfileSources } from '../agent-profile.js';
import { CLAUDE_PROFILE, resolveAgentProfile } from '../gate-profiles.js';
import { agentStateStore, AGENT_STATE_CHANGED, type AgentStateChange } from '../agent-state/store.js';
import { resolveAgentIdentity, type ResolvedAgent } from '../agent-state/identity.js';
import { findSessionFile } from '../../utils/claude-session-discovery.js';
import { parseJsonBody } from '../../utils/server-utils.js';

const PREFIX = '/api/experiments/chat/';
/** How long a blocking ask waits for the page before the terminal app's own dialog takes over. */
const ASK_WAIT_MS = Number(process.env.C2122_ASK_WAIT_MS) || 120_000;
const POLL_MS = 150;
const PING_MS = 15_000;
/** A tool result longer than this is cut before it is streamed (the page shows a preview). */
const MAX_RESULT_CHARS = 6_000;

interface AgentRef extends ResolvedAgent {
  kind: 'architect' | 'builder';
  /** The directory Claude Code runs in, which keys its transcript folder. */
  cwd: string;
  /** The session id Tower launched it with (architect row, or the builder's pinned file). */
  launchSessionId: string | null;
}

export interface PendingAsk {
  id: string;
  key: string;
  kind: 'permission' | 'question';
  hookEvent: string;
  tool: string;
  input: unknown;
  suggestions: unknown;
  at: number;
  resolve: (decision: unknown | null, by: string) => void;
}

interface Watcher {
  key: string;
  send: (event: Record<string, unknown>) => void;
}

const watchers = new Set<Watcher>();
const pending = new Map<string, PendingAsk>();
/** Transcript paths reported by the hook, per agent key: the freshest source. */
const reported = new Map<string, { sessionId: string; file: string; at: number }>();

function agentKey(a: ResolvedAgent): string {
  return `${a.workspacePath}\0${a.agentId}`;
}

function claudeHome(): string {
  // The scratch Tower runs on its own HOME while Claude Code runs on the person's (see
  // harness/scratch-tower.sh); in production the two are the same and this is homedir().
  return process.env.C2122_CLAUDE_HOME || homedir();
}

/**
 * Whether a terminal runs Claude Code, by the mailbox's own identification (the running command,
 * then the launch script, then the configured harness; Issue #2083). Any other harness keeps its
 * terminal: the wrapper reads only Claude Code's transcript.
 */
function runsClaudeCode(terminalId: string, kind: 'architect' | 'builder', workspacePath: string): boolean {
  const session = getTerminalManager().getSession(terminalId);
  if (!session) return false;
  const profile = resolveAgentProfile(sessionProfileSources(
    { command: session.command, launchArgs: session.launchArgs, cwd: session.cwd },
    { kind, scope: workspacePath },
  ));
  return profile === CLAUDE_PROFILE;
}

/** Which Claude Code agent a terminal belongs to, or null for a shell, another harness or an unknown terminal. */
async function agentForTerminal(terminalId: string): Promise<AgentRef | null> {
  for (const [workspacePath, entry] of getWorkspaceTerminals()) {
    for (const [name, id] of entry.architects) {
      if (id !== terminalId) continue;
      if (!runsClaudeCode(terminalId, 'architect', workspacePath)) return null;
      const row = getArchitects(workspacePath).find((a) => a.name === name);
      const resolved = await resolveAgentIdentity({ kind: 'architect', workspacePath, name } as AgentLaunchIdentity);
      if (!resolved) return null;
      return { ...resolved, kind: 'architect', cwd: workspacePath, launchSessionId: row?.sessionId ?? null };
    }
    for (const [builderId, id] of entry.builders) {
      if (id !== terminalId) continue;
      const builder = getBuilder(builderId, workspacePath);
      if (!builder?.worktree) return null;
      if (!runsClaudeCode(terminalId, 'builder', workspacePath)) return null;
      const resolved = await resolveAgentIdentity({ kind: 'builder', worktreePath: builder.worktree } as AgentLaunchIdentity);
      if (!resolved) return null;
      let launchSessionId: string | null = null;
      try {
        launchSessionId = fs.readFileSync(path.join(builder.worktree, '.builder-session-id'), 'utf-8').trim() || null;
      } catch {
        launchSessionId = null;
      }
      return { ...resolved, kind: 'builder', cwd: builder.worktree, launchSessionId };
    }
  }
  return null;
}

/** The transcript to draw: the hook's report, else the served session, else the launch id. */
function currentTranscript(agent: AgentRef): { sessionId: string; file: string } | null {
  const key = agentKey(agent);
  const served = agentStateStore.get(agent.workspacePath, agent.agentId)?.sessionId ?? null;
  const fromHook = reported.get(key);
  if (fromHook && (!served || served === fromHook.sessionId) && fs.existsSync(fromHook.file)) {
    return { sessionId: fromHook.sessionId, file: fromHook.file };
  }
  for (const sessionId of [served, agent.launchSessionId]) {
    if (!sessionId || !/^[A-Za-z0-9-]+$/.test(sessionId)) continue;
    const file = findSessionFile(agent.cwd, sessionId, { homeDir: claudeHome() });
    if (file) return { sessionId, file };
  }
  return null;
}

const cutResult = (s: string): string => (s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}\n… [${s.length - MAX_RESULT_CHARS} more characters]` : s);

/**
 * One content block, as the page draws it (transcriptModel.ts): only these block types, and only
 * these fields of each. Anything else stays in Tower. Images become a placeholder (the page does not
 * draw them; the data can be megabytes); long tool results are cut.
 */
export function sanitizeBlock(block: Record<string, any>): Record<string, unknown> | null {
  switch (block?.type) {
    case 'text': return { type: 'text', text: String(block.text ?? '') };
    case 'thinking': return { type: 'thinking', thinking: String(block.thinking ?? '') };
    case 'redacted_thinking': return { type: 'redacted_thinking' };
    case 'image': return { type: 'image' };
    case 'tool_use': return { type: 'tool_use', id: String(block.id ?? ''), name: String(block.name ?? ''), input: block.input ?? {} };
    case 'tool_result': {
      const c = block.content;
      const content = typeof c === 'string'
        ? cutResult(c)
        : Array.isArray(c)
          ? c.map((x: Record<string, any>) => (x?.type === 'text' && typeof x.text === 'string' ? { type: 'text', text: cutResult(x.text) } : x?.type === 'image' ? { type: 'image' } : null)).filter(Boolean)
          : '';
      return { type: 'tool_result', tool_use_id: String(block.tool_use_id ?? ''), content, is_error: block.is_error === true };
    }
    default: return null;
  }
}

/**
 * An allowlist, not a filter: the transcript holds far more than the conversation (request shapes,
 * prompt snapshots with the loaded instructions, an account's organisation, hook commands; measured
 * on Claude Code 2.1.339). Only user, assistant and system turn entries leave Tower, with only the
 * fields the page draws (blocks through sanitizeBlock). Returns null for an entry the page never sees.
 */
export function sanitizeEntry(entry: Record<string, any>): Record<string, unknown> | null {
  if (entry.type !== 'user' && entry.type !== 'assistant' && entry.type !== 'system') return null;
  if (entry.type === 'system' && entry.subtype === 'stop_hook_summary') return null;
  const out: Record<string, unknown> = { type: entry.type };
  for (const k of ['uuid', 'timestamp', 'isSidechain', 'isMeta', 'isCompactSummary', 'isApiErrorMessage', 'subtype', 'durationMs', 'thinkingDurationMs', 'promptSource', 'level', 'permissionMode']) {
    if (entry[k] !== undefined) out[k] = entry[k];
  }
  if (typeof entry.origin?.kind === 'string') out.origin = { kind: entry.origin.kind };
  if (entry.type === 'system' && typeof entry.content === 'string') out.content = entry.content;
  const message = entry.message;
  if (message && typeof message === 'object') {
    const content = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content) ? message.content.map(sanitizeBlock).filter(Boolean) : '';
    out.message = { id: message.id, role: message.role, content };
  }
  if (entry.permissionDecision && typeof entry.permissionDecision === 'object') {
    out.permissionDecision = { decision: entry.permissionDecision.decision, source: entry.permissionDecision.source };
  }
  return out;
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function servedState(agent: ResolvedAgent): Record<string, unknown> {
  const s = agentStateStore.get(agent.workspacePath, agent.agentId);
  return { t: 'state', activity: s?.activity ?? null, since: s?.activitySince ?? null, needsInput: s?.needsInput ?? null, sessionId: s?.sessionId ?? null };
}

function publicAsk(a: PendingAsk): Record<string, unknown> {
  return { id: a.id, kind: a.kind, tool: a.tool, input: a.input, suggestions: a.suggestions, at: a.at };
}

async function handleStream(req: http.IncomingMessage, res: http.ServerResponse, terminalId: string): Promise<void> {
  const agent = await agentForTerminal(terminalId);
  // Server-sent-event framing, as the dashboard's own api/events stream, which is known to cross
  // Codev Cloud's /t/<name>/ proxy unbuffered. The page reads it with fetch, not EventSource.
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const send = (event: Record<string, unknown>) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  if (!agent) {
    send({ t: 'hello', supported: false, reason: 'not a Claude Code architect or builder terminal' });
    res.end();
    return;
  }
  const key = agentKey(agent);
  send({ t: 'hello', supported: true, agent: { kind: agent.kind, id: agent.agentId } });
  send(servedState(agent));

  const watcher: Watcher = { key, send };
  watchers.add(watcher);
  for (const ask of pending.values()) if (ask.key === key) send({ t: 'ask', ask: publicAsk(ask) });

  let file: string | null = null;
  let sessionId: string | null = null;
  let offset = 0;
  let partial = '';
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    try {
      const current = currentTranscript(agent);
      if (current && current.file !== file) {
        file = current.file;
        sessionId = current.sessionId;
        offset = 0;
        partial = '';
        send({ t: 'session', sessionId });
      }
      if (!file) return;
      const size = fs.statSync(file).size;
      if (size < offset) {
        offset = 0;
        partial = '';
        send({ t: 'session', sessionId });
      }
      if (size === offset) return;
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(size - offset);
      try {
        fs.readSync(fd, buf, 0, buf.length, offset);
      } finally {
        fs.closeSync(fd);
      }
      offset = size;
      const text = partial + buf.toString('utf-8');
      const lines = text.split('\n');
      partial = lines.pop() ?? '';
      const entries: unknown[] = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const clean = sanitizeEntry(JSON.parse(line));
          if (clean) entries.push(clean);
        } catch {
          // A line that is not JSON is skipped; the transcript format is Claude Code's.
        }
      }
      if (entries.length) send({ t: 'entries', sessionId, at: Date.now(), entries });
    } catch {
      // The file moved or vanished mid-read; the next tick finds the current one.
    } finally {
      busy = false;
    }
  };
  tick();
  const poll = setInterval(tick, POLL_MS);
  const ping = setInterval(() => send({ t: 'ping', at: Date.now() }), PING_MS);
  const onState = (change: AgentStateChange) => {
    if (change.workspacePath === agent.workspacePath && change.agentId === agent.agentId) send(servedState(agent));
  };
  agentStateStore.on(AGENT_STATE_CHANGED, onState);

  const close = () => {
    clearInterval(poll);
    clearInterval(ping);
    agentStateStore.off(AGENT_STATE_CHANGED, onState);
    watchers.delete(watcher);
    // No page left watching this agent: hand any pending ask back to the terminal app.
    if (![...watchers].some((w) => w.key === key)) {
      for (const ask of [...pending.values()]) if (ask.key === key) ask.resolve(null, 'no-watcher');
    }
  };
  req.on('close', close);
  res.on('close', close);
}

function broadcast(key: string, event: Record<string, unknown>): void {
  for (const w of watchers) if (w.key === key) w.send(event);
}

async function resolveHookAgent(body: Record<string, unknown>): Promise<ResolvedAgent | null> {
  const identity = body.agent as AgentLaunchIdentity | undefined;
  if (!identity || typeof identity !== 'object') return null;
  return resolveAgentIdentity(identity);
}

async function handleAsk(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const body = (await parseJsonBody(req)) as Record<string, unknown>;
  const agent = await resolveHookAgent(body);
  if (!agent) return writeJson(res, 200, { decision: null, by: 'unknown-agent' });
  const key = agentKey(agent);
  if (![...watchers].some((w) => w.key === key)) return writeJson(res, 200, { decision: null, by: 'no-watcher' });

  const tool = typeof body.tool_name === 'string' ? body.tool_name : '';
  const hookEvent = typeof body.hook_event_name === 'string' ? body.hook_event_name : '';
  const ask: PendingAsk = {
    id: randomUUID(),
    key,
    kind: tool === 'AskUserQuestion' ? 'question' : 'permission',
    hookEvent,
    tool,
    input: body.tool_input ?? null,
    suggestions: body.permission_suggestions ?? null,
    at: Date.now(),
    resolve: () => {},
  };
  const outcome = await new Promise<{ decision: unknown | null; by: string }>((resolve) => {
    const timer = setTimeout(() => ask.resolve(null, 'timeout'), ASK_WAIT_MS);
    ask.resolve = (decision, by) => {
      clearTimeout(timer);
      if (!pending.delete(ask.id)) return;
      broadcast(key, { t: 'ask-done', id: ask.id, by, answered: decision !== null });
      resolve({ decision, by });
    };
    pending.set(ask.id, ask);
    broadcast(key, { t: 'ask', ask: publicAsk(ask) });
    // The hook gave up (its own timeout, an interrupt): the ask is over.
    req.on('close', () => { if (!res.writableEnded) ask.resolve(null, 'hook-gone'); });
  });
  if (!res.writableEnded) writeJson(res, 200, outcome);
}

/**
 * The page's answer, as the hook output Claude Code reads (hooks reference, Decision control). The
 * shape follows the hook that asked, not the tool: the question tool normally arrives on PreToolUse,
 * but if that hook let it through unanswered it can come back on PermissionRequest.
 */
export function hookOutput(ask: Pick<PendingAsk, 'kind' | 'hookEvent' | 'input' | 'suggestions'>, answer: Record<string, unknown>): unknown | null {
  if (answer.fallback) return null;
  if (ask.kind === 'question') {
    const answers = answer.answers;
    if (!answers || typeof answers !== 'object') return null;
    const updatedInput = { ...((ask.input ?? {}) as Record<string, unknown>), answers };
    if (ask.hookEvent === 'PreToolUse') {
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } };
    }
    if (ask.hookEvent === 'PermissionRequest') {
      return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedInput } } };
    }
    return null;
  }
  if (ask.hookEvent !== 'PermissionRequest') return null;
  if (answer.behavior === 'allow') {
    const decision: Record<string, unknown> = { behavior: 'allow' };
    if (answer.always && Array.isArray(ask.suggestions) && ask.suggestions.length) decision.updatedPermissions = ask.suggestions;
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
  }
  if (answer.behavior === 'deny') {
    const message = typeof answer.message === 'string' && answer.message.trim() ? answer.message.trim() : 'The person declined this from the chat view.';
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
  }
  return null;
}

async function handleAnswer(req: http.IncomingMessage, res: http.ServerResponse, terminalId: string): Promise<void> {
  const body = (await parseJsonBody(req)) as Record<string, unknown>;
  const agent = await agentForTerminal(terminalId);
  const ask = typeof body.id === 'string' ? pending.get(body.id) : undefined;
  if (!agent || !ask || ask.key !== agentKey(agent)) return writeJson(res, 404, { error: 'no such pending ask' });
  const decision = hookOutput(ask, (body.answer ?? {}) as Record<string, unknown>);
  ask.resolve(decision, decision === null ? 'terminal' : 'wrapper');
  writeJson(res, 200, { ok: true, answered: decision !== null });
}

async function handleSession(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const body = (await parseJsonBody(req)) as Record<string, unknown>;
  const agent = await resolveHookAgent(body);
  const sessionId = typeof body.session_id === 'string' ? body.session_id : '';
  const file = typeof body.transcript_path === 'string' ? body.transcript_path : '';
  // Only a Claude Code transcript path for this very session is taken.
  const shaped = file.endsWith(`${path.sep}${sessionId}.jsonl`) && file.split(path.sep).includes('projects');
  if (agent && sessionId && /^[A-Za-z0-9-]+$/.test(sessionId) && shaped) {
    reported.set(agentKey(agent), { sessionId, file, at: Date.now() });
  }
  // The definite sign that Claude Code took a line (an Enter typed into a PTY can be lost).
  if (agent && body.event === 'UserPromptSubmit') {
    for (const w of watchers) if (w.key === agentKey(agent)) w.send({ t: 'submitted', at: Date.now() });
  }
  writeJson(res, 200, { ok: true });
}

/** Route an `/api/experiments/chat/...` request. False when the path is not this module's. */
export async function handleChatExperiment(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith(PREFIX)) return false;
  const rest = url.pathname.slice(PREFIX.length).split('/');
  // `ask` and `session` are for the hooks of sessions on this machine only. A request that came
  // through the Codev Cloud tunnel carries the tunnel client's own header (it strips any inbound
  // copy and stamps it, tunnel-client.ts TUNNEL_PROXY_HEADER): refuse it there.
  if (rest.length === 1 && (rest[0] === 'ask' || rest[0] === 'session') && req.headers['x-codev-tunnel-proxy'] !== undefined) {
    writeJson(res, 403, { error: 'hook routes are local only' });
    return true;
  }
  if (req.method === 'POST' && rest.length === 1 && rest[0] === 'ask') {
    await handleAsk(req, res);
    return true;
  }
  if (req.method === 'POST' && rest.length === 1 && rest[0] === 'session') {
    await handleSession(req, res);
    return true;
  }
  if (rest.length === 2 && /^[A-Za-z0-9_-]+$/.test(rest[0])) {
    if (req.method === 'GET' && rest[1] === 'stream') {
      await handleStream(req, res, rest[0]);
      return true;
    }
    if (req.method === 'POST' && rest[1] === 'answer') {
      await handleAnswer(req, res, rest[0]);
      return true;
    }
  }
  writeJson(res, 404, { error: 'not found' });
  return true;
}
