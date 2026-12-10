# bugfix-2069 thread

Issue #2069: peer-pipeline.test.ts "a backlog of held mail" fails on Windows inside the full unit suite, never alone.

## 2026-12-09 investigate

- Architect brief (main): measure on GitHub's Windows runners only (throwaway probe branches + one throwaway
  workflow, deleted after); no local suites (machine load rule); name the cause by measurement first; done =
  full Windows unit job green 10 in a row on the branch, cause in two lines in the PR, then the pr gate.
- Past failed logs (runs 48195902646, 48197242978, 48199917057, 48202794927, 48222402717): no tunnel
  "pong timeout" or "connect attempt timed out" warnings, so the tunnel heartbeat is not what drops calls.
  Shapes seen: R-limit case 0/30 and 20/30 after the 5 s advance; C-limit case not all 50 after the minute.
- Reading the path: the test's clock is a ManualClock shared by S, C and R, but three waits are wall-clock:
  the stand-in cloud's 15 s relay timeout (`sendDownTunnel`, answers `504 no-answer`), R's 5 s body read
  (`readCappedBody`, answers `not-verified`), and the receiver's 5 s delivery wait (answer still counts as
  accepted at S). Any held answer mid-drain makes `outbox.settled()` return with nothing in flight, and the
  test counts a partial drain.
