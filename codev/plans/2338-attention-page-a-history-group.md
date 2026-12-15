# Plan: Attention page: a History group with the last 50 topics, expandable, with a filter over all of them

**Specification**: [codev/specs/2338-attention-page-a-history-group.md](../specs/2338-attention-page-a-history-group.md)

## Executive Summary

Spec Approach 1: a read-only route under the workspace's own decisions API. Tower merges the workspace's kept
topics (Spec 2303's log) with the `## Ruled` lines the log does not hold, filters them by the box's words, and
answers at most fifty rows; opening a row asks for that one topic's card. The page draws one collapsed group,
History, where the Closed list was, for a host that offers the two new members, and the Closed list for one that
does not.

1. Tower's read: the rows, the search and the card, as functions over the database and the file's text (Phase 1).
2. The route that serves them, through the tunnel, refusing a stopped workspace (Phase 2).
3. The group on the page, and the dashboard's host (Phase 3).
4. The browser suite at phone width and wide, the documents, and the pictures for the gate (Phase 4).

No migration, no new table, and no write: History reads the 2303 tables and the decisions file.

`AF` below is `packages/codev/src/agent-farm`, `T` is `AF/__tests__`, `WV` is `packages/workspace-views/src`,
and `WEB` is `apps/web`.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "history_read", "title": "Tower's History read: rows, search and card"},
    {"id": "history_route", "title": "The History route under the workspace's decisions API"},
    {"id": "history_group", "title": "The History group on the Attention page, and the dashboard's host"},
    {"id": "history_browser_docs", "title": "The browser suite, the documents and the pictures"}
  ]
}
```

## Decisions made here

Each settles something the spec leaves to the plan. Reviewers should look at these first.

| # | Decision | Why |
|---|---|---|
| D1 | The rule for which line is whose is taken out of `takeClosingLines` into a pure `assignClosingLines(entries, linesById)`, which the log's write and History's read both call. It returns, for each entry that takes a line, the line's **place** in its id's list, not its text; `takeClosingLines` maps the place to the text for its UPDATE, and History maps it to the block's place in the section | One rule in one place (the spec's promise that History and the log never disagree). Places, not texts, so two byte-identical blocks (one id written twice) stay apart and `line:<n>` is never ambiguous. `takeClosingLines` keeps its behavior, and 2303's tests stay as they are |
| D2 | `## Ruled` is read as blocks by a new `ruledBlocks(ruledMarkdown)` in `logged-list.ts`; `closingLines` becomes the blocks that begin with an id, grouped by id | One reading of the section. A block is a non-blank line that does not continue the one before it, with the lines that do (`CONTINUATION_INDENT_RE`, not a new id line), which is the rule `closingLines` already applies to id lines |
| D3 | History orders and names topics with 2303's own functions: `chosenItem`, `chosenRequest`, `newestFirst` and `requestTitle` are exported from `servers/attention-history.ts`, not copied | "In the order `afx attention history` lists them" is then true by construction |
| D4 | History reads the log by the workspace's exact key, `ThreadReader.workspacePath` (`normalizeWorkspacePath`), the key the recorder writes under (`machine-decisions.ts`, `towerThreadReader`) | Never `keysOf`, which adds every removed workspace that had the path |
| D5 | The route reads the file with a new `readFileText` (locate, contain, read bytes) that `readDocument` also uses; History never calls `log.seen` | The spec's "does not tell the log". `readDocument` keeps its behavior: it is `readFileText`, then parse, then `seen` |
| D6 | A card's item is its stored text parsed as an open item: `_Zone: <the file's zone now>_`, `## Open`, then the text, through `parseDecisions` and `toDecisionsDocument`; then `writable: false`, `questionTo: null`, and its recorded questions and answers appended as `handleDecisionsThread` does. A request's card is built by `recordedRequests`' own mapper, exported from `thread.ts` as `requestOnPage` | The same parser and the same mapper draw the same card. The file's zone line is exported from `parse.ts` as `fileZoneOf(text)`, since a stored heading's bare time needs it. `writable: false` matters: the stored text ends at the word line, so parsed alone it would read as writable. Recorded questions belong to the id (Spec 2303), so an id used for two closed entries shows the same recorded questions on both cards, as `afx attention show` does |
| D7 | The search runs in JavaScript over strings read in three queries for the whole workspace (each closed entry's last text, every ruling of those entries, every thread row), not one query per topic | The spec's Unicode case rule rules out SQLite's `lower`/`LIKE`. Three queries keep 5,000 topics inside the budget; the timing test says whether the spec's remedy (a cache) is needed |
| D8 | History draws the open card itself: `DecisionCard` and `RequestCard`, given the empty draft store (`NO_RULINGS`, exported from `rulingState.ts`) and `NO_ACTIONS` handlers (no `question`, no `request`; the two required callbacks do nothing and are never reached, since the item is not writable and nothing is held), `anchored={false}`. Each card gains two optional props: `ended`, and `children`, drawn last inside the card, where History puts the ruling, the closing line or "Done · <when>" | The card is then the card the open item had, problem notices, kind notice and question heading included, and cannot drift from it. It is read-only because it is handed no action (spec, section 5). `anchored={false}` keeps a History card from taking the `decisions-item:<id>` DOM id of an open item that reuses the id |
| D9 | `ended` on a card hides what belongs to an open topic: on `Thread`, an unanswered question says "No answer to this one · asked …", the text a passed-over question already has, never that someone is answering; on `RequestCard`, no "Tracked" mark. Without `ended` both are as today | A closed item's question with no answer would otherwise show the moving "waiting for main" word, which is false once the topic has ended |
| D10 | Suggestions follow the ARIA combobox pattern: the box is `role="combobox"` with `aria-expanded`, `aria-controls` and `aria-activedescendant`; the list is `role="listbox"` of `role="option"`. An option's `mousedown` is prevented, so the box keeps focus, and the choice is taken on `click`, which a tap fires too | Keyboard and screen-reader use for free, and the browser suite can find options by role. Choosing on `click` and not on `pointerdown`, so a finger that starts a scroll on the list does not choose **Superseded in Phase 4 (the architect, 2026-12-15):** built, judged at 390 px, removed; the box is a plain search box, the narrowing rows are the suggestions, and Tower's `inTitle` is gone (spec, section 6) |
| D11 | Which group shows is decided once, in `DecisionsView`: `host.history && host.historyTopic` → History, else Closed | The architect's rule (never both in one host) lives in one line |
| D12 | The rows' time is `Intl.DateTimeFormat` with month, day, hour and minute, and the year when it is not this year, in the viewer's zone | A phone row has room for "Dec 14, 10:32 PM" and not much more |
| D13 | Tower's limits are constants in `@cluesmith/codev-types`: `DECISIONS_HISTORY_LIMIT = 50`, `DECISIONS_HISTORY_QUERY_MAX = 200`; the views keep copies held to them by `decisions-api.test.ts`, as they do `REQUEST_ID_PREFIX` and `DECISIONS_API` | The views import codev-types as types only |

## Phase Breakdown

### Phase 1: Tower's History read: rows, search and card

**Dependencies**: None

#### Objective

Given the database, a workspace's key and its decisions file's text, Tower can answer History's rows (with or
without a search) and any one topic's card, writing nothing.

