# Review: Attention page — send a request to a workspace's main architect

## Summary

The owner can now send a request to a workspace's `main` architect from the Attention view. On the
Tower page they pick a running workspace with a registered `main`. In a workspace's own Attention
tab the request goes to that workspace's `main`. The request is a thread of its own in Tower's
`attention_thread`, under a Tower-made id `request.<8 hex>`. It is sent through the inbox and render
gate and answered with `afx attention answer`. The owner can reply in the same thread and ends it
with Done, which is an insert-only row in a new table (migration v32). The work shipped in seven
plan phases, one commit each: storage, routes, overlay and counts, CLI/lint/docs, the shared view,
the Tower page, and browser acceptance on a scratch Tower. It also fixes one adjacent bug that was
already on main: a text box drawn while hidden was left with no height.

## Spec Compliance

- [x] On the Tower page the owner chooses a workspace, types a request and presses Send. It shows in
      the Requests group, and `main` receives one `REQUEST <id> #1` message through the inbox,
      delivered (Phases 2, 6, 7: e2e scenario 1).
- [x] `main` answers with `afx attention answer <id> 1 …`, and the answer shows in the request's
      thread within one poll. The request then counts as waiting on the owner (Phases 2, 3, 4, 7).
- [x] The owner replies in the card. `main` receives `REQUEST <id> #2` and answers, in the same
      thread, folded behind "2 earlier questions and answers" after #2268's merge (Phases 5, 6, 7).
- [x] Done takes the request off the Tower page and the workspace tab. `afx attention show <id>`
      still prints the whole thread, marked "(done)" (Phases 1, 4, 5, 6, 7).
- [x] The same flow works from a workspace's own Attention tab, which has no selector (Phase 5;
      e2e scenario 2).
- [x] The selector offers only running workspaces with a registered `main`. With several, Send is
      disabled until one is chosen. With none, one line says so (Phase 6).
- [x] `main` offline: the request is recorded and its thread says "Not yet with main: main is not
      running". When `main` starts again the held message is delivered and the pending word shows
      (Phases 2, 7: e2e scenario 3).
- [x] A repeated press (same press id and words) records one request and sends one message, even
      after Done (Phases 1, 2).
- [x] A press to a stopped workspace (`workspace-stopped`) or to one without `main`
      (`no-recipient`) is refused, and the words are kept in the box (Phases 2, 5, 6).
- [x] An answer or a reply on a done request is refused `request-done` and records nothing
      (Phases 1, 2).
- [x] Done while `main` owes an answer sends `main` one `DONE <id>` line through the inbox. Done after
      `main`'s answer, and a repeated Done, send nothing. The decision is made inside the Done
      transaction (Phases 1, 2, 7).
- [x] No route of this feature writes the decisions file: the e2e checks the file is byte-identical.
      A workspace with no decisions file can be sent a request from the Tower page and shows it
      there (Phases 2, 3, 6, 7: e2e scenario 4).
- [x] Counts: the workspace view, the Tower page's panel, its menu, tab label, tree chips and
      Overview, and the overview's `attention.waiting` where the workspace has a file, count a
      request only while it waits on the owner (Phases 3, 5, 6).
- [x] `afx attention lint` reports an item id starting `request.`. Such an item takes no question,
      and no request's thread is laid over it (Phases 3, 4).
- [x] A drawn request id already in use is drawn again. A test forces the collision through an
      injected generator (Phase 1).
- [x] The owner can reply while `main` still owes an answer, and the request keeps waiting on `main`
      (Phases 1, 6).
- [x] `afx workspace remove` deletes the workspace's requests and Done rows (`requestsEnded` in its
      report) (Phase 1).
- [x] An embedding page's existing host (no `sendRequest`/`endRequest`) still compiles against the new
      `host.d.ts` and renders requests read-only (Phase 5).
- [x] Unit tests cover the table functions, the routes and each refusal, the overlay and its version,
      the counts, the lint, the CLI output, and the views: form, selector, reply, Done, and
      read-only without the actions (Phases 1–6).
- [x] The acceptance path runs end to end in a browser against a scratch Tower: own port,
      `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` in a scratch folder, no IDE. There are 14
      screenshots, phone width (390) first, then desktop (1440), in
      `codev/reviews/2269-attention-page-send-a-request-/` (Phase 7). `main` is the claude stand-in
      rather than a plain shell; see Deviations.
