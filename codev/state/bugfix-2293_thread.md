# bugfix-2293: tests and consult leave temp folders behind

## Investigate

**consult (the product).** `consultSandboxDir()` in `commands/consult/index.ts` makes one
`codev-consult-XXXXXX` per process and nothing removed it: its doc comment said "OS /tmp rotation
handles cleanup". Every gemini run, every claude run and every PR review left one, and a PR review
left the PR's full diff in it. The suite calls the same function about 33 times per run, so most of
the folders on a developer machine are the tests' and empty, but the cause is the product.

**The test sandbox.** `vitest-setup.ts` removed its folder in a `process.on('exit')` hook. Vitest 4
ends every forked worker with `fork.kill()` (SIGTERM) after each file, pass or fail, and Node runs no
`exit` hook on an unhandled signal. So the hook never ran, on any run: one folder per test file.

**The other prefixes** (`spawn-roles-*`, `fw-ref-*`, `spec1280-*`, `porch-*`, the `*.windows.test.ts`
ones that make their folder at module level and skip the suite that removes it) are tests with no or
partial cleanup of their own.

**Shape of the fix.** One folder per test run, made and removed by the run's main process, with
everything else inside it through `TMPDIR`/`TEMP`/`TMP`. Not a hook per folder: a killed worker runs
none. It sits under `/tmp` on POSIX because a Unix socket path inside it must stay under 104 bytes on
macOS.

## Fix

**consult.** `commands/consult/run-lifetime.ts` owns the folder. It goes in the process's `exit` event,
not at the end of a lane: the gemini lane retries with the same folder, and a timed-out agy is still
stopping after its lane has settled. A signal ends a process without that event, so while a run is
held, SIGINT, SIGTERM and SIGHUP stop the reviewer, wait for it to exit, and then exit. The claude lane
had its own handler for two of those; it uses the shared one now. The other three lanes used to leave
their reviewer running on its own. The role file (codex) and a long prompt (hermes) moved into the
folder too. SIGKILL still leaves it: nothing runs then.

Checked before adding SIGHUP: Node resets an inherited ignored SIGHUP at start, so `nohup consult` never
survived a hang-up, and a handler takes nothing away.

**Test runs.** `scripts/test-run-temp.mjs`, the first import of every vitest and Playwright config. A
run killed outright cannot clean up; the next run removes a folder whose process is gone.

**Proof.** The consult test fails 10 of 10 on the old `index.ts` and passes 10 of 10 now. The run test
fails 7 of 9 with the removal switched off.

**Seen, not fixed here.** `consult --type pr` fetches the PR's description and diff without passing the
workspace to the forge layer, so a workspace on another forge gets the GitHub scripts. Told the architect.

## PR #2305 and its review

Claude: approve. Codex: request changes, for the Windows and dashboard runs that had not finished; nothing
in the code. Taken from Claude's notes, all in tests:

- The stand-in agy in `consult.test.ts` never closed when it was stopped, as a real one does, so that test
  left signal handlers behind. It closes now, and the test checks that none are left.
- A socket directory inside a run folder leaves macOS no bytes to spare at the longest prefix allowed, so a
  test now measures every prefix instead of the testing guide only asking for it.
- The check that every config loads the run folder covers the fixture configs too.

Claude asked whether a SIGHUP handler could end a `nohup consult` that survived before. Tested: a Node
process started with SIGHUP ignored still exits on one, so there was nothing to lose.

The dashboard suite passed and every PR check is green, the new leftovers step among them. Windows: this
PR's tests pass; the unit job is red with the same 8 failures as main (#2298). With those linked, Codex
approved on its second review. At the `pr` gate.

## Main merged in, with #2307 and #2308

#2308 (the forge reads, #2304) also put the Codex role file and the Hermes prompt in consult's private
folder, so both changes met in three places of `consult/index.ts`. This branch's version stays in each, and
the copy of `consultSandboxDir()` that #2308 moved is gone: with it, nothing would remove the folder. The
tests of both changes pass on the merged tree. The forge finding above is what #2308 fixed.

The Windows run is green with main merged in, and so is every PR check, each on its first attempt. The
owner approved the `pr` gate; the architect read the merge. Porch's final record and the merge come next.

For whoever comes next: the installed `consult` keeps leaving its folder until a release carries this.
