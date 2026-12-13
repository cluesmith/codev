/**
 * Shared types for tower server modules.
 * Spec 0105: Tower Server Decomposition
 */

import type http from 'node:http';
import type { WebSocketServer } from 'ws';
import type Database from 'better-sqlite3';
import type { TerminalType } from '@cluesmith/codev-sdk/tower-client';
import type { AgentLaunchFields } from '@cluesmith/codev-types';
import type { TerminalManager } from '../../terminal/pty-manager.js';
import type { SessionManager } from '../../terminal/session-manager.js';
import type { TunnelClient } from '../lib/tunnel-client.js';
import type { FileTab } from '../utils/file-tabs.js';
import type { WorkspaceKeyedMap } from './tower-terminals.js';
/**
 * Shared context passed to all tower modules.
 * The orchestrator (tower-server.ts) owns lifecycle — it creates
 * dependencies in startup order and tears them down in gracefulShutdown.
 */
export interface TowerContext {
  port: number;
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  terminalManager: TerminalManager;
  shellperManager: SessionManager | null;
  workspaceTerminals: WorkspaceKeyedMap<WorkspaceTerminals>;
  db: () => Database.Database;
  broadcastNotification: (n: { type: string; title: string; body: string; workspace?: string }) => void;
  tunnelClient: TunnelClient | null;
  knownWorkspaces: Set<string>;
  server: http.Server;
  terminalWss: WebSocketServer;
}

/**
 * Tracks terminals belonging to a workspace.
 *
 * Spec 755: `architects` is a name-keyed collection (name → terminalId).
 * Single-architect workspaces hold one entry with name `'main'`. The plural
 * keyed access pattern catches accidental singleton-style code at the type
 * level rather than at runtime.
 */
export interface WorkspaceTerminals {
  architects: Map<string, string>;
  builders: Map<string, string>;
  shells: Map<string, string>;
  fileTabs: Map<string, FileTab>;
}

/** SSE client connection for push notifications */
export interface SSEClient {
  res: http.ServerResponse;
  id: string;
  connectedAt: number;
  /** Bugfix #1124: per-client jitter for max-age eviction (ms, range [-JITTER, +JITTER]) */
  maxAgeJitterMs?: number;
}

/** Rate limiting entry for activation requests */
export interface RateLimitEntry {
  count: number;
  windowStart: number;
}

/**
 * Terminal entry returned to tower UI. `'file'` is a UI-only file-tab pseudo-terminal. Spec 2178
 * (R7): an `architect` entry also carries its launch fields.
 */
export interface TerminalEntry extends AgentLaunchFields {
  type: TerminalType | 'file';
  id: string;
  label: string;
  url: string;
  active: boolean;
  /**
   * Spec 786 Phase 5: when `type === 'architect'`, the architect's stable name
   * (`'main'` or a sibling). Enables consumers like `afx status` to enumerate
   * architects without parsing the `id`. Older clients ignore this field.
   */
  architectName?: string;
  /**
   * Spec 786 Phase 5: live process ID from Tower's in-memory `PtySession`
   * (only meaningful for architect entries; not persisted in `state.db`).
   */
  pid?: number;
  /**
   * Spec 786 Phase 5: port assigned to the architect terminal, if any.
   */
  port?: number;
  /**
   * Spec 786 Phase 5: the actual PtySession id backing this terminal. For
   * builders/shells the `id` field already IS the session id; for architects
   * the `id` field carries the tab identifier (`'architect'` or
   * `'architect:<name>'`) per Spec 761's deep-link convention, so the
   * underlying session id is exposed separately here. `afx status` displays
   * this so users can correlate architect entries with terminal-attach flows.
   */
  terminalId?: string;
}

/** Instance status returned to tower UI */
export interface InstanceStatus {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
  proxyUrl: string;
  architectUrl: string;
  terminals: TerminalEntry[];
  lastUsed?: string;
}

/**
 * The shellper identity columns of a terminal_sessions row (Spec 1658): the id the
 * shellper was created with, and its per-session pipe secret (Windows only).
 */
export interface ShellperRowAuth {
  sessionId: string | null;
  secret: string | null;
}

/**
 * SQLite terminal session row shape.
 * Note: dev PTYs (`type: 'dev'`) are intentionally never written here — see
 * the runtime filter in tower-routes.ts that gates shellper persistence.
 */
export interface DbTerminalSession {
  id: string;
  /** NULL is machine scope: the Machine Manager's terminal (Spec 2041), or a machine shell's (Spec 2225). */
  workspace_path: string | null;
  type: TerminalType;
  role_id: string | null;
  pid: number | null;
  shellper_socket: string | null;
  shellper_pid: number | null;
  /** When the recorded process started, epoch ms: the shellper, or the terminal's own where it has none (#2221). */
  shellper_start_time: number | null;
  label: string | null;
  cwd: string | null;
  command: string | null;
  /** The id the shellper was created with; null on pre-v19 rows (Spec 1658). */
  shellper_session_id: string | null;
  /** Per-session pipe secret; Windows only, null on POSIX (Spec 1658). */
  shellper_secret: string | null;
  created_at: string;
}

/** A terminal-session row that belongs to a workspace. */
export type DbWorkspaceTerminalSession = DbTerminalSession & { workspace_path: string };

/**
 * Spec 2041: whether a row belongs to a workspace. A NULL `workspace_path` is machine scope, the
 * Machine Manager's terminal or a machine shell's (Spec 2225), which no workspace-keyed code path may
 * treat as a workspace.
 */
export function isWorkspaceSession(row: DbTerminalSession): row is DbWorkspaceTerminalSession {
  return row.workspace_path !== null;
}

/** Whether a row is the Machine Manager's terminal (Spec 2041). */
export function isMachineManagerSession(row: DbTerminalSession): boolean {
  return row.workspace_path === null && row.type === 'machine-manager';
}

/** Whether a row is a shell on the machine: a shell of no workspace (Spec 2225). */
export function isMachineShellSession(row: DbTerminalSession): boolean {
  return row.workspace_path === null && row.type === 'shell';
}
