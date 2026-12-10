/**
 * Spec 1280 — replacement for retired assertion R1.
 *
 * R1 retired the pure-addition diff of the three builder-prompts against their PRE-746
 * baselines. That assertion proved Spec 746's Baked Decisions paragraph was ADDED without
 * destroying prior content — true and useful at the moment of addition, but as a standing
 * assertion it forbade any future deletion-rewrite of those files forever.
 *
 * The protection worth keeping is narrower and survives rewrites: **once this project has
 * finished rewriting a prompt, later edits must not silently delete from it.** So the same
 * machinery is re-anchored on POST-1280 baselines.
 *
 * ANTI-VACUITY, INVERTED FOR THE NEW ERA
 * --------------------------------------
 * 746's pollution check asserted its baseline did NOT contain '## Baked Decisions' — proving
 * the baseline predated the edit it verified. The equivalent guarantee here runs the other way:
 * the post-1280 baseline MUST contain '## Baked Decisions'. If a future edit strips 746's
 * content and someone re-baselines to hide it, the new baseline lacks the heading and this
 * fails. Without that check, re-baselining would silently launder a deletion — which is exactly
 * the failure mode R1's analysis identified and declined to ship.
 *
 * R2 (approved 2026-08-04) extends the same machinery to the two SPIR/ASPIR specify.md drafting
 * prompts, whose Phase 2 pure-addition guard R1 left in force and Phase 5 retired. Their
 * anti-vacuity string is the literal `Baked Decisions` (specify.md carries the clause as a bullet,
 * not a `## Baked Decisions` heading like the builder-prompts). Full trace:
 * codev/resources/1280-retirements.md (R2).
 *
 * R3 (approved 2026-08-06) does the same for air/implement.md — the last PHASE_2 file — after
 * Phase 6's P1 rewrite retired its pure-addition guard. Full trace: 1280-retirements.md (R3).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const baselineDir = path.join(repoRoot, 'packages/codev/src/__tests__/fixtures/spec-1280-baselines');

// pir added by #1903 (post-#1903 baseline): PIR's builder-prompt gained Baked Decisions there.
const GUARDED = ['spir', 'aspir', 'air', 'pir'] as const;
const baselinePath = (p: string) => path.join(baselineDir, `${p}-builder-prompt.md.baseline`);
const currentPath = (p: string) =>
  path.join(repoRoot, 'codev/protocols', p, 'builder-prompt.md');

/** Every baseline line must reappear, in order, in the current file. */
function expectNoDeletion(label: string, baseline: string, current: string): void {
  const base = baseline.split('\n');
  const curr = current.split('\n');
  let bi = 0;
  for (let ci = 0; bi < base.length && ci < curr.length; ci++) {
    if (base[bi] === curr[ci]) bi++;
  }
  if (bi < base.length) {
    throw new Error(
      `${label}: content deleted since the Spec 1280 baseline — line ${bi + 1} ` +
        `("${base[bi]}") no longer present in order. If the removal is intentional, ` +
        `record it in codev/resources/1280-retirements.md and re-baseline in the same commit.`,
    );
  }
}

describe('Spec 1280 — builder-prompts do not silently lose content (replaces R1)', () => {
  for (const p of GUARDED) {
    describe(p, () => {
      it('has a post-1280 baseline committed', () => {
        expect(
          fs.existsSync(baselinePath(p)),
          `missing baseline for ${p}; the guard cannot protect what it has no reference for`,
        ).toBe(true);
      });

      it('anti-vacuity: the baseline carries Spec 746 content', () => {
        // If someone strips Baked Decisions and re-baselines to hide it, the new baseline
        // fails here rather than passing silently.
        const baseline = fs.readFileSync(baselinePath(p), 'utf-8');
        expect(baseline).toContain('## Baked Decisions');
        expect(baseline.toLowerCase()).toContain('do not autonomously');
      });

      it('no baseline line has been deleted', () => {
        expectNoDeletion(
          `${p} builder-prompt`,
          fs.readFileSync(baselinePath(p), 'utf-8'),
          fs.readFileSync(currentPath(p), 'utf-8'),
        );
      });

      it('the skeleton twin still matches', () => {
        const ours = fs.readFileSync(currentPath(p), 'utf-8');
        const skeleton = fs.readFileSync(
          path.join(repoRoot, 'codev-skeleton/protocols', p, 'builder-prompt.md'),
          'utf-8',
        );
        expect(skeleton).toBe(ours);
      });
    });
  }
});

// R2 (Spec 1280, approved 2026-08-04): the two SPIR/ASPIR specify.md drafting prompts, re-anchored
// on post-1280 baselines after Phase 5's P1/P2 rewrite retired their pre-746 pure-addition guard.
const GUARDED_SPECIFY = ['spir', 'aspir'] as const;
const specifyBaselinePath = (p: string) => path.join(baselineDir, `${p}-specify.md.baseline`);
const specifyCurrentPath = (p: string) =>
  path.join(repoRoot, 'codev/protocols', p, 'prompts/specify.md');

