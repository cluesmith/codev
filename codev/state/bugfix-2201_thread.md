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
