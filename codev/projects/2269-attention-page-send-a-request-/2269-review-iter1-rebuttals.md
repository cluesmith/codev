# PR 2285 (Spec 2269), review iteration 1: answers to the reviews

The codex lane's first run failed because the model was at capacity, and the same command was run
again. Both of codex's points are taken. Claude's notes are taken except one, which is answered with
a comment.

## codex (REQUEST_CHANGES)

1. **The reply route checked the recipient before the request's state.** Agreed, changed in
   b1efe0f23.
   - After the repeated-press check, `handleRequestsPost` reads `requestStatus` (new in
     `db/attention-thread.ts`). It refuses `request-done` (409) or `request-unknown` (404) before
     it looks for `main`. A repeated press is still answered first, as the spec's edge table
     requires.
   - `recordRequestReply` reads the same status again inside its immediate transaction, so a Done
     racing the reply is still refused.
   - New route test, "refuses an ended or unknown request as such when main has also gone":
     - An ended request with `main` gone gets `request-done`.
     - An unknown request with `main` gone gets `request-unknown`.
     - Neither saves a message or records an entry.
     - An open request with `main` gone still gets `no-recipient`.

     With the new check removed, the test fails.
2. **The dashboard run was still in progress.** Agreed. It finished (run 49233843343, at
   358a5a226) with two failures, both caused by this work, both fixed in 27169a428:
   - The new suite's no-decisions-file scenario had a fixture without `codev/`, so `/api/launch`
     ran `npx codev adopt`. That fails on CI, where codev is not installed, and quietly succeeded
     on the development machine. The fixture now creates `codev/`, and the launch helper asserts
     the workspace was not adopted. With `codev/` removed, that guard fails locally.
   - An existing Tower-page test (`spec-2045-machine-view`, S10) looked up the panel's "Workspace"
     menu by a name that was not exact. Playwright matches it as a substring, so it also found the
     new "Workspace to ask" selector. Both of its locators now use `exact: true`.

   Locally on scratch Towers after the fixes, the requests suite passes 8/8 and S10 passes. The run
   was dispatched again on 27169a428 (run 49241623735) and is named in the PR.

## claude (APPROVE)

1. **`readRequests` read ended requests' rows on every poll.** Agreed, changed. The row query
   skips ended requests with `NOT EXISTS` on `attention_request_done` unless `includeDone` is
   passed, so it now matches the spec's claim. Pruning the tables is recorded as a follow-up.
2. **`requestTargets` gives `[]` for a read with no running workspace.** Kept, with a comment added.
   With no running workspace an older and a newer Tower cannot be told apart, and the one line the
   empty list draws ("No running workspace has a main architect.") is true of either.
3. **Reply refusal ordering.** Changed (codex 1).
4. **Held replies carry no `sent`.** A comment at `reconcile`'s reply branch now says a held reply is
   never sent again.
5. **The review's PR-phase section was a placeholder.** Filled in with this round's dispositions.
