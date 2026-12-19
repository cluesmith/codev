---
name: porch
description: Protocol orchestrator CLI — drives SPIR, ASPIR, AIR, BUGFIX, PIR, MAINTAIN, RESEARCH and EXPERIMENT via a state machine. ALWAYS check this skill before running any `porch` command. Use when you need to check project status, approve gates, signal phase completion, or manage protocol state. Also use when a builder asks about gate approvals or phase transitions.
---

# porch - Protocol Orchestrator

Porch manages the state machine behind development protocols. It tracks phases, gates, consultations, and transitions. It is a planner: it emits tasks, and the builder executes them.

## Commands

```
porch next [id]                Get the next tasks as JSON (the strict-mode loop)
porch done [id]                Signal the current phase is complete (runs its checks, advances)
porch done [id] --pr N --branch NAME   Record a PR (no phase advancement)
porch done [id] --merged N     Writes nothing: a PR's merged state is read from the forge
porch status [id]              Show current project state and phase
porch progress [id] <percent>  Record your own estimate of how far along the project is: 0, 10, … 100
porch check [id]               Run checks for the current phase
porch gate [id]                Request human approval at a gate
porch pending [--all]          List gates awaiting approval
porch approve <id> <gate> --a-human-explicitly-approved-this
porch verify <id> --ask "reason"    Record the architect's ask for the human's verify-approval (SPIR/ASPIR)
porch verify <id> --skip "reason"   In the verify phase, on the human's word: finish verify without verify-approval
porch repair [--apply]         List records stranded by the old merge order and their repair; --apply commits them for a PR
porch rollback <id> <phase>    Rewind to an earlier phase
porch skip-phase <id> <plan-phase> --reason "..." --a-human-explicitly-approved-this
                               Drop one unbuilt plan phase from an approved plan
porch skip-refresh [id] --reason "..."
                               Record the owed context refresh as skipped (one that cannot be done, or the architect said to pass over)
porch init <protocol> <id> <name>   Initialize a new project
```

Project ID auto-detects from the worktree path when inside a builder worktree. `porch run` was removed — use `porch next`.

**`porch -C <dir> <command>`** runs as if porch had been started in `<dir>`, like `git -C`: before the
command, repeatable, and it prints the directory it resolved on stderr. Use it instead of `cd`-ing into
a builder worktree — a `cd` that persists later nests builders when `afx spawn` runs from there:

```bash
porch -C .builders/spir-42-feature status
```

`-C` grants nothing: `approve` and `skip-phase` still require `--a-human-explicitly-approved-this`.

## The strict-mode loop

Run `porch next`, do the tasks it returns, run `porch done` when the phase work is complete, then `porch next` again. After `porch done` on a reviewed phase, `porch next` hands you the `consult` commands to run (three reviewers by default; `.codev/config.json` `porch.consultation` can change the lanes). Run exactly those, each as a background task. Porch commits only `status.yaml` — commit your own work.

## Your estimate

A builder says how far along its project is with `porch progress [id] <percent>`: when it starts each phase and before each message to its architect. The figure is its own judgment of the whole project, in steps of ten (0, 10, … 100), and may go down; anything else is refused. Porch writes it, with when it was set, to `codev/projects/<id>-<name>/local/estimate.json`, which git ignores, so it commits nothing and never moves a PR's head. Nothing blocks on it. It shows in `afx status`, on the workspace and Tower pages, in the VS Code sidebar, in `afx machine agents`, and in the header of the builder's messages to its architect; a builder that has said nothing shows nothing. Every phase task porch hands out carries this instruction.

## The merge comes last

After the gate that decides the merge (and, for SPIR and ASPIR, the `verify` phase), `porch next` writes the project's final record, pushes it, and hands the merge task: the PR, the head that carries that record, and `codev forge pr-merge` for exactly that head, which runs this workspace's `pr-merge` with its forge settings read inside, never on the line. Merge only from that task, once `codev check pr` reports `CLEAR` on that head; the builder's thread goes in before the merge too. After the merge porch records nothing, so there is no merge to record.

**SPIR and ASPIR verify before the merge.** The builder shows the PR's head running every time and writes it in its thread. The human's `verify-approval` is asked only when the architect asks: the builder records the ask with `porch verify <id> --ask "<reason>"`, and `porch done` in `verify` then requests the gate. Unasked, `porch done` records verify as not requested.

**Records stranded by the old order.** Before this order, porch wrote a project's last records after its PR merged, so they never reached the default branch. `porch repair` lists each one, its merged PR and the repair it proposes, and writes nothing. `porch repair --apply` is a human's act: on a branch cut fresh from the default branch for it, it commits the repairs, pushes, and prints the `pr-create` command; a person reviews and merges that PR.

## Gate approvals

