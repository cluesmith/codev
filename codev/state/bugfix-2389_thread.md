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
