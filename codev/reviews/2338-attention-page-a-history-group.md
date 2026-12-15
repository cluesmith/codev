# Review: Attention page: a History group with the last 50 topics, expandable, with a filter over all of them

## Summary

A workspace's Attention page now ends with one collapsed group, **History**, where the Closed list was. Opened, it
lists the last fifty topics that ended there (ruled items and requests the owner marked Done, from Spec 2303's kept
log, newest first, then the `## Ruled` lines the log does not hold). Each kept topic opens in place to the card it
had, read-only. One box searches every topic on Tower, not only the fifty. It took four plan phases: Tower's read,
the route, the group and the dashboard's host, and the browser suite with the documents. One part of the spec, a
suggestion drop-down under the box, was built, judged at phone width and removed on the architect's decision.

## Spec Compliance

- [x] One group "History" at the very bottom, closed on load, no count; the page's count and badge unchanged; the
      Closed list gone from it (Phase 3; browser suite, Phase 4).
- [x] Opened on more than fifty topics, exactly fifty: kept topics newest first, then unheld `## Ruled` lines in the
      file's order under their one note (Phase 1 read, Phase 3 view, Phase 4 browser suite).
- [x] A ruled item and a done request side by side in time order, each with its title, how it ended (`<word>`,
      "closed", "done") and when (Phases 1 and 3; the browser suite checks one of each next to each other).
