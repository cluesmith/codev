/**
 * Review-shape audit (#2152) — names a local SPIR/ASPIR protocol.json that still has the old review
 * shape.
 *
 * #2152 changed the shipped SPIR and ASPIR to one spec round, one plan round and no review per plan
 * phase. `codev update` never rewrites a local protocol copy (it is the user's override), so a
 * project whose `codev/protocols/spir/protocol.json` predates the change keeps a review after
 * every plan phase without being told why. This finds that copy so `codev update` can say so.
 *
 * The test is the `opt_in` mark on the per-plan-phase review: it did not exist before #2152, so a
 * copy without it has the old shape. Round counts alone are not the test — a copy that carries the
 * mark and sets three spec rounds is a deliberate choice, not a leftover.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { hostPaths } from './platform/host-paths.js';
import { resolveCodevFile } from './skeleton.js';

export const REVIEW_SHAPE_PROTOCOLS = ['spir', 'aspir'] as const;

export interface ReviewShapeNotice {
  protocol: string;
  /** Path relative to the workspace root. */
  displayPath: string;
  /** `max_iterations` of `specify` and `plan` in the copy, undefined where the copy sets none. */
  specRounds?: number;
  planRounds?: number;
}

interface RawPhase {
  id?: unknown;
  type?: unknown;
  max_iterations?: unknown;
  verify?: { opt_in?: unknown } | null;
}

/** Local SPIR/ASPIR protocol.json copies (`.codev/` or `codev/`) that still review every plan phase. */
export function auditReviewShape(workspaceRoot: string): ReviewShapeNotice[] {
  const notices: ReviewShapeNotice[] = [];
  const localTiers = [path.join(workspaceRoot, '.codev') + path.sep, path.join(workspaceRoot, 'codev') + path.sep];
  for (const protocol of REVIEW_SHAPE_PROTOCOLS) {
    const resolved = resolveCodevFile(`protocols/${protocol}/protocol.json`, workspaceRoot);
    if (!resolved || !localTiers.some(tier => resolved.startsWith(tier))) continue;
    let phases: RawPhase[];
    try {
      const json = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
      phases = Array.isArray(json?.phases) ? json.phases : [];
    } catch {
      continue; // An unparseable copy fails loudly in porch itself; nothing to say about its shape.
    }
    const stepReview = phases.find(p => p?.type === 'per_plan_phase' && p.verify)?.verify;
    if (!stepReview || stepReview.opt_in === true) continue;
    const rounds = (id: string) => {
      const value = phases.find(p => p?.id === id)?.max_iterations;
      return typeof value === 'number' ? value : undefined;
    };
    notices.push({
      protocol,
      displayPath: hostPaths().toForwardSlashes(path.relative(workspaceRoot, resolved)),
      specRounds: rounds('specify'),
      planRounds: rounds('plan'),
    });
  }
  return notices;
}

/** One line per copy: what it still does, and the two ways to take the new shape. */
export function formatReviewShapeNotice(n: ReviewShapeNotice): string {
  const rounds = (label: string, value: number | undefined) =>
    value === undefined ? '' : `, ${value} ${label} round${value === 1 ? '' : 's'}`;
  return (
    `\`${n.displayPath}\` is a local copy with the review shape from before #2152: a review after every plan phase` +
    `${rounds('spec', n.specRounds)}${rounds('plan', n.planRounds)}. The shipped ${n.protocol.toUpperCase()} now runs ` +
    `one spec round, one plan round and no review per plan phase. To take it, remove the copy, or set ` +
    `\`"max_iterations": 1\` on \`specify\` and \`plan\` and \`"opt_in": true\` in \`implement\`'s \`verify\`. ` +
    `Either way, a project already running keeps its review per plan phase (fixed when porch started it); ` +
    `the spec and plan round limits change at once, for running projects too.`
  );
}
