/**
 * Spec 2093 (R6): one Machine chart, drawn as SVG from its model (`machineCharts.ts`). Used for both
 * the load and the memory chart; no chart library. The plot is a step line of 5-minute peaks over a
 * light fill, the reference line dashed with its name at its end, ticks every 6 h and "now", and the
 * latest value at the line's right end. The picture is `role="img"`, named by the model's text
 * equivalent; its labels are hidden from assistive technology, which reads that text instead.
 */

import { useId } from 'react';
import { CHART_AXIS_UNITS } from './machineCharts.js';
import type { ChartRun, MachineChart } from './machineCharts.js';

/**
 * The drawing's own units; the SVG scales to its box and keeps its proportions. The axis's width is
 * the model's, which leaves out a tick whose label would meet "now" at that width (labels are 10
 * units high, `.codev-machine-chart__label`).
 */
const WIDTH = 360;
const HEIGHT = 124;
const PLOT = { left: 40, right: 40 + CHART_AXIS_UNITS, top: 8, bottom: 102 } as const;

function scales(chart: MachineChart) {
  const span = chart.end - chart.start;
  const x = (t: number) => PLOT.left + ((t - chart.start) / span) * (PLOT.right - PLOT.left);
  const y = (v: number) => PLOT.bottom - (chart.top > 0 ? v / chart.top : 0) * (PLOT.bottom - PLOT.top);
  return { x, y };
}

/** A run's step line, and the same outline closed to the baseline for its fill. */
function runPaths(run: ChartRun, x: (t: number) => number, y: (v: number) => number): { line: string; area: string } {
  const first = run.steps[0];
  const last = run.steps[run.steps.length - 1];
  const parts = [`M${x(first.start).toFixed(1)},${y(run.joinFrom ?? first.value).toFixed(1)}`];
  for (const step of run.steps) {
    parts.push(`V${y(step.value).toFixed(1)}`, `H${x(step.end).toFixed(1)}`);
  }
  const line = parts.join(' ');
  const area = `${line} V${PLOT.bottom} H${x(first.start).toFixed(1)} Z`;
  return { line, area };
}

function tickAnchor(at: number, chart: MachineChart): 'start' | 'middle' | 'end' {
  if (at === chart.end) return 'end';
  return at - chart.start < (chart.end - chart.start) / 24 ? 'start' : 'middle';
}

/** How far apart, in the drawing's units, two labels at the right end must be to be read. */
const LABEL_GAP = 11;

function ChartPicture({ chart }: { chart: MachineChart }) {
  const { x, y } = scales(chart);
  const reference = y(chart.reference.value);
  const lastEnd = chart.runs.at(-1)?.steps.at(-1)?.end ?? null;
  // The latest value's label sits at the line's end; moved off the reference line's name when the two meet.
  let latestY = chart.latest === null ? 0 : y(chart.latest.value);
  if (Math.abs(latestY - reference) < LABEL_GAP) latestY = reference + (latestY >= reference ? LABEL_GAP : -LABEL_GAP);
  return (
    <svg
      className="codev-machine-chart__picture"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={chart.text}
    >
      <g aria-hidden="true">
        <line className="codev-machine-chart__axis" x1={PLOT.left} x2={PLOT.right} y1={PLOT.bottom} y2={PLOT.bottom} />
        <text className="codev-machine-chart__label" x={PLOT.left - 4} y={reference + 3} textAnchor="end">{chart.reference.label}</text>
        <text className="codev-machine-chart__label" x={PLOT.left - 4} y={PLOT.bottom + 3} textAnchor="end">0</text>
        <line className="codev-machine-chart__reference" x1={PLOT.left} x2={PLOT.right} y1={reference} y2={reference} />
        <text className="codev-machine-chart__label" x={PLOT.right + 4} y={reference + 3}>{chart.reference.name}</text>
        {chart.runs.map((run, i) => {
          const { line, area } = runPaths(run, x, y);
          return (
            <g key={i} className="codev-machine-chart__run" data-tone={run.tone}>
              <path className="codev-machine-chart__area" d={area} />
              <path className="codev-machine-chart__line" d={line} />
            </g>
          );
        })}
        {chart.latest !== null && (
          <text
            className="codev-machine-chart__latest"
            x={(lastEnd === null ? PLOT.right : x(lastEnd)) + 4}
            y={latestY + 3}
          >
            {chart.latest.label}
          </text>
        )}
        {chart.ticks.map((tick) => (
          <g key={tick.at}>
            <line className="codev-machine-chart__axis" x1={x(tick.at)} x2={x(tick.at)} y1={PLOT.bottom} y2={PLOT.bottom + 3} />
            <text className="codev-machine-chart__label codev-machine-chart__tick" x={x(tick.at)} y={PLOT.bottom + 14} textAnchor={tickAnchor(tick.at, chart)}>{tick.label}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}

export function LoadChart({ chart }: { chart: MachineChart }) {
  const titleId = useId();
  return (
    <figure className="codev-machine-chart" data-chart={chart.key} aria-labelledby={titleId}>
      <figcaption id={titleId} className="codev-machine-chart__title">
        {chart.title}
        {chart.since !== null && <span className="codev-machine-muted"> · {chart.since}</span>}
      </figcaption>
      {chart.unavailable !== null
        ? <p className="codev-machine-chart__unavailable">{chart.unavailable}</p>
        : <ChartPicture chart={chart} />}
    </figure>
  );
}
