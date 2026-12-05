# Review: afx cleanup — gate worktree/branch removal on lane completion, not builder type

## Summary

`afx cleanup` now removes a builder's worktree and local branch when the lane is finished, for
every builder type, and keeps it otherwise, naming every reason. A lane is finished when its PR
is merged, nothing in it would be lost, nothing uses it and no hold is set. `afx hold` /
`afx unhold` set and lift a hold through `git worktree lock`. The remote branch is never deleted.
Four plan phases (hold, verdict, action, docs) shipped as commits on one branch. The Review phase
added fixes to Windows test fixtures and the arch-doc routing.

## Spec Compliance

- [x] Every builder type with a worktree (spir/`spec`, aspir, air, pir, bugfix, task,
      protocol/experiment, worktree): a finished builder is removed by one `afx cleanup` with no
      `--force`. The directory is gone, git does not list it, the local branch and the row are
      gone, the keep-list files are in the kept folder, exit 0 (Phase 3;
      `spec-1448-cleanup.test.ts` "removes the worktree… for every builder type", on real git).
- [x] No `git worktree remove --force` on POSIX. Cleanup deletes spawn's files, then git's
      non-force removal runs (Phase 3; `expectNoForceNoPush` and the argv assertion). On Windows
      the Spec 1658 directory removal, then `git worktree prune`.
- [x] Each refusal keeps the worktree, prints its reason, exits 1 and changes nothing. The
      reasons: open, closed, missing or unreadable PR; uncommitted file; commit on no remote;
      keep-list symlink; process working directory; dev server; integration path; Codev hold;
      foreign lock; foreign kept folder; no origin; initialized submodule; unreadable or
      timed-out process table (Phase 2 verdict suite, Phase 3 "a refusal changes nothing").
- [x] With several failing parts, every reason is printed in part order (Phases 2 and 3).
- [x] `--force` waives only the merged-PR part and keeps the remote branch. It never waives a
      hold, a process or uncommitted work (Phases 2 and 3; also the by-hand run below).
- [x] `afx hold` sets a lock git lists. `afx status` and `--json` show it, for a registered
      builder and for a left-behind worktree. Cleanup keeps a held worktree, and after the
      setter's `afx unhold` the same cleanup removes it (Phase 1; Phase 3 end-to-end; by hand).
- [x] `afx unhold` by another identity is refused, naming the setter, and allowed with
      `--a-human-explicitly-approved-this`. A builder caller, the Site Manager and a target
      with no worktree are refused. Bad reasons are refused. Quotes, `$(…)` and backticks are
      stored and printed verbatim, and nothing in them runs (Phase 1, `spec-1448-hold.test.ts`).
- [x] `afx status` prints `Holds: could not be read: <why>`; JSON has `holds: null` and
      `holdsError` (Phase 1, `spec-1448-status-holds.test.ts`).
- [x] A left-behind worktree is reached by `-p <dir-name>` and by `-p <id>`, under the same
      rule. A plain directory under `.builders/` is refused and left on disk (Phases 1 and 3).
