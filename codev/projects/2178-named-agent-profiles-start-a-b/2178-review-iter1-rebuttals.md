# PR #2216 (Spec 2178), review round 1: answers

Two reviewers ran: codex (REQUEST_CHANGES, two points) and claude (APPROVE, eight comments). I
checked each claim against the code. Both codex points held and are fixed, each with a test that
fails without the fix. Claude's working-tree warning names five files I was editing for codex's
points while its review ran; no reviewer wrote to the tree.

## Codex (REQUEST_CHANGES)

**1. A resume checks a relative program from the wrong directory.**
Accepted and fixed. `afx spawn N --resume --profile Y` (or `--cmd`) was resolved before dispatch,
with the workspace root as the place to look. A resume's choice is now resolved in
`builderLaunchFor`, once its worktree is known, and looked up there. Its sign-in check moved with
it. A resume creates nothing before that point, so R4 still holds. The new test puts the program in
the workspace alone (refused, nothing changed) and then in the worktree (starts), for `--profile`
and for `--cmd`.

**2. `workspace start --profile` adopts and registers a directory before checking the profile.**
Accepted and fixed. `launchInstance` now resolves the chosen launch before the adopt step and
`registerKnownWorkspace`. Each of R4's refusals is tested on a directory Tower has never started:
no `codev/` directory and no `known_workspaces` row. A control case shows that a profile that can
start does both.

## Claude (APPROVE)

**1. A fresh spawn looks up a relative program from the workspace.** No change: the worktree does
not exist yet, and the reviewer agrees there is no better answer. The comment on
`resolveBuilderLaunch` now says so, and a test pins it.

**2. Step h's wording for a one-off.** Fixed: "Install it, or name another program in --cmd."

**3. The `afx status` Profile column is 18 wide.** Fixed: it is as wide as its longest profile, so a
long name no longer pushes the later columns out of line.

**4. The person's flag alone is ignored.** No change: it starts nothing different.

**5. `expandEnvVars` on a `--builder-cmd`.** No change: the documented deviation.

**6. Migration v28 and #2172.** No change: whichever merges second renumbers, as agreed.

**7 and the CI note. Test evidence on an older commit; e2e and Playwright not in CI.** Both suites
and the full unit suite are rerun by hand on the fix commit, and the PR body names that commit.

**8. `unrecorded` on every older agent after the upgrade.** No change: R6 and R7 as approved.