- [x] The dashboard browser suite (`dashboard-e2e.yml`) was dispatched on the branch before the `pr`
      gate. Run 49233843343 failed on two test mistakes (PR Phase, below); run 49241623735, on the
      fixed head 27169a428, passed.

## Deviations from Plan

- **Phase 1 (request storage):** none in design. Eleven existing tests pinned v31 as the newest
  migration (found in two passes, four and then seven). All of them now name v32.
- **Phase 2 (routes):** widening `DecisionsAnswerResponse` to document | thread moved to Phase 4,
  next to the SDK reader and CLI that read it. Widening it in Phase 2 would have broken
  `afx attention answer` between commits. The send-limit check on a request's message cannot be
  reached by any text the 10 000-character limit allows. It is kept, as `ask` keeps its own, and is
  untested.
- **Phase 3 (overlay and counts):** the overlay is split into `withItemThreads` (items only, used by
  the machine read) and `withThreads` (items plus requests). Tower's thread reader moved from
  `tower-routes.ts` to `machine-decisions.ts` (`towerThreadReader`, with `towerWaitingRequests`), so
  one place keys a workspace. `towerWorkspaceAttention` reads the waiting count itself instead of
  taking it as a parameter. `MachineStatusSources` gained a required `waitingRequests`.
- **Phase 4 (CLI, lint, docs):** none.
- **Phase 5 (views):**
  - The host members are `sendRequest?` and `endRequest?`, not the spec's `request?`. The VS Code
    host class has a private `request` helper, and `private` is compile-time only, so the view
    would have shown a form that cannot send. The spec and plan were updated.
  - The form's hook is `useRequestForm.ts`, not `requestForm.ts`, which would collide with
    `RequestForm.tsx` on a case-insensitive file system.
  - `reconcile` now handles items and replies separately, so the Tower page can pass requests with
    no document.
- **Phase 6 (Tower page):**
  - The selector's accessible name is "Workspace to ask", because the panel's list menu is already
    named "Workspace".
  - A row's state follows Tower's `waitingOn`, not the item rule (latest unanswered question). The
    owner may reply before `main` answers, and the row has to agree with the counts.
  - The views' `replyTarget` no longer holds every reply on `gone: 'file-missing'`. It now holds one
    only when the requests are not known, otherwise every reply typed for a no-file workspace on
    the Tower page would have been held.
