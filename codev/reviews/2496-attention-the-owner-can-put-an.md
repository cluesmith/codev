# Review: Attention — the owner can put an open item on ice

## Summary

The owner can now set an open Attention item aside without answering it ("Put on ice"). It can be parked until they say or until a date. It leaves every waiting count and comes back on their word or at its date. The architect is told once on each side (`ON ICE` / `OFF ICE`). This shipped in seven plan phases: storage, tower, sweep, manager, cli, views, docs_e2e. Tower keeps the ice in a new table `attention_item_ice` (migration **v39**), beside the item's stay in the Attention log. It is never written into the decisions file.

## Spec Compliance

- [x] Landing page at 390 px and desktop: park from the card, the count drops, On ice shows "until you say", Bring back restores it, with no reload (views; e2e `spec-2496-ice.test.ts`)
- [x] A dated park returns by itself at its date and counts again (sweep; e2e uses a park four seconds ahead)
- [x] The same from a workspace's own Attention tab, with its badge dropping and rising (views; e2e)
- [x] Put on ice… takes all of one architect's items, or all of the workspace's, in one press (views; e2e)
- [x] Exactly one `ON ICE` and one `OFF ICE` line per park and return; a repeated press sends nothing (tower, sweep; `iceMessages` unit tests, e2e line order)
- [x] Answering from the On ice list rules the item, ends its ice and sends `OFF ICE …: answered by the owner` (storage, tower)
- [x] Closing an item on ice ends the ice (`closed`) and sends nothing; an item filed again under that id is not on ice (storage)
- [x] An architect's edit leaves the item on ice (storage: the record is tied to the stay, not to the file)
- [x] The Machine Manager is not woken for `iced` (it rides along as `ALSO`), and is woken as `WAITING` for `thawed` (manager)
- [x] `attention.waiting`, `openDecisions`, `afx machine`, `afx machine attention` and the comparer's waiting line leave items on ice out (tower, cli, manager)
- [x] The peer read carries `onIce` and a reader shows the lower count; an older Tower's read (no `onIce`) counts as before (tower; peer-reads tests)
- [x] `afx attention ice` is refused without `--a-human-explicitly-approved-this`; `unice` brings items back; `show` and `history` print the times on ice (cli)
- [x] The migration runs on a fresh database and on an existing one; the migration-number test passes (storage)
- [x] An embedding page's existing host compiles unchanged; a document without `onIce` shows neither the action nor the list (views: host members `iceItems`/`uniceItems` are optional)
- [x] Docs in both trees: decision protocol 3i, the afx skill's `afx attention` block (all four copies), the command reference, and an architect role bullet (docs_e2e)
- [x] Unit tests for storage, routes and refusals, the sweep, the lines, the counts, the comparer, the views, the landing list and the CLI. Twenty screenshots, 390 px and 1440 px, are in `codev/reviews/2496-attention-the-owner-can-put-an/`
- [x] The PR states the migration number (v39) and what gets worse

## Deviations from Plan

- **sweep:** The plan named an `enqueueIceLine`. Instead, the sweep saves its line through Tower's own tab save (`saveAttentionTabLine`, exported from `tower-routes.ts`), so there is one writer and the line carries the owner's frame, like the routes' lines.
- **manager:** `itemEntries` does not take an ice map. It reads `item.onIce`, which `withItemThreads` already lays over the items, so there is one source.
- **cli:** `ice`/`unice` first read `GET api/decisions` to report which ids were already on ice or not on ice, because the routes return the document and not a per-id outcome. Each id is reported only from what Tower reads back after the call.
- **views:** The ice buttons are a row of their own under the card's actions, not inside that row. The actions row is `nowrap` (Issue #2365, keyboard up on a phone), and two more buttons would push one off a 390 px screen.
- **views (least UI):** The batch offers a choice per architect only when more than one architect has open items. With one architect, that choice is the same set as "All open items".
- **views:** A landing-page On ice row's Bring back calls its workspace's host directly.
- **docs_e2e:** The plan did not name the bullet in `roles/architect.md` (both trees). I added it because architects receive the lines and must not act on, or withdraw, an item on ice.

## Consultation Feedback

The project's consultation lanes are `codex` and `claude` (`.codev/config.json` `porch.consultation.models`), so there was no Gemini lane. No phase had a `CONSULT_ERROR`.

### Specify Phase (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: Reopening a stay revives its ice → **Addressed**: closing ends the record (`ended_by = 'closed'`) in `recordList`'s transaction; a reopened stay is not on ice.
- **Concern**: A record whose date has come blocks re-parking until the sweep runs → **Addressed**: the ice route claims it first, then inserts the new one, in one transaction.
- **Concern**: The sweep must skip closed stays → **Addressed**: by construction (closed records are ended), with tests.
- **Concern**: History cannot represent `closed` → **Addressed**: `closed` is a fourth `ended_by` value, with the JSON shape given.

