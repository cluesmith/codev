/**
 * Machine status (Spec 2041): how the machine stands, for `GET /api/machine`, `afx machine` and the landing
 * page's Machine tab. One answer: load and CPUs, memory with fleet RSS by workspace, disk per
 * volume, the workspaces with their live agents, repositories and open decisions (Spec 2045), the
 * Codev version, the harnesses' install and sign-in state (Gemini's since Spec 2093), and the Machine
 * Manager's state.
 *
 * Everything on the request path is a quick read: the process table (as `/health` reads it),
 * `statfs`, git config files, and a `stat` of each Decisions file (a changed one is read and
 * parsed). The harness checks start CLIs and can take seconds each, so they never run on the
 * request path: `HarnessRefresher` runs them in the background, at Tower's start and then every
 * 10 minutes, and the route reads its last results.
 *
 * Numbers, not verdicts. A figure that cannot be read is null with its reason beside it.
 *
 * Issue #2156: Tower serves information only on running workspaces. A stopped one is listed so it
 * can be started, and nothing of it is read: not its Decisions file (whose read loads its config),
 * not its git origin, not its volume.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  MachineAgent,
  MachineHarness,
  MachineHarnessName,
  MachineManagerState,
  MachineRequestCounts,
  MachineStatus,
  MachineVolume,
  MachineWorkspace,
} from '@cluesmith/codev-types';
import { CHECKED_HARNESSES, checkHarness } from '../../lib/harness-checks.js';
import { isUnderTest } from '../../lib/test-env.js';
import { isWindows } from '../../lib/platform.js';
import { isShellperInScope, type ProcessLine } from '../../terminal/shellper-cmdline.js';
import { version as codevVersion } from '../../version.js';
import { describeCommit, runningBuild } from '../../lib/build-info.js';
import { AGENT_FARM_DIR } from '../lib/tower-client.js';
import { getGlobalDb } from '../db/index.js';
import { readOriginUrl, type OriginRead } from '../utils/git-origin.js';
import { availableMemoryBasis, machineAvailableMemoryDeps, readAvailableMemory, type AvailableMemory } from './available-memory.js';
import { listProcessCensus, type ProcessCensusEntry } from './process-census.js';
import { getInstances } from './tower-instances.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { getMachineManagerStatus } from './machine-manager.js';
import { assertOneReadEach, machineWorkspaceDecisions, towerOnIce, towerRequestCounts, towerRunningDecisions } from './machine-decisions.js';
import type { DecisionsFileRead } from './decisions/parse-cache.js';
import { builderRoleId, loadStoredBuilderIdentities, type StoredBuilderIdentity } from './overview.js';
import type { TerminalEntry } from './tower-types.js';
import {
  AGY_NOT_CHECKED_UNDER_TEST,
  checkGeminiHarness,
  pinnedAgyBin,
  resolveAgyBin,
  type HarnessCheckResult,
} from './quota/gemini-harness.js';
import { towerQuotaReaders } from './quota/index.js';
import { resolveUsageHome } from './quota/usage-home.js';

// ============================================================================
// Fleet memory
// ============================================================================

/** The resident memory of Tower's agents, from one process-table snapshot. */
export interface FleetMemory {
  /** This Tower's shellpers. */
  shellperPids: Set<number>;
  /** Every one of them and its direct children, in KB. */
  fleetRssKb: number;
  /** The part of `fleetRssKb` under the shellpers of each workspace's terminals, in KB. */
  byWorkspaceKb: Map<string, number>;
}

/**
 * Sum the RSS of this Tower's shellpers and their direct children (Issue #1227's fleet figure),
 * and split it by the workspace each shellper's terminal belongs to. A shellper of no workspace
 * (the Machine Manager's, or one Tower no longer tracks) counts toward the fleet only. Pure.
 */
export function fleetMemory(
  census: readonly ProcessCensusEntry[],
  isTowerShellper: (entry: ProcessLine) => boolean,
  workspaceOfShellper: ReadonlyMap<number, string>,
): FleetMemory {
  const shellperPids = new Set<number>();
  const byWorkspaceKb = new Map<string, number>();
  let fleetRssKb = 0;
  const add = (pid: number, rssKb: number) => {
    fleetRssKb += rssKb;
    const workspace = workspaceOfShellper.get(pid);
    if (workspace !== undefined) byWorkspaceKb.set(workspace, (byWorkspaceKb.get(workspace) ?? 0) + rssKb);
  };
  for (const entry of census) {
    if (isTowerShellper(entry)) {
      shellperPids.add(entry.pid);
      add(entry.pid, entry.rssKb);
    }
  }
  for (const entry of census) {
    if (shellperPids.has(entry.ppid)) add(entry.ppid, entry.rssKb);
  }
  return { shellperPids, fleetRssKb, byWorkspaceKb };
}