- **Phase 7 (browser acceptance):** (see also the PR round's dashboard-run fixes)
  - `main` is `helpers/agent-stand-in.mjs … claude`, not a plain shell, because a plain shell's
    prompt is not one the render gate knows. The stand-in draws Claude's empty composer and records
    what it receives. The plan already said so; the spec's success criterion still says "a plain
    shell".
  - The offline case closes `main`'s terminal with `DELETE api/tabs/architect` while a shell keeps
    the workspace running, and starts it again with `/api/launch`.
  - Local runs set `CODEV_TEST_ISOLATION=1`, so the scratch Tower never runs the machine's real
    `claude`.
  - The `useFitHeight` fix (UI/UX lesson, below) was added in place.

## Consultation Feedback

This repository's `porch.consultation` names two lanes, codex and claude, so no Gemini review ran.
Per-phase implementation reviews are off for ASPIR, so the plan phases had none.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: random ids can collide, so "can never" was wrong → **Addressed**: the id is drawn
  inside the recording transaction and drawn again while the workspace has it. A test forces the
  collision.
- **Concern**: turn-taking was unstated → **Addressed**: the owner may reply while `main` owes an
  answer, and the request waits on `main` until its latest question is answered.
- **Concern**: Done vs idempotent retries → **Addressed**: a repeated press is resolved by its press
  id before the Done check.
- **Concern**: who may answer → **Addressed**: any registered architect, as for items. An
  unregistered name is refused `not-an-architect`.
- **Concern**: screenshot order → **Rebutted**: phone width first is the architect's rule for this
  work.

#### Claude (COMMENT)
- **Concern**: `askedBefore` compares the item id, which a new request mints per press →
  **Addressed**: `requestedBefore` looks the press id up first.
- **Concern**: silent merge on collision → **Addressed** (same fix as codex's first concern).
- **Concern**: `GET api/decisions/requests` has no consumer, and the stopped wording is missing →
  **Rebutted / Addressed**: `afx attention requests` reads it, as the issue asks. The stopped
  wording was added for the read, the send and Done.
- **Concern**: an older `afx` against a newer Tower → **Addressed**: an edge row covers it. The
  answer is recorded and the old command then fails to print.
- **Concern**: a broken config hides the tab's form → **Addressed**: the tab shows its error with no
  form, and requests to that workspace are made on the Tower page.
- **Concern**: Tower-page plumbing (list model, menu rule, lone-row rule, held-line wording) →
  **Addressed**.
- **Concern**: cuts (the CLI command, the reserved prefix) → **Rebutted in part**: the CLI command
  stays because the issue asks for it. The new parser problem `reserved-id` was cut; the lint and
  the overlay rule stay.
- **Concern**: minor points (one predicate, the route reads its own body, reply while owed) →
  **Addressed**.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the Done notice must be decided atomically → **Addressed**: `recordRequestDone`
  returns `{ outcome, owed }` from one immediate transaction. Both race orders are tested.
- **Concern**: the offline case must show delivery once `main` is back → **Addressed** (Phase 7,
  scenario 3).
- **Concern**: #2268 as a dependency → **Addressed in substance**: Phase 5 asserted only what this
  work adds. Main, with #2268, was merged before Phase 6, and the fold is checked in the e2e.
- **Concern**: a test for an older Tower against the new page → **Addressed**: no `requests` means
  no form and no group.
- **Concern**: cut the workflow comment change → **Addressed**: cut.

#### Claude (REQUEST_CHANGES)
- **Concern**: neither request route checked that the id is a request → **Addressed**: both refuse
  an item id `invalid-request` before recording.
- **Concern**: held reply drafts collide with ruling drafts → **Addressed**: reply drafts live in
  the ruling store, through an optional fifth argument, with one key space and one `HeldDrafts`.
- **Concern**: `patchedReport` was the wrong patch for the Tower page → **Addressed**: a separate
  requests patch, tested on a no-file workspace.
- **Concern**: the predicate's other homes → **Addressed**: `isRequestId`/`REQUEST_ID_PREFIX` are in
  codev-types. The views keep a literal copy, held to it by a test.
- **Concern**: the counts and the normalized key → **Addressed**, with the Phase 3 change noted in
  Deviations.
- **Concern**: `storedText` before comparison → **Addressed**.
- **Concern**: Phase 2 too large → **Addressed**: split into Phases 2 and 3.
- **Concern**: `LIKE` misses the index → **Addressed**: a range query on `item_id`.

### PR Phase (Round 1)

The codex lane's first run failed because the model was at capacity, and the same command was run
again.

#### Codex (REQUEST_CHANGES)
- **Concern**: the reply route checked whether `main` is registered before checking whether the
  request is ended or unknown. In a workspace whose `main` had gone, a reply on an ended request was
  therefore refused `no-recipient`, not the specified `request-done` → **Addressed** (b1efe0f23).
  After the repeated-press check, the route now reads `requestStatus` and refuses `request-done` /
  `request-unknown` before it looks for `main`. `recordRequestReply` reads the same status again
  inside its transaction, so a Done racing the reply is still caught. A new route test covers an
  ended request and an unknown one with `main` gone, plus an open request with `main` gone, which
  still gets `no-recipient`. With the new check removed, the test fails.
- **Concern**: the dashboard browser run was still in progress at review time → **Addressed**. Run
  49233843343 (at 358a5a226) finished with two real failures, both caused by this work and both now
  fixed:
  - The new suite's no-decisions-file scenario failed at both widths. Its fixture had no `codev/`,
    so launching it ran `npx codev adopt`, which fails on CI. The fixture now creates `codev/`, and
    the launch helper asserts the workspace was not adopted.
  - An existing Tower-page test (`spec-2045-machine-view`, S10) looked the panel's "Workspace" menu
    up by a name that was not exact. It now also found the new "Workspace to ask" selector. Its two
    locators now use `exact: true`.

  The run was dispatched again on the fixed head, 27169a428, and passed (run 49241623735).

#### Claude (APPROVE)
- **Concern**: `readRequests` read every row of every ended request on each poll, although the spec
  says ended requests are excluded → **Addressed**: the row query skips ended requests with
  `NOT EXISTS` on `attention_request_done`, unless `includeDone` is passed. `attention_request_done`
  is still never pruned. It holds one small row per ended request, and a poll reads it only through
  the primary key, so pruning is left out (Follow-up Items).
- **Concern**: `requestTargets` returns `[]`, not `null`, for a read with no running workspace →
  **Rebutted**, with a comment added. With no running workspace an older and a newer Tower cannot be
  told apart, and the one line the empty list draws ("No running workspace has a main architect.")
  is true of either.
- **Concern**: reply refusal ordering → **Addressed** (codex's first concern, above).
- **Concern**: held reply drafts carry no `sent`, which is left implicit → **Addressed**: a comment
  at `reconcile`'s reply branch says a held reply is never sent again.
- **Concern**: the review's PR-phase section was a placeholder → **Addressed**: this section.

## Lessons Learned

### What Went Well

- Sending the architect the three hardest design points during Specify (a tab for no-file
  workspaces, the Done table, the Done notice) settled them in one exchange, before the plan.
- Codex's and Claude's plan reviews found two real holes before any code: request routes that did
  not check the id, and held reply drafts colliding with ruling drafts.
- Running every implementer's type check, VS Code's included, caught the `request?` name colliding
  with a private helper. The view's own tests could not have caught it.
- The browser acceptance followed the owner's real path (open the Tower page, then the panel). That
  found a squashed text box that unit tests in jsdom could not show, and that was already on main
  for the item Ask box.
- Testing the documented message formats against `requestMessage` and `requestDoneNotice` keeps the
  architects' docs (decision-protocol §3f) from drifting from what Tower sends.

### Challenges Encountered

- **Two count rules.** The item rule ("latest unanswered question") and a request's turn-taking
  disagree once the owner can reply before `main` answers. This was resolved by using Tower's
  `waitingOn` alone for the row, the counts and the views.
- **A missing file is not a stopped workspace.** The views treated `gone: 'file-missing'` as "hold
  every reply". That is true for the tab, whose requests come with its document, but not for the
  Tower page, which reads requests apart from the file. The fix narrowed `replyTarget`.
- **Load-sensitive suites.** Several pre-existing tests timed out under load during porch's checks
  (listed below). Each passed alone, and the checks were run again rather than skipped.
- **Stand-in vs on-screen check.** A stand-in that does not draw what it receives makes #1584's
  check call each delivery unconfirmed, and the resulting toast landed in screenshots.

### What Would Be Done Differently

- Name optional host members after checking every existing host class, before writing them into
  the spec.
- Merge main before a phase that depends on another builder's view work, rather than asserting
  around it and coming back.

### Methodology Improvements

- At a context-refresh boundary, porch's task list should be read in full before calling `porch
  next` again. At the Phase 1 → 2 boundary, calling it again moved past the refresh, and the refresh
  never ran.
- The spec template's acceptance line about a stub agent should allow for "a stand-in the render gate
  knows". A plain shell's prompt never takes a gated delivery.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, State Management: the `attention_thread` paragraph
  now covers request rows (`request.<8 hex>`, drawn by Tower, reserved from the file). It also
  covers `attention_request_done` (migration v32, insert-only, and why it is a table rather than a
  new `kind`), the range query on the index, and that removal and path canonicalization cover both
  tables.
- Routed: cold — `codev/resources/arch.md`, Attention View: a new "Requests (Spec 2269)" bullet
  covering the id predicate's home, the three routes and their bodies, the request message and the
  `DONE` notice, idempotency after Done, the answer and thread routes on a request id, `afx attention
  requests`, `requests` on both reads and in the `version`, the views' form and group, and the
  optional host actions. It also says a no-file workspace's requests are on the Tower page only. The
  Kinds bullet's single counting rule now adds requests waiting on the owner.
- No hot-tier change. Requests extend the Attention subsystem without changing a cross-cutting rule:
  the message path is the existing inbox-first rule, already in `arch-critical.md`.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2269] An optional host member that a view detects by its
  presence must not share a name with anything a host class already has, `private` included.
  - Applies when: a shared component reads optional capabilities off a host object that several
    packages implement. Does not apply when: the capability is declared by an explicit flag or
    version.
  - Came from: something that went wrong (caught by VS Code's type check before merge).
- Routed: cold — Testing — [From 2269] A render-gate stand-in that does not draw what it receives makes
  Tower's on-screen check call every delivery unconfirmed, with a 4 s toast on the Tower page.
  - Applies when: a browser suite's agent is `helpers/agent-stand-in.mjs`. Does not apply when: the
    agent is a real program that echoes its input.
  - Came from: something that went right once understood.
- Routed: cold — UI/UX — [From 2269] A text box fitted to its content must be fitted again when it is
  shown. Measured inside `display: none` it gets 0. Observe its width with `ResizeObserver`.
  - Applies when: a fit-to-content control can mount inside a hidden panel or tab. Does not apply
    when: the control is only mounted once it is visible.
  - Came from: something that went wrong (pre-existing, found by following the owner's path in the
    browser).
- Routed: cold — Testing — [From 2269] A scratch workspace for a real-Tower test needs `codev/`, or
  launching it runs `npx codev adopt`, which succeeds only where codev is installed. Create it, and
  assert the launch response's `adopted` is not true.
  - Applies when: a browser or e2e suite launches a throwaway workspace through Tower. Does not apply
    when: the suite registers the workspace without launching it.
  - Came from: something that went wrong (passed locally, failed on CI).
- Routed: cold — Testing — [From 2269] Playwright's accessible-name match is a case-insensitive
  substring unless `exact: true`. A new control whose name contains an existing one's breaks loose
  locators for the old one.
  - Applies when: naming a new control, or writing a `getByRole`/`getByLabel` locator. Does not apply
    when: the test uses testing-library, whose string names are exact by default.
  - Came from: something that went wrong (caught by the dashboard CI run).
- Routed: cold — Documentation — [From 2269] Regenerate the shipped skill hashes after a merge commit,
  not before it, or the generator drops hashes from main's side of the history.
  - Applies when: main is merged into a branch that also changed an afx skill copy.
  - Came from: something that went wrong (caught at the merge).
- No hot-tier change. The browser-acceptance lesson reinforces the existing hot lesson [From
  0009/1473] ("derive the check from the user's action") rather than adding a new one, and both hot
  files are at their cap.

## Flaky Tests

Each of these is pre-existing, failed under machine load during this project, and passed when run
alone. All were left running, not skipped.

- `packages/codev/src/agent-farm/servers/conversation/__tests__/record-reader.test.ts`: "a very long
  line > reads the same entries both ways…" hit its 5 s timeout, and "following the tail > agrees
  with one read…" also failed once (full suite, Phase 1).
- `packages/codev/src/commands/check/__tests__/check-pr-mechanics.test.ts` and `stub-bin.test.ts`: a
  10 s `beforeEach` timeout while building the stub binaries (Phase 1's first check).
- `packages/codev/src/commands/consult/__tests__/claude-cli-lane.test.ts`: "a default successful
  review", where a hook timed out after 10 s (Phase 5's first check).
- `packages/codev/src/commands/check/__tests__/check-pr-readonly.test.ts` (Scenario 23): the stub
  `pr-view` timed out after 20 s (Phase 5's first check).
- Browser, decisions config, full run: `bugfix-2210-refresh.test.ts` ("Refresh makes the program
  redraw at an unchanged size, from any window") failed when the size holder had not moved within
  its 10 s poll. `bugfix-2161-paste-limit.test.ts` ("an image with text, by the paste shortcut")
  timed out in its 15 s `waitForResponse`. Each passed alone three times out of three.
- Environment, not a flake: `apps/web`'s suite fails 256 tests on Node 26, where `localStorage` is
  undefined because Node's own global replaces jsdom's. On Node 22, CI's version, it passes.

## Follow-up Items

- The VS Code Attention panel shows requests read-only. Its host could gain `sendRequest` and
  `endRequest` (not in this issue, by the architect's answer).
- `afx machine attention` prints items only. It could list requests waiting on the owner.
- Requests to architects other than `main`, to builders, or to another Tower (out of scope by the
  issue).
- An `afx` older than its Tower records an answer to a request and then fails to print it. This
  arises only across installs, since both ship in one package.
- `attention_request_done` and an ended request's `attention_thread` rows are kept forever. Pruning
  them would need a retention rule (Claude's PR review).
- Wording: `afx attention answer` on an ended request says "The owner ended request request.<id>", the
  word doubled because the id begins with it. Seen in the verify run, after the PR was approved, so
  left for a later change.
- The pre-existing flaky tests above, for whoever owns those suites.
