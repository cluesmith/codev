# bugfix-2201 thread

## Investigate (2026-12-10)

**Reproduced, read-only, with the installed build** (`readWorktreeUsers` from
`/opt/homebrew/lib/node_modules/@cluesmith/codev/dist`) on my own worktree, whose agent's prompt
carries the issue text and so the script's name:

```
claude agent   pid 13562  len 23469  marker=true
launch script  pid 13507  len 88     marker=false
shellper       pid 13405  len 2741   marker=true   (my terminal in Tower's list)
blockers: process:13562, process:14252, process:87390
stop:     13405
```

The agent, and everything under it (my Bash tool's shell, a child of the agent), walk up to the
agent as their "session root", which is not the builder's own terminal, so each is a plain
`process` blocker. Exactly the issue's measurement. bugfix-1813's folder was not touched.

**Root cause.** `isShellper` in `agent-farm/lib/worktree-users.ts` is
`entry.cmdline.includes(SHELLPER_MARKER)`, a substring test over the whole command line;
`shellperCwd` then reads the first `"cwd":"…"` anywhere in the line. Every other reader that asks
"is this a shellper" does the same substring test: `cleanup.ts` (its POSIX `ps` search, also with
a `"cwd":"<worktree>"` substring, and its Windows census pass), `shellpersOfTower` and
`shellperSocketPath` (shellper-cmdline.ts), `session-manager.ts`'s orphan scan (POSIX `ps` and
Windows census), the husk sweep, `machine-status.ts`, Windows `tower-lifecycle.ts`, the architect
and Machine Manager session holder (which reads `CODEV_ARCHITECT_NAME` / `cwd` anywhere in the
line before a kill), and `doctor.ts`'s `pgrep -f shellper-main.js`.

**Is a stricter test safe?** Census probe (counts only): 82 processes carry the marker; 79 have the
structure `…shellper-main.js <json>` with the JSON parsing as an object to the end of the line
(11 of them with non-ASCII in the config, all parse); the 3 that don't are `claude` agents.

**Fix plan.** One shared reader in `terminal/shellper-cmdline.ts`: the config argument of a
shellper's command line, or null. A process is a shellper when the script argument (a path whose
file name is `shellper-main.js`, at a path boundary) is followed by its JSON config as the last
argument, parsing as an object to the end of the line; Windows argv quoting undone first. Every
reader above moves to it, and field reads (`cwd`, `socketPath`, `sessionId`,
`CODEV_ARCHITECT_NAME`) read that config only. Fits BUGFIX: one helper plus a line or two per reader.

## Fix (2026-12-10)

Commits: `Fix:` (the shared reader and nine readers moved to it), `Test:` ×2.

- `terminal/shellper-cmdline.ts`: `shellperConfigArgument(argvText)` (the config argument, or null),
  `shellperConfigOf(cmdline, windows)` (unquotes Windows first), `isShellperCommandLine`.
  `shellperSocketPath` and `isShellperInScope` read through it, so `isShellperInScope` is false
  for a non-shellper and the husk sweep / machine-status no longer pre-test the marker.
- Adjacent, same root cause, fixed here: Tower's POSIX orphan scan (`session-manager.ts`) matched
  `shellper-main.js` plus the socket directory as substrings and, finding no `socketPath` to
  probe, killed the tree: an agent whose prompt named both would have been killed at Tower start.
  It now uses `isShellperInScope` + `shellperSocketPath`, as the force stop has since #2117.
- `codev doctor`'s `pgrep -f shellper-main.js` became one `ps -ww -eo pid=,args=` read (16 MB
  buffer: this machine's table is 1.28 MB, past spawnSync's 1 MB default) filtered by the test.

Fail-without-fix: with the pre-fix source checked out, all 21 new cases fail; the measured case
fails with `process:102` (agent) and `process:103` (its tool shell) as blockers, the issue's
shape. A prompt that also quotes a `"cwd":"<worktree>"` config made the old reader put the agent
in `stop`, i.e. cleanup would have killed it as an orphan shellper.

