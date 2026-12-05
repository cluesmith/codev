# bugfix-836 thread — porch `none` / `parent` consultation dead-ends per-plan-phase protocols

## 2026-12-05 — investigate

Reproduced against current source (scratch driver: temp workspace, SPIR-shaped protocol, two plan
phases, `.codev/config.json` `porch.consultation.models` set to each mode, `done` then `next` three
times):

- `none`: `done` says "run porch next"; `next` says "Consultation skipped … Run: porch done". The plan
  phase never leaves `phase_a`.
- `parent`: same loop with "Request architect review: phase-review-phase_a"; `porch approve …
  phase-review-phase_a` fails with `Unknown gate`. `next` also returns `status: tasks`, not
  `gate_pending`, so nothing reading the status sees a gate either.

Root cause (`packages/codev/src/commands/porch/next.ts`, `handleBuildVerify`): a plan phase advances
only in `handleVerifyApproved`, reached after every lane's review file is in and approves. The `none`
and `parent` branches return before that. `porch done`, for a phased protocol with plan phases
left, always hands the advance back to `next`. Neither side moves.

Non-phased build_verify phases are not stuck in `none` mode: `done` requests the phase's gate or
advances the protocol phase itself. In `parent` mode they hit the same fictitious gate.

Intent of `parent` (issue #614, Spec 618): emit a real `phase-review-<plan phase or phase>` gate the
architect approves with `porch approve`. So the fix registers it rather than inventing new semantics.

Plan:
- `none`: in `next`, with a plan phase in progress, take the approved-review path with no reviews.
  Non-phased phases keep today's "run porch done" task. Task text no longer names
  `porch.consultation.models` (the live case set it under `byProtocol.spir.modelsByType.impl`).
- `parent`: write `phase-review-<x>` into `state.gates` as pending (requested), return
  `gate_pending`; once approved, take the approved-review path.
- `rollback`: clear `phase-review-*` gates for the target phase and later, so a rewound plan phase
  is reviewed again instead of advancing on a stale approval.
- `approve`: for a `phase-review-*` gate, point at `porch next` (the advance happens there).

## 2026-12-05 — fix

Done as planned, plus one case found while writing it: `porch skip-phase` on a plan phase whose
review gate is still pending now drops that gate. Left pending, `porch pending` and the dashboard
(`overview.ts` `findBlockedGate` scans every gate in status.yaml) would show the builder blocked on
it for good. Rollback gets the matching cleanup for approved ones.

A gated non-phased phase under `parent` now takes two decisions: the architect's
`phase-review-<phase>`, then the phase's own human gate (e.g. `spec-approval`). That is the #614
design (the review gate replaces the consult lanes, not the human gate); flagged in the PR in case
the architect wants the review folded into the human gate instead.

Regression tests (`bugfix-836-none-parent-consultation.test.ts`, 13): 12 fail on the unfixed code;
the once-phase guard passes both ways by design.

Worktree setup note: running vitest here needed `codev-types`, `codev-sdk` and `codev-core` built
first (`pnpm --filter <pkg> build`); a fresh install leaves their `dist/` empty.
