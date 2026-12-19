# #2475 — UI kit, step 1

Implement: AIR issue is the spec. The Tower template is the named exception to
the apps/web source scope. No dependencies, embed changes, or new mobile
removal entry point: the existing removal trigger is in the desktop split view.

The architect confirmed the mobile scope: the Tower keeps its single tab row
at 360 px, including the existing Attention-count test. We kept its inline
spacing and font compact and made the targets taller; the workspace's existing
independently scrollable tab strip still handles arbitrary tab counts.

Implement verified: web types and unit tests, 390×844 coarse-pointer workspace
and dialog Playwright tests, and both 360/390 px checks against a scratch Tower.
The dialog tests use the real desktop trigger at phone dimensions without
adding a phone entry point. Cancel gets initial focus; Tab and Shift+Tab cycle
inside, Escape returns to the close control, and axe found no dialog violations.
Unit tests didn't need a ResizeObserver stub.

At 390 px, main → branch: workspace tabs and desktop architect strip 34 → 45
px, Tower tabs with “Attention 3 1 stuck” 41 → 45 px (still one row),
terminal toolbar 42 → 54 px, and terminal sizing notice 36 → 49 px.
Main-left / branch-right captures are in `codev/reviews/air-2475/`.
The trial Tower runner was smoke-tested with stand-in architects; pressing
Escape in the real page returned focus and the stop file cleaned up the run.

PR phase: Porch build and unit checks passed. The full local web Playwright run
had two intermittent Conversation tests; both passed three focused reruns and
also passed in a complete main comparison. No tests were skipped or changed to
handle those failures. The PR body lists both with the observed errors.

Before requesting the PR gate: the second full web Playwright run passed (200
passed, 8 existing opt-in skips). Codex requested the final-head Dashboard E2E
run, with no code findings. Claude review is deferred to the gate head; no
verdict was recorded. The on-demand workflow is to be dispatched once on that
same head.

Integration after the gate request: #2474 merged first. Merged origin/main
without conflicts and pushed 1fea4e726; Dashboard E2E run 50470474634,
Tests run 50470470893, and CLI Integration run 50470470892 all target that
head. CLI Integration succeeded. The GitHub API secondary rate limit
interrupted status reads for the remaining runs; this is not a test result.
No approval or merge until all checks are confirmed green.

Confirmed all three runs green on 1fea4e726, including the rerun of Dashboard
E2E after #2474. Architect relayed the owner's merge decision; proceeding via
Porch, with merge contingent on CLEAR for the exact final head.