/** Whether a process is a shellper of the Tower whose socket directory is `socketDir`. */
export function isTowerShellper(entry: ProcessLine, socketDir: string): boolean {
  return isShellperInScope(entry, socketDir);
}

// ============================================================================
// Reading the status
// ============================================================================

/** A workspace as Tower lists it (the fields of `InstanceStatus` machine status reads). */
export interface MachineWorkspaceSource {
  workspacePath: string;
  workspaceName: string;
  running: boolean;
  terminals: TerminalEntry[];
}

/** What machine status reads, so tests can stand in for the machine. */
export interface MachineStatusSources {
  /** `os.loadavg()`. */
  loadavg(): number[];
  /** Why the OS keeps no load averages, or null when it does. */
  loadUnavailable: string | null;
  cpus(): number;
  totalmem(): number;
  freemem(): number;
  /** Memory available to new work, as the platform reckons it; throws when it cannot be read. */
  availableMemory(): Promise<AvailableMemory>;
  /** How `availableMemory` measures, for when it cannot be read. */
  availableMemoryBasis: string;
  /** The fleet's memory; throws when the process table or Tower's records cannot be read. */
  fleet(): Promise<FleetMemory>;
  workspaces(): Promise<MachineWorkspaceSource[]>;
  agentFarmDir: string;
  /** The device id of the volume `p` is on (`stat().dev`). */
  device(p: string): Promise<string>;
  /** Free and total bytes of the volume `p` is on. */
  statfs(p: string): Promise<{ free: number; total: number }>;
  /** Asked only for a running workspace (Issue #2156). */
  origin(workspacePath: string): Promise<OriginRead>;
  /**
   * Spec 2045: each of `workspacePaths`' Decisions file, in order, from the parse cache the
   * decisions read shares; never rejects for one workspace's file (its answer carries the reason).
   * Asked only for the running workspaces (Issue #2156).
   */
  decisions(workspacePaths: readonly string[]): Promise<DecisionsFileRead[]>;
  /**
   * The workspace's open requests (Spec 2269): those waiting on the owner, which its count of open
   * decisions adds, and those an architect is still answering (Issue #2295). Asked only for a running
   * workspace; throws when they cannot be read.
   */
  requestCounts(workspacePath: string): MachineRequestCounts;
  /** Spec 2496: the ids of its items on ice now; throws when they cannot be read. */
  onIce(workspacePath: string): ReadonlySet<string>;
  /**
   * Spec 2045: the architect recorded as each of the workspace's builders' spawner, by the
   * builder's lowercased role id (its terminal's id); a builder with none recorded is absent.
   * Read only for a workspace with a builder terminal.
   */
  builderOwners(workspacePath: string): ReadonlyMap<string, string>;
  /**
   * Issue #1897: whether the live session behind `terminal`, one of `workspacePath`'s, runs on a
   * session process older than Issue #2234's fix. Optional: a source without it marks none.
   */
  predatesOutputFix?(workspacePath: string, terminal: TerminalEntry): boolean;
  codevVersion: string;
  codevCommit: string;
  harnesses(): MachineHarness[];
  machineManager(): MachineManagerState;
}

const AGENT_KINDS: ReadonlySet<string> = new Set(['architect', 'builder', 'shell']);

function agentsOf(
  terminals: readonly TerminalEntry[],
  owners: () => ReadonlyMap<string, string>,
  predatesOutputFix: (terminal: TerminalEntry) => boolean = () => false,
): MachineAgent[] {
  let byRoleId: ReadonlyMap<string, string> | null = null;
  return terminals
    .filter((t) => AGENT_KINDS.has(t.type))
    .map((t) => {
      let spawnedByArchitect: string | null = null;
      if (t.type === 'builder') {
        byRoleId ??= owners();
        spawnedByArchitect = byRoleId.get(t.id.toLowerCase()) ?? null;
      }
      return {
        kind: t.type as MachineAgent['kind'],
        id: t.id,
        name: t.type === 'architect' ? (t.architectName ?? t.label) : t.label,
        spawnedByArchitect,
        predatesOutputFix: predatesOutputFix(t),
      };
    });
}