Related suites (22 files incl. 1448 cleanup/verdict/users, 2117 force-stop, husk sweep, 2041
holder and machine status, doctor, console-spawn guard): 368 passed, 6 skipped (Windows-only).
No strays from my folder after the 2117 test's stand-in processes.

## PR #2204 (2026-12-10)

**CMAP round 1** (on 38a06d3), both REQUEST_CHANGES:
- codex: a command line that only *ended* in `…shellper-main.js {json}` still read as a shellper,
  so an agent whose prompt ends in a launch line could be stopped. Fixed: the whole shape
  `<runtime> <script> <config>` is required: runtime `node`/`nodejs`(`.exe`), bare or absolute;
  the script the runtime's script argument; no option between them; the config to the end of the
  line. Paths with spaces still match. The #2117 test's `node -e … shellper-main.js` stand-in
  became a stand-in file, since that line is no longer a shellper (correctly).
- claude: one new test read POSIX lines through `isShellperInScope` without forcing the platform
  (would fail the Windows unit job). Fixed, with the other POSIX-spelling cases. Its notes, all
  taken: Tower's orphan scan read `ps` with execFile's 1 MB default and this machine's table is
  1.28 MB, so the sweep found nothing (now 16 MB, two regression cases, both fail pre-fix: the
  small table finds the agent, the large one finds nothing); the reader's limit is documented both
  ways; the `process.kill` spy is restored; workspace-removal reads `cwd` from the config argument.

**Round 2** (on ab0efad): claude APPROVE; codex's only item was the missing Windows link.
**Round 3** (codex, on eaaec38 with the Windows run linked): APPROVE, no issues.

Final verdicts: codex APPROVE, claude APPROVE. Gate `pr` requested; stopping there.

**Live proof, read-only, on my own folder:** fixed build `blockers: (none)`, `stop: <own
shellper>`; installed build at the same moment blocks on my agent and seven children. Census
probe with the final rule: 74/74 real shellpers match, the 3 misses are two `claude` agents and
the probe's own shell.

**Windows workflow** on eaaec38 (last code commit): success, run 48652828535. PR CI all green.
Two older Windows runs on superseded heads were cancelled.

**Flaky, both on #2076:** `claude-cli.test.ts` 'bounds the quoted excerpt' (5 s timeout at load
21-23, passes alone), and `spec-1647-posix-script-exec.test.ts` 'a timeout signals the script
itself' (failed the final-head full run and 2 of 3 alone; fails the same on main: a freshly
written script's first run on macOS takes 1-2 s, past its 1500 ms limit; the architect filed #2207).

Side observation for whoever reads this: `pgrep -f spawn-helper` matched bugfix-1813's agent
(its prompt names spawn-helper), the same substring trap in another tool. The stray sweeps here
used `pgrep -x` and cwd, not `-f`.

## Integration review: REQUEST_CHANGES, then closed (2026-12-10)

**The finding** (architect, 22:03Z): the runtime's path part (`[^"]*?`) takes spaces, so
`/usr/local/bin/helper launch /usr/bin/node /opt/codev/shellper-main.js {json}`, a program that is
not node with no options, read as a shellper: the wrapper and its words were absorbed as the
runtime's directory. Confirmed against eaaec38's reader: config returned, in scope.

**What I measured before choosing:** on macOS `ps -o comm` is argv[0] and can be faked
(`exec -a '/fake dir/node' sleep` gives `comm=/fake dir/node`); `ucomm` is the kernel's name
for the executable (`sleep`). Non-last `ps` columns are cut at 16, so `ucomm` goes in its own read.

**The fix (plan accepted with three conditions):**
- POSIX: the census takes a second read, `ps -A -o pid=,ucomm=`, joined by pid; a shellper's
  program must be `node`/`nodejs`, on top of the joined-line shape. A pid missing from the second
  read, or a failed second read, is NOT a shellper: named (cleanup blocker, orphan-scan and
  husk-sweep logs, `afx tower stop` warning, workspace removal fails its look), never stopped.