#### Claude — REQUEST_CHANGES
- **Concern**: The reopen path → **Addressed** (as Codex 1).
- **Concern**: A forced log record bypasses `SETTLE_MS` → **Addressed**: the route records nothing in the log. An unsettled item is refused with `item-unsettled`.
- **Concern**: The `thawed` detail cannot be derived → **Addressed**: the detail is dropped; `thawed` is defined as `iced` before and absent now.
- **Concern**: The On ice order → **Addressed**: each page's own open-list order.
- **Concern**: An item ruled while on ice → **Addressed**: the ruling ends the ice `answered` in the same transaction, and the rule route queues `OFF ICE`.

### Plan Phase (Round 1)

#### Codex — REQUEST_CHANGES
- **Concern**: The batch must be all or nothing → **Addressed**: every id is checked before anything is written, and a save that throws rolls back.
- **Concern**: Rule-route order → **Addressed**: `endAnswered` runs after the splice and before `threads.log?.ruled`, with a test.
- **Concern**: The `machine-status.ts` caller → **Addressed**: an `iceNow` source, with a test.
- **Concern**: The Machine Manager role in two trees → **Rebutted** in part: there is no `codev/roles/machine-manager.md`, because the role resolves from the package skeleton (Spec 2299). The skeleton copy carries the bullet.
- **Concern**: Drafts across the move, removal, canonicalization, export → **Addressed**: tests for each.

#### Claude — REQUEST_CHANGES
- **Concern**: Rule-route order → **Addressed** (as Codex 2).
- **Concern**: `DECISIONS_REFUSAL_STATUS` → **Addressed**: 409, added in Phase 1.
- **Concern**: Stopped-workspace words → **Addressed**: route kinds `ice`/`unice`.
- **Concern**: The sweep's sender and frame → **Addressed**: the same save as tab messages.
- **Concern**: A grep instead of tests for count sites → **Addressed**: a test for each named count site.
- **Concern**: Duplicate ids → **Addressed**: `iceNow` leaves out an id with more than one open stay.
- **Concern**: Phase 2 too large → **Addressed**: the sweep became its own phase (seven in all).

### PR Phase (Round 1)

Porch's PR lanes were `codex` and `gemini`.

