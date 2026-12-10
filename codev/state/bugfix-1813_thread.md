# bugfix-1813 thread

## 2026-12-10 — investigate

Brief from main (14:39Z): make the product's POSIX session-tree teardown reach what the
process group misses; build on PR #2175 (test teardown helper), PR #2181 (killSession reports
whether it ended) and PR #2187 (waitForTreeExit probes snapshot members, with a start-time
identity check; still open when I started, merge main when it lands).

Reproduced with real processes, in this worktree (scratch scripts outside the repo):

1. A fake shellper (detached node, holds a node-pty master) whose PTY child starts a
   grandchild in a session of its own. `kill(-shellperPid, SIGTERM)` (today's
   `killSessionTree` on POSIX): the grandchild survives, ppid 1, cwd in the worktree.
2. The same fake shellper, with the node-pty `spawn-helper` SIGSTOPped right after spawn
   (before it opens its terminal). Group SIGTERM, then the helper continues: it sits in
   `open()` of the slave for ever, ppid 1, no tty, argv still `spawn-helper …`, cwd the
   inherited one. Exactly the shape in the issue. A plain SIGTERM ended it.

Root cause:

- `killPosixGroup` (`lib/platform/posix/processes.ts`) signals only `-rootPid`. node-pty
  starts the PTY child in a session of its own (`POSIX_SPAWN_SETSID` on macOS, `forkpty` on
  Linux), so it and anything that starts its own group or session are never signalled. They
  die only if the PTY hangup reaches them.
- Tower's POSIX `killSession` (`terminal/session-manager.ts`) does not even use the tree
  kill: it SIGTERMs the shellper pid and relies on the shellper's handler, which SIGTERMs the
  PTY child pid alone. So cleanup's normal stop (`stopTerminal` → Tower → `killSession`)
  reaches neither the PTY child's other groups nor a stuck helper, and by the time cleanup's
  own pass runs the shellper is gone and the descendants are reparented to launchd.

Plan (fits BUGFIX, roughly 150 product lines plus tests):

- POSIX `killTree`: read the table (pid, ppid, pgid) BEFORE any signal; take the root's
  descendants by ppid; read each one's start time and keep only those that started no later
  than the table read (a pid reused since is never signalled); signal the root's group, each
  group a kept descendant leads, and each kept descendant in neither; SIGCONT the same
  targets after a catchable signal so a stopped process acts on it; return the kept
  descendants as snapshot members (so #2187's `waitForTreeExit` confirms them); the
  escalation SIGKILL re-checks each member's start time. A table that cannot be read still
  signals the group, then rejects.
- The census makes the POSIX signal asynchronous: porch's signal relay must now wait for the
  teardown before re-raising (it did on Windows already).
- Tower's POSIX `killSession`: the tree kill and a confirmed wait, as on Windows.

## 2026-12-10 — fix

Done as planned. Decisions worth knowing:

- Each process gets the signal once: the root's group, each group a kept descendant leads, and
  each kept descendant whose group is neither. No double SIGTERM to a process already in a
  signalled group.
- SIGCONT follows any catchable signal, to the same targets: a stopped process (the brief's
  "helper stopped before it opens its terminal") otherwise keeps SIGTERM pending for ever.
- Identity: "started no later than the table read", one start-time read per descendant, from
  the same source `waitForTreeExit` (#2187) compares against. Start times are whole seconds on
  macOS, so a reuse inside the same second is the residual; it needs a pid wrap-around.
- A table that cannot be read: the root's group is still signalled (today's behaviour), then
  the call rejects, as the Windows census failure does.
- Callers that relied on the old same-tick signal: porch's signal relay re-raised at once;
  it now waits for the teardown on POSIX too (it already did on Windows). Every other caller
  awaits or fires and forgets with Tower still running.
- `killSession` on POSIX used to SIGTERM the shellper pid alone; it now tree-kills
  (escalateAfterMs 5000, wait 7s), still resolving whether the shellper ended (#2181's
  contract), and logs a tree that outlived the wait.
- Every regression test was run against the old code: tests 1–3 time out with the tree still
  running; the reused-pid test (run with only the identity check removed) finds the
  unrelated process killed; the real-shellper killSession test finds the descendant alive.
- No strays from this folder after each terminal/session test run (checked by comm + cwd).

PR #2187 (waitForTreeExit probes members) was still open when the fix was written: merge main
once it lands; my snapshot members are what its wait probes.

## 2026-12-10 — merged main (#2187), cleanup's leftover check

- #2187 landed (6c07cc6e5); merged. Two comment-only conflicts (cleanup.ts doc of
  killShellperProcesses and its loop comment, process-tree.ts TreeSnapshot doc), resolved to
  this fix's wording, keeping #2187's note that a caller may add snapshot members. My snapshot
  members are what its `waitForTreeExit` now probes, so the stop is confirmed, not assumed.
