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
