/**
 * Review rounds and the files that carry them (#2271).
 *
 * A review round is written and read as `<id>-<key>-iter<N>-<model>.txt` (plus `-rebuttals.md` and
 * `-context.md`), where `<key>` is the plan phase or phase under review. `state.iteration` counts
 * the rounds of the current pass through a phase. A rollback starts a new pass: it records in
 * `prior_review_rounds` the rounds already on file for each phase it resets, and this pass's round
 * N is numbered after them. So a redone phase never reads the verdicts of the text it replaced,
 * and those files stay on disk untouched as a record. A key with no entry (every project that
 * was never rolled back, and every status.yaml written before this field existed) has none.
 *
 * `consult` imports this module for its own output path, so it imports nothing of porch's state
 * module (whose git plumbing consult's tests mock away): callers pass the project directory.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseVerdict, parseLaneSkip } from './verdict.js';
import type { ProjectState, ReviewResult } from './types.js';

/** The plan phase or phase whose review rounds are current. */
export function reviewKey(state: Pick<ProjectState, 'phase' | 'current_plan_phase'>): string {
  return state.current_plan_phase || state.phase;
}

/** The file number of round `iteration` of `key`'s current pass. */
export function reviewRoundNumber(
  priorRounds: Record<string, number> | undefined,
  key: string,
  iteration: number,
): number {
  return (priorRounds?.[key] ?? 0) + iteration;
}

/** `<id>-<key>-iter<N>-<suffix>` for round `iteration` (default: the current one) of this pass. */
export function reviewFileName(state: ProjectState, suffix: string, iteration = state.iteration): string {
  const key = reviewKey(state);
  return `${state.id}-${key}-iter${reviewRoundNumber(state.prior_review_rounds, key, iteration)}-${suffix}`;
}

/** The round number in a review file name of this project, by key; null for any other file. */
function parseReviewFileName(projectId: string, fileName: string): { key: string; round: number } | null {
  if (!fileName.startsWith(`${projectId}-`)) return null;
  const match = /^(.+)-iter(\d+)-[^/\\]+$/.exec(fileName.slice(projectId.length + 1));
  return match ? { key: match[1], round: Number(match[2]) } : null;
}

/**
 * The highest review round on file for each key in a project directory. A directory that does not
 * exist holds no rounds; one that cannot be read throws, so a failed read is never taken for none.
 */
export function reviewRoundsOnFile(projectDir: string, projectId: string): Map<string, number> {
  const rounds = new Map<string, number>();
  if (!fs.existsSync(projectDir)) return rounds;
  for (const fileName of fs.readdirSync(projectDir)) {
    const parsed = parseReviewFileName(projectId, fileName);
    if (parsed) rounds.set(parsed.key, Math.max(rounds.get(parsed.key) ?? 0, parsed.round));
  }
  return rounds;
}

/**
 * The review files of the current round, one per model that has written one. Review files are
 * written by `consult` (with the `--output` porch hands out, or its own fallback, which numbers the
 * round the same way).
 */
export function findReviewFiles(
  projectDir: string,
  state: ProjectState,
  models: string[],
): ReviewResult[] {
  if (!fs.existsSync(projectDir)) return [];

  const results: ReviewResult[] = [];
  for (const model of models) {
    const filePath = path.join(projectDir, reviewFileName(state, `${model}.txt`));
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const verdict = parseVerdict(content);
      const skipped = parseLaneSkip(content);
      results.push({ model, verdict, file: filePath, ...(skipped !== null ? { skipped } : {}) });
    }
  }
  return results;
}

/**
 * The latest round of this pass on file for one model: its file name, or null when it has none.
 * Rounds from before the last rollback are not this pass's and are left out.
 */
export function latestReviewFileThisPass(
  projectDir: string,
  state: ProjectState,
  model: string,
): string | null {
  if (!fs.existsSync(projectDir)) return null;
  const key = reviewKey(state);
  const prior = state.prior_review_rounds?.[key] ?? 0;
  let latest: { fileName: string; round: number } | null = null;
  for (const fileName of fs.readdirSync(projectDir)) {
    if (!fileName.endsWith(`-${model}.txt`)) continue;
    const parsed = parseReviewFileName(state.id, fileName);
    if (!parsed || parsed.key !== key || parsed.round <= prior) continue;
    if (fileName !== `${state.id}-${key}-iter${parsed.round}-${model}.txt`) continue;
    if (!latest || parsed.round > latest.round) latest = { fileName, round: parsed.round };
  }
  return latest?.fileName ?? null;
}