/**
 * Each stored builder's recorded spawner, by its lowercased role id, derived as the overview's
 * discovery derives it (`builderRoleId`), so it matches the builder's terminal id.
 */
export function builderOwnersOf(stored: ReadonlyMap<string, StoredBuilderIdentity>): Map<string, string> {
  const owners = new Map<string, string>();
  for (const [worktree, identity] of stored) {
    if (identity.spawnedByArchitect === null) continue;
    const roleId = builderRoleId(identity.roleId, path.basename(worktree));
    if (roleId !== null) owners.set(roleId, identity.spawnedByArchitect);
  }
  return owners;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Each volume holding the agent-farm directory or one of `workspacePaths` (the running workspaces),
 * once. Paths are grouped by device id; a path whose device cannot be read gets an entry of its own
 * with the reason.
 */
async function readVolumes(sources: MachineStatusSources, workspacePaths: readonly string[]): Promise<MachineVolume[]> {
  const targets = [
    { path: sources.agentFarmDir, workspace: null as string | null },
    ...workspacePaths.filter((p) => path.isAbsolute(p)).map((p) => ({ path: p, workspace: p as string | null })),
  ];
  const devices = await Promise.all(targets.map(async (t) => {
    try {
      return { device: await sources.device(t.path), error: null };
    } catch (err) {
      return { device: null, error: message(err) };
    }
  }));

  const volumes: MachineVolume[] = [];
  const byDevice = new Map<string, MachineVolume>();
  targets.forEach((target, i) => {
    const { device, error } = devices[i];
    let volume = device === null ? undefined : byDevice.get(device);
    if (!volume) {
      volume = {
        device,
        path: target.path,
        free: null,
        total: null,
        reason: device === null ? `could not read the device of ${target.path}: ${error}` : null,
        agentFarm: false,
        workspaces: [],
      };
      volumes.push(volume);
      if (device !== null) byDevice.set(device, volume);
    }
    if (target.workspace === null) volume.agentFarm = true;
    else volume.workspaces.push(target.workspace);
  });

  await Promise.all(volumes.filter((v) => v.device !== null).map(async (volume) => {
    try {
      const { free, total } = await sources.statfs(volume.path);
      volume.free = free;
      volume.total = total;
    } catch (err) {
      volume.reason = `could not read the free space of ${volume.path}: ${message(err)}`;
    }
  }));
  return volumes;
}

/** What the report carries for a stopped workspace's own figures (Issue #2156): nothing of it is read. */
const NOT_READ_WHILE_STOPPED = {
  repository: null,
  repositoryReason: null,
  decisionsFile: null,
  openDecisions: null,
  openRequests: null,
  decisionsReason: null,
} as const satisfies Pick<MachineWorkspace, 'repository' | 'repositoryReason' | 'decisionsFile' | 'openDecisions' | 'openRequests' | 'decisionsReason'>;

/** Read the machine's status. Never throws for an unreadable figure: it is null with a reason. */
export async function readMachineStatus(sources: MachineStatusSources): Promise<MachineStatus> {
  const [workspaceList, fleet, available] = await Promise.all([
    sources.workspaces(),
    sources.fleet().then((value) => ({ value, error: null }), (err: unknown) => ({ value: null, error: message(err) })),
    sources.availableMemory().then((value) => ({ value, error: null }), (err: unknown) => ({ value: null, error: message(err) })),
  ]);

  const running = workspaceList.filter((w) => w.running);
  const runningPaths = running.map((w) => w.workspacePath);
  const [volumes, origins, decisions] = await Promise.all([
    readVolumes(sources, runningPaths),
    Promise.all(running.map((w) => (path.isAbsolute(w.workspacePath)
      ? sources.origin(w.workspacePath)
      : Promise.resolve<OriginRead>({ url: null, reason: 'not a local path' })))),
    sources.decisions(runningPaths),
  ]);
  assertOneReadEach(decisions, running.length);

  // `origins` and `decisions` are in `running`'s order, which is the list's order without the stopped.
  let nextRead = 0;
  const workspaces: MachineWorkspace[] = workspaceList.map((w) => {
    const listed = {
      path: w.workspacePath,
      name: w.workspaceName,
      running: w.running,
      agents: agentsOf(
        w.terminals,
        () => sources.builderOwners(w.workspacePath),
        (t) => sources.predatesOutputFix?.(w.workspacePath, t) === true,
      ),
    };
    if (!w.running) return { ...listed, ...NOT_READ_WHILE_STOPPED };
    const i = nextRead++;
    return {
      ...listed,
      repository: origins[i].url,
      repositoryReason: origins[i].reason,
      ...machineWorkspaceDecisions(decisions[i], () => sources.requestCounts(w.workspacePath), () => sources.onIce(w.workspacePath)),
    };
  });

  const load = sources.loadUnavailable === null ? sources.loadavg() : null;
  return {
    load: load === null ? null : { one: load[0], five: load[1], fifteen: load[2] },
    loadReason: sources.loadUnavailable,
    cpus: sources.cpus(),
    memory: {
      total: sources.totalmem(),
      available: available.value === null ? null : available.value.bytes,
      availableBasis: available.value === null ? sources.availableMemoryBasis : available.value.basis,
      availableReason: available.error === null ? null : `could not read the memory available: ${available.error}`,
      free: sources.freemem(),
      fleetRss: fleet.value === null ? null : fleet.value.fleetRssKb * 1024,
      byWorkspace: fleet.value === null
        ? null
        : [...fleet.value.byWorkspaceKb]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([workspace, kb]) => ({ workspace, rss: kb * 1024 })),
      reason: fleet.error === null ? null : `could not read the process table: ${fleet.error}`,
    },
    volumes,
    workspaces,
    codevVersion: sources.codevVersion,
    codevCommit: sources.codevCommit,
    harnesses: sources.harnesses(),
    machineManager: sources.machineManager(),
  };
}

