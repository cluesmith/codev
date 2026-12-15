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

## Fix (2026-12-15)

Guard added at the top of the generator, after `git()` and before any history read: for each of
`MERGE_HEAD`, `CHERRY_PICK_HEAD`, `rebase-merge`, `rebase-apply` it asks
`git rev-parse --git-path <marker>` and refuses with one line (`A merge is in progress: commit
the merge, then run generate-skill-hashes again.`) and exit 1. `rebase-apply` is also `git am`'s,
so its line says "A rebase or git am".

Test: `packages/codev/src/__tests__/bugfix-2339-skill-hash-merge-guard.test.ts` runs the real
script (node --import tsx) in throwaway repos the test makes: merge, cherry-pick, rebase,
rebase --apply, a merge in a linked worktree (git data outside the worktree), the merge refused
then committed (lists the other side), and a clean tree. Without the fix 6/7 fail (exit 0 where 1
is expected); with it 7/7 pass. Running the generator on this repo leaves both generated files
byte-identical.

Whole suite: architect gave the go; run once through `porch done bugfix-2339`: build and tests
passed on the first run.

## PR (2026-12-15)

PR #2358 opened and recorded with porch. CMAP: codex APPROVE, claude APPROVE (both HIGH, no key
issues). Claude's non-blocking notes: `git revert` (REVERT_HEAD), `git bisect` and
`git merge --squash` are not guarded, by choice: a conflicted revert leaves HEAD at the branch
tip, a squash never puts the other side's commits in history, and bisect is not an operation in
progress in the issue's sense, so none of them makes the output short. Also a style nit (wrap
the guard in a function), left as is. Dashboard e2e dispatched on the branch.

Next step: wait at the `pr` gate. On the architect's relay of the human's approval, run
`porch approve bugfix-2339 pr --a-human-explicitly-approved-this`, then `porch next` for the
merge task.

## Restart checkpoint (2026-12-15)

State: `pr` gate requested; PR #2358; checks were 11/11 green on baf226540 (first run). The gate
is with the owner on the Attention page; the architect relays the word. This thread commit moves
the head past baf226540 (pushed on the architect's restart instruction).

Exact next step after resume: start nothing. Wait for the architect. On the relayed human
approval: `porch approve bugfix-2339 pr --a-human-explicitly-approved-this`, then `porch next`
for the merge task, `codev check pr 2358` CLEAR on the head it names, merge with its command.
Before any whole-suite run, wait for one line from the architect.

## Approved (2026-12-15)

The owner approved PR #2358 at the `pr` gate (relayed by the architect, on head 103b92716);
recorded with `porch approve`. This is the thread's last entry: next, porch writes the final
record and hands the merge task; the merge goes in once `codev check pr 2358` is CLEAR on the
head it names. No code changed after the approval.
