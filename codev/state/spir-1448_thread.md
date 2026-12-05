# spir-1448 thread — afx cleanup: gate removal on completion + hold

## 2026-12-04 — Specify

Brief: the owner's ruling on #1448 (2026-12-04, "build it, with the hold"). The four-part rule and the
hold are decided; the spec settles the "For the spec to settle" list. Project is in the owner's
review trial (one spec round, one plan round; architect placed `.codev/config.local.json` and
`.codev/protocols/spir/protocol.json` untracked in the worktree — not to be committed or touched).
Testing only in scratch repos and scratch agent-farm state.

Decisions taken in the spec draft:
- Hold = `git worktree lock` with a JSON reason (`codevHold`, `by`, `at`, `reason`). Chosen over a
  global.db row or a marker file because git itself honours it (`remove --force` refuses, prune
  skips) and a builder's `git clean`/`stash -u` cannot remove it. Verified in a scratch repo: a
  locked worktree refuses `git worktree remove --force`; `git worktree list` shows `locked`.
- Cleanup = read-only evaluation of all four parts (every reason printed), then action only if all
  pass; refusal changes nothing (session + row stay). Re-check after stopping the session; non-force
  `git worktree remove` after deleting spawn's scaffold (verified: ignored files don't block, untracked do).
- Part 2 shares `codev check worktree`'s data checks (refactor, not a copy), ignoring `check.skip`.
- Remote branch kept whenever it holds a commit found nowhere else (porch post-merge bookkeeping);
  verified `builder/air-2071` carries two such commits today.
- `--force` waives part 1 only. New `--keep-worktree` for "stop session, keep folder".
- Left-behind worktrees reachable via selector fallback to registered `.builders/<dir>` worktrees.
- Folds in #1713, #1721, #1545, #1445 (same command, fix in place).

### Spec review round (codex + claude, both REQUEST_CHANGES) — addressed, at spec-approval gate

