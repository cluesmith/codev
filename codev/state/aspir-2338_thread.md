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
- A slip of mine: the first full build was started at a one-minute load of 40, above the standing limit of 30.
  Every run since was started under 30.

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
