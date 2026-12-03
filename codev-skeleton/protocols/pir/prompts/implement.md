# IMPLEMENT Phase Prompt

You are executing the **IMPLEMENT** phase of the PIR protocol.

## Your Goal

Implement the approved plan, write tests, and pause at the `dev-approval` gate so the human can verify behavior by running the worktree locally. No file artifact is produced in this phase — the retrospective (review file) is written in the next phase, after the human has approved the running code.

## Context

- **Project ID**: {{project_id}}
- **Issue Number**: #{{issue.number}}
- **Issue Title**: {{issue.title}}
- **Plan File**: `codev/plans/{{artifact_name}}.md` (already approved)

## Resumption Check (do this FIRST)

Run `porch next {{project_id}}`. If the response is `gate_pending` on `dev-approval`, the code is already written and you're awaiting review. In that case:

1. Resolve your repo's default branch and the merge-base. The merge-base anchors the diff at the branch's fork point, so commits the base branch picked up *after* you branched don't show up as phantom "scope creep". (`DEFAULT_BRANCH` falls back to `main` if `origin/HEAD` isn't set.)

   ```bash
   DEFAULT_BRANCH=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||')
   DEFAULT_BRANCH=${DEFAULT_BRANCH:-main}
   MERGE_BASE=$(git merge-base "$DEFAULT_BRANCH" HEAD)
   ```

2. Check for feedback:
   - `git diff "$MERGE_BASE"` — has the reviewer made any direct edits to your code?
   - `gh issue view {{issue.number}} --comments`
   - `afx send` queue messages
3. If feedback requires code changes: make them, re-run build + tests, recommit.
4. If feedback is a discussion question: respond and stay in the session.

Otherwise (`tasks` response — first run), continue below.

{{> protocols/pre-review-implement.md}}

## Process

### 1. Re-Read the Plan

```bash
cat codev/plans/{{artifact_name}}.md
```

The plan is your authoritative scope. Stick to it. If you discover the plan is wrong while implementing, stop and signal `BLOCKED` rather than silently deviating.

**Baked Decisions stay fixed.** If the issue body has a "Baked Decisions" section (any heading level, case-insensitive), treat each listed decision as fixed during implementation — do not autonomously substitute alternate languages, frameworks, or dependencies. Raise a serious problem with one via `afx send architect` rather than working around it. If two contradict each other, do not pick one — pause, flag the contradiction via `afx send`, and wait.

### 2. Implement the Code

Follow the plan's "Files to Change" section. Apply the changes.

**Code quality standards:**
- Self-documenting code (clear names, obvious structure)
- No commented-out code
- No debug prints
- Explicit error handling
- Follow project style guide

**Commit cadence:** commit each logical unit separately. Use the format:

```
[PIR #{{issue.number}}] <Concise description of this commit's change>
```

Stage files explicitly:

```bash
git add path/to/changed-file.ts
git commit -m "[PIR #{{issue.number}}] ..."
```

### 3. Write Tests

The plan's "Test Plan" section lists what to verify. Write the corresponding tests:

- Unit tests for new functions
- Integration tests for cross-component flows
- Regression tests for any bug fixes

**Test quality:**
- Test behavior, not implementation
- Avoid overmocking — only mock external dependencies (APIs, databases, file systems)
- Use real implementations for internal module boundaries

### 4. Verify Everything Works

```bash
npm run build    # or project equivalent
npm test         # or project equivalent
```

Both MUST pass before signaling phase complete. If a test is flaky (intermittent failure unrelated to your changes), do not skip it: leave it running, tell the architect, and name it in the review file's Flaky Tests section in the next phase. If it fails a porch check, run the check again.

