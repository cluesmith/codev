# Plan: Attention page: send a request to a workspace's main architect, answered as a thread

**Specification**: [codev/specs/2269-attention-page-send-a-request-.md](../specs/2269-attention-page-send-a-request-.md)

## Executive Summary

This follows the spec's Approach 1:

- A request is a thread in `attention_thread` under a Tower-made id `request.<8 hex>`.
- The owner's words are its questions. Each is recorded with its inbox message in one transaction
  and delivered through the inbox and render gate.
- The architect answers with the existing `afx attention answer`.
- Done is one row in a new insert-only table, `attention_request_done` (migration v32).
- The owner's side has its own routes (`api/decisions/requests`, `…/requests/done`). They answer with
  the workspace's open requests rather than the decisions document, so a workspace without a
  decisions file can take requests.
- The views read requests inside their existing reads: the document's optional `requests`, and the
  same on each machine workspace. They draw them with `Thread`.

The work goes bottom up:

1. Storage.
2. Tower's routes and messages.
3. Requests laid over every read, with the counts.
4. The command line and the architects' docs.
5. The shared view and the dashboard host.
6. The landing page.
7. The browser acceptance run.

Each phase builds and passes its tests on its own, and is one commit.

**Issue #2268** (builder air-2268) changes `Thread.tsx` and merges first. This plan only *consumes*
`Thread`, passing it `entries`. Phase 5 is the first to draw a request with it:

- If #2268 has merged by then, main is merged before Phase 5 starts.
- If it has not, Phase 5's tests assert only what this work adds (the entries passed, reply, Done)
  and nothing of `Thread`'s own rendering. They run again once main is merged.
