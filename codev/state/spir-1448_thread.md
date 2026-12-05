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
