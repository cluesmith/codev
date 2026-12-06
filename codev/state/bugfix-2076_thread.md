# bugfix-2076 thread

Issue #2076: flaky `spec-2041-workspace-remove` 'in a submodule' (5 s timeouts in full-suite
runs), and the class of spawn-heavy tests named in the issue's comments.

## Investigate (2026-12-06)

- Architect: do not loop the full suite on this Mac. Time and count the git calls in the one
  test instead, and run the full suite once at the end. Fix the peer-pipeline and wrapper e2e
  tests only if they are small and the same kind of cause; no retries.
- Counted with a logging `git` wrapper on PATH (zsh, `$EPOCHREALTIME`): 'in a submodule' runs
  55 git processes, 15 to build the fixture (`submodule add` at 176 ms and three pushes at
  about 65 ms each are the costly ones) and 20 for each of its two inspections. Alone and
  unloaded: 1.6 s wall, 1.25 s of it in git, with gaps of about 5 ms between calls. No waits.
  It is the slowest test in its file (1.23 s; the next is 0.87 s). It is simply many spawns,
  with 4x headroom under vitest's 5 s default.
- Adjacent bug found along the way: inside a submodule, `git worktree list` (git 2.50.1) names
  the submodule's git directory (`.git/modules/<path>`) as its main checkout. So
  `inspectRepository` runs status and ls-files there, names the submodule's changes
  `.git/modules/vendor/lib`, and looks for nested submodules under the git directory, where
  none has a `.git`, skipping every one as uninitialized. Reproduced with the built command: a
  stash in a nested submodule is not reported, so `--yes` would delete it without `--force`.
- The issue's comments name 8 tests. Same kind (spawn-heavy, 5 s default): workspace-remove,
  spec-2041-harness-checks, pir-1233-session-launch-loop, agy-lane-model, claude-cli-lane.
  Different causes: peer-pipeline (unloaded Windows runner; fake clock mixed with a real
  network and real timers), bugfix-2083 wrapper e2e (a 30 s wait), spec-1647-posix-script-exec
  (an assumption about signal timing). Told the architect.
- Architect (20:03): go. Fix the nested-submodule bug here, with its own PRFT section in the
  PR. Fix the small same-kind tests one file at a time. Leave the three different-cause tests
  and post findings on the issue (done, issuecomment-7464020979), so the PR says `Refs #2076`,
  not `Fixes`. Dispatch the Windows workflow before the PR gate (the PR touches git spawning
  and paths).
- Same-kind timings, each file alone (scratch spawn logger via `syncBuiltinESMExports`):
  - harness-checks: each doctor test is about 1.1 s, 9 child processes, two of them the
    Node-based stub claude at about 230 ms each. Second fault confirmed by reading the test: a
    doctor run that outlives its timed-out test keeps writing into the NEXT test's
    `console.log` spy (afterEach restores env and mocks but nothing waits for the run). That
    explains `expected 9 to be greater than 17`: a leftover "AI Model Verification" line at
    index 9, before the new run's own section.
  - pir-1233: the two default-timeout tests each wait through one real `sleep 2` in the
    generated restart loop (2.3 s alone). Their siblings with the same sleep already carry
    explicit 15 s or 30 s timeouts.
  - agy-lane-model: about 0.3 s per test, one or two Node-based fake agy starts each.
  - claude-cli-lane: 0.5 to 1.1 s, three Node stub claude starts per lane run.
- Plan for the fix: one shared, documented `SPAWNING_TEST_TIMEOUT_MS` (30 s, Windows' config
  value for the same reason); file-level where every test spawns, per-test in pir-1233.
  harness-checks' afterEach waits for a run that outlived its test. Then the nested-submodule
  fix and its regression test.

## Fix (2026-12-06)

- Submodule fix (`workspace-remove.ts`): when no listed worktree is the repository inspected,
  git's first entry (the main checkout, misnamed as the git directory) is taken to be it. No
  extra git call. Regression test 'in a nested submodule, and each named where it is checked
  out' fails without the fix (stash line missing, file named under `.git/modules`) and passes
  with it.
- `SPAWNING_TEST_TIMEOUT_MS` (30 s) in `src/__tests__/helpers/spawning-test-timeout.ts`,
  file-level in workspace-remove, harness-checks (hooks too), agy-lane-model, claude-cli-lane;
  per test on pir-1233's two `sleep 2` cases.
- harness-checks: the run or check under way is tracked, and afterEach waits for it before
  restoring env and mocks.
- Load-free reproductions, nothing committed: (a) a `git` that sleeps 80 ms per start. Without
  the timeout the two slowest submodule cases time out at 5000 ms; with it they pass in 6.3
  and 5.6 s. (b) A scratch harness-checks copy: one test times out mid-dependency-section and
  the next test's doctor is held in its section. Without the wait the next test fails (14
  lines against 9); with it, it passes. The first two attempts did not show the leak, because
  the leftover's lines landed outside the next test's compared slice; holding the next run in
  its own section made it reliable.
- Each changed file alone: 54, 9, 14, 22 and 77 tests pass. Pre-existing loose types in
  agy-lane-model (lines 211 to 218, `err.message` on `void | Error`); tests are not
  type-checked, so left as they are.
- Windows workflow dispatched: https://github.com/cluesmith/codev/actions/runs/47696586559

## PR (2026-12-06)

- PR #2099, `Refs #2076` (title starts `Bugfix #2076`, not `Fix #2076`, so the merge commit
  cannot close the issue either). Full suite once via porch's check: green, 342 s.
- CMAP first pass: codex REQUEST_CHANGES, claude APPROVE.
  - codex (blocking, real): afterEach awaited one run and cleared it; a timed-out test resumes
    when that run ends and starts its next check. A plain drain loop is not enough, because the
    test's `await` resumes a tick after the hook's. Fixed with a set of runs, a loop with a
    `setImmediate` turn after each wait, and a beforeEach guard. Reproduced (scratch copy, PATH an
    empty directory so no real codex can start): old hook, 1 run left under way; new, none.
  - claude (non-blocking): pir-1233 moved to the file-level timeout (its 15 s and 30 s literals
    gone); agy's unauth fake self-exit 30 s to 60 s, past the test's timeout. Not changed:
    `check/roots.ts` has a second `parseWorktreeList`, and `worktree-hold.ts` takes the first
    entry as root; neither runs inside a submodule.
- CMAP second pass, codex: COMMENT, no code, security or test defects; open items are the
  Windows run and the architect accepting `Refs`.
- Windows: run 47696586559 on 4b596aa3a, run 47698002723 on 2b0727c7a (the code of the final
  head; only this thread file differs).
- Both Windows runs green; PR CI green on 55ad997. (`gh pr checks --watch` exited 1 on the
  superseded head's runs; every check on the current head passed.)
