# bugfix-2277: tests that fail only in a full suite run on a busy machine

Scope from the architect: the tests listed on the issue, except `bugfix-1853-check-output` (its own
issue, #2288). In order of sightings, machine shells first. No longer time allowance as a fix unless
the time is shown to be needed. Loaded runs only on the architect's word, one at a time.

## Investigate

**1. Machine shells, two listed where one is expected.** Not a time limit and not a leftover of an
earlier case. In the CI log the extra shell is `Shell 2`, the one told to exit while Tower is stopped,
and Tower lists it as `running` from then on. A session process answers a new connection with
WELCOME, REPLAY and, when its program has already ended, EXIT, as three writes. When all three reach
Tower in one socket read, the client emits EXIT before `await client.connect()` has returned, so
before anything listens for it. EXIT is sent once, so the shell stays `running` for good. #2131 fixed
the same loss for DATA; EXIT was not covered. A fault in the product, for any session that ends while
Tower is down, not only in the test.

**2. Record reader, "following the tail" (an assertion).** Suspected: no race in the reader. The case
before it in the list, "reads the same entries both ways", passes its 5 s; vitest moves on but the
body keeps running, and it truncates and appends to `path`, a variable shared by the file, which by
then names the next test's record. To be shown by shortening the limit, without load.

**3. The cases that start child processes.** Suspected shared cause: the first run of a newly written
executable file on macOS, which #2207 measured at 0.3 to over 2 s. `createStubClaude` (claude-cli,
doctor, the claude lane, tripwire, the sign-in gate) writes a new one for every test and runs it
inside the test's limit.

### Shown

- **1** reproduced with real session processes and no load: a session whose program had ended while
  nothing was connected, reconnected 200 times; the exit was never heard in 102. The same four
  failures, with `Shell 2` listed as running, are in both CI runs that failed this way.
- **2** reproduced with no load, the file alone and the limit shortened from 5 s to between 0.6 and
  1.3 s: the long-line case times out and one *other* case, a different one each time, fails with
  `refused: stale`. No race in the reader.
- **3** measured: a newly written script takes about 200 ms to run the first time and 5 to 11 ms after;
  a symlink to a script that has already run, 9 to 20 ms its first time.
  New scripts started together wait for each other: one took 0.4 s, 4 took 1.2 s, 8 took 2.3 s and
  16 took 4 s. So under load a test waits for every other process's new scripts as well as its own.
- **Attribution (Spec 823), in the browser suite:** the mocked `/api/state` calls `route.fetch()` on
  every poll of the page; one still on its way when the test ends fails it.