- Windows: exact argv via `splitWindowsCommandLine` (CommandLineToArgvW rules), exactly three
  arguments.
- The four readers with their own `ps` (cleanup search, orphan scan, session holder, doctor) moved
  onto the census so they get the program. Not purely mechanical; every change is listed in the
  PR's "Behaviour that changed" table. One is a pre-existing bug fixed by the move: the Windows
  holder handed unquoted lines to a reader that unquotes again, so a reclaim never got the
  session's job name (raw → `Local\codev-session-s-100`, old → `null`; test added).
- **Residual, stated exactly** in `shellperConfigOf`'s doc and the PR: on POSIX, a process whose
  executable IS node, given no options, whose arguments end in `<path>/shellper-main.js <JSON
  object>` reads as one (e.g. `node /x/launcher.js …/shellper-main.js {json}`). No /proc work, per
  the architect. A test pins it.

**Proof on the real thing:** `bugfix-2201-real-shellper-census.e2e.test.ts` starts a real shellper
as Tower does (scratch socket dir, invented architect name) and reads the real census: program is
the runtime's file name, it is a shellper in scope, the holder finds it, cleanup stops it. And a
real `/bin/sh <script> <node> <shellper-main.js> <config>` is never one and never stopped.
macOS, Node v26.15.0: shellper `ucomm="node"`, the wrapper `ucomm="bash"` (macOS sh is bash).
CI: the Tower integration job (Node 22) runs it with every e2e file; the current-Node job
(Node 26) now runs it too, verbose so the log shows what `ucomm` read on Linux.

**CI measurement on bf68a429a (condition 1), and a STOP:**
- Linux 7.0 (Azure), Node v22.23.5 (Tower integration job): shellper `ucomm="node"`, pass.
- Linux 7.0 (Azure), Node v26.15.0 (current-Node job): shellper `ucomm="node-MainThread"`: FAIL.
  On Linux `comm` is the main thread's name, and this Node renames its main thread.
- The `sh` wrapper reads `ucomm="sh"` on Linux (`bash` on macOS), never a shellper, never stopped.
- macOS, Node v26.15.0: `node` (macOS `ucomm` is the exec'd file's name, not a thread name).
As it stands, under Node 26 on Linux every real shellper would read as not a shellper and not
unread either: silently invisible to the orphan scan, the force stop, the husk sweep, cleanup's
stop list and workspace removal's look. The architect said to stop and ask before any workaround
if a supported version did not read as node; asked, waiting. bf68a429a must not merge.
CMAP on bf68a429a: codex COMMENT, claude COMMENT, no correctness defects; minor items queued.

**Architect's decision (22:57Z): option (b).** On Linux the program comes from the kernel's link
to the executable, `/proc/<pid>/exe`, read only for lines that name the script; macOS keeps
`ps -o ucomm`. Done:
- `readProcPrograms` / `programOfExeLink` in the POSIX census: ` (deleted)` dropped (a Node
  upgrade under a running Tower); EACCES/EPERM/ENOENT/ESRCH leave the pid unread (named, never
  stopped, never ours); any other error rejects the strict census.
- The program read now runs after the table on both platforms (review item: a shellper started
  mid-read is not misnamed unread).
- `SHELLPER_SCRIPT_NAME` moved to a leaf module (`terminal/shellper-script.ts`) so the census can
  name the script without an import cycle; `SHELLPER_MARKER` is no longer exported (review item).
- `readPsPrograms`' doc says what a `ps` without `ucomm` does; doctor's doc says POSIX only.
- Unit tests that simulate `ps` for the program read force darwin now (they meant "POSIX");
  Linux's `/proc` read has its own tests with a mocked `readlink`.
- e2e: a Linux-only real test copies the runtime, starts a shellper from the copy, deletes the
  copy, and asserts the link ends ` (deleted)` and the shellper still reads as one. Both Node lines.
- Version managers: fnm and Homebrew resolve to a file named `node` (realpath on this Mac); the
  CI toolcache is measured by the e2e; nvm, Volta, asdf, mise not measured.
