/**
 * Issue #2274: an agent's stored session follows the conversation its harness is in.
 *
 * Claude Code goes on in another session without Tower launching anything: a compaction or a fork
 * continues the conversation in a new record, `/clear` starts one, a resume inside the session moves
 * to another. Each applied lifecycle report names the session the harness is in, but Tower holds
 * reported state in memory only. After a restart the conversation view follows, and a crash relaunch
 * resumes, the session stored for the agent: an architect's row, or the `.builder-session-id` a
 * builder's launch loop pins. Left at the launch session, both go back to a record that stopped
 * growing at the compaction, and the view never sees a line the person sends.
 *
 * So each applied report naming another session than the one stored writes it there, as #2252 does
 * for the Machine Manager's record. A builder's launch loop reads the file again before it resumes.
 * Under `CODEV_SKIP_RESUME` an architect's row names the fresh conversation a restart baked, and a
 * report from the harness still in the skipped one must not put it back: the row is left alone then.
 *
 * Only an id a launch can carry is written (`[A-Za-z0-9-]`, not starting with `-`), and only once the agent's own resume
 * can open it: its record is where Claude Code looks from the agent's working folder. A report can
 * name a session that is not the agent's. Claude Code's background daemon hosts a conversation moved
 * to it in a process with the daemon's environment, so its reports carry the identity of whichever
 * agent started the daemon. Recorded there, that session would send the other agent's next restart
 * to `--resume` a conversation its project does not hold. A record not written yet is tried again on
 * the next report. A row or file left stale by a Tower without this follows on the agent's next
 * applied report.
 */

import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_LIFECYCLE_EVENT, type AgentLifecycleNotice } from '../agent-state/store.js';
import type { ConversationAgentInfo } from './agents.js';
import type { ConversationLog } from './stream.js';

/** A session id as a launch takes it, and as `agents.ts` reads a builder's pinned one. */
// Never a leading '-': the id reaches `claude --resume` as an argument.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** The builder launch loop's file naming its conversation (`spawn-worktree.ts`). */
export const BUILDER_SESSION_FILE = '.builder-session-id';

export interface SessionFollowDeps {
  /** The workspace agent-state store: its applied reports. */
  store: { on(event: string, listener: (notice: AgentLifecycleNotice) => void): unknown; off(event: string, listener: (notice: AgentLifecycleNotice) => void): unknown };
  /** The agent a report's store key names, while its terminal is live. */
  agents: { findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null };
  /**
   * Whether the agent's harness has its sessions followed (Spec 2410, R4.7: its definition's
   * `sessionFollow`, Claude Code's only). Any other agent's reports are left alone, silently.
   */
  follows(agent: ConversationAgentInfo): boolean;
  /** The session on the architect's row, or null. */
  architectSessionId(workspacePath: string, name: string): string | null;
  setArchitectSessionId(workspacePath: string, name: string, sessionId: string): void;
  /** A file's text; throws ENOENT when it is not there. */
  readFile(path: string): string;
  /** Whether session `sessionId`'s record is where a resume from the agent's working folder looks. */
  resumable(agent: ConversationAgentInfo, sessionId: string): boolean;
  /** Write a file whole, so a reader never sees half of it. */
  writeFileAtomic?(path: string, text: string): void;
  skipResume(): boolean;
  log: ConversationLog;
}

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, path);
  } catch (err) {
    rmSync(temporary, { force: true });
    throw err;
  }
}

function builderSessionId(readFile: (path: string) => string, worktree: string): string | null {
  try {
    return readFile(join(worktree, BUILDER_SESSION_FILE)).trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export class SessionFollow {
  /** Per store key, the session last found stored: a report naming it again reads nothing. */
  private readonly stored = new Map<string, string>();
  /** Per store key, the last session logged as not the agent's own: logged once. */
  private readonly foreign = new Map<string, string>();
  private readonly listener = (notice: AgentLifecycleNotice): void => this.follow(notice);

  constructor(private readonly deps: SessionFollowDeps) {}

  start(): void {
    this.deps.store.on(AGENT_LIFECYCLE_EVENT, this.listener);
  }

  stop(): void {
    this.deps.store.off(AGENT_LIFECYCLE_EVENT, this.listener);
    this.stored.clear();
    this.foreign.clear();
  }

  /** One applied report: store the session it names when the agent's stored one is another. */
  follow(notice: AgentLifecycleNotice): void {
    const key = `${notice.workspacePath}\0${notice.agentId}`;
    const sessionId = notice.sessionId;
    if (this.stored.get(key) === sessionId || !SESSION_ID.test(sessionId)) return;
    let agent: ConversationAgentInfo | null;
    try {
      agent = this.deps.agents.findByStateKey(notice.workspacePath, notice.agentId);
    } catch (err) {
      this.deps.log('WARN', `Could not find agent ${notice.agentId} to record its conversation: ${(err as Error).message}`);
      return;
    }
    if (agent === null || (agent.kind !== 'architect' && agent.kind !== 'builder') || !this.deps.follows(agent)) return;
    try {
      if (!this.deps.resumable(agent, sessionId)) {
        if (this.foreign.get(key) !== sessionId) {
          this.foreign.set(key, sessionId);
          this.deps.log('INFO', `Not recording conversation ${sessionId.slice(0, 8)}… for ${agent.kind} ${agent.id}: no record of it where the agent's resume looks (not written yet, or not this agent's)`);
        }
        return;
      }
      if (agent.kind === 'architect') {
        if (this.deps.skipResume()) return;
        const workspacePath = agent.stateKey.workspacePath;
        if (this.deps.architectSessionId(workspacePath, agent.id) !== sessionId) {
          this.deps.setArchitectSessionId(workspacePath, agent.id, sessionId);
          this.deps.log('INFO', `Architect '${agent.id}' is in conversation ${sessionId.slice(0, 8)}… now; recorded`);
        }
      } else if (agent.kind === 'builder') {
        if (builderSessionId(this.deps.readFile, agent.cwd) !== sessionId) {
          (this.deps.writeFileAtomic ?? writeAtomic)(join(agent.cwd, BUILDER_SESSION_FILE), `${sessionId}\n`);
          this.deps.log('INFO', `Builder ${agent.id} is in conversation ${sessionId.slice(0, 8)}… now; recorded`);
        }
      }
    } catch (err) {
      this.deps.log('WARN', `Could not record conversation ${sessionId.slice(0, 8)}… for ${agent.kind} ${agent.id}: ${(err as Error).message}`);
      return;
    }
    this.stored.set(key, sessionId);
  }
}
