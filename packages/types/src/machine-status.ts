/**
 * Machine status (Spec 2041): how the machine stands, in one answer. `GET /api/machine` serves it,
 * `afx machine [--json]` prints it, and the landing page's Machine tab shows it. It reports numbers,
 * not verdicts: judging "short of disk" is the Machine Manager's job.
 *
 * Sizes are bytes. A figure that cannot be read is `null` with its reason beside it, never zero
 * and never omitted. The one exception (Issue #2156): a stopped workspace's figures are not read,
 * so they are null with null reasons (see {@link MachineWorkspace}).
 */

import type { MachineManagerState } from './machine-manager.js';

export interface MachineStatus {
  /** Load averages over 1, 5 and 15 minutes; null where the OS keeps none (Windows). */
  load: MachineLoad | null;
  /** Why `load` is null; null when it is set. */
  loadReason: string | null;
  /** Logical CPUs. */
  cpus: number;
  memory: MachineMemory;
  /**
   * Each volume that holds a running workspace or the agent-farm directory, listed once: volumes
   * are told apart by the device id of a path on them.
   */
  volumes: MachineVolume[];
  /** The workspaces Tower knows, as its landing page lists them. */
  workspaces: MachineWorkspace[];
  /** The running Tower's Codev version. */
  codevVersion: string;
  /**
   * #2322: the commit the running Tower was built from, as every page shows it beside the version:
   * the short commit, with `+ uncommitted changes` when it had some, or `commit not recorded`.
   * Absent from an older Tower.
   */
  codevCommit?: string;
  /** Each harness the Machine Manager may run, from `codev doctor`'s checks, refreshed in the background. */
  harnesses: MachineHarness[];
  /** The Machine Manager's state, as `GET /api/machine-manager` gives it. */
  machineManager: MachineManagerState;
}

export interface MachineLoad {
  one: number;
  five: number;
  fifteen: number;
}

export interface MachineMemory {
  /** Physical memory. */
  total: number;
  /**
   * The headline: memory available to new work, as the platform reckons it. Null with
   * `availableReason` when it cannot be read, and then never replaced by `free`.
   * - macOS: the kernel's memory-status level (`kern.memorystatus_level`, the percentage
   *   `memory_pressure` reports as free) of `total`.
   * - Linux: `process.availableMemory()`: `MemAvailable` from `/proc/meminfo`, or, for a process in
   *   a memory-limited cgroup, the room left under that limit.
   * - Windows: `process.availableMemory()`: available physical memory (`GlobalMemoryStatusEx`,
   *   Task Manager's "Available").
   */
  available: number | null;
  /** How `available` was measured, in words (on macOS, with the level read). */
  availableBasis: string;
  /** Why `available` is null; null when it is set. */
  availableReason: string | null;
  /**
   * `os.freemem()`, a detail and never the headline. On macOS it counts free pages only, which
   * macOS keeps low by design, so it reads as a machine out of memory when it is not. On Linux it
   * is `MemAvailable`; on Windows, available physical memory.
   */
  free: number;
  /**
   * Resident memory of Tower's agents: each of this Tower's shellpers and its direct children (the
   * figure `/health` gives as `fleetRssKb`, in bytes). Null with `reason` when the process table
   * could not be read.
   */
  fleetRss: number | null;
  /** The part of `fleetRss` that belongs to each workspace's terminals; null with `fleetRss`. */
  byWorkspace: MachineWorkspaceMemory[] | null;
  /** Why `fleetRss` and `byWorkspace` are null; null when they are set. */
  reason: string | null;
}

export interface MachineWorkspaceMemory {
  /** The workspace's path. */
  workspace: string;
  rss: number;
}

export interface MachineVolume {
  /** The device id of the paths on it (`stat().dev`, as a decimal string); null with `reason`. */
  device: string | null;
  /** The path whose volume was read: the agent-farm directory or a running workspace. */
  path: string;
  /** Space free to Tower's user; null with `reason`. */
  free: number | null;
  /** The volume's size; null with `reason`. */
  total: number | null;
  /** Why a figure above is null; null when all are set. */
  reason: string | null;
  /** Whether Tower's agent-farm directory is on it. */
  agentFarm: boolean;
  /**
   * The paths of the running workspaces on it. Issue #2156: a stopped workspace's path is not read,
   * so it is on no volume, and a volume only stopped workspaces are on is not reported.
   */
  workspaces: string[];
}

/**
 * Issue #2156: Tower serves information only on running workspaces. A stopped one is listed (path,
 * name, `running: false`, no agents) so it can be started, and nothing of it is read: its
 * `repository`, `repositoryReason`, `decisionsFile`, `openDecisions`, `openRequests` and
 * `decisionsReason` are all null, the reasons included.
 */
