# Phase 5, iteration 2: responses to review

Fix in commit 25c7e42cd.

## Codex (REQUEST_CHANGES): taken

**An item's `qa` entries were checked only as a list.** Agreed: the shared `DecisionCard` reads each
entry's `kind`, `time` and `markdown`, plus `name` for an answer and `answered` for a question, so
`qa: [null]` would have thrown in the view. `reportShapes.ts` now checks each entry as the
`DecisionQaEntry` union ("asked" with time, markdown and answered; "answer" with name, time and
markdown). A check of everything else the card reads found three more gaps, checked now as well: a
stamp's optional `timeOnly` (only `true`) and `unconvertedReason` (one of the three known reasons), and
each item problem's kind (one of the four). Tests: the accepted contract now has both Q&A kinds, an
unconverted stamp and a time-only stamp; nine more malformed cases are refused (an entry that is null,
of no known kind, a question with no markdown or a bad answered flag, an answer with no name or time,
an unknown item problem, an unknown unconverted reason, a time-only flag that is not true).

## Claude (APPROVE)

No changes asked. Its three notes are for phase 6 and are recorded in the thread: grow `reportShapes`
if the view reads more fields; export the Decisions tab's file-problem words from workspace-views
rather than restating them; `openDecisionCounts` gives 0 for a running workspace whose file cannot be
read, and its note in the list says why.

Checks after the fix: the Site tests (11 files, 189 tests) pass; apps/web `tsc --noEmit` and the
type-check of the new test files are clean.
