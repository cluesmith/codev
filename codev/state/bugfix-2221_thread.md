# bugfix-2221: reconcile signals a recorded process id without checking what it is

## 2026-12-11 Investigate

- First act, on the architect's order: `tower-terminals.test.ts` now replaces `process.kill` for
  the whole file, so no run sends a real signal. Nothing was run before that commit.
- Root cause as the issue says: three sites in `servers/tower-terminals.ts` read a process id from
  `terminal_sessions` and SIGTERM it on `processExists` alone: the two Phase 1 skip paths
  (workspace gone, temporary workspace) and the Phase 2 stale-row branch.
- Found beside it: a row a skip path handled (and deleted) is judged again by Phase 2, because
  the sweep walks the list read at the start. It is counted twice, and a shellper still dying is
  reported as "leaving row untouched" though its row is gone. Phase 2 must pass over those rows.
- The other signals in `servers/` and `terminal/`: none sends to an id straight from the database.
  `SessionManager` kills only sessions it created or reconnected to (start time checked, or the
  authenticated WELCOME on Windows); the husk and orphan sweeps, the architect reap and the
  sign-in restart take ids from a live process table; `ide-server.ts` signals whoever listens on
  a recorded port (a port, from a file, not a database id).
- Plan: one function, `signalRecordedProcess`. A shellper: the census says the pid runs a shellper
  (`shellperConfigOf`, #2201) for the row's own socket, and its start time matches where recorded.
  A plain pid: its start time matches when the row was written. Guard in the unit setup replacing
  `process.kill`: refuses and fails the test for any id outside the test's own process tree.

## 2026-12-11 Fix

- `servers/recorded-process.ts`: `signalRecordedProcess(row, pid)` is the one place the reconcile
  signals from. Verdicts: signaled, gone, reused (proven another process: the row goes, nothing is
  sent), unconfirmed (nothing is sent, the row stays, WARN with the reason).
- A shellper is identified by #2201's check (`shellperConfigOf`) on the session's own socket, plus
  the recorded start time, within the tolerance the reconnect already uses. The socket rather than
  the socket directory, so another session's shellper is refused too.
- A plain pid has no recorded start time. The row is written as its process starts, so its
  `created_at` stands in for one. The recorded launch command is not used: it is often a wrapper
  that has become another program, and (id, start time) already names one process.
- The guard is its own setup file (`vitest-signal-guard.ts`), in the unit config only. The e2e
  suites stop Towers and shellpers some of which are already reparented; refusing such a signal
  would leave one running. A refused signal throws EPERM at the call and fails the test after it,
  since the code under test swallows the error. It remembers descendants it has seen, so a
  grandchild whose parent died first is still the test's.
- Full unit suite before merging main: 657 files, 15384 tests passed, and no test tripped the
  guard. No stray process left.
- Merged main at 34fdb6da4 (agent profiles); no conflict.

## 2026-12-11 PR #2222, first review

- codex REQUEST_CHANGES: the guard kept the ids of the test's processes for good, so an id another
  process had since taken would still count as the test's. Right, and worst on Windows, where a
  known id was never read again. Fixed: the guard reads the process table for every signal and
  keeps each process's start time with its id; an id with another start time is dropped. The same
  time refuses a process "descended" from a parent whose id was reused (Windows keeps naming a dead
  parent).
- claude APPROVE, with notes. Taken: the recorded-process tests take start times from the process
  table, not the clock (a slow spawn would have failed them on Windows); a shellper row's start
  time is read once, by the lookup that also works on Windows; vitest is resolved, not found by
  path; the testing guide says the test process itself is foreign. Not taken: one process table
  shared by all rows of a reconcile. It would be older by the time of the later signals, and only
  rows with a live recorded id read it.
- Changed with the single read: a process on the session's own socket whose start time differs is
  now "unconfirmed" (the evidence conflicts), no longer "reused".

## 2026-12-11 First Windows run: four files failed, all ours

- `tracked-pids.ts` (Windows tests' cleanup) kills orphans whose parent exited before the guard
  ever read the process table, so the guard refused it in three suites. It proves each pid itself
  by creation time, so its kill now goes past the guard (`signalIdentified`); the proof also got a
  lower bound, the start of the test file, so it can no longer reach a process older than that.
- Three of the new tests read the ending signal off the child. Windows does not report one; they
  now only wait for the child to end.
- Second run (cancelled once these were fixed): the ARM probe's own process census timed out at
  60 s. It runs none of this code and passed in the first run.
- The local full run then failed `session-manager.test.ts` "ends the shellper when asked by its
  shellper session id", ours too: a teardown sends SIGTERM then SIGCONT, and reading the process
  table (about 40 ms, blocking) before the second one let the shellper die unreaped, so the test
  still saw it. On POSIX one read now serves the test's own ids for half a second.

## 2026-12-11 The guard caught a real one

- In a full local run the guard failed `bugfix-1901-tower-start-unresponsive.test.ts`, which runs
  the real `towerStop` against a stand-in on a port of its own. It was about to SIGTERM, then
  SIGKILL, an unrelated application's process: `getProcessesOnPort` ran
  `lsof -ti :PORT -sTCP:LISTEN`, and that state filter leaves UDP sockets in, so any process with
  a UDP socket on the port was "listening". A browser's UDP sockets use the same range of ports as
  the test's. Intermittent, so it passed in the earlier runs.
- It is a product bug too: `afx tower stop` signals what that lookup returns. Fixed here, one
  word (`tcp:PORT`), with a test on real sockets that fails without it.
- Final state at c5fb2c51b: local unit suite 677 files, 15781 tests passed, nothing left running.
  Windows unit tests passed (run 48794514144, two commits earlier; what changed since is POSIX
  only). In CI, `spec-2136-setting.e2e.test.ts` failed once with the port clash of #2219; run again.

## 2026-12-11 Architect's integration review: two points

1. A plain terminal's process was matched on its row's `created_at`. Measured: 40 terminals, row
   written at most 6 ms after the start (median 1 ms). But the insert waits for the database's
   write lock, up to `busy_timeout` (5 s), and `created_at` is set after the wait: with the lock
   held 4 s it was 4 s late, outside the 2 s tolerance. So the start is now recorded:
   `PtySession.spawn` takes the time, `saveTerminalSession` writes it to `shellper_start_time`,
   null on these rows until now and read elsewhere only beside `shellper_pid`. No database step.
   `created_at` is no longer consulted; a row from before this has no start and is "unconfirmed".
   What that leaves is bounded: a normal Tower stop already ends these processes (SIGTERM, then
   SIGKILL), so one is left only by a crash, and only if it survives the hangup; its row is
   deleted unsignalled when the workspace's terminals are next listed, as on main.
2. The guard reads the process table for every signal; the half-second window is gone. The cost was
   one test: `session-manager.test.ts` (#2176) looked for its killed child the instant after the
   kill, before Node reaps it. It now waits for that. (Reading less for SIGCONT alone did not fix
   it: the teardown's second SIGTERM, to the terminal's own process, does the same.)

## 2026-12-11 Architect's second integration review

- The Windows boot merge of two spellings of one workspace (`canonicalize-workspace-paths.ts`)
  judged a terminal with no shellper alive if anything had its id. It now passes the recorded
  start, as it did for a shellper, so a reused id no longer lets a dead duplicate win.
- Kept, by the architect's ruling: a shellper row with no recorded start is matched on program and
  socket alone (the rule of #2204). The socket is named by the session's own random id.

## 2026-12-11 Approved

- Head 2e6654aef green in CI and on Windows (run 48808574292). The owner approved PR #2222
  (decision main-234, relayed by the architect), with the architect's two rulings standing: a
  process that takes an id within two seconds of the recorded start is accepted as remote, and an
  old shellper row with no start is matched on program and socket.
- Merged main at 5d18dbce8 (the pane size holder, and test Towers that never share a port): no
  conflict, and nothing in it changes what this does on Windows, so no new Windows run.
- Left for issue #2224: stopping the IDE server signals whatever listens on its recorded port,
  and the runnable-worktrees skill's `lsof -ti :<port> | xargs kill`.
