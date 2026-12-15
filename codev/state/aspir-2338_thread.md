# aspir-2338 — Attention page: a History group

Issue #2338. ASPIR, strict. Builder thread: decisions, blockers, and the exact next step, kept current
because the machine may restart at any time.

## 2026-12-15 — Specify

- Read: issue #2338, the architect's brief (two messages, 11:32 UTC), Spec/plan/review 2303 (the kept log),
  `DecisionsView.tsx` and `components/decisions/`, the dashboard and VS Code hosts, the decisions routes
  and `attention-history.ts`.
- The Closed list is the `<details>` with summary "Closed" in `packages/workspace-views/src/components/DecisionsView.tsx`.
  It renders the file's `## Ruled` markdown. Only the workspace's own Attention page has it; the
  machine-wide panel drops `ruledMarkdown`.
- The machine route `GET /api/machine/attention-history` is refused over the tunnel and reaches every
  workspace, removed ones too. The page instead gets a route under its own workspace's decisions API.
- The workspace page shows open items as full cards; the chevron rows are the machine-wide panel's. The
  issue asks for History rows with a chevron that open to the card, so History borrows that row shape.
- No migration: History reads the 2303 tables and the decisions file, and stores nothing.

- Spec draft committed (4f4d0b90e); its review (codex, claude) started.
- 11:41 UTC, the architect, in words, on the five choices sent at 11:3x: all stand. The route and its
  four reasons go in the PR; no migration; lines after kept topics; our own suggestion list. Two asks:
  - Judge the suggestion drop-down at 390 px: it must not read as a second copy of the narrowing rows,
    nor cover them. If it does, send the architect a picture and a proposal before the gate; the
    architect decides then. Do not build it differently now.
  - VS Code keeps Closed: it follows from what the host offers (History members present → History;
    absent → Closed), never both in one host. Say so in the PR.

- Spec review: both REQUEST_CHANGES; every point taken (answers in
  `codev/projects/2338-…/2338-specify-iter1-rebuttals.md`). Spec revised, 877b77a5c.

## 2026-12-15 — Plan

- Plan written (8f92340c1): four phases, `history_read`, `history_route`, `history_group`,
  `history_browser_docs`. Both reviews COMMENT; all points taken (answers in `2338-plan-iter1-rebuttals.md`).
  The big one: History draws the open `DecisionCard` / `RequestCard` with no actions, not a copy of them.
- Porch moved to Implement and offered a context refresh at `enter:implement`.

## 2026-12-15 — Implement, Phase 1 (`history_read`)

- Context refreshed at `enter:implement`; re-oriented from the state file.
- The worktree had no `node_modules`: installed with `pnpm install --offline --frozen-lockfile`, from the
  local store only, nothing downloaded.
- Built as planned: the types (`DecisionHistoryTopic`, `DecisionHistoryCard`, the two responses, the route and
  the two limits); `assignClosingLines` taken out of `takeClosingLines`, returning places (D1); `ruledBlocks`,
  with `closingLines` built from it (D2); `chosenItem`, `chosenRequest`, `newestFirst`, `requestTitle` exported,
  and the ruled word as one function, `rulingWordOf`, which `afx attention history` now uses too (D3);
  `requestOnPage` (D6); `fileZoneOf`; and `servers/decisions/history.ts` (`readHistory`, `readHistoryCard`,
  `historyWords`).
