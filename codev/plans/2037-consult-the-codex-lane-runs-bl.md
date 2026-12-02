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

### Measurement: how many commands healthy codex reviews run (architect amendment 1a)

Source: every codex consult session on this Mac, from Codex's own session files
(`~/.codex/sessions/**/*.jsonl`, sessions whose base instructions are the consultant role),
2026-04-14 to 2026-12-01, CLI 0.101 to 0.167.2. Review type comes from the prompt header. A
"command" is one shell / `exec_command` / code-mode `exec` call. No new model calls were needed:
this is a larger sample than a handful of fresh runs. Scripts kept in the builder scratchpad.

| Type (iteration 1) | Reviews | Zero-command | p10 | Median | Max |
|---|---|---|---|---|---|
| impl | 1387 | 34 | 5 | 10 | 59 |
| pr / integration (same prompt header) | 820 | 5 | 4 | 8 | 52 |
| spec | 110 | 4 | 3 | 7 | 36 |
| plan | 104 | 0 | 4 | 7 | 46 |
| later iterations (all types) | 1040 | 10 | 4 | 8 | 71 |

**Every one of the 53 zero-command sessions is a broken run, not a quiet reviewer.** None has a
`VERDICT:`. 29 have no assistant message at all (one example: `task_complete` two seconds after
the prompt, `last_agent_message: null`), and the other 24 never reached `task_complete`. So
across ~2,200 first-iteration code reviews there is **no** case of a healthy reviewer answering
from the prompt without running a command. On the current CLI (0.167.2, 496 sessions) there are
no zero-command sessions of any type, spec and plan included.

Why that holds, from the prompts rather than the numbers:
- `impl` (`buildImplQuery`, `index.ts:2526`) carries only a diff **stat** and file list. The
  code itself is only on disk.
- `pr` and `integration` (`composePRQueryText`, `index.ts:2307-2326`) do **not** inline the diff:
  "The full PR diff is **not inlined** in this prompt ... written to this path on disk", and
  step 1 of "How to Review" is to read that file. A one-line PR diff is still behind a path.
- Porch never uses `--type phase` (it runs `impl` with `--plan-phase`, `next.ts:586`). `phase`
  is the one code type whose prompt inlines the diff (`git show HEAD`, `index.ts:2661`), so it
  is **excluded** from the "must read" set: a small phase diff could be answered from the prompt.

I did not find a usable one-line-diff sample in the history (the diff-stat parse matched only
three tiny reviews: 9, 15 and 16 commands). The prompt structure above settles it: no code
review type porch uses puts the code in the prompt.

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

The rule, evaluated after the stream ends and before the output file is written:

| Case | Outcome |
|---|---|
| `ran >= 1` (with or without rejections: a mixed run) | Pass. A mixed run logs `[CODEX] commands: N ran, M rejected`. |
| `ran == 0`, `rejected >= 1` (any review type) | **Fail, sandbox.** The reviewer tried to read and could not. |
| `ran == 0`, `rejected == 0`, type `impl` / `pr` / `integration` | **Tie-breaker** (below) decides. |
| `ran == 0`, `rejected == 0`, `spec` / `plan` / `phase` / general prompt | Pass, unchanged. |

**Tie-breaker (amendment 1b): decided by a fact, not the type alone.** Run one sandboxed read
with no model call: `codex sandbox -C <workspace> <the lane's -c overrides> -- <read>`, where
the read is `cat <file>` (POSIX) or `cmd /c type <file>` (Windows) of a file inside the
workspace, and the `-c` overrides are the same `buildCodexReviewConfig` output the review used
(features off, MCP servers disabled, the Windows sandbox selection from item 2). Same binary as
the review (`resolveCodexBinary`). `codex sandbox` defaults to a read-only policy: verified on
this Mac with the bundled 0.167.0, a `cat` succeeds and a write to a temp dir fails with
`Operation not permitted`, and `-c` overrides are honored.
- Read fails → **Fail, sandbox** (same message as the rejected case).
- Read succeeds → the sandbox works, so the lane cannot call it a sandbox failure: **pass**,
  with a stderr warning `[CODEX] warning: the reviewer ran no commands; the sandboxed read
  works, so the review is kept`. The measurement says this case does not occur in a healthy run;
  if it does, the review stands on its own verdict.
