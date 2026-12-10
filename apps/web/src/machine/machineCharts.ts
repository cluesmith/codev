/**
 * Spec 2093 (R6): the Overview's two Machine charts, from the usage read's load history. Pure: no
 * React, no DOM; `LoadChart.tsx` draws what this decides.
 *
 * - **Load · 24 h**: the 1-minute load's 5-minute peaks, against the CPU count (a dashed reference
 *   line), in the warning colour where the load is above it (the machine line's old threshold).
 *   Where the OS keeps no load average (Windows) the chart is replaced by Tower's reason.
 * - **Memory in use · 24 h**: memory in use against the total (the reference line), in the warning
 *   colour where less than 10% is available (the machine line's old threshold).
 *
 * Each is a fixed 24 h axis ending at the read's own time (Tower's clock, so a page in another time
 * zone or on a skewed clock places the samples where Tower took them), with ticks every 6 h on the
 * viewer's clock and the latest value at its right end. Each bucket is drawn as a step across its
 * five minutes, at its peak: a run of steps breaks where a bucket is missing (Tower was not running,
 * or the machine slept) or its figure could not be read. "since <time>" says the history starts
 * inside the window (Tower restarted). Each chart has a text equivalent for assistive technology.
 */

import type { MachineLoadHistory, MachineUsageReport } from '@cluesmith/codev-types';
import { formatSize, MACHINE_THRESHOLDS } from './machineLine.js';
import type { OverviewNote } from './overview.js';
import { ABSENT_READ_REASON, readProblem, readProblemText } from './machineReads.js';
import type { ReadSnapshot } from './machineReads.js';

/** The axis's span. */
export const CHART_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The time ticks' spacing, on the viewer's clock. */
export const CHART_TICK_HOURS = 6;
/**
 * The drawing's proportions (`LoadChart.tsx`): the axis is this many units wide, and its labels are
 * 10 units high, about 6.2 units a character (generous for digits and "AM"/"PM").
 */
export const CHART_AXIS_UNITS = 276;
const LABEL_CHAR_UNITS = 6.2;
/** The least space kept between a tick's label and "now". */
const LABEL_GAP_UNITS = 6;

/**
 * Whether a tick's label, centred on it, ends clear of "now", which ends at the axis's end. The
 * clearance follows the label: "18:00" needs about 3½ hours, "6:00 PM" or "12:00 AM" about 4.
 */
function clearOfNow(at: number, label: string, start: number, end: number): boolean {
  const msPerUnit = (end - start) / CHART_AXIS_UNITS;
  const reach = (label.length * LABEL_CHAR_UNITS) / 2 + LABEL_GAP_UNITS + 'now'.length * LABEL_CHAR_UNITS;
  return at + reach * msPerUnit <= end;
}

export type ChartTone = 'normal' | 'warning';

/** One bucket's peak, held across its span on the axis (epoch ms, clipped to the axis). */
export interface ChartStep {
  start: number;
  end: number;
  value: number;
}

/** Steps with no gap between them and one tone. */
export interface ChartRun {
  tone: ChartTone;
  steps: ChartStep[];
  /** The value of the step just before this run when it is of the other tone, so the two join; else null. */
  joinFrom: number | null;
}

export interface ChartTick {
  at: number;
  label: string;
  /**
   * How the label sits on its tick: `start` (running right) in the axis's first hour, where a
   * centred label would run off its left end; `end` for "now"; `middle` otherwise.
   */
  anchor: 'start' | 'middle' | 'end';
}

export interface MachineChart {
  key: 'load' | 'memory';
  /** "Load · 24 h". */
  title: string;
  /** The axis, epoch ms: 24 h ending at the read's time. */
  start: number;
  end: number;
  /** Every 6 h on the viewer's clock, then "now" at the end. */
  ticks: ChartTick[];
  /** The value at the chart's top: at least the reference, and at least the highest step. */
  top: number;
  /** The dashed line: the CPU count, or the memory total. */
  reference: { value: number; label: string; name: string };
  runs: ChartRun[];
  /** The latest sample's value, labelled at the line's end; null when it has none. */
  latest: { value: number; label: string } | null;
  /** "since 09:12": the history starts inside the axis; null when it covers it, or has not started. */
  since: string | null;
  /** The text equivalent: "Load now 6.2 of 18 CPUs; peak 14.1 at 11:20". */
  text: string;
  /** Said in place of the chart (Windows' load); null when the chart is drawn. */
  unavailable: string | null;
}