- Beyond the plan's list: `readClosedEntries` (the query `takeClosingLines` ran, now shared with History) and
  `readWorkspaceThreads` (a workspace's threads in one read).
- Tests: `spec-2338-history-read` (35, first run green; two mutations, held lines and every-word matching,
  each made tests fail). 2303's tests unchanged and green, with the decisions and attention suites (794).
- Timing (`spec-2338-history-timing.e2e`, 5,000 kept topics, 1,000 unheld lines and 500 held): medians
  106 to 149 ms, slowest 363 ms, against the 500 ms budget. The scan is enough; no in-memory store.
- A slip of mine: the first full build was started while the machine's load was above the standing limit.
  Every run since was started under it.

- `porch done 2338` passed its checks: build (96 s) and the full unit suite (897 s). Porch advanced to Phase 2
  (`history_route`) and asked for a context refresh at that boundary.

## 2026-12-15 — Implement, Phase 2 (`history_route`)

- Context refreshed at the plan-phase boundary; re-oriented from the state file.
- `routes.ts`: `readFileText` (locate, contain, read; tells the log nothing), which `readDocument` now calls
  before it parses and tells the log, as it did; `handleDecisionsHistory`: `q` or `topic`, or neither, each at
  most once, nothing else, `q` at most 200, an empty `topic` refused, all before the config or the file is
  read; the file's refusals as `GET …/api/decisions` answers them; rows `{ ok, topics, more }`, a card
  `{ ok, topic }`, a null card `not-found` "This topic is not in this workspace's history." An empty `q`, or
  one of spaces, is answered as no `q`.
- `tower-routes.ts`: `'GET decisions/history': 'read'` in `DECISIONS_ROUTES` (so a stopped workspace is
  refused before its config is loaded) and the dispatch beside `decisions/thread`, with Tower's own reader
  (the workspace's exact key). No tunnel check added; the machine route's refusal untouched.
- Tests: `spec-2338-history-route` (32): every parameter refusal with a config that does not load (so
  invalid-request proves the file was never reached); not-found, outside-workspace (configured and
  symlinked), config-error; the configured file read, not the default; rows and a search equal to the
  read's own answer; more than fifty; only this workspace; a card with its stamp in the file's zone; nine
  not-found keys; and two reads a second apart through Tower's real recorder, which is never told and
  stores nothing (and the page's own read, the same way, is told and stores, so the check can fail).
  `tower-routes.test.ts`: History, list and topic, in the stopped-workspace table; through the tunnel a
  running workspace's History and a topic answered 200; the machine `attention-history` still 403
  `NOT_OVER_TUNNEL`.
- Mutations, each failing tests, then restored: zone dropped (1), parameters after the file (8), History
  telling the log (1), the route kind removed (3), the dispatch removed (1).

- Committed 007d69335 and pushed. `porch done 2338` passed its checks: build (63 s) and the full unit suite
  (748 s), started at a load under 30. Porch advanced to Phase 3 (`history_group`) and asked for a context
  refresh at that boundary.

Next step: after the refresh, `porch next 2338`, then Phase 3 (`history_group`): the History group on the
Attention page (`packages/workspace-views`), the host's two optional members, and the dashboard's host
(`apps/web/src/lib/decisionsHost.ts`), per the plan's Phase 3.

## Phase 3: history_group (2026-12-15)

- Context refreshed at the plan-phase boundary; re-oriented from the state file.
- `packages/workspace-views`: the host's `history?` and `historyTopic?`, their result types (refusal code
  open, as the others), the two limits' copies (held to codev-types in `decisions-api.test.ts`), and the
  route's answers as a host receives them. `DecisionsView` shows History where Closed was, below Tracking,
  for a host that gives both members (`offersHistory`, D11), and the Closed list otherwise.
- `History.tsx`: a `<details>` closed on every mount, no count; one `type="search"` combobox (D10) with the
  title suggestions (`inTitle`, at most eight, with dates) dropping under it as an overlay; the kept rows with
  the machine view's chevron (drawn as an inline SVG: the views have no lucide); the lines in a list of their
  own under the one note; "Loading…", "Nothing has ended here yet.", "Nothing matches “…”.", the "more" line,
  and a refusal above the list last shown.
- `useHistory.ts`: reads at once on opening and on a document change while open, a quarter second after the
  box changed; never while closed or while a chosen topic is shown; applies only the latest read's answer,
  and only while the box still holds what it answers. Cards read on opening a row, dropped on closing it.
- `HistoryCard.tsx`: `DecisionCard`/`RequestCard` with `NO_RULINGS`, `NO_ACTIONS`, `anchored={false}` and
  `ended`; as children the ruling (verbatim, "Ruled `w` · when · on the Attention page / in the file", or
  "Comment"), "Closed with no word Tower saw · when", the closing line, or "Done · when". `ended` on `Thread`
  says "No answer to this one", never the pending word; on `RequestCard`, no "Tracked".
- `apps/web`: `fetchDecisionsHistory(q)` and `fetchDecisionsHistoryTopic(key)` with `callDecisions` and
  `refusalOrError`, and both members in `createDecisionsHost`. The Machine list uses that host but draws no
  `DecisionsView`, so it gains no History. VS Code's host is untouched: it keeps Closed.
- Deviation from the plan: `refusalOrError`'s return type needed no widening: the History results' refusal
  and error are the same shapes as the ruling result's, and the build type-checks.
- Considered and left: History's state is not reset when the host object changes. A host is one per
  workspace by contract (host.ts), and the dashboard's is remade only when Open's target changes, for the
  same workspace; the drafts' store does the same.
- Tests: `DecisionsView.history` (24, scenarios 13 to 16), `useHistory` (14), `decisions-api` (+3),
  `fetchDecisionsHistory` (21), `createDecisionsHost` (+1). Views 565/565; existing view tests unchanged.
  Mutations, each failing tests, then restored: an item card not `ended`, History beside Closed, reads while
  closed, reads while chosen, "Tracked" on an ended request, suggestions not limited to titles, the "more"
  line with an empty box, an answer applied for text the box no longer holds.
- Local note: `apps/web`'s suite fails here in 22 files I did not touch (terminal, agent pane, Machine
  Manager pane) because this machine's Node 26 has a `localStorage` global of its own that shadows jsdom's.
  With `NODE_OPTIONS=--no-experimental-webstorage` all 2202 pass. CI's web job runs on its default Node line.

Next step: `porch done 2338` (build and the unit suite); then Phase 4
(`history_browser_docs`): the browser suite at 390 px and wide, the suggestion list judged at 390 px, the
documents in both trees, and the pictures for the gate.

- Committed 3fbcdd853 (feature) and 5bee4f3a8 (tests), pushed. `porch done 2338` passed its checks: build
  (43 s) and the full unit suite (835 s).

## Phase 4: history_browser_docs (2026-12-15)

- Context refreshed at the plan-phase boundary; re-oriented from the state file.
- `spec-2338-history.test.ts`: seeds a workspace through Tower's own routes and the file, as `main` writes it
  (fifty-four items and three old lines; the oldest asked about and answered with a word found nowhere else
  and ruled on the page; eighteen ruled in the file; one on the page; a request answered and ended;
  twenty-seven in the file; three on the page, one with a picture and a question; a second request ended;
  fifty-two closed by the test as `main` closes them, two with no word). Each step reads the file twice a
  second apart, as the recorder needs. At 390 px with touch, then 1280 wide: lines alone before anything
  ended; closed on load with no count; the fifty newest in Tower's order, a ruled item and a done request
  side by side; a row opened, its picture loaded, nothing to press but the fold; the oldest topic found by
  its thread's word; a suggestion tapped; no match; more than fifty; cleared. Nothing scrolls sideways.
  Two runs: the first failed on my own wrong guess of the thread's shape (one entry per message, not per
  question); the second passed, 26.6 s for both widths.