/**
 * The shellper pid of each workspace terminal Tower has a record of. A machine-scope terminal (the
 * Machine Manager, a machine shell) is in no workspace's figure, only the machine's.
 */
export function workspaceShellpers(): Map<number, string> {
  const rows = getGlobalDb()
    .prepare('SELECT shellper_pid, workspace_path FROM terminal_sessions WHERE shellper_pid IS NOT NULL AND workspace_path IS NOT NULL')
    .all() as Array<{ shellper_pid: number; workspace_path: string }>;
  return new Map(rows.map((row) => [row.shellper_pid, row.workspace_path]));
}

/** The machine and this Tower, as machine status reads them. */
/**
 * Issue #1897: the live binding for {@link MachineStatusSources.predatesOutputFix}: the terminal
 * Tower's registry holds for that agent, and whether its session's process predates #2234's fix.
 */
function towerPredatesOutputFix(workspacePath: string, terminal: TerminalEntry): boolean {
  const entry = getWorkspaceTerminals().get(workspaceKey(workspacePath));
  if (!entry) return false;
  const terminalId =
    terminal.type === 'architect'
      ? entry.architects.get(terminal.architectName ?? terminal.label)
      : terminal.type === 'builder'
        ? entry.builders.get(terminal.id)
        : terminal.type === 'shell'
          ? entry.shells.get(terminal.id)
          : undefined;
  if (terminalId === undefined) return false;
  return getTerminalManager().getSession(terminalId)?.predatesOutputFix === true;
}

export function towerMachineStatusSources(shellperSocketDir: () => string | null): MachineStatusSources {
  return {
    loadavg: () => os.loadavg(),
    loadUnavailable: isWindows() ? 'Windows keeps no load averages' : null,
    cpus: () => os.availableParallelism(),
    totalmem: () => os.totalmem(),
    freemem: () => os.freemem(),
    availableMemory: () => readAvailableMemory(machineAvailableMemoryDeps(os.totalmem())),
    availableMemoryBasis: availableMemoryBasis(process.platform),
    fleet: async () => {
      const socketDir = shellperSocketDir();
      if (socketDir === null) throw new Error("Tower's shellper manager is not running");
      const census = await listProcessCensus();
      return fleetMemory(census, (entry) => isTowerShellper(entry, socketDir), workspaceShellpers());
    },
    workspaces: () => getInstances(),
    agentFarmDir: AGENT_FARM_DIR,
    device: async (p) => (await fs.stat(p, { bigint: true })).dev.toString(),
    statfs: async (p) => {
      const s = await fs.statfs(p);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    },
    origin: (workspacePath) => readOriginUrl(workspacePath),
    decisions: (workspacePaths) => towerRunningDecisions(workspacePaths),
    requestCounts: (workspacePath) => towerRequestCounts(workspacePath),
    onIce: (workspacePath) => towerOnIce(workspacePath),
    builderOwners: (workspacePath) => builderOwnersOf(loadStoredBuilderIdentities(workspacePath)),
    predatesOutputFix: towerPredatesOutputFix,
    codevVersion,
    codevCommit: describeCommit(runningBuild),
    harnesses: () => harnessSnapshot(),
    machineManager: () => getMachineManagerStatus(),
  };
}

