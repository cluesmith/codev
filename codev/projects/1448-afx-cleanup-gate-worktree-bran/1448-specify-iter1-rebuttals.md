# Spec 1448 — iteration 1 rebuttal

Both reviewers asked for changes. Every point is addressed below; the spec was revised in commit
`0813dadc4` ("Specification with multi-agent review").

## Codex

1. **Non-force removal infeasible with ignored output (`node_modules/`)** — **Disagree, verified.**
   In a scratch repository, a worktree whose only extra content was an ignored `node_modules/`
   was removed by plain `git worktree remove` (exit 0); only an untracked file made it refuse
   (exit 128). Git counts untracked-not-ignored files, not ignored ones. The spec now states
   this and cites the check (action step 6). **Submodules: agreed** — git does refuse non-force
   removal with an initialized submodule; the spec makes that a named part 2 reason at
   evaluation (`initialized submodule <path>`), rather than reintroducing `--force`.
2. **Partial failures not retryable** — **Agreed, changed.** New "The kept folder" section: a
   record file beside the kept folder (`<builder-id>.kept.json`) lets a re-run recognise and
   reuse its own earlier copy; any other existing folder still refuses. New "Resuming" section:
   worktree already gone → prune, judge the remaining local branch by the commits condition,
   then remove the row (exit 0) or keep branch and row (exit 1); a missing path still listed as
   locked is still a hold.
3. **Steps 9–10 contradict the row guarantee** — **Agreed, changed.** Post-condition
   verification is now step 8, before the remote-branch rule and before deregistration (step 10).
4. **Race guarantee stronger than the mechanism** — **Agreed, changed.** The re-check is now
   described as "as close to removal as possible", and a new paragraph states exactly what is
   and is not caught (POSIX git refusal covers files and locks after the re-check; a process
   started after it, and a file or hold on Windows, are not). Added to Risks. No worktree lock is
   taken during cleanup (a crashed cleanup would leave something indistinguishable from a hold);
   that reasoning is recorded.
5. **Missing template sections (Metadata, Stakeholders, Approval, …)** — **Disagree.** The spec
   follows the template porch delivered for this phase heading-for-heading (Problem Statement,
   Current State, Desired State, Success Criteria, Constraints, Assumptions, Solution Approaches,
   Open Questions, Test Scenarios, Risks and Mitigation, References); the prompt explicitly says
   not to pattern-match older specs. The listed headings belong to an older template. The
   Claude reviewer independently confirmed template compliance.
6. **Cut `--keep-worktree`** — **Kept, still flagged for the owner.** The Claude reviewer argued
   it earns its place (the only way to stop and deregister a builder whose worktree is held), and
   it replaces today's default rather than adding a mode. It remains an "Important" open question
   so the owner can strike it at the gate. The `--force` refusal rule was dropped (see Claude
   minor point).

## Claude

1. **Default keep copy blocks re-runs** — **Agreed, changed.** Same fix as Codex 2 (record file,
   reuse-when-own-copy).
2. **Row exists, worktree gone** — **Agreed, changed.** "Resuming" covers it, including rows
   whose worktree was removed by hand and rows with no branch (row removed, exit 0).
3. **No `origin` → uncleanable** — **Decision stated.** Cleanup keeps the worktree with
   `no origin remote: cannot verify that commits are saved`. The baked rule requires "every
   commit on the remote"; inventing a no-remote substitute rule would be a fallback the rule does
   not grant. `--keep-worktree` still deregisters. Listed under Risks.
4. **"Merged head" may track the live branch** — **Partly disagree on the premise, but
   guarded anyway.** Checked live: PR #2079's `headRefOid` is `2e005f6` (= the merge commit's
   second parent and `refs/pull/2079/head`) while `origin/builder/air-2071` is `d40de28`, so on
   GitHub it is frozen at merge. The spec now defines the **merge-time head**: the merge commit's
   second parent when there is one (git-verified, forge-independent); otherwise the forge's
   head where it is known to be merge-time (GitHub); otherwise keep the remote branch. Test
   scenarios include a simulated live-tracking forge.
5. **Process cwd is new capability; census fails open** — **Agreed, changed.** Part 3 now says
   so explicitly and specifies: a cwd source per platform (`/proc/<pid>/cwd`; macOS `lsof -d
   cwd`, not `+D`, which walks `node_modules`), a read that distinguishes "could not read" from
   "none", and a 15 s limit that fails closed. Added to Risks.
6. **`by` undefined when address unavailable** — **Agreed, changed.** `by` is now
   `architect:<name>` or `human` (no workspace part: a hold belongs to one workspace's worktree),
   so renames and `addressUnavailable` never change it; `afx unhold` compares that exact string.
7. **Lock reason must be argv** — **Agreed, changed.** Action now requires argv-form git
   invocations throughout; the hold section says the reason is one argv element; a test scenario
   and success criterion cover quotes, `$(…)` and backticks.
8. **Two definitions of keep-list files** — **Agreed, changed.** The copy is defined as Part 2's
   `ignored` keep list plus spawn's *regular* scaffold files (evidence), never links; the success
   line counts the two groups separately so the keep-list count matches `codev check worktree`.
9. **Branch source** — **Agreed, changed.** The branch always comes from `git worktree list`;
   the row's `branch` is used only for an already-gone worktree, and only if that local branch
   exists.

Minor:
- **Fourth skill copy (`.codex/skills/afx/SKILL.md`) and role doc line 109** — added both.
- **Exit 1 conflates refusal and failure** — changed: `0` done, `1` kept by the rule, `2` the
  command failed (matches `codev check`).
- **`afx status` lock read failure** — `Holds: could not be read: <why>`; JSON `holds: null` +
  `holdsError`; one local `git worktree list --porcelain` call.
- **`afx hold` on a `shell` builder** — refused (`has no worktree to hold`). Also the Site
  Manager is refused (the ruling names architects and the owner).
- **`cleanupPorchState` is a no-op for prefixed ids** — confirmed; the spec keeps the call
  unchanged and no longer claims porch state is cleaned (changing it would start deleting files
  in the main checkout — out of scope).
- **`--keep-worktree` + `--force` refusal is pointless** — agreed; now "`--force` has no effect".