describe('Spec 1280 — SPIR/ASPIR specify.md do not silently lose content (replaces R2)', () => {
  for (const p of GUARDED_SPECIFY) {
    describe(`${p} specify.md`, () => {
      it('has a post-1280 baseline committed', () => {
        expect(
          fs.existsSync(specifyBaselinePath(p)),
          `missing baseline for ${p} specify.md; the guard cannot protect what it has no reference for`,
        ).toBe(true);
      });

      it('anti-vacuity: the baseline carries Spec 746 content', () => {
        // specify.md carries the Baked Decisions clause as a bullet, not a `## Baked Decisions`
        // heading — so the anti-vacuity string is the literal `Baked Decisions`. If someone strips
        // it and re-baselines to hide the deletion, the new baseline fails here rather than passing.
        const baseline = fs.readFileSync(specifyBaselinePath(p), 'utf-8');
        expect(baseline).toContain('Baked Decisions');
        expect(baseline.toLowerCase()).toContain('do not autonomously');
      });

      it('no baseline line has been deleted', () => {
        expectNoDeletion(
          `${p} specify.md`,
          fs.readFileSync(specifyBaselinePath(p), 'utf-8'),
          fs.readFileSync(specifyCurrentPath(p), 'utf-8'),
        );
      });

      it('the skeleton twin still matches', () => {
        const ours = fs.readFileSync(specifyCurrentPath(p), 'utf-8');
        const skeleton = fs.readFileSync(
          path.join(repoRoot, 'codev-skeleton/protocols', p, 'prompts/specify.md'),
          'utf-8',
        );
        expect(skeleton).toBe(ours);
      });
    });
  }
});

// R3 (Spec 1280, approved 2026-08-06): air/implement.md — the last PHASE_2 file — re-anchored on a
// post-1280 baseline after Phase 6's P1 rewrite retired its pre-746 pure-addition guard.
const airImplementBaseline = path.join(baselineDir, 'air-implement.md.baseline');
const airImplementCurrent = path.join(repoRoot, 'codev/protocols/air/prompts/implement.md');

describe('Spec 1280 — air/implement.md does not silently lose content (replaces R3)', () => {
  it('has a post-1280 baseline committed', () => {
    expect(
      fs.existsSync(airImplementBaseline),
      'missing baseline for air/implement.md; the guard cannot protect what it has no reference for',
    ).toBe(true);
  });

  it('anti-vacuity: the baseline carries Spec 746 content', () => {
    const baseline = fs.readFileSync(airImplementBaseline, 'utf-8');
    expect(baseline).toContain('Baked Decisions');
    expect(baseline.toLowerCase()).toContain('do not autonomously');
  });

  it('no baseline line has been deleted', () => {
    expectNoDeletion(
      'air/implement.md',
      fs.readFileSync(airImplementBaseline, 'utf-8'),
      fs.readFileSync(airImplementCurrent, 'utf-8'),
    );
  });

  it('the skeleton twin still matches', () => {
    const ours = fs.readFileSync(airImplementCurrent, 'utf-8');
    const skeleton = fs.readFileSync(
      path.join(repoRoot, 'codev-skeleton/protocols/air/prompts/implement.md'),
      'utf-8',
    );
    expect(skeleton).toBe(ours);
  });
});

// R4 (Spec 1280, class-pre-approved, applied 2026-08-06): spir spec-review.md + plan-review.md —
// the first two PHASE_3 consult-types — re-anchored on post-1280 baselines after Phase 7's P1/P2
// rewrite retired their pre-746 pure-addition guard. Full trace: 1280-retirements.md (R4).
const GUARDED_SPIR_CONSULT = ['spec-review', 'plan-review'] as const;
const consultBaselinePath = (n: string) => path.join(baselineDir, `spir-${n}.md.baseline`);
const consultCurrentPath = (n: string) =>
  path.join(repoRoot, 'codev/protocols/spir/consult-types', `${n}.md`);

describe('Spec 1280 — spir consult-types do not silently lose content (replaces R4)', () => {
  for (const n of GUARDED_SPIR_CONSULT) {
    describe(`${n}.md`, () => {
      it('has a post-1280 baseline committed', () => {
        expect(
          fs.existsSync(consultBaselinePath(n)),
          `missing baseline for spir ${n}.md; the guard cannot protect what it has no reference for`,
        ).toBe(true);
      });

      it('anti-vacuity: the baseline carries Spec 746 content', () => {
        const baseline = fs.readFileSync(consultBaselinePath(n), 'utf-8');
        expect(baseline).toContain('Baked Decisions');
        expect(baseline.toLowerCase()).toContain('do not autonomously');
      });

      it('no baseline line has been deleted', () => {
        expectNoDeletion(
          `spir ${n}.md`,
          fs.readFileSync(consultBaselinePath(n), 'utf-8'),
          fs.readFileSync(consultCurrentPath(n), 'utf-8'),
        );
      });

      it('the skeleton twin still matches', () => {
        const ours = fs.readFileSync(consultCurrentPath(n), 'utf-8');
        const skeleton = fs.readFileSync(
          path.join(repoRoot, 'codev-skeleton/protocols/spir/consult-types', `${n}.md`),
          'utf-8',
        );
        expect(skeleton).toBe(ours);
      });
    });
  }
});

