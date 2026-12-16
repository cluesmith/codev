# bugfix-2407 thread

Issue #2407: `spec-2093-quota-setting.test.ts`, "a call in flight when it turns off: its answer is
dropped", once met `ENOTEMPTY` in `afterEach`'s `fs.rmSync(root, …)` in a whole-suite run.

## Investigate

**The cause is not the issue's reading.** The test's last `readers.ask()` starts nothing: every
reader is inside its floor (Claude and agy 10 min, Codex 1 min) at the same `now`. The leftover is
the **first** `readers.ask()`. It starts all three readers (Claude, Codex and agy), and the test
waited only for `claude.settled()`. The agy reader runs the stub agy, a separate process that
appends `invocations.jsonl` under `root/stub/`. Nothing waited for it, so it could write while
`afterEach` was removing `root`. The fix is in the test. The product code is not involved:
`AgyQuotaReader.settled()` already resolves only after the child has exited.

**Shown with a scratch copy of the test (not committed), logging timestamps:**

- No hold, 3 runs: the agy run was still going when `afterEach` started every time. The stub
  wrote its log about when the test ended and exited about 2 ms after the removal. The race was
  being won by a hair.
- Stub held 500 ms (`stub.answer({ holdMs })`): removal clean, then the stub's late write failed
  `ENOENT` on `root/stub/invocations.jsonl`, because it was writing into the removed folder.
- Removal slowed by 20,000 extra files in `root/stub`, with the hold swept across the removal
  window. A write that landed early: removal ok. One that landed late: stub `ENOENT`. One that
  landed during removal (5 of 9 holds): **`ENOTEMPTY, Directory not empty: <root>`**, with
  `stub/invocations.jsonl` left behind. That is the issue's failure.

## Fix

- The in-flight test waits for every reader its asks started (`settle()` = all three `settled()`),
  after the release and again after the last ask.
- Regression: `afterEach` counts agy runs still going when a test ends, waits for them so the
  removal is safe, and then fails the test, naming the run. No retry in `rmSync`. The in-flight
  test gets a stub held 300 ms (a stub slow to start), and checks that its run ended with one
  invocation and that the dropped Gemini answer was never kept.
- Without the fix (the old `await claude.settled()` put back): fails on the empty stub log and
  in the guard. The guard alone, against the original test body with no hold, failed 3 of 3. With
  the fix: 4 of 4, three runs.
- The other three tests end in `ask()`, whose last `readers.ask()` starts nothing because of the
  floors. The guard now checks that for each of them, and they pass it.

## PR

- PR #2412 opened. porch's checks: build ok, whole suite ok (run in the architect's suite slot).
- CMAP: codex APPROVE, claude APPROVE, no key issues. Claude raised minor points and asked for
  no change:
  - If a future leak got past the `afterEach` wait, `rmSync` would throw before the guard could
    name the run. The wait covers agy runs, so this cannot happen for them.
  - `spec-2093-agy-quota.test.ts` settles after every ask that starts a run, so it has no such
    leak.

## Gate

- The owner approved the `pr` gate on PR #2412 (relayed by the architect). The approval is
  recorded with porch. Next comes porch's final record, then the merge of the head it names,
  once `codev check pr` reads CLEAR.
