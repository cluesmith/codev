# Plan 2496 — rebuttal, iteration 1

Both reviewers asked for changes. Every point is accepted, and the plan is revised.

## Codex
1. **All-or-nothing batch.** Accepted. `iceItems` checks every id before writing anything (each needs exactly one open stay), and a `save` that throws rolls the whole immediate transaction back. Tests: a valid id followed by an unsettled one, and a late save failure.
2. **Rule-route order.** Accepted. `endAnswered` runs after the splice and before `threads.log?.ruled`, so the log hook finds the record already ended. A route-level test pins this order.
3. **machine-status.ts caller.** Accepted. Its `machineWorkspaceDecisions` call gets the workspace's ice through a new `iceNow` source, and it has a test.
4. **Role in two trees.** Partly accepted. There is no `codev/roles/machine-manager.md`: the role resolves from the package skeleton, as Spec 2299 found. The plan now says so.
5. **Drafts across the move; removal, canonicalization, export.** Accepted. Tests added for each: drafts survive the move, removal and canonicalization leave records on their stays, and the archive is unchanged.

## Claude
1. **Rule-route order.** Same as Codex 2. Accepted.
2. **`DECISIONS_REFUSAL_STATUS`.** Accepted. The status (409) is added in Phase 1 alongside the code.
3. **Stopped-workspace words.** Accepted. New route kinds `ice` and `unice` get their own words.
4. **Sweep sender and frame.** Accepted. The sweep writes through the same save as tab messages (`DECISIONS_TAB_SENDER`, the `[USER via Attention tab → …]` frame), shared with the routes.
5. **Grep mitigation and the card's `asks`.** Accepted. The grep is dropped in favour of a test for each named count site; non-count `currentRuling === ''` checks stay, including the card's ask and answer.
6. **Duplicate ids.** Accepted. `iceNow` leaves out an id that has more than one open stay. The route already refuses duplicates.
7. **Phase 2 too large.** Accepted. The sweep is now its own phase (Phase 3), for seven phases in all.
