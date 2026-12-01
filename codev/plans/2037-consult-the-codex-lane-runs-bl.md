# PIR Plan: The codex lane fails loudly when it cannot read the workspace, and selects a Windows sandbox when none is set

## Understanding

On Windows with no `[windows] sandbox` selected, Codex refuses to start any process in read-only
mode. The codex lane of `consult` then gets a review that says it could not read anything. The
reviewer answers `VERDICT: COMMENT`, porch counts `COMMENT` as passing (`porch/verdict.ts:58`),
and an implementation phase goes through with one fewer real reviewer.

What the lane sees today (`packages/codev/src/commands/consult/index.ts:715-833`):
- The thread starts with `sandboxMode: 'read-only'` (`index.ts:763`) and `buildCodexReviewConfig`
  overrides (`codex-isolation.ts:155`): no Windows sandbox selection.
- The event loop (`index.ts:771-798`) keeps only `agent_message` text, usage, `turn.failed` and
  `error`. It never looks at `command_execution` items, so it cannot tell a review that read
  files from one that could not.

### What a rejected command looks like in the event stream (read from Codex 0.167.0 source)

This decides the detection rule, so I traced it rather than taking the issue's wording:
- `exec_command` (`codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs`) calls
  `UnifiedExecProcessManager::exec_command`. That opens the sandboxed process first
  (`open_session_with_sandbox`), and only **after** the process exists does it emit the
  `Begin` event (`process_manager.rs`, `emitter.emit(..., ToolEventStage::Begin)`).
- When opening fails (the Windows `CreateProcess { Rejected(... blocked by policy) }` case),
  the manager returns the error before any `Begin`. The handler turns it into the text
  `exec_command failed: ...` sent **to the model** as the tool result
  (`FunctionCallError::RespondToModel`). No `command_execution` item is emitted.
- So a blind Windows run very likely carries **zero** `command_execution` items: the exact
  shape of a spec review that legitimately runs no commands. A rule of "commands were attempted
  and none succeeded" would never fire. (A command that does start and is then denied, such as a
  write on macOS, does emit an item with an exit code.)

This is a source read, not a Windows observation. The rule below is built to be correct for both
shapes (no items, or failed items), and Windows verification at `dev-approval` settles which one
the stream really shows.

### The no-`VERDICT` hole (fix-shape item 3)

