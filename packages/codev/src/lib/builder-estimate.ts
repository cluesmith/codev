/**
 * A builder's own estimate of how far along its project is (Spec 2458).
 *
 * `porch progress <id> <percent>` records it, in steps of ten, in a file of porch's own beside the
 * project's `status.yaml`: `codev/projects/<id>-<name>/local/estimate.json`. The `local/` folder
 * holds a `.gitignore` reading `*`, as porch's `checks/` folder does, so nothing in it is ever
 * committed and a write changes nothing git sees: no commit, no push, no moved head, at any point
 * in the project, the merge included.
 *
 * Every reader reads it through {@link readEstimate}, which returns the whole record or `null`,
 * never half of one and never a guess. A builder that has said nothing shows nothing: `null` is
 * "not said", never `0%`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { isUtcInstant } from './utc-instant.js';

/** The figures a builder may say: 0, 10, … 100. */
export const ESTIMATE_VALUES: readonly number[] = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** Porch's folder, in a project's folder, of state it never commits. */
export const PORCH_LOCAL_DIR = 'local';
/** The estimate's file, in {@link PORCH_LOCAL_DIR}. */
export const ESTIMATE_FILE = 'estimate.json';
/** A record larger than this is not one porch wrote, and is read as no figure. */
export const MAX_ESTIMATE_FILE_BYTES = 1024;

/** A builder's estimate as porch recorded it. */
export interface EstimateRecord {
  /** One of {@link ESTIMATE_VALUES}. */
  estimate: number;
  /** When it was set: an ISO 8601 UTC instant. */
  setAt: string;
  /**
   * When the figure last changed (Spec 2492): an ISO 8601 UTC instant, at or before {@link setAt}.
   * Setting the same figure again moves `setAt` and keeps this. A record written before Spec 2492
   * carries none and reads with this equal to its `setAt`.
   */
  estimateChangedAt: string;
}

/** Is `value` one of the eleven figures a builder may say? */
export function isEstimateValue(value: unknown): value is number {
  return typeof value === 'number' && ESTIMATE_VALUES.includes(value);
}

/**
 * The figure a command-line argument names, or `null` when it names none: exactly `0`, `10`, …
 * `100` as plain decimal digits. `040`, `4e1`, `40%`, `-10` and ` 40` are refused.
 */
export function parseEstimateArg(text: string): number | null {
  if (!/^(?:0|[1-9]0|100)$/.test(text)) return null;
  return Number(text);
}

/** The estimate's path in a project's folder (the folder holding its `status.yaml`). */
export function estimatePath(projectDir: string): string {
  return path.join(projectDir, PORCH_LOCAL_DIR, ESTIMATE_FILE);
}

/**
 * The project's recorded estimate, or `null` when there is none to show. The record counts only
 * whole: a regular file of at most {@link MAX_ESTIMATE_FILE_BYTES} bytes holding a JSON object whose
 * `estimate` is one of {@link ESTIMATE_VALUES} and whose `setAt` is a UTC instant naming a real time.
 * Its `estimateChangedAt`, when present, must be such an instant too; when absent (a record written
 * before Spec 2492) it reads as `setAt`. Anything else (no file, a directory, an oversized or unparseable file, a figure outside the
 * eleven, a zoned or impossible time) is `null`. It never throws.
 */
export function readEstimate(projectDir: string): EstimateRecord | null {
  try {
    const file = estimatePath(projectDir);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.size > MAX_ESTIMATE_FILE_BYTES) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const { estimate, setAt, estimateChangedAt } = parsed as Record<string, unknown>;
    if (!isEstimateValue(estimate)) return null;
    if (typeof setAt !== 'string' || !isUtcInstant(setAt)) return null;
    if (estimateChangedAt === undefined) return { estimate, setAt, estimateChangedAt: setAt };
    if (typeof estimateChangedAt !== 'string' || !isUtcInstant(estimateChangedAt)) return null;
    return { estimate, setAt, estimateChangedAt };
  } catch {
    return null;
  }
}

/**
 * Record `value` as the project's estimate, set at `now`. Creates `local/` and its `.gitignore`
 * (`*`, written only when absent) and replaces the record atomically: a temporary file in `local/`,
 * renamed over the old one, so a reader sees the old record or the new one, never part of one.
 * The previous record decides `estimateChangedAt`: the same figure keeps its time, a different
 * figure (or no readable previous record) moves it to `now`.
 * Throws when `value` is not one of {@link ESTIMATE_VALUES}.
 */
export function writeEstimate(projectDir: string, value: number, now: Date = new Date()): EstimateRecord {
  if (!isEstimateValue(value)) {
    throw new Error(`An estimate is one of ${ESTIMATE_VALUES.join(', ')}; got ${String(value)}.`);
  }
  const localDir = path.join(projectDir, PORCH_LOCAL_DIR);
  fs.mkdirSync(localDir, { recursive: true });
  // Adopters' .gitignore carries no rule for codev/projects/, so the folder ignores itself.
  const gitignore = path.join(localDir, '.gitignore');
  if (!fs.existsSync(gitignore)) fs.writeFileSync(gitignore, '*\n');

  const setAt = now.toISOString();
  const previous = readEstimate(projectDir);
  const estimateChangedAt = previous && previous.estimate === value ? previous.estimateChangedAt : setAt;
  const record: EstimateRecord = { estimate: value, setAt, estimateChangedAt };
  const file = estimatePath(projectDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(record)}\n`, 'utf-8');
  fs.renameSync(tmp, file);
  return record;
}