type FormatTime = (epochMs: number) => string;

/**
 * Whether a label running right from its tick (anchored at `start`) ends clear of the next tick's
 * centred label, by the same width rule as `clearOfNow` (#2097: on a 12-hour clock "12:00 PM" two
 * minutes into the axis reached "06:00 PM").
 */
function clearOfNext(first: ChartTick, next: ChartTick, start: number, end: number): boolean {
  const msPerUnit = (end - start) / CHART_AXIS_UNITS;
  const firstEnds = first.at + first.label.length * LABEL_CHAR_UNITS * msPerUnit;
  const nextStarts = next.at - ((next.label.length * LABEL_CHAR_UNITS) / 2) * msPerUnit;
  return firstEnds + LABEL_GAP_UNITS * msPerUnit <= nextStarts;
}

/**
 * The 6-hourly ticks inside the axis, on the viewer's clock, then "now", each with how its label is
 * anchored. A tick whose label would meet "now"'s is left out, and so is a tick in the axis's first
 * hour whose label would reach the next one's.
 */
export function chartTicks(start: number, end: number, formatTime: FormatTime): ChartTick[] {
  const ticks: ChartTick[] = [];
  const at = new Date(start);
  at.setMinutes(0, 0, 0);
  if (at.getTime() < start) at.setHours(at.getHours() + 1);
  while (at.getHours() % CHART_TICK_HOURS !== 0) at.setHours(at.getHours() + 1);
  for (; at.getTime() < end; at.setHours(at.getHours() + CHART_TICK_HOURS)) {
    const label = formatTime(at.getTime());
    const anchor = at.getTime() - start < (end - start) / 24 ? 'start' : 'middle';
    if (clearOfNow(at.getTime(), label, start, end)) ticks.push({ at: at.getTime(), label, anchor });
  }
  ticks.push({ at: end, label: 'now', anchor: 'end' });
  if (ticks.length > 1 && ticks[0].anchor === 'start' && !clearOfNext(ticks[0], ticks[1], start, end)) ticks.shift();
  return ticks;
}

/** The buckets as runs of steps: broken where a bucket is missing or unread, split where the tone changes. */
function chartRuns(
  load: MachineLoadHistory,
  start: number,
  end: number,
  value: (bucket: MachineLoadHistory['buckets'][number]) => number | null,
  tone: (value: number) => ChartTone,
): ChartRun[] {
  const bucketMs = load.bucketMinutes * 60_000;
  const runs: ChartRun[] = [];
  let previous: { at: number; value: number } | null = null;
  for (const bucket of load.buckets) {
    const at = Date.parse(bucket.at);
    const v = value(bucket);
    if (v === null || at + bucketMs <= start || at >= end) {
      previous = null;
      continue;
    }
    const step = { start: Math.max(at, start), end: Math.min(at + bucketMs, end), value: v };
    const t = tone(v);
    const run = runs.at(-1);
    const contiguous = previous !== null && previous.at + bucketMs === at;
    if (contiguous && run !== undefined && run.tone === t) run.steps.push(step);
    else runs.push({ tone: t, steps: [step], joinFrom: contiguous ? previous!.value : null });
    previous = { at, value: v };
  }
  return runs;
}

/** The highest step and when its bucket began, over the runs; null with none. */
function peakOf(runs: readonly ChartRun[]): ChartStep | null {
  let best: ChartStep | null = null;
  for (const run of runs) for (const step of run.steps) if (best === null || step.value > best.value) best = step;
  return best;
}

function sinceText(load: MachineLoadHistory, start: number, formatTime: FormatTime): string | null {
  if (load.since === null) return null;
  const since = Date.parse(load.since);
  return since > start ? `since ${formatTime(since)}` : null;
}