`parseVerdict` returns `COMMENT` for a non-empty file with no `VERDICT:` line. That was a
deliberate change in d2b93ba90 (#1033) to stop no-verdict loops from the agy lane, which is the
lane that omits a verdict today. The claude lane already refuses a successful run with no text
(`index.ts:1462`); codex and agy can still write verdict-less text. Tightening it back to
blocking reverses an owner decision and its blast radius is mostly the Gemini lane, not the bug
here. **Recommendation: follow-up, not this change.** The blind-run rule below means a blind
codex review no longer writes a file at all, so the hole no longer covers this bug.

## Proposed Change

### 1. A blind run is a failed consultation (platform-independent)

New pure module `packages/codev/src/commands/consult/codex-commands.ts`:

- `CodexCommandTally { ran: number; rejected: number }` and
  `tallyCodexCommand(tally, item)` over completed `command_execution` items:
  - **ran**: the item has a numeric `exit_code` (any value; `grep` with no match exits 1 and
    still read the workspace).
  - **rejected**: status `failed` or `declined` with no `exit_code` (the process never started).
    `declined` is emitted by Codex though the SDK type lists only three statuses; compare as a
    string.
- `blindRunReason(tally, reviewNeedsWorkspace): string | null`, the rule:

| Case | Outcome |
|---|---|
| `ran >= 1` (with or without rejections: a mixed run) | Pass. A mixed run logs `[CODEX] commands: N ran, M rejected`. |
| `ran == 0`, `rejected >= 1` (any review type) | **Fail**: the reviewer tried to read and could not. |
| `ran == 0`, `rejected == 0`, review reads code on disk | **Fail**: a code review that never ran a command did not see the code. Covers the Windows shape where rejections leave no item. |
| `ran == 0`, `rejected == 0`, spec / plan / general prompt | Pass, unchanged. The document is in the prompt. |

"Review reads code on disk" = `--type impl`, `phase`, `pr`, `integration`. These prompts carry a
diff stat or a diff, and the review templates tell the reviewer to read the files. `spec`,
`plan` and general (`-p` / `--prompt-file`) do not require commands.

The failure message names the cause and the fix:
`codex reviewer could not read the workspace: 0 commands ran (N rejected). On Windows, Codex needs a
sandbox selection for read-only commands: add [windows] sandbox = "unelevated" to ~/.codex/config.toml.`
(Windows sentence only on win32.)

Wiring in `runCodexConsultation`: tally `command_execution` on `item.completed`; after the stream
ends and before writing the output file, call `blindRunReason`. If it returns a reason, throw it
inside the existing `try`, so the existing `catch` does what every failed consultation does:
`exitCode = 1`, `discardStaleOutput(outputPath)`, metrics row with the error, non-zero exit. No
review file means porch's `findReviewFiles` sees nothing for the lane and does not advance on it
(same path as any consult error). `reviewNeedsWorkspace` is passed in from the call site
(`index.ts:2069`), derived from the review type already in `metricsCtx.reviewType`.

The `[CODEX]` stderr line `commands: N ran, M rejected` is printed on every run, so a reviewer
skimming logs can see whether the codex lane actually looked.

### 2. Remove the cause on Windows: select a sandbox when the user has not

In `codex-isolation.ts`:
- `CODEX_DEFAULT_WINDOWS_SANDBOX = 'unelevated'`: the selection that needs no admin rights (a
  hard requirement for native Windows support). `elevated` needs an admin setup step; `mxc` is
  gated by machine requirements. **The value is provisional until verified on Windows**: the
  check at `dev-approval` confirms a read works and a write is refused under it.
- `userSelectsWindowsSandbox(codexHome, workspaceRoot): boolean`: a conservative line scan
  (no TOML dependency in the repo, and adding one for one key is not worth it) of
  `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) and `<workspace>/.codex/config.toml`
  for any user selection: a `sandbox` key under a `[windows]` table, a dotted `windows.sandbox`
  key, or the legacy feature keys (`experimental_windows_sandbox`, `elevated_windows_sandbox`)
  that Codex maps to a level. When the scan is unsure (an unreadable file, an inline
  `windows = { ... }` table) it answers "selected", so the user's config is never overridden.
- `buildCodexReviewConfig(..., { windowsSandbox })` adds `windows: { sandbox: 'unelevated' }`
  only when `process.platform === 'win32'` and the scan found no selection. A user's own
  selection wins. Managed (admin) requirements still win over a `--config` override inside
  Codex itself.
- `describeCodexIsolation` gains the sandbox in the `[CODEX] isolation:` line on Windows
  (`windows sandbox unelevated (default)` / `windows sandbox from your config`).

Items 1 and 2 are independent: 2 removes the common cause; 1 makes any remaining cause
(a broken sandbox setup, a future Codex change, a non-Windows policy) fail loudly.

### 3. `codev doctor` (optional, last)

On win32 only, when Codex is installed: one functional check with no model call,
`codex sandbox [-c windows.sandbox="unelevated" when the user has none] -- cmd /c type <tempfile>`
reading a temp file it wrote. Pass: prints the content. Fail: a warning naming the
`[windows] sandbox` setting and the two config lines. `codex sandbox <cmd>` exists in 0.167.0
(no model call, runs under the platform sandbox). If on Windows its read-only behavior does not
match the lane's (the doctor check must test what the lane does), I drop this item and say so in
the PR; it is optional per the triage.

### 4. Docs

`codev/resources/commands/consult.md` and `codev-skeleton/resources/commands/consult.md`:
a short "Codex on Windows" note: Codex needs a Windows sandbox selection for read-only commands;
the lane selects `unelevated` when you have none and respects yours; a codex review that could
not read the workspace now fails the consultation instead of passing as `COMMENT`. Update the
codex row in the lane table.

### Out of scope

- Tightening the no-`VERDICT` → `COMMENT` default (follow-up, reasons above).
- The gate output not saying how many reviewers actually reviewed / the Gemini "CLI not found"
  skip (triage: separate decision).

## Files to Change

- `packages/codev/src/commands/consult/codex-commands.ts` (new): tally + `blindRunReason`.
- `packages/codev/src/commands/consult/index.ts:715-833`: tally items, print the `commands:`
  line, apply the rule, take `reviewNeedsWorkspace`; `index.ts:~2069` call site passes it.
- `packages/codev/src/commands/consult/codex-isolation.ts`: default Windows sandbox,
  `userSelectsWindowsSandbox`, `buildCodexReviewConfig` option, isolation line.
- `packages/codev/src/commands/doctor.ts` (optional item 3): Windows sandbox read check.
- Tests: `packages/codev/src/commands/consult/__tests__/bugfix-2037-codex-blind-run.test.ts`
  (new), updates to `codex-sdk.test.ts` / `bugfix-2021-codex-isolation.test.ts` where they pin
  the config shape or the isolation line.
- Docs: `codev/resources/commands/consult.md`, `codev-skeleton/resources/commands/consult.md`.
- `codev/state/pir-2037_thread.md`.

## Risks & Alternatives Considered

- **Risk: a code review that legitimately runs no command now fails.** Codex reviews of impl /
  phase / pr / integration always read files in practice (the prompts tell them to). A false
  failure is loud and re-runnable; a false pass is the silent bug we are fixing. Accepted.
- **Risk: my reading of the event shape is wrong** (rejections do emit failed items). The rule
  covers both shapes; the unit tests feed both recorded streams.
- **Risk: the config scan misses a user selection** and we override it with `unelevated`. The
  scan errs toward "selected"; the override only affects the reviewer process (per-process
  `--config`, user files never written).
- **Risk: `unelevated` does not work on some Windows hosts.** Item 1 then fails the lane loudly
  with the setting named, instead of passing blind.
- **Alternative: key on the answer's wording** ("could not read"). Rejected by the triage and
  fragile across models.
- **Alternative: a preflight read before every review.** Costs a process per review and still
  needs item 1 for causes the preflight misses; item 2 + item 1 cover it without the extra step.
- **Alternative: pass `windows.sandbox` unconditionally.** Overrides a user's `elevated` or
  `mxc` choice. Rejected.

## Test Plan

- **Unit (every platform)**, `bugfix-2037-codex-blind-run.test.ts`, with recorded event streams
  fed through a mocked SDK thread like the existing `codex-sdk.test.ts`:
  - impl review, stream with only `agent_message` (the Windows shape): consult throws, exit
    non-zero, the stale output file is removed and no new one is written, metrics row carries
    exitCode 1 and the error.
  - impl review, stream with failed/declined `command_execution` items with no exit code: same.
  - impl review, mixed stream (one ran, two rejected): passes, file written, `commands: 1 ran,
    2 rejected` logged.
  - spec and plan reviews with no commands: pass unchanged.
  - a command with `exit_code: 1` counts as ran.
- **Unit**, `codex-isolation`: `buildCodexReviewConfig` adds `windows.sandbox = unelevated` on
  win32 with no selection; not on darwin/linux; not when the user's config has `[windows]
  sandbox = "elevated"`, a dotted key, a legacy feature key, or an unparseable `windows` table.
- **Porch**: a lane whose consult failed leaves no review file, so `porch next` does not record
  the phase as approved (existing path; one assertion that the missing file blocks).
- **Manual on macOS** (worktree): `consult -m codex --type impl` on this branch produces a real
  verdict and `[CODEX] commands: N ran, 0 rejected` with N >= 1.
- **Manual on native Windows (needed at dev-approval; I have no Windows host)**:
  1. No `[windows]` table: `consult -m codex --type impl --issue 2037` reads files and returns a
     real verdict; the isolation line shows `windows sandbox unelevated (default)`.
  2. Same, with the default override disabled (env/test hook or by temporarily patching):
     the consult exits non-zero, names the setting, writes no review file.
  3. A write under the lane's sandbox is still refused.
  4. With `[windows] sandbox = "elevated"` set, the isolation line says it came from the user.
  5. Record the actual event shape seen for a rejected command in the PR.
- **CI**: dispatch `gh workflow run windows.yml --ref builder/pir-2037 -f purpose='codex lane
  Windows sandbox default + blind-run failure' -f suites=true` and link the run in the PR.
