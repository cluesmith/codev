# SPECIFY Phase Prompt

You are executing the **SPECIFY** phase of the SPIR protocol.

## Goal

Produce a specification at `codev/specs/{{artifact_name}}.md` that explores the problem space and the proposed solution well enough that the plan and implementation can follow without re-deciding anything.

## Context

- **Project ID**: {{project_id}}
- **Project Title**: {{title}}
- **Current State**: {{current_state}}
- **Spec File**: `codev/specs/{{artifact_name}}.md`

## What must be true when you finish

- **An existing spec is honored, not rewritten.** If `codev/specs/{{project_id}}-*.md` already exists, it carries the architect's decisions — read it fully and refine it in place. Clarifying questions are for the case where no spec exists yet; when one does, the spec is the answer.
- **Baked Decisions are fixed.** If the issue body has a "Baked Decisions" section (any heading level, case-insensitive), copy it verbatim into the spec's Constraints and treat each item as settled — **do not autonomously override** the architect's choices in Solution Exploration. Raise a genuine problem with a baked decision via `afx send architect` rather than overriding it. If two baked decisions contradict each other, do not choose — **pause**, **flag** the contradiction via `afx send`, and wait for resolution.
- **The problem is characterized before solutions are.** Current state vs desired state, stakeholders, assumptions, and constraints are explicit.
- **Solutions are explored, not assumed.** More than one approach is considered, each with its trade-offs and risks, before one is recommended.
- **Open questions are surfaced and ranked** by whether they block progress, shape the design, or are merely nice to know.
- **Success is measurable.** Acceptance criteria are concrete enough to test against.

{{> protocols/pre-review-spec.md}}

## Output

Write the spec to `codev/specs/{{artifact_name}}.md` using the template below as its interface — these headings, in this order. A section that genuinely does not apply keeps its heading with a one-line `N/A — [reason]` rather than being deleted. Do not pattern-match an older spec in `codev/specs/` that predates this template.

{{> protocols/spir/templates/spec.md}}

Keep the three artifact filenames in sync: spec `codev/specs/{{artifact_name}}.md`, plan `codev/plans/{{artifact_name}}.md`, review `codev/reviews/{{artifact_name}}.md`.

## When you finish

- **Clarifying questions first:** if the answers would change the spec, send them and wait
  rather than guessing — `afx send architect "Spec {{project_id}} questions: 1. … 2. …"`.
- **Draft done:** commit the spec (below), then run `porch done {{project_id}}`.

## Commit cadence

Commit at each milestone, staging the spec file explicitly:
```bash
git add codev/specs/{{artifact_name}}.md
```
1. `[Spec {{project_id}}] Initial specification draft`
2. `[Spec {{project_id}}] Specification with multi-agent review`
3. `[Spec {{project_id}}] Specification with user feedback`
4. `[Spec {{project_id}}] Final approved specification`

After `porch done`, `porch next` hands you the consultation commands for this phase — three reviewers by default, or your project's `.codev/config.json` `porch.consultation` lanes. Run exactly those, each as a background task, then `porch next` again. Do not run any other `consult`. This is the Specify phase: no implementation detail (that is the plan), no code, no time estimates.

There is one review round by default (a project can allow more with `porch.maxIterations`). If a reviewer asks for changes, answer every point in the rebuttal file porch names, revising the spec where you agree; porch then requests `spec-approval` with the verdicts as given, for the human to decide.
