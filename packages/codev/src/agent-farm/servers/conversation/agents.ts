/**
 * The agent behind a dashboard terminal, for the conversation view (Spec 2136, R2.1, R3.1).
 *
 * From a terminal id under a workspace: whether it is an architect's or a builder's terminal (a
 * shell is no agent's), the harness its agent runs by the mailbox's own identification (the running
 * command, then the launch script, then the configured harness; Issue #2083), the key the agent-state
 * store keys it by, the directory its terminal started in, and the session id it was launched with
 * (the architect's row, or the builder's `.builder-session-id`). The harness and the launch session
 * are remembered for `AGENT_MEMO_MS` per terminal, which keeps the launch-script and file reads off
 * the hot path (`/api/state` asks on every poll, whether the setting is on or off).
 *
 * Tower's registries and readers are passed in (`tower.ts` wires the real ones), so this holds no
 * module state of Tower's.
 */

import { join } from 'node:path';
import type { SessionIdentity } from '../agent-profile.js';
import type { WorkspaceTerminals } from '../tower-types.js';

/** How long a terminal's harness and launch session id are remembered. */
export const AGENT_MEMO_MS = 5_000;

/** A session id as a builder's launch loop pins it (the rule `readSessionActivity` reads it by). */
const LAUNCH_SESSION_ID = /^[A-Za-z0-9-]+$/;

/** The kinds of workspace agent the view is offered for: the ones this directory finds. */
export type WorkspaceAgentKind = 'architect' | 'builder';

/**
 * The kinds of agent the view is offered for. The Machine Manager (Spec 2245) is in no workspace:
 * only the machine-scope lookup (`machine-agent.ts`) builds it, never this directory.
 */
export type ConversationAgentKind = WorkspaceAgentKind | 'machine-manager';

/** The agent behind a terminal. */
export interface ConversationAgentInfo {
  kind: ConversationAgentKind;
  /** The architect's name, the builder's id as registered (the dashboard's tab id), or `machine-manager`. */
  id: string;
  terminalId: string;
  /**
   * The agent-state store's key: the normalized workspace path and the canonical agent id. For the
   * Machine Manager, `MACHINE_SCOPE_KEY` twice, a key only its machine-scope store holds.
   */
  stateKey: { workspacePath: string; agentId: string };
  /** `claude`, `codex` or `agy` by the mailbox's identification; null when it identifies none. */
  harness: string | null;
  /** The directory the agent's terminal started in: where Claude Code files its records for it. */
  cwd: string;
  /**
   * The harness session the agent was launched with, when Tower knows one: read on first ask, and
   * remembered as the harness is. Throws when it cannot be read (the architect's row, or a builder's
   * session file that exists but cannot be read).
   */
  launchSessionId(): string | null;
  /**
   * Issue #2252: true while Tower cannot tell which session the agent is in, so its launch session's
   * missing record means the conversation was not found, not that it has not begun. Only the Machine
   * Manager's lookup sets it.
   */
  sessionUndetermined?(): boolean;
}

/** What a terminal id names under a workspace. */
export type TerminalLookup =
  /** No live terminal of this workspace has that id. */
  | { found: false }
  /** A terminal of this workspace that is no agent's (a shell). */
  | { found: true; agent: null }
  | { found: true; agent: ConversationAgentInfo };

/** What the directory reads from Tower. */
export interface AgentDirectoryDeps<S extends SessionIdentity> {
  /** The workspace's terminal registry entry, without creating one. */
  entryOf(workspacePath: string): WorkspaceTerminals | undefined;
  /** Every workspace the registry holds terminals for, as it keys them. */
  workspaces(): Iterable<string>;
  /** The terminal's live session. */
  sessionOf(terminalId: string): S | undefined;
  /** The harness the mailbox identifies for a session (its profile's app), or null. */
  harnessOf(session: S, agent: { kind: WorkspaceAgentKind; scope: string; name: string }): string | null;
  /** The session id stored on the architect's row, or null. Throws when the row cannot be read. */
  architectSessionId(workspacePath: string, name: string): string | null;
  /** A file's text. Throws as `fs.readFileSync` does (ENOENT for a missing file). */
  readFile(path: string): string;
  /** The workspace path as the agent-state store keys it. */
  normalizeWorkspace(workspacePath: string): string;
  now?: () => number;
}

interface Remembered {
  harness: string | null;
  /** Undefined until first asked for. */
  launchSessionId?: string | null;
  expiresAt: number;
}

export class ConversationAgentDirectory<S extends SessionIdentity = SessionIdentity> {
  private readonly memo = new Map<string, Remembered>();
  /** When expired entries were last dropped from the memo (at most once per `AGENT_MEMO_MS`). */
  private sweptAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  /** Terminals whose harness could not be identified, warned about once until it can be again. */
  private readonly unidentified = new Set<string>();

  constructor(private readonly deps: AgentDirectoryDeps<S>) {
    this.now = deps.now ?? Date.now;
  }

