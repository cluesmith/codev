/**
 * Spec 2410, R5.5: a Codex agent's last record, remembered across Tower restarts while the agent's
 * process lives.
 *
 * Codex has no launch session Codev knows, so after a restart the store (Spec 1595, memory only) names
 * no session for a Codex agent until its next report, and its view would be empty. For each accepted
 * report from an agent whose harness remembers its record, Tower writes the session id and the record
 * path the store now holds for it, and nothing else, to `conversation_record`, keyed by the agent's
 * terminal and bound to that terminal's process as `terminal_sessions` records it (its shellper's id,
 * else its own, and the start time, Issue #2221). After a restart the view uses a row only while that is
 * still the terminal's recorded process, running with that start time; otherwise the row is deleted.
 * The sweep after Tower's reconcile deletes rows whose terminal no longer records that process, or has
 * no row at all.
 *
 * The record path is kept as reported: the view's harness check (`acceptRecord`) judges it when used,
 * as it judges a reported one. Nothing but the conversation view reads the table.
 */

import type Database from 'better-sqlite3';
import { AGENT_LIFECYCLE_EVENT, type AgentLifecycleNotice, type StoredAgentActivity } from '../agent-state/store.js';
import { startTimeMatches } from '../shellper-husk-sweep.js';
import type { ConversationAgentInfo } from './agents.js';
import type { HarnessDefinition } from './harnesses/types.js';
import type { ConversationLog } from './stream.js';

/** A session and its record, as an agent's last report named them. */
export interface RememberedSession {
  sessionId: string;
  record: string;
}

/** A terminal's process as `terminal_sessions` records it. */
interface ProcessIdentity {
  pid: number;
  startTime: number;
}

interface RememberedRow {
  terminal_id: string;
  session_id: string;
  record_path: string;
  process_pid: number;
  process_start_time: number;
}

export interface RememberedRecordsDeps {
  db: Database.Database;
  /** A process's start time, epoch ms, or null when no process has the id or it cannot be read. */
  startTime(pid: number): Promise<number | null>;
}

/** The terminal's recorded process: its shellper, else itself (`saveTerminalSession`). */
const TERMINAL_PROCESS = `
  SELECT COALESCE(shellper_pid, pid) AS pid, shellper_start_time AS startTime
  FROM terminal_sessions WHERE id = ?`;

export class RememberedRecords {
  constructor(private readonly deps: RememberedRecordsDeps) {}

  /** The process `terminal_sessions` records for `terminalId`, or null when it records none it can bind to. */
  processOf(terminalId: string): ProcessIdentity | null {
    const row = this.deps.db.prepare(TERMINAL_PROCESS).get(terminalId) as { pid: number | null; startTime: number | null } | undefined;
    if (row === undefined || row.pid === null || row.startTime === null) return null;
    return { pid: row.pid, startTime: row.startTime };
  }

  /**
   * Remember `session` for `terminalId`, bound to `process` (from `processOf`): one statement, replacing
   * the terminal's row.
   */
  remember(terminalId: string, session: RememberedSession, process: ProcessIdentity): void {
    this.deps.db.prepare(`
      INSERT OR REPLACE INTO conversation_record (terminal_id, session_id, record_path, process_pid, process_start_time)
      VALUES (?, ?, ?, ?, ?)`).run(terminalId, session.sessionId, session.record, process.pid, process.startTime);
  }

  /** Forget what is remembered for `terminalId`. */
  forget(terminalId: string): void {
    this.deps.db.prepare('DELETE FROM conversation_record WHERE terminal_id = ?').run(terminalId);
  }

