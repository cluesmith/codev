/**
 * Spec 2045: what the Tower page hands the Machine view through `codevMachineManagerPane.machine.update`,
 * and what the view does through the page (`host`). The page keeps its one event stream, its
 * status poll and its `/api/machine` reading; the view keeps its two machine reads (`machineReads.ts`).
 */

import type { MachineManagerState, MachineStatus, TunnelStatus } from '@cluesmith/codev-types';
import type { MachinePeerWarnings } from './machineLine.js';
import type { ItemAddress } from './openItem.js';
import { isMachineStatus } from './reportShapes.js';

/** Tower's answer to a launch, as `POST api/launch` gives it. */
export interface WorkspaceLaunch {
  /** Whether Tower adopted the directory first (added Codev's files to it). */
  adopted?: boolean;
  /** The workspace's key as Tower's reports list it (its real path), whatever spelling was sent. */
  workspacePath?: string;
}

/** What the view asks of the page. */
export interface MachineViewHost {
  /**
   * Open the Codev IDE on `folder` in another tab: the page's own `openIde`, which keeps the
   * key-gated cookie mint (and the cloud's direct path) in one place.
   */
  openIde(folder: string): void;
  /**
   * Launch the workspace at `path` (`POST api/launch`): the Start of a stopped one, and the Workspaces
   * tab's Add (Issue #2061). Resolves with Tower's answer; rejects with the reason it refused.
   */
  startWorkspace(path: string): Promise<WorkspaceLaunch>;
  /**
   * Stop the running workspace at `path` (`POST api/stop`), after the row's confirmation (Issue
   * #2061). Resolves once Tower has answered that it stopped it; rejects with the reason it refused.
   */
  stopWorkspace(path: string): Promise<void>;
  /**
   * Show the page's tab `id`, with the focus on it: `machine` from the machine line's "Machine
   * details", and `decisions`, `workspaces` or `machine` from the Overview's headings and rows.
   */
  selectTab(id: string): void;
  /**
   * What the Attention tab's label carries (Issue #2060): the open decisions' count ("3"), with the stuck
   * chip ("2 stuck", Spec 2294) and the responding chip ("1 responding", Issue #2295) beside it; null for
   * nothing. Called whenever one changes.
   */
  showTabCounts(counts: { decisions: string | null; stuck: string | null; responding: string | null }): void;
  /**
   * Spec 2294: show the Machine Manager, with its terminal: a stuck Machine Manager's Open. Where the page
   * gives its row (Issue #2376), the page its row opens.
   */
  showMachineManager(): void;
  /**
   * The view could not be drawn and is gone (R19b): the page shows its own fallback, the escape
   * hatch, with `reason`. Called at most once, after `mount` has returned (React reports such a
   * failure on its own schedule, so it never reaches the page's try/catch around `mount`).
   */
  showFallback(reason: string): void;
}

/**
 * Issue #2376: the Machine Manager's row, first in the Workspaces tree, as a host that shows the Machine
 * Manager on a page of its own gives it: its state, and that page, which the row opens in another tab.
 */
export interface MachineManagerRow {
  /** Its state as the host last read it (`/api/status`'s `machineManager`); null before the first read. */
  state: MachineManagerState | null;
  /** The page showing it at full size. */
  href: string;
}

export interface MachineViewInput {
  /** The last good `/api/machine` reading and when it was taken (ISO 8601); null before the first. */
  reading: { machine: MachineStatus; readAt: string } | null;
  /** Why the latest `/api/machine` read failed; null when it succeeded. */
  readError: string | null;
  /** Codev Cloud's status as the page header reads it; null when the page has none. */
  cloud: Pick<TunnelStatus, 'registered' | 'state' | 'lastFailure' | 'flapping'> | null;
  /** The Peers panel's warnings; null when it has not read them (or is not shown). */
  peers: MachinePeerWarnings | null;
  /** Whether one of the view's tabs (Overview, Decisions, Workspaces) is selected and can be seen. */
  shown: boolean;
  /**
   * The page's selected tab: `overview`, `decisions`, `workspaces` or `machine`. The decisions are read
   * more often while Overview or Decisions is shown (R4), and a visit from the Overview ends when
   * another tab is selected.
   */
  tab: string | null;
  /**
   * Whether the page's event stream is connected; null while not known. With it down and the
   * latest machine read reaching nothing, the view says once that Tower cannot be reached (R13a).
   */
  streamConnected: boolean | null;
  /**
   * Spec 2296: the item a notification led to, which the view opens once for each `seq`; null before the
   * first. The page selects the Attention tab before it hands this over.
   */
  openItem: (ItemAddress & { seq: number }) | null;
  /**
   * Issue #2376: the Machine Manager's row in the Workspaces tree, and where the tab's texts that name it
   * link to; null for none, while the page shows the Machine Manager beside the tabs.
   */
  machineManager: MachineManagerRow | null;
}

export const INITIAL_MACHINE_INPUT: MachineViewInput = {
  reading: null,
  readError: null,
  cloud: null,
  peers: null,
  shown: false,
  tab: 'overview',
  streamConnected: null,
  openItem: null,
  machineManager: null,
};

export interface MachineInputStore {
  get(): MachineViewInput;
  /** Merge `patch` into what the page last handed over; a malformed reading is taken as a failed read. */
  update(patch: Partial<MachineViewInput>): void;
  subscribe(listener: () => void): () => void;
}

const INPUT_KEYS = new Set<string>(Object.keys(INITIAL_MACHINE_INPUT));

/** What the machine line says of a reading that is not `/api/machine`'s contract, as of a failed machine read. */
export const MALFORMED_READING = "Tower's answer was not in the expected form";

/**
 * A reading whose machine is not the contract, or whose time is not a time, is a failed read: the
 * view keeps the last good reading and says why the latest failed, as for any failed read (R13a),
 * so one bad figure cannot throw inside the view.
 */
function checkReading(patch: Partial<MachineViewInput>): Partial<MachineViewInput> {
  if (!('reading' in patch) || patch.reading === null) return patch;
  const reading: unknown = patch.reading;
  const good = reading !== null && typeof reading === 'object'
    && isMachineStatus((reading as { machine?: unknown }).machine)
    && typeof (reading as { readAt?: unknown }).readAt === 'string'
    && !Number.isNaN(Date.parse((reading as { readAt: string }).readAt));
  if (good) return patch;
  const rest: Partial<MachineViewInput> = { ...patch, readError: MALFORMED_READING };
  delete rest.reading;
  return rest;
}

export function createMachineInputStore(): MachineInputStore {
  let current = INITIAL_MACHINE_INPUT;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    update(patch) {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new TypeError('The Machine view takes an object of what changed');
      }
      const unknown = Object.keys(patch).filter((key) => !INPUT_KEYS.has(key));
      if (unknown.length > 0) throw new TypeError(`The Machine view does not take ${unknown.join(', ')}`);
      current = { ...current, ...checkReading(patch) };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