- Main is merged with #2268 before Phase 7, whose screenshots must show the folded thread and the
  pending word.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "request_storage", "title": "Request storage: the Done table and request records"},
    {"id": "tower_routes", "title": "Tower: request routes and messages"},
    {"id": "tower_overlay_counts", "title": "Tower: requests on every read, and the waiting counts"},
    {"id": "cli_lint_docs", "title": "Command line, lint and the architects' docs"},
    {"id": "workspace_views", "title": "Attention view: the form, the Requests group and the dashboard host"},
    {"id": "landing_page", "title": "Landing page: the workspace selector, request rows and counts"},
    {"id": "browser_acceptance", "title": "Browser acceptance on a scratch Tower"}
  ]
}
```

## Phase Breakdown

### Phase 1: Request storage: the Done table and request records

**Dependencies**: None

#### Objective

Everything requests store, behind tested functions: the new table and its migration, recording a
new request and a reply, Done, reading requests, and the cleanup paths. Nothing is wired to a route
yet.

#### Files to Create / Modify

- `packages/types/src/api.ts`: `REQUEST_ID_PREFIX = 'request.'` and `isRequestId(id)`, the spec's one
  predicate, a runtime export as `DECISIONS_API` is. Tower, the lint and the CLI import it from here.
  The views keep a literal copy (Phase 5) held to this one by a test. Exported from
  `packages/types/src/index.ts`.
- `packages/codev/src/agent-farm/db/schema.ts`: `ATTENTION_REQUEST_DONE_SCHEMA`, embedded in
  `GLOBAL_SCHEMA` after `ATTENTION_THREAD_SCHEMA`:

  ```sql
  CREATE TABLE IF NOT EXISTS attention_request_done (
    workspace_path TEXT NOT NULL,
    item_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workspace_path, item_id)
  )
  ```
- `packages/codev/src/agent-farm/db/migrations.ts`: migration v32, which runs that schema and records
  the marker in one transaction, as v30 does. `GLOBAL_CURRENT_VERSION` goes from 31 to 32. If main
  takes v32 before this merges, renumber here and in the test; the migration-number test fails a
  duplicate.
- `packages/codev/src/agent-farm/db/types.ts`: `DbAttentionRequestDone`.
- `packages/codev/src/agent-farm/db/attention-thread.ts`:
  - **The request-id match.** Every query selects request rows by the range
    `item_id >= 'request.' AND item_id < 'request/'`, because `/` follows `.`. That uses the
    existing `(workspace_path, item_id, …)` index; a case-insensitive `LIKE` would not.
  - **`recordRequest(db, { workspacePath, to, text, requestId }, saveMessage, { now, newId })`.**
    Runs in an immediate transaction:
    - It looks the press id up first. A row with the same words that is question 1 of a request is
      that press, and the function returns `{ recorded: false, id }`. Other words return
      `{ recorded: false, before: 'different' }`.
    - Otherwise it draws ids from `newId` until no `attention_thread` row and no
      `attention_request_done` row of the workspace has the drawn id. The default `newId` is
      `request.` plus 8 hex characters from `randomBytes(4)`.
    - It inserts question 1, calls `saveMessage`, and returns
      `{ recorded: true, id, number: 1, messageId }`.
  - **`recordQuestion` gains an optional `refuseIf(db)` hook.** It runs inside the transaction,
    after the press-id check, so a repeated press is answered first, even after Done.
    `recordRequestReply` is `recordQuestion` with a hook that refuses `request-done`. The numbering
    and message-saving code is not copied.
  - **`recordRequestDone(db, workspacePath, id, now)`.** Runs in an immediate transaction and returns
    `{ outcome: 'recorded' | 'already' | 'request-unknown', owed: boolean }`. `owed` is decided in
    the same transaction as the insert: whether the request's highest-numbered question had no
    answer when Done was recorded. SQLite serializes the two immediate transactions, so Done and an
    answer racing it can each be ordered only one way, and the notice follows that order. It uses
    `INSERT … ON CONFLICT DO NOTHING` and refuses an id with no thread row.
  - **`isRequestDone(db, workspacePath, id)`.**
  - **`recordAnswer` refuses a done request.** For a request id it checks for a Done row inside a
    transaction, and `'request-done'` joins its results.
  - **`readRequests(db, workspacePath, { includeDone })`.** The request ids, each with its rows in
    thread order and whether it is done, oldest first by its first row's `at`.
  - **`waitingRequestCount(db, workspacePath)`.** Open requests whose highest-numbered question
    has an answer.
- `packages/codev/src/agent-farm/servers/workspace-removal.ts`: `purgeWorkspaceRecords` also removes
  `attention_request_done` (a new count, `requestsEnded`), and its caller's report names it.
- `packages/codev/src/agent-farm/db/canonicalize-workspace-paths.ts`: the table joins the list, with
  its own mover. The mover moves rows with `UPDATE OR IGNORE`, then deletes and reports what is left
  under the old spelling. A plain `UPDATE` would fail on a duplicate primary key.

#### Deliverables

- [ ] The predicate, the table, its migration v32, and `GLOBAL_SCHEMA`
- [ ] The functions above, with doc comments in the files' own style
- [ ] Removal and canonicalization of the new table
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **Migration.** A fresh database has the table. An existing v31 database gains it at v32, and
      nothing else changes. The migration-number test passes.
- [ ] **Repeated press.** A repeated new-request press, sequential or concurrent, records one
      request and saves one message, and both presses get the same id. A press id reused with other
      words is refused.
- [ ] **Id collision.** A forced collision is drawn again: `newId` returns a used id first, used by
      a thread row in one case and by a Done row in another.
- [ ] **Reply.** A reply takes the next number, also while the latest question is unanswered. A
      reply on a done request is refused. A repeated reply press after Done answers as the first
      did.
- [ ] **Done.**
  - Done is idempotent and refuses an unknown id.
  - `owed` is true when Done comes before the answer, and false when the answer comes first. Both
    orders are tested.
  - An answer to a done request is refused.
- [ ] **Cleanup.** Workspace removal deletes both tables' rows for that workspace only.
      Canonicalization moves Done rows and reports a duplicate.
- [ ] **Build.** `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/attention-thread.test.ts`: new `describe` blocks for
  requests, on an in-memory database built from `GLOBAL_SCHEMA` (the file's existing harness).
- `packages/codev/src/agent-farm/__tests__/spec-2269-migration-v32.test.ts` (new), modelled on
  `spec-2209-migration.test.ts`.
- `packages/codev/src/agent-farm/__tests__/peer-storage-migration.test.ts`: its duplicate-number
  check covers v32 unchanged.
- The existing removal and canonicalization tests gain the new table: the workspace removal test
  that counts `threadEntries`, and `spec-1658-workspace-path-canonical.test.ts`.

### Phase 2: Tower: request routes and messages

**Dependencies**: Phase 1

#### Objective

Tower serves requests over HTTP. It records and sends a new request or a reply, and records Done,
with the notice to `main` when it owed an answer. It answers and shows a request by its id, and
refuses what it must.

#### Files to Create / Modify

- `packages/types/src/api.ts`:
  - `DecisionRequest { id; qa: DecisionQaEntry[]; waitingOn: 'owner' | 'architect' }`.
  - `DecisionRequests { to: string | null; workspaceName: string; open: DecisionRequest[] }`.
  - `DecisionsRequestBody { id?: string; text: string; requestId: string }` and
    `DecisionsRequestDoneBody { id: string }`.
  - `DecisionsRequestsResponse`: `{ ok: true; id?: string; requests: DecisionRequests }` or a
    refusal.
  - `DecisionsAnswerResponse` becomes `DecisionsReadResponse | { ok: true; thread: DecisionThread }`.
  - The refusal codes `request-unknown` and `request-done`.
  - Exported from `packages/types/src/index.ts`.
- `packages/codev/src/agent-farm/servers/decisions/thread.ts`:
  - `requestMessage({ id, number, text })` and `requestDoneNotice(id)`, built as `questionMessage`
    is: `normalizeRemoteBody`, `> ` quoting, `shellWord`. The hint line goes on #1 only. Every
    request message ends with the answer command.
  - `recordedRequests(db, workspacePath, architects, workspaceName)` builds `DecisionRequests`:
    `qa` from `recordedEntries`, and `waitingOn: 'owner'` when the highest-numbered question has
    an answer.
  - `ThreadReader` gains `workspaceName()`.
- `packages/codev/src/agent-farm/servers/decisions/routes.ts`:
  - `handleRequestsGet` returns the open requests.
  - `handleRequestsPost` reads its own body, because `id` is optional, and checks the text as
    `readAsk` does:
    - `storedText` is applied before anything compares it, so a repeated press with a lone
      surrogate matches.
    - Empty text is refused `empty-question`. Text over `MAX_THREAD_TEXT_LENGTH` is refused
      `text-too-long`.
    - With `id` present, an id that is not `isRequestId` is refused `invalid-request`, so a reply
      can never land in an item's thread. An id with no thread row is refused `request-unknown`.
    - Without `main` registered, the request is refused `no-recipient`.
    - A message over the send limit, measured at the widest number as `ask` does, is refused.
    - It records with `recordRequest` or `recordRequestReply`, responds, and then offers the
      message.
  - `handleRequestsDone` refuses a non-request id `invalid-request` and an unknown one
    `request-unknown`. Then it records and responds. When the outcome is `recorded` and `owed` is
    true, it then saves and offers the notice to `main`. The notice is best-effort: a failure is
    logged, never returned.
  - `handleDecisionsAnswer` and `handleDecisionsThread` branch on `isRequestId` before the file is
    read. `handleDecisionsAsk` refuses a request id `invalid-request`.
  - `DECISIONS_REFUSAL_STATUS` gains the new codes, `DecisionsRouteKind` gains
    `'request' | 'done'`, and `WORKSPACE_STOPPED` gains wording for both, as in the spec.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`:
  - Three entries in `DECISIONS_ROUTES`, so the workspace-stopped guard covers them.
  - The three dispatches.
  - `workspaceName` in `decisionsThreadReader`, from `getWorkspaceName`.

