/**
 * Spec 2093 (R6, test scenario 6's view half): the Machine charts' model. A 24 h axis ending at the
 * read's time with ticks every 6 h and "now"; the reference lines; the peaks as steps, broken at a
 * missing or unread bucket; the warning segments above the CPU count and under 10% of memory
 * available; the text equivalents; "since" after a restart; Windows' load; and what the block says
 * about its read.
 */
import { describe, it, expect } from 'vitest';
import type { MachineLoadHistory, MachineUsageReport } from '@cluesmith/codev-types';
import { CHART_WINDOW_MS, chartTicks, machineCharts, machineChartsView } from '../../src/machine/machineCharts.js';
import type { ChartRun } from '../../src/machine/machineCharts.js';
import type { ReadSnapshot } from '../../src/machine/machineReads.js';

const GB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The read's time: 2026-12-05T14:20:00Z. */
const END = Date.parse('2026-12-05T14:20:00.000Z');
/** Times as UTC "HH:MM", so the words are the same in every time zone. */
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const iso = (ms: number) => new Date(ms).toISOString();

/** A history whose buckets are given as [minutes before END, load peak, memory-used peak in GB]. */
function history(buckets: Array<[number, number | null, number | null]>, extra: Partial<MachineLoadHistory> = {}): MachineLoadHistory {
  const served = buckets.map(([before, load, memory]) => ({
    at: iso(END - before * MINUTE),
    loadPeak: load,
    memoryUsedPeak: memory === null ? null : memory * GB,
  }));
  const last = buckets.at(-1);
  return {
    since: iso(END - 30 * HOUR),
    bucketMinutes: 5,
    cpus: 18,
    memoryTotal: 64 * GB,
    loadReason: null,
    buckets: served,
    latest: last === undefined ? null : { at: iso(END - last[0] * MINUTE + 2 * MINUTE), load: last[1], memoryUsed: last[2] === null ? null : last[2] * GB },
    ...extra,
  };
}

const values = (runs: ChartRun[]) => runs.map((run) => [run.tone, run.steps.map((s) => s.value), run.joinFrom]);

describe('the axis', () => {
  it('spans the 24 h ending at the read\'s time, with ticks every 6 h on the viewer\'s clock, then "now"', () => {
    const [load, memory] = machineCharts(history([]), END, hhmm);
    expect([load.start, load.end]).toEqual([END - CHART_WINDOW_MS, END]);
    for (const chart of [load, memory]) {
      const ticks = chart.ticks;
      expect(ticks.at(-1)).toEqual({ at: END, label: 'now', anchor: 'end' });
      const sixHourly = ticks.slice(0, -1);
      expect(sixHourly.length).toBeGreaterThanOrEqual(3);
      for (const tick of sixHourly) {
        const at = new Date(tick.at);
        expect(at.getMinutes()).toBe(0);
        expect(at.getHours() % 6).toBe(0);
        expect(tick.at).toBeGreaterThanOrEqual(chart.start);
        expect(tick.at).toBeLessThanOrEqual(END - HOUR);
        expect(tick.label).toBe(hhmm(tick.at));
      }
    }
  });

  it('leaves out a 6-hourly tick whose label would meet "now"\'s, by the label\'s width', () => {
    const labels = (endAt: Date, format: (ms: number) => string) => {
      const end = endAt.getTime();
      return chartTicks(end - CHART_WINDOW_MS, end, format).map((t) => t.label);
    };
    // A 24-hour clock: "12:00" needs about 3½ hours before "now".
    const h24 = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:00`;
    expect(labels(new Date(2026, 11, 5, 12, 30), h24)).toEqual(['18:00', '00:00', '06:00', 'now']);
    expect(labels(new Date(2026, 11, 5, 15, 15), h24)).toEqual(['18:00', '00:00', '06:00', 'now']);
    expect(labels(new Date(2026, 11, 5, 15, 45), h24)).toEqual(['18:00', '00:00', '06:00', '12:00', 'now']);
    // A 12-hour clock's wider label needs more: "12:00 AM" was drawn over "now" at 01:12 (the PR's
    // first screenshot), and is left out until about 4¼ hours after it.
    const h12 = (ms: number) => {
      const hours = new Date(ms).getHours();
      return `${hours % 12 === 0 ? 12 : hours % 12}:00 ${hours < 12 ? 'AM' : 'PM'}`;
    };
    expect(labels(new Date(2026, 11, 6, 1, 12), h12)).toEqual(['6:00 AM', '12:00 PM', '6:00 PM', 'now']);
    expect(labels(new Date(2026, 11, 6, 4, 0), h12)).toEqual(['6:00 AM', '12:00 PM', '6:00 PM', 'now']);
    expect(labels(new Date(2026, 11, 6, 4, 30), h12)).toEqual(['6:00 AM', '12:00 PM', '6:00 PM', '12:00 AM', 'now']);
  });

  // #2097: a tick in the axis's first hour is drawn from its tick rightward (start-anchored).
  describe('a tick in the first hour of the axis (#2097)', () => {
    const ticks = (endAt: Date, format: (ms: number) => string) => {
      const end = endAt.getTime();
      return chartTicks(end - CHART_WINDOW_MS, end, format).map((t) => [t.label, t.anchor]);
    };
    const h12 = (ms: number) => {
      const hours = new Date(ms).getHours();
      return `${String(hours % 12 === 0 ? 12 : hours % 12).padStart(2, '0')}:00 ${hours < 12 ? 'AM' : 'PM'}`;
    };
    const h24 = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, '0')}:00`;

    it('on a 12-hour clock, is left out when its label would reach the next one\'s (11:58 gives "12:00 PM" two minutes in)', () => {
      expect(ticks(new Date(2026, 11, 6, 11, 58), h12)).toEqual([['06:00 PM', 'middle'], ['12:00 AM', 'middle'], ['06:00 AM', 'middle'], ['now', 'end']]);
    });

    it('on a 24-hour clock, its narrower label clears the next one, so it is kept and anchored at its start', () => {
      expect(ticks(new Date(2026, 11, 6, 11, 58), h24)).toEqual([['12:00', 'start'], ['18:00', 'middle'], ['00:00', 'middle'], ['06:00', 'middle'], ['now', 'end']]);
    });

    it('every other tick is centred, and "now" ends at the axis\'s end', () => {
      expect(ticks(new Date(2026, 11, 6, 16, 30), h12)).toEqual([['06:00 PM', 'middle'], ['12:00 AM', 'middle'], ['06:00 AM', 'middle'], ['12:00 PM', 'middle'], ['now', 'end']]);
    });
  });
});