// R6 (Spec 1280, class-pre-approved, applied 2026-08-06): the last four PHASE_3 consult-types —
// aspir spec/plan-review + air impl/pr-review — re-anchored on post-1280 baselines after Phase 8's
// P1/P2 rewrite retired their pre-746 pure-addition guard. Full trace: 1280-retirements.md (R6).
const GUARDED_R6_CONSULT: Array<{ proto: string; name: string }> = [
  { proto: 'aspir', name: 'spec-review' },
  { proto: 'aspir', name: 'plan-review' },
  { proto: 'air', name: 'impl-review' },
  { proto: 'air', name: 'pr-review' },
];

describe('Spec 1280 — aspir/air consult-types do not silently lose content (replaces R6)', () => {
  for (const { proto, name } of GUARDED_R6_CONSULT) {
    const baseline = path.join(baselineDir, `${proto}-${name}.md.baseline`);
    const current = path.join(repoRoot, 'codev/protocols', proto, 'consult-types', `${name}.md`);
    describe(`${proto} ${name}.md`, () => {
      it('has a post-1280 baseline committed', () => {
        expect(
          fs.existsSync(baseline),
          `missing baseline for ${proto} ${name}.md; the guard cannot protect what it has no reference for`,
        ).toBe(true);
      });

      it('anti-vacuity: the baseline carries Spec 746 content', () => {
        const b = fs.readFileSync(baseline, 'utf-8');
        expect(b).toContain('Baked Decisions');
        expect(b.toLowerCase()).toContain('do not autonomously');
      });

      it('no baseline line has been deleted', () => {
        expectNoDeletion(`${proto} ${name}.md`, fs.readFileSync(baseline, 'utf-8'), fs.readFileSync(current, 'utf-8'));
      });

      it('the skeleton twin still matches', () => {
        const ours = fs.readFileSync(current, 'utf-8');
        const skeleton = fs.readFileSync(
          path.join(repoRoot, 'codev-skeleton/protocols', proto, 'consult-types', `${name}.md`),
          'utf-8',
        );
        expect(skeleton).toBe(ours);
      });
    });
  }
});

// #1903: the PIR prompts, anchored on baselines captured from #1903's rewrite. Not a Spec 1280
// retirement — these files had no guard before. Each anti-vacuity string is content the file
// must keep: the Baked Decisions carveout where #1903 added one, and for review.md (no Baked
// Decisions) the pr-gate rule and the forge concepts it routes through.
const GUARDED_PIR: Array<{ name: string; rel: string; mustContain: string[] }> = [
  { name: 'plan', rel: 'prompts/plan.md', mustContain: ['Baked Decisions', 'do not autonomously'] },
  { name: 'implement', rel: 'prompts/implement.md', mustContain: ['Baked Decisions', 'do not autonomously'] },
  {
    name: 'review',
    rel: 'prompts/review.md',
    // R11 (Spec 1229): the merge comes from porch's merge task, not a {{pr_merge_command}} copy.
    mustContain: ['porch approve {{project_id}} pr --a-human-explicitly-approved-this', '{{pr_create_command}}', 'merge task'],
  },
  { name: 'pr-review', rel: 'consult-types/pr-review.md', mustContain: ['Baked Decisions', 'do not autonomously'] },
];

describe('#1903 — PIR prompts do not silently lose content', () => {
  for (const { name, rel, mustContain } of GUARDED_PIR) {
    const baseline = path.join(baselineDir, `pir-${name}.md.baseline`);
    const current = path.join(repoRoot, 'codev/protocols/pir', rel);
    describe(`pir ${rel}`, () => {
      it('has a baseline committed', () => {
        expect(
          fs.existsSync(baseline),
          `missing baseline for pir ${rel}; the guard cannot protect what it has no reference for`,
        ).toBe(true);
      });

      it('anti-vacuity: the baseline carries the content the file must keep', () => {
        const b = fs.readFileSync(baseline, 'utf-8').toLowerCase();
        for (const s of mustContain) expect(b).toContain(s.toLowerCase());
      });

      it('no baseline line has been deleted', () => {
        expectNoDeletion(`pir ${rel}`, fs.readFileSync(baseline, 'utf-8'), fs.readFileSync(current, 'utf-8'));
      });

      it('the skeleton twin still matches', () => {
        const ours = fs.readFileSync(current, 'utf-8');
        const skeleton = fs.readFileSync(path.join(repoRoot, 'codev-skeleton/protocols/pir', rel), 'utf-8');
        expect(skeleton).toBe(ours);
      });
    });
  }
});
