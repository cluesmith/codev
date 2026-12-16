# bugfix-2389 thread

Issue #2389: on Windows an npm-installed Claude Code is started through `cmd.exe` (8,191-character
limit), and the architect's and Machine Manager's roles are longer than that.

## Investigate

Reading, before any run:

- npm (registry, 2.1.348) gives `@anthropic-ai/claude-code` `bin: { claude: "bin/claude.exe" }` and a
  `postinstall` (`node install.cjs`) that places the platform binary from an optional dependency.
- cmd-shim writes, for a target with no shebang, `"%dp0%\<rel>.exe"   %*` after its `:find_dp0` head
  (older cmd-shim: `@"%~dp0\<rel>.exe"   %*`). `NPM_SHIM_ENTRY` in `packages/sdk/src/node/executable.ts`
  matches only `.js/.cjs/.mjs`, so `resolveSpawnable` falls to `cmdShellForm`:
  `%COMSPEC% /d /s /c "<shim> ^"--append-system-prompt^" ^"<role>^" …"`.
- Architect: `tower-utils.ts` `buildArchitectArgs` → `buildRoleInjection(role.content, …)`, the
  15,958-byte `architect.md` as one argument. Machine Manager: `resolveMachineManagerLaunch`, the
  same form (15,815 bytes). Both reach `ptyCommand` in the shellper.