// ============================================================================
// Harness checks, refreshed off the request path
// ============================================================================

/** How often Tower re-runs the harness checks. */
export const HARNESS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The harnesses Tower reports on (Spec 2093 R8): the shared CLI checks' (`CHECKED_HARNESSES`, which
 * `codev doctor` shares) and Gemini, whose check is Tower's own (`checkGeminiHarness`).
 */
export const MACHINE_HARNESSES: readonly MachineHarnessName[] = [...CHECKED_HARNESSES, 'gemini'];

/**
 * A directory of stub CLIs a test Tower checks instead of the machine's own (see
 * `towerHarnessCheckEnv`). It becomes the checks' whole PATH, so on POSIX it holds `which` too.
 */
export const TOWER_HARNESS_PATH_ENV = 'CODEV_TOWER_HARNESS_PATH';

export interface HarnessRefresherOptions {
  /** One harness's checks. */
  check: (name: MachineHarnessName) => Promise<HarnessCheckResult>;
  /** Set when the checks must not run at all: every harness reports it as its reason. */
  disabledReason?: string | null;
  intervalMs?: number;
  now?: () => Date;
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}

const NOT_CHECKED_YET = 'not checked yet: Tower checks its harnesses when it starts and every 10 minutes';

/**
 * Runs the harness checks once when started, then every `intervalMs` on an unref'd timer, and
 * keeps the latest result of each. A check that fails keeps its harness's previous result and
 * records the error beside it. A refresh still running when the timer fires is not doubled.
 * `snapshot()` only reads: it never starts a check.
 */
export class HarnessRefresher {
  private readonly results = new Map<MachineHarnessName, MachineHarness>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  private readonly inFlightByName = new Map<MachineHarnessName, Promise<void>>();

  constructor(private readonly options: HarnessRefresherOptions) {
    const reason = options.disabledReason ?? NOT_CHECKED_YET;
    for (const name of MACHINE_HARNESSES) {
      this.results.set(name, { name, installed: null, signedIn: null, plan: null, reason, checkedAt: null, error: null });
    }
  }