#### Files to Create / Modify

Create:

- `AF/servers/decisions/history.ts`: `readHistory(db, key, file, q)` → `{ topics, more }`;
  `readHistoryCard(db, key, file, topicKey)` → a card or null; `historyWords(q)`; the merge, the search and the
  card. `file` is `{ ruledMarkdown, zone }`.
- `T/spec-2338-history-read.test.ts`: the spec's test scenarios 1 to 7, 10 and 12 at the function level.
- `T/spec-2338-history-timing.e2e.test.ts`: the measurement (below). An `.e2e.test.ts` file, so it runs with
  `test:e2e` and not in the unit run, where a loaded runner would make a time limit flaky.

Modify:

- `packages/types/src/api.ts`: `DecisionHistoryTopic`, `DecisionHistoryCard`, `DecisionsHistoryResponse`,
  `DecisionsHistoryTopicResponse`, `DECISIONS_HISTORY_ROUTE` (`'api/decisions/history'`),
  `DECISIONS_HISTORY_LIMIT`, `DECISIONS_HISTORY_QUERY_MAX`; `packages/types/src/index.ts` exports them.
- `AF/db/attention-log.ts`: `assignClosingLines` (D1), with `takeClosingLines` calling it; three reads for a
  workspace's closed entries (`readClosedItemTexts`, `readClosedItemRulings` for their rows; the last text per
  entry in one query) and `readClosedEntry(db, key, row)`.