describe('the load chart', () => {
  it('draws each bucket\'s peak as a step across its five minutes, against the CPU count', () => {
    const [load] = machineCharts(history([[15, 2, 30], [10, 14.1, 30], [5, 6.2, 41]]), END, hhmm);
    expect(load.title).toBe('Load · 24 h');
    expect(load.reference).toEqual({ value: 18, label: '18', name: 'CPUs' });
    expect(load.top).toBe(18);
    expect(load.runs).toHaveLength(1);
    expect(load.runs[0].steps).toEqual([
      { start: END - 15 * MINUTE, end: END - 10 * MINUTE, value: 2 },
      { start: END - 10 * MINUTE, end: END - 5 * MINUTE, value: 14.1 },
      { start: END - 5 * MINUTE, end: END, value: 6.2 },
    ]);
    expect(load.latest).toEqual({ value: 6.2, label: '6.2' });
    expect(load.unavailable).toBeNull();
  });

  it('is in the warning colour where the load is above the CPU count, joined to the steps beside it', () => {
    const [load] = machineCharts(history([[20, 2, 30], [15, 20, 30], [10, 25, 30], [5, 18, 30]]), END, hhmm);
    expect(values(load.runs)).toEqual([
      ['normal', [2], null],
      ['warning', [20, 25], 2],
      // At the CPU count exactly is not above it.
      ['normal', [18], 25],
    ]);
    // A load above the CPU count raises the chart's top; the reference line stays at 18.
    expect(load.top).toBe(25);
    expect(load.reference.value).toBe(18);
  });

  it('breaks the line where a bucket is missing (Tower not running, the machine asleep)', () => {
    const [load] = machineCharts(history([[60, 3, 30], [55, 4, 30], [20, 5, 30]]), END, hhmm);
    expect(values(load.runs)).toEqual([['normal', [3, 4], null], ['normal', [5], null]]);
  });

  it('keeps only what is on the axis: a bucket across its start is clipped, one before it left out', () => {
    const start = END - CHART_WINDOW_MS;
    const [load] = machineCharts(history([[24 * 60 + 10, 9, 30], [24 * 60 + 2, 4, 30], [5, 1, 30]]), END, hhmm);
    expect(load.runs[0].steps[0]).toEqual({ start, end: start + 3 * MINUTE, value: 4 });
    expect(load.runs.flatMap((r) => r.steps.map((s) => s.value))).toEqual([4, 1]);
  });

  it('says the load now and its peak in words', () => {
    const [load] = machineCharts(history([[60, 3, 30], [55, 14.1, 30], [5, 6.2, 41]]), END, hhmm);
    expect(load.text).toBe(`Load now 6.2 of 18 CPUs; peak 14.1 at ${hhmm(END - 55 * MINUTE)}`);
    expect(load.text).toBe('Load now 6.2 of 18 CPUs; peak 14.1 at 13:25');
  });

  it('before its first sample: no line, and it says so', () => {
    const [load, memory] = machineCharts(history([], { since: null }), END, hhmm);
    expect(load.runs).toEqual([]);
    expect(load.latest).toBeNull();
    expect(load.text).toBe('Load: no sample yet');
    expect(memory.text).toBe('Memory in use: no sample yet');
    expect(load.since).toBeNull();
  });

  it("where the OS keeps no load average (Windows): the chart is replaced by Tower's reason; memory is still drawn", () => {
    const windows = history([[10, null, 30], [5, null, 41]], { loadReason: 'Windows keeps no load averages' });
    const [load, memory] = machineCharts(windows, END, hhmm);
    expect(load.unavailable).toBe('Windows keeps no load averages');
    expect(load.text).toBe('Load not shown: Windows keeps no load averages');
    expect(memory.unavailable).toBeNull();
    expect(memory.runs[0].steps.map((s) => s.value)).toEqual([30 * GB, 41 * GB]);
  });
});

