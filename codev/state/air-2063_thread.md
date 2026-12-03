# air-2063 thread — spec and plan reviewers: ask what can be cut

## Implement

- Added one Focus Areas item, last in the list, to `spec-review.md` and `plan-review.md` for spir and
  aspir in both `codev/` and `codev-skeleton/` (eight files, one line each). The pairs stay
  byte-identical.
- Style: the issue gives the line as `**What can be cut**: …` and also says to match the list's
  style. Every existing item is `- **Name** — text`, so the new item uses the em-dash form; the
  sentence after it is the issue's wording, unchanged.
- Test `packages/codev/src/commands/consult/__tests__/air-2063-what-can-be-cut.test.ts`: each file
  carries its line once and as the last Focus Areas item; the spec line never lands in a plan
  prompt or the reverse; codev and skeleton copies are equal; and `consult -m codex --protocol
  <p> --type <t>` (all four pairs) hands the codex SDK an instructions file carrying the line.
  The SDK is mocked; no real review runs. Everything is read as LF.
- Existing guards on these files (Spec 1280 no-deletion baselines, Spec 746 baked-decisions) only
  forbid deletions, so the addition passes them without touching baselines.

## PR #2064

- CMAP: codex REQUEST_CHANGES, claude APPROVE.
- Codex's only issue: branch seven commits behind main. Not acted on: those commits are Tower-page
  work (#2060) with no overlap with consult or the prompts, and GitHub reports the PR MERGEABLE
  (BLOCKED on review, not BEHIND).
- Claude's notes: took the third (Focus Areas helper now counts every `- ` item, not only bold
  ones). Left the unmocked codex binary lookup (same real path the codex lane tests use). Flagged
  to the architect, not changed: the plan-review line says "the spec does not need" four lines
  above "do not re-litigate spec decisions". That is the owner's ruled wording.
- Architect (main) ruled on the flagged wording: the four plan-review.md files now say "the spec
  does not require" (spec-review line unchanged). Em-dash style accepted; no need to merge main.