#### Deliverables

- [ ] Wire types, the message and notice builders, the three routes, the answer, thread and ask
      branches, and the wiring
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **Refusals.** Every refusal in the spec's Contracts and Edges tables is answered with its code
      and status:
  - empty, too long, and over the send limit;
  - `no-recipient`, `request-unknown`, `request-done`, `question-unknown` and `not-an-architect`;
  - `invalid-request` for a bad body, a reused press id, an item id on either requests route, and a
    request id on `ask`;
  - `workspace-stopped` for the three new routes.
- [ ] **Messages.** A new request and a reply each save exactly one inbox message to `main`, with the
      spec's text, and offer it after responding. A repeated press saves none.
- [ ] **Done notice.** Done on a request waiting for `main` saves one `DONE` notice. Done after
      `main`'s answer saves none, and so does a repeated Done. A failing notice port leaves the Done
      recorded and the response `ok`.
- [ ] **No file needed.** Answer and thread on a request id work with no decisions file, and with a
      broken decisions config.
- [ ] **Build.** `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/decisions-requests.test.ts` (new): the route handlers on a
  fake `http` pair and an in-memory database, with `ThreadPorts` fakes recording `saveMessage` and
  `deliverMessage` calls. This is the pattern `decisions-ask.test.ts` already uses for
  `handleDecisionsAsk`.
- `decisions-ask.test.ts`: `ask` refuses a request id.
- `decisions-routes.test.ts`: the answer and thread branches, and the refusal status table.
- `tower-routes.test.ts`: the three routes are in `DECISIONS_ROUTES` and answer `workspace-stopped`
  for a stopped workspace.

### Phase 3: Tower: requests on every read, and the waiting counts

**Dependencies**: Phase 2

#### Objective

Every read a view polls carries the workspace's open requests, and every count of what waits on the
owner includes the requests waiting on the owner, as the spec rules.

#### Files to Create / Modify