- [x] A line the log holds is shown once, as its item; an unheld line is its own row with no chevron. The rule for
      which line is whose is the log's own (`assignClosingLines`, taken out of `takeClosingLines`), so History and
      the log cannot disagree (Phase 1; Spec 2303's tests unchanged and green).
- [x] A row opened shows the card as it stood, with its picture, its questions and answers and its ruling, or a
      request's thread and Done; nothing to press but the thread's fold, while a link or a picture in its text does
      what it does on an open card and writes nothing (Phase 3, and a test added at the PR's review; the browser
      suite loads the picture and counts the card's controls).
- [x] The filter finds a topic older than the fifty by a word found only in its thread; a narrowed row opens in place
      on a tap on its title; "Nothing matches “…”." for no match; cleared, the last fifty return; more than fifty
      matches says so in its one line (Phases 1, 3 and 4).
- [x] Each of these at 390 px wide, with touch, and at 1280 px; nothing scrolls sideways (Phase 4).
- [x] The suggestion list looked at by the builder at 390 px. It read as a second copy of the narrowing rows and sat
      over them; the architect had the picture and a proposal before the gate and removed it (Phase 4; spec section
      6, amended in place).
- [x] The route answers through the tunnel for the page's own workspace; the machine route stays refused there
      (Phase 2, `tower-routes.test.ts`).
- [x] The route never answers another workspace's topics, a removed workspace's at the same path, or a `topic` key
      that is not this workspace's and ended; a stopped workspace is refused before anything is read (Phases 1 and
      2).
- [x] Nothing is written by a History read: no row, no file, and the recorder is not told. The test reads twice a
      second apart through Tower's real recorder; the page's own read, done the same way, is told and stores, so the
      check can fail. No migration (Phases 1 and 2).
- [x] With the log empty and `## Ruled` holding lines, the group is not empty (Phase 1; the browser suite's first
      step, before anything has ended).
- [x] A host with both History members shows History and no Closed list; one with neither shows Closed and no
      History. No VS Code file is touched, so its panel keeps Closed (Phase 3).
- [x] With 5,000 kept topics and 1,000 lines, a History read with and without a search: medians 106 to 149 ms, the
      slowest of thirty runs 363 ms, against the half-second budget. The scan in Tower's JavaScript is enough; the
      in-memory store the spec held in reserve was not needed (Phase 1, `spec-2338-history-timing.e2e.test.ts`).
- [ ] The dashboard's browser suite (`dashboard-e2e.yml`) on the gate's head, first run: dispatched once on that
      head after the PR's consultation settles. Its result, with whether any test was retried, is in the PR and
      the gate message, not in this file, which is written before it.

## Deviations from Plan

- **Phase 1.** Two helpers beyond the plan's list: `readClosedEntries` (the query `takeClosingLines` ran, now
  shared with History) and `readWorkspaceThreads` (a workspace's threads in one read). The ruled word became one
  function, `rulingWordOf`, which `afx attention history` now uses too.
- **Phase 3.** `refusalOrError`'s return type needed no widening, as the plan expected: the History results'
  refusal and error have the same shapes as the ruling result's. History's state is not reset when the host object
  changes: a host is one per workspace by contract, and the drafts' store does the same.
- **Phase 4.** The browser suite is in the decisions config's one-worker `listed` project, not `unlisted`: the #2349
  guard counts any suite that imports `requests-suite.ts` as one that may list a workspace. Its own workspaces are
  in the temp folder.
- **Phase 4, the suggestion drop-down (D10), superseded.** Built as an ARIA combobox with Tower's `inTitle`, judged
  at 390 px: typing a title's word, the drop-down listed the same titles in the same order over the first rows, and
  a line's suggestion showed its raw markdown. The architect chose to remove it. The box is a plain `type="search"`
  box; the rows narrowing as the owner types are the suggestions, and a tap on a narrowed row's title opens it in
  place. The overlay, the combobox roles, arrow-key choosing, the chosen-topic state and `inTitle` are gone from
  the view, the hook, the types and Tower's read, and the tests were changed to match. Spec section 6 and the plan's
  D10 say so in place. `removed-drop-down-390.png` shows it as built.

## Consultation Feedback

This repository's consultation runs two lanes, Codex and Claude (`.codev/config.json`); Gemini is not configured.
Answers in full are in `codev/projects/2338-attention-page-a-history-group/`.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: A line row cannot be drawn "as written": `title` drops the list marker and there is no raw field. →
  **Addressed**: `DecisionHistoryTopic.line` carries the block as written; a line's `title` is its first line.
- **Concern**: A line chosen from the suggestions has nothing to open. → **Addressed** then: choosing one showed that
  line as its row. Moot since the drop-down was removed.
- **Concern**: The tunnel reason overstates what the thread route serves for a closed item. → **Addressed**: reason 2
  now says the questions written in an item are in its text, which the page showed, and the thread route serves the
  recorded ones and an ended request's thread.
- **Concern**: `firstSeenAt` has no use. → **Addressed**: removed from the card.

#### Claude (REQUEST_CHANGES)
- **Concern**: "Nothing is written" contradicts reading the file as `GET …/api/decisions` does, which tells the
  recorder, which writes. → **Addressed**: History reads through `readFileText`, which tells the log nothing; test 12
  reads twice a second apart.
- **Concern**: The cap silently hides older line matches. → **Addressed**: the answer carries `more`, and a search
  with more than fifty matches says so in one line.
- **Concern**: A chosen title could exceed the box's 200 characters. → **Addressed** then (cut to 200); moot since
  the drop-down was removed.
- **Concern**: A line's `title` under-specified. → **Addressed** with Codex's first point.
- **Concern**: `writable: false` is not what makes a card read-only. → **Addressed**: History draws the card with no
  actions and the empty draft store; a test covers a "closed" item on a host that gives `ask`.
- **Smaller notes** (`docs/workspace-views.md` and its token test, the host's result types with the open refusal
  code, the log's outcome words, the search's shape, closing and reopening, the architect's 390 px instruction in
  the spec): all **Addressed**.
- **"What could be cut"**: the suggestion drop-down. → kept at the time, as the owner asked for an auto-complete and
  the architect had agreed to it; the 390 px look later bore the reviewer out and the architect removed it.

### Plan Phase (Round 1)

#### Codex (COMMENT)
- **Concern**: Seeding wording ("routes only" against a file rewrite). → **Addressed**: the test writes the file as
  `main` would; everything Tower does goes through its routes.
- **Concern**: No test that an opened card stays as fetched and is fetched again on reopening. → **Addressed**: a
  Phase 3 test.
- **Concern**: The phone run should exercise touch. → **Addressed** in part: the phone context has touch and taps;
  choosing on `pointerdown` was not taken, since a finger starting a scroll would choose. Moot since the drop-down
  was removed; the phone run still taps titles.
- **Concern**: Read the CI report for retries, since the workflow allows three. → **Addressed**: in the criteria
  table, and in the gate message.
- **Concern**: The workflow step rename can be cut. → **Addressed**: cut.

#### Claude (COMMENT)
- **Concern**: The empty-title-is-the-id rule had no owner. → **Addressed**: Tower makes it the id; tested.
- **Concern**: `assignClosingLines` should return places, not texts, or two identical blocks collide. →
  **Addressed**: it returns places; tested with two byte-identical blocks of one id.
- **Concern**: A new read-only card would drift from `DecisionCard`. → **Addressed**: History draws `DecisionCard`
  and `RequestCard` themselves with no actions, `anchored={false}` and a new `ended` prop.
- **Concern**: The suite's project depends on `listed: false`. → **Addressed** in the plan; in the end the suite is
  in `listed` (Deviations, Phase 4).
- **Smaller notes** (reuse `recordedRequests`' mapper, a `q` of spaces is no search, a Tower without the route):
  all **Addressed**.

### Implement phases

No review per plan phase: ASPIR's per-phase review is off by default and this project did not turn it on.

### Review Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: History cards are not inert: a link in a card goes to the host's `openExternal`, a picture to its
  `showImage`, and markdown `<details>` still fold; the read-only test checks forms, radios and buttons only. →
  **Rebutted**, with a test and a spec line added. Read-only in the issue and the spec is "nothing in History can
  be ruled, answered or reopened". Opening a link outside the page or a picture full size reads and writes
  nothing, as on the open card, and the issue asks for the card "with its pictures": on a phone, tapping a picture
  to see it whole is part of reading it. A new test opens a card on a host that has every acting member, clicks a
  link and a picture, sees `openExternal` and `showImage` called once each, and sees `rule`, `ask`,
  `sendRequest`, `endRequest` and `trackRequest` never called. Spec section 5 now says so in one line.
- **Concern**: The dashboard browser suite on the gate's head is not yet run. → **N/A** at this round: by the plan it
  is dispatched once, on the gate's head, after this consultation settles; its result and its retries go in the PR
  and the gate message.

#### Claude (APPROVE)
- **Note**: A fence, table or multi-paragraph note inside `## Ruled` would be split across rows. → **N/A**: within
  the spec ("one row a line"); the protocol writes each entry as one line. Recorded here as an accepted limitation.
- **Note**: A read with no search still selects each entry's text and every thread row. → **N/A**: the thread rows
  are needed for a request's title, and the measured medians are 106 to 149 ms against 500. Passing "searching"
  down to the text query is a possible later saving, not needed now.
- **Note**: An unreachable state (a kept text that parses as other than one item, an entry with no text) throws and
  empties the group rather than one row. → **Rebutted**: fail fast is this project's rule; each state is
  unreachable by how the log writes, and the route's error shows as History's message, not a crash.
- **Nit**: an empty word (a ruling with no word whose comment begins with a blank line) drew an empty code pill. →
  **Addressed**: the row says "ruled"; tested, and the test fails without the fix.
- **Nit**: the title is a `<span onClick>`. → **N/A**: the labelled chevron button beside it is the control for
  the keyboard and screen readers; the title is a larger target for a finger.

## Lessons Learned

### What Went Well

- **Reusing the log's own functions.** Taking `assignClosingLines` out of `takeClosingLines`, and exporting
  `chosenItem`, `chosenRequest`, `newestFirst` and `requestTitle`, made "History lists as `afx attention history`
  does" and "History and the log never disagree about a line" true by construction. Spec 2303's tests ran unchanged.
- **Drawing the open card with no actions** instead of a second read-only card: the History card is the open card,
  notices and heading included, and the only new props are `ended` and `children`.
- **The look at phone width before the gate.** The suggestion drop-down passed its unit and browser tests, and still
  read badly on a phone. A picture and a proposal went to the architect, who decided in minutes.
- **Mutation checks at every phase** (zone dropped, parameters checked after the file, History telling the log, the
  route kind or the dispatch removed, reads while closed, an answer for old text applied): each made tests fail.

### Challenges Encountered

- **A read that was not read-only.** The page's own read tells the Attention recorder what it read, and the recorder
  stores it. The spec's first draft said History reads "as `GET …/api/decisions` does" and also "writes nothing",
  which contradict each other. The spec review caught it. `readFileText` (locate, contain, read) is now the shared
  first half of the page's read, and History stops there.
- **Lines with no trustworthy time.** Lines written before the log existed often carry a time with no date. They
  go after the kept topics in the file's order, which the architect accepted; nothing guesses a date.
- **The browser suite's seeding.** The recorder stores a list only once the file has read the same for a second, so
  each step reads the file twice a second apart. The first run failed on my own wrong guess of a thread's shape.

### What Would Be Done Differently

- Mock the suggestion drop-down at phone width before building it. The spec review's "what could be cut" had
  already named it, and a picture of the narrowing rows with a drop-down over them, drawn before Phase 3, would have
  shown the same thing without building it and then taking it out of five packages.

### Methodology Improvements

- When a spec has a UI part that a reviewer names as cuttable and the architect has flagged as a risk at phone
  width, the plan could put a throwaway mock-up of that part in its first UI phase, judged before the real build.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, Decisions: the kept log is now shown on the workspace's own page, in
  History; the routes paragraph names `GET /api/decisions/history` (exact-key read, `assignClosingLines` shared with
  `takeClosingLines`, `readFileText` with no recorder told, a `read` route that answers through the tunnel unlike
  the machine-wide `attention-history`). Done in Phase 4.
- Also documented (not arch docs): `docs/workspace-views.md` (the host's two optional members, the route, History
  as an addition that leaves `decisionsApi` at 1) and `decision-protocol.md` in both trees (what the page shows of
  `## Ruled`).
- No hot-tier change: nothing here changes how a future builder must work across the system. The route is one more
  workspace decisions route, under the rules those already follow.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2338] A read that sits beside reads which feed a recorder may inherit their
  writes: Tower's page read tells the Attention recorder, which stores what it read. A read promised to write
  nothing takes the file through a function that tells no one (here `readFileText`), and its test proves it against
  a control: the page's read, done the same way, is told and stores.
  - Applies when: adding a read route or reader beside ones that feed a log, cache or recorder. Does not apply when
    the new read is meant to feed it.
  - Came from: something that went right (the spec review caught the contradiction before any code).
- Routed: cold — UI/UX — [From 2338] A suggestion drop-down over a list that already narrows as the owner types
  repeats that list on top of it. Look at it at phone width before calling it done, and bring a picture to the
  decider; here it was built, judged and removed.
  - Applies when: a search box sits above a list of the very things it would suggest. Does not apply when the
    suggestions are something else (search terms, tags, people).
  - Came from: something that went wrong (built, then removed), caught by a check that went right.
- Not added: the Node 26 `localStorage` note for the web suite, already in Testing three times.

## Flaky Tests

No pre-existing test was flaky. One test this PR added failed once in a whole run of the views suite, after
passing alone and in an earlier whole run: `DecisionsView.history.test.tsx`, "reads a quarter second after the last
keystroke", asserted a boundary one millisecond wide while its fake clock also follows real time
(`shouldAdvanceTime`), so a loaded run ticked past it. It now checks that the read is not made at the keystroke and
is made after the pause; the exact quarter second stays pinned in `useHistory.test.ts`, whose fake clock does not
follow real time. Three whole runs after the change: 563 passed each.

## Follow-up Items

- **VS Code's History.** Its panel keeps the Closed list until its host relays the two History members (spec, Open
  Questions 1). A follow-up issue if the owner wants History there.
- **The machine-wide Attention view** gains no History in this work (the architect's decision, in the issue).
