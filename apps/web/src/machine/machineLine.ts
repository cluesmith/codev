/**
 * Spec 2045 (R1): the Overview's one machine line, from what the page already reads: `/api/machine`
 * (what `afx machine` reads), Codev Cloud's status as the page header reads it, and the Peers panel's
 * own warnings (R14). Pure: no React, no DOM. Spec 2093: the load and memory are charted above it
 * (R6, `machineCharts.ts`, with the same thresholds), and the harnesses have a block of their own
 * (R7, `harnesses.ts`), so the line carries neither.
 *
 * Muted when all is well. A figure that needs attention is a warning **and** says in words what is
 * wrong (the architect's thresholds):
 *
 * - a volume under 10 GB free, or under 5% of its size: "Disk 4 GB free on /Volumes/x";
 * - Codev Cloud registered but disconnected: "Codev Cloud disconnected" (": auth failed" when the
 *   cloud refused its key, ": rate limited" when the service refuses its sign-ins for now, ": another
 *   Tower took this registration" when displaced); a flapping link: "Codev Cloud flapping: dropped 3
 *   times", whatever the state, as the page header's amber dot shows it;
 * - the Peers panel's: "this Tower's tunnel is down", "this Tower's clock may be off".
 *
 * A figure that cannot be read says "not known" (muted, not a warning). A failed read keeps the
 * last reading and says it is the last one.
 */

import { RATE_LIMITED_FAILURE } from '@cluesmith/codev-types';
import type { MachineStatus, MachineVolume, TunnelStatus } from '@cluesmith/codev-types';

const GB = 1024 ** 3;

/** The R1 thresholds: disk here; memory in the Machine charts (Spec 2093). */
export const MACHINE_THRESHOLDS = {
  diskFreeBytes: 10 * GB,
  diskFreeFraction: 0.05,
  memoryAvailableFraction: 0.1,
} as const;

export type MachineFigureTone = 'normal' | 'warning' | 'unknown';

export interface MachineFigure {
  key: string;
  /** What the line shows. */
  text: string;
  /** `warning`: needs attention (the warning colour, and words); `unknown`: "not known", muted. */
  tone: MachineFigureTone;
  /** More for its tooltip (a path, a reason); null when there is nothing more. */
  detail: string | null;
}

export interface MachinePeerWarnings {
  /** This Tower's own tunnel is down (the Peers panel's note). */
  tunnelDown: boolean;
  /** This Tower's clock may be out of range (the Peers panel's note). */
  clockSkew: boolean;
}

export interface MachineLineInput {
  /** The last good `/api/machine` reading and when it was taken (ISO 8601); null before the first. */
  reading: { machine: MachineStatus; readAt: string } | null;
  /** Why the latest read failed; null when it succeeded. */
  error: string | null;
  /** Codev Cloud's status as the page header reads it; null when the page has none (served through the cloud, or no tunnel). */
  cloud: Pick<TunnelStatus, 'registered' | 'state' | 'lastFailure' | 'flapping'> | null;
  /** The Peers panel's warnings; null when the panel has not read them (or is not shown). */
  peers: MachinePeerWarnings | null;
}

export interface MachineLine {
  figures: MachineFigure[];
  /** Whether any figure is a warning. */
  attention: boolean;
  /**
   * Said instead of, or after, the figures: "Reading the machine's status…", "The machine's status
   * is unavailable: <why>", or, after a failed read, the last reading's time and the failure.
   */
  note: { kind: 'reading' } | { kind: 'unavailable'; error: string } | { kind: 'last-reading'; readAt: string; error: string } | null;
}