**The load for the loaded runs** is made by one script, which starts it, runs the tests and ends it:
some processes in a busy loop, and some loops that each write a new script, run it, start `git` and
start `node`, over and over (what other builders' suites do to a machine).

**Loaded runs before the fix**

1. Full unit suite, 16 busy loops and 4 script loops. Stopped after three minutes: the machine got far
   busier than in the sightings, which would have slowed everyone else for no more evidence.
2. The listed unit files only, 8 busy loops and 3 script loops. Stopped near its end, with the stub-bin
   file half done. The record reader failed as the issue says: the long-line case at 5 s, and three
   others after it. No other listed test ran out of time in this run, but each was near it: a run of one
   stub `claude` test took 1 to 3 s, a `codev check pr` test 5 to 7 s, and the stub-bin tests 2 to 4 s.

3. The two browser suites on a throwaway Tower (its own port, state and socket directories), three runs
   of each case, 8 busy loops and 3 script loops: all passed.
4. The same, five runs of each case, 18 busy loops and 5 script loops: "Refresh makes the program
   redraw…" failed in two of five, at a 10 s poll as in the sighting. Not at the redraw: at the click
   before it. The second window is clicked to take the terminal's size, and the size never moved. The
   page drops a click made before Tower has told it the size, without a word: shown by a unit test that
   clicks then, which fails without the fix. That the click came that early in the two failed runs is
   inferred, not seen. A fault in the page either way: a person who clicks a terminal that is still
   opening has to click again.
5. The paste case alone, 80 times, the same load: all passed, half of them within 2.5 s of a 15 s limit.
   **Not reproduced, and I have no cause for that sighting.** (An earlier try with Playwright's trace
   on is no evidence: the trace itself took each run from 2 s to 25 s.)

**Loaded runs after the fix**

1. The whole decisions browser suite with the fixed page, 8 busy loops and 2 script loops: 68 passed,
   1 skipped.
2. The Refresh suite, 15 runs of each case, 18 busy loops and 5 script loops: stopped in its first
   minute on the architect's word, no case finished. No evidence either way.

3. The Refresh suite again, 15 runs of each case, 18 busy loops and 5 script loops: 45 of 45 passed. The
   case that failed in two of five before the fix passed 15 of 15.
4. The listed unit files with the two later sightings and the exit tests (14 files), 8 busy loops and 3
   script loops: 625 passed, 1 skipped. The longest single test took 4.9 s, where the same load before
   the fix had 7.3 s; the record reader 1.6 s against the 5 s it ran out at; the stub `claude` tests
   0.4 s against 2.5 s; the forge concepts 0.3 s against 3.8 s.
5. The machine-shells e2e, three runs, the same load: 9 of 9 each time.

In runs 3 to 5 other work had the machine busier than in the runs before the fix.

### Not the full temp folder (#2293)

The architect asked whether the very large temp folder on this machine is what slows these tests. It is
not. A trap loaded into every Node process logged each listing of that folder: none, in ten listed unit
files, the machine-shells e2e and the two browser suites with their Tower. The unit and e2e files were
also timed in turn with the real folder and an empty one: unit 56 and 55 s against 49 and 55 s, e2e 8.1 s
against 6.5 s, no difference beyond noise. Listing the folder takes 0.4 s; making, writing and removing a
folder in it takes under 1 ms. The trap sees Node only, not `git` or `sh`; the timings cover those. Not
checked: export-selection (seen on Windows only) and spec-823 (a closed page, not time).

## Fix

- **Exit (product).** `ShellperClient` remembers the EXIT of a program that has ended, until a SPAWN
  replaces it, and tells an `exit` listener added later. Every listener, not only the first: the
  session manager subscribes first, and the terminal, several awaits later, missed it just the same.
- Found beside it: on a Tower start, a workspace terminal with a large replay waited for that replay to
  be drawn before its own exit handler was added. The wait is now the last step for that terminal.
- **Click while connecting (page).** The page remembers a click made while a terminal's connection is
  opening and takes the size once the replay is in. Only for that connection.
- **Record reader.** One case per chunk size (41), each with a time of its own.
- **Stubs.** `writeShScript`: each stub is a symlink to one committed script that runs the stub's text
  from beside it, so no test makes a new executable file. Used by the stub `claude`, the stub `git` and
  `gh`, the `codev check` overrides and the forge script tests.
- **Dynamic imports.** The tripwire and doctor tests load the module under test before the first test.
- **Export selection (Windows).** The database is seeded in one commit instead of one per statement.
- **Attribution (Spec 823).** Routes are dropped after each test, so a read in flight cannot fail it.

## Review

- Build and the full unit suite passed as porch's own checks, without added load. PR #2297 is open.
- **codex: REQUEST_CHANGES**, on the loaded runs still owed and the two GitHub workflows then still
  running; no fault in the code. Right, so it stays open until they are done.
- **claude: APPROVE.** It pointed out that the remembered exit also reaches the automatic restart: an
  architect whose program ended while Tower was stopped is now started again on every Tower start, where
  before it depended on timing. Now in the PR text, with a test that fails without the fix.
- **Two more sightings** (14 December): `spec-1229-pr-state` 'any other failure…' and
  `spec-2093-agy-quota` 'another failure keeps the last reading…'. Same cause as the other stubs: a new
  script written for each test and run inside a 5 s limit. Both now use `writeShScript`. Many other test
  files still wrote their own scripts then; see 'No unit test writes a new executable' below.
- **Windows run** 49303588010: eight failures in two files this branch does not touch, the same eight as
  on `main` without it (#2298). Export selection took 0.7 s there, against 29 s and 66 s before.
- **Dashboard run** 49303580598, dispatched before the pause: every step passed, with no retries. It ran
  with both product fixes in; only tests and this thread changed afterwards.
- **Another sighting** (14 December): record reader, 'reads the same entries both ways…', timed out once in
  a full run on another builder's tree. Already fixed here: it is the case that read 41 chunk sizes inside
  one 5 s limit, and that tree does not have the change.
- **Schema on disk, Windows** (from #2298's builder; the architect's decision to take 13 files): the whole
  schema was saved one statement at a time before each test. Now in one commit, as in export selection.
  467 tests in those files pass here; their Windows time is not measured yet. The files left are named in
  the PR.
- **Full unit suite under load:** started at 15:03 UTC, stopped at 15:06 on the architect's word, as other
  builders needed the machine. No result from it. Still owed.
- **Another sighting** (14 December), judged: `agy-auth-cache` 'spawns agy at most once across a 5-wide
  burst', 5 spawns for 1. Not a time limit in the test; two causes that meet. The caller that checks
  sign-in hears nothing from `agy` for 3 s and records "signed in" as a guess, and the four waiting
  callers all start on it. Shown without load, with a fake that prints its sign-in banner after 3.4 s: the
  guess at 3.0 s, four more starts at 3.1 s, the true verdict at 3.5 s. With the banner at 2 s: one start.
  In the test the delay came from its fake being a new executable file. Fixed there with `writeShScript`.
  That the two busy runs hit this is inferred: their start times were not recorded.
  The product side is #2309, by the architect's decision: a signed-out `agy` that takes over 3 s to say so still
  lets a whole burst through, once. The true verdict then stops the next burst.
- **No unit test writes a new executable** (14 December, the architect's decision after my judgement). More
  stub tests were reported each hour (`bugfix-2021`, `bugfix-2049`, then the seven files in #2307's flaky
  section, all of this family), so all of them are converted: about 30 files and helpers, in one commit. A
  longer limit was rejected: the wait grows with the whole machine's new programs, and part of it falls
  inside the product's own timers. A test now fails when a unit test writes its own executable.
  - The conversion broke `pir-1233`: three tests edited their fake agent after writing it, which through the
    link wrote to the committed script. One failed; two passed without testing anything. They now pass the
    extra line in when the agent is made, and the helper makes the committed script read-only, so a write
    through a link fails.
  - `vitest-setup.ts` also wrote a new fake `agy` and `claude` for every test file. Same change; it costs about
    5 ms a file. The guard covers it.
  - All 64 unit files that use the helper: 1,683 passed, 1 skipped, without added load.
- **`CODEV_TEST_LOADED_MACHINE=1`** (the architect's request, commit 6f92958d2): gives POSIX the limits Windows
  already has, 30 s a test and 60 s a hook, for one run on a machine known to be saturated. Off by default
  and not for CI. The other builders cherry-pick it until this PR lands. It is not part of the fix, and none
  of the runs reported here used it.
  - In #2307's list, `spec-1647-overview-bundle-script` 'settles promptly' failed at its 3 s limit. That a slow
    first run of the fake `gh` used those 3 s is inferred; that run's log does not say.
- **Full unit suite on the busy machine** (14 December, 17:28 UTC, commit 7cb767430, default limits): 17,303
  passed, 135 skipped, none failed. It ran in a suite slot while other builders' suites ran; I added no load
  of my own. Other trees without this change lost runs under the same conditions that day.
- **A browser scenario failed once on GitHub**, in the same push: `apps/web` `conversation-view.spec.ts`, 'Issue
  #2226: one icon at one place…' (desktop). The icon's error mark did not appear within 5 s of a click that
  Tower refused. Not on this issue's list. The job had passed 6 of 6 on this branch with the same product
  code. Here it passed 60 of 60, and 18 of 18 with the page held busy right after the press. No cause found:
  the job keeps no snapshot of a failure. One guess, not shown: the press lasted over 500 ms on a slow
  runner, which the icon takes as a long press. Left running and named in the PR.
- **That run stands for the issue's loaded full run** (the architect's decision, 17:43 UTC): real load, from two
  other full suites in the other slots and whatever else ran; default limits; none failed. The run with
  deliberate load is dropped. The browser scenario above is recorded as failed in 1 of 7, cause unknown, not
  fixed. Left before the gate: Windows, once #2307 is merged.
- **Another sighting** (14 December, on other trees under load): one test each in `spec-1448-cleanup-verdict`,
  `spec-1448-cleanup` and `check-pr-forge` passed the 20 s limit they hand to the code under test ('pr-search
  timed out after 20s'). All three are covered: every stub they run comes from `pr-fixture`,
  `worktree-fixture` or `stub-bin`, which use the committed script. That the new stub was what took the 20 s
  is inferred. `CODEV_TEST_LOADED_MACHINE` does not change that limit.
- **Main merged in** (5ea1bc91e), with the Windows test repair (#2307). No conflicts; the guard passes on main's new
  tests too.
- **Windows run** 49358051864 on 5ea1bc91e: all green, unit suite 16,445 passed, none failed. The 13 files whose
  schema is now saved in one commit took 99 s together, against 1,745 s in run 49303588010.
- **Dashboard run** 49358111607 on 5ea1bc91e: every step green.
- The PR's own checks are green on the same commit. Second review round started, as the stub change grew a lot
  since the first.
- **Second review round**, on 0e6e2bc27: codex APPROVE (high confidence), claude APPROVE (medium), nothing
  blocking. Taken, in test code only: the shared stub script learns of its warm-up from an environment variable,
  not an argument a stub could be given; the helper works on Node 22.0 again; one stale comment. Not taken: two
  harmless notes on `Terminal.tsx`, since the browser runs are on that code.
- **Main merged in again** before the gate (#2302, #2305, #2308). The guard caught a new test there that writes six
  programs a case, `bugfix-2293-temp-folder`; converted, its ten cases pass. Without this merge the guard would
  have turned main red. Any PR that lands first and adds such a test does the same, so check main once more
  before the merge.
- The checks were green on a589bc4b1 and the `pr` gate was requested.
- **Approved by the owner** (14 December, 21:24 UTC), to be merged on one condition: Windows green on the final
  head. Main merged in a last time (#2306, #2312), no conflicts; `agy-auth-cache` and `vitest.config.ts` had
  changed on both sides, and both were read after the merge. The guard caught nothing new. The 86 changed and
  merged test files pass: 2,884 tests, 1 skipped.
- Left: Windows and the PR's checks on this head, the architect's read, `porch approve`, then porch's merge task.
