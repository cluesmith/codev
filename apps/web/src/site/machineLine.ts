/**
 * Spec 2045 (R1): the Overview's one machine line, from what the page already reads: `/api/site`
 * (what `afx site` reads), Codev Cloud's status as the page header reads it, and the Peers panel's
 * own warnings (R14). Pure: no React, no DOM.
 *
 * Muted when all is well. A figure that needs attention is a warning **and** says in words what is
 * wrong (the architect's thresholds):
 *
 * - a volume under 10 GB free, or under 5% of its size: "Disk 4 GB free on /Volumes/x";
 * - memory available under 10% of total: "Memory 1.2 GB available of 32 GB";
 * - 1-minute load above the CPU count: "Load 22.1 of 18 CPUs";
 * - a harness installed but signed out: "codex signed out";
 * - Codev Cloud registered but disconnected: "Codev Cloud disconnected" (": auth failed" when the
 *   cloud refused its key);
 * - the Peers panel's: "this Tower's tunnel is down", "this Tower's clock may be off".
 *
 * A figure that cannot be read says "not known" (muted, not a warning). Harnesses not installed are
 * left out; when no harness has been checked (a test Tower, or before Tower's first check) the line
 * says "not checked". A failed read keeps the last reading and says it is the last one.
 */

import type { SiteHarness, SiteStatus, SiteVolume, TunnelStatus } from '@cluesmith/codev-types';

const GB = 1024 ** 3;

/** The R1 thresholds. */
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
  /** The last good `/api/site` reading and when it was taken (ISO 8601); null before the first. */
  reading: { site: SiteStatus; readAt: string } | null;
  /** Why the latest read failed; null when it succeeded. */
  error: string | null;
  /** Codev Cloud's status as the page header reads it; null when the page has none (served through the cloud, or no tunnel). */
  cloud: Pick<TunnelStatus, 'registered' | 'state'> | null;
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

function loadFigure(site: SiteStatus): MachineFigure {
  if (site.load === null) return figure('load', 'Load not known', 'unknown', site.loadReason);
  const text = `Load ${site.load.one.toFixed(1)} of ${site.cpus} CPUs`;
  return figure('load', text, site.load.one > site.cpus ? 'warning' : 'normal');
}

function memoryFigure(site: SiteStatus): MachineFigure {
  const { available, total, availableReason } = site.memory;
  if (available === null) return figure('memory', 'Memory not known', 'unknown', availableReason);
  if (available < total * MACHINE_THRESHOLDS.memoryAvailableFraction) {
    return figure('memory', `Memory ${formatSize(available)} available of ${formatSize(total)}`, 'warning');
  }
  return figure('memory', `Memory ${formatSize(available)} available`);
}

/** Under 10 GB free (whatever its size), or under 5% of its size when that is known. */
function isLowVolume(v: SiteVolume): v is SiteVolume & { free: number } {
  if (v.free === null) return false;
  if (v.free < MACHINE_THRESHOLDS.diskFreeBytes) return true;
  return v.total !== null && v.free < v.total * MACHINE_THRESHOLDS.diskFreeFraction;
}

/** The lowest free disk; a low one, when any is, named with its path. */
function diskFigure(site: SiteStatus): MachineFigure {
  const readable = site.volumes.filter((v): v is SiteVolume & { free: number } => v.free !== null);
  if (readable.length === 0) {
    const reasons = site.volumes.map((v) => v.reason).filter((r): r is string => r !== null);
    return figure('disk', 'Disk not known', 'unknown', reasons.length > 0 ? reasons.join('; ') : null);
  }
  const lowest = (volumes: Array<SiteVolume & { free: number }>) =>
    volumes.reduce((low, v) => (v.free < low.free ? v : low));
  const low = site.volumes.filter(isLowVolume);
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

/** The signed-in harnesses as one figure; each signed out as a warning; logins not known, muted. */
function harnessFigures(harnesses: readonly SiteHarness[]): MachineFigure[] {
  if (harnesses.length > 0 && harnesses.every((h) => h.installed === null)) {
    return [figure('harnesses', 'Harnesses not checked', 'unknown', harnesses[0].reason)];
  }
  // Harnesses not installed are left out, every one of them included (R1).
  const installed = harnesses.filter((h) => h.installed === true);
  const figures: MachineFigure[] = [];
  const signedIn = installed.filter((h) => h.signedIn === true).map((h) => h.name);
  if (signedIn.length > 0) figures.push(figure('harnesses', `Harnesses ${signedIn.join(', ')} signed in`));
  for (const h of installed) {
    if (h.signedIn === false) figures.push(figure(`harness-${h.name}`, `${h.name} signed out`, 'warning', h.reason));
    else if (h.signedIn === null) figures.push(figure(`harness-${h.name}`, `${h.name} sign-in not known`, 'unknown', h.reason));
  }
  // One not checked yet beside checked ones: whether it is installed cannot be read (R1: "not known").
  for (const h of harnesses) {
    if (h.installed === null) figures.push(figure(`harness-${h.name}`, `${h.name} not known`, 'unknown', h.reason));
  }
  return figures;
}

/**
 * The states of a registered Tower's tunnel that warn. The others are silent here, as in the page
 * header: `connected` and `connecting` are well; `error` means the status itself could not be read
 * (the header shows nothing then either); `deregistered` arrives with `registered: false` and the
 * header's own Connect control.
 */
const CLOUD_TROUBLE: Partial<Record<TunnelStatus['state'], string>> = {
  disconnected: 'Codev Cloud disconnected',
  auth_failed: 'Codev Cloud disconnected: auth failed',
};

function cloudFigures(cloud: MachineLineInput['cloud']): MachineFigure[] {
  if (cloud === null || !cloud.registered) return [];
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
  const { site, readAt } = reading;
  const figures = [
    loadFigure(site),
    memoryFigure(site),
    diskFigure(site),
    figure('codev', `Codev ${site.codevVersion}`),
    ...harnessFigures(site.harnesses),
    ...cloudFigures(input.cloud),
    ...peerFigures(input.peers),
  ];
  return {
    figures,
    attention: figures.some((f) => f.tone === 'warning'),
    note: error === null ? null : { kind: 'last-reading', readAt, error },
  };
}