/** "148 GB", "4 GB", "1.2 GB": whole units from 10 up, one decimal below, no trailing ".0". */
export function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const shown = value >= 10 || unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${shown} ${units[unit]}`;
}

function figure(key: string, text: string, tone: MachineFigureTone = 'normal', detail: string | null = null): MachineFigure {
  return { key, text, tone, detail };
}

/** Under 10 GB free (whatever its size), or under 5% of its size when that is known. */
function isLowVolume(v: MachineVolume): v is MachineVolume & { free: number } {
  if (v.free === null) return false;
  if (v.free < MACHINE_THRESHOLDS.diskFreeBytes) return true;
  return v.total !== null && v.free < v.total * MACHINE_THRESHOLDS.diskFreeFraction;
}

/** The lowest free disk; a low one, when any is, named with its path. */
function diskFigure(machine: MachineStatus): MachineFigure {
  const readable = machine.volumes.filter((v): v is MachineVolume & { free: number } => v.free !== null);
  if (readable.length === 0) {
    const reasons = machine.volumes.map((v) => v.reason).filter((r): r is string => r !== null);
    return figure('disk', 'Disk not known', 'unknown', reasons.length > 0 ? reasons.join('; ') : null);
  }
  const lowest = (volumes: Array<MachineVolume & { free: number }>) =>
    volumes.reduce((low, v) => (v.free < low.free ? v : low));
  const low = machine.volumes.filter(isLowVolume);
  if (low.length > 0) {
    const worst = lowest(low);
    const others = low.length - 1;
    return figure(
      'disk',
      `Disk ${formatSize(worst.free)} free on ${worst.path}`,
      'warning',
      others > 0 ? `${others} more volume${others === 1 ? '' : 's'} low on space` : null,
    );
  }
  const least = lowest(readable);
  return figure('disk', `Disk ${formatSize(least.free)} free`, 'normal', least.path);
}

/**
 * The states of a registered Tower's tunnel that warn. The others are silent here, as in the page
 * header: `connected` and `connecting` are well (unless the link flaps, below); `error` means the
 * status itself could not be read (the header shows nothing then either); `deregistered` arrives
 * with `registered: false` and the header's own Connect control.
 */
const CLOUD_TROUBLE: Partial<Record<TunnelStatus['state'], string>> = {
  disconnected: 'Codev Cloud disconnected',
  auth_failed: 'Codev Cloud disconnected: auth failed',
  displaced: 'Codev Cloud disconnected: another Tower took this registration',
};

/** The states a flap is told in, as the page header tells it (its own words for displaced and auth failed). */
const FLAP_SHOWN: ReadonlySet<TunnelStatus['state']> = new Set(['disconnected', 'connecting', 'connected']);

function cloudFigures(cloud: MachineLineInput['cloud']): MachineFigure[] {
  if (cloud === null || !cloud.registered) return [];
  // Issue #2193: rate limited and flapping are not states of their own, so they fell through to
  // plain "disconnected" (or to nothing). Rate limited first, as the Tower's notice puts it.
  if (cloud.state === 'disconnected' && cloud.lastFailure === RATE_LIMITED_FAILURE) {
    return [figure('cloud', 'Codev Cloud disconnected: rate limited', 'warning')];
  }
  if (cloud.flapping && FLAP_SHOWN.has(cloud.state)) {
    return [figure('cloud', `Codev Cloud flapping: dropped ${cloud.flapping.closes} times`, 'warning')];
  }
  const text = CLOUD_TROUBLE[cloud.state];
  return text === undefined ? [] : [figure('cloud', text, 'warning')];
}

function peerFigures(peers: MachinePeerWarnings | null): MachineFigure[] {
  if (peers === null) return [];
  const figures: MachineFigure[] = [];
  if (peers.tunnelDown) figures.push(figure('peers-tunnel', "this Tower's tunnel is down", 'warning'));
  if (peers.clockSkew) figures.push(figure('peers-clock', "this Tower's clock may be off", 'warning'));
  return figures;
}

export function buildMachineLine(input: MachineLineInput): MachineLine {
  const { reading, error } = input;
  if (reading === null) {
    return { figures: [], attention: false, note: error === null ? { kind: 'reading' } : { kind: 'unavailable', error } };
  }
  const { machine, readAt } = reading;
  const figures = [
    diskFigure(machine),
    figure('codev', `Codev ${machine.codevVersion}${machine.codevCommit === undefined ? '' : ` (${machine.codevCommit})`}`),
    ...cloudFigures(input.cloud),
    ...peerFigures(input.peers),
  ];
  return {
    figures,
    attention: figures.some((f) => f.tone === 'warning'),
    note: error === null ? null : { kind: 'last-reading', readAt, error },
  };
}
