# PIR Review: The codex lane fails loudly when it cannot read the workspace, and selects a Windows sandbox when none is set

Fixes #2037

## Summary

On Windows with no `[windows] sandbox` selected, Codex refuses to start any command in read-only mode, so the codex reviewer read nothing, answered `VERDICT: COMMENT`, and porch passed the phase on it. The lane now counts the commands the reviewer ran and fails a consultation that could not read the workspace (no review file, non-zero exit, so porch re-emits the lane instead of advancing). On Windows it also passes `windows.sandbox = "unelevated"` to the reviewer when the user's Codex config selects none. `codev doctor` gains a Windows check of the same sandboxed read.

**Windows evidence: `unelevated` is unverified on a Windows host.** The owner's Windows check (`scripts/windows/pir-2037-verify.ps1`) has not been run; dev-approval was given without it. Nothing here was observed on Windows except CI, which runs no real Codex review. The macOS results below do not cover the Windows behavior. `unelevated` stays marked provisional in the docs, and the event shape of a refused command (no `command_execution` item) is a reading of Codex 0.167.0 source, not an observation.

## Owner decisions made at dev-approval

1. **Sandbox tie-breaker scope: option 1 with the off-Windows warning.** The zero-command rule and its sandboxed read stay on every platform (the architect's "platform-independent on purpose"), but off Windows a sandboxed read that *cannot run* (timeout, broken binary) keeps the review with a `[CODEX] warning:` line instead of failing it. A read that runs and is refused fails everywhere; every command refused fails everywhere.
2. **Layout: the Windows-only code moved into `consult/windows/codex-sandbox.ts`**, per arch.md's Platform Layer layout rule (platform code in a `windows/` folder of its own layer). `codex-isolation.ts` keeps the single `win32` branch and the shared parts.

## What the lane does now

| Case | Windows | macOS / Linux |
|---|---|---|
| A command ran (with or without rejections) | review kept | review kept |
| Every command refused | **fails** | **fails** |
| `impl`/`pr`/`integration` ran no command, sandboxed read refused | **fails** | **fails** |
| same, sandboxed read cannot run | **fails** | kept, warning |
| same, sandboxed read works | kept, warning | kept, warning |
| `spec`/`plan`/`phase`/general with no command | kept | kept |

Every run prints `[CODEX] commands: N ran, M rejected`. The failure message says re-running will not help and names the `[windows] sandbox` setting (Windows) plus the `codex sandbox` command to run by hand.

Why the zero-command case needs a probe: Codex emits a command's `Begin` only after its process starts (`unified_exec/process_manager.rs`), so a command refused at spawn leaves no `command_execution` item, and a blind review can look like one that ran nothing. Measured from ~3,500 consult sessions in `~/.codex/sessions` on the macOS machine: 0 healthy code reviews in ~2,200 ran zero commands; all 53 zero-command sessions were broken runs with no verdict. `pr`/`integration` prompts do not inline the diff (it is a file path), `impl` carries only a diff stat; `phase` inlines the diff and is excluded.

## Files Changed

- `.claude/skills/consult/SKILL.md` (+1 / -1)
- `.codex/skills/consult/SKILL.md` (+1 / -1)
- `codev-skeleton/.claude/skills/consult/SKILL.md` (+1 / -1)
- `codev-skeleton/.codex/skills/consult/SKILL.md` (+1 / -1)
- `codev-skeleton/resources/commands/consult.md` (+29 / -1)
- `codev/plans/2037-consult-the-codex-lane-runs-bl.md` (+350 / -0)
- `codev/projects/2037-consult-the-codex-lane-runs-bl/status.yaml` (+22 / -0)
- `codev/resources/arch.md` (+18 / -1)
- `codev/resources/commands/consult.md` (+29 / -1)
- `codev/resources/lessons-learned.md` (+3 / -0)
- `codev/reviews/2037-consult-the-codex-lane-runs-bl.md` (new)
- `codev/state/pir-2037_thread.md` (+22 / -0)
- `packages/codev/src/__tests__/doctor-codex-sandbox.test.ts` (+42 / -0)
- `packages/codev/src/commands/consult/__tests__/bugfix-2037-codex-blind-run.test.ts` (+246 / -0)
- `packages/codev/src/commands/consult/__tests__/bugfix-2037-codex-sandbox-read.test.ts` (+105 / -0)
- `packages/codev/src/commands/consult/__tests__/windows-codex-sandbox.test.ts` (+83 / -0)
- `packages/codev/src/commands/consult/codex-commands.ts` (+128 / -0)
- `packages/codev/src/commands/consult/codex-isolation.ts` (+195 / -7)
- `packages/codev/src/commands/consult/index.ts` (+71 / -3)
- `packages/codev/src/commands/consult/windows/codex-sandbox.ts` (+131 / -0)
- `packages/codev/src/commands/doctor.ts` (+58 / -1)
- `packages/codev/src/commands/porch/__tests__/next.test.ts` (+19 / -0)
- `packages/codev/src/lib/shipped-skill-hashes.ts` (+2 / -0)
- `scripts/windows/pir-2037-verify.ps1` (+150 / -0)

## Commits

- `d4b9361d4` [PIR #2037] Move the Windows-only sandbox selection into consult/windows/ (Platform Layer layout)
- `e3c7de73f` [PIR #2037] Off Windows, a sandboxed read that cannot run keeps the review with a warning (owner decision)
- `4b33257f5` [PIR #2037] Thread: dev-approval notes
- `5669ba64d` [PIR #2037] Windows script: run from a .builders\pir-2037 clone so the impl review has builder context
- `a5201087d` [PIR #2037] Config scan: a profile's Windows selection counts only for the active profile
- `0c58a5746` [PIR #2037] Windows script: step 4 uses --protocol spir --project-id and checks the blind-run message
- `29a64ff27` [PIR #2037] Thread: implement notes
- `adc002f5f` [PIR #2037] Windows verification script for dev-approval
- `fa27a2662` [PIR #2037] Docs: codex lane on Windows, in consult.md and the four consult skill copies
- `7cc7094cc` [PIR #2037] codev doctor: check the codex lane's sandboxed read on Windows
- `6a8431dc9` [PIR #2037] Fail a codex review that could not read the workspace; select a Windows sandbox when none is set
- `1c03711e1` [PIR #2037] Plan: Windows script step 5 auth cleanup, no-admin selection; test-only switch
- `8b05037bc` [PIR #2037] Plan revised: measurement, sandbox tie-breaker, porch path, docs sweep, Windows script
- `d28996396` [PIR #2037] Plan draft
- plus the review commit and porch's own `chore(porch)` commits

## Test Results

- `pnpm build` (packages/codev): pass
- `vitest run` (packages/codev), at `d4b9361d4`: 11,472 passed, 116 skipped, 0 failed (511 files)
- `tsc --noEmit`: clean
- New tests: blind-run rule through a mocked SDK thread with recorded event streams (Windows shape with no items, failed/declined items, mixed run, spec/plan/phase/general, the probe's three outcomes on win32/darwin/linux, the test-only switch still failing a blind run); the config scan (active vs inactive profiles, dotted and inline forms, legacy feature keys, unreadable file); the probe's argv and real execution against a stand-in binary; doctor's report; porch not advancing when the codex file is missing and the other lanes approve.
- Manual, macOS: a real `consult -m codex --protocol spir --type impl --project-id 2037` on this branch ran 17 commands, 0 rejected, and returned a real verdict. The probe ran for real against the bundled Codex 0.167.0 (`codex sandbox -P :read-only`): read succeeds, write refused.
- **Windows: not verified on a native host** (see Summary). CI: on-demand Windows workflow on the final head, linked in the PR conversation.

## Architecture Updates

- **COLD** `codev/resources/arch.md`, Consult Architecture: the codex spawn line now shows the Windows `windows.sandbox` override and the post-stream command tally, and a new "Codex blind-run rule (#2037)" paragraph records the rule, why the zero-command case needs a probe (no `Begin` before spawn), the platform split, the porch re-emit behavior, and where the Windows-only code lives.
- **HOT**: nothing. The rule is lane-specific, not a cross-cutting invariant that should change implementation choices elsewhere.

## Lessons Learned Updates

- **COLD** `codev/resources/lessons-learned.md`, 3-Way Reviews, three entries: fail a reviewer lane on stream evidence not answer wording, and check where the evidence comes from (refused-at-spawn leaves no item); `~/.codex/sessions` as a free measurement source for reviewer behavior; a real `consult -m codex` self-review before the gate is cheap and caught two real bugs, with the `--project-id` form that works in this repo.
- **HOT**: nothing new. The existing "verify the real user path" and "check claims against the actual file" lessons already cover the cross-cutting part.

## Things to Look At During PR Review

- **The Windows event shape is a source reading.** If refused commands do emit failed items on Windows, the "every command refused" rule catches it without the probe; if they emit nothing, the probe does. Both shapes are unit-tested; neither is observed on Windows.
- **`configTextSelectsWindowsSandbox`** (`consult/windows/codex-sandbox.ts`) is a line scan, not a TOML parser. It errs toward "the user selected one" (inline `windows = {...}`, unreadable file), so the user's config is left alone when unsure. A form it does not model would apply the default; only the reviewer process is affected.
- **The probe reads a workspace file under `codex sandbox -P :read-only`**, with the review's own overrides. `-P` is required by Codex 0.167.0 for `-C`, and pins the read-only profile so a user's `default_permissions` cannot change what is tested. It prefers a non-dotfile (no `.env`); its output is discarded.
- **A deterministic failure re-emits in porch.** The message says re-running will not help; the escape for a machine that cannot be fixed is an architect decision on `porch.consultation.models`, unchanged here.
- **Not in this change:** the no-`VERDICT` → `COMMENT` default (follow-up, owner decision #1033), and the gate output not counting real reviewers (triage: separate decision).

## How to Test Locally

- **View diff**: VSCode sidebar → right-click builder pir-2037 → **View Diff**
- **Run dev**: `afx dev pir-2037`
- **What to verify**:
  - macOS/Linux: `consult -m codex --protocol spir --type impl --project-id 2037` prints `[CODEX] commands: N ran, 0 rejected` with N ≥ 1 and writes a verdict.
  - Windows: clone into a path ending `.builders\pir-2037`, check out the branch, `pnpm install; pnpm --filter @cluesmith/codev build`, then `.\scripts\windows\pir-2037-verify.ps1 -Out $HOME\pir-2037-results` and read `summary.txt` (rejected-stream item count, `codex sandbox` with and without a selection, the default fix, the forced blind failure, a user selection winning).
  - `codev doctor` on Windows shows a `Codex sandbox` line.