Local: e2e 2 passed + 1 skipped (Linux-only) on macOS; related suites 29 files, 1114 passed.

**CI measurement of the /proc read (49bad1141), both Node lines, Linux 7.0 (Azure):**
- Node v22.23.5 at `/opt/hostedtoolcache/node/22.23.5/x64/bin/node`: shellper `program="node"`.
- Node v26.15.0 at `/opt/hostedtoolcache/node/26.15.0/x64/bin/node`: shellper `program="node"`.
- Runtime copy deleted under a running shellper: link `/tmp/codev-2201-…/bin/node (deleted)`,
  `program="node"`, still a shellper, still ours. Both lines.
- The `sh` wrapper reads `dash` (Ubuntu's sh): never a shellper, never stopped.
- The #2117 test's real stand-in processes also read through the real `/proc` in the Linux unit job.
One Linux unit failure on that head: `processes-capability.test.ts` 'a readable table…' mocked
`ps` for the program read without forcing darwin, so on Linux it took the /proc path. Fixed.

**CMAP on 49bad1141:** codex APPROVE (no issues). claude REQUEST_CHANGES: blocking was the PR
body on GitHub, still the eaaec38 revision (the new body, with the caller map the architect asked
for, goes up with this head) and Windows on an old head (rerun on the final head). Its others:
- Taken: unread was unscoped, so on a shared Linux host another user's real shellper (EACCES on
  its exe) would make `afx workspace remove` refuse for good, and be named by this Tower's orphan
  scan, husk sweep and force stop. New `isUnreadShellperInScope(proc, socketDir)`: unread counts
  only when its config's socketPath is in this Tower's socket dir, the scope a read shellper gets.
  Cleanup's classify keeps the unscoped test (it scopes by the worktree). Tests for each.
- Taken: the CI step's comment still said `ucomm`; the job comment now names the e2e step (the
  job keeps its name, a check name others may require).
- Taken as a doc sentence: `splitWindowsCommandLine` follows shell32's rule as Wine reproduces
  it (`"a""b c"` is `a"b` and `c`, measured); node.exe's post-2008 C runtime keeps the quoted run
  open there. libuv never writes `""`, so real shellper lines split the same under both.
- Stated, not changed: the macOS lenient census's second `ps` costs 0.03 s against the table's
  0.09 s (measured here), on `/health` too. Narrowing it to `ps -p <pids>` would need exit-status
  handling for pids gone meanwhile; not worth it for 0.03 s.
- Scope: the architect accepted one root cause with ten readers (22:57Z) and asked for the map.

**Local on the final tree:** full unit suite 14,778 passed, 119 skipped, 0 failed (load 5-10);
related suites 29 files 1,114 passed earlier on 49bad1141; e2e on macOS 2 passed + 1 Linux-only.

## Gate approved; a red check on the first merge head (2026-12-10/11)

The human approved the `pr` gate (relayed by the architect: "RULED main-223: approve", approve
means approve and merge). Merged main (#2205, #2200; `tower-routes.ts` overlapped, cleanly),
porch wrote its final record, and the merge head cb43193b9 passed everything (Windows included)
except one unit test, mine: 'a reclaim ends the session job too…' hit its 5 s limit on Linux.

**Cause: the test depended on the host.** It is the one reclaim test with no `reap` seam, so it
runs the real `reapShellpers`, which polls the killed pid with `process.kill(100, 0)`. Pid 100 is
invented, but the probe was real: on a host where some process has pid 100 the poll runs its
whole budget (3 s + 2 s), which is exactly the limit. No pid 100 on this Mac, nor evidently on
the earlier runners, so it finished in 1 ms. Nothing was ever signalled: signal 0 only probes and
the kill is mocked. Reproduced here by making pid 100 answer EPERM: times out at 5003 ms.

**Fix:** the test answers the probe itself (alive until the kill, gone after), and now also pins
that the reap reclaims, kills once and only ever probes. Not a longer limit, which would have
hidden it. Passes in 1 ms with and without a live pid 100. Not re-run to get past it.
