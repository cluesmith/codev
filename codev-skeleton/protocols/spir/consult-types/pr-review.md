# PR Ready Review Prompt

## Context

You are performing the final self-check during the Review phase — the builder has completed all implementation phases, written the review document, and opened the PR you are reviewing. This is the last check before the work goes to the architect for integration review.

## Focus Areas

- **Completeness** — all spec requirements implemented, all plan phases complete, the review document written (`codev/reviews/<id>-<name>.md`), and commits in the `[Spec <id>][Phase: <plan-phase>]` format.
- **Test Status** — all tests pass, coverage is adequate for the changes, and any flaky pre-existing test is named under Flaky Tests (reported and left running, not skipped).
- **Code Cleanliness** — no debug code, no stray `TODO` / `// REVIEW:` left unaddressed, code properly formatted.
- **Documentation** — inline comments clear where needed, the review document comprehensive, new APIs documented.
- **PR Readiness** — the PR merges cleanly into its base (the integration branch the PR targets), commits are atomic and well-described, and the diff size is reasonable.

## Scope

Do not flag the syntax of `git diff` examples that appear in review-file prose (e.g. `git diff ci..HEAD` inside a "Files Changed" caption or "How to Test Locally" section) — quoted diff syntax is documentation, not a command. Apply two-dot/three-dot scrutiny only to diffs you compute yourself.

Do not request changes for commit history — renaming, squashing or reordering commits, or rebasing onto the base when the PR merges cleanly (a real merge conflict is in scope) — or for porch's own `chore(porch): …` commits, which porch writes when it records project state.

## Verdict Format

Provide your verdict in exactly this format — `consult` parses it:

```
---
VERDICT: [APPROVE | REQUEST_CHANGES | COMMENT]
SUMMARY: [One-line summary of your assessment]
CONFIDENCE: [HIGH | MEDIUM | LOW]
---
KEY_ISSUES:
- [Issue 1 or "None"]
- [Issue 2]
...

PR_SUMMARY: |
  ## Summary
  [2-3 sentences describing what this PR does]

  ## Key Changes
  - [Change 1]
  - [Change 2]

  ## Test Plan
  - [How to test]
```

- `APPROVE`: ready for the architect's review.
- `REQUEST_CHANGES`: issues to fix on the PR before the architect reviews it.
- `COMMENT`: minor items; can proceed but note the feedback.

The `PR_SUMMARY` block can be used directly as the PR description.