  /**
   * The session remembered for `terminalId`, while its process is the terminal's recorded one and is
   * running with the start time the row recorded; otherwise null, and the row is deleted (unless a report
   * replaced it meanwhile).
   */
  async recall(terminalId: string): Promise<RememberedSession | null> {
    const row = this.deps.db.prepare('SELECT * FROM conversation_record WHERE terminal_id = ?').get(terminalId) as RememberedRow | undefined;
    if (row === undefined) return null;
    const recorded = this.processOf(terminalId);
    const same = recorded !== null && recorded.pid === row.process_pid && recorded.startTime === row.process_start_time
      && startTimeMatches(await this.deps.startTime(row.process_pid), row.process_start_time);
    if (!same) {
      this.deps.db.prepare(`
        DELETE FROM conversation_record WHERE terminal_id = ? AND session_id = ? AND record_path = ?
          AND process_pid = ? AND process_start_time = ?`)
        .run(row.terminal_id, row.session_id, row.record_path, row.process_pid, row.process_start_time);
      return null;
    }
    return { sessionId: row.session_id, record: row.record_path };
  }

  /**
   * After Tower's reconcile at start: delete every row whose terminal has no `terminal_sessions` row, or
   * records another process than the one the row was bound to. Returns how many were deleted.
   */
  sweep(): number {
    return this.deps.db.prepare(`
      DELETE FROM conversation_record WHERE NOT EXISTS (
        SELECT 1 FROM terminal_sessions t
        WHERE t.id = conversation_record.terminal_id
          AND COALESCE(t.shellper_pid, t.pid) = conversation_record.process_pid
          AND t.shellper_start_time = conversation_record.process_start_time)`).run().changes;
  }
}

export interface RememberedRecordWriterDeps {
  /** The workspace agent-state store: its applied reports, and what it holds after each. */
  store: {
    on(event: string, listener: (notice: AgentLifecycleNotice) => void): unknown;
    off(event: string, listener: (notice: AgentLifecycleNotice) => void): unknown;
    get(workspacePath: string, agentId: string): StoredAgentActivity | undefined;
  };
  /** The agent a report's store key names, while its terminal is live. */
  agents: { findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null };
  /** The agent's harness definition, or null when the view serves none for it. */
  definitionOf(agent: ConversationAgentInfo): HarnessDefinition | null;
  records: RememberedRecords;
  log: ConversationLog;
}

/**
 * Writes each applied report's session and record for an agent whose harness remembers its record:
 * a report the store holds a record for replaces the terminal's row; one it holds none for (a new session
 * not yet written) deletes it, so a restart shows what the view showed. Written only when it changed.
 */
export class RememberedRecordWriter {
  /** What each terminal's row holds, as last written by this writer. */
  private readonly written = new Map<string, string>();
  private readonly listener = (notice: AgentLifecycleNotice): void => this.write(notice);

  constructor(private readonly deps: RememberedRecordWriterDeps) {}

  start(): void {
    this.deps.store.on(AGENT_LIFECYCLE_EVENT, this.listener);
  }

  stop(): void {
    this.deps.store.off(AGENT_LIFECYCLE_EVENT, this.listener);
    this.written.clear();
  }

  write(notice: AgentLifecycleNotice): void {
    const stored = this.deps.store.get(notice.workspacePath, notice.agentId);
    if (stored === undefined || stored.sessionId !== notice.sessionId) return;
    try {
      const agent = this.deps.agents.findByStateKey(notice.workspacePath, notice.agentId);
      if (agent === null || this.deps.definitionOf(agent)?.remembersRecord !== true) return;
      const terminalId = agent.terminalId;
      const process = stored.record === null ? null : this.deps.records.processOf(terminalId);
      const row = stored.record === null || process === null
        ? ''
        : [stored.sessionId, stored.record, process.pid, process.startTime].join('\0');
      if (this.written.get(terminalId) === row) return;
      if (row === '') this.deps.records.forget(terminalId);
      else this.deps.records.remember(terminalId, { sessionId: stored.sessionId, record: stored.record! }, process!);
      if (this.written.size >= 1_000) this.written.clear();
      this.written.set(terminalId, row);
    } catch (err) {
      this.deps.log('WARN', `conversation: could not remember agent ${notice.agentId}'s record for a restart: ${(err as Error).message}`);
    }
  }
}