- `AF/servers/decisions/logged-list.ts`: `ruledBlocks` (D2); `closingLines` built from it.
- `AF/servers/decisions/parse.ts`: `fileZoneOf(text)`, the existing `fileZone` over a text.
- `AF/servers/attention-history.ts`: export `chosenItem`, `chosenRequest`, `newestFirst`, `requestTitle` (D3).
- `AF/servers/decisions/thread.ts`: `recordedRequests`' mapper exported as `requestOnPage` (D6).

#### Deliverables

- [ ] **Topics**: this key's items that left (`ruled`, `closed`) and requests ended (`ended`), never `open` or
      `workspace-removed`, with `word` and `at` exactly as `readAttentionHistory` gives them for the same rows,
      and `title` as it gives it except that an empty one (a heading that is an id alone) is the id, here on
      Tower, so the row, `inTitle` and the suggestion agree; newest first by `newestFirst`.
- [ ] **Lines**: every block of `## Ruled` that `assignClosingLines`, run over this key's closed entries and the
      file's id blocks, does not give to an entry; in the file's order, after the topics; `key` `line:<n>`
      (1-based place among the section's blocks), `title` the first line without its list marker, `line` the
      block as written.
- [ ] **Search**: `historyWords(q)` splits the trimmed text at whitespace and lowercases each word with
      `toLowerCase`; a topic matches when its haystack, lowercased, contains every word. Haystacks: an item's id,
      title, word, last text, every ruling's text, its closing line and its recorded questions and answers; a
      request's id, title and every thread row's text; a line's block. `inTitle` is the same test over title and
      id. Over 200 characters is the route's to refuse (Phase 2); `readHistory` throws on it, since no caller may
      pass one.
- [ ] **Fifty**: the first fifty of the ordered matches; `more` when there were more. A `q` of spaces alone has no
      words, and is the latest fifty, as no `q` is.
- [ ] **Card**: `item:<n>` answered only when row `n` is under this key and has left; `request:<id>` only when it
      is this key's request and ended; anything else, malformed included, null. An item's card per D6, with the
      standing ruling (the last not lifted, as `readItemTimes` picks it), `closingLine` the file's block that
      `assignClosingLines` gives it, else the stored line, and `leftAt`. A request's card has `request` as
      `requestOnPage` makes it from `readRequests(db, key, { includeDone: true })`, and `doneAt`.
- [ ] Nothing is written: both functions run in one read transaction and call no write.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] 2303's tests pass unchanged (`spec-2303-attention-log`, `spec-2303-logged-list`, `spec-2303-history`,
      `spec-2303-capture`), so D1 and D2 changed nothing.
- [ ] Every row of the spec's Edges table that is about topics, lines, keys or search holds at function level.
- [ ] Build and tests pass.

#### Test Plan

`spec-2338-history-read.test.ts`, on a temporary database with the real schema (`GLOBAL_SCHEMA`, as 2303's tests
make one), entries written through `recordList` and requests through `recordRequest`/`recordRequestDone`, so the
rows are the ones Tower writes:

- order over ruled, closed and ended with equal times; lines after them in file order;
- an id-only heading: its title is the id, and `inTitle` matches on it;
- two byte-identical blocks of one id, one held and one not: one row, the right `line:<n>`;
- 49, 50 and 51 topics; fifty topics and twenty lines; ten and a hundred; `more` each time;
- a ruled item and an ended request side by side; a comment with no word; "closed";
- an empty log with lines; an empty log and no `## Ruled`; an open item, ruled or not, absent;
- lines held: exact, grown (`→ DONE` added), taken by an entry with none, an old line and a kept item of one id, a
  line with no id, text that is no list; each block shown once;
- another key's topics, and a removed workspace's rows moved by `keepForRemovedWorkspace` from this very path,
  never answered; their cards, an open item's, an unknown and a malformed key: null;
- search: each haystack field alone finds its topic; every word must match; "ΣΟΦΙΑ" finds "σοφία" and "QUOKKA"
  finds "quokka"; a match older than the fifty; `inTitle`; at most fifty; spaces alone are no search;
- the card: stamp converted through the file's zone; recorded questions after the text's own; the standing
  ruling; the grown line; a request's thread and Done;
- no write: `SELECT COUNT(*)` of every attention table, and `total_changes()`, the same after each call.

`spec-2338-history-timing.e2e.test.ts`: a temporary database with 5,000 closed entries (each with two texts of
about 2 KB, a ruling and two thread rows) and a file text whose `## Ruled` has 1,000 lines; `readHistory` with no
`q`, with a one-word `q` and with a three-word `q`, ten runs each. It prints the median and the slowest, and
fails when a median is at or over 500 ms. The figures go in the review.

### Phase 2: The History route under the workspace's decisions API

**Dependencies**: Phase 1

#### Objective

`GET /workspace/<enc>/api/decisions/history` answers the page's own workspace, through the tunnel too, refusing a
stopped one before anything is read.

#### Files to Create / Modify

- `AF/servers/decisions/routes.ts`: `readFileText` (D5), used by `readDocument`; `handleDecisionsHistory(res,
  workspacePath, params, threads)`; the header comment's route list.
- `AF/servers/tower-routes.ts`: `'GET decisions/history': 'read'` in `DECISIONS_ROUTES`; the dispatch beside
  `decisions/thread`, with the comment above them.
- Create `T/spec-2338-history-route.test.ts`.
- `T/tower-routes.test.ts`: the stopped and tunnel cases, beside the existing `workspace-stopped` ones.

#### Deliverables

- [ ] **Parameters**: `q` and `topic`, each at most once, not both, nothing else; `q` over
      `DECISIONS_HISTORY_QUERY_MAX` characters, an empty `topic`, or anything else is `invalid-request` (400),
      before the file is read.
- [ ] **The file**: located and contained as `GET …/api/decisions` does; a refusal (`not-found`,
      `config-error`, `outside-workspace`) is answered as that route answers it. `log.seen` is never called.
- [ ] **Answers**: `{ ok: true, topics, more }`; `{ ok: true, topic }`; a null card is `not-found` (404),
      "This topic is not in this workspace's history."
- [ ] **Dispatch**: as a `read` decisions route, so a stopped workspace is refused `workspace-stopped` before the
      config is loaded, and the response is `no-store` JSON as the others send.
- [ ] **The tunnel**: no check is added. The machine route's refusal (`tower-routes.ts`, `isOverTunnel`) is not
      touched.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The spec's test scenarios 8, 9 and 11 hold.