function loadChart(load: MachineLoadHistory, start: number, end: number, ticks: ChartTick[], formatTime: FormatTime): MachineChart {
  const cpus = load.cpus;
  const runs = chartRuns(load, start, end, (b) => b.loadPeak, (v) => (v > cpus ? 'warning' : 'normal'));
  const peak = peakOf(runs);
  const latestLoad = load.latest?.load ?? null;
  const figure = (v: number) => v.toFixed(1);
  let text: string;
  if (load.loadReason !== null) text = `Load not shown: ${load.loadReason}`;
  else if (latestLoad === null && peak === null) text = 'Load: no sample yet';
  else {
    const now = latestLoad === null ? 'Load now not known' : `Load now ${figure(latestLoad)} of ${cpus} CPUs`;
    text = peak === null ? now : `${now}; peak ${figure(peak.value)} at ${formatTime(peak.start)}`;
  }
  return {
    key: 'load',
    title: 'Load · 24 h',
    start,
    end,
    ticks,
    top: Math.max(cpus, peak?.value ?? 0, latestLoad ?? 0),
    reference: { value: cpus, label: String(cpus), name: 'CPUs' },
    runs,
    latest: latestLoad === null ? null : { value: latestLoad, label: figure(latestLoad) },
    since: sinceText(load, start, formatTime),
    text,
    unavailable: load.loadReason,
  };
}

function memoryChart(load: MachineLoadHistory, start: number, end: number, ticks: ChartTick[], formatTime: FormatTime): MachineChart {
  const total = load.memoryTotal;
  const warnAbove = total * (1 - MACHINE_THRESHOLDS.memoryAvailableFraction);
  const runs = chartRuns(load, start, end, (b) => b.memoryUsedPeak, (v) => (v > warnAbove ? 'warning' : 'normal'));
  const peak = peakOf(runs);
  const latestUsed = load.latest?.memoryUsed ?? null;
  let text: string;
  if (load.latest === null && peak === null) text = 'Memory in use: no sample yet';
  else {
    const now = latestUsed === null
      ? 'Memory in use now not known: the latest memory read failed'
      : `Memory in use now ${formatSize(latestUsed)} of ${formatSize(total)}`;
    text = peak === null ? now : `${now}; peak ${formatSize(peak.value)} at ${formatTime(peak.start)}`;
  }
  return {
    key: 'memory',
    title: 'Memory in use · 24 h',
    start,
    end,
    ticks,
    top: Math.max(total, peak?.value ?? 0, latestUsed ?? 0),
    reference: { value: total, label: formatSize(total), name: 'total' },
    runs,
    latest: latestUsed === null ? null : { value: latestUsed, label: formatSize(latestUsed) },
    since: sinceText(load, start, formatTime),
    text,
    unavailable: null,
  };
}

/** The two charts, on a 24 h axis ending at `end` (the read's time, epoch ms). */
export function machineCharts(load: MachineLoadHistory, end: number, formatTime: FormatTime): [MachineChart, MachineChart] {
  const start = end - CHART_WINDOW_MS;
  const ticks = chartTicks(start, end, formatTime);
  return [loadChart(load, start, end, ticks, formatTime), memoryChart(load, start, end, ticks, formatTime)];
}

export interface MachineChartsView {
  /** The two charts, or null when there is nothing to draw. */
  charts: [MachineChart, MachineChart] | null;
  /** What the block says about the read, if anything (`OverviewNote`'s rules). */
  note: OverviewNote | null;
}

/**
 * The Machine block's charts from the usage read's snapshot: reading before the first answer; the
 * first read failing says so in place of the charts; a later failure keeps the last answer with its
 * time and says why. A Tower without the read (404) says so, and its last answer, from the newer
 * Tower it replaced, is not drawn.
 */
export function machineChartsView(snapshot: ReadSnapshot<MachineUsageReport>, formatTime: FormatTime): MachineChartsView {
  if (snapshot.failure?.kind === 'absent') {
    return { charts: null, note: { text: `The load charts are ${ABSENT_READ_REASON}.`, alert: false } };
  }
  const problem = readProblem(snapshot);
  const note = problem === null ? null : { text: readProblemText("the machine's load", problem, formatTime), alert: problem.kind === 'first-failed' };
  if (snapshot.data === null) return { charts: null, note: note ?? { text: "Reading the machine's load…", alert: false } };
  return { charts: machineCharts(snapshot.data.load, Date.parse(snapshot.data.generatedAt), formatTime), note };
}
