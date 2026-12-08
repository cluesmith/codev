/**
 * Spec 2093 (R6): the machine's load over the last 24 hours, for the Tower page's Machine charts.
 *
 * Tower samples every 60 s from its start: the 1-minute load average, and memory in use (the total
 * less the memory available to new work, the figure `GET /api/machine` reports). It keeps the last 24 h
 * of samples in memory only, in a ring of 1,440; a restart starts them again. The usage read
 * (`GET /api/machine/usage`) serves them as 5-minute buckets holding each bucket's peak, so a spike is
 * never averaged away, with the latest sample beside them.
 *
 * A sample whose memory read fails keeps the load alone: its memory is null, a gap in the chart,
 * never zero. Where the OS keeps no load average (Windows) every load is null and the history says
 * why. Cost: one `loadavg` call and the memory read `/api/machine` already makes (one `sysctl` on
 * macOS) a minute, and 1,440 samples of two numbers.
 */

import os from 'node:os';
import type { MachineLoadBucket, MachineLoadHistory, MachineLoadSample } from '@cluesmith/codev-types';
import { isWindows } from '../../lib/platform.js';
import { machineAvailableMemoryDeps, readAvailableMemory } from './available-memory.js';

/** How often Tower samples. */
export const LOAD_SAMPLE_INTERVAL_MS = 60_000;
/** How far back the history reaches. */
export const LOAD_HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The ring's size: a day of samples. */
export const LOAD_HISTORY_CAPACITY = LOAD_HISTORY_WINDOW_MS / LOAD_SAMPLE_INTERVAL_MS;
/** The width of a served bucket. */
export const LOAD_BUCKET_MINUTES = 5;
const BUCKET_MS = LOAD_BUCKET_MINUTES * 60_000;

/** What the history reads, so tests can stand in for the machine and the clock. */
export interface LoadHistorySources {
  /** Epoch ms. */
  now(): number;
  /** Why the OS keeps no load averages (Windows), or null when it does. */
  loadReason: string | null;
  /** The 1-minute load average; read only when `loadReason` is null. */
  load(): number;
  cpus(): number;
  memoryTotal(): number;
  /** Memory available to new work in bytes, as `/api/machine` reads it; throws when it cannot be read. */
  availableMemory(): Promise<number>;
  log?: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}

interface Sample {
  at: number;
  load: number | null;
  memoryUsed: number | null;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function peak(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/**
 * Samples once when started, then every `LOAD_SAMPLE_INTERVAL_MS` on an unref'd timer, so it never
 * keeps Tower (or a suite that starts one) alive. A sample still reading when the timer fires is not
 * doubled. `report()` only reads: it never samples.
 */
export class LoadHistory {
  private readonly samples: Sample[] = [];
  /** Where the oldest sample is once the ring is full. */
  private oldest = 0;
  private since: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  /** Whether the last memory read failed: its failure is logged once, not every minute. */
  private memoryFailing = false;

  constructor(private readonly sources: LoadHistorySources) {}

  start(): void {
    if (this.timer) return;
    void this.sample();
    this.timer = setInterval(() => { void this.sample(); }, LOAD_SAMPLE_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Take one sample now, unless one is still reading; resolves when it is kept. */
  sample(): Promise<void> {
    this.inFlight ??= this.takeSample().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  /** How many samples the ring holds (at most `LOAD_HISTORY_CAPACITY`). */
  get size(): number {
    return this.samples.length;
  }

  private async takeSample(): Promise<void> {
    const { sources } = this;
    const at = sources.now();
    const load = sources.loadReason === null ? sources.load() : null;
    let memoryUsed: number | null = null;
    try {
      memoryUsed = Math.max(0, sources.memoryTotal() - await sources.availableMemory());
      if (this.memoryFailing) sources.log?.('INFO', 'Load history: the memory read works again');
      this.memoryFailing = false;
    } catch (err) {
      if (!this.memoryFailing) {
        sources.log?.('WARN', `Load history: the memory read failed, so samples keep the load alone until it works again: ${message(err)}`);
      }
      this.memoryFailing = true;
    }
    this.keep({ at, load, memoryUsed });
  }

  private keep(sample: Sample): void {
    this.since ??= sample.at;
    if (this.samples.length < LOAD_HISTORY_CAPACITY) {
      this.samples.push(sample);
      return;
    }
    this.samples[this.oldest] = sample;
    this.oldest = (this.oldest + 1) % LOAD_HISTORY_CAPACITY;
  }

  /** The samples, oldest first. */
  private ordered(): Sample[] {
    return [...this.samples.slice(this.oldest), ...this.samples.slice(0, this.oldest)];
  }

  /** The last 24 h as 5-minute peak buckets, with the latest sample. */
  report(): MachineLoadHistory {
    const { sources } = this;
    const windowStart = sources.now() - LOAD_HISTORY_WINDOW_MS;
    const ordered = this.ordered();
    const buckets = new Map<number, { loadPeak: number | null; memoryUsedPeak: number | null }>();
    for (const sample of ordered) {
      if (sample.at < windowStart) continue;
      const start = Math.floor(sample.at / BUCKET_MS) * BUCKET_MS;
      const bucket = buckets.get(start);
      if (bucket === undefined) {
        buckets.set(start, { loadPeak: sample.load, memoryUsedPeak: sample.memoryUsed });
      } else {
        bucket.loadPeak = peak(bucket.loadPeak, sample.load);
        bucket.memoryUsedPeak = peak(bucket.memoryUsedPeak, sample.memoryUsed);
      }
    }
    const served: MachineLoadBucket[] = [...buckets]
      .sort(([a], [b]) => a - b)
      .map(([start, bucket]) => ({ at: new Date(start).toISOString(), ...bucket }));
    const last = ordered.at(-1);
    const latest: MachineLoadSample | null = last === undefined
      ? null
      : { at: new Date(last.at).toISOString(), load: last.load, memoryUsed: last.memoryUsed };
    return {
      since: this.since === null ? null : new Date(this.since).toISOString(),
      bucketMinutes: LOAD_BUCKET_MINUTES,
      cpus: sources.cpus(),
      memoryTotal: sources.memoryTotal(),
      loadReason: sources.loadReason,
      buckets: served,
      latest,
    };
  }
}

/** The machine's own sources: the figures `/api/machine` reads. */
export function machineLoadHistorySources(log?: LoadHistorySources['log']): LoadHistorySources {
  return {
    now: () => Date.now(),
    loadReason: isWindows() ? 'Windows keeps no load averages' : null,
    load: () => os.loadavg()[0],
    cpus: () => os.availableParallelism(),
    memoryTotal: () => os.totalmem(),
    availableMemory: async () => (await readAvailableMemory(machineAvailableMemoryDeps(os.totalmem()))).bytes,
    log,
  };
}

let towerHistory: LoadHistory | null = null;

/** Start Tower's sampler (after it listens); never awaited, never throws. */
export function startLoadHistory(log?: LoadHistorySources['log']): void {
  if (towerHistory) return;
  towerHistory = new LoadHistory(machineLoadHistorySources(log));
  towerHistory.start();
}

/** Stop it (Tower's shutdown). */
export function stopLoadHistory(): void {
  towerHistory?.stop();
  towerHistory = null;
}

/** Tower's history; empty, with no `since`, when the sampler has not started. */
export function loadHistoryReport(): MachineLoadHistory {
  return (towerHistory ?? new LoadHistory(machineLoadHistorySources())).report();
}