- [ ] A read with a recorder given (`ThreadReader.log` a spy) never calls it, also two reads a second apart.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2338-history-route.test.ts`: the handler with a temporary workspace folder, decisions file and database:
  every parameter refusal; each file refusal; rows; a card; `not-found` keys; the spy recorder untouched; the
  file's bytes and the database's counts unchanged.
- `tower-routes.test.ts`: `GET /workspace/<enc>/api/decisions/history` of a stopped workspace answers
  `workspace-stopped`; with `TUNNEL_PROXY_HEADER` set it is answered (200) for a running one; with the same
  header `GET /api/machine/attention-history` is still 403 `NOT_OVER_TUNNEL`.

### Phase 3: The History group on the Attention page, and the dashboard's host

**Dependencies**: Phase 2

#### Objective

On the dashboard's Attention tab the Closed list is replaced by History, as the spec's sections 1 and 4 to 7
describe it; VS Code and any host without the members keep Closed.

#### Files to Create / Modify

Create:

- `WV/components/decisions/History.tsx`: the group (`<details>`, summary "History"), the box and its suggestions
  (D10), the rows, the line note, the "more" line and the states of section 7.
- `WV/components/decisions/HistoryCard.tsx`: a topic's card, fetched on opening: `DecisionCard` or `RequestCard`
  with `NO_RULINGS`, `NO_ACTIONS`, `anchored={false}` and `ended` (D8), and as `children` the ruling block, the
  closing line, or "Done · <when>".
- `WV/hooks/useHistory.ts`: when to read (on opening, a quarter second after the box changes, and when the page's
  document version changes while open, but not while a chosen topic is shown), dropping any answer but the
  latest; the chosen topic; the open rows.
- `WV/__tests__/DecisionsView.history.test.tsx`, `WV/__tests__/useHistory.test.ts`.
- `WEB/__tests__/fetchDecisionsHistory.test.ts`.

Modify:

- `WV/host.ts`: `history?` and `historyTopic?`, `DecisionHistoryResult`, `DecisionHistoryTopicResult`, the
  re-exported types, and the two limits' copies (D13).
- `WV/components/DecisionsView.tsx`: History or Closed (D11), at the bottom, below Tracking.
- `WV/components/decisions/DecisionCard.tsx` and `RequestCard.tsx`: the optional `ended` and `children` (D8, D9).
- `WV/components/decisions/Thread.tsx`: `ended` (D9).
- `WV/components/decisions/rulingState.ts`: export `NO_RULINGS`; `NO_ACTIONS` beside it.
- `WV/styles.css`: the group's rows, chevron, suggestions and notes, with existing `--codev-wv-*` tokens only,
  and the phone rules under the existing `max-width: 768px` block.
- `WV/index.ts`: the two result types beside the other host results it exports.
- `WV/__tests__/fakeHost.ts`: `fakeHistoryHost()`; `WV/__tests__/decisions-api.test.ts`: the two limits' copies.
- `WEB/src/lib/api.ts`: `fetchDecisionsHistory(q, endpoint)` and `fetchDecisionsHistoryTopic(key, endpoint)`, with
  `callDecisions` and `refusalOrError` as the others use them.
- `WEB/src/lib/decisionsHost.ts`: both members; `WEB/__tests__/createDecisionsHost.test.ts`.

#### Deliverables

- [ ] Closed by default on every mount; no count; the page's count unchanged; nothing read while closed.
- [ ] Rows: chevron and title open a kept topic; a line row has none; one note above the first line row; at 390 px
      the title wraps and how it ended and when sit under it.
- [ ] Cards: an item's as section 5 has it, a request's with its thread and "Done · <when>"; a card is drawn as
      fetched until its row is closed, and opening it again fetches it again; no textarea, radio,
      submit, Track or Done; the only button the thread's fold; a refused card shows its message.
- [ ] The box: placeholder "Search all history", `maxLength` 200; suggestions of `inTitle` topics, at most eight,
      with dates; arrows, Enter, Escape, a press; choosing shows that topic alone (a kept one open, a line as its
      row), the box holding its title cut to 200; typing again returns to the list; "Nothing matches “…”."; the
      "more" line; cleared, the last fifty.
- [ ] Closed and opened again keeps the box, the chosen topic and the open rows, and reads again.
- [ ] A host with both members: History and no Closed. A host with neither: Closed, as today, and no History.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The spec's test scenarios 13 to 16 hold.
- [ ] The existing views tests pass unchanged: their fake hosts offer no History, so they still see Closed.
- [ ] Build and tests pass, the views' style-token test included.

#### Test Plan

- `DecisionsView.history.test.tsx` (testing-library, fake timers, `fakeHistoryHost`): scenarios 13 to 16 one by
  one, including a "closed" item with no ruling on a host that gives `ask` (no question box), and a request card
  on a host that gives `sendRequest`, `endRequest` and `trackRequest` (no box or button).
- `DecisionCard` and `RequestCard` without `ended` and `children`: the existing card tests pass unchanged, so the
  open cards are as they were.
- `useHistory.test.ts`: the quarter second, a late answer dropped, a version change while open and while closed,
  while a topic is chosen.
- `fetchDecisionsHistory.test.ts`: the URL and its encoding, the key header, each answer's shape, a refusal, a
  Tower without the route (a dispatcher 404 `{ error }` body comes back as `error`, `refusalOrError`'s return type
  widened to cover the History results), a
  non-JSON reply, an unreachable Tower.

### Phase 4: The browser suite, the documents and the pictures

**Dependencies**: Phase 3

#### Objective

The owner's path is shown in a real browser on a trial Tower at phone width first, the documents say what changed,
and the pictures for the gate exist.

#### Files to Create / Modify

- Create `AF/__tests__/e2e/spec-2338-history.test.ts`, on `requests-suite.ts`'s harness (`withMain` with the
  stand-in `main` and `{ listed: false }`, `answerAsMain`, `PHONE`, `scrollsSideways`, `screenshot`). Its
  workspaces are in the temp folder, which the Tower page leaves out, so it never meets another suite's count
  (#2349); no History scenario needs the Tower page, only the workspace's own page and its own count.
- `packages/codev/playwright.config.ts`: `HISTORY_SUITE`, in `testIgnore`.
- `packages/codev/playwright.decisions.config.ts`: `HISTORY_SUITE` in `UNLISTED_SUITES` (its workspaces are in
  the temp folder); the header's list of suites.
- `codev/resources/decision-protocol.md` and `codev-skeleton/resources/decision-protocol.md`: "What the tab reads":
  `## Ruled` and the kept log are shown in History; that a host without History still shows Closed.