- Deviation from the plan: the suite is in the decisions config's one-worker `listed` project, not
  `unlisted`. The #2349 guard counts any suite that imports `requests-suite.ts` as one that may list a
  workspace, and this suite does; its own workspaces are in the temp folder.
- Docs: `decision-protocol.md` in both trees (`## Ruled` shown in History with Tower's record, Closed only
  where a page shows no History), and its test, which ties the label to the page's `<summary>`;
  `docs/workspace-views.md` (the two host members, the route, "History is such an addition: version 1");
  `arch.md` (the page now shows the kept log; the route). No new `--codev-wv-*` token.
- Pictures in `codev/reviews/2338-attention-page-a-history-group/`: at 390 px closed, opened with fifty,
  a row open, the filter with a match older than the fifty, the suggestions, one chosen, no match; at
  1280 a row open and the suggestions.
- The suggestion list judged at 390 px: it reads as a second copy of the rows and covers them (typing a
  title's word, the drop-down lists the same titles in the same order, over the first rows). A line's
  suggestion also shows its raw markdown. Sent the architect the pictures and a proposal (drop the
  drop-down: the narrowing rows are the suggestions), with keeping it as built (and fixing the line's
  markdown) as the other choice. Nothing changed meanwhile; the architect decides before the gate.

Next step: the whole decisions config on a trial Tower, then `porch done 2338` (build and the unit suite),
then the review phase. The suggestion list waits on the architect's word.

- 13:36 UTC, the architect, in words: (A). The drop-down repeats the four titles and sits on the first
  rows, so it adds a second thing to read and nothing to find; the rows narrowing as the owner types are
  the filter the owner asked for, and it still searches past the fifty. Plain search box with its clear
  button; a tap on a title opens it in place; the overlay, the combobox roles, arrow-key choosing and
  Tower's `inTitle` go. A line renders as text wherever it shows; no match is one plain line. Pictures
  retaken at phone width with a query typed; the PR says it was built, judged at 390 px and removed, with
  the one picture that shows why (`removed-drop-down-390.png`).
- Built so: `History.tsx` (a plain `type="search"` box), `useHistory.ts` (no chosen topic, no `boxText`),
  the drop-down's styles, `inTitle` out of the type and Tower's read. Tests changed to match: the view
  (a plain box, no listbox or option, keys that chose do nothing, a line among the narrowed rows as text,
  a row opened by its title with the list kept narrowed and read again on a document change), the hook,
  Tower's read and route, the web host, and the browser suite. Spec section 6 and what follows from it
  amended in place, saying so; the plan's D10 marked superseded.
- Before the change, the whole decisions config passed on a trial Tower: 79 passed, 1 skipped (the #2055
  screenshot test, which runs only when a folder for its pictures is named). After rebuilding, the
  History suite passed at 390 px and 1280 px (26.4 s), and the pictures were retaken.

Next step: `porch done 2338` (build and the unit suite, under the load limit), then the review phase:
the review document, the PR (the route's four reasons in the spec's words; History or Closed by the
host's members; the drop-down built, judged and removed, with its picture), the dashboard-e2e run on the
PR's head, and the gate message.

## Review (2026-12-15)

- Context refreshed at `enter:review`; re-oriented from the state file. `main` has not moved since the branch
  base, so nothing to merge.
- Implementation read again against the spec: every success criterion met but the dashboard browser suite on
  the gate's head, which is dispatched once, after the PR's consultation settles.
- The packages porch's checks do not run, run whole after the drop-down's removal: `workspace-views` types and
  suite (561 passed), `apps/web` types and suite (2202 passed, 1 skipped, as on `main`). History's read, route
  and protocol-doc tests: 125 passed.
- Review written (`codev/reviews/2338-attention-page-a-history-group.md`). Two lessons routed cold
  (Architecture: a read beside reads that feed a recorder; UI/UX: a drop-down over rows that already narrow).
  No hot-tier change; `arch.md` was updated in Phase 4.
- An earlier entry of this thread named a load figure; reworded, since public text carries none.

- PR #2360 opened; porch's review checks passed. The PR's consultation, round 1: Codex REQUEST_CHANGES, Claude
  APPROVE. Taken: a ruling with no word whose comment begins with a blank line drew an empty code pill, now
  "ruled" (tested; the test fails without the fix). Answered with a test and one spec line, not a change: links
  and pictures in a History card do what they do on an open card and write nothing (Codex asked for them inert;
  the issue asks for the card with its pictures). The rest recorded in the review.
- A view test of mine raced once in a whole run of the views suite (a one-millisecond boundary on a fake clock that
  follows real time). Made robust; the exact quarter second stays pinned in the hook's test. Views 563 passed,
  three whole runs.

- Rebuttal committed; `porch done 2338` requested the `pr` gate (head 194516d43). dashboard-e2e dispatched once on
  that head: success on its first attempt, every step's report read, no retry and nothing flaky; the decisions
  config, with the History suite, 79 passed and 1 skipped (the #2055 screenshot test). Result added to the PR body.
  The gate message sent to the architect. The PR's other CI checks were still queued then.
- 15:33 UTC: the architect announced a restart of the machine for a system update. This entry written, committed
  and pushed; nothing else started.


## Verify (2026-12-15)

- 16:39 UTC, the architect relayed the owner's approval of the `pr` gate (on the Attention page), for PR #2360 on
  head 6cb3effb3; for that gate only. `porch approve 2338 pr --a-human-explicitly-approved-this` recorded it, and
  `porch next 2338` handed the verify phase (not asked, so no `verify-approval`).
- Ran the head: `npm run build` in `packages/codev` on the porch record commit after the approved head (it differs
  from 6cb3effb3 by `status.yaml` alone), then the History browser suite on a trial Tower serving that build (its
  own port, its own agent-farm and socket folders in a scratch folder, no IDE; never the live Tower or the real
  decisions file), started under the load limit: `npx playwright test --config playwright.decisions.config.ts
  spec-2338`. 2 passed, at 390 px with touch and at 1280 px, 35.6 s.
- What I saw, in its pictures at 390 px: History closed at the bottom of the page with no count; opened, the newest
  topics with their word and time; a row opened in place to its card, with its picture, the question asked and its
  answer, the options as plain text with no radio, "Ruled `accept` · when · on the Attention page", the ruling
  verbatim and its line in `## Ruled`, and nothing to press; "periwinkle", a word only in the oldest topic's
  thread, typed in the box, narrowing the list to that topic, older than the fifty, which opened in place.
- Nothing left running: the suite stops its trial Tower.

Next step: commit and push this entry, `porch done 2338` (verify recorded as not requested), `porch next 2338` for
the merge task; `codev check pr 2360` CLEAR on the head it names (first run green, nothing pending); then `gh pr
merge 2360 --merge --admin --match-head-commit <that head's full sha>`, and one line to the architect with the
merge commit.