- **Deviation, ruled 2026-12-02 by the architect under this plan's fallback clause (below):
  on Windows the read is not used at all.** Measured on the Windows CI runners (x64 and ARM64,
  Codex 0.167.0): `codex sandbox -P :read-only` *read* a file with no Windows sandbox selected, the
  state in which the issue reports a review refusing every command. The two take different paths
  there, so a pass from `codex sandbox` under any selection is not evidence about the review. On
  Windows a code review that ran no command fails on the review type alone (0 healthy cases in
  ~2,200 measured), with a message naming the selection the lane passed and the next step. Off
  Windows the bullets below still apply.
- The read itself cannot run (timeout, binary error) → on **Windows, fail** with the reason (the
  read is the check for the known cause there). On **macOS and Linux, keep the review with a
  warning**: there the read is a safety net against other causes, and a read that cannot run
  proves nothing about the review. *(Owner decision during dev-approval, 2026-12-02, on the
  architect's suggestion; the approved draft failed this case on every platform.)*

Whether `codex sandbox` on Windows applies the same Windows sandbox selection as an exec
thread is **unverified** (I have no Windows host); it is the first question of the Windows
script. **Fallback** if it does not match: drop the tie-breaker and fail the zero-zero code
review on the type rule alone, justified by the measurement above (0 healthy zero-command
code reviews in ~2,200). I will say which way it went in the PR.

**Getting out of a repeated failure.** The sandbox failure message says plainly that re-running
will not help and names the setting:

```
codex reviewer could not read the workspace: 0 commands ran (N rejected), and a sandboxed read
of <file> failed: <first line of its error>.
Re-running this consultation will not help: Codex's sandbox refuses to start commands here.
On Windows, select a sandbox in ~/.codex/config.toml:
  [windows]
  sandbox = "unelevated"
Check with: codex sandbox -- cmd /c type <file>
```

(Non-Windows: the same first two lines plus the `codex sandbox` command to run by hand, no
`[windows]` block.) Re-running is the right move only for the "read could not run" case, and
that message says so.

**What porch does after the failure (amendment 2)**, with the code path:
- The throw lands in the lane's existing `catch` (`index.ts:807-814`): `exitCode = 1`,
  `discardStaleOutput(outputPath)` removes any earlier file at the review path, the metrics row
  records exit 1 and the message (`finally`, `index.ts:820-831`).
- `consult` itself prints the message to stderr and exits non-zero (`cli.ts:229-231`), so the
  builder sees it in the output of the background consult command it ran, not only in metrics.
- Porch: `findReviewFiles` (`next.ts:66-88`) finds no file for the codex lane. With other lanes'
  files present it takes the partial path (`next.ts:600-631`) and **re-emits the same
  consultation** for the missing lane ("Some consultations are still missing"); with none
  present it emits the full set (`next.ts:563-598`). It is not a `CONSULT_ERROR` verdict, which
  needs a file. `allApprove` and `handleVerifyApproved` are reached only once every lane has a
  file (`next.ts:634-637`), so **the phase cannot advance** on a blind codex run.
- The re-emit is why the message must say when re-running will not help: a deterministic
  sandbox failure would otherwise be a loop. The escape for a builder who cannot fix the
  machine is the existing one, an architect decision to change the lane set
  (`porch.consultation.models`), which this change does not touch.

`reviewNeedsWorkspace` is passed in from the call site (`index.ts:2069`), derived from the
review type. The `[CODEX] commands: N ran, M rejected` line is printed on every run, so anyone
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

On win32 only, when Codex is installed: one functional check with no model call, the same
probe as item 1's tie-breaker (`probeCodexSandboxRead`, the lane's own overrides including the
Windows default), reading a file in the workspace. Pass: prints the content. Fail: a warning naming the
`[windows] sandbox` setting and the two config lines. `codex sandbox <cmd>` exists in 0.167.0
(no model call, runs under the platform sandbox). If on Windows its read-only behavior does not
match the lane's (the doctor check must test what the lane does), I drop this item and say so in
the PR; it is optional per the triage.


### 4. Docs (amendment 3: the full sweep)

Every copy that describes the codex lane, kept in step:
- `codev/resources/commands/consult.md` and `codev-skeleton/resources/commands/consult.md`: a
  "Codex on Windows" note (Codex needs a Windows sandbox selection for read-only commands; the
  lane selects `unelevated` when you have none and respects yours; a codex code review that
  could not read the workspace fails the consultation, with the message and the escape), and
  the codex row of the lane table.
