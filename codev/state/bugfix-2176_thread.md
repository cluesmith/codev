# bugfix-2176 thread

Issue #2176: `afx workspace remove-architect` leaves the architect's session process running, and
its restart loop relaunches a program nobody can reach.

## Investigate (2026-12-09)

**Reproduced** on a scratch Tower (own `CODEV_AGENT_FARM_DIR`, own `SHELLPER_SOCKET_DIR`, own port,
invented architect names, a stand-in architect that logs each launch and then sleeps):

| Case | Result |
|---|---|
| A: add `zeta` → remove (no Tower restart between) | correct: shellper and child exit |
| B: add `kappa` → Tower restart → remove | **bug**: `success: true`, child SIGTERMed, Tower's restart loop logs `auto-restart #1/50 in 2000ms`, a new child is launched 2 s after the removal; the shellper then survives the next Tower restart unregistered |
| C: Tower restart → `workspace stop` (deactivate) | **same bug for `main`**: reports `stopped: [pid]`, shellper lives on with a relaunched child |

The relaunch is **immediate** (the restart delay, 2 s), not something a later Tower restart
causes. Later restarts only make it permanent: no row, so nothing re-adopts it, and the husk
sweep skips it because it has a live child.

**Root cause: a key mismatch after a Tower restart.**

- A session Tower creates is held by `SessionManager` under its shellper session id, the same id
  the `PtySession` carries, so the kill finds it (case A).
- A session re-adopted after a restart (`reconcileTerminalSessions`, and the on-the-fly
  reconnect) is held under its **terminal id** (`reconnectSession(dbSession.id, …)`), while the
  `PtySession` is still given the shellper session id (`rowShellperSessionId`).
- `killTerminalWithShellper` asks `SessionManager.killSession(ptySession.shellperSessionId)`. The
  lookup misses and the method returns silently: no SIGTERM to the shellper, and the session stays
  in the map with its auto-restart armed.
- It then calls `PtySession.kill()`, which for a shellper-backed session only sends SIGNAL 15 to
  the **child**. The child's exit reaches `setupAutoRestart`, which still finds the session in the
  map and relaunches it.
- Tower then drops the terminal and its rows, so the relaunched child lives in a shellper only the
  running Tower's memory knows about, and after a restart nothing does.

The "different harness" in the real case follows from this: a re-adopted architect's restart
options are built from the workspace's *current* default command (`shell.architect` /
`TOWER_ARCHITECT_CMD`), so the relaunch runs whatever the default is now. Not a separate bug.

**Sibling paths** (all go through `killTerminalWithShellper`):
- `afx workspace stop` → `stopInstance`: affected (case C).
- Dashboard remove control and mobile tab close → `removeArchitect`: affected.
- `afx cleanup` → `DELETE /api/terminals/:id`: the Tower kill misses the same way, but cleanup
  then kills the worktree's shellpers directly, which is why builders did not show this.

**Scope:** fits BUGFIX. The fix is in `SessionManager.killSession` (resolve either id) plus a loud
failure in `removeArchitect` when the session cannot be ended.

