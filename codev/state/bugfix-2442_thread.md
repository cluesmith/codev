# bugfix-2442 thread — StuckSession's first test reads the terminal's mount before its effect has run

## Investigate (2026-12-18)

**Reproduced, and the cause is the race the issue names.** Today's file passes 33 of 33 here, as the issue
says. The mechanism, traced in React 19.2, the Scheduler and Testing Library's `waitFor`:

- The terminal's code loads at the file's first Open (`agentPaneLoader.ts`). Every later Open finds it
  loaded and draws the terminal inside the click's `act`, which runs its effects before it returns. The
  first Open's terminal is drawn from the import's `.then`, while `waitFor` is polling with the act
  environment off: a default-lane update, rendered in a Scheduler task.
- For a non-sync lane React does not run the commit's `useEffect`s at the commit: it queues them as a
  Scheduler task of their own. If the render took longer than the Scheduler's 5 ms frame, it yields
  between the two.
- The commit's DOM change wakes `waitFor`'s MutationObserver, its check passes (the terminal is in the
  page), and `waitFor` hands back after RTL's drain, a `setTimeout(0)`. If that 1 ms timer fires before the
  Scheduler's next task, `open()` returns and `expect(terminal.mounts)` reads `[]`.

Locally the Scheduler's next task (a `setImmediate`, queued before the ~2 ms check) wins. On a busy CI
runner a stall of 1 ms or more after the check (GC, preemption) lets the timer win. That would explain
why it is rare and only on CI.

**Harness (not committed; the generator and run script are in the session scratchpad).** It copies a
test file and changes no assertion. The stand-in's render takes 8 ms, so the Scheduler yields. The
Scheduler's next task arrives on a 10 ms timer instead of `setImmediate`, standing in for the stall.
Today's file under the harness fails exactly as on CI, on the first test only:
`AssertionError: expected [] to deeply equal [ Array(1) ]`.

**Neighbours probed with the same harness**, each run plain and under it, all passing both ways:
`App.fullscreen`, `App.fullscreen-reload`, `App.agent-pane-off`, `App.new-agent-tab`, `AgentPane`
(each records a stand-in terminal's mount in an effect). Their terminals are drawn inside an `act`, or a
later `act` runs the effects before the read. `StuckOpen` and `StuckSession.loading` record nothing in an
effect. No change there.

**No product change.** The component draws the terminal once its code is there; the race is between the
test's read and React's effect queue.

Process note: I drafted the fix in the test file before running `porch done` on investigate. It is
committed in the fix phase.

## Fix (2026-12-18)

Test-only, in `apps/web/__tests__/machine/StuckSession.test.tsx`:

- `open()` now waits until that terminal's mount is recorded: one new mount since the click, and it is
  this session's terminal's path. Before, it waited only for the element. It covers every Open in the
  file, whichever test runs first (a `-t` run makes any of them the first).
- Regression test: the stand-in can record its mount on a later task (`late`). With the old `open()`,
  that test fails with the CI message; with the fix it passes. It fails or passes the same way every
  run: no timing is involved but the stand-in's own 20 ms.
- The other `terminal.mounts` / `terminal.unmounts` reads are safe: each `close()` is inside `act`, and
  each later read follows an `update()` (inside `act`) or an Open whose terminal is drawn inside the
  click's `act` (code already loaded). The harness run confirms it: only the first test ever failed.

**Counted runs, one file at a time, each run a fresh `vitest run` of the one file (local machine):**

| File | Runs | Failed |
|---|---|---|
| Today's file (branch base), as it is | 50 | 0 |
| Today's file under the race harness | 50 + 50 | 50 + 50, the first test each time, with the CI message |
| Fixed file, as it is | 50 | 0 |
| Fixed file under the race harness | 50 | 0 |

The two harness rows for today's file are two passes of 50. The second tallied every failing test's
name: the first test, 50 times, nothing else.

## PR (2026-12-18)

PR #2461 opened. CMAP: codex APPROVE (no issues), claude APPROVE with two minor notes, neither changed:

- *The `late` stand-in is a timer, not a Scheduler task, so the committed test pins `open()`'s contract
  rather than the exact CI mechanism.* True, and the PR says so. The contract is what has to hold whatever
  delays the effect; the harness runs are the evidence of the mechanism.
- *Waiting for exactly one new mount with this terminal's path would time out under StrictMode or a
  mid-open path change.* Deliberate: a second mount on one Open is a change worth a failing test. The
  timeout shows the `toEqual` diff of what was recorded, so the failure says what happened.

Both lanes warned that the tree moved during review: that was porch recording the PR (`status.yaml`
only), run by me while they read. Stopped at the `pr` gate.

## Gate (2026-12-18)

The owner approved PR #2461 on head bba823fc2, relayed by the architect; I recorded it with
`porch approve`. This is the thread's last entry before the merge: porch writes its final record next,
and the merge is of the head its merge task names, once `codev check pr` reports CLEAR on it.