- [x] `-i <n>` finds every bugfix builder `-p <n>` finds (#1445) (Phase 1 resolver; Phase 3).
- [x] The remote branch is never deleted, for any type or flag. The success line says
      `remote branch kept` (Phase 3).
- [x] A change between evaluation and the re-check (a file written, a commit made, a hold set,
      a process started) stops cleanup before removal, with the row kept and exit 1 (Phase 3).
- [x] A step that fails after action began keeps the row, prints what remains and exits 2.
      The success line never prints over a worktree still on disk (#1713, #1721) (Phase 3).
- [x] Resume: a re-run reuses its own kept folder. If the worktree is already gone, the run
      judges the branch: a safe branch is deleted (exit 0); one holding an unpushed commit is
      kept, with its row (exit 1). With no worktree and no branch, the row is removed (Phase 3).
- [x] `--keep-worktree` stops the session and removes the row, leaving the worktree and its
      branches. The left-behind fallback then reaches it (Phase 3).
- [~] `codev check worktree` output and exit codes are unchanged by the refactor that shares its
      data checks: met for the refactor (`assessWorktree` with `honourSkips`, no submodule read).
      Five lines of `check-worktree.test.ts` did change, for a deliberate text change. That
      file's keep-list hint offered `afx cleanup --keep-ignored`, which is now a no-op, so the
      hint now says cleanup copies the files itself. `roots.test.ts` changed only by additions.
- [x] Architect role doc (both trees, byte-identical), the four afx skill copies and the command
      references describe the rule, the hold and the pre-removal check (Phase 4).
- [x] All tests run against scratch git repositories and scratch agent-farm state. No test reads
      or writes the real `.builders/`, `global.db` or kept folder. The vitest sandbox and
      `agent-farm-guard` enforce this.

## Deviations from Plan

**Phase 1 (hold).** Each change below has no effect on behaviour:
- `WorktreeEntry.locked` / `prunable` are optional keys, so `roots.test.ts` passes unmodified.
- `holdSetter` lives in `commands/hold.ts`, so `afx status` does not import whoami.
- `lib/git-argv.ts` is new: one argv-only git runner, which Phase 3 reuses.
- The non-global unprintable class is a leaf module (`lib/unprintable.ts`), not an export of
  `builder-activity.ts`.

**Phase 2 (verdict).**
- `evaluateCleanup` takes no `now`.
- The 15 s process-read limit is a dependency (`processReadLimitMs`), so the timeout path is
  tested in 50 ms.
- The kept folder is keyed by the target's directory name, as Phase 3 of the plan states.

**Phase 3 (action).**
- The re-check reads the worktree through the shared checks (`assessWorktreeLocal`) instead of
  `hasUncommittedChanges`, which is gone. The plan had kept that function to leave
  `spec-1951-builder-scaffold.test.ts` unchanged; one rule for evaluation and re-check was
  worth more. That suite's block became four cases on `assessWorktreeLocal`.
- Resume judges the branch before pruning anything, so a refusal changes nothing.
- `cleanup()` returns 2 itself for a target or selector error.
- `--keep-worktree` on a rowless target returns 0 with an info line.
- A classifier bug from Phase 2 was fixed: cleanup's own child `git` processes counted as users.
- A partial removal git cannot finish (a read-only directory) cannot be resumed through the
  target chain. Its exit-2 message says so and tells a human what to do.
- `codev check`'s runner forces `windowsHide`, because `afx cleanup` reaches it from a
  console-less process (the #1919 guard caught it).
- Old suites retired or moved onto the new flow: air-1477, spec-1951, air-1950 (two),
  spec-1658 removal. Their surviving cases now run on real git in `spec-1448-cleanup.test.ts`.

**Phase 4 (docs).** The grep sweep also corrected `overview.md` and `workflow-reference.md`
(both trees), `codev/resources/agent-farm.md`, `INSTALL.md` and `apps/vscode/README.md`. The
four `codev` skill copies stay unchanged; they were still true.

**Review phase.**
- The Windows workflow (run 47526272622, on the Phase 3 head) failed 14 Spec 1448 tests. All 14
  were fixtures written for POSIX; product code was not involved (see Challenges). Fixed in
  `7e8d8d412`.
- The 18 other failures in that run came from main: CRLF in `bugfix-1751`, fixed by #2083.
  `origin/main` was merged into the branch (a merge, not a rebase).

**Process.** Porch cannot advance past a plan phase while implement-phase consultation is off,
which this project's review trial requires (issue #836). By the owner's decision main-134, each
plan phase was built, committed, passed `porch done`, then marked with `porch skip-phase`.

## Consultation Feedback

This project ran under the owner's review trial: one spec round, one plan round and no
per-phase code reviews. Two lanes ran in each round, Codex and Claude: the repository's
`porch.consultation.models` in `.codev/config.json`. The PR round follows this document.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Non-force removal is infeasible with ignored output (`node_modules/`) →
  **Rebutted**: verified in a scratch repository that git's non-force removal ignores ignored
  files. **Addressed** for submodules, which git does refuse: a named part 2 reason.
- **Concern**: Partial failures cannot be retried → **Addressed**: a kept-folder record, plus
  resume rules for a worktree that is already gone.
- **Concern**: Steps 9–10 contradict the row guarantee → **Addressed**: verification moved
  before deregistration.
- **Concern**: The race guarantee is stronger than the mechanism → **Addressed**: the residual
  race is stated in the spec and in Risks.
- **Concern**: Missing template sections → **Rebutted**: those sections belong to an older
  template; the spec follows the one porch delivered.
- **Concern**: Cut `--keep-worktree` → **N/A**: left to the owner, who kept it.

#### Claude (REQUEST_CHANGES)
- **Concern**: The default keep copy blocks re-runs → **Addressed** (the record file).
- **Concern**: No rule for a row whose worktree is gone → **Addressed** (resume rules).
- **Concern**: A repository with no `origin` cannot be cleaned → **Addressed**: a named reason;
  `--keep-worktree` still deregisters.
- **Concern**: The forge's "merged head" may track the live branch → **Addressed**, then made
  moot: the owner's cut means cleanup never deletes the remote branch.
- **Concern**: Process working directories are a new capability, and the census fails open →
  **Addressed**: a read per platform; failing or slow reads fail closed.
- **Concern**: The hold's `by`, argv-only git, the keep-list definition, the branch source →
  **Addressed** (all four).
- **Concern**: Minor points (a fourth skill copy, exit codes 0/1/2, a status read failure,
  holding a shell builder, porch state) → **Addressed**.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Every `WhoamiError` maps to `human` → **Addressed**: `WhoamiError.kind`; only
  `none` maps to `human`.
- **Concern**: CLI argument exits → **Addressed**: they exit 2, through `process.exitCode`.
- **Concern**: A rowless target has no stable identity → **Addressed**: `CleanupTarget.key`.
- **Concern**: File-tab cleanup was dropped → **Addressed**: kept, with a test.
- **Concern**: No end-to-end hold test → **Addressed**.
- **Concern**: The four `codev` skill edits → **Addressed** in part: edited only if the grep
  found false text. It found none.

#### Claude (COMMENT)
- **Concern**: Two unlisted test files would break → **Addressed** by keeping contracts. One
  contract (`hasUncommittedChanges`) was later dropped in Phase 3, as recorded above.
- **Concern**: A pid set loses the data Windows teardown needs → **Addressed**: the classifier
  returns census entries.
- **Concern**: Exit codes, detached HEAD, the submodule toggle, the `/g` regex → **Addressed**.

### Implement Phases

No consultation, per the review trial (owner decision main-134).

### Review Phase, PR (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: `parseHold` accepts any `at` that `Date.parse` reads (`"1"`, a bare date, no
  zone), so a lock set outside Codev could read as a Codev hold and be lifted without the
  human flag → **Addressed**: `at` must be spelled exactly as `afx hold` writes it and name a
  real instant (it round-trips through `holdTimestamp`). Six shapes are tested as foreign. This
  makes "exactly the record's shape" true. It is not a security boundary: whoever can write a
  lock can also write a valid time.
- **Concern**: The Windows run was still in progress → **Addressed**: run 47528741828's result
  is posted on the PR.

#### Claude (APPROVE)
- **Concern**: Spawn's files, the write guard among them, are deleted before removal, so an
  exit-2 failure leaves the worktree unguarded, and "What remains" does not say so →
  **Addressed**: while the worktree is still on disk, "What remains" now names the deletion and
  where the copies are. Tested.
- **Concern**: Holds need git 2.31 or later to be listed; a foreign lock on an older git is
  invisible, and the Windows removal path would not catch it → **Addressed** in the docs (both
  `agent-farm.md` trees, four skill copies). **Rebutted** as code: `afx hold` already fails
  loudly on such a git, and the residual needs both a foreign lock and a Git for Windows older
  than 2.31 (March 2021).
- **Concern**: The `codev check worktree` hint text changed → **N/A**: declared above (`[~]`),
  for the architect to confirm.
- **Concern**: The skills say the kept folder is named for the builder id; it is named for the
  worktree directory → **Addressed** in all six docs, including the example path.
- **Concern**: `afx status` now runs `git worktree list` on every call → **Rebutted**: by
  design. A failed read must show, not hide a hold.
- **Concern** (nit): `selectorOf` would choose an empty `issue` → **Addressed**: an empty value
  is "not given" in both the count and the branches. Tested.
- The lane's "working tree changed" warning names the two hold files. I made those edits (the
  Codex fix) while the Claude lane ran; the lane's findings do not concern them.

## Lessons Learned

### What Went Well

- **The hold.** A hold built on `git worktree lock` needed no new state: git honours it on its
  own (`remove --force` refuses, `prune` skips it).
- **Evaluate, then act.** Every refusal is read-only and changes nothing, so the 1/2 exit split
  is simple to keep honest.
- **One data rule.** Sharing `codev check worktree`'s checks gave cleanup and the check the same
  verdict, without a copy to drift.
- **Real git in the tests.** Scratch repositories found two real bugs that mocks would have
  hidden: cleanup's own child `git` read itself as a user, and resume pruned before judging.

### Challenges Encountered

- **Windows fixtures.** All 14 Windows failures were fixtures that fabricate operating-system
  output in POSIX form:
  - A shellper command line without Windows argv quoting. The product undoes that quoting, so
    the JSON config did not parse, and the shellper read as a stray process.
  - Git for Windows prints worktree paths with forward slashes.
  - A ref name holding `"`, which a Windows file name cannot hold.
  - An argv assertion that only fits POSIX removal.
  The product code was right in every case. The fixtures now take the host's shape.
- **Porch and the trial.** Porch cannot advance past a plan phase while implement-phase
  consultation is off (#836). The owner's skip-phase ruling resolved it.

### What Would Be Done Differently

- Dispatch the Windows workflow with `-f filter=<the new test files>` in Phase 2, the first
  phase that fabricated process-table rows, not after Phase 3.

### Methodology Improvements

- Porch should let a phase advance when its consultation lanes are deliberately empty (#836).
- A shared fixture for "a shellper as this host reports it" would stop the next suite repeating
  this Windows trap. `windowsShellperCmdline` exists; a host-aware wrapper beside it would do.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` "Cleanup Process", rewritten for Spec 1448: the
  four-part verdict, the action order, the kept folder, resume, `--keep-worktree`, exit codes,
  remote branch never deleted.
- Routed: cold — `arch.md` "Safe cleanup" bullet, CLI quick reference (`--force` waives only
  the PR check; `afx hold`), and the scaffold-rule bullet ("dirty notice" became "verdict").
- Routed: hot — `codev/resources/arch-critical.md`, the existing worktree fact amended in place:
  cleanup removes a finished worktree and keeps the rest naming why, a reason to read and not to
  force past; `afx hold` protects one. No fact was added, so no demotion was needed (10 facts,
  32 lines).

## Lessons Learned Updates

- Routed: cold — Testing — the existing "Windows fixtures that pass on POSIX" entry in
  `lessons-learned.md` now also names process-table argv quoting (build fabricated shellper
  lines with `windowsShellperCmdline` / `quoteWindowsArg`) and refs that cannot hold `"`.
  Extended rather than duplicated.
- No hot-tier lesson: this is a testing recipe, not a cross-cutting rule.

## Flaky Tests

No flaky tests encountered. The Windows failures were deterministic, and are fixed (above).

## Follow-up Items

- The VS Code warning on exit 1 (`apps/vscode/src/commands/cleanup.ts`) is covered by unit tests
  only (`cleanup-command.test.ts`). It has not been seen in a running editor.
- #836: porch cannot advance past a plan phase without implement-phase consultation.
