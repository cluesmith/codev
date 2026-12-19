# aspir-2496 thread — Attention: put an open item on ice

## Specify (2026-12-19)

- Architect's brief: build the issue's design section as decided; least UI (one action, one list);
  reuse the Tracking pattern and the web app's shared Button/AlertDialog; press through at 390 px and
  wide before the PR; say the migration version and what gets worse; first stop is the `pr` gate.
- Design choices in the spec: ice records live in a new table `attention_item_ice` (migration v39)
  tied to the item's stay in the Attention log (`attention_item`), so closing ends it and an edit does
  not, with no hook in the file writer. "On ice now" is derived (record open, stay open, date not
  come); a 5 s sweep only claims the dated return's one OFF ICE line. Items on ice stay in `items`,
  marked `onIce`; every waiting count goes through one predicate per side.
- `workspace-views` cannot import `apps/web/src/ui`, so the batch dialog is AlertDialog on the landing
  page and an in-place panel on a workspace's tab.

## Implement — Phase 1, storage (2026-12-19)

- `attention_item_ice` + migration v39; `db/attention-ice.ts`; `recordList` ends a leaving stay's ice
  (`closed`) and a newly ruled stay's (`answered`). Older migration tests updated for the new step.
- `porch progress` is not a command in this porch version, so no estimate could be set.
- Full unit suite: failures not from this change, seen on this machine: `ide-version.test.ts` and
  `ide-server-windows.test.ts` (PATH already holds the running Node's `/usr/bin`), the conversation
  `stream.test.ts` (recorded as pre-existing by Spec 2105), and `spec-2296-comparer.test.ts` once under
  load ~24 (passes alone).

## Phase 1 porch check: the architect's ruling (22:43 UTC 19 Dec)
- Don't rule past the failures and don't fix them a second time. builder-aspir-2492 fixes the IDE PATH tests and the stream allowance case (issue 2485) in one separate commit. The architect will pass me its sha and I cherry-pick that exact commit. Until then porch stays at Phase 1; no bypass.
- The comparer "half-written" case: rerun alone when load is lower, and tell the architect only if it fails alone.
- Meanwhile Phase 2 (Tower: ice/unice routes, ON/OFF ICE lines, `onIce` on reads, counts, peer read, history, SDK) is being written on the branch.
