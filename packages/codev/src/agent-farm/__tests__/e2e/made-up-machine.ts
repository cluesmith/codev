/**
 * Spec 2093: made-up machine figures for the Machine Manager suites' screenshots, which may show no
 * real figure of the machine they run on: a load and memory history (the usage read's `load`) and a
 * disk (`/api/machine`'s volumes).
 */

import type { Route } from '@playwright/test';
import type { MachineStatus, MachineUsageReport } from '@cluesmith/codev-types';

const GB = 1024 ** 3;
const MINUTE = 60_000;

/** 6 h of made-up samples, 5 min apart, from a restart 6 h ago, with a spike above the 18 CPUs. */
export function madeUpLoad(now: number): MachineUsageReport['load'] {
  const bucket = 5 * MINUTE;
  const end = Math.floor(now / bucket) * bucket;
  const count = 72;
  const buckets = Array.from({ length: count }, (_, i) => {
    const wave = Math.sin(i / 7) * 2.5 + 5;
    return {
      at: new Date(end - (count - 1 - i) * bucket).toISOString(),
      loadPeak: i >= 40 && i < 46 ? 21 + (i - 40) : Number(wave.toFixed(1)),
      memoryUsedPeak: (32 + i / 8) * GB,
    };
  });
  return {
    since: new Date(end - (count - 1) * bucket).toISOString(),
    bucketMinutes: 5,
    cpus: 18,
    memoryTotal: 64 * GB,
    loadReason: null,
    buckets,
    latest: { at: new Date(now - 30_000).toISOString(), load: 6.2, memoryUsed: 41 * GB },
  };
}

/** `/api/machine` as the Tower answers it, with a made-up disk. */
export async function madeUpMachine(route: Route): Promise<void> {
  const response = await route.fetch();
  const machine = await response.json() as MachineStatus;
  machine.volumes = [{ device: '1', path: '/Volumes/scratch', free: 148 * GB, total: 1000 * GB, reason: null, agentFarm: true, workspaces: [] }];
  await route.fulfill({ response, json: machine });
}

/** The usage read as the Tower answers it (its tokens, time and quota), with made-up load. */
export async function madeUpMachineUsage(route: Route): Promise<void> {
  const response = await route.fetch();
  const report = await response.json() as MachineUsageReport;
  await route.fulfill({ response, json: { ...report, load: madeUpLoad(Date.now()) } });
}
