# bugfix-2109 thread

Issue #2109: `afx tower stop` leaves the Site Manager running; the next start makes a second.

## 2026-12-08 — investigate

**The cause differs from the issue's framing.** Tower's start already adopts a running Site
Manager (Spec 2041): the startup reconcile hands its machine-scope row to
`adoptSiteManagerSessions`, which reconnects the live shellper. This Mac's `tower.log` shows it
working on every restart since 4 Dec ("Reconnected the Site Manager → …"). Leaving the shellper
running at `afx tower stop` is deliberate, as for every agent. What broke is the identity check
in front of the reconnect, and only on Linux, where the report came from.

Failure path on Linux (`packages/codev/src/lib/platform/posix/processes.ts`, `getProcessStartTime`):
- The Linux branch read field 22 of `/proc/<pid>/stat` and then threw it away, returning the
  ctime of the `/proc/<pid>` directory instead ("simpler approach").
- That ctime is when the procfs inode was made: the first lookup after the process started, or
  the first lookup after the kernel reclaimed the inode (memory pressure, `drop_caches`). On a
  process a day old it can be hours off its start (kernel thread "proc: fix create timestamp of
  files in proc", July 2022; the proc docs now say to use stat's start_time).
- `admitReconnect` (posix shellper transport) compares that against the row's start time with a
  2 s tolerance: mismatch, so `reconnectSession` returns null.
- `adoptSessions` then asks `rowIsProvablyDead`, whose `isShellperPidReused` uses the same
  reading: "reused", so it deletes the row ("its shellper is gone") without signaling the pid.
- `startSiteManager` finds no row and spawns. The #1224 holder check sees the old Site Manager's
  claude child carrying `--resume <id>`; a child is not "our own shellper", so it counts as
  foreign and a fresh conversation is minted. The old one keeps running: two Site Managers.

Architects and builders go through the same check, so they are exposed too; the Site Manager is
where a duplicate shows because Tower starts one itself whenever none was adopted.

Not reproducible on this Mac (macOS reads `ps -o lstart`, which is right). No Linux box used: the
colima VMs here belong to other projects and booting one is machine load. The regression test
uses a fake `/proc` directory, as the existing `readProcCwds` tests do.

Fix: compute the Linux start time as procps's `ps -o lstart` does, `btime` from `/proc/stat` plus
`starttime / USER_HZ`, never from an inode timestamp. Small, inside BUGFIX.

Seen, not changed: the #1224 holder classifier counts our own shellper's live claude child as a
foreign holder. Changing that changes when Tower kills a healthy agent, on the architect path
too, so it is for the architect to decide.

## 2026-12-08 — fix

- `readProcStartTime(pid, procRoot)` in `lib/platform/posix/processes.ts`: `btime` + field 22 at
  USER_HZ 100, as `ps -o lstart` computes it; null on any unreadable or unparseable input. The
  Linux branch of `getProcessStartTime` uses it. `/proc` paths built with '/', so the stubbed
  `startTime` test (not the fake-/proc block, which skips win32) also holds on a Windows runner.
- The old unit test asserted the ctime reading; replaced. Proven against the branch-base file:
  the stubbed day-old-shellper case returned the ctime a day late (`expected 1796572923450 to be
  1796486523450`); passes with the fix.
- Accuracy is now macOS's: up to 1 s early (btime is whole seconds), plus the shellper's own node
  start before it records `Date.now()`, inside the 2 s tolerance as on macOS. A wall-clock step
  past 2 s after a shellper starts would still shift `btime`; not addressed (rare, and not the
  report).
- Linux CI (ubuntu) runs the unit tests, not `*.e2e.test.ts`, so no Tower restart test runs
  there. Added a Linux-only unit test on the real `/proc`: the test process's own start time,
  read the new way, is within the 2 s reconnect tolerance of `Date.now() - process.uptime()`.
  It is skipped on this Mac, so CI is its first run.

## 2026-12-08 — PR #2110, CMAP

- codex APPROVE, claude APPROVE (HIGH both). Taken: a fractional-starttime case; thread wording.
- Not taken: `/proc/uptime` for sub-second boot time. LXC with lxcfs virtualizes `/proc/uptime`
  to the container's uptime while `starttime` stays host-boot-relative; `btime` is what procps
  uses, so the reading matches `ps`. Memoising `btime`: not needed at current volumes.
- claude's "unreadable /proc keeps the row but refuses the reconnect": no duplicate follows;
  `startOnce` sees the remaining row and reports `failed` ("alive but Tower could not reconnect;
  it is not started twice"). Pre-existing, unchanged.

## 2026-12-08 — the suspend question

The architect asked whether a suspend moves `btime` (REALTIME - BOOTTIME) and so shifts every
computed start. A suspend the kernel takes itself does not: resume injects the slept time into
both clocks. A freeze the guest never sees, followed by a wall-clock step, would. Measured on the
machine where it was seen (asleep about 37 h in four suspends): `btime` unchanged; ps-style starts
matched logged starts within 0.3 s. Fix stands as is. The clocks paragraph is in the PR body under
Testing. Waiting at the pr gate for the owner (main-154).

## merged

The owner ruled main-154 "approve" (approve and merge), relayed 04:12 UTC. Porch approve pushed 5d50aca; porch next then pushed its own "protocol complete" commit 8d6942d, so that was the head merged. Its checks were push-kind pass and test jobs skipped as porch-state-only; the full suite was green on db7d729, and the code is identical. Merged with --merge --admin --match-head-commit 8d6942d: merge commit ca4e1dab9 at 04:14:34 UTC. Issue #2109 closed.

porch done --merged refused at first: I never ran porch done --pr when the PR opened. I recorded --pr 2110, then --merged 2110. Those two porch commits, and this note, sit on the builder branch after the merge, not on main.