#### Codex — REQUEST_CHANGES
- **Concern**: `readIceUntil` took a loose prefix plus `Date.parse`, so it accepted a time with no zone (read in Tower's local zone) and a day the calendar lacks (31 February) → **Addressed**: the strict `parseInstant` already used by the follow-up route. Tests cover a zone-less time and 31 February; both failed on the old route.
- **Concern**: `now` was taken before the asynchronous file read, so a date could come during the read and still be stored → **Addressed**: the format is checked first; `now` is taken after the read, just before the synchronous transaction, and "in the future" is judged then. A test moves the clock during the read; it failed on the old route.

#### Gemini — APPROVE
- No concerns. Its output warns that the repository moved during the review (#1649). That was my own two fix commits for the Codex points, made while the lane ran, not the consultant.

### Architect's integration review (Codex and Gemini lanes, checked by the architect)

- **Concern**: The rule route wrote the ruling to the file, then saved the `OFF ICE` line outside any `try`. If the inbox save threw, the answer stayed written but the request failed, `threads.log.ruled` and the 200 were skipped, and the line was lost → **Addressed**: the ice step is caught; the item still comes off ice (with no line) and an ERROR log says its architect is not told; the record, the 200 and the notice always follow. A test throws from the inbox save with no Attention log on the threads, so the route itself must end the ice; it failed on the old route.
- **Concern**: The zone-less `until` → **Addressed** (as Codex 1).
- **Concern**: The landing page's Put on ice… dialog rendered on `icingMany && iceWorkspaces.length > 0`. When a read left no open item, it unmounted with `icingMany` still true: the refusal was never seen, and the dialog reopened by itself when an item came. With several workspaces, a refusal could be shown against another workspace. The workspace tab's control had the same shape (`offersIce([])` unmounted it) → **Addressed**: once open, both stay until closed, saying "No open item is left to put on ice." with the refusal. In the landing dialog a refusal belongs to its workspace: it shows only for that one, or, when that workspace has left the list, with its name; the choices then start again on the workspace now shown. View tests for each failed on the old code.
- **Concern** (small): A ruling in the seconds after an item's date, before the sweep, ended its record `answered` with no line → **Addressed**: `endOnIce` (the rule route's claim and Bring back) claims a past-due record as `date` first, with its `OFF ICE … its date came` line, as `iceItems` does; the log's hook for a word written by hand records such a record as ended by its date (no line, as before). The sweep's race test now expects that one line from the press, and none from the sweep.
- **Concern** (small): `reconcile` pruned `endRefusals` but not `iceRefusals`, so an old refusal could show when the item was next parked → **Addressed**: each ice refusal records whether the item was on ice when refused, and `reconcile` drops it once the item is gone or no longer in that state. A view test parks the item another way and brings it back: no refusal; a control keeps it while the item is unchanged.
- Not asked for: the tab badge's note with no registered architect.

Also fixed in passing: two type errors in `DecisionsView.ice.test.tsx` (an item with `onIce` removed is a weak type to TypeScript), from the views phase; the tests' behaviour is unchanged.

## Lessons Learned

### What Went Well

- Tying the ice record to the item's stay in the Attention log answered three spec questions with no hook in the file writer: an edit keeps the ice, closing ends it, and an id filed again is not on ice.
- One "waiting" predicate per side (`isWaiting` in the views, the server's count) meant each count site needed a test, not a rewrite.
- The e2e run on a scratch Tower followed the owner's path at both widths and caught a wrong expectation in my own test: web-2's lines go to `main` when no `web` architect runs, which is the spec's rule.

### Challenges Encountered

- Porch's full unit-test check failed on pre-existing tests (IDE PATH, stream allowance, the comparer's half-written case, a shellper spawn race). The first two were fixed by cherry-picking another builder's commit on the architect's order. The last two got their own commits on the architect's option (a). See Flaky Tests.
- The phone layout: the card's actions row is `nowrap` for a phone keyboard, so the ice controls needed their own row.
- CI's Tower Integration Tests failed on the PR: `peer-coordinator-walkthrough.e2e.test.ts` (all 8 steps) and `peer-reads.e2e.test.ts` (1). Their exact-shape expectations of the peer read's items listed six keys; the items now carry `onIce: null` by design. Porch's unit check excludes `*.e2e.test.ts`, so these ran first in CI. Reproduced locally (the same 9 failed), fixed by adding `onIce: null` to both expectations, then 23/23 passed locally.

### What Would Be Done Differently

- Before the PR, I would have run every `*.e2e.test.ts` that reads the Attention items' shape (`grep -l 'currentRuling' src/**/*.e2e.test.ts`), since porch's unit check leaves them out.

- I would have checked the e2e stand-in's line recording before writing "one message per architect" as an e2e assertion. The stand-in records lines one by one, so that property is carried by `iceMessages` unit tests.

### Methodology Improvements

- `porch progress` was missing from the porch version in use at the storage phase, so no estimate could be set then.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, beside the Attention log: `attention_item_ice` (v39, Spec 2496), with every read and write in `db/attention-ice.ts`. Records are tied to the item's stay, and "on ice now" is derived (record open, stay open, date not come). The 5 s sweep only claims a dated return's one `OFF ICE` line. Written in the docs_e2e phase.
- No hot-tier change: this is subsystem detail, not a cross-cutting rule.

## Lessons Learned Updates

- Routed: cold — Testing — [From 2496] Two writes of the same size a tick apart usually share an mtime, so a cache keyed on mtime, size and inode serves the first read for the second. Give each write its own mtime with `utimes` in the test.
  - Applies when: a test rewrites a file whose reader caches on stat fields; does not apply when: the writes differ in size.
  - Came from: something that went wrong (a pre-existing test, found during this project).
- No hot-tier change: the lesson is narrow.

## Flaky Tests

- `ide-version.test.ts`, `ide-server-windows.test.ts` (PATH already held the running Node's `/usr/bin`) and the conversation `stream.test.ts` window allowance failed on this machine. They were not skipped. They are fixed by 16e83b716, a cherry-pick of another builder's commit for issue #2485, on the architect's order. This PR does not close #2485.
- `spec-2296-comparer.test.ts`, the "half-written" case, failed 3 of 3 runs when its file ran alone. Same-size writes shared an `mtimeNs`, so the parse cache served the stale read. Fixed in the test (distinct mtimes via `utimes`), 7c55e686c. What the case asserts is unchanged.
- `session-manager.test.ts`, "spawns a shellper and returns connected client", failed twice: `/bin/echo` exits before the size assertion and the dead session is rightly removed. The test now runs `/bin/sleep 30`, killed by its cleanup (b7c4bbb03).

## Follow-up Items

- An older embedding page (one that has not updated `@cluesmith/workspace-views`) still counts items on ice as waiting, and offers no ice controls, until it updates.