**Flaky ≠ pre-existing unrelated failure.** If the suite surfaces a *deterministic* failure your diff did not cause (e.g., a stale test broken by another team's earlier refactor, or a type error in an unrelated package), that is **out of scope** — do not fix it, skip it, or quarantine it to force a green. Note it for the review file's Lessons Learned and proceed. Porch's gate `checks` are narrow structural assertions, not a full-suite proof; making an unrelated red go green is scope creep, not diligence.

### 5. Push Your Branch

```bash
git push -u origin "$(git branch --show-current)"
```

So the reviewer can pull / inspect from elsewhere if they want.

### 6. Signal Phase Complete

```bash
porch done {{project_id}}
porch next {{project_id}}
```

PIR's `implement` phase has no AI consult — the `dev-approval` gate becomes pending immediately, and the human is the sole reviewer of the running code. (The consultation runs later, in the `review` phase, after the human approves the gate and the PR is opened.) Porch does not notify the architect — tell them:

```bash
afx send architect "Project {{project_id}}: dev-approval ready for approval (run it with: afx dev pir-{{project_id}})"
```

### 7. End Your Turn With a Code-Review Summary (Prose, Not a File)

When the gate goes pending, output a short prose summary in the pane to orient the human reviewer. This is **not** a committed file — it's a transient message to help them inspect the change. Structure:

> **What changed**: 2–3 sentence summary.
>
> **Files**: `git diff --stat "$MERGE_BASE"` style list — paths and +/-. (Resolve `$MERGE_BASE` once per session: `DEFAULT_BRANCH=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||'); DEFAULT_BRANCH=${DEFAULT_BRANCH:-main}; MERGE_BASE=$(git merge-base "$DEFAULT_BRANCH" HEAD)`. Anchoring at the merge-base excludes commits the base branch picked up after you branched.)
>
> **Test results**: `npm run build` ✓, `npm test` ✓ (X tests, Y new).
>
> **Things to look at**: tricky spots, platform-specific behavior, anything you want the reviewer to focus on.
>
> **How to test locally**: VSCode → right-click builder → **Run Dev**, or `afx dev pir-{{project_id}}`. View diff via VSCode → **View Diff** (auto-detects the repo's default branch).
>
> Ready for review — type feedback here. Once the human approves, the architect relays it and I record it with `porch approve`.

Then **stay in the interactive session**. Do not exit. Wait for the next message. When the architect relays the human's approval, run `porch approve {{project_id}} dev-approval --a-human-explicitly-approved-this`, then `porch next {{project_id}}` to start the review phase.

(Optional: if your team prefers an issue-thread record, you can also post a one-line comment on the GitHub issue pointing reviewers at the worktree branch. The summary itself stays in the pane — don't duplicate it as a committed file. That's the next phase's job, and that file will be a proper retrospective with arch + lessons updates, not a transient dev-approval note.)

## Signals

Signals are informational — `porch done` is what moves porch.

```
<signal>PHASE_COMPLETE</signal>          # Implementation + tests done and porch done run
<signal>BLOCKED:reason</signal>          # Cannot proceed
```

## What NOT to Do

- **Don't write `codev/reviews/{{artifact_name}}.md` in this phase** — it's the next phase's artifact, with a different shape (retrospective with arch + lessons updates)
- Don't add features not in the plan — scope creep is a `BLOCKED` signal, not a free expansion
- Don't run `porch approve` on your own initiative — only when the architect relays the human's approval
- Don't push to the default branch — only to your builder branch
- Don't squash commits — let the merge commit preserve history
- Don't open the PR yet — that's the `review` phase
- Don't exit the interactive session at the gate

## Handling Feedback at the Gate

The reviewer will run your code via `afx dev` and test it. They may:

- Approve immediately → the architect relays it; you record it with `porch approve` and move to the `review` phase
- Type feedback in the pane / send via `afx send` / edit code in the worktree / comment on the issue
- Ask clarifying questions about specific files or behaviors

When they provide feedback:

1. If it's code feedback: make the change, run build + tests, recommit
2. If it's a discussion question: answer it in the pane
3. Push. No porch command is needed — the phase has no consultation to re-run, and the gate stays pending

The gate stays pending until the human approves.