**Retrying an already leaked removal** (checked on the unfixed build): after a Tower restart,
`remove-architect <name>` for a leaked sibling reaps it through the existing identity-matched
branch (#1224), and a leaked `main` went away when the workspace was activated again. That is the
cleanup path for the two processes left behind in the real case.

**Husk-sweep question:** recommend *not* counting an unregistered shellper with a live child. The
sweep cannot prove it is abandoned, and a live child is the one sign it may be someone's running
work. Destroy only what is proven dead (the #1629 lesson). After this fix, removal no longer
creates these processes.

## Fix (2026-12-09)

- `SessionManager.killSession(id)` resolves `id` as the map key **or** a session's shellper
  session id, and resolves to whether the shellper ended. `holdsSession(id)` is new.
- `endTerminal()` is `killTerminalWithShellper` plus `{ found, shellperEnded }`. The old function
  delegates to it with its contract unchanged, so remove, stop, terminal delete and tab close all
  get the lookup fix.
- `removeArchitect` refuses before any teardown when the session manager does not hold a
  shellper-backed architect's session. When the end can't be confirmed, it keeps the persisted
  rows and says so; a retry then goes to the stale-state branch, which reaps by identity.
- Adjacent: the retry hints said `remove-architect --name X`, but the command takes a positional
  name. Corrected.

Verified that each new test fails without the fix: the e2e (real Tower, restarted between add and
remove) failed both cases on the unfixed build and passes with the fix. The session-manager unit
tests fail on behavior against HEAD's file (shellper still alive) and pass with the fix.

## PR (2026-12-09)

PR #2181. CMAP: codex APPROVE (no issues); claude APPROVE with non-blocking comments. I did
three of them: a lookup test that runs in CI (the real-shellper tests skip under `CI`; the e2e
does run in the Tower Integration job), a refusal message that says when a retry works (10 s
restart wait / 15 s connection-loss grace, both checked in code), and removal of the empty e2e
workspace base. I declined falling through to the identity reap (removal must not report success
while a process may live) and loud failure for `workspace stop` (out of scope; its session is
ended by the lookup fix). Merged origin/main (e2558407d, the coordinator PR) on the architect's
instruction; no overlap. The first Windows dispatch's targeted job found no files: a vitest filter
is a substring, not a regex, so `a|b` matches nothing. Re-dispatched with `session-manager`.

## Issue #2100, second form (2026-12-09)

The architect asked whether this fix covers cleanup of a builder whose shellper predates the
running Tower. It does: `afx cleanup` → `DELETE /api/terminals/:id` → `killTerminalWithShellper`,
the same lookup. "Older build" really means "before the last Tower restart"; reconciliation
holds a builder's session under its terminal id too. Builders have no auto-restart, so the leak
there is a childless shellper rather than a relaunch. Added an e2e case (builder terminal created
as `afx spawn` does, re-adopted across the restart, stopped by DELETE). It fails on main's
session-manager.ts (shellper still alive at 10 s) and passes with the fix. Note: the without-fix
build exits 2 on type errors, but tsc still emits, so dist did carry the old session-manager.
Status entries list a builder by role id, not terminal id.

## Architect review: stop and terminal DELETE (2026-12-10)

The architect wanted `afx workspace stop` (stopInstance) and `DELETE /api/terminals/:id` to stop
discarding `shellperEnded`. Both now log an ERROR naming terminal and pid and carry it in the
response; `afx workspace stop` prints it and exits 1, `afx cleanup` names it (SDK `stopTerminal`).
Tab close and stop-all log too (responses unchanged: dashboard work).

The state rule was the real question. I first leaned toward keeping the terminal row (the
#1686/#1877 "a live pid's row is kept for a later pass" rule), but:
(1) all six terminal exit handlers delete the row on exit anyway;
(2) a kept row with a live shellper is re-adopted by the next status read, and `launchInstance`
does not read rows, so `workspace start` after a failed stop could run a second main beside it.
So I dropped the row, as before. What a retry reaps by is the identity that survives the stop:
the architect registration (kept by an intentional stop), which `workspace start` uses to reap our
own shellper still holding that architect's stored session (#1224, main and siblings alike).

Also found: an unheld session whose process is already dead was reported as "not ended", and
remove-architect refused it. `endTerminal` now checks liveness. `killTerminalWithShellper` had no
callers left; removed, mocks updated.

## CMAP after the architect-review round (2026-12-10)

Round 2: codex REQUEST_CHANGES, and it was right. The retry that remove-architect's "unconfirmed"
message points to lands in the stale branch, which deleted the registration before reaping,
swallowed the reap error and never checked for survivors. So the retry could report a removal
while the process lived. The branch now reaps first, checks survivors, and keeps the
registration with a failure naming the pid. Claude APPROVE with hygiene notes: I fixed two
mocks my earlier grep missed (a `| head` cut them off), added a pid <= 0 guard, made the tests
take a fresh exited pid, and renamed cleanup's local helper.
Round 3: codex APPROVE, claude APPROVE. I took its arch.md reference, the restored WARN line
and the private endTerminal. I kept the 400 for refusals, because the web client already turns
a 400 into `{ success: false, error }`.
Full suite at 9335f6463: 597 files / 14164 tests pass; SDK 581 pass.
