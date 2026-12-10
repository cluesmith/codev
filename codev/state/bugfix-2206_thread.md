# bugfix-2206 thread

## Investigate (2026-12-10)

Reproduced with the installed `porch` in a scratch repository (never the main checkout's real
projects): a SPIR file in `verified` and a BUGFIX file in `complete` (read back as `verified`).
`porch status` on both ends with `You are in the verified phase. When complete, run: porch done <id>`
and `NEXT ACTION: Complete the phase work, then run: porch done <id>`.

Root cause: `getInstructions` and `getNextAction` in `packages/codev/src/commands/porch/index.ts`
have no finished branch, so a terminal phase falls through to the generic line. Porch's finished
test is `isTerminalPhase` (protocol.ts), already used by `readStatusPr` in the same file.

Banner: the boxed CRITICAL RULES block in `status()` keys on `getCurrentPlanPhase` (an unsettled
plan phase), not on the phase. A finished SPIR file still carrying an unsettled plan phase (older
records) prints `After completing this phase, run: porch done <id>` — reproduced. The other banner
(`advanceProtocolPhase`) runs only when entering a phased phase, never for a finished project.

Wording note: `porch next` on a finished project is not always "nothing": while the PR is open it
hands the merge task (or asks for the PR to be recorded). So the new lines say the protocol is
complete, no phase work is left, and point at `porch next <id>` for how it ended, naming the merge
task for an open PR so an agent reading status alone does not skip the merge.

## Fix (2026-12-10)

`getInstructions`/`getNextAction` return the complete wording for `isTerminalPhase`; the CURRENT
line + banner block in `status()` is skipped for a finished file. Two small in-place additions,
same output, same finished test: the header said `PHASE: verified (unknown)` (now `(complete)`),
and `porch next` typed the phase list again (`'verified' || 'complete'`), now `isTerminalPhase`.
No doc or skill in either tree quotes these status lines, so nothing to mirror.

Regression test `bugfix-2206-finished-status.test.ts`: the three finished cases fail against the
unfixed index.ts, pass with it; the two unfinished cases pass both ways (output unchanged).
Verified with the built `bin/porch.js` on a scratch repository.

Worktree setup note: a fresh worktree needs `pnpm install --offline` and a build before the porch
suite is green; six skeleton-fallback tests fail until `pnpm build` has run (not flaky, build-
dependent).

## Blocked on the tests check timeout (2026-12-10)

`porch done` for fix: build passed both times; `tests` timed out at the workspace's 900s
`timeout_ms` twice (load rose from ~20 to ~29 during each run). Ran the suite myself with no
timeout: 631 files passed, 16 skipped, 0 failed, in 917s (load 19 at start, 29 at end). Nothing
hangs; the suite is just over the limit at this load. Siblings' runs today took 625-690s. Slowest
tests are pre-existing (spec-1229-repair 31s, bugfix-2161 tunnel 20s, spec-1448 cleanup 19s); the
new test file takes ~40ms. Asked the architect: retry at lower load, or raise timeout_ms.

## PR (2026-12-10)

The architect raised `tests.timeout_ms` to 1800000; the retry passed (build 39s, tests 594s). PR #2208
opened (Problem / Root cause / Fix / Testing) and recorded with porch. CMAP: codex APPROVE
(no issues), claude APPROVE (no blocking issues). Claude's two notes, left as they are:
(1) a finished file still carrying an unsettled plan phase now shows no trace of it. PLAN PHASES
never showed for a finished project before this change either; I removed only the CURRENT line and
the banner. (2) `isTerminalPhase` is id-based, already true across next/readStatusPr/repair, and
matching them is the point.

## Gate approved, merge (2026-12-10)

CI: all 11 checks green on 4739ca3. The human approved the pr gate (relayed by the architect,
ruling main-222, 23:53 UTC). Merged origin/main into the branch (37 commits behind, clean, nothing
in porch/ changed upstream; the regression test still passes), then ran
`porch approve bugfix-2206 pr --a-human-explicitly-approved-this`. Next: porch's final record and
its merge task, merging the head it names once checks are green and `codev check pr` is CLEAR.