export interface MachineWorkspace {
  path: string;
  name: string;
  /** Whether Tower holds any terminal for it now. */
  running: boolean;
  /** The agents Tower holds live terminals for now (not persisted rows). */
  agents: MachineAgent[];
  /**
   * git's `origin` URL with any userinfo removed (`https://host/…`, `host:path`), read from the
   * repository's config with no network call; null with `repositoryReason`, or for a stopped
   * workspace (not read).
   */
  repository: string | null;
  /**
   * Why `repository` is null (no origin, not a git repository, unreadable); null when it is set, and
   * for a stopped workspace.
   */
  repositoryReason: string | null;
  /**
   * Spec 2045: whether it has a Decisions file (`dashboard.decisionsFile`, by default
   * `codev/state/pending-decisions.md`) at its configured path; null when that cannot be told (an
   * invalid configured path, an unreadable directory, not a local path), and for a stopped workspace
   * (not read).
   */
  decisionsFile: boolean | null;
  /**
   * Spec 2045: what waits on the owner there: its unruled items under `## Open`, as the Decisions
   * tab's parser reads them, and (Spec 2269) its open requests that are answered; null when there is
   * no file or it cannot be read, and for a stopped workspace.
   */
  openDecisions: number | null;
  /**
   * Issue #2437: the ids of the items its Decisions file holds outside `## Open` and `## Ruled`, which
   * `openDecisions` does not count and the Attention tab does not show; absent with none, for a stopped
   * workspace, and from an older Tower. Another Tower's `machine` read does not carry it.
   */
  outsideOpen?: string[];
  /**
   * Issue #2295: its open requests (Spec 2269), counted whatever its Decisions file; null when they
   * cannot be read, and for a stopped workspace (not read). An older Tower omits it.
   */
  openRequests?: MachineRequestCounts | null;
  /**
   * Spec 2045: why `decisionsFile`, `openDecisions` or `openRequests` is null; null when all are set,
   * and for a stopped workspace.
   */
  decisionsReason: string | null;
}

/** Issue #2295: a workspace's open requests, by whose turn it is. A request is in exactly one of the two. */
export interface MachineRequestCounts {
  /** Answered, or never received (dismissed): they wait on the owner. `openDecisions`, where it is a number, has them in it already. */
  waiting: number;
  /** An architect is still answering them, or they are on their way to one, so nothing of them waits on the owner. */
  responding: number;
}

export interface MachineAgent {
  kind: 'architect' | 'builder' | 'shell';
  /** Its tab id as Tower lists it (`architect`, `architect:<name>`, a builder id, `shell-1`), not a terminal id. */
  id: string;
  /** The architect's name, the builder's id, or the shell's label. */
  name: string;
  /**
   * Spec 2045: for a builder, the architect recorded as its spawner (the builders table); null for
   * architects, shells, and a builder with none recorded.
   */
  spawnedByArchitect: string | null;
  /**
   * Issue #1897: true when its live session runs on a session process (shellper) started before
   * Issue #2234's fix, which can cut a large draw short on its way to Tower; only a new terminal
   * replaces it (relaunching the app inside the same terminal keeps the process). An older Tower
   * omits it, which a reader takes as false.
   */
  predatesOutputFix: boolean;
}

/** Spec 2093 (R8): `gemini` is the Antigravity CLI (`agy`), the gemini consult lane's harness. */
export type MachineHarnessName = 'claude' | 'codex' | 'gemini' | 'opencode';

export interface MachineHarness {
  name: MachineHarnessName;
  /** Whether its CLI is installed; null before the first check finishes. */
  installed: boolean | null;
  /**
   * Whether its CLI reports a login; null when not checked (opencode, not installed) or unreadable.
   * Gemini's (Spec 2093 R8): Tower's latest `agy usage` run, else the consult lane's cached verdict
   * (its age in `reason`), else null.
   */
  signedIn: boolean | null;
  /**
   * Spec 2093 (R7e): the plan its sign-in reports; null when the check reads none. Claude's is named
   * by Codev from `claude auth status --json` (`Ultra`, `Max`, `Pro`; a value Codev does not know as
   * reported, #2270); the others' as the harness names it.
   */
  plan: string | null;
  /** For a person: why a figure is null, or what the check said when one is false. */
  reason: string | null;
  /** When the result above was read (ISO 8601); null before the first check finishes. */
  checkedAt: string | null;
  /** The latest check's failure, when it failed: the result above is then the one before it. */
  error: string | null;
}
