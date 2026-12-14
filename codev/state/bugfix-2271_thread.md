# bugfix-2271 thread

Issue #2271: `porch rollback` to a reviewed phase keeps the old review round as spent, so the redone
phase reaches its gate without a new review.

## Investigate

What `porch next` reads to call a round spent is not in `status.yaml`: rollback already clears
`iteration`, `build_complete` and `history`. It is the review files on disk. `findReviewFiles`
(next.ts) looks for `<id>-<phase>-iter<iteration>-<model>.txt`; rollback resets `iteration` to 1,
so the redone phase's round 1 is the old round 1. Once `porch done` marks the build complete, `next`
finds the old files and requests the gate (all approve), or finds the old rebuttal too and
force-advances at the round limit of 1.

The other two paths named in the issue reach the gate as well:

- `done` globs `iter*`: any round on file satisfies it, and a second `porch done` requests the gate
  with the old files counted as "3 of 3 reviewers ran".
- `gate` checks no review at all: rollback cleared `requested_at`, so `porch gate` requests it at once.

Also found: `consult` without `--output` (what the BUGFIX/AIR PR prompts run) writes
`iter<status iteration>`, so after a rollback it would overwrite the old record.

Reproduced all three with a throwaway vitest (specify review → approve → plan → rollback to specify).

Proposed fix, sent to the architect before building: rollback records `prior_review_rounds` per
phase and plan phase it resets (the highest round on disk); every reader and writer of round files
names a round as `iter<prior + iteration>`; `done` counts only the current round; `gate` refuses an
unrequested build_verify gate until the build and the current round's reviews are in.

Out of scope, to name in the PR: a pre-approved artifact (`approved:` frontmatter) still makes
`next` skip a redone phase.

## Fix

The architect approved the five points, with three conditions: the gate check follows what each
phase's verify requires (consultation off, and lanes that skip without blocking, reach the gate as
before); a status.yaml from before the fix reads as zero, and the PR says what that means; merge
main once the context-refresh fix lands, since it touches the same files.

Built as proposed. `review-round.ts` holds the round numbering and the reads. `done` and `gate`
share one check of the current round, and the reviewer count leaves out rounds from before the
last rollback. The rollback notice lists the phases that owe a new round, in protocol order: the
first full-suite run caught the order following the directory listing instead. A "Rolling back"
section in the porch skill (all four copies) tells builders that `porch next` hands out the new
round, so they don't run it by hand.

Regression test: 13 cases. The 6 covering the bug fail without the fix; the other 7 pin what must
not change and pass either way. In a fresh worktree, four porch suites fail until the package is
built (they read the built skeleton); after `npm run build` they pass.

Merged main once the context-refresh fix (#2267) landed. The code merged clean; the only conflict
was the four porch skill copies, where both added a section, and both were kept.

The first fix-phase check (run before the merge, on a loaded machine) found two of mine:
`consult.test.ts` would not load, because `consult` now imported porch's state module through
`review-round.ts`, and those tests mock away its git plumbing; callers now pass the project
directory instead. And the porch skill's new versions needed recording in the shipped-skill
history. Two pre-existing tests timed out under load and pass alone: `record-reader.test.ts` and
`claude-cli.test.ts` (scenario 9a). Both were left running and are named in the PR. The third run of
the check passed: build and the full suite.

## PR

PR #2279 opened. Dashboard browser suite and the Windows workflow dispatched on the branch (links in
the PR). CMAP: codex APPROVE; claude COMMENT.

Claude's main finding was mine and real: the new test ran `porch gate` with
`porch.autoOpenArtifacts` unset in its mocked config, so each gate spawned a real `afx open`, which
resolves the workspace from its working directory and calls whatever Tower answers. Confirmed with
a stub `afx` on PATH (four calls per run of the file), and reported to the architect at once. The
architect's read-only check found no trace of it on the running Tower. Fixed in the test, then made
structural at the architect's request: `porch gate` opens nothing under vitest unless a test opts
in with `CODEV_PORCH_TEST_AUTO_OPEN=1`, beside the existing guard that keeps git and forge IO off
under test. Searched for other routes: `gate()` is the only place that spawns `afx`, and of the three
test files that call it, one mocks the spawn and one already turned the setting off. The porch
suite run with the stub on PATH records zero calls.

Lesson for the next builder: a test that drives a porch command end to end should be run once
with a recording stub for every external CLI the command can spawn (`afx`, `gh`, `git`). A mocked
config hides which defaults are still live.

Claude's two minor findings were also taken: `consult` names a status file it cannot parse, and the
round helpers have direct tests. The lanes were not rerun after these follow-ups: they are confined
to test hygiene and an error message, and the round logic is unchanged.

## Gate and merge

The first Windows run went red after every test file had passed: four unhandled `spawn afx ENOENT`
errors, the real `afx open` from this test as first written, which on Windows finds no `afx`. The
architect dispatched it again on the head with the follow-ups, and that run was green. The PR links
the green run and says why the first one failed.

Before the merge, at the architect's request: main had changed the shipped skill hash list since
this branch point. A trial merge of main (not committed) was clean, and the skill-refresh test
passed on the merged tree. The human approved the `pr` gate, and the merge followed porch's
final record.
