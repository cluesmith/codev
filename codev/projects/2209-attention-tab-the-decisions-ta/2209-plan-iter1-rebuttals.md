# Plan 2209, round 1: answers

Reviewers: Codex (REQUEST_CHANGES), Claude (COMMENT). Every point was taken.

## Codex

1. **Removing threads with a workspace contradicts the approved spec.** Agreed: an approved decision
   is not the plan's to change. It is out of the steps, and is now a question for the gate with a
   recommendation. With no answer, the spec stands.
2. **"Closed row".** Agreed: it meant an open item's collapsed row. Both places now say so.

## Claude

1. **The message header changes in step 1, not step 5.** Agreed, and now said: one function writes the
   header of questions and rulings. The two test files are named, `messaging.ts` is listed, and the
   names test reads text and labels, not comments.
2. **"Attention 5" in step 4.** Agreed: step 4 asserts "Decisions 5", and step 5 changes the word.
3. **`WITHDRAWN` and the opening messages.** Agreed, added to step 6.
4. **`superseded`, and a message cleared out after 30 days.** Agreed, both stated in step 1, and the
   second has a test.
5. **Where a held message is worded.** Agreed: in `packages/sdk/src/hold-verdict.ts`, now listed.
6. **Step 1 is the largest.** Agreed: two commits, with the seam named.
7. **The 2 ms budget.** A measurement reported in the PR, not a test.
8. **`fingerprint` passes through unchanged.** Agreed, stated.
9. **Times in the viewer's clock.** Agreed, added to step 2's tests.
10. **An older page and an unknown kind.** Agreed, stated.

The suggested cut (`afx attention show` and its route) is kept, since the approved spec names the
command.