describe('the memory chart', () => {
  it('draws memory in use against the total', () => {
    const [, memory] = machineCharts(history([[10, 2, 30], [5, 2, 41]]), END, hhmm);
    expect(memory.title).toBe('Memory in use · 24 h');
    expect(memory.reference).toEqual({ value: 64 * GB, label: '64 GB', name: 'total' });
    expect(memory.top).toBe(64 * GB);
    expect(memory.latest).toEqual({ value: 41 * GB, label: '41 GB' });
    expect(memory.text).toBe('Memory in use now 41 GB of 64 GB; peak 41 GB at 14:15');
  });

  it('is in the warning colour where less than 10% is available', () => {
    // 57.6 GB in use leaves exactly 10% of 64 GB: not under it.
    const [, memory] = machineCharts(history([[15, 2, 40], [10, 2, 60], [5, 2, 57.6]]), END, hhmm);
    expect(values(memory.runs)).toEqual([
      ['normal', [40 * GB], null],
      ['warning', [60 * GB], 40 * GB],
      ['normal', [57.6 * GB], 60 * GB],
    ]);
  });

  it('leaves a gap where the memory could not be read, never a zero', () => {
    const [load, memory] = machineCharts(history([[15, 2, 40], [10, 3, null], [5, 4, 42]]), END, hhmm);
    expect(values(memory.runs)).toEqual([['normal', [40 * GB], null], ['normal', [42 * GB], null]]);
    // The load is read in the same samples and is unbroken.
    expect(values(load.runs)).toEqual([['normal', [2, 3, 4], null]]);
  });

  it('says so when the latest memory read failed', () => {
    const [, memory] = machineCharts(history([[10, 2, 40], [5, 3, null]]), END, hhmm);
    expect(memory.latest).toBeNull();
    expect(memory.text).toBe('Memory in use now not known: the latest memory read failed; peak 40 GB at 14:10');
  });
});

describe('"since"', () => {
  it('says when the history starts inside the axis (Tower restarted), and nothing when it covers it', () => {
    const restarted = history([[5, 2, 40]], { since: iso(END - 5 * HOUR - 8 * MINUTE) });
    for (const chart of machineCharts(restarted, END, hhmm)) expect(chart.since).toBe('since 09:12');
    for (const chart of machineCharts(history([[5, 2, 40]]), END, hhmm)) expect(chart.since).toBeNull();
  });
});

describe('the block, from the usage read', () => {
  const report = (load = history([[5, 2, 40]])): MachineUsageReport => ({ generatedAt: iso(END), load, usage: null, usageReason: 'not read by this build' });
  const snapshot = (extra: Partial<ReadSnapshot<MachineUsageReport>>): ReadSnapshot<MachineUsageReport> => ({ data: null, readAt: null, failure: null, ...extra });
  const at = (ms: number) => `T${ms}`;

  it('says it is reading before the first answer', () => {
    expect(machineChartsView(snapshot({}), at)).toEqual({ charts: null, note: { text: "Reading the machine's load…", alert: false } });
  });

  it('draws both charts on an axis ending at the answer\'s own time', () => {
    const view = machineChartsView(snapshot({ data: report(), readAt: END + 3000 }), at);
    expect(view.note).toBeNull();
    expect(view.charts?.map((c) => [c.key, c.end])).toEqual([['load', END], ['memory', END]]);
  });

  it('says so in place of the charts when the first read fails', () => {
    const view = machineChartsView(snapshot({ failure: { kind: 'refused', reason: 'Tower answered 500', at: END } }), at);
    expect(view).toEqual({ charts: null, note: { text: "Could not read the machine's load: Tower answered 500", alert: true } });
  });

  it('keeps the last answer after a failed read, with its time and why', () => {
    const view = machineChartsView(snapshot({ data: report(), readAt: 7, failure: { kind: 'unreachable', reason: 'Tower did not answer within 10 s', at: END } }), at);
    expect(view.charts).not.toBeNull();
    expect(view.note).toEqual({ text: 'As read at T7; the latest read failed: Tower did not answer within 10 s', alert: false });
  });

  it("says the charts are not available on this Tower's version when Tower has no usage read, whatever it read before", () => {
    const absent = { kind: 'absent' as const, reason: "not available on this Tower's version", at: END };
    for (const data of [null, report()]) {
      expect(machineChartsView(snapshot({ data, readAt: data ? 7 : null, failure: absent }), at))
        .toEqual({ charts: null, note: { text: "The load charts are not available on this Tower's version.", alert: false } });
    }
  });
});