- `packages/types/src/api.ts`: `DecisionsDocument.requests?: DecisionRequests`.
- `packages/types/src/machine-reads.ts`: `MachineDecisionsWorkspace.requests?: DecisionRequests`.
- `packages/codev/src/agent-farm/servers/decisions/thread.ts`: `withThreads` lays `requests` over the
  document and covers them in `version`. An item whose id `isRequestId` gets `questionTo: null` and
  no recorded thread.
- `packages/codev/src/agent-farm/servers/machine-decisions.ts`:
  - `withMachineThreads` sets `requests` on every workspace, including one with `open: null`.
  - `towerWorkspaceAttention(workspacePath, waitingRequests)` takes the count as a parameter and
    adds it when `hasFile` is true.
  - `machineWorkspaceDecisions(read, waitingRequests)` adds it when `openDecisions` is a number.
    Both stay pure.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: where `data.attention` is set, it passes
  `waitingRequestCount(getGlobalDb(), normalizeWorkspacePath(workspaceRoot))`. The key is
  normalized as `decisionsThreadReader` normalizes it, so a respelled path does not count zero.
- `packages/codev/src/agent-farm/servers/machine-status.ts`: `MachineStatusSources` gains
  `waitingRequests(workspacePath)`. Tower's sources implement it with the normalized key, and the
  existing unit tests keep their seam.

#### Deliverables

- [ ] `requests` on the document and on each machine workspace
- [ ] The counts
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **The overlay.** The document and every machine workspace carry `requests`, a workspace with
      `open: null` included. `version` changes on a new request, an answer and a Done.
- [ ] **Reserved ids.** A `request.`-prefixed item gets no recipient and no thread.
- [ ] **Another Tower's read.** It stays plain, with no `requests`.
- [ ] **Counts.** `attention.waiting` adds waiting requests only with `hasFile: true`.
      `openDecisions` adds them only when it is a number, and a null stays null.
- [ ] **Build.** `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `machine-decisions.test.ts`:
  - `withMachineThreads` with requests, including `open: null`.
  - `readMachineDecisions` without the overlay has no `requests`.
  - Both counts' rules.
- `decisions-routes.test.ts`: `GET api/decisions` carries `requests`, `version` moves, and the
  reserved-id item behaves as the spec says.
- The machine status tests: the new source member feeds `openDecisions`.

### Phase 4: Command line, lint and the architects' docs

**Dependencies**: Phase 2

#### Objective

An architect can list the workspace's open requests, answer one and print one. The lint refuses the
reserved prefix. The docs that teach architects to answer questions teach requests too.

#### Files to Create / Modify

- `packages/sdk/src/tower-client.ts`: `getDecisionRequests(workspacePath)`. `answerDecision`'s
  verdict reader takes either success shape, document or thread.
- `packages/codev/src/agent-farm/commands/attention.ts`:
  - `attentionRequests()` and `renderRequests(requests)`, which is pure and tested.
  - `attentionAnswer` reads `thread.qa` for a request id (`isRequestId` from codev-types) and
    `document.items` otherwise. The success line for a request says the owner sees it in the
    request's thread.
  - `renderThread` prints "(done)" for a closed request.
- `packages/codev/src/agent-farm/cli.ts`: `attention requests`, and help text for `answer` and `show`
  that names request ids.
- `packages/codev/src/agent-farm/servers/decisions/lint.ts`: in `lintItem`, a heading id that
  `isRequestId` is a finding: "the id begins request., which Tower keeps for requests; write it as
  <name>-<n>".
- Docs, in both trees:
  - `codev/resources/decision-protocol.md` and `codev-skeleton/resources/decision-protocol.md`: a
    section on requests. It covers what arrives, how to answer, asking back inside the answer, the
    `DONE` notice, and `afx attention requests`.
  - `codev/roles/architect.md` and `codev-skeleton/roles/architect.md`: one line beside the existing
    questions line.
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    the new command.
  - The `afx` skill: `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
    `codev-skeleton/.claude/skills/afx/SKILL.md` and `codev-skeleton/.codex/skills/afx/SKILL.md`.

#### Deliverables

- [ ] `afx attention requests`, and `answer` and `show` on request ids
- [ ] The lint rule
- [ ] The docs in both trees
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **Listing.** `renderRequests` prints each case in the spec's order: none, waiting on `main`
      (with the number owed), and waiting on the owner.
- [ ] **Wording.** `answeredMessage` and `renderThread` word a request as the spec says.
- [ ] **Lint.** It reports a `request.` id in a file of items and in the workspace file, and passes
      `main-12`.
- [ ] **Doc twins.** `decision-protocol-doc.test.ts` and any skill twin test pass.
- [ ] **Build.** `npm run build` and `npm test` pass in `packages/codev`. `pnpm test` passes in
      `packages/sdk`.