- Architect asked for the user-visible proof: cleanup's re-check (`readWorktreeUsers`) finds
  nothing after a normal stop. New real-shellper test, both stops (cleanup's own
  `stopShellperTrees` + wait, and Tower's `killSession`). Against the old teardown both report
  `process … sleep 600` running from the worktree; with the fix, nothing.
- Surprise while writing it: cleanup's own shellper search (`ps -ww -eo pid,args` via
  `execFile`, default 1 MB buffer) fails on this machine (1.3 MB of argv), and the catch read
  the failure as "no shellpers". So cleanup's own stop never ran here; only Tower's did. Fixed
  in place: the census's 16 MB limit, and a warning when the read fails. Unit test with a
  table past 1 MB fails without it.

## 2026-12-10 — PR #2194, CMAP, Windows

- CMAP iter 1: codex COMMENT (no code issues; wanted Windows green), claude APPROVE with
  non-blocking points. Fixed: stale reap docs, readAt doc, group-signal wording, the old
  killSession test that registered the worker's own pid (now a stand-in sleep), a retry for
  the spawn-helper SIGSTOP race. Named in the PR, not changed: shellper's own SIGNAL path
  (pid only; every production stop pairs it with the tree teardown), per-descendant lstart
  forks, killSession now waits for the tree.
- Windows run on cecf0da15 failed 3 unit tests: POSIX-forced tests on a host with no `ps`.
  Real gap behind two of them: an unreadable table still signals the group, but the plain
  rejection made the orphan sweep not count it and cleanup not wait on it (my cleanup comment
  claimed the opposite). Now a typed TreeTableUnreadableError carrying `signaled` + root-only
  snapshot; both callers read it. Reproduced locally with a `ps` that always fails: the two
  sweep tests fail without the fix, pass with it.
- GitHub Actions API returned 503 on the next dispatch; retrying in the background.

## 2026-12-10 — architect's integration review (c2a2620c7)

