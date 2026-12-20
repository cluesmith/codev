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

## The comparer "half-written" case: a test fix (architect's (a), 22:46 UTC)
- It failed 3 of 3 when its file ran alone, and passed as the single case. The test writes 'One?' then 'Two?' (same size) one tick apart. 198 of 200 back-to-back write pairs on this machine shared an mtimeNs. The parse cache keys on mtimeNs, size and inode and serves the stale read, a miss its own header accepts. So it's the test, not the product.
- Fix, in its own commit: each of those writes gets a distinct mtime via utimes, with a comment saying why. What the case asserts is unchanged. 5 of 5 runs of the file pass. This goes in the review.
- Cherry-picked builder-aspir-2492's 459603ae (the IDE PATH and stream allowance tests) alone, as 16e83b716. My PR does not say Fixes #2485.

## Tower phase done (00:40 UTC 20 Dec)
- Porch's build and tests checks passed on the tower phase; porch moved to plan phase `sweep`.
- Added the SDK tests the plan named for `iceDecisionItems` / `uniceDecisionItems` (4aeea4452).
- `onIce` was already folded into the document `version` in thread.ts; no change needed.
- session-manager.test.ts "spawns a shellper and returns connected client" failed porch's tests check twice: `/bin/echo` exits before the size assertion and the dead session is rightly removed. Pre-existing race, nothing in this branch touches terminal/. On the architect's choice (a), the test now runs `/bin/sleep 30`, killed by its cleanup (b7c4bbb03). Name it in the PR beside the comparer fix.

## Sweep phase done (20 Dec)
- `servers/attention/ice-due.ts`: `sweepIceDue`/`startIceDue`, every 5 s, started after reconcile beside the follow-up sweep and stopped with it. Running workspaces only; a copy awaiting cutover waits. Claim and line in one transaction; a save that throws undoes the claim and is retried on the next sweep. An item with no architect to tell comes back with no line.
- The line goes through Tower's own tab save (`saveAttentionTabLine`, newly exported from tower-routes.ts), so it carries the owner's frame, like the routes' ice lines.
- Tests: `attention-ice-due.test.ts` (8). Build and full tests passed porch's checks (5ecb66f71).

## Manager phase (20 Dec)
- `AttentionState.iced` (since, epoch ms) and `waits` false on ice; `now.iceUntil` carries the date for the line. New changes `iced` (detail: until ISO or null) and `thawed`. A thaw is not told when the item got a word in the same comparison (ruled/worded only); closed while on ice is `closed` only.
- `thawed` wakes as `WAITING` when the item waits as last compared; `iced` always rides. Filed then iced before the manager was told: no wake.
- Words: "the person put it on ice until they say" / "until 24 Dec 2026 17:30" (local time), "back from ice".
- Deviation from the plan: `itemEntries` does not take an ice map. The items it gets already carry `onIce` (laid over in `withItemThreads` in the tower phase), so the comparison reads that one source.
- A start or end on ice that is not a time fails the workspace's comparison (as a bad Track time does), rather than be found changed every tick.
- Role: one bullet in "Notifying the person" of codev-skeleton/roles/machine-manager.md. Tests: spec-2496-manager.test.ts (16).