#### Test Plan

- `attention-cli.test.ts`: `renderRequests`, the answer branch with a mocked Tower client, and
  "(done)".
- `decisions-lint.test.ts`: the reserved prefix.
- `decision-protocol-doc.test.ts`: still passes, extended if it checks sections by name.
- `packages/sdk`'s tower-client tests: `answerDecision`'s reader with the thread shape.

### Phase 5: Attention view: the form, the Requests group and the dashboard host

**Dependencies**: Phase 3, and #2268 as set out in the Executive Summary

#### Objective

The workspace's own Attention tab can send a request to its `main`, show its open requests as
threads, reply, and press Done. The shipped views stay usable by a host without the new actions,
and against a Tower that sends no requests.

#### Design decisions settled here

- **Held reply drafts live in the ruling store, not in a store of their own.**
  - `HeldDraft.key` is one number space, used as the React key, by `domId`, `onDiscard` and
    `send.onSend`. A second store would collide on all four and render a second "Held drafts"
    section.
  - So `useRulingState` gains an optional fifth argument, `{ requests, onRequests }`. It keeps reply
    drafts by request id, reconciled against `requests.open`. A draft whose request leaves becomes
    a `HeldDraft` of kind `'reply'`, reason `'request-ended'`, from the same key allocator.
  - `handlers.request` (`onEdit`, `onReply`, `onDone`) is present only when the host has `sendRequest`
    or `endRequest`.
  - One `HeldDrafts` renders everything held. A held reply is never sendable, because its request
    has ended.
  - Every existing caller, the embedding page's included, passes four arguments and is unchanged.
- **The form's draft is its own small hook** (`useRequestForm`). It is not per workspace: on the
  landing page one form serves several workspaces. Its words stay in the box on a refusal, so it
  never holds anything.
- **The predicate in the views** is a literal copy in `components/decisions/itemId.ts`
  (`isRequestId`), because the views import codev-types as types only. A test holds it to
  codev-types' `REQUEST_ID_PREFIX`, as `decisions-api.test.ts` holds `DECISIONS_API`.

#### Files to Create / Modify

- `packages/workspace-views/src/host.ts`:
  - The optional `sendRequest?(body)` and `endRequest?(id)`, and `DecisionRequestResult`. (Named
    `request?` when this plan was written; renamed in Phase 5, since the VS Code webview's host class
    already has a private `request` helper, which the view would have taken for the action.)
  - Type re-exports of `DecisionRequest`, `DecisionRequests` and the request bodies.
- `packages/workspace-views/src/components/decisions/rulingState.ts`:
  - The fifth argument and the reply drafts.
  - `HeldDraft.kind` gains `'reply'` and `HeldReason` gains `'request-ended'`.
  - `handlers.request`.
  - `newRequestId` exported for the form hook.
- `packages/workspace-views/src/components/decisions/useRequestForm.ts` (new; first planned as
  `requestForm.ts`, which differs from `RequestForm.tsx` only in case): `useRequestForm(send)`,
  holding the text, the last press `{ text, requestId, target }` and the refusal. The same press id
  is sent again while the text and target are unchanged, and a new one is made otherwise.
- `packages/workspace-views/src/components/decisions/RequestForm.tsx` (new):
  - The label "Ask <workspace>'s main architect", with an optional `selector` slot for the landing
    page's `<select>`.
  - The no-`main` line, `NoSecrets`, Send and the refusal.
  - The box uses `AskForm.tsx`'s `useFitHeight`, exported from there rather than copied.
- `packages/workspace-views/src/components/decisions/RequestCard.tsx` (new):
  - An `article` named by the first line of the owner's first words, with its id muted.
  - `Thread` with `request.qa`.
  - The reply box, in `AskForm`'s markup and fit, labelled "Ask main" with the placeholder "Your
    reply", and `NoSecrets`.
  - Done: a plain `button type="button"`, never the form's submit.
- `packages/workspace-views/src/components/decisions/HeldDrafts.tsx`: wording for a held reply and for
  `'request-ended'`.
- `packages/workspace-views/src/components/decisions/AskForm.tsx`: the no-recipient text for a
  `request.`-prefixed item, as the spec words it, and `useFitHeight` exported.
- `packages/workspace-views/src/components/decisions/itemId.ts`: `isRequestId`.
- `packages/workspace-views/src/components/decisions/kinds.ts`: `waitingCount(doc)`, the items plus
  the requests waiting on the owner.
- `packages/workspace-views/src/components/DecisionsView.tsx`:
  - The form and the Requests group sit directly under the header, before the kind groups, and
    only when `doc.requests` is present.
  - The group's count is the requests waiting on the owner. The header's count comes from
    `waitingCount`.
  - The empty line shows only when there are no items and no open requests.
  - After an action, the returned requests are applied through `applyRequests`.
