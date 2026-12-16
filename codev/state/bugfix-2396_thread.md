# bugfix-2396 thread

Issue #2396, and by the architect's brief also #2392 and #2394: three tests that failed on timing
only, one PR. Test code only unless #2392 turned out to be a tunnel fault (it did not).

## Investigate

Reproduced each one without load, by holding the one thing that is slow on a loaded machine inside
a throwaway copy of the test (deleted afterwards, never committed).

**#2396 (agent stand-in log reader).** `readJsonl` in `helpers/agent-stand-in.ts` parses every
non-empty line, including a last line the stand-in is still appending. A `runs.jsonl` whose last
line stops mid-string makes `runs()` throw `Unterminated string in JSON at position 2700`, the same
error as the CI run (2697 there), and a throw inside `waitUntil` ends the wait instead of letting
it try again. The same pattern, a reader of a JSONL file that another process appends to, is in
`helpers/stub-agy.ts` (`invocations()`), `helpers/machine-manager-test-tower.ts` (`readRuns`,
which catches everything, so half a line empties the whole read and a broken complete line is
hidden), `e2e/machine-conversation-tower.ts` (`machineManagerRecord`), the workspace-move e2e's
runs reader and the account-dialog e2e's `keys()`. `e2e/claude-stand-in.ts` already does it right
(drops the last piece).

**#2394 (usage-route ENOTEMPTY).** With a fixture home whose agy verdict is signed in, every usage
read starts the Gemini quota reader, which runs the stub agy, a separate Node process whose first
act is appending `invocations.jsonl` into `<scratch>/agy`. Three cases (readers first made without a
log, the session-token reader, the non-loopback URL) end without waiting for that run, so
`afterEach`'s `rmSync` races the stub's append. Held 300 ms (a `sleep` wrapper as the agy), the stub
had written nothing when `afterEach` began, and it ran after the folder was gone (the reader then
logged a Gemini WARN into the next case). A separate script, a child process appending one line
into a subfolder while the parent removes the folder, gave `ENOTEMPTY` in 2 of 150 tries: the CI
error. The reader exposes `settled()` for the attempt in flight, and `towerQuotaReaders(paths)`
returns the instance the route used (same paths, same key; the per-test reset is in `beforeEach`),
so the write can be awaited. No retries on the removal.

**#2392 (tunnel 502 where 413 is expected).** A test race, not a tunnel fault. The local route
`/answer-then-reset-during-upload` answers 413 on the first upload chunk and resets the socket 30 ms
later. Nothing makes the tunnel client read the 413 within those 30 ms. With the route holding the
event loop 60 ms after its answer (a loaded machine), the same case that failed in CI ("fast, 40
MiB") got 502. Instrumented once (reverted): the local request failed with `EPIPE` on `write`, with
nothing sent on the tunnel stream. The fast upload's next write hit the reset socket, and Node's
client destroyed the socket before reading the 413 waiting in it. So the tunnel client never had an
answer, and 502 is what it saw. The file already says the same for its 400-with-close and 408
cases. The case means "a reset after the answer was relayed", and the 30 ms timer stood in for
that. The fix is to reset once the far side has the whole answer. Slow-upload cases passed under
the same stall, because they write nothing to race with.

## Fix

Test code only. Four commits:

- `helpers/complete-jsonl.ts`: `readCompleteJsonl`, which takes only newline-ended lines. A missing
  file holds none, and a complete line that is not JSON throws with the file named. It replaces the
  six readers above. In the account-dialog Machine Manager case, the wait on the raw text became a
  wait on parsed keys.
- Usage route: `afterEach` awaits `towerQuotaReaders(paths).agy.settled()` before `rmSync`. The stub
  agy takes `holdMs` in its answer, a wait before it writes anything (it now reads its answer
  first). The reported case holds it 300 ms and asserts the run was waited for.
- Tunnel: the route queues the answered request, and the far side's `end` (in `downTunnel` and
  `untilClosed`) resets it. The route also holds the process 60 ms after answering, which makes the
  slow-machine order certain.

