/**
 * Verdict parsing for porch consultation reviews.
 *
 * Extracted from run.ts so it can be shared by next.ts.
 */

import type { Verdict, ReviewResult } from './types.js';

/**
 * Parse verdict from consultation output.
 *
 * Looks for the verdict line in format:
 *   VERDICT: APPROVE
 *   VERDICT: REQUEST_CHANGES
 *   VERDICT: COMMENT
 *
 * Also handles markdown formatting like:
 *   **VERDICT: APPROVE**
 *   *VERDICT: APPROVE*
 *
 * Safety: If no explicit verdict found (empty output, crash, malformed),
 * defaults to REQUEST_CHANGES to prevent proceeding with unverified code.
 */
export function parseVerdict(output: string): Verdict {
  // Empty or very short output = something went wrong
  if (!output || output.trim().length < 50) {
    return 'REQUEST_CHANGES';
  }

  // Scan lines LAST→FIRST so the actual verdict (at the end) takes priority
  // over template text echoed by codex CLI at the start of output.
  // Skip template lines containing "[" (e.g., "VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]")
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    // Strip markdown formatting (**, *, __, _, `) and trim
    const stripped = lines[i].trim().replace(/^[\*_`-]+|[\*_`-]+$/g, '').trim().toUpperCase();
    // Match "VERDICT: <value>" but NOT template "VERDICT: [APPROVE | ...]"
    if (stripped.startsWith('VERDICT:') && !stripped.includes('[')) {
      const value = stripped.substring('VERDICT:'.length).trim();
      if (value.startsWith('REQUEST_CHANGES')) return 'REQUEST_CHANGES';
      if (value.startsWith('APPROVE')) return 'APPROVE';
      if (value.startsWith('COMMENT')) return 'COMMENT';
    }
  }

  // No valid VERDICT: line found but the consult ran — treat as COMMENT (non-blocking skip)
  return 'COMMENT';
}

/**
 * Header field a consult lane writes when it skipped rather than reviewed (#2049). Its file still
 * carries `VERDICT: COMMENT`, so the skip stays non-blocking; this field is what lets porch say
 * how many reviewers really ran.
 */
export const LANE_SKIPPED_FIELD = 'LANE_SKIPPED:';

/**
 * The reason a lane skipped, or null for a review that ran. Read from the leading `---` header
 * only, which the lane writes itself — never from review prose that might quote the field.
 */
export function parseLaneSkip(output: string): string | null {
  const header = output.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!header) return null;
  const line = header[1].split(/\r?\n/).find((l) => l.startsWith(LANE_SKIPPED_FIELD));
  return line ? line.slice(LANE_SKIPPED_FIELD.length).trim() : null;
}

/**
 * "2 of 3 reviewers ran; gemini skipped: <reason>" — what a person deciding a gate needs to know
 * about the reviews it rests on, so nobody has to write it by hand (#2049).
 */
export function formatReviewerCount(reviews: Pick<ReviewResult, 'model' | 'skipped'>[]): string {
  const skipped = reviews.filter(r => r.skipped !== undefined);
  return [
    `${reviews.length - skipped.length} of ${reviews.length} reviewers ran`,
    ...skipped.map(r => `${r.model} skipped: ${r.skipped}`),
  ].join('; ');
}

/**
 * Check if all reviewers approved (unanimity required).
 *
 * Returns true only if ALL reviewers explicitly APPROVE.
 * COMMENT counts as approve (non-blocking feedback).
 * CONSULT_ERROR and REQUEST_CHANGES block approval.
 */
export function allApprove(reviews: ReviewResult[]): boolean {
  if (reviews.length === 0) return true; // No verification = auto-approve
  return reviews.every(r => r.verdict === 'APPROVE' || r.verdict === 'COMMENT');
}