  start(): void {
    if (this.timer || this.options.disabledReason) return;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, this.options.intervalMs ?? HARNESS_REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run every check now, unless a run is already going; resolves when it ends. */
  refresh(): Promise<void> {
    if (!this.inFlight) {
      this.inFlight = Promise.all(MACHINE_HARNESSES.map((name) => this.refreshHarness(name)))
        .then(() => undefined)
        .finally(() => { this.inFlight = null; });
    }
    return this.inFlight;
  }

  /**
   * Re-check one harness now (Spec 2104 S2: the sign-in gate re-checks a signed-out harness every
   * 30 s, and awaits a harness's first check before it decides a start). A check of it already
   * running is shared, not doubled; the 10-minute cycle is unchanged. When the checks are turned
   * off it runs nothing and resolves at once, so the harness stays not checked.
   */
  refreshHarness(name: MachineHarnessName): Promise<void> {
    if (this.options.disabledReason) return Promise.resolve();
    let running = this.inFlightByName.get(name);
    if (!running) {
      running = this.refreshOne(name).finally(() => { this.inFlightByName.delete(name); });
      this.inFlightByName.set(name, running);
    }
    return running;
  }

  private async refreshOne(name: MachineHarnessName): Promise<void> {
    const now = this.options.now ?? (() => new Date());
    try {
      const result = await this.options.check(name);
      this.results.set(name, { ...result, checkedAt: now().toISOString(), error: null });
    } catch (err) {
      const error = message(err);
      this.options.log?.('WARN', `Harness check for ${name} failed: ${error}`);
      const previous = this.results.get(name)!;
      this.results.set(name, previous.checkedAt === null
        ? { ...previous, reason: `the check failed: ${error}`, error }
        : { ...previous, error });
    }
  }

  snapshot(): MachineHarness[] {
    return MACHINE_HARNESSES.map((name) => ({ ...this.results.get(name)! }));
  }
}

/**
 * The environment Tower's harness checks run in: its own. Under a test, a Tower never runs the
 * machine's real harness CLIs (as the #1323 guards keep suites off the real claude and agy): the
 * checks run only against the stub CLIs a test names in `CODEV_TOWER_HARNESS_PATH`, and without
 * one they are reported as not checked.
 */
export function towerHarnessCheckEnv(env: NodeJS.ProcessEnv = process.env): { env: NodeJS.ProcessEnv } | { disabledReason: string } {
  if (!isUnderTest()) return { env };
  const stubs = env[TOWER_HARNESS_PATH_ENV];
  if (!stubs) {
    return {
      disabledReason: `not checked: under a test, Tower runs no harness CLI unless ${TOWER_HARNESS_PATH_ENV} names stub CLIs`,
    };
  }
  return { env: { ...env, PATH: stubs } };
}

/**
 * Tower's Gemini check (Spec 2093 R8). Under a test, or with a fixture usage home, agy is only the
 * `CODEV_AGY_BIN` pin, and without one the row is not checked; otherwise the consult lane's resolver.
 * Signed in comes from Tower's quota readers (its own `agy usage`, else the consult lane's verdict
 * in the home's cache); under a test without a fixture home no verdict is read, so it is not known.
 */
export function towerGeminiCheck(env: NodeJS.ProcessEnv = process.env): Promise<HarnessCheckResult> {
  const home = resolveUsageHome(env);
  const pinnedOnly = isUnderTest() || home.kind !== 'real';
  const quota = home.kind === 'off' ? null : towerQuotaReaders(home.paths);
  return checkGeminiHarness({
    notCheckedReason: pinnedOnly && !env.CODEV_AGY_BIN ? AGY_NOT_CHECKED_UNDER_TEST : null,
    now: () => Date.now(),
    agyBin: pinnedOnly ? () => pinnedAgyBin(env) : resolveAgyBin,
    signIn: (bin) => (quota === null ? { signedIn: null, source: null, at: null } : quota.agy.signIn(bin)),
  });
}

/**
 * Tower's refresher: the shared checks, with claude's auth mode read from the home directory (so
 * machine config decides it, whatever Tower's cwd) and every CLI run in Tower's environment; and
 * Tower's own Gemini check, which `checkHarness` does not know.
 */
export function createTowerHarnessRefresher(log?: HarnessRefresherOptions['log']): HarnessRefresher {
  const settings = towerHarnessCheckEnv();
  if ('disabledReason' in settings) {
    return new HarnessRefresher({ check: () => Promise.reject(new Error(settings.disabledReason)), disabledReason: settings.disabledReason, log });
  }
  const root = os.homedir();
  return new HarnessRefresher({
    check: (name) => (name === 'gemini' ? towerGeminiCheck() : checkHarness(name, { root, env: settings.env })),
    log,
  });
}

let towerRefresher: HarnessRefresher | null = null;

/** Start Tower's harness refresher (after it listens); never awaited, never throws. */
export function startHarnessRefresher(log?: HarnessRefresherOptions['log']): void {
  if (towerRefresher) return;
  towerRefresher = createTowerHarnessRefresher(log);
  towerRefresher.start();
}

/** Stop it (Tower's shutdown). */
export function stopHarnessRefresher(): void {
  towerRefresher?.stop();
  towerRefresher = null;
}

/**
 * Re-check one harness on Tower's refresher now (Spec 2104 S2); resolves at once when Tower has no
 * refresher running, which leaves the harness not checked.
 */
export function refreshTowerHarness(name: MachineHarnessName): Promise<void> {
  return towerRefresher?.refreshHarness(name) ?? Promise.resolve();
}

/** The harnesses as last checked; each "not checked yet" before the refresher's first run. */
export function harnessSnapshot(): MachineHarness[] {
  if (towerRefresher) return towerRefresher.snapshot();
  return MACHINE_HARNESSES.map((name) => ({ name, installed: null, signedIn: null, plan: null, reason: NOT_CHECKED_YET, checkedAt: null, error: null }));
}
