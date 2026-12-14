# Plan 2269, iteration 1: answers to the reviews

Both reviewers asked for changes. I agreed with nearly every point, and the plan is rewritten to
take them in. It now has seven phases: Phase 2 is split into routes, and into the overlay and counts.

## codex (REQUEST_CHANGES)

1. **The Done notice must be decided atomically.** Agreed. `recordRequestDone` now returns
   `{ outcome, owed }`, with `owed` decided inside the same immediate transaction as the insert.
   SQLite serializes it with the answer's transaction, so a Done and an answer racing it are each
   ordered only one way, and the notice follows that order. Phase 1 tests both orders.
2. **The offline case must show delivery once `main` is back.** Agreed. Phase 7's offline scenario
   now stops `main`'s terminal, sends a request (the thread shows it not yet with `main`), starts
   `main` again with the stand-in, and checks the held message reaches it and the thread shows it
   delivered.
3. **#2268 as a dependency of Phase 4 (now 5).** Agreed in substance. Phase 5 merges main first if
   #2268 has landed. If not, Phase 5's tests assert only what this work adds (the entries passed,
   reply, Done), never `Thread`'s own rendering, and they run again after the merge. Main has #2268
   before Phase 7 in every case. I did not make Phase 5 wait on another builder's merge, because
   the card's coupling to `Thread` is one prop.
4. **A test for an older Tower against the new page.** Added to Phase 5: a host with the new members
   and a document without `requests` shows neither the form nor the Requests group.
5. **Cut the workflow comment change.** Cut. The suite joins the decisions config, and the CI step
   is unchanged.

## claude (REQUEST_CHANGES)

1. **Neither request route checks that the id is a request.** Right, that was a real hole: a reply
   could have landed in an item's thread. Both `POST api/decisions/requests` (with `id`) and
   `…/requests/done` now refuse a non-request id `invalid-request` and an unknown one
   `request-unknown` before recording (Phase 2). There is a test and a risk row.
2. **Held reply drafts collide with ruling drafts.** Settled in Phase 5's "Design decisions" block:
   - Reply drafts live in the ruling store, through an optional fifth argument to `useRulingState`.
   - Held replies take keys from the same allocator and render in the one `HeldDrafts`.
   - The landing panel's `onHolds` counts them unchanged, because it reads `store.ruling.held`.
   - The form's draft is its own small hook. It is not per workspace, and it never holds anything.
   - Existing four-argument callers, the embedding page's included, are unchanged.
3. **`patchedReport` is the wrong patch.** Agreed. Phase 6 uses a separate requests patch keyed by
   workspace path that sets `requests` only, with a test on a no-file workspace.
4. **The predicate's other homes.** The predicate now lives in codev-types as a runtime export
   (`REQUEST_ID_PREFIX`, `isRequestId`), as `DECISIONS_API` does. Tower, the lint and the CLI import
   it there; `renderThread` and `attentionAnswer` are named. The views keep a literal copy in
   `itemId.ts`, held to codev-types' by a test beside the `DECISIONS_API` one.
5. **`towerWorkspaceAttention` and the normalized key.** Both count functions now take the count as
   a parameter and stay pure:
   - `tower-routes.ts` passes `waitingRequestCount(getGlobalDb(), normalizeWorkspacePath(root))`.
   - `readMachineStatus` gains a `waitingRequests` member on `MachineStatusSources`, so the existing
     tests keep their seam.
6. **`storedText`.** Named in Phase 2. It is applied before any comparison, so a repeated press with
   a lone surrogate matches.
7. **The test for an older Tower against the new page.** Added, as codex 4. "Another Tower: plain"
   is asserted in Phase 3.
8. **Phase 2 is large.** Split into Phase 2 (types, messages, routes, wiring) and Phase 3 (the
   overlay, `requests` on the machine report, the counts). Phase 5 stays one phase: its dashboard
   host part is two small functions, and the views need it to be exercised.
9. **The `LIKE` does not use the index.** Agreed. Every request query uses the range
   `item_id >= 'request.' AND item_id < 'request/'`.