- `packages/workspace-views/src/hooks/useDecisions.ts`: `applyRequests(requests)` patches the current
  document's `requests` and bumps the generation, so an older poll in flight is dropped. The next
  poll replaces it.
- `packages/workspace-views/src/index.ts`: exports `RequestForm`, `RequestCard`, `useRequestForm` and
  the types, for the landing page.
- `packages/workspace-views/src/styles.css`: the form, the group and the card, in `--codev-wv-*`
  tokens only (`styles-tokens.test.ts`).
- `apps/web/src/lib/api.ts`: `postDecisionRequest` and `postDecisionRequestDone`, with a response
  reader for `{ ok, id, requests }` beside `requestDecisions`.
- `apps/web/src/lib/decisionsHost.ts`: `sendRequest` and `endRequest` in `createDecisionsHost`.
- `docs/workspace-views.md`, for the embedding page:
  - the two optional host members, and `useRulingState`'s optional fifth argument;
  - the read-only behaviour without the new host members, and nothing shown without `requests`;
  - the three routes and the new refusal codes;
  - that `decisionsApi` stays 1.

#### Deliverables

- [ ] The host members, the store's extension, the form hook, the form, the card and the group
- [ ] The dashboard host
- [ ] The views' README
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **With the new host members.** The tab shows the form, the Requests group, reply and Done.
      Send clears the box on success and keeps the words with the reason on a refusal. A retry
      sends the same press id again, and a change of words makes a new one.
- [ ] **Without them.** With the existing `fakeHost`, the tab renders the Requests group read-only:
      no form, no reply box, no Done. A host written to the old interface still type-checks as a
      `DecisionsViewHost`.
- [ ] **Older Tower.** With the new members but a document with no `requests` field, the tab shows
      neither the form nor the Requests group.
- [ ] **No `main`.** With `requests.to === null`, the form is the one-line reason.
- [ ] **Held replies.** A reply draft on a request that leaves is held in the one "Held drafts"
      section, with the ended wording. Its Discard removes it.
- [ ] **Counts.** The header count includes waiting requests, and the group heading counts them.
- [ ] **Build.** `pnpm test` passes in `packages/workspace-views` and `apps/web`. `npm run build`
      and `npm test` pass in `packages/codev`, which bundles the views.
      `pnpm --filter codev-vscode check-types` passes, because the views' public types changed.

#### Test Plan

- `packages/workspace-views/src/__tests__/DecisionsView.requests.test.tsx` (new), with `fakeHost.ts`
  gaining optional `sendRequest` and `endRequest` fakes. It covers the form, the group, reply and Done,
  refusals, press-id reuse, held replies, read-only rendering, an older Tower's document, and the
  counts.
- `packages/workspace-views/src/__tests__/decisions-api.test.ts`: the old-shape host still assigns,
  and `isRequestId`'s prefix equals codev-types'.
- `useDecisions.test.ts`: `applyRequests` and the generation.
- `apps/web/__tests__/createDecisionsHost.test.ts`: the host has `sendRequest` and `endRequest`, aimed
  at the workspace's base.
- `apps/web/__tests__/postDecisionRequest.test.ts` (new), in the pattern of `fetchDecisions.test.ts`:
  the two posts, their response reader, refusals and transport errors.
- `apps/web/__tests__/DecisionsView.dashboard-host.test.tsx`: with the dashboard's own host, the
  tab shows the form.

### Phase 6: Landing page: the workspace selector, request rows and counts

**Dependencies**: Phase 5

#### Objective

On the machine's landing page the owner chooses a workspace and sends its `main` a request. The
page shows every running workspace's open requests as rows that open in place, and counts them.

#### Files to Create / Modify

- `apps/web/src/machine/decisionsList.ts`:
  - `MachineRequestRow`: the key, the workspace, the request, a title from the first line of its
    first words, `waitingOn`, its state line, and its age.
  - `MachineDecisionsList.requests`, built in `buildDecisionsList`, oldest first.
  - `decisionsMenu` lists a workspace with a listed request. Its count is waiting items plus requests
    waiting on the owner.
  - `narrowDecisionsList` narrows requests. `initialDecisionExpansion` counts request rows.
    `openDecisionCounts` adds waiting requests.
  - `rulingInputs` also returns the workspace's `requests`.
  - `requestTargets(report)`: the selector's choices, the workspaces whose `requests.to` is `main`,
    by name.