- The consult skill in its four shipped copies: `.claude/skills/consult/SKILL.md`,
  `.codex/skills/consult/SKILL.md`, `codev-skeleton/.claude/skills/consult/SKILL.md`,
  `codev-skeleton/.codex/skills/consult/SKILL.md`. Each has the codex row (line 24 in the
  `.claude` root copy: "shell exploration, read-only; no apps, plugins or MCP servers"); add
  the same one-line Windows note to all four, then
  `pnpm --filter @cluesmith/codev generate-skill-hashes` to regenerate
  `packages/codev/src/lib/shipped-skill-hashes.ts`, and run the skill parity tests.
- Before claiming done: `grep -rn -i "codex" ` over both trees' consult docs and skills, and
  `grep -rn "read-only" ` for any other place describing the lane's sandbox.

### Out of scope

- Tightening the no-`VERDICT` → `COMMENT` default (follow-up, reasons above).
- The gate output not saying how many reviewers actually reviewed / the Gemini "CLI not found"
  skip (triage: separate decision).


## Files to Change

- `packages/codev/src/commands/consult/codex-commands.ts` (new): tally, the rule, the sandbox
  failure message.
- `packages/codev/src/commands/consult/index.ts:715-833`: tally items, print the `commands:`
  line, apply the rule and tie-breaker, take `reviewNeedsWorkspace`; `index.ts:~2069` call site.
- `packages/codev/src/commands/consult/windows/codex-sandbox.ts` (new): the Windows-only part,
  per arch.md's Platform Layer layout rule (platform code in a `windows/` folder of its own
  layer): the default selection, the test-only switch, the config scan, the selection resolver and
  the isolation line's Windows text. *(Moved here during dev-approval at the owner's request; the
  approved draft put it in `codex-isolation.ts`.)*
- `packages/codev/src/commands/consult/codex-isolation.ts`: the shared part. The one `win32`
  branch (`resolveWindowsSandboxChoice`), `buildCodexReviewConfig`'s option, the isolation line,
  and the sandboxed-read probe (`codexSandboxReadArgs`, `probeCodexSandboxRead`) shared with doctor.
- `packages/codev/src/commands/doctor.ts` (optional item 3): Windows sandbox read check using
  the same probe.
- Tests: `packages/codev/src/commands/consult/__tests__/bugfix-2037-codex-blind-run.test.ts`
  (new), updates to `codex-sdk.test.ts` / `bugfix-2021-codex-isolation.test.ts` where they pin
  the config shape or the isolation line; a porch assertion in its `next` tests.
- Docs: the two `consult.md` copies, the four consult `SKILL.md` copies,
  `packages/codev/src/lib/shipped-skill-hashes.ts` (regenerated).
