# Spec 2303: answers to the PR's reviews (iteration 1)

Codex: REQUEST_CHANGES. Claude: APPROVE, with notes. One of Codex's two points is done; the other is reported for
the architect and the owner to decide, not changed here. Claude's first note is a real fault and is fixed.

## Codex

1. **The 5,000-entry criterion was missed in one run of 30 (1,153 ms against 1 s).** Not changed. The spec is
   approved, and whether its criterion stands is the owner's to decide, not mine. What was measured is in the review
   and the PR text, unchecked: Tower's answer took 15 ms at the median and 48 ms at most; the whole command 637 ms at
   the median; starting `afx` alone (`afx --version`) took 520 ms at the median and 927 ms at most, on a machine busy
   with other builders' suites. An index, the plan's remedy, would shorten the 15 ms and nothing else, so none was
   added. The gate message says that this criterion was missed once.
2. **No clean full-suite run on the final commit.** Done. On `60321b01e`, the head the reviews read: the build, the
   whole `packages/codev` unit suite (17,573 passed, 0 failed) and the six end-to-end files this touches (28 tests)
   all passed. Since then one CLI function and its test have changed (Claude's note 1, below), so the suite runs
   again on the new head before the gate. The review records both runs.

## Claude

1. **`show <closed-id>` fails when the log knows no workspace by the detected root's spelling.** Right, and
   reachable: a workspace registered under a symlink's path, with `afx` run from its resolved path. `show` then
   stopped with "Tower has no record of a workspace at …" where it used to print the item's questions. Fixed:
   `closedEntries` reads `workspace-unknown` as "nothing logged here", so `show` prints what it printed before. A
   test covers it, and fails without the fix.
2. **`describe` throws on a `removed:` key with no row naming it, failing the whole read.** Kept as it is. Both rows
   are written in the removal's one transaction, so the case is a damaged database, and this repository's rule is
   to fail loudly there rather than guess a name: a fallback would print a key as if it were a workspace.
3. **Import refuses a path with log rows also for an archive with no log.** Kept, on purpose. Importing onto a path
   that holds another workspace's log would give the copy a history that is not its own. The spec's refusal is of
   the path, not of the archive's part. Removal moves its rows off the path, so this is met only when a workspace's
   records are still there.
4. **The timing miss.** As Codex 1.
5. **Two test files from #2294's work may conflict when that PR merges.** Named in the PR text and the review; the
   commits are identical to the ones on that branch, so git takes them as one.
6. **`limit` bounds the answer, not the work.** Agreed, and accepted by the spec at this volume. Left as it is.