- `apps/web/src/machine/DecisionsPanel.tsx`:
  - **The form.** `RequestForm` at the top, with a `<select>` from `requestTargets`:
    - one workspace: preselected;
    - several: "Choose a workspace", with Send disabled until one is chosen;
    - none: the line "No running workspace has a main architect."
  - **The rows.** A Requests group above the kind groups. Each row is like `DecisionRowView` and
    expands to `RequestCard` through the same portal slots.
  - **The store.** `WorkspaceRulingScope` passes the workspace's requests to `useRulingState`'s fifth
    argument. Its held replies then sit in that workspace's held slot, and its `onHolds` counts them
    with no change, since it reads `store.ruling.held`.
  - **Counts.** The header count is rows plus requests waiting on the owner. The empty line shows
    only when nothing is listed and nothing is held.
  - **After an action.** The returned requests go into a **separate requests patch**, keyed by
    workspace path, that sets that workspace's `requests` and nothing else. It is not
    `patchedReport`, which would set `hasFile`, `filePath` and `reason` as if a file had been read.
    The panel then asks for a read at once (`onRuled`).
- `apps/web/src/machine/overview.ts` and `OverviewView.tsx`: the Overview's Attention block lists
  requests waiting on the owner after the items, and counts them. A line opens its row as an item's
  does.
- `apps/web/src/machine/reportShapes.ts`: the optional `requests` field accepted on a decisions
  workspace.
- The machine page's stylesheet, wherever `codev-machine-decision` is styled: the form row and the
  selector at phone width.

#### Deliverables

- [ ] The list model, the panel's form and rows, the requests patch, and the Overview block
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] **Selector.** It lists only running workspaces with `requests.to === 'main'`. With one, it is
      chosen. With several, Send is disabled until a choice is made. With none, the one line shows.
- [ ] **A sent request.** It appears as a row in its workspace's Requests group without waiting for
      the 2 s read. A row opens to its card, where reply and Done work.
- [ ] **No decisions file.** A workspace with `open: null` shows its requests. The requests patch
      leaves its `hasFile`, `filePath` and `reason` as read.
- [ ] **Menu.** It lists a workspace that has only a request, and narrows requests. A lone request
      opens.
- [ ] **Counts.** The panel's count, the tree chips and the Overview count requests only while they
      wait on the owner. The Overview lists them.
- [ ] **Held replies.** A held reply keeps "Nothing needs your attention." off the panel.
- [ ] **Build.** `pnpm test` passes in `apps/web`. `npm run build` and `npm test` pass in
      `packages/codev`.

#### Test Plan

- `apps/web/__tests__/machine/decisionsList.test.ts`: request rows, the menu, narrowing, expansion,
  counts, and `requestTargets`.
- `apps/web/__tests__/machine/DecisionsPanel.test.tsx`: the selector rules, sending, a row and its
  card, a no-file workspace with the patch, held replies and the empty line.
- `apps/web/__tests__/machine/overview.test.ts`: the block's lines and heading count.
- `apps/web/__tests__/machine/reportShapes.test.ts`: the optional field.
- `apps/web/__tests__/machine/fixtures.ts` gains request-bearing workspaces.

### Phase 7: Browser acceptance on a scratch Tower

**Dependencies**: Phases 1 to 6, and main merged with #2268

#### Objective

Run the spec's acceptance path for real, in a browser, against a scratch Tower whose `main` is a
stand-in that makes no model call. Screenshots are taken at phone width first, then desktop.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/spec-2269-requests.test.ts` (new).
- `packages/codev/playwright.config.ts`: `REQUESTS_SUITE`, which the default config ignores.
- `packages/codev/playwright.decisions.config.ts`: `REQUESTS_SUITE` in its `testMatch`. That config
  already refuses port 4100, demands `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`, and turns the
  Machine Manager off. The CI step that runs it needs no change.
- `codev/reviews/2269-attention-page-send-a-request-/` (new folder): the screenshots.

#### Deliverables

- [ ] The suite, in the decisions config
- [ ] Screenshots, phone width first, saved in the review folder
- [ ] The dashboard browser suite dispatched on the branch, and its run named

#### Acceptance Criteria

The suite passes locally on a scratch Tower and in the dispatched `dashboard-e2e.yml` run. Each
scenario runs at 390 px, then at 1440 px.

- [ ] **Landing page acceptance.** The workspace is a `mkdtemp` folder whose `main` is
      `agent-stand-in.mjs … claude`. Its prompt is one the render gate knows, so messages are
      delivered.
  - The owner chooses the workspace and sends a request. The thread shows the delivered state, and
    the stand-in's `input.jsonl` holds `REQUEST <id> #1`.
  - The test answers as `main`, through the answer route with `from: 'main'` as the decisions suite
    does, and the answer appears.
  - The owner replies. `#2` reaches the stand-in, and the test answers again.
  - The owner presses Done. The row leaves, and the thread route still returns the thread with
    `open: false`.
