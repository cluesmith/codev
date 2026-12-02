/**
 * Site status (Spec 2041): how the machine stands, in one answer. `GET /api/site` serves it,
 * `afx site [--json]` prints it, and the landing page's Machine tab shows it. It reports numbers,
 * not verdicts: judging "short of disk" is the Site Manager's job.
 *
 * Sizes are bytes. A figure that cannot be read is `null` with its reason beside it, never zero
 * and never omitted.
 */

import type { SiteManagerState } from './site-manager.js';

export interface SiteStatus {
  /** Load averages over 1, 5 and 15 minutes; null where the OS keeps none (Windows). */
  load: SiteLoad | null;
  /** Why `load` is null; null when it is set. */
  loadReason: string | null;
  /** Logical CPUs. */
  cpus: number;
  memory: SiteMemory;
  /**
   * Each volume that holds a known workspace or the agent-farm directory, listed once: volumes are
   * told apart by the device id of a path on them.
   */
  volumes: SiteVolume[];
  /** The workspaces Tower knows, as its landing page lists them. */
  workspaces: SiteWorkspace[];
  /** The installed Codev version (Tower's own). */
  codevVersion: string;
  /** Each harness the Site Manager may run, from `codev doctor`'s checks, refreshed in the background. */
  harnesses: SiteHarness[];
  /** The Site Manager's state, as `GET /api/site-manager` gives it. */
  siteManager: SiteManagerState;
}

export interface SiteLoad {
  one: number;
  five: number;
  fifteen: number;
}

export interface SiteMemory {
  /** Physical memory. */
  total: number;
  /**
   * Free memory as the OS reports it (`os.freemem()`). On macOS and Linux this leaves out memory
   * the OS would reclaim from caches, so it reads lower than what a new process could get.
   */
  free: number;
  /**
   * Resident memory of Tower's agents: each of this Tower's shellpers and its direct children (the
   * figure `/health` gives as `fleetRssKb`, in bytes). Null with `reason` when the process table
   * could not be read.
   */
  fleetRss: number | null;
  /** The part of `fleetRss` that belongs to each workspace's terminals; null with `fleetRss`. */
  byWorkspace: SiteWorkspaceMemory[] | null;
  /** Why `fleetRss` and `byWorkspace` are null; null when they are set. */
  reason: string | null;
}

export interface SiteWorkspaceMemory {
  /** The workspace's path. */
  workspace: string;
  rss: number;
}

export interface SiteVolume {
  /** The device id of the paths on it (`stat().dev`, as a decimal string); null with `reason`. */
  device: string | null;
  /** The path whose volume was read: the agent-farm directory or a workspace. */
  path: string;
  /** Space free to Tower's user; null with `reason`. */
  free: number | null;
  /** The volume's size; null with `reason`. */
  total: number | null;
  /** Why a figure above is null; null when all are set. */
  reason: string | null;
  /** Whether Tower's agent-farm directory is on it. */
  agentFarm: boolean;
  /** The paths of the known workspaces on it. */
  workspaces: string[];
}

export interface SiteWorkspace {
  path: string;
  name: string;
  /** Whether Tower holds any terminal for it now. */
  running: boolean;
  /** The agents Tower holds live terminals for now (not persisted rows). */
  agents: SiteAgent[];
  /**
   * git's `origin` URL with any userinfo removed (`https://host/…`, `host:path`), read from the
   * repository's config with no network call; null with `repositoryReason`.
   */
  repository: string | null;
  /** Why `repository` is null (no origin, not a git repository, unreadable); null when it is set. */
  repositoryReason: string | null;
}

export interface SiteAgent {
  kind: 'architect' | 'builder' | 'shell';
  /** Its tab id as Tower lists it (`architect`, `architect:<name>`, a builder id, `shell-1`), not a terminal id. */
  id: string;
  /** The architect's name, the builder's id, or the shell's label. */
  name: string;
}

export type SiteHarnessName = 'claude' | 'codex' | 'opencode';

export interface SiteHarness {
  name: SiteHarnessName;
  /** Whether its CLI is installed; null before the first check finishes. */
  installed: boolean | null;
  /** Whether its CLI reports a login; null when not checked (opencode, not installed) or unreadable. */
  signedIn: boolean | null;
  /** For a person: why a figure is null, or what the check said when one is false. */
  reason: string | null;
  /** When the result above was read (ISO 8601); null before the first check finishes. */
  checkedAt: string | null;
  /** The latest check's failure, when it failed: the result above is then the one before it. */
  error: string | null;
}
