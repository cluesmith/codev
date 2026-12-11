# bugfix-2219: Tower e2e tests can pick the same port

## Investigate (2026-12-11)

`startTower()` (`__tests__/helpers/tower-test-utils.ts`), given no port, takes the first port from
14100 up that nothing answers on, and starts the Tower that binds it later. vitest runs three e2e
files at once, each in a process with its own sandbox and its own local key, so two files starting
together pick the same port. The Tower that loses the bind exits. `startTower()` does not see it:
it returns when *anything* answers on the port. From there the losing test talks to the other
file's Tower: 401 (other key) while that Tower runs, ECONNREFUSED once that file stops it.

The range 14100 to 14199 also overlaps fixed ports other e2e files own (14107, 14150 to 14190), so
a scan could take one of those too.

The two-Tower harness had both halves of the fix already: ports from the OS (`freeLoopbackPorts`),
and a wait for the line its own process prints once it holds the port (`boundByItsOwnProcess`). The
fix moves both into `startTower()`, so every caller gets them, and adds the key check.

No other e2e helper scans for a port. The product's `findAvailablePort` in `utils/shell.ts` has no
caller outside its own unit test.

Reproduced, 3 of 3 runs: `bugfix-2161-body-refusal`, `spec-2104-import-route` and
`spec-2136-setting` (all `startTower()` with no port) started together. Every run had the exact
`opening a shell: 401`; two of them failed all three files.

## Fix

`startTower()` now:
- with no port, takes one the OS gives (`freeLoopbackPorts`, moved here from `two-towers.ts`);
- waits for the "listening" line of the process it started, and fails at once, naming the port, if
  that process exits first. It used to return when anything answered, or wait out 15 s;
- sends one keyed request and fails if it is refused. Tests that race the bind (`returnAtBind`)
  skip this step, because a booting Tower holds that request.

The two-Tower harness drops its own copy of the wait. `waitForPortImmediate` had no caller left.

The stdout wait also fixes a second entry on the flaky list: `issue-2126-retired-names` read Tower's
boot output as soon as the port opened. Its line is printed before the listening line on the same
stream, so it has arrived by the time `startTower()` returns.

Without the fix the new test file fails 3 of 3 (four Towers started at once all got 14100).

## A second race the fix brought out

Measured `peer-send.e2e.test.ts` alone, 6 runs each: 1 failure with the old helper, 5 with the new.
Always "the receiving Tower restarts with mail waiting for it", held `busy:no-region-end`, which is
on the flaky list (#2076) with its cause open. I had first called it unrelated by reading the code;
measuring showed otherwise.

Cause, from a failing run's captured terminal: the stand-in agent is `stty raw -echo; exec cat`, and
`drawScreen` writes a screen to it as soon as it starts. Written before `stty` runs, the screen is
echoed by the terminal with its escapes spelled out, and `cat` then gets it without carriage
returns. The line under the prompt lands out of place, the gate holds, and nothing redraws.
The `startTower()` change only moved the timing.

Fix, in `drawScreen`: write a sequence that shows nothing, and wait for it to come back as written,
before drawing. 6 of 6 passes since. Pinned by a case in `two-towers-harness.e2e.test.ts` with a
stand-in that takes a second to go raw; it fails on the old `drawScreen`.

Also fixed: `shellper-cleanup` and `shellper-husk-sweep` left their readiness probe's shellper
running. Both now end it at teardown.

Merged main at 34fdb6da4 (agent profiles), as the architect asked.

## PR

PR #2223. Porch's full check failed once on two unit tests timing out at 5 s
(`forge-jira-preset`, `spec-2093-usage-route`; neither touched here), and passed on the rerun.

Reviews: codex APPROVE, claude APPROVE. From claude's notes, the refused-key test now goes through
`startTower()` (it failed to fail when the call was removed). Not taken: a longer wait for the
listening line (15 s from spawn already bounded the bind), a cap on kept Tower output, a Windows
guard (the Windows workflow never runs the Tower e2e group).

Tower e2e group, counts: 4 runs before the `drawScreen` fix, 2 passed and 2 failed on the
`peer-send` case only; 3 runs after it and after merging main, all passed (318 tests), nothing left
running.

## Approved

The owner approved the `pr` gate (decision main-233, 2026-12-11 15:10 UTC), relayed by the
architect. Main had not moved since 34fdb6da4, so there was nothing to merge in. PR 2213 (terminal
size), about to land, shares no file with this one and uses neither helper removed here.