- [ ] **The workspace tab.** The same path, with no selector.
- [ ] **`main` offline, then back.**
  - `main`'s terminal is stopped, through the Tower API the decisions suite uses to stop and launch.
  - A request is sent, and the thread says it is not yet with `main`.
  - `main` is started again with the stand-in. The held message is delivered (`input.jsonl` holds
    it), and the thread shows the delivered state.
- [ ] **Done while `main` owes an answer.** The stand-in receives the `DONE` line.
- [ ] **No decisions file.** A workspace without one is offered by the selector, and shows its
      request on the landing page.
- [ ] **Layout.** No sideways scroll at 390 px.
- [ ] **Screenshots.** A sent request, an answered thread (folded, as #2268 folds it), a pending
      request, and the selector.

#### Test Plan

Run locally only when the 1-minute load is under 30, on a free port that is not 4100:

```
TOWER_TEST_PORT=<port> CODEV_AGENT_FARM_DIR=<scratch> SHELLPER_SOCKET_DIR=<scratch> \
  npx playwright test --config playwright.decisions.config.ts spec-2269
```

Afterwards, check that nothing runs from the worktree or the scratch folders. Then run
`gh workflow run dashboard-e2e.yml --ref builder/aspir-2269`, and name the run in the PR.

## Build, packaging and CI

- **The shipped views.** `packages/codev`'s build bundles `workspace-views` into the dashboard and
  into the shipped `workspace-views/` folder (`scripts/build-workspace-views.mjs`). The new
  components ship there with their `.d.ts`.
- **Dependencies.** No new dependency is added anywhere, and the lock file does not change.
- **VS Code.** `apps/vscode` also bundles `workspace-views`. It gains nothing to call, and renders
  the read-only group from the document. Its types are checked in Phase 5.
- **Build order.** `packages/types` and `packages/sdk` build before `packages/codev`, in CI's
  existing order. The new types and the runtime predicate are additive.
- **CI.** The default PR CI runs every unit suite named above. The browser suite runs in
  `dashboard-e2e.yml`, which is dispatched by hand before the gate.

## Atomicity and restart

- **New request.** It is recorded with its first message in one immediate transaction, which also
  draws the id and checks it is unused.
- **Reply.** It is recorded with its message, and checked against Done, in one immediate
  transaction.
- **Delivery.** A message is offered after the response. One not delivered stays held in the inbox,
  and the drainer offers it again, after a restart too.
- **Done.** The insert and `owed` (whether the latest question was unanswered) are decided in one
  immediate transaction. The notice is saved and offered after the response. A crash between the
  two leaves Done recorded with no notice, which is the best-effort promise the spec makes.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| #2268 changes `Thread`'s props or class names | Medium | Low | The card passes only `entries`. Phase 5's tests do not assert `Thread`'s own rendering until main has #2268, and they run again after the merge. |
| Migration number taken first | Medium | Low | Renumber in Phase 1's files and test. The PR names the number. |
| Held reply drafts and ruling drafts share one key space | High if left open | Medium | Settled: one store, one allocator, one `HeldDrafts` (Phase 5). |
| The requests patch on the landing page mistaken for the ruling patch | Medium | Medium | A separate patch that sets `requests` only, with a test on a no-file workspace (Phase 6). |
| A reply or Done aimed at an item id | Low | High | Both routes refuse a non-request id before recording, with a test (Phase 2). |
| The stand-in does not record a multi-line pasted message as one line | Medium | Low | Assert on the heading line, which arrives first. If needed, assert delivery from the thread's delivered state instead. |
| The change to `DecisionsAnswerResponse` breaks a caller | Low | Medium | Phase 4 greps the whole repository for `answerDecision` and `DecisionsAnswerResponse`. The only caller is `attention.ts`. |
| The selector inside the label at phone width | Medium | Low | The phone screenshot comes first, with a sideways-scroll check in the suite. |

## Documentation Updates

- **Phase 4:** the decision protocol, the architect role, the command reference and the `afx` skill,
  in `codev/` and `codev-skeleton/`.
- **Phase 5:** `docs/workspace-views.md`, which ships as the folder's README.
- **Review phase:**
  - `codev/resources/arch.md`: in Attention View, requests, the routes, the Done table and the counts
    rule; in the `attention_thread` paragraph, request rows.
  - The lessons.
  - The PR body. For the embedding page, it lists every new or changed prop, host member, store
    argument, export, route, response field and refusal code. It also says an install will run
    migration v32.
