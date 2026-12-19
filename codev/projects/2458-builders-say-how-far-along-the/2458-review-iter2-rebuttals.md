# PR 2458 — iteration 2 rebuttal

## codex (REQUEST_CHANGES)

1. **Once-phase tasks do not end with the estimate fragment.** Agreed, and changed. The plan's
   criterion says every phase task ends with it. `handleOncePhase` took `buildPhasePrompt`'s
   output, which already ended with the fragment, and then appended the checks and the
   `porch done` line after it. It now builds from `composePhasePrompt` (exported; the prompt
   without the fragment), appends the checks and the `porch done` line, and ends the whole task
   with `withEstimateFragment`, as the verify task already did. The build-verify tasks still take
   `buildPhasePrompt`, whose output is the whole task description. New test in
   `spec-2458-porch-progress.test.ts`: `next()` on a once phase with a check returns a task that
   holds the checks line and the `porch done` line, then the section once, at the end, for this
   project. I checked the test against the old order: it fails there, and passes with the fix.

## claude (APPROVE)

1. **The cockpit harness is still unrun.** Disclosed. The reviewer read scenario 17 and its
   fixture and found them consistent. The note that the Work view hides the column under 600px
   is taken: the scenario's checks hold at either width.
2. **The dashboard-e2e verdict is second-hand.** The run is linked in the PR. The architect can
   confirm #2473 at the gate with `gh run view 50365691159` and the two other branches' runs
   (50363732470 and 50355774801).
3. **The "Progress" heading** is raised at the gate, as before.
