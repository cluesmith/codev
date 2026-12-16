# Plan 2388, iteration 1: answers to the reviews

## Codex (REQUEST_CHANGES)

1. **Phases 1–3 start before #2376 and PR #2379 merge, against the spec.** Agreed, the spec's words and
   the plan disagreed. The wording was the spec's, not the issue's. The issue says to take `main` when
   they merge, because they change the Tower page and the Attention panel.
   - Checked each PR's file list. Phases 1–3 change none of their files except `tower-routes.ts`, where
     PR #2379 changes another function (the page's build stamp).
   - The spec's Constraints and Assumptions and the plan now say the same:
     - the branch takes `main` as soon as both merge, whatever phase is under way;
     - the work on the page and the panel (Phase 4) starts only after that;
     - if they have not merged when Phase 4 is next, the architect is told and decides.
   - The architect is told of this reading in the same message as the plan.
2. **Phase 1's required `PeerLogResponse.coordinatorAnswers` breaks its build until Phase 2.** Agreed.
   The log's types moved to Phase 2, with the route that fills them. The field is optional, since an
   older Tower's log has none.
3. **The spec's scenario 20 (two presses at once) is in no phase.** Agreed, and added in two places:
   - Phase 2: two allows sent together through the tunnel, each answered in turn, the bundle written
     once, two history lines, no reminder after.
   - Phase 5: two real pages, the question gone on the second at its next read.
4. **Phase 4's mocked Playwright suite and Phase 5's real-path run overlap.** Kept both, as the review
   allows. The mocked suite is the only browser check CI's dashboard-e2e runs, and it covers the prefix
   and the refusals. Phase 5 is on demand only. Phase 5 now checks only what mocks cannot (see Claude 7).

## Claude (COMMENT)

1. **Phase 3 omits files that break.** Agreed, each checked against the file. Named in Phase 3:
   - `machine-decisions.test.ts`'s `Exclude<keyof MachineDecisionsReport, …>`, a build failure;
   - `tower-routes.test.ts`'s exact key list;
   - `type-tests/stuck.type-test.ts`, which gains the older Tower's report without the field.
2. **Scenario 20.** As Codex 3.
3. **`peer-storage-migration.test.ts`'s prune `toEqual`.** Agreed; named in Phase 1. So is
   `spec-2296-migration`'s "is the newest step", which becomes "not the newest".
4. **`packages/types/src/index.ts` re-exports by name.** Agreed. Each phase that adds a type names it
   there.
5. **"Hidden for the report it was answered on" lets an in-flight read bring it back.** Agreed. The
   block now stays hidden while the report's question names the registration just answered, and a new
   registration's question shows. A component test renders the stale report after a success.
6. **No words for a role grant's answer in `afx peer log`.** Added: "a person chose what the account's
   coordinator may do (afx peer grant --coordinator), at this machine". This matches today's
   `answerLine` for `grant`.
7. **The browser work is doubled.** Partly taken.
   - Phase 5 now checks only what mocks cannot: a real report, the real answer through the tunnel, the
     grants, two Towers, two pages. The refusal lines, the count and the Overview stay in Phase 4.
   - The pictures stay in Phase 5. The issue asks for the trial Tower with a stand-in cloud in a
     browser, and the gate report shows the owner the real path rather than a mock. Phase 4 takes none.
8. Smaller notes, all taken:
   - `postCoordinatorAnswer` takes the `DecisionsEndpoint` every other post of the Machine view takes.
   - `COORDINATOR_ROW_KEY` moves to `decisionsList.ts`, beside the other row keys.
   - "Nothing on the page answers it" is held by a source test over `apps/web/src`, as the spec says,
     not only within the panel.
   - The added cost on the 2-second read is in Risks, timed once by hand in Phase 3 and written in the
     thread.
   - Deny's Tower log line puts the way before "; N grant(s) removed"; the words are in Phase 2.