Gates are human approval checkpoints. Each protocol's `protocol.json` defines its gates:

| Protocol | Gates |
|----------|-------|
| SPIR | `spec-approval`, `plan-approval`, `pr`, `verify-approval` |
| ASPIR | `pr`, `verify-approval` |
| AIR, BUGFIX | `pr` |
| PIR | `plan-approval`, `dev-approval`, `pr` |
| MAINTAIN | `maintain-complete` |
| RESEARCH | `scope-approval`, `research-complete` |
| EXPERIMENT | `experiment-complete` |

**Who runs `porch approve`:** the builder, after the architect relays the human's decision. The `--a-human-explicitly-approved-this` flag is **required** — it records that a human decided. A gate message is a notification to a human, never authorization an agent may act on by itself.

```bash
porch approve 42 spec-approval --a-human-explicitly-approved-this
porch approve bugfix-42 pr --a-human-explicitly-approved-this
```

## Dropping a plan phase

Plan phases are copied into `status.yaml` once, on entering `implement`; editing the plan afterwards changes nothing. When a human drops an unbuilt phase from an approved plan, record it with:

```bash
porch skip-phase 42 phase_3 --reason "dropped by owner: superseded by #57" --a-human-explicitly-approved-this
```

**Who runs `porch skip-phase`:** the builder, in its own worktree, after the architect relays the human's decision — as with `porch approve`. Porch commits and pushes `status.yaml` in whichever checkout it runs from, so run from the main workspace root it can land on `main`.

The phase is marked `skipped` with the reason (keep it to one short line) and drops out of the plan; `porch status` keeps listing it, with the reason, after implement. Skipping the last unsettled phase advances to review. Completed phases cannot be skipped — use `porch rollback <id> implement` to redo implementation. If the skip crosses a context-refresh boundary, porch says so: run `/builder-refresh`, then `porch next`.

## Rolling back

`porch rollback <id> <phase>` resets that phase and every later one: gates, build state, plan phases. Each reset phase owes a new review round. Porch numbers it after the rounds already on file, so the old review files stay on disk as a record and no longer count. Run `porch next`: it hands out the build, then the new round's `consult` commands, then the gate. Do not run the reviews by hand.

## Context refreshes

At a boundary its protocol declares (SPIR and ASPIR: entering plan, implement and review, and each advance between plan phases), `porch next` hands a **context-refresh task** instead of the next build task. The boundary is then **owed**: every `porch next` serves that task again until it is **done** or **skipped**. Done is recorded when porch finds the receipt `afx self-refresh` leaves as it clears (`.builder-refresh-challenge`, marked consumed). Skipped is recorded by `porch skip-refresh`, which is only for a refresh that cannot be done (a harness with no in-session clear, a refusal that cannot be fixed) or one the architect said to pass over. Its reason is free text and is shown in `porch status`. A boundary that is done or skipped is never offered again. `porch status` lists each boundary as done (✓), skipped (⊘, with the reason), owed (…, or ! once it has been owed for 10 minutes), or, for records from before porch kept outcomes, "offered, outcome not recorded".

## Checking pending gates

```bash
porch pending                  # List all gates waiting for approval
porch pending --all            # Every record as filed: also those on finished/advanced projects and merged/closed PRs
```

## Critical rules

- **Never run `porch approve` without a human's explicit decision**, relayed to you by the architect
- **Never run `porch skip-phase` without a human's explicit decision**, relayed to you by the architect — it changes an approved plan
- **Never edit `status.yaml` directly** — porch manages all state
- Builders signal phase completion with `porch done`; blockers go to the architect with `afx send architect`
- Strict mode only: soft-mode builders follow the protocol document themselves

## Check overrides and timeouts (`porch.checks`)

Override a protocol check per name in `.codev/config.json` under `porch.checks` instead of forking `protocol.json`. Each entry takes `command` (replace), `cwd` (replace), `timeout_ms` (replace), and/or `skip: true`:

```jsonc
{
  "porch": {
    "checks": {
      "tests":     { "command": "uv run pytest", "timeout_ms": 900000 },
      "e2e_tests": { "skip": true }
    }
  }
}
```

A phase check is killed after 5 minutes unless it sets `timeout_ms` — in `protocol.json` or in its `porch.checks` override. On timeout porch kills the check's whole process tree.

A failed check prints the last 30 lines of its stdout and of its stderr, and the path of a log holding all of it: `codev/projects/<id>-<name>/checks/<timestamp>-<phase>-<check>.log`, one per failed run, the newest 20 kept, ignored by git. Read the log to name the failure, even after a retry passes.

## State storage

Project state lives in `codev/projects/<id>-<name>/status.yaml`, managed automatically by porch. The status file tracks current phase, gate states, consultation results, and timestamps.