Each regression test fails without its fix. Shared reader: 4 cases throw the CI's `Unterminated
string … 2697`. Usage route: 0 stub runs where 1 is expected. Tunnel: with the 30 ms timer, 3 of 3
runs get 502. With the fixes: the tunnel cases passed 10 of 10 runs, the usage-route file 5 of 5,
and the five other unit files that use the changed helpers 61 of 61. Repetition only, no load
generator; the in-test holds stand in for load.

## PR

PR #2397. Build and the full unit suite passed in porch's checks, in the suite slot the architect
granted. The reported e2e file (`spec-2178-held-start`) passed 2 of 2 on isolated trial Towers.
Nothing from my runs was left running.

CMAP: codex APPROVE (high), claude APPROVE (high). Claude's minor notes, none changed:
- "The tunnel case can pass without its reset firing": it can't. With no `end` on the far side,
  `untilClosed` gives `answered: false` and `downTunnel` gives `ended: 'reset'`, and the case
  fails on its own assertion.
- `halfOf`'s 2697 cut "clamps silently": the record beside it is 3000 characters long.
- `startedRunEnded()` would build a fresh reader if a case moved `USAGE_HOME_ENV` mid-case: no
  case does. A guard would need a product accessor, which is outside this test-only change.
- `spec-2178-command-words` and `ide-extensions` also read JSONL logs line by line, but only after
  the writer has exited (`execFileSync`, an awaited subprocess). No concurrent writer, so not this
  pattern.

## A fourth: peer-surfaces dismiss (the architect's addition)

The PR's first CI run failed three cases of `peer-surfaces.e2e.test.ts`, which this change doesn't
touch. The case "afx inbox dismiss stops a message waiting for a peer" got `IN_FLIGHT`, and the two
cases after it failed because b was left offline. With b offline, a's outbox retries the message
(harness back-off 50 ms, doubling to 1.2 s), and the case dismissed at an arbitrary moment.
`Outbox.dismiss` refuses while that message's relay call is in flight: the peer may be accepting it,
so the answer decides it. The refusal is right. The same case also counted relay calls before the
dismissal, which a finishing try could break.

Reproduced deterministically. The stand-in relay's `answer-delay` applies only after a forward, and
an offline recipient is answered before that, so I added `hold-call`: C holds a message relay call
before step 7, the live-session check. Holding the next try 1.5 s and then running the original
single dismissal gave exactly the CI failures, the same `IN_FLIGHT` and both later cases.

Fix (test code only): dismiss again while the answer is `IN_FLIGHT`, as the refusal says to, and
fail on any other answer. Count relay calls from the dismissal. Bring b back online in a `finally`.
The case now always holds the next try 3 s and asserts at least one `IN_FLIGHT` came first. The
file passed 3 of 3 runs, and the relay's unit test 59 of 59.

## CMAP, round 2 (after the peer-surfaces fix)

Codex REQUEST_CHANGES, and it was right. The held usage-route case waited for the stub itself, so
removing the `afterEach` wait broke no test. Now the case only marks that it held the stub.
Teardown, after its wait, reads the stub's runs before the folder goes and asserts once the cleanup
is done that the held run was recorded. Without the teardown wait that fails (0 of 1). With it, the
file passed 3 of 3 runs.

Claude APPROVE with minor notes, all taken:
- The Windows Machine Manager test had the same swallow-all stub-runs reader: it uses the shared
  reader now. Typechecked; not run, since it runs only on Windows.
- The peer-surfaces comments named #2396 for a race with no issue: they name the PR now.
- The tunnel test drains its answered requests in `afterEach`.
- The route comment says its reset drives the after-answer local error under test.

## CMAP, round 3

Codex REQUEST_CHANGES, right again: the stub claude's `invocations()` parsed every line of a log
its running process appends to, and `claude-cli-lane.test.ts` polls it while that process lives.
It uses the shared reader now, and the regression test has its half-line case. With the old reader
that case fails with the CI error (`Unterminated string … position 2697`).

So this wouldn't take a fourth round, I swept every line-by-line JSON reader under the test trees.
The rest read fixtures (conpty captures, claude stream fixtures, allowlist queues), a finished
process's stdout (test-isolation, consult-readonly-review), or a log after its writer has exited
(codex-isolation after `await runCodexConsultation`, spec-2178-command-words, ide-extensions).

The shared reader moved to `src/__tests__/helpers/`: the stub claude lives there, and the other
helpers can reach it as easily. Typecheck clean; 16 unit files that use the reader or the stub
claude, 464 tests, pass.

(A slip, fixed before pushing: `git add` aborted on the moved file's old path, so the first commit
held only the move. I added the remaining files to that unpushed commit.)