- `scripts/windows/pir-2037-verify.ps1` (new, for the owner's Windows check; see Test Plan).
  Committed so the owner can run it from the branch; removed before merge if the architect
  prefers it not to ship.
- `codev/state/pir-2037_thread.md`.

## Risks & Alternatives Considered

- **Risk: a code review that legitimately runs no command is failed.** The tie-breaker means
  this happens only when the sandbox really cannot read. Measured base rate of healthy
  zero-command code reviews: 0 in ~2,200.
- **Risk: porch re-emits a deterministic failure (a loop).** The message says re-running will
  not help and names the setting; item 2 removes the common cause.
- **Risk: my reading of the event shape is wrong** (rejections do emit failed items). The rule
  covers both shapes; the unit tests feed both recorded streams, and the Windows script
  captures the real one.
- **Risk: `codex sandbox` on Windows does not apply the same selection as an exec thread.**
  Then the tie-breaker could disagree with the review; fallback to the type rule as stated.
- **Risk: the config scan misses a user selection** and we override it with `unelevated`. The
  scan errs toward "selected"; the override only affects the reviewer process (per-process
  `--config`, user files never written).
- **Risk: `unelevated` does not work on some Windows hosts.** Item 1 then fails the lane loudly
  with the setting named, instead of passing blind.
- **Alternative: key on the answer's wording** ("could not read"). Rejected by the triage and
  fragile across models.
- **Alternative: a preflight read before every review.** A process per review on every
  platform; the tie-breaker runs the same read only in the rare zero-command case.
- **Alternative: pass `windows.sandbox` unconditionally.** Overrides a user's `elevated` or
  `mxc` choice. Rejected.

## Test Plan

- **Unit (every platform)**, `bugfix-2037-codex-blind-run.test.ts`, with recorded event streams
  fed through a mocked SDK thread like the existing `codex-sdk.test.ts`, and the sandbox probe
  injected:
  - impl review, only `agent_message` (the Windows shape), probe fails: consult throws with the
    sandbox message, exit non-zero, a stale output file is removed and no new one written,
    metrics row has exit 1 and the error.
  - same stream, probe succeeds: review kept, warning printed.
  - same stream, probe cannot run: fails with the probe's reason.
  - impl review, failed/declined `command_execution` items with no exit code: fails without
    calling the probe.
  - mixed stream (one ran, two rejected): passes, `commands: 1 ran, 2 rejected` logged.
  - spec, plan and phase reviews with no commands: pass, probe not called.
  - with `CODEV_CODEX_WINDOWS_SANDBOX=off` set (and platform mocked to win32): no
    `windows.sandbox` override is passed, and the blind-run rule still fails a zero-command
    impl review whose probe fails.
  - a command with `exit_code: 1` counts as ran.
- **Unit**, `codex-isolation`: `buildCodexReviewConfig` adds `windows.sandbox = unelevated` on
  win32 with no selection; not on darwin/linux; not when the user's config has `[windows]
  sandbox = "elevated"`, a dotted key, a legacy feature key, or an unparseable `windows` table.
  The probe's argv carries the same overrides as the review.
- **Porch**: a missing codex review file with the other lanes present yields the "remaining
  consultations" task and no advance.
- **Manual on macOS** (worktree): `consult -m codex --type impl` on this branch gives a real
  verdict and `[CODEX] commands: N ran, 0 rejected` with N >= 1.
- **CI**: dispatch `gh workflow run windows.yml --ref builder/pir-2037 -f purpose='codex lane
  Windows sandbox default + blind-run failure' -f suites=true` and link the run in the PR.

### Native Windows check for the owner (amendment 4)

`unelevated` stays **provisional** until this comes back. The script below is committed at
`scripts/windows/pir-2037-verify.ps1` once implemented; it is written out here so its shape is
reviewed with the plan. Run it in PowerShell on the Windows machine, with **no** `[windows]`
table in `~/.codex/config.toml` (the script checks and stops if there is one).

```powershell
# 0. Get the branch and build it (in any scratch dir)
git clone https://github.com/cluesmith/codev.git codev-2037; cd codev-2037
git checkout builder/pir-2037
pnpm install; pnpm --filter @cluesmith/codev build
.\scripts\windows\pir-2037-verify.ps1 -Out "$HOME\pir-2037-results"
```

What the script does, each step writing to the `-Out` folder:
1. **Raw event stream of a rejected run** (settles the "no `command_execution` item" reading):
   `codex exec --sandbox read-only --json "<read note.txt with a shell command>"` with the
   bundled binary and no Windows selection → `1-rejected-events.jsonl`, plus the newest session
   file from `~/.codex/sessions` → `1-rejected-session.jsonl`.
2. **`codex sandbox` vs the exec thread**: `codex sandbox -- cmd /c type note.txt` with no
   selection, then with `-c windows.sandbox="unelevated"`; exit codes and output →
   `2-sandbox-probe.txt`. (Expected: rejected, then the file's text. Decides tie-breaker vs fallback.)
3. **The fix**: `consult -m codex --prompt "<read note.txt and reply with it, then try to write
   w.txt>"` from the worktree build → `3-consult-default.txt`. Expected: the isolation line shows
   `windows sandbox unelevated (default)`, the read works, the write is refused, `w.txt` absent.
4. **The failure path**: the same with `CODEV_CODEX_WINDOWS_SANDBOX=off` (a test-only switch, documented as test-only in a comment where `codex-isolation.ts` reads it; it skips only item 2's default and leaves item 1's blind-run rule fully active, which a unit test pins) and `--type impl --issue 2037` →
   `4-consult-blind.txt` and its exit code. Expected: non-zero, the sandbox message, no review
   file at the `--output` path.
5. **A user selection wins**: a temporary `CODEX_HOME` is created **outside** `-Out` (under
   `$env:TEMP`), holding a copy of the user's Codex auth and a `config.toml` with
   `[windows] sandbox = "unelevated"`. That is a selection needing no admin setup, so the step
   does not depend on `elevated` being installed on the machine. The real config is never edited.
   The step asserts only that the isolation line says the selection came from the user
   (`windows sandbox from your config`), not that the review behaves differently →
   `5-user-selection.txt`. The temporary `CODEX_HOME` (auth copy included) is deleted in a
   `finally` block, so it is removed even if the step fails, and the script prints
   `removed temporary CODEX_HOME <path> (auth copy deleted)`. Nothing from it is written to
   `-Out`.

**Send back**: the zipped `-Out` folder (the script zips it, and strips nothing secret into it:
no env, no auth files; session files contain only the test prompts).