- (1) The reused-pid guard was weaker than its comments: start times read up to a second
  early (macOS lstart whole seconds; Linux boot time whole seconds + ticks, so a second, not
  just a jiffy), so `started <= readAt` let a same-second reuse through, and the escalation's
  equality check shared it. Now: signalled by pid only when started + START_TIME_PRECISION_MS
  (1010 ms) <= readAt AND a second table read after the start times still ties the pid to the
  tree. The group tie counts only a member of a recorded group it does not lead: a group id is
  not reused while it has members, but a reused pid may lead a new group of that id. Young
  descendants are recorded (the caller's wait reports survivors) but reached only through
  signalled groups. Escalation: proven members only. Did NOT add a wait-and-re-record for
  young trees; the architect ruled toward leaving a young process.
- (2) porch's check timeout escalated with a fresh read that cannot find a reparented
  own-session descendant. Now escalateAfterMs from the SIGTERM teardown's record, cancellable
  (new cancelEscalation AbortSignal option). Windows keeps its fresh second pass.
- Small: macOS start times in one `ps -p a,b,c -o pid=,lstart=`; getProcessStartTime reads
  through it. A pid above pid_max makes ps print nothing at all (not reachable from a real
  table).
- Real teardown tests now age trees past the precision first, as real sessions are.
- Flaky under load: session-manager "applies crashLoopFallback after repeated fast failures"
  timed out at 30 s once at load ~27; passes alone in 1.4 s. It never stops a session; it
  needs three FAST crashes, which load slows.

## 2026-12-10 — CMAP round 2 (on 1877e3bf4)

- codex REQUEST_CHANGES: under the architect-literal rule a young descendant is never
  signalled by pid, so a session stopped within a second of starting keeps its PTY child.
  Codex's fix, adopted: a pid the SECOND read (just before the signal) shows under the root is
  a current descendant whatever process holds it, so it is signalled at any age. The start-time
  proof now decides only (a) a reparented member tied by group membership and (b) the later
  SIGKILL by pid. This departs from the integration review's literal "not signalled directly";
  told the architect why. The real teardown tests now stop trees immediately (fail under the
  literal rule).
- claude APPROVE + hardening, fixed: killSession refuses its own pid; escalation SIGKILLs the
  root only through the target the first signal reached; a reparented self-leader is recorded
  (unsignalled) for the wait; stale test header. Kept: group tie from all first-read leaders
  (that is what catches leader-exited, members-reparented leftovers; start time guards each).

## 2026-12-10 — CMAP round 3 (on 1fe9075b2)

- codex REQUEST_CHANGES: an own-session descendant reparented BETWEEN the two reads (its
  intermediate parent exited) shows as ppid 1 / pgid = itself, was recorded but never signalled.
  Fixed: outside the tree, leading its own group, it is signalled on the start-time proof like a
  reparented group member (two-table unit test). Also: Windows run on the final head (doing).
- claude COMMENT, fixed: Tower's gracefulShutdown fired PtySession.kill() and process.exit()ed
  in the same tick, so in-process PTY sessions got NO signal now that the teardown reads the
  table first. kill()/TerminalManager.shutdown()/shutdownTerminals() now return promises and
  gracefulShutdown awaits. killSession's SIGKILL escalation is called off once the wait sees the
  tree gone (old code SIGKILLed only survivors; real-shellper test waits 5.5 s for it). The
  root's escalation re-checks its start time (unconditional -root SIGKILL is pre-existing on
  main; this only narrows it). Stale killSession doc.
- Noted only: 2 table reads per teardown; one bad ps row → group-only teardown (strict by design).

## 2026-12-10 — CMAP round 4 (on 1d6b82c58)

- codex REQUEST_CHANGES (claude found the same): members were validated against the second
  read but stored with the FIRST read's pgid, so a descendant that setpgrp/setsid'd between the
  reads looked covered by the root's group and got nothing. Now the second read's pgid is stored.
- claude COMMENT: darwin start-time ps had no timeout/maxBuffer, now on Tower's awaited
  shutdown path: bounded like the table read. Noted, not changed: non-darwin/linux POSIX stays
  group-only (no start times); POSIX reaps pass rootStartTime that only Windows honours (POSIX
  census has no start time), so a pid reused between census and reap now has its descendants
  signalled too. Follow-up, needs census start times.

## 2026-12-10 — architect accepted the departure

- 17:22Z the architect accepted, in words, signalling at any age a pid the second read shows
  under the root. Filed #2198 (POSIX census start times / rootStartTime on POSIX, area/tower);
  added crashLoopFallback (30 s timeout at load ~27, 1.4 s alone) to #2076. Head held at
  015c2ed93 for the architect's review; this note commits with the merge-time state.

## 2026-12-10 — second integration review (on 015c2ed93)

- (1) a descendant the second read shows UNDER the root but whose start time could not be read
  was dropped: against the agreed rule, and a transient ps//proc failure left the PTY child.
  Now recorded with creationTime null, signalled, never identified (no SIGKILL by pid); the
  wait follows it by liveness. Null and not under → still unrecorded.
- (2) TerminalManager.killSession dropped session.kill()'s promise: DELETE could answer before
  any signal, and a shutdown after a stop could not await the removed session. killSession is
  now async (session leaves the map at once, resolves after the signal); pending teardowns are
  tracked and shutdown awaits all of them; DELETE answers after; endTerminal and the Machine
  Manager stop/rollback await it. Bounded by the 5 s reads.
- Root start-time note added to #2198 as asked, not in this PR.