- `T/decision-protocol-doc.test.ts`: the label it expects.
- `docs/workspace-views.md`: the two host members under "The host", the route under "Tower's decisions routes".
- `codev/resources/arch.md`: the paragraph on the kept log ("No page shows it" no longer holds) and the decisions
  routes' list.

#### Deliverables

- [ ] **Seeding**: everything Tower does goes through Tower's own routes; the file is written by the test, as
      `main` writes it (the stand-in `main` writes no file). A workspace whose file has sixty items and a
      `## Ruled` of old lines; the page's read twice, a second apart, so the log records them; some ruled through
      the rule route, one asked about and answered (`ask`, `answerAsMain`) with a word found nowhere else, one
      with a picture in the workspace; the file rewritten by the test as `main` would close them, and read twice
      again; requests sent, answered and ended through the requests routes.
- [ ] **At 390 × 844, then 1280 × 900**: closed by default; opened, fifty rows; a row opened, its picture loaded,
      nothing to press in it; the filter finding the oldest topic by its word; a suggestion chosen; no match;
      cleared; nothing scrolls sideways. At phone width the context has touch (`hasTouch`, `isMobile`) and the
      suggestion is chosen with `tap()`.
- [ ] **The pictures**: closed, opened with fifty, a row open, the filter with a match older than the fifty, no
      match, at phone width; then one wide. Saved by the run (`screenshot`), and copied into
      `codev/reviews/2338-attention-page-a-history-group/` for the review.
- [ ] **The suggestion list at 390 px looked at by the builder**: whether it reads as a second copy of the rows or
      covers them. If it does, a picture and a proposal to the architect before the gate.
