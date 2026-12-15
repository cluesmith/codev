# bugfix-1697 thread

## 2026-12-15 — investigate

Root cause: `SessionManager.createSession` (`packages/codev/src/terminal/session-manager.ts`)
serializes the whole shellper config, `command`, `args`, `cwd`, `env` (the agent's full env map),
`cols`, `rows`, `socketPath` (+ Windows `socketDir`, `sessionId`, `deferPty`), into one JSON string
and passes it as argv[2] of `node shellper-main.js`. `shellper-main.ts` reads `process.argv[2]`.
So every variable in the agent's env is in every shellper's command line (`ps -ww`), and on Windows
the args + env can push the line past 32,767 chars (`ENAMETOOLONG`).

### Who reads a shellper's command line (production code), and the field each takes

Shape only (is it a shellper: `<node> <…/shellper-main.js> <JSON object>`, `shellperConfigOf`):
- `commands/doctor.ts` — shellper count
- `agent-farm/lib/worktree-users.ts` `isShellper` — session root for cleanup's verdict
- `agent-farm/commands/windows/tower-lifecycle.ts` `sessionJobNamesToCheck`
- `lib/platform/posix/processes.ts` `readPrograms` — Linux: reads `/proc/<pid>/exe` only for lines naming the script

`socketPath` (POSIX scope) / `socketDir` (Windows scope), via `isShellperInScope`, `isUnreadShellperInScope`, `shellpersOfTower`, `isShellperOnSocket`, `shellperSocketPath`:
- `terminal/session-manager.ts` orphan sweep (`findShellperProcesses`, both platforms)
- `agent-farm/servers/shellper-husk-sweep.ts`
- `agent-farm/servers/machine-status.ts` (status page shellper counts)
- `agent-farm/commands/tower.ts` (`afx tower stop` force path)
- `agent-farm/commands/windows/tower-lifecycle.ts` (Windows stop)
- `agent-farm/servers/workspace-removal.ts` (scope + unread)
- `agent-farm/servers/recorded-process.ts` (`isShellperOnSocket`: is the recorded pid still this session's shellper)

`sessionId` (Windows; job name): `shellperTeardownIdentities` (husk sweep, tower-instances zombie
reap, session-holder reap, Windows stop), `tower-lifecycle.ts` `sessionJobNamesToCheck`,
session-manager Windows sweep, `cleanup.ts` Windows kill.

`cwd` — NOT in the design's keep-list:
- `agent-farm/commands/cleanup.ts` `stopShellperTrees` (POSIX) and `killMatchingShellpers` (Windows): `afx cleanup` kills shellpers whose cwd is the worktree
- `agent-farm/lib/worktree-users.ts` `shellperCwd`: cleanup's verdict (Spec 1448), the builder's own recorded shellper
- `agent-farm/servers/workspace-removal.ts` `towerShellpersIn`: which shellpers are in the workspace
- `agent-farm/servers/architect-session-holder.ts` `isOwnArchitectShellper`, `isOwnMachineManagerShellper`

Env variables, read out of the `env` map — NOT in the keep-list:
- `CODEV_ARCHITECT_NAME`: `architect-session-holder.ts` `isOwnArchitectShellper` (reclaim #1224; `findOwnArchitectShellpers` → remove-architect zombie reap in `tower-instances.ts`), `isAgentShellper` (#2274 holder placement)
- `CODEV_MACHINE_MANAGER` / retired `CODEV_SITE_MANAGER`: `isOwnMachineManagerShellper`, `isAgentShellper`

`args` — the session needles `"--session-id","<id>"` / `"--resume","<id>"` in the JSON — NOT in the keep-list:
- `architect-session-holder.ts` `classifyArchitectSessionHolder` (reclaim a remnant shellper whose claude child is dead, #1224), `placeSessionHolders` (#2274)
- `agent-farm/servers/tower-utils.ts` `sessionHasLiveHolder` (restart-bake guard, POSIX `ps -ww`)

Script, not product: `packages/codev/scripts/bugfix-2314-restart-architect-harness.mts` finds its
shellpers by its bin dir / workspace text in argv.

Design point 1 says readers need only `socketPath`, `socketDir`, `sessionId`, `deferPty`. The code
contradicts it for `cwd`, three env variables and the session flag in `args`. Sent to the architect
before building; waiting for the call.

`spec-2296-role-size` (PR 2372) is not on main yet.

Architect's call (relayed): the recommendation is the design. The command line keeps the identity
fields plus `cwd`, the three identity variables when set (under `env`, where readers find them),
and the agent's session flag with its id (under `args`); one allowlist in one place, tested with a
marker variable and a marker argument. The shellper acts on stdin alone. Corrected design posted
on the issue.

Reproduced on the baseline build: a scratch SessionManager (own socket dir), `/bin/sh` with a
marker argument, env with a marker variable and a 40 KB variable. `ps -ww -p <pid> -o command=`
on the shellper: 41,255 chars, the marker value, the marker argument and the 40 KB value all in it.
Scratch shellper gone after.

Scope: one contract module (both ends), session-manager spawn, shellper-main stdin read, the five
tests that start a real shellper by hand, plus new tests. Fits BUGFIX.

## 2026-12-15 — fix

`terminal/shellper-launch.ts` holds both ends: `shellperCommandLineConfig` (the allowlist, one
place), `writeShellperLaunch` (Tower), `readShellperLaunch` / `parseShellperLaunch` (shellper;
5 s deadline, inside Tower's 10 s info wait). `session-manager.ts` spawns with stdin `pipe` and
writes the document; `shellper-main.ts` takes command/args/cwd/env/cols/rows from stdin only and
refuses to start without a valid document (none, not JSON, a wrong field, read error, deadline).
Readers unchanged. arch.md's Shellper Lifecycle step 1 says what goes where.

Tests: `bugfix-1697-shellper-launch.test.ts` (allowlist, every refusal path, readers on both shapes,
POSIX and Windows lines); `session-manager-spawn-config.test.ts` updated (argv vs stdin, marker
variable and marker argument, linux and win32); real spawn in `bugfix-1697-real-spawn.ts`, run by
`.e2e.test.ts` (POSIX) and `.windows.test.ts`. On Windows a 40 KB argument list cannot reach the
agent at all (CreateProcess's 32,767-char limit applies to the agent's own line), nor can one 40 KB
variable (32,767 per variable): there the test uses 24 KB of arguments and 2 x 20 KB variables;
POSIX uses 40 KB of each. The two hand-spawning tests (`shellper-survive-parent-exit`, the #2201
census e2e) now start the shellper the way Tower does.

Without the fix (base session-manager + shellper-main, rebuilt): the real-spawn marker test, the
refusal tests and 8 of 9 spawn-config tests fail. That unfixed run left one shellper of its own
(scratch dir, `node -e ''`), stopped with one SIGTERM.

Trial Tower (own port, CODEV_AGENT_FARM_DIR, SHELLPER_SOCKET_DIR and HOME in scratch, Machine
Manager off; a marker variable and a 40 KB variable in its env): POST /api/terminals, persistent,
`/bin/sh` with a 40 KB argument and a marker argument. `persistent: true`; the shell saw the marker,
40000 and 40000. The shellper's command line (`ps -ww`): 336 chars, `{"cwd":…,"socketPath":…}`, no
marker, no large value. Stopped the trial Tower: the shellper survived. Restarted it: the orphan
sweep found the shellper by its new-shape line and read its socket ("has responsive socket —
skipping kill"). Then stopped the trial Tower and the shellper; nothing left running from my folder
or scratch dirs, port free.

Windows, filtered run of `bugfix-1697-real-spawn.windows.test.ts` (run 49641047194): 4 of 4 ran and
passed (report checked, none skipped); the shellper's command line there is 625 characters with
the agent given 24 KB of arguments and 40 KB of environment.

Full suite, first run (architect's go): 6 failures, all in `session-manager-job.test.ts`. Its mocked
`spawn` returned a child with no stdin, so `writeShellperLaunch` threw. My sweep for tests that
start a shellper looked for `shellper-main` and missed spawn mocks that never name it; the other
spawn-mocking files that use SessionManager are the spawn-config test (already updated) and the
#2201 identity test (no createSession). Mock given a stdin; the file passes. Rerun needs the slot.

## 2026-12-15 — PR #2380, CMAP

codex: REQUEST_CHANGES, one issue: the Windows workflow with suites has not run on the PR head.
Planned for the final gate head; runs after these fixes.
claude: APPROVE, with minor items:
1. `child.stdin` can be null when Node's spawn fails before wiring stdio (EMFILE/ENFILE): the
   non-null assertion threw before the stderr fd was closed. Fixed: `writeShellperLaunch` takes a
   null stdin and reports it to its handler; the spawn's own error fails the session. Test added.
2. The 5 s deadline was absolute: a document larger than the pipe, still draining while Tower is
   blocked a moment, could be refused mid-delivery. Fixed: each part restarts the wait, with its own
   message when delivery stalls. Tests for parts arriving in time and for a stall.
3. `process.stdin.destroy()` leaves fd 0 closed: rebutted. Node closes an ended pipe itself
   (autoDestroy), so fd 0 is closed either way; the shellper already closes fd 1 after its info, and
   node-pty gives the PTY child its own descriptors.
4. The Windows suites run: as codex.
Residual named by claude, not changed: the shellper process still inherits Tower's environment (the
#1219/#1626/#1627 family), visible to the same user through `ps eww`; this issue is the command line.

PR CI, first run on c58782c02: Tower Integration Tests failed on my own e2e file. On Linux the
real-spawn scenario's socket path was 109 characters (`<run tmp>/codev-1697-XXXXXX/run/shellper-
test-1697-<uuid>.sock`), past sun_path's limit: "Socket … not created within 5000ms". It passed
on macOS, so my local run could not catch it. Now under `socketTempRoot()` with a short prefix, a
one-letter socket dir and an 8-hex session id (about 70 characters). The gate head moves, so the
Windows suites run is redone on it.

Windows suites run on c58782c02 (49647842841): my files all passed there (real spawn 4, launch 20,
job 6, spawn-config 9); 2 failures elsewhere: tower-instances #2275 "conversation went on in a
derived session" and tower-routes Spec 2338 "History, through the tunnel". Both pass locally, both
passed in another branch's Windows suites run an hour earlier, neither reaches the shellper launch
(a mocked createSession's args; the Decisions files and log). Filtered reruns of each file dispatched
on the same head (49655581939, 49655587336).

## 2026-12-15 — gate head be656f81e

- Windows suites, 49655945128 on be656f81e: install and CLI passed; unit 17,525 passed, 1 failed.
  The failure is the Spec 2338 tower-routes test. It fails every time on Windows with main's code;
  a filtered rerun failed too (49655587336). The architect agreed it is fixed in PR 2372 and not
  to fix it twice. My files all passed (real spawn 4, launch 20, spawn-config 9, job 6).
- tower-instances #2275 "derived session": failed once on c58782c02, then passed alone
  (49655581939) and in the gate-head suites run. The architect asked for the cause, not
  "flaky". The process table could not be read in time: two census reads before the launch
  (reconcile, then resolveArchitectChain fresh), each the Windows CIM census with its 10 s
  limit. A rejected read gives holder 'unknown', so a copy launch and the "cannot tell" notice.
  It took 20.3 s there and 328 ms alone. 'unknown' has two other sources:
  - readAgentRoots throwing, which is mocked here;
  - an unplaceable holder of an id only that test names, which no process holds.
  My change cannot reach either. It is in the PR body in those words. The architect: stub the
  process table in that test only if I push again for another reason.
- PR CI on be656f81e: all green.
- spec-2296-role-size: still not on main (PR 2372 open), so nothing to remove here.
- codex re-run on the final head after its only issue (the Windows suites run) was met.
- CMAP on the final code: codex APPROVE (no issues; the Windows run was its only point), claude
  APPROVE (iter 1; its two robustness items were fixed in c58782c02). Codex's working-tree warning
  named this file only: my own append during its run, 20 lines added, none removed.
- Gate: `pr`, requested with porch done. Waiting for the human's word through the architect.
