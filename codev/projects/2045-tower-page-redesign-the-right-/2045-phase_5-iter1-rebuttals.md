# Phase 5, iteration 1: responses to review

Fixes in commit 284456657; the spec correction in 3d014dcec.

## Codex (REQUEST_CHANGES): both points taken

1. **Only the outer shape of a read was checked.** Agreed: `architects: [null]` or a decision
   `items: [null]` would have reached the models and thrown inside the view. The checks moved into
   `apps/web/src/site/reportShapes.ts` and now cover every field a model reads, down to each architect
   row, builder row (plan phases, PR, served state and its ask) and decision item (stamp, options).
   An answer with one bad entry fails as a malformed read: "Tower's answer was not in the expected
   form", with the last good data kept. Tests: `reportShapes.test.ts` (each nested kind refused, the
   full contract with every nullable field accepted), and in `siteReads.test.ts` a bad entry after a
   good read keeps the good data and records the failure.
2. **"No harness installed" contradicts R1.** Agreed: R1 leaves out every harness not installed, so
   with none installed the line has no harness figure. Test updated.

## Claude (APPROVE): notes taken in place

- The cloud states that stay silent (`error`, `deregistered`) are named in a comment and pinned by a test.
- The 10 GB disk rule no longer needs the volume's size; tested with a size not known.
- Each agent's reading is computed once per tree and handed to both the row and the workspace figures.
- Folded (finished) builders no longer count toward a workspace's asking, working or activity, so no
  "1 asking" chip or default expansion with nothing visible. Tested.
- `stop()` now aborts the reads still in flight. Tested.
- The asking wording: the architect ruled (3 Dec) to keep `describeNeedsInput`'s words; the spec's R6
  example and Desired State line now match.
- R13a's once-only "unreachable" also needs the event stream down, and only the page sees the stream.
  So the view combines the two in phase 6. Recorded in the thread.

Checks after the fixes: the Site tests (11 files, 180 tests) pass; apps/web `tsc --noEmit` and the
type-check of the new test files are clean.