- A throw from `ptyCommand` in the shellper (deferred spawn on Tower's HELLO) is not caught: it ends
  the shellper with the error on its stderr log, as a node-pty spawn failure does today.

Brief from the architect: step 1 first, its result in one line before building. Their word, for this
issue only: on the GitHub Windows runner, install Claude Code with npm and run `--version` with a long
argument; never on this Mac.

Step 1 runs as a one-off test on a scratch branch (`builder/bugfix-2389-repro`, never merged), by
the `windows.yml` targeted job: npm installs Claude Code into a throwaway global prefix, the test
prints the shim, measures `cmd.exe`'s limit, and runs `claude --version` through `ptyCommand` in a
real ConPTY, short and with the architect role's argument, and `claude.exe` directly with it.

Step 1 result, Windows run 49694742626 (targeted job, scratch branch), reported to the architect in one
line:

- `npm install -g --prefix <tmp> @anthropic-ai/claude-code` installed 2.1.348, `bin: bin/claude.exe`.
  npm wrote `claude`, `claude.cmd`, `claude.ps1`. `claude.cmd`, as written: the cmd-shim head
  (`@ECHO off`, `GOTO start`, `:find_dp0`, `SET dp0=%~dp0`, `EXIT /b`, `:start`, `SETLOCAL`,
  `CALL :find_dp0`), then `"%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe"   %*`.
- `cmd.exe`'s limit, measured: the longest `/c` string it ran was 8,154 characters after
  `C:\Windows\system32\cmd.exe /d /s /c ` (37), so 8,191 on its whole command line; one more and it
  answers `The command line is too long.`, exit 1.
- `ptyCommand('claude', ['--version'])`: `cmd.exe /d /s /c "<shim> ^"--version^""`, prints
  `2.1.348 (Claude Code)` in a real ConPTY.
- With the architect's role (15,895 characters, LF) as `--append-system-prompt <role> --version`:
  `ptyCommand` gives `cmd.exe`, a 19,420-character line; `The command line is too long.`, exit 1, in a
  ConPTY and without one.
- `claude.exe` started directly with the same arguments (16,091-character line): `2.1.348 (Claude Code)`.

So the issue holds as read. Root cause: `NPM_SHIM_ENTRY` recognises only a script entry; the exe form
falls to `cmdShellForm`. Fix scope: one more shim form in `resolveSpawnable`, a length check in
`cmdShellForm` measured on the whole `cmd.exe` line, the guard (after #2386 merges), the Windows notes.

## Fix

- `resolveSpawnable` (`packages/sdk/src/node/executable.ts`): a second shim form, `NPM_SHIM_EXECUTABLE`,
  a line that is only `@?"%~?dp0%?\<rel>.exe"` then `%*`, so both spellings and nothing named mid-line.
  An npm shim's entry is checked before either form is used; a missing one keeps the double-escaped
  `cmd.exe` route, as a missing script entry does. A `.cmd` it does not recognise goes through `cmd.exe`
  as before.
- `cmdShellForm` throws when `<COMSPEC> /d /s /c "<line>"` is past 8,191 characters
  (`CMD_COMMAND_LINE_LIMIT`, the figure measured in step 1): `<shim> cannot start: it runs through
  cmd.exe, and its command line would be N characters, past cmd.exe's limit of 8191`.
- Found while checking where that error lands: the shellper resolves its program on Tower's HELLO, so a
  throw there ends the shellper; Tower logs only a failed connection and removes the shellper's log,
  the reason with it. For an architect the non-persistent fallback then throws it again in Tower; for
  the Machine Manager nothing would carry it. So `SessionManager.createSession` calls `ptyCommand`
  first: the named error goes to the caller and no shellper is spawned.
- Callers of `resolveSpawnable` checked for a new throw: only an agent launch builds a line that long,
  and `cmd.exe` already refused such a line, so nothing that worked now throws.
- Docs: the Windows notes in `DEPENDENCIES.md` (both trees) say which installs of Claude Code are
  supported and how each starts; `arch.md` and four code comments that said an npm `claude.cmd`
  starts as `node <entry>`.

Tests: sdk unit (both spellings, missing target, an exe named mid-line in a non-npm `.cmd`, the limit
at and one past it), each new one failing on the unfixed resolver; `createSession` rejecting with the
named error and spawning nothing (fails without the pre-check); on the Windows runner, an npm-form shim
of an executable (a copy of node.exe) started directly with the architect's role as an argument.
Local: sdk suite and codev build and suite green.

Step 1 repeated on the fix: run 49697727980 (scratch branch, the fix commits under the repro test),
5 of 5: `ptyCommand('claude', …)` now gives npm's `bin\claude.exe` itself; with the architect's role
the line is 16,091 characters and prints `2.1.348 (Claude Code)` in a ConPTY and without one, where
the same test before the fix got `The command line is too long.`

Step 4 (the guard) waits for PR 2386 to merge: drafted against its test, three installs (native,
npm's `claude.cmd` for `bin\claude.exe`, an npm script shim) for both the Machine Manager and an
architect (`resolveArchitectLaunch`, fresh, the shipped `architect.md` as the workspace's role). Room
locally: Machine Manager 16,745 / 16,693 / 16,666; architect 16,623 / 16,571 / 16,544.

Step 4, after PR 2386 merged (main taken once, merge clean; main's guard was the file the draft was
built on): the guard measures three installs for the Machine Manager and an architect. On the
unfixed resolver the five npm `claude.exe` cases fail (`ptyCommand` gives `cmd.exe`); with the fix
all 15 pass. `arch.md` (Notifications) and the 2296 review no longer call the `cmd.exe` path
unmeasured: every install starts Claude Code directly.

## PR #2393, CMAP

(The first codex and claude runs died fetching the PR, a GitHub TLS timeout; both were run again.)

- codex: REQUEST_CHANGES. (1) The executable-shim pattern matched its line anywhere in a `.cmd`, so a
  hand-written wrapper with setup before `"%dp0%\tool.exe" %*` would have been started directly, its
  setup skipped. Fixed: only cmd-shim's two whole templates are taken; a test adds a `SET` line to
  each form and gets `cmd.exe` (it fails on the loose pattern). (2) The Windows suites run on the gate
  head: run below. Re-review: REQUEST_CHANGES on (2) only.
- claude: APPROVE, notes. Taken: the architect guard case read the developer's global config through
  `getArchitectHarness`; it now passes the Claude harness as its launch. Comments: the relaunch SPAWN
  frames are not pre-checked (a relaunch that fails does so in the shellper), and the `cmd.exe` length
  is measured with the program as `COMSPEC` names it. Not taken: the VS Code wrappers'
  "never a throw" note in `cli-process.ts` is about their own not-found case; they start `afx`/`codev`,
  npm script shims started as `node <entry>` with short arguments, so the new throw cannot reach them.

Local, on the head with the CMAP fixes: sdk 675 of 675; codev build green; codev suite one failure,
`spec-2093-usage-route.test.ts` › "readers first made without a log … write to Tower's log once the
read gives it": `ENOTEMPTY` from the `afterEach` `fs.rmSync(dir)`, something still writing into the
test's scratch folder as it is removed. Untouched by this PR, green in both earlier full runs here and
3 of 3 alone: flaky, left running, named in the PR and to the architect.

Windows suites on the gate head: this commit's head, dispatched once, linked in the PR.

## Gate and merge

Windows suites on the gate head `a1d3d578d`: run 49707221451, every job green (probes x64 and ARM64,
unit, CLI, install verification); the new tests ran there, and the guard's room on the runner was at
least 16,513 characters (an architect, npm script shim). All PR checks green.

Porch's `pr` gate record reads "0 of 2 reviewers ran; no review on file": I wrote both reviews with
`--output` to a scratch folder, so porch found none, and a requested gate is not recounted. The files
were then put where porch reads them; the architect read them and ruled no fresh round. Lesson for next
time: in a builder, run porch's `consult` commands as given, without `--output`.

The owner approved PR #2393 at 03:46 UTC on 2026-12-16 (head `d688eb028`), relayed by the architect;
`porch approve` recorded it. The merge follows porch's final record, on the head that carries it.
The scratch branch `builder/bugfix-2389-repro` stays (deleting a branch is the owner's).