- Probe A: branch probe/2069-a, run 48468614772, 8 jobs, the test prints a wall-clock trace, event-loop
  stalls and each relay answer when a case fails.
  - Result: peer-pipeline failed in 1 of 8 (the other 7 red only from the bugfix-2160 workflow lint reading
    the probe's own workflow file). The failing case, R's limit, got 1 of 30: the head's retry was delivered,
    then the second row's relay call came back in 4 ms as `cloud-unreachable`, and C never saw that call.
    So not a wall-clock deadline: the fetch failed before reaching C. Just before, the event loop had not
    turned for 5.6 s (the 50-send backlog runs as one stretch of synchronous SQLite and microtasks; the
    pipeline's start had stalled 8.4 s). C's http server keeps idle connections 5 s by wall clock.
    Suspect: S's pooled keep-alive socket closed by C's idle timer, racing S's reuse of it after the stall.
- Probe B: branch probe/2069-b, run 48472298128: adds undici's diagnostics channels (socket per request,
  request errors), the fetch error's cause, and C's server socket open/idle-timeout/close.
  - Result: 8 of 8 green, nothing caught. The rate varies by run (A 1/8, B 0/8, the issue's ~half).
- Probe C: branch probe/2069-c, run 48475329833: the file alone, a forced synchronous stall after the
  backlog (what a loaded runner does to that stretch), arms on Windows and Linux: 6 s stall as is,
  6 s stall with the stand-in's idle keep-alive timeout disabled, 3 s stall (control). Trace always printed.
  - Result, 2 runs per arm per OS: 6 s stall as is: the 4 cases that build a backlog fail, every run, on
    Windows and Linux. 3 s stall: all 15 pass. 6 s stall with C's idle timeout off: Windows 15/15 both runs;
    Linux fails only "a restart" with "Test timed out in 5000ms" (POSIX's default timeout, eaten by the
    forced 6 s stall itself: a probe artifact).
  - The trace (Windows, stock): S's retry is written on pooled socket :63028, idle 7.6 s; 1 ms later C's
    overdue 5 s idle timer fires on it and closes it; undici reports ECONNRESET; S records
    `cloud-unreachable` and holds with a 10 s back-off the manual clock never reaches: 0 of 30.
- Cause (time, not state; no specific neighbour, any load that keeps the loop from turning 5 s): the
  stand-in cloud C closes idle keep-alive connections on Node's wall-clock 5 s timer, in the same process
  as S's fetch, whose own idle timer is 4 s. A stall past both leaves both overdue, and C's can win while S
  has just written a call on the socket. Not a product stall: real timers retry the held row after 5 s.
- Fix direction: the stand-in keeps idle connections until its client closes them (keepAliveTimeout 0);
  only the client retires a pooled socket, so none is closed under a call.

## 2026-12-09 fix

- caaace327 Fix: `httpServer.keepAliveTimeout = 0` in the stand-in (stop() already closes every connection).
- 812c8e764 Test: stand-in-relay.test.ts "idle connections": a raw socket asks, sits idle past Node's default
  window (+1 s), asks again on the same connection, and must not have been closed. Also peer-pipeline
  prints S and R's log when a case fails (the issue's first ask: a short drain now names its hold reason).
- Probe D: branch probe/2069-d = 812c8e764 + the throwaway workflow, run 48476388493: the regression test
  with and without the fix line on Linux and Windows, and windows.yml's unit job x10.
- Local: nothing run (load 74 at the start; no node_modules in this worktree).
  - Result: regression test with the fix passes on Linux and Windows; with the line removed it fails on
    both (`closed` true after the idle wait). Unit job x10: 8 green; (7) "the hosted runner lost
    communication with the server" (infrastructure, step never finished); (10) the C per-pair backlog
    case timed out at 120 s with 46 of 50 delivered and no hold before the timeout (the last
    `cloud-unreachable` line is teardown closing the in-flight call). With the race gone, the next
    limit is plain slowness under load.
- The slowness is SQLite commits (the file's own header measured it). These test databases use the
  default rollback journal; production opens global.db as WAL + synchronous FULL. On Windows the rollback
  journal is a file created and deleted on every commit, plus more syncs. Change (uncommitted until
  measured): tempDb opens WAL + synchronous FULL, as production does.
- Probe E: branch probe/2069-e, run 48483219702: the file alone on Windows, rollback vs WAL x3 each,
  verbose per-test times; and windows.yml's unit job x10 with WAL.
  - Result: all 16 jobs green. Alone: rollback 39/39/76 s per file, WAL 13/15/18 s; a 50-message backlog
    case 7.4-19.4 s rollback, 1.9-4.0 s WAL. Full suite x10 with WAL: all green; the file 15-95 s; the
    50-message cases 2.7-26.7 s (limit 120 s). So production's own journal settings do not make 50
    sends take two minutes: per message (accepted at S, relayed, stored at R, both Towers in one
    process) about 40-80 ms alone and 55-530 ms inside the loaded suite.
  - 899340374 Fix: tempDb opens WAL + synchronous FULL, as db/index.ts opens global.db; the file's Windows
    timing comment now says so. TEST_TIMEOUT left as it was.
- Architect (main) ruled on porch's local check: run it once, when code is done, load <= 18 read first,
  `pnpm install --frozen-lockfile`, Node 26.3.1 first on PATH while PR 2165 is unmerged (issue 2161's
  uncaught errors under the PATH Node).
  - Ran it: load 4.9, Node 26.3.1 first on PATH; build 30 s, full codev suite 362 s, both green.

## 2026-12-09 pr

- PR #2173. CMAP: codex APPROVE (no issues); claude APPROVE with minor points, taken in efe93c2b0:
  the test databases now refuse to run unless WAL took (the slow path must not return silently;
  note production's db/index.ts only warns there, not throws as the review said); the stand-in's
  header names its departure from a real cloud (never closes an idle connection); IDLE_MS's comment
  says it tracks Node's default.
- Main moved (PR 2165 merged, 9027c79e2): merged into the branch at d13a59971, no conflicts (main's
  stand-in hunks are elsewhere). x10 runs on superseded heads cancelled (48487235685, 48487444429).
- Final x10 of windows.yml's unit job on efe93c2b0: probe/2069-h, run 48487673870.
- Main moved twice more (PR 2171 at 5d7b30c8d, PR 2168 at e2558407d); both merged in without conflicts.
  x10 of windows.yml's unit job: 10/10 on 909b9ea91 (run 48491174604) and 10/10 on 777a2642d
  (run 48496726652). In the first, a 50-message case took 2.4-49 s against 120 s.
- A local run of the two touched files after merging 2168 failed only because this worktree's
  codev-types dist predated 2168's new runtime constants (PEER_ROLE_NAME_PATTERN); rebuilt, 74/74.
- Second flaky test, folded in on the architect's ruling: spec-2041-machine-manager-session's test 1
  failed the PR's Tower Integration Tests on 777a2642d (expected the log to contain 'Machine Manager
  running'). That line is logged by machine-manager.ts's readiness watch, asynchronously after the
  session starts; the test read tower.log() at once. Now it waits with the harness's own
  tower.waitUntil (20 s bound; the error carries Tower's output). Nothing else in that file changed.
  Architect: no further x10 for it; ordinary checks green once plus one normal Windows run.
