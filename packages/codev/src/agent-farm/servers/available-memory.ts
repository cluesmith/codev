/**
 * Memory available to new work, as each platform reckons it (Spec 2041, machine status's headline).
 *
 * `os.freemem()` is not that figure on macOS: libuv returns the free pages alone there, and macOS
 * keeps them low by design (cache and inactive pages are reclaimed on demand), so a machine at ease
 * reads as one out of memory. `process.availableMemory()` is not a safe stand-in on macOS either:
 * Node 22's libuv (1.51) returns the same free pages from it; only libuv 1.52 (Node 24) adds the
 * inactive and purgeable pages. So, verified against libuv's source at each version:
 *
 * - macOS: the kernel's memory-status level, `sysctl kern.memorystatus_level`: the percentage of
 *   memory available, the figure Apple's `memory_pressure` prints as "System-wide memory free
 *   percentage". Applied to the total. The same on every Node.
 * - Linux: `process.availableMemory()`: `MemAvailable` from `/proc/meminfo` (the kernel's estimate
 *   of memory available to start new work without swapping), or, when the process is in a
 *   memory-limited cgroup, the room left under that limit.
 * - Windows: `process.availableMemory()`: `GlobalMemoryStatusEx`'s available physical memory, the
 *   "Available" Task Manager shows (it equals `os.freemem()` there).
 *
 * A read that fails throws: the caller reports the figure as not known, with the reason, and never
 * puts the free pages in its place.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface AvailableMemory {
  bytes: number;
  /** How it was measured, in words. */
  basis: string;
}

export interface AvailableMemoryDeps {
  platform: NodeJS.Platform;
  /** Physical memory, `os.totalmem()`. */
  total: number;
  /** `sysctl -n kern.memorystatus_level`'s output (macOS only). */
  memorystatusLevel(): Promise<string>;
  /** `process.availableMemory()` (Linux and Windows). */
  processAvailableMemory(): number;
}

/** The basis on each platform, also given when the figure cannot be read. */
export function availableMemoryBasis(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return "macOS's memory-status level (kern.memorystatus_level, as memory_pressure reports it)";
  if (platform === 'linux') return "Linux's MemAvailable, or a memory-limited cgroup's room";
  if (platform === 'win32') return "Windows' available physical memory";
  return 'process.availableMemory()';
}

export async function readAvailableMemory(deps: AvailableMemoryDeps): Promise<AvailableMemory> {
  if (deps.platform === 'darwin') {
    const raw = (await deps.memorystatusLevel()).trim();
    if (!/^\d+$/.test(raw) || Number(raw) > 100) {
      throw new Error(`kern.memorystatus_level read as ${JSON.stringify(raw)}, not a percentage`);
    }
    const level = Number(raw);
    return {
      bytes: Math.round((deps.total * level) / 100),
      basis: `macOS's memory-status level, ${level}% (kern.memorystatus_level, as memory_pressure reports it)`,
    };
  }
  return { bytes: deps.processAvailableMemory(), basis: availableMemoryBasis(deps.platform) };
}

/** The machine's own sources. */
export function machineAvailableMemoryDeps(total: number): AvailableMemoryDeps {
  return {
    platform: process.platform,
    total,
    memorystatusLevel: async () =>
      (await execFileAsync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { timeout: 5000, windowsHide: true })).stdout,
    processAvailableMemory: () => process.availableMemory(),
  };
}
