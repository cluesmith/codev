# bugfix-2207 thread

## 2026-12-10 — investigate

Measured on this Mac (scratch scripts, nothing committed):

- First exec of a fresh `#!/bin/sh` file: 0.3 to 2.3 s; the level moves over minutes (about 1 to 2 s
  at one point, 0.3 to 0.5 s ten minutes later). Second and later runs: 4 to 9 ms.
- The cost follows the file (its inode), not its contents or path: a rename, a hard link and a symlink
  of a file that has run are fast; a copy (plain or APFS clone), and a delete-then-rewrite at the same
  path, are slow again. Rewriting a file that has run in place (other contents, a chmod) keeps it fast,
  across interpreters (`sh`, `env bash`, `env node`). `sh <file>` never pays it (the file is not exec'd).
  A file that has run is still fast 20 s later.
- Fresh files run concurrently share the wait: 1 file about 1 s, 4 about 2 to 2.5 s, 8 about 3.2 s. So the
  cost grows when other suites on the machine are writing and running stubs at the same moment.
- The system log around a fresh exec shows syspolicyd's exec-policy assessment of an unsigned file
  (code-signing "unsigned" errors, a notarization-daemon lookup, network and TCC traffic). Not proven
  to be the only party.
- Repro through the real `posixCommandLaunch.execShellString` with the Spec 1647 test's shape, at a
  quiet moment: fresh script 5/6 pass, warmed 6/6. With 6 other fresh scripts exec'd at the same
  moment: fresh 0/6 pass (every run killed before the trap, exit code null, the issue's symptom),
  warmed 6/6.
- The Spec 1647 file alone, unmodified, at a quiet moment (first exec about 0.2 to 0.5 s): 10/10. The
  failure needs the first exec past about 1.3 s, which the contention above gives.

Product search: the product writes executable scripts in one place, the builder start script
(`spawn.ts`, `spawn-worktree.ts`), and runs it as `/bin/bash <file>`, so the file is never exec'd and
pays nothing; there is no short limit on it either. Forge concept scripts run under a 30 s default.
Adjacent, not a product write: version probes with 5 s limits (`harness-checks.ts`
VERSION_PROBE_TIMEOUT_MS, `doctor.ts`, `agy-bin.ts`) run a CLI that may have just been installed or
upgraded, whose first exec then pays the same cost.

Helper design from the measurement: write the file as `#!/bin/sh\nexit 0`, run it once, then write the
real contents in place. Written early (before `porch done` on investigate) to drive the repro above.

## 2026-12-10 — fix

Helper `src/__tests__/helpers/warm-executables.ts` (`writeWarmExecutables`), and moved onto it:
Spec 1647 (beforeAll), local-install #2118 (stand-ins once in beforeAll; the npm stand-in symlinks
prefix bins to two warmed files instead of writing new ones mid-case), launch-loop #1267
(beforeEach), and `createStubBin` (now async; six callers await it). No limit raised, no assertion
changed. Regression test: `bugfix-2207-warm-executables.test.ts`.

Measurements (alone unless said; the first-exec cost swings between about 0.2 and 2.3 s over minutes,
so "before" passes in the cheap windows):
- Spec 1647: before 10/10 + 10/10 alone in cheap windows; 'ok' case's time shows the first exec
  leave the timed part (200 to 1317 ms before, 21 to 55 ms after). With four fresh scripts run
  alongside: before 2/5 (the issue's message), after 5/5. After alone: 20/20.
- local-install: before 3/6 runs passed (cases 2.3 to 7.7 s against 5 s); after 10/10, every case
  under 1.5 s.
- launch-loop: passes both ways alone (6/6 before, 10/10 after) and with contention (3/3 each).
  Explained only in part: the crash cases still wait the loop's own 2 s restart delay.
- stub-bin: before 3/3 at 5 s; under a 1 s per-test limit before failed 2/3 runs (the 'refuses' cases
  among them), after 1/3, that one the 'passes every read form' case, which does real git work.

Vitest's reported case duration includes beforeEach, so moved warm-ups show up there; the per-test
limit does not include hooks. `--testTimeout` was used to judge bodies alone.

Not moved: createStubClaude (13 files, mostly called inside test bodies), the `codev check` fixture
scripts (pr-, deploy-, worktree-fixture), agy stubs. Reported on #2076.

## 2026-12-10 — pr

PR #2211. Flaky-list update posted on #2076. Windows workflow dispatched on the branch.

CMAP round 1: codex REQUEST_CHANGES, claude APPROVE.
- codex: the macOS timing assertion (warm run under half a fresh run) can flake by itself. Accepted:
  replaced with a deterministic test (a stand-in `spawn` records that each file is run as the
  exit-at-once stub, at mode 0755, and keeps its inode when given its contents). Checked that it
  fails against a helper that deletes and rewrites the file after the warm-up. The measured speed-up
  stays as evidence in the PR body, not as a gating test.
- claude minors taken: `PREFIX_BINS` named both a list and a directory in the local-install test
  (now `PREFIX_BIN_NAMES` and `$PREFIX_BIN_DIR`); the Spec 1647 trap test now clears its marks first,
  since `beforeAll` lets the folder outlive one run of the test. Not taken here: a follow-up issue for
  the 5 s version probes; the brief said report product findings, so that is the architect's call.

CMAP round 2 (codex, on the round-1 fixes): APPROVE. Final: codex APPROVE, claude APPROVE.

## 2026-12-10 — gate and merge

Architect's integration review: APPROVE; one note taken (the helper comment now names the
execution-policy check as the likely cause, not as measured). All checks and the Windows run green on
29fe92bd. The human approved the pr gate (relayed by the architect, decision main-221). Merged
origin/main into the branch (37 commits, no overlap with this PR's files, no unawaited
`createStubBin` caller). Merging from porch's merge task once checks are green on its head.