## CLI phase (20 Dec)
- `afx attention ice <ids...> [--until <date>] --a-human-explicitly-approved-this`: refused without the flag before Tower is even probed. `--until` uses the existing `parseDayOrInstant` (a day is 00:00 in this machine's zone; a time needs its zone) and must be in the future. `afx attention unice <ids...>`.
- The routes answer with the document but not which ids were already on ice, so both commands read the document first and compare. Each id is reported only from what Tower read back after the call (`onIce` set, or cleared); otherwise it is an error. A document without `onIce` means an older Tower: "restart Tower" error, as a 404 route does.
- `show` (live thread and from the log) prints the ice lines under the heading; `history` prints them indented under each item line. An open record whose date has passed but has not been claimed yet prints as "Was on ice … (at its date)", since it no longer counts as on ice in any read.
- `afx machine attention`: items on ice leave the count and are listed after the others under "On ice" ("until you say" / the date). `afx machine` itself already had the lower `openDecisions` from the tower phase.
- Tests: additions to attention-cli.test.ts (12) and new spec-2496-cli-render.test.ts (7).
- First `porch done` failed 4 tests (machine-commands, peer-reads-2449): the tower phase had put fixture item z-1 on ice, and the old render ignored it. Tests updated to the spec's output; the On ice rows now keep the item's recommended word, Impact line and first-seen time (00adb01c1). Second run: build 67 s, tests 467 s, passed.

## Views phase (20 Dec)
- Shared views: `isOnIce`; `isWaiting` now leaves an item on ice out (counts and grouping only; the card still tests `currentRuling` to offer asking and answering). Host members `iceItems` / `uniceItems`, both optional; the store's handlers carry `ice` only when the host has both, and a card shows its controls only when the item carries `onIce` (an older Tower sends none).
- Card: Put on ice (one press, until you say) and until… (a day field in place; today or earlier refused in the field, no request). On a card on ice: since/until and Bring back. While either is in flight the whole card is read-only (`RulingState.icing`); a refusal shows on the card (`iceRefusals`).
- Deviation from the spec: the ice buttons are a row of their own directly under the card's actions, not inside that row. The row is `nowrap` once there is something to send, so the send button and Ask stay side by side with a phone's keyboard up (Issue #2365); two more buttons there would push one off a 390 px screen.
- Deviation (least UI): the batch offers one choice per architect only when more than one architect has open items. With one, that choice is the same set as "All open items".
- Workspace tab: items on ice leave their kind groups for a collapsed On ice group directly above Tracking, in the file's order; each row opens to the item's own card. "Nothing needs your attention." shows when only items on ice remain. Put on ice… opens its choices in place above the item groups. A batch refusal stays in the form and the store reads the document again.
- Landing page: `decisionsList` keeps items on ice in `iced` (rows' order, not by kind), narrowed by the menu, counted nowhere; a workspace with only those stays in the menu, counted 0. The On ice group sits above Tracking. A row's Bring back goes straight through its workspace's host. Put on ice… in the header opens the shared `AlertDialog` with the shared `Button`s; with every workspace shown and more than one that has open items, it asks which workspace first. A refusal stays in the dialog and the page reads again.
- Drafts: the store keys them by item id and on-ice items stay in `items`, so an unsent answer or question stays with the card into and out of On ice (tested).
- Tests: DecisionsView.ice.test.tsx (25), decisionsList (3), DecisionsPanel (8).

## Docs and e2e phase (20 Dec)
- Docs in both trees: decision protocol section 3i (the two lines; an item on ice is not ruled, neither act on it nor withdraw it; Tower keeps the ice, an edit keeps it, closing ends it) and a mention in "What the tab reads"; the afx skill's `afx attention` block (all four copies, still byte-identical); `afx attention ice and unice` and an "On ice" paragraph in the command reference; one bullet in the architect role; `attention_item_ice` (v39) beside the Attention log in arch.md.
- New e2e `spec-2496-ice.test.ts` (ICE_SUITE, listed suites of `playwright.decisions.config.ts`): Tower page and workspace tab, each at 390 px and 1440 px, on a scratch Tower (own port 14196, own CODEV_AGENT_FARM_DIR and SHELLPER_SOCKET_DIR under my scratchpad; never the live Tower or a real decisions file). Each run: park from the card (count 3 → 2, On ice 1, "until you say"), Bring back (count back to 3), a card park until a day via the day field (row says the day), a park four seconds ahead through the route that comes back by itself with no reload, then Put on ice… for all three. `main` (the claude stand-in) receives exactly the expected `ON ICE`/`OFF ICE` lines in order. 4 passed (2.0 min).
- Surprise worth knowing: web-2's lines went to `main`, since no `web` architect runs; that is the spec's rule (the architect a question goes to), and my first test wrongly expected none. Also, the stand-in records a message's lines one by one, so "one message per architect" cannot be checked from it; the `iceMessages` unit tests carry that.
- Looked at the screenshots myself (codev/reviews/2496-attention-the-owner-can-put-an/): at 390 px the card's Put on ice / until… row sits under Ask its architect; the On ice row shows since, until and Bring back without sideways scroll; the batch dialog offers All / main's / web's. On the Tower page an On ice row that was open as a card stays open after the park (same row key): continuity, not a bug.

## Review phase, PR round 1 (20 Dec)
- PR #2513 opened. Porch's PR lanes: Codex REQUEST_CHANGES (strict `until`; `now` taken before the file read), Gemini APPROVE (its "repository moved" note was my own fix commits during the lane).
- The architect's integration review (Codex and Gemini lanes) added: the rule route's ice step could fail a press whose ruling was already written; the Put on ice… dialog unmounted with its refusal unseen when the list emptied and reopened by itself; small: a past-due record ended `answered` with no line, and stale card ice refusals.
- All fixed, each new test run first against the old code (it failed) and then the new (it passed). Suites: workspace-views 754, web 2814, codev's Attention/decisions/ice files 1411, all passed. One push for everything, on the architect's word.

## CI's Tower Integration Tests (20 Dec)
- The architect pressed through on my scratch Tower (port 14296, stopped afterwards, nothing left): passes.
- CI failed 9 tests in peer-coordinator-walkthrough.e2e.test.ts and peer-reads.e2e.test.ts: their exact-shape expectations lacked the peer read's new `onIce: null`. Mine. Porch's unit check excludes `*.e2e.test.ts`, so CI ran them first. Reproduced locally (9 failed; I started that run at load 26 without checking first, a slip), fixed both expectations, 23/23 passed (started at load 16.9). Main (77102a57b) merges without conflict, so it is not merged in.