  /** The agent behind `terminalId` under `workspacePath`. A terminal of another workspace is not found. */
  lookup(workspacePath: string, terminalId: string): TerminalLookup {
    const entry = this.deps.entryOf(workspacePath);
    if (entry === undefined) return { found: false };
    const named = this.agentNamed(entry, terminalId);
    if (named === null) {
      if (![...entry.shells.values()].includes(terminalId)) return { found: false };
      return this.deps.sessionOf(terminalId) === undefined ? { found: false } : { found: true, agent: null };
    }
    const session = this.deps.sessionOf(terminalId);
    if (session === undefined) return { found: false };
    const { kind, id } = named;
    const remembered = this.remembered(workspacePath, kind, id, terminalId, session);
    const agentId = kind === 'builder' ? id.toLowerCase() : id;
    return {
      found: true,
      agent: {
        kind,
        id,
        terminalId,
        stateKey: { workspacePath: this.deps.normalizeWorkspace(workspacePath), agentId },
        harness: remembered.harness,
        cwd: session.cwd,
        launchSessionId: () => {
          if (remembered.launchSessionId === undefined) {
            remembered.launchSessionId = kind === 'architect'
              ? this.deps.architectSessionId(workspacePath, id)
              : this.builderSessionId(session.cwd);
          }
          return remembered.launchSessionId;
        },
      },
    };
  }

  /**
   * The harness `/api/state` serves for an agent's terminal (R2.1, R2.4), whether the setting is on or
   * off: null for a terminal whose agent Tower identifies as none, and for one it cannot look at now.
   * An identification that throws is null too, with a warning (once per terminal, until it succeeds
   * again), so one agent's failure never fails the workspace's whole state.
   */
  servedHarness(workspacePath: string, terminalId: string, log: (level: 'WARN', message: string) => void): string | null {
    let lookup: TerminalLookup;
    try {
      lookup = this.lookup(workspacePath, terminalId);
    } catch (err) {
      if (!this.unidentified.has(terminalId)) {
        this.unidentified.add(terminalId);
        log('WARN', `conversation: the harness of terminal ${terminalId} could not be identified: ${err instanceof Error ? err.message : String(err)}`);
      }
      return null;
    }
    this.unidentified.delete(terminalId);
    return lookup.found && lookup.agent !== null ? lookup.agent.harness : null;
  }

  /**
   * The agent the agent-state store keys as (`workspacePath`, `agentId`), or null when no live
   * terminal is that agent's: a lifecycle report names its agent this way, and the live card marks
   * that agent's screen when its turn starts (R6.3). Compared by the store's key, as `lookup` builds it.
   */
  findByStateKey(workspacePath: string, agentId: string): ConversationAgentInfo | null {
    for (const workspace of this.deps.workspaces()) {
      if (this.deps.normalizeWorkspace(workspace) !== workspacePath) continue;
      const entry = this.deps.entryOf(workspace);
      if (entry === undefined) continue;
      for (const terminalId of [...entry.architects.values(), ...entry.builders.values()]) {
        const lookup = this.lookup(workspace, terminalId);
        if (lookup.found && lookup.agent !== null && lookup.agent.stateKey.agentId === agentId) return lookup.agent;
      }
    }
    return null;
  }

  /**
   * The agent behind `terminalId` in whichever workspace registers it, or null when none does as an
   * agent's (a shell, a terminal no workspace holds): for the terminal's own connection, which may come
   * by a route that names no workspace (Spec 2141, detail 6).
   */
  agentOfTerminal(terminalId: string): ConversationAgentInfo | null {
    for (const workspace of this.deps.workspaces()) {
      const entry = this.deps.entryOf(workspace);
      if (entry === undefined || this.agentNamed(entry, terminalId) === null) continue;
      const lookup = this.lookup(workspace, terminalId);
      return lookup.found ? lookup.agent : null;
    }
    return null;
  }

  /** Forget everything remembered (tests, and a terminal re-registered under the same id). */
  forget(): void {
    this.memo.clear();
  }

  /** Tests: how many terminals are remembered. */
  rememberedCount(): number {
    return this.memo.size;
  }

  private agentNamed(entry: WorkspaceTerminals, terminalId: string): { kind: WorkspaceAgentKind; id: string } | null {
    for (const [name, id] of entry.architects) if (id === terminalId) return { kind: 'architect', id: name };
    for (const [builderId, id] of entry.builders) if (id === terminalId) return { kind: 'builder', id: builderId };
    return null;
  }

  private remembered(workspacePath: string, kind: WorkspaceAgentKind, id: string, terminalId: string, session: S): Remembered {
    const key = `${workspacePath}\0${kind}\0${id}\0${terminalId}`;
    const held = this.memo.get(key);
    const now = this.now();
    if (held !== undefined && held.expiresAt > now) return held;
    // Entries are keyed by terminal, and terminals come and go: drop the expired ones (each would be
    // asked afresh anyway), so a long-lived Tower remembers only terminals looked at lately.
    if (now - this.sweptAt >= AGENT_MEMO_MS) {
      for (const [remembered, entry] of this.memo) if (entry.expiresAt <= now) this.memo.delete(remembered);
      this.sweptAt = now;
    }
    const fresh: Remembered = {
      harness: this.deps.harnessOf(session, { kind, scope: workspacePath, name: id }),
      expiresAt: now + AGENT_MEMO_MS,
    };
    this.memo.set(key, fresh);
    return fresh;
  }

  /** The session a builder's launch loop pinned in `<worktree>/.builder-session-id`, or null. */
  private builderSessionId(worktree: string): string | null {
    let text: string;
    try {
      text = this.deps.readFile(join(worktree, '.builder-session-id'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const id = text.trim();
    return LAUNCH_SESSION_ID.test(id) ? id : null;
  }
}
