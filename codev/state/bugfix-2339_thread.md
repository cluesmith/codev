# bugfix-2339 thread

Issue #2339: the skill-hash generator should refuse while a merge, rebase or cherry-pick is in progress.

## Investigate (2026-12-15)

Reproduced in a throwaway repo (built under the session scratch folder, not this one): a skill
changed on two branches, `git merge` with the conflict resolved but not committed, then
`generate-skill-hashes`. It exits 0 and lists 3 versions of the skill (base, this side, the
resolved working tree). After the merge commit the same run lists 4: the other side's version
was missing mid-merge, with no warning.

Root cause: `packages/codev/scripts/generate-shipped-skill-hashes.mts` reads history with
`git log -- <path>` (lines 50 and 93), which walks from `HEAD`. Mid-merge `HEAD` is still this
branch's commit, so the commits only `MERGE_HEAD` reaches are not read; the working tree adds
only the resolved version. A rebase (unreplayed commits reachable from the original branch, not
`HEAD`) and a cherry-pick have the same shape.

Scope: small. One guard at the top of the script, before any history is read, asking git for
the paths of `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `rebase-merge` and `rebase-apply`
(`git rev-parse --git-path`, so a linked worktree resolves to its own git folder). Plus a test
that runs the script in a throwaway repo the test makes.

Next step: fix phase. Add the guard, add the test, then run the generator in this worktree to
confirm the output does not change.
