# bugfix-2385 thread

Issue #2385: the Machine Manager's role-size guard (`spec-2296-role-size.test.ts`) measures the
shellper's command line as it was before #1697.

## Investigate

Which of the issue's two outcomes the code shows: **the guard stays.** The role still travels on a
command line Windows limits, the agent's own.

- `machine-manager.ts` `withRole` → `harness.buildRoleInjection(role.content, role.file)`; Claude's
  (`harness.ts`) is `['--append-system-prompt', content]`, the whole role as one argument.
- `session-manager.ts` puts command, args and env in the `ShellperLaunch` it writes to the shellper's
  stdin (#1697). The shellper's own line (`shellperCommandLineConfig`) keeps only cwd, identity, three
  env names and session flags: the line the test builds is started by nothing.
- `shellper-main.ts` → `ptyCommand(command, args, env)` → `nodePty.spawn(file, args)`. On Windows
  node-pty joins program and arguments into one line (`argsToCommandLine`, `lib/windowsPtyAgent.js`)
  for ConPTY's `CreateProcess`: at most 32,767 characters with its terminating NUL. The environment is
  the environment block, not that line (#1697's Windows real-spawn test starts an agent with 40 KB of it).
- `resolveSpawnable`: `claude.exe <args>`, or `node.exe <entry> <args>` for an npm shim.

So: measure the agent's line with node-pty's own builder, args only; the large-environment case goes.

Reported to the architect with the lines before any change, as the brief asked.

Pre-existing, named only: a `claude` that resolves to a non-npm `.cmd` runs through
`cmd.exe /d /s /c`, whose own limit is 8,191 characters, which no Machine Manager role fits.

The architect agreed (outcome 1; node-pty's own `argsToCommandLine`; leave the 2296 rebuttals and
thread as history; the `.cmd` point goes in the gate message, not fixed here).

## Fix

`spec-2296-role-size.test.ts` rewritten. The line is built by the code that builds it at a launch:
arguments by `resolveMachineManagerLaunch` (default `claude` shell: `--session-id`, the role, the
reporter's `--settings`), the program by the real `ptyCommand` with `isWindows` true for that one call
and `resolveSpawnable` reading a fake Windows host, the line by node-pty's exported `argsToCommandLine`.
Two installs, the ones `CreateProcess` starts directly: the native installer's `claude.exe`, and an npm
shim of a script (`node.exe <entry>`). The limit is now `< 32,767` (the NUL counts); the old test allowed
32,767 itself, one too many.

Room on this Mac: role 15,777 characters (LF); the line 16,020 (`claude.exe`) and 16,099 (`node.exe
<entry>`) of 32,766: about 16,745 and 16,665 left (a character either way between runs, with the temp paths). Padding the shipped role file by 16,800 characters (a copy kept aside first)
failed the guard (line 32,820 and 32,899); the copy was put back and `git diff` showed the file clean.

Old wording brought up to date: `arch.md` (Notifications), `lessons-learned.md` (the 2296 lesson), the
2296 review (its Machine Manager role note, and its routed lesson). No skeleton or package text named it.

`.cmd`, for the gate message: `npm i -g @anthropic-ai/claude-code` today has `bin: bin/claude.exe`
(registry, 2.1.348), so npm writes a `claude.cmd` that runs an `.exe`, not a script; `resolveSpawnable`'s
`NPM_SHIM_ENTRY` matches only `.js/.cjs/.mjs`, so it falls to `cmd.exe /d /s /c "<shim> <args>"`.
Architects take the same path (`tower-utils.ts` `buildRoleInjection`, role 15,958 bytes); builders
run a Git Bash start script (`spawn-worktree.ts` `scriptFileArgv`), which finds npm's sh shim, so not
cmd.exe. By reading; not run on Windows.

## PR #2386, CMAP

- codex: REQUEST_CHANGES. (1) The guard leaves out today's npm install: `claude.cmd` for
  `bin/claude.exe` falls to `cmd.exe` (8,191), and `arch.md` stated the room for Windows generally.
  (2) The Windows run was not yet linked.
- claude: COMMENT. The same `cmd.exe` path, to be named in the PR body; the room figure differed between
  `arch.md` (16,600) and the PR body (16,700); the unchecked Windows box; `COMSPEC` unused in the test.

Answered: the `cmd.exe` path stays unfixed, on the architect's word; the docs and the test header now
say the room applies when Claude Code starts directly, and name the `cmd.exe` path as not measured.
Checked with the built sdk on a fake host: npm's shim for `bin\claude.exe` (cmd-shim's form for a
target with no shebang) resolves to `cmd.exe /d /s /c "<shim> ^"--append-system-prompt^" …"`. One
figure everywhere: more than 16,600. `COMSPEC` dropped. No follow-up issue filed: whether the `.cmd`
path is an issue of its own is the architect's decision. The Windows run goes on the gate head.

## Windows run, gate, merge

Windows run 49685576996 on head 34e7b1e24 (`suites=true`, filter `spec-2296-role-size`). The targeted
job passed with 16,714 characters of room (`claude.exe`) and 16,635 (`node.exe <entry>`), so the
docs' "more than 16,600" holds on Windows. Unit tests attempt 1 failed on one test this change does not
touch: `machine-agents.test.ts`, the Spec 2045 budget test, which hit the 30 s timeout at 47.7 s (the
file took 60.8 s; 10.8 s and 18.5 s on the two previous Windows runs). I re-ran only that job in the
same run: attempt 2 passed everything, and the file took 19.0 s. It is named under Flaky Tests in the
PR and was reported to the architect.

The `pr` gate was requested on head 0b9985427, which differs from 34e7b1e24 only by porch's status.yaml
commits. The owner approved PR #2386 on that head, relayed by the architect; the `.cmd` path went to the
architect with its lines and exposure, for their decision.
