### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Implementation appears thorough, but required gate-head CI evidence and one explicit integration criterion remain incomplete.
- claude: COMMENT — Complete, high-quality implementation matching the spec closely; the only open item is the dashboard browser-suite run not yet named in the PR, plus two cosmetic/hardening nits.

### Builder Response to Iteration 1
# Answers to the PR reviews (iteration 1)

Both reviews read the PR at `49f28c70c`. One point was raised by both: the CI runs on the gate head. The
changes named here are in the commits that follow that head. Since then main was merged in once (with
PR #2353), and the whole unit suite passed on the result: 786 files, 18,768 tests, none failed.

## Codex (REQUEST_CHANGES)

1. **The Dashboard E2E and Windows runs are not named as green on the gate head.** Agreed that the gate needs
   them; it cannot be met before the gate head exists. The architect's order is: take main once (after PR 2353
   lands), build and the whole suite, these findings, and only then one Dashboard E2E run and one Windows run
   on that head, named in the PR. The criterion stays unchecked in the review until then. The Windows run on the
   earlier head found a real fault (below), so that run is not a formality.
2. **Not every kind of change was timed on a trial Tower.** Agreed: the criterion says each change in Part 1's
   table, made on a trial Tower. `spec-2296-manager-told.e2e.test.ts` now makes the rest one at a time with
   the Machine Manager stopped, and waits at most 30 s for each on its own item's line in the held message:
   edited, a question asked, answered, a request sent, answered, replied to, tracked, and ended (no longer
   tracked); on POSIX, a file that cannot be read and can be read again, and that it closed nothing. The file
   passes, 9 of 9, after a build of the merged head. The Stuck browser test now also waits for "cleared" in the
   inbox. Both its bounds, stuck and cleared, are 40 s from when Tower may write: the change, or a minute after
   the last delivery before the message, which spaces it. They are checked every time; before, the test skipped
   the bound when it judged a message spaced, and it missed a delivery made after the dialog (its one failure,
   74 s). Passed: each 4.9 s after the spacing allowed. Filed, ruled, closed, a first look and Stuck appearing
   were already timed there.

## Claude (COMMENT)

1. **The dashboard run is not named in the PR.** As Codex 1.
2. **The heading counts items and calls them changes.** Agreed, and the existing test showed it: three changes
   under "ATTENTION: 2 changes". The heading now counts the changes the message names (an item's line may tell
   several), and the overflow line still counts items, which is what it is about. The byte budget is worked out
   with every change counted, so it stays the longest heading. Tests: three changes on two lines, 100 changes to
   40 items, 50 named of 51.
3. **`Date.parse(request.trackedAt)` is unguarded.** Agreed. A time that is not one now fails that workspace's
   comparison with the request named, as `stuckState` does; the comparer logs it once and goes on with the other
   workspaces. A `NaN` would have been stored as `null` and found changed on every tick. Test in
   `spec-2296-compare.test.ts`.
4. **While the Machine Manager is stopped, "named in the next message" waits on its return.** True, and as
   intended: the held message is replaced, not followed, while nobody reads it. The review now says so.

## Found by the Windows run on the earlier head

Not raised by either reviewer. `spec-2041-machine-manager.windows.test.ts` failed with "Machine Manager failed:
spawn ENAMETOOLONG". On Windows the shellper starts as `node shellper-main.js <JSON>`, and that JSON carries the
Machine Manager's arguments (its whole role, as `--append-system-prompt`) and its environment, under Windows'
32,767-character command line. This work's additions take the role from 12.5 KB to 17.5 KB, and the runner's
environment no longer fits. On the architect's decision the role now holds only the judgment, and how a
message reads and how `afx notify` behaves are in the `afx` skill, which Tower writes into the Machine Manager's
directory at every launch (15.4 KB). Measured on the runner, its command line leaves about 2,000 characters
(main: about 5,000), and about 2,500 from an installed package, whose role has LF where a Windows checkout
reads CRLF. `spec-2296-role-size.test.ts` guards it until #1697 takes the config off the command line; the PR
says plainly that a Windows machine with a larger environment than that is refused until then. The trial
Tower test checks that the role and the skill in the Machine Manager's directory still lead it to notify.

A second Windows failure, Spec 2338's History test in `tower-routes.test.ts`, was the test alone: it recorded
its log under the real `normalizeWorkspacePath`, while the file mocks the route's to the path as given, and a
Windows temp folder has two spellings. In Tower both are one function. Fixed here, in a commit of its own.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