- [ ] The documents, in both trees where they are in both.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The suite passes locally on a trial Tower (its own port, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`
      in a scratch folder), and the whole decisions config passes with it.
- [ ] The parity and doc tests pass.
- [ ] Build and tests pass.

#### Test Plan

As above. Locally:
`TOWER_TEST_PORT=14111 CODEV_AGENT_FARM_DIR=<scratch> SHELLPER_SOCKET_DIR=<scratch> npx playwright test --config playwright.decisions.config.ts spec-2338`,
run in the background, and only when the one-minute load is under 30. Then the dashboard browser suite is
dispatched on the branch before the gate (`gh workflow run dashboard-e2e.yml --ref builder/aspir-2338`).

## Where each success criterion is checked

| Criterion | Test |
|---|---|
| One group, closed on load, no count; Closed gone | `DecisionsView.history`; `spec-2338-history` (e2e) |
| Fifty of more than fifty, kept topics then lines under their note | `spec-2338-history-read`; `DecisionsView.history`; e2e |
| A ruled item and a done request side by side, with how and when | `spec-2338-history-read`; e2e |
| A held line shown once, as its item; an unheld one its own row | `spec-2338-history-read` |
| A row opened: the card as it stood, picture, thread, ruling; nothing actionable | `DecisionsView.history`; e2e |
| The filter: older than fifty, a suggestion, no match, cleared, "more" | `spec-2338-history-read`; `DecisionsView.history`; e2e |
| 390 px and wide, nothing sideways | e2e |
| The suggestion list looked at, at 390 px | By the builder, with the pictures; the architect told if needed |
| Answered through the tunnel; the machine route still refused | `tower-routes.test.ts` |
| No other workspace, no removed one, no foreign key; stopped refused first | `spec-2338-history-read`; `tower-routes.test.ts` |
| Nothing written, the log not told; no migration | `spec-2338-history-read`; `spec-2338-history-route`; the diff |
| An empty log with lines is not an empty group | `spec-2338-history-read`; e2e (its old lines come before the log has anything) |
| History or Closed by what the host offers; VS Code unchanged | `DecisionsView.history`; the diff touches no `apps/vscode` file |
| 5,000 topics and 1,000 lines under half a second | `spec-2338-history-timing.e2e`; figures in the review |
| The dashboard browser suite passes on the gate's head, first run | The dispatched run, named in the PR; its report read for retries, since the workflow allows three: no test flaky, none retried |

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Taking `assignClosingLines` out of `takeClosingLines` changes the log's behavior | Low | High | A move with no change of logic; 2303's tests, which cover every case of the rule, run unchanged |
| `ruledBlocks` reads an id line differently from today's `closingLines` | Low | Medium | `closingLines` is built from it, and `spec-2303-logged-list` runs unchanged |
| A stored text parses differently out of its file (its zone) | Medium | Low | D6 gives it the file's zone line; a test with a bare-time heading |
| The search misses its budget at 5,000 | Low | Medium | Three queries, not one per topic; the timing test; the spec's remedy (an in-memory store) if it misses |
| The e2e seeding is slow or racy (the recorder's one-second settle) | Medium | Low | Each step waits on the route's own answer, and reads twice a second apart as the recorder needs; no sleeps beyond that |
| The suggestion list reads badly at 390 px | Medium | Medium | Looked at before the gate; the architect decides, with a picture |
| Another change to `DecisionsView.tsx` merges first | Medium | Low | Merge `main` before the PR; the browser suite on the merged head |

## Documentation Updates

- `codev/resources/decision-protocol.md` and its `codev-skeleton/` copy: what the tab shows of what has ended.
- `docs/workspace-views.md`: the host's two members, and the route.
- `codev/resources/arch.md`: the kept log is now shown on the page; the route.
- The PR: the route's four reasons for being safe through the tunnel, in the spec's words; that History or Closed
  follows from the host; the two members listed as additions an embedding host may provide.
