# air-2073 thread — CI: status-only pushes should not rerun the full checks

## 2026-12-04 — implement

- Only `test.yml` and `e2e.yml` run on `pull_request`; the other four workflows are
  schedule/dispatch only. Both got a `push-kind` job; every heavy job `needs` it.
- Reads via the REST API (compare for the merge base, commits/{sha} for files and parents,
  workflows/{file}/runs?head_sha= for runs), not git: no deep checkout, and a sparse checkout
  of `scripts/ci` is all the job needs.
- Heavy jobs use `if: ${{ !cancelled() && needs.push-kind.outputs.skip != 'true' }}`, not the
  bare form in the issue. Reason: with the bare form a *failed* push-kind skips every heavy
  job, skipped required checks count as passing in branch protection, and the PR would be
  mergeable untested. `!cancelled()` makes a failed push-kind run everything.
- Surprise: required checks include `CLI Tests (ubuntu-latest)` / `(macos-latest)`, a matrix
  in e2e.yml. A matrix job skipped by job-level `if:` never expands, so those required checks
  would wait forever. Split into two named jobs sharing steps through a YAML anchor (Actions
  supports anchors since 2025-09, no merge keys).
- Multiple runs on the same code (reopen, a full run on a status commit): the issue's rule 3
  is "if one concluded success". Tightened to "at least one completed, all completed ones
  success": a later failure on the same code must not be hidden behind an earlier success.
  Runs still in progress neither grant nor block (porch approve's two quick status pushes
  would otherwise always run in full).
- Empty commits are code commits: an empty push is how people ask CI to run again.
- `codev check pr` counts skipped as passed (Spec 1951), so a skipped head reads `ok`, not
  "not run". Confirm on the live demo before deciding whether it needs a change.

## 2026-12-04 — PR #2081

- porch's full-suite check failed twice under load (~24, ~32) on tests this PR does not touch
  (spec-2041-harness-checks, pir-1233 session-launch-loop, spec-1647 posix-script-exec); all
  pass in isolation; architect filed them on #2076 and had me wait for load < 10 (22 min)
  before one more run, which passed.
- Backtest of `decide()` on the last 50 status-only PR pushes (test.yml and e2e.yml alike):
  24 would skip, 15 ran in full because the earlier run was still going, 11 had no run on
  the same code (push carried the code commit under a status head), 0 failed.
- CMAP: codex REQUEST_CHANGES (commit file-list pagination: fixed with per_page=300 + Link
  rel="next"; live demo missing), claude REQUEST_CHANGES (PR body claimed the demo while
  pending; anchor/required checks need live proof). Both resolved.
- Live: `porch done --pr` pushed status-only f562b29 over green 5836ad2. Both workflows
  finished in 9 s / 17 s, every heavy job skipped, all six required checks reported
  SKIPPED with rollup SUCCESS; mergeState BLOCKED only on review. `codev check pr` reads
  `ok  checks  head f562b29: porch-only, 10 passed` (skipped counted as passed), so no
  change there.
