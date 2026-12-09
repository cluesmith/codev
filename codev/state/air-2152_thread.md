# air-2152 thread

Issue #2152: SPIR and ASPIR get one spec round, one plan round, no review per plan step by
default, up to three PR rounds, and a fixed architect integration review before the PR decision.
Also closes #2085 (a gate reached at the round limit said "All reviewers approved!").

## Decisions

- **The default lives in the protocol.** `verify.opt_in: true` on SPIR/ASPIR's `implement`
  review. Porch resolves an opt-in review to "none" unless config names its type at
  `porch.consultation.byProtocol.<p>.modelsByType.impl` or `modelsByType.impl`. The `models` keys
  alone do not turn it on. Precedence in `consult-lanes.ts` is unchanged; `namesReviewType` only
  decides whether the opt-in default applies.
- **One resolver.** `resolveVerifyLanes` (porch/config.ts) is the one function `next`, `done`,
  the reviewer count and `status` ask.
- **Item 5 (in-flight projects).** The architect accepted this shape in words (2026-12-09 15:58 UTC).
  `porch init` writes `opt_in_reviews: true` when the protocol carries the mark. With no field,
  the project keeps the old behaviour for life, so a review can never switch on or off mid-step.
  The round limit is not frozen: a project at round 2–3 of specify/plan picks up the 1-round
  limit, answers the reviewers, then stops at the gate (SPIR) or moves on (ASPIR).
- **`porch.maxIterations`** did not exist; added: `{ "<protocol>": { "<phase>": N } }`, validated
  at config load (alias keys, reviewed phases only, whole numbers ≥ 1).
- **#2085.** The gate text is derived from the verdicts. At the limit it reads "Review round limit
  (N) reached at round M with changes still requested: …". The gate record's reviewers line and
  the `afx send` notice also name who still asked for changes. A pre-existing bug fixed alongside:
  the force-advance notice read `state.iteration` after it had been reset to 1.

## Surprise

The issue assumed `codev update` refreshes an unedited protocol copy and writes `.codev-new`
beside an edited one. That holds for skills and CLAUDE.md/AGENTS.md only; protocols have no
shipped-hash list. The architect ruled: test what is true (no local copy → the shipped protocol
loads; a local copy keeps its shape) and add a `codev update` notice naming a local SPIR/ASPIR
copy without the opt-in mark. Option (b), a shipped-hash refresh for protocols, is the
architect's follow-up.

## Not done here

- The release-notes line is in the PR body, for the architect's `docs/vscode-changelog` branch.
  UNRELEASED.md is edited there, not on main.
- CLAUDE.md/AGENTS.md (repo and templates) state no round counts, so they are untouched.

## Implement → PR (18:40 UTC)

- `porch done` took three runs. Run 1: the Spec 1280 deletion guard failed because I had
  rewritten a baseline line of specify.md/plan.md. The fix keeps the baseline lines and adds the
  one-round note as its own paragraph. Run 2: one flaky test,
  `bugfix-1853-check-output.test.ts` "prints the end of the output…". It passed 3/3 alone and in
  run 1, my change does not touch checks.ts, and the architect was told. Run 3: green (suite
  528 s).
- Merged main at the two boundaries the architect named (25a6dee7e, then 736a8dc5a); both clean.
  736a8dc5a adds the `tar-stream` dependency, so a worktree build needs `pnpm install` first.
- `resources/risk-triage.md` (both trees) listed ASPIR features as Low risk ("read PR, tell
  builder to merge"). That contradicted the fixed integration review, so it now states the
  SPIR/ASPIR step whatever the tier.