Valid points taken: kept-folder re-run trap (record file beside the folder), resume when the
worktree is already gone, verify-before-deregister ordering, honest race guarantee (residual
stated), no-`origin` repos (fail fast, named), submodules (part 2 reason), process cwd is new
capability with fail-closed 15 s read, hold `by` = `architect:<name>`|`human`, argv-only git,
one keep-list definition, branch always from `git worktree list`, exit codes 0/1/2.
Rebutted: "ignored node_modules blocks non-force removal" (verified false in scratch repo);
"missing template sections" (older template). Verified GitHub `headRefOid` is frozen at merge
(PR #2079: 2e005f6 vs live tip d40de28) but guarded with merge-commit second parent anyway.
Porch went straight to spec-approval after one round, as the trial intends.

### 2026-12-04 — waiting at spec-approval

Architect (main) read the spec against the brief: matches. Recommending to the owner (pending his
word, spec NOT to be changed until then): cleanup never deletes the remote branch (drop the
merge-time-head logic), and keep `--keep-worktree`.
Plan note from architect: `git worktree list --porcelain` prints a lock reason C-quoted (JSON comes
back with escaped quotes) — the hold reader must unquote; test a reason holding quotes and a backslash.

## 2026-12-04 — Spec approved, plan written

Owner approved the spec at 19:10 UTC with one cut ("approve-lean"): `afx cleanup` never deletes
the remote branch (merge-time-head logic removed; success line always says `remote branch kept`).
`--keep-worktree` stays. Spec amended (febe5168e), spec-approval recorded.

Plan: four phases (hold → read-only verdict → cleanup action → docs); Windows workflow run in
phase 3. Plan review round (codex REQUEST_CHANGES, claude COMMENT), all points taken except the
four `codev` skill edits (cut unless the grep finds false text). Main changes: `WhoamiError.kind`
so only "no identity" is `human`; CLI pre-flight exits become 2 via `process.exitCode`;
`CleanupTarget.key` (worktree dir name) as the kept-folder identity for rowless targets; file-tab
deletion kept; kept-folder mismatch moved into the verdict (exit 1); classifier returns census
entries (Windows job teardown); `killShellperProcesses` / `hasUncommittedChanges` keep their
contracts so existing suites pass unchanged; non-global UNPRINTABLE; detached HEAD exit 2.
Porch force-advanced to plan-approval after the one round, as the trial intends.

## 2026-12-05 — Plan approved; phase 1 (hold) built

Plan approved by the owner (main-129). Context refreshed at enter:implement.

Phase 1 delivered: `afx hold` / `afx unhold` (git worktree lock with a one-line JSON record),
`afx status` Holds (text + JSON `holds`/`holdsError`), `WhoamiError.kind`, C-unquote of
porcelain lock reasons, `locked`/`prunable` in `parseWorktreeList`, and the shared target
resolver `lib/cleanup-target.ts` (fixes #1445: `-i` tries the bugfix id first, then the issue).
Small departures from the plan's file layout, all behaviour-neutral:
- `WorktreeEntry.locked` / `prunable` are optional keys (absent when unset), so the existing
  `roots.test.ts` shape assertions pass unmodified.
- `holdSetter` lives in `commands/hold.ts` (it needs whoami's error classes; keeping it out of
  `lib/worktree-hold.ts` keeps `afx status` from importing whoami/send).
- New `lib/git-argv.ts` (`gitArgv`): the argv-only git runner phase 3's cleanup will reuse.
- The non-global character class is a leaf module, `lib/unprintable.ts`, not an export of
  `builder-activity.ts`: a status test mocks builder-activity wholesale, and the hold code should
  not depend on the transcript module anyway.
Findings: git prints `locked` without a reason for a plain lock; `git worktree unlock` works on a
missing directory, so `afx unhold` accepts a listed-but-gone worktree (needed before resume).
`afx hold` reads the lock back, so a git before 2.31 (no lock lines in porcelain) fails loudly.
Exit codes for hold/unhold: 0 done, 1 refused by the hold rules, 2 failed.
Trap hit twice: the line-separator and bidi escapes (`\u2028`, `\u202e`) typed in a regex landed as
literal characters (tsc caught one, an ASCII assertion the other); rewritten from Python as escapes.

Porch could not advance past the hold phase: implement-phase consultation is off for the review
trial, and porch has no way past a plan phase without it (issue #836; `parent` mode dead-ends
too). Owner decision main-134 ("skip"), relayed by the architect: for each of the four plan
phases, build it, commit it, get `porch done` green, then `porch skip-phase` with the reason and
the human flag. The hold phase was marked skipped that way in 7b9d110b6, after its build and
tests checks passed (f9c60b3a5).

## 2026-12-05 — Phase 2 (verdict) built

The read-only verdict, not yet wired into `afx cleanup` (phase 3 does that):
- `codev check worktree`'s data checks factored into `assessWorktree` (and `assessBranch` for the
  resume path, worktree already gone). `checkWorktree` calls it with `check.skip` honoured and no
  submodule read, so its report is unchanged; its suites pass unmodified. Cleanup calls it with
  no skips (and no `check.*` read at all), `submodule status`, and the PR lookup off under
  `--force`. `requireOrigin` now throws `NoOriginError` (same message) so cleanup can tell "no
  origin" (a reason) from a failure.
- `git submodule status` joined the read-only allow-list (and the stub git's own list) with
  `--no-optional-locks` required; `update`, `foreach`, `--recursive` and path arguments refused.
- Processes capability: `strictCensus(ms)` and `workingDirectories(ms)`, which reject on any
  failed or timed-out read; `census()` keeps its POSIX resolve-`[]` for Tower's /health. macOS
  uses one `lsof -w -n -P -d cwd -F pfn` (measured 0.4 s here, exit 0); Linux reads
  `/proc/<pid>/cwd`; Windows says unsupported.
- `worktree-users.ts`: the pure classifier. A process's session root is the nearest live Tower
  terminal pid, recorded own pid, or shellper above it. Own session and orphan shellpers in the
  worktree go to `stop`; a terminal opened in the worktree blocks as that terminal (dev wording
  for `Dev: ` labels); a process another terminal started there blocks as itself; Tower's list
  unreadable makes every non-own shellper block. The own shellper is also recognised from
  `terminal_sessions.shellper_pid` (by the row's terminal id), so it does not block while Tower
  is down; that pid counts only while it is still a shellper in the worktree.
- `cleanup.integrationPaths` (config type, validation naming key and file), probed through every
  link; a dangling link is followed by hand, a missing name resolves through its parent.
- Kept-folder record (`<dir>.kept.json`), `keptFolderState` (none / own / foreign) and cleanup's
  keep list (Part 2's keep-list files plus spawn's own regular files, never links or spawn's
  copies of main-checkout files such as `.env`).
- `cleanup-verdict.ts`: `evaluateCleanup` and `reasonLines`, every reason in part order.
Departures from the plan, behaviour-neutral: `evaluateCleanup` takes no `now` (nothing in the
verdict needs a time); the 15 s process limit is a dep (`processReadLimitMs`) so the timeout path
is tested in 50 ms; the kept folder's identity is the target's `key` (directory name), as the
plan's phase 3 states.

## 2026-12-05 — Phase 3 (action) built

`afx cleanup` now evaluates, then acts: refused → nothing changed, every reason, exit 1; done →
exit 0; the command failed → exit 2 (set on `process.exitCode`). The spec's ten steps in
`commands/cleanup.ts` (`removeFinished`), the resume path for a worktree already gone (judge
the local branch with `assessBranch`, delete it at the judged tip, remove the row),
`--keep-worktree` (stop the session, remove the row, leave worktree and branches), `--force`
narrowed to the merged-PR part, `--keep-ignored` reduced to a note. The remote branch is never
touched. The VS Code command shows a warning naming the reasons on exit 1, no refresh.

Departures from the plan, each named in the PR:
- The re-check reads the worktree's own data through the shared checks (`assessWorktreeLocal`:
  the `uncommitted` and `ignored` checks) instead of cleanup's old `hasUncommittedChanges`,
  which is gone. One rule for evaluation and re-check, files named, and the keep list and
  scaffold list are read fresh there, with the session stopped, for steps 4 and 5.
- Resume judges the branch before pruning anything, so a refusal changes nothing.
- `cleanup()` returns 2 itself for a target or selector error (TargetError, CleanupFailure);
  the CLI maps only an unexpected throw to 2.
- `--keep-worktree` on a rowless target (no session, no row) returns 0 with an info line.
- Bug fix to phase 2's classifier: cleanup's own descendants (its concurrent `git -C <worktree>`
  reads) were blockers; only `selfPid` was excluded. Now its whole subtree is, with a test.
- A partial removal git cannot finish (a read-only directory: git's record gone, the directory
  left) cannot be resumed through the target chain ("not a git worktree"); its exit-2 message
  says so and tells a human to delete the directory and re-run. The plan's resume test uses a
  hold set just before removal instead (git refuses up front).
- `codev check`'s runner now forces `windowsHide` on its spawns: `afx cleanup` reaches it from
  a console-less process, and the #1919 guard caught it.

Old tests: air-1477 moved to the new flow (real empty repo, resume path); spec-1951's
`hasUncommittedChanges` block became four cases on `assessWorktreeLocal` (the rest is covered
in check-worktree.test.ts); air-1950's two `--keep-ignored` suites and spec-1658's removal
suite retired, their surviving cases (configured keep list, copy failure, Windows removal
order and failure) moved into spec-1448-cleanup.test.ts on real git.
- `codev check worktree`'s keep-list hint no longer offers `afx cleanup --keep-ignored` (now a
  no-op): it says `afx cleanup` copies the files out before removal, and never a link.

Checks: packages/codev unit suite 539 files / 12614 tests green; apps/vscode 145 / 2111 green;
tsc clean on both, and on the changed tests.

## Phase 4: docs (2026-12-05)

After a context refresh at the plan-phase boundary. Documented the shipped behaviour, checked
against the code (cli.ts options, hold.ts, cleanup.ts messages, status.ts `Holds:`), not the
plan's wording:
- Architect role doc, "Closing the loop" (both trees, byte-identical): what cleanup decides,
  a kept worktree is a signal to read, `--force`/`--keep-worktree`, the hold, the pre-removal
  check, `cleanup.integrationPaths`; the stale `--keep-ignored` remedy rewritten. Kept short,
  since the role doc is in every architect prompt.
- afx skill, four copies (still byte-identical): `afx cleanup` rewritten (rule, flags, exit
  codes, remote branch never deleted, keep list, integration paths); new `afx hold / afx unhold`
  section; `Holds:` line under `afx status`.
- `resources/commands/agent-farm.md` (both trees; the cleanup section is now identical in both,
  and the old zero-padded `-p 0042` examples became `-p 42`): `afx cleanup` rewritten in full,
  new `afx hold` and `afx unhold` sections, `Holds` in `afx status`.
- `resources/commands/codev.md` (both): the `--keep-ignored` remedies now say cleanup copies the
  keep list itself (matches phase 3's printed hint), and cleanup ignores `check.skip`.
- Grep sweep fixes: `overview.md` (both), `workflow-reference.md` (both),
  `codev/resources/agent-farm.md`, `INSTALL.md`, `apps/vscode/README.md` stated `--force` loses
  uncommitted work or that `--keep-ignored` copies files.
- Left for the Review phase's arch routing, per the plan: `codev/resources/arch.md`'s "Cleanup
  Process" list (line ~613), its CLI quick reference (`--force` "lose uncommitted work",
  `--issue` "and remote branch"), and the scaffold-rule bullet's "dirty notice".
- The four `codev` skill copies are unchanged: they only say to run `codev check worktree`
  before cleanup, still true.

## 2026-12-05 — Review phase

After a context refresh at enter:review.
- Merged `origin/main` into the branch (clean). Build and `tsc` green after the merge; the
  first `tsc` failed only on a stale built sdk (`mailNotices`), which the build fixed.
- Windows run 47526272622 (Phase 3 head) had 14 Spec 1448 failures. All were POSIX-shaped
  fixtures, not product code:
  - shellper command lines without Windows argv quoting, so the product's unquote broke the JSON;
  - `git worktree list` forward-slash paths compared to backslash paths;
  - a ref name holding `"`;
  - a POSIX-only argv assertion.
  Fixed in `7e8d8d412`. The next full run (47528741828) has every Spec 1448 suite green.
- By hand, real `afx` from this branch in a scratch workspace (scratch `CODEV_AGENT_FARM_DIR`,
  `CODEV_TOWER_PORT` with nothing listening, forge concept overrides, rows through
  `upsertBuilder`). A finished builder, a held one, one with a process and an open-PR one all
  behaved as the spec says. The transcript is in the PR body. "4 spawn files" there: this
  machine's global git ignore makes `.claude/settings.local.json` ignored, not untracked.
- Review doc, `arch.md` cleanup sections, the hot worktree fact (amended in place), and the
  Windows-fixture lesson (extended). PR #2095 opened.
- PR consultation, round 1:
  - Codex, REQUEST_CHANGES: the hold `at` must match the written shape exactly. Fixed.
  - Claude, APPROVE, with minor notes. Fixed: the exit-2 line about the lost write guard, the
    empty selector value, the kept-folder name in the docs, git 2.31 in the docs.
  Rebuttal committed; porch reached the `pr` gate.
- The full Windows run's two remaining failures are not this branch's: #2092 (main's
  bugfix-2084 test, fix open) and #2069 (known peer-pipeline flake).
