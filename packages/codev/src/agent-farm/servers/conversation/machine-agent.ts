/**
 * The Machine Manager behind a terminal, for its conversation view (Spec 2245).
 *
 * The Machine Manager belongs to no workspace (Spec 2041): its terminal is in no workspace's registry,
 * so the workspace directory (`agents.ts`) never finds it, and must not. This lookup finds it and
 * nothing else: the live Machine Manager's terminal is the Machine Manager, any other terminal (a
 * workspace agent's, a shell on the machine, an exited Machine Manager's) is not found. It answers the
 * three questions the conversation pieces ask of a directory (`lookup`, `findByStateKey`,
 * `agentOfTerminal`), so the stream, the entries route, the live cards and the interrupt watch run on
 * it unchanged, each given the machine-scope store beside it.
 *
 * The harness and the launch session are remembered for `AGENT_MEMO_MS`, as the workspace directory
 * remembers them, for the same reason: `/api/state`-style polling must not read the launch script or
 * the database on every ask.
 */

import type { SessionIdentity } from '../agent-profile.js';
import { MACHINE_SCOPE_KEY } from '../agent-state/machine-scope.js';
import { AGENT_MEMO_MS, type ConversationAgentInfo, type TerminalLookup } from './agents.js';

/** The Machine Manager's id as its conversation stream names it (`hello.agent.id`). */
export const MACHINE_MANAGER_AGENT_ID = 'machine-manager';

/** What the lookup reads from Tower. */
export interface MachineAgentDeps<S extends SessionIdentity> {
  /** The live Machine Manager's terminal id; null while it is not live, or on a Tower that runs none. */
  liveTerminalId(): string | null;
  /** The terminal's live session. */
  sessionOf(terminalId: string): S | undefined;
  /** The harness the mailbox identifies for the Machine Manager's session (its profile's app), or null. */
  harnessOf(session: S): string | null;
  /** The session id on the Machine Manager's record, or null. Throws when the record cannot be read. */
  recordSessionId(): string | null;
  /** Issue #2252: whether Tower cannot tell which conversation the Machine Manager is in. */
  conversationUndetermined?(): boolean;
  now?: () => number;
}

interface Remembered {
  terminalId: string;
  harness: string | null;
  /** Undefined until first asked for. */
  launchSessionId?: string | null;
  expiresAt: number;
}

export class MachineManagerAgentLookup<S extends SessionIdentity = SessionIdentity> {
  /** One Machine Manager, so at most one terminal remembered. */
  private memo: Remembered | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: MachineAgentDeps<S>) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * The Machine Manager when `terminalId` is its live terminal; any other terminal is not found. The
   * first argument is the reused handlers' scope, which names no workspace here and is not read.
   */
  lookup(_scope: string, terminalId: string): TerminalLookup {
    const agent = this.agentOfTerminal(terminalId);
    return agent === null ? { found: false } : { found: true, agent };
  }

  /** The live Machine Manager, when the key is the machine-scope store's; null for any other key. */
  findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null {
    if (workspacePath !== MACHINE_SCOPE_KEY || agentId !== MACHINE_SCOPE_KEY) return null;
    const terminalId = this.deps.liveTerminalId();
    return terminalId === null ? null : this.agentOfTerminal(terminalId);
  }

  /** The Machine Manager when `terminalId` is its live terminal, else null. */
  agentOfTerminal(terminalId: string): ConversationAgentInfo | null {
    const live = this.deps.liveTerminalId();
    if (live === null || live !== terminalId) return null;
    const session = this.deps.sessionOf(terminalId);
    if (session === undefined) return null;
    const remembered = this.remembered(terminalId, session);
    return {
      kind: 'machine-manager',
      id: MACHINE_MANAGER_AGENT_ID,
      terminalId,
      stateKey: { workspacePath: MACHINE_SCOPE_KEY, agentId: MACHINE_SCOPE_KEY },
      harness: remembered.harness,
      cwd: session.cwd,
      launchSessionId: () => {
        if (remembered.launchSessionId === undefined) remembered.launchSessionId = this.deps.recordSessionId();
        return remembered.launchSessionId;
      },
      sessionUndetermined: () => this.deps.conversationUndetermined?.() ?? false,
    };
  }

  /** Forget what is remembered (tests). */
  forget(): void {
    this.memo = null;
  }

  private remembered(terminalId: string, session: S): Remembered {
    const now = this.now();
    if (this.memo !== null && this.memo.terminalId === terminalId && this.memo.expiresAt > now) return this.memo;
    this.memo = { terminalId, harness: this.deps.harnessOf(session), expiresAt: now + AGENT_MEMO_MS };
    return this.memo;
  }
}
