# Plan: Attention page: send a request to a workspace's main architect, answered as a thread

**Specification**: [codev/specs/2269-attention-page-send-a-request-.md](../specs/2269-attention-page-send-a-request-.md)

## Executive Summary

The spec's Approach 1. A request is a thread in `attention_thread` under a Tower-made id
`request.<8 hex>`. The owner's words are its questions, recorded with their inbox message in one
transaction and delivered through the inbox and render gate. The architect answers with the
existing `afx attention answer`. Done is one row in a new insert-only table, `attention_request_done`
(migration v32). The owner's side has its own routes (`api/decisions/requests`, `…/requests/done`),
which answer the workspace's open requests rather than the decisions document, so a workspace
without a decisions file can take requests. The views read requests inside their existing reads
(the document's optional `requests`, and each machine workspace's), and draw them with `Thread`.

The work goes bottom up: storage, then Tower's routes and messages, then the command line and
architects' docs, then the shared views and the dashboard host, then the landing page, then the
browser acceptance run. Each phase builds and passes its tests on its own, and is one commit.

Issue #2268 (builder air-2268) changes `Thread.tsx` and merges first. This plan only *consumes*
`Thread`. Main is merged when #2268 lands, and at the latest before Phase 6, whose screenshots must
show the folded thread and the pending word.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "request_storage", "title": "Request storage: the Done table and request records"},
    {"id": "tower_routes", "title": "Tower: request routes, messages, overlay and counts"},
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
new request and a reply, Done, reading open requests, and the cleanup paths. Nothing is wired to a
route yet.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/db/schema.ts`: `ATTENTION_REQUEST_DONE_SCHEMA`
  (`CREATE TABLE IF NOT EXISTS attention_request_done (workspace_path TEXT NOT NULL, item_id TEXT NOT
  NULL, at INTEGER NOT NULL, PRIMARY KEY (workspace_path, item_id))`), embedded in `GLOBAL_SCHEMA`
  after `ATTENTION_THREAD_SCHEMA`.
- `packages/codev/src/agent-farm/db/migrations.ts`: migration v32 (`db.exec` of that schema and the
  marker, in one transaction, as v30 does). `GLOBAL_CURRENT_VERSION` 31 → 32. If main takes v32
  before this merges, renumber here and in the test. The migration-number test fails a duplicate.
- `packages/codev/src/agent-farm/db/types.ts`: `DbAttentionRequestDone`.
- `packages/codev/src/agent-farm/db/attention-thread.ts`:
  - `REQUEST_ID_PREFIX = 'request.'` and `isRequestId(id)`, the one predicate (spec: "an id that
    begins `request.`").
  - `recordRequest(db, { workspacePath, to, text, requestId }, saveMessage, { now, newId })`, an
    immediate transaction. It looks the press id up first: a row with the same words and number 1
    of a request is that press, so it returns `{ recorded: false, id }`. Other words return
    `different`. Otherwise it draws ids from `newId` (default: `request.` + 8 hex from
    `randomBytes(4)`) until no `attention_thread` or `attention_request_done` row of the workspace
    has it, inserts question 1, calls `saveMessage`, and returns `{ recorded: true, id, number: 1,
    messageId }`.
  - `recordRequestReply(...)`: the existing `recordQuestion` body with a done check inside the same
    transaction, after the press-id check (a repeat answers first, even after Done). Implemented by
    giving `recordQuestion` an optional `refuseIf` hook, so the numbering and message-saving code
    is not copied.
  - `recordRequestDone(db, workspacePath, id, now)` returns `'recorded' | 'already' |
    'request-unknown'`. It uses `INSERT … ON CONFLICT DO NOTHING`, and refuses an id with no
    thread row.
  - `isRequestDone(db, workspacePath, id)`.
  - `recordAnswer` gains a done check for a request id, inside a transaction:
    `'request-done'` joins its results.
  - `readRequests(db, workspacePath, { includeDone })`: the request ids (prefix match on `item_id`,
    which the existing `(workspace_path, item_id, …)` index serves), each with its rows in thread
    order and whether it is done, oldest first (by its first row's `at`).
- `packages/codev/src/agent-farm/servers/workspace-removal.ts`: `purgeWorkspaceRecords` also removes
  `attention_request_done` (a new count, `requestsEnded`), and its caller's report names it.
- `packages/codev/src/agent-farm/db/canonicalize-workspace-paths.ts`: the table joins the list. A
  mover uses `UPDATE OR IGNORE` and then deletes and reports what is left under the old spelling,
  because the primary key would make a plain `UPDATE` fail on a duplicate.

#### Deliverables

- [ ] The table, its migration v32, and `GLOBAL_SCHEMA`
- [ ] The functions above, with doc comments in the files' own style
- [ ] Removal and canonicalization of the new table
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] A fresh database has the table. An existing v31 database gains it at v32 and nothing else
      changes. The migration-number test passes.
- [ ] A repeated new-request press, sequential or concurrent, records one request and saves one
      message, and both presses get the same id. Other words under the same press id are refused.
- [ ] A forced id collision (`newId` returns a used id first, used by a thread row and in a
      second case by a Done row) draws again.
- [ ] A reply takes the next number, also while the latest question is unanswered. A reply on a done
      request is refused, and a repeated reply press after Done answers as the first did.
- [ ] Done is idempotent and refuses an unknown id. An answer to a done request is refused.
- [ ] Workspace removal deletes both tables' rows for that workspace only. Canonicalization moves
      Done rows and reports a duplicate.
- [ ] `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/attention-thread.test.ts`: new `describe` blocks for
  requests, on an in-memory database built from `GLOBAL_SCHEMA` (the file's existing harness).
- `packages/codev/src/agent-farm/__tests__/spec-2269-migration-v32.test.ts` (new): modelled on
  `spec-2209-migration.test.ts`.
- `packages/codev/src/agent-farm/__tests__/peer-storage-migration.test.ts`: the duplicate-number
  check covers v32 unchanged.
- The existing removal and canonicalization tests (`spec-1658-workspace-path-canonical.test.ts`,
  and the workspace removal test that counts `threadEntries`) gain the new table.

### Phase 2: Tower: request routes, messages, overlay and counts

**Dependencies**: Phase 1

#### Objective

Tower serves requests end to end over HTTP. It records and sends a new request or reply, records
Done (with the notice to `main` when it owes an answer), answers and shows a request, lays requests
over every read, and counts the waiting ones.

#### Files to Create / Modify

- `packages/types/src/api.ts`:
  - `DecisionRequest { id; qa: DecisionQaEntry[]; waitingOn: 'owner' | 'architect' }` and
    `DecisionRequests { to: string | null; workspaceName: string; open: DecisionRequest[] }`.
  - `DecisionsDocument.requests?: DecisionRequests`.
  - `DecisionsRequestBody { id?: string; text: string; requestId: string }` and
    `DecisionsRequestDoneBody { id: string }`.
  - `DecisionsRequestsResponse` (`{ ok: true; id?: string; requests: DecisionRequests }` or a
    refusal).
  - `DecisionsAnswerResponse` becomes `DecisionsReadResponse | { ok: true; thread: DecisionThread }`.
  - Refusal codes `request-unknown` and `request-done`.
- `packages/types/src/machine-reads.ts`: `MachineDecisionsWorkspace.requests?: DecisionRequests`.
  Plus the `packages/types/src/index.ts` exports.
- `packages/codev/src/agent-farm/servers/decisions/thread.ts`:
  - `requestMessage({ id, number, text })`, built as `questionMessage` is: `normalizeRemoteBody`,
    `> ` quoting, `shellWord`. The hint line goes on #1 only, and every message ends with the
    answer command.
  - `requestDoneNotice(id)`.
  - `recordedRequests(db, workspacePath, architects, workspaceName)` builds `DecisionRequests`.
    `qa` comes from `recordedEntries`. `waitingOn` is `'owner'` when the highest-numbered
    question has an answer.
  - `withThreads` lays `requests` over the document and covers them in `version`. An item whose id
    `isRequestId` gets `questionTo: null` and no recorded thread.
  - `ThreadReader` gains `workspaceName()`.
- `packages/codev/src/agent-farm/servers/decisions/routes.ts`:
  - `handleRequestsGet`.
  - `handleRequestsPost`: its own body reader, since `id` is optional. It checks words as `readAsk`
    does, and refuses `no-recipient` when `main` is not registered. It refuses a message over the
    limit, measured at the widest number as `ask` does. Recording is `recordRequest` or
    `recordRequestReply`. The response is sent first, then the message is offered.
  - `handleRequestsDone`: records, responds, and then, when the row is new and the request waited
    on the architect, saves and offers the notice to `main`. That part is best-effort and only
    logged.
  - `handleDecisionsAnswer` and `handleDecisionsThread` branch on `isRequestId` before the file
    is read.
  - `handleDecisionsAsk` refuses a request id.
  - `DECISIONS_REFUSAL_STATUS` gains the new codes, `DecisionsRouteKind` gains `'request' | 'done'`,
    and `WORKSPACE_STOPPED` gains wording for both.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: three entries in `DECISIONS_ROUTES` (so the
  workspace-stopped guard covers them), the three dispatches, and `workspaceName` in
  `decisionsThreadReader` (`getWorkspaceName`). `handleMachineDecisions` is unchanged in shape:
  `withMachineThreads` does the work.
- `packages/codev/src/agent-farm/servers/machine-decisions.ts`:
  - `withMachineThreads` sets `requests` on every workspace, including one with `open: null`.
  - `waitingRequestCount(db, workspacePath)` is shared by the two counts.
  - `towerWorkspaceAttention` adds it when `hasFile` is true.
  - `machineWorkspaceDecisions` adds it when `openDecisions` is a number. It takes the count as a
    parameter, so it stays pure.
- `packages/codev/src/agent-farm/servers/machine-status.ts`: passes the count in.

#### Deliverables

- [ ] Wire types
- [ ] Message and notice builders, the overlay, the routes and their wiring
- [ ] Counts on the overview and the machine report
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Every refusal in the spec's Contracts and Edges tables is answered with its code and status:
      empty, too long, over the send limit, `no-recipient`, `request-unknown`, `request-done`,
      `question-unknown`, `not-an-architect`, `invalid-request` (bad body, reused press id, a request
      id on `ask`), and `workspace-stopped` for the three new routes.
- [ ] A new request and a reply each save exactly one inbox message to `main`, with the spec's text,
      and offer it after responding. A repeated press saves none.
- [ ] Done on a request waiting for `main` saves one `DONE` notice. Done after `main`'s answer,
      and a repeated Done, save none. A failing notice port leaves the Done recorded and the response
      `ok`.
- [ ] Answer and thread on a request id work with no decisions file, and with a broken decisions
      config.
- [ ] The document and every machine workspace carry `requests`. `version` changes on a new request,
      an answer and a Done. A `request.`-prefixed item gets no recipient and no thread.
- [ ] `attention.waiting` and `openDecisions` follow the spec's rule.
- [ ] `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `packages/codev/src/agent-farm/__tests__/decisions-requests.test.ts` (new): the route handlers on
  a fake `http` pair and an in-memory database, with `ThreadPorts` fakes recording `saveMessage` and
  `deliverMessage` calls. This is the pattern of `decisions-ask.test.ts`, which already drives
  `handleDecisionsAsk` this way.
- `decisions-ask.test.ts`: `ask` refuses a request id.
- `decisions-routes.test.ts`: the answer and thread branches, and the refusal status table.
- `machine-decisions.test.ts`: `withMachineThreads` with requests (including `open: null`), the
  overview count with and without a file, and `openDecisions` null staying null.
- `tower-routes.test.ts`: the three routes are in `DECISIONS_ROUTES` and answer `workspace-stopped`
  for a stopped workspace.

### Phase 3: Command line, lint and the architects' docs

**Dependencies**: Phase 2

#### Objective

An architect can see the workspace's open requests, answer one and print one. The lint refuses the
reserved prefix. The docs that teach architects the questions teach requests too.

#### Files to Create / Modify

- `packages/sdk/src/tower-client.ts`: `getDecisionRequests(workspacePath)`. `answerDecision`'s
  verdict reader accepts `{ ok: true, thread }`: a new `asAnswerVerdict` that takes either shape.
- `packages/codev/src/agent-farm/commands/attention.ts`:
  - `attentionRequests()` and `renderRequests(requests)` (pure, tested).
  - `attentionAnswer` reads `thread.qa` for a request id and `document.items` otherwise. The
    success line for a request says the owner sees it in the request's thread.
  - `renderThread` prints "(done)" for a closed request.
- `packages/codev/src/agent-farm/cli.ts`: `attention requests`, and help text for `answer` and `show`
  that names request ids.
- `packages/codev/src/agent-farm/servers/decisions/lint.ts`: in `lintItem`, a heading id that
  `isRequestId` is a finding: "the id begins request., which Tower keeps for requests; write it as
  <name>-<n>". The predicate is imported from `db/attention-thread.ts`, or moved to a small shared
  module if that import crosses a layer the lint does not otherwise touch.
- Docs, in both trees where both exist:
  - `codev/resources/decision-protocol.md` and `codev-skeleton/resources/decision-protocol.md`: a
    section on requests (what arrives, how to answer, asking back inside the answer, the `DONE`
    notice, `afx attention requests`).
  - `codev/roles/architect.md` and `codev-skeleton/roles/architect.md`: one line beside the
    existing questions line.
  - `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
    the new command.
  - The `afx` skill: `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
    `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`.

#### Deliverables

- [ ] `afx attention requests`, and `answer`/`show` on request ids
- [ ] The lint rule
- [ ] The docs in both trees
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] `renderRequests` prints none, waiting on `main` (with the number owed), and waiting on the owner,
      in the spec's order.
- [ ] `answeredMessage` and `renderThread` word a request as the spec says.
- [ ] The lint reports a `request.` id in a file of items and in the workspace file, and passes
      `main-12`.
- [ ] The doc tests that hold the twins together pass (`decision-protocol-doc.test.ts`, and the
      skill twin test if there is one).
- [ ] `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `attention-cli.test.ts`: `renderRequests`, the answer branch with a mocked Tower client, and
  "(done)".
- `decisions-lint.test.ts`: the reserved prefix.
- `decision-protocol-doc.test.ts`: still passes, extended if it checks sections by name.
- The SDK's tower-client tests (`packages/sdk`), if `answerDecision`'s reader is tested there: the
  thread shape.

### Phase 4: Attention view: the form, the Requests group and the dashboard host

**Dependencies**: Phase 2

#### Objective

The workspace's own Attention tab can send a request to its `main`, show its open requests as
threads, reply and press Done. The shipped views stay usable by a host without the new actions.

#### Files to Create / Modify

- `packages/workspace-views/src/host.ts`:
  - Optional `request?(body)` and `endRequest?(id)`, and `DecisionRequestResult`.
  - Type re-exports of `DecisionRequest`, `DecisionRequests` and the request bodies.
- `packages/workspace-views/src/components/decisions/requestState.ts` (new),
  `useRequestState(requests, gone, host, onRequests)`. It keeps:
  - the form's draft: text, its last press `{ text, requestId, target }`, and a refusal;
  - reply drafts by request id, in the shape of `QuestionDraft`;
  - in-flight sets;
  - held reply drafts, reconciled against `requests.open` as `reconcile` does for questions.
    `HeldReason` gains `'request-ended'`.

  The press-id rule: the same id is resent while the text and target are unchanged, and a new one
  is made otherwise (`newRequestId`, shared with `rulingState.ts`).
- `packages/workspace-views/src/components/decisions/RequestForm.tsx` (new): label "Ask
  <workspace>'s main architect". An optional `selector` slot holds the landing page's `<select>`.
  It has the no-`main` line, the `NoSecrets` line, Send, and the refusal. The box uses the
  `useFitHeight` of `AskForm.tsx`, exported from there rather than copied.
- `packages/workspace-views/src/components/decisions/RequestCard.tsx` (new): an `article` named by
  the first line of the owner's first words, with its id muted, `Thread` with `request.qa`, the reply
  box (`AskForm`'s markup and fit, labelled "Ask main", placeholder "Your reply"), `NoSecrets`, and
  Done (a plain `button type="button"`, never the form's submit).
- `packages/workspace-views/src/components/decisions/HeldDrafts.tsx`: the `'request-ended'` wording.
- `packages/workspace-views/src/components/decisions/AskForm.tsx`: the no-recipient text for a
  `request.`-prefixed item (the spec's line), and `useFitHeight` exported.
- `packages/workspace-views/src/components/decisions/kinds.ts`: `waitingCount(doc)` (items plus
  requests waiting on the owner), used by the header.
- `packages/workspace-views/src/components/DecisionsView.tsx`:
  - The form and the Requests group directly under the header, before the kind groups. The group
    count is the requests waiting on the owner.
  - The header count from `waitingCount`.
  - The empty line only when there are no items and no open requests.
  - Held reply drafts at the top.
  - After an action, the returned requests are applied through a new `applyRequests` in
    `useDecisions` (it patches the current document's `requests`, bumps the generation so an older
    poll is dropped, and the next poll replaces it).
- `packages/workspace-views/src/hooks/useDecisions.ts`: `applyRequests`.
- `packages/workspace-views/src/index.ts`: exports `RequestForm`, `RequestCard`, `useRequestState`
  and the types, for the landing page.
- `packages/workspace-views/src/styles.css`: the form, the group and the card, in `--codev-wv-*`
  tokens only (`styles-tokens.test.ts`).
- `apps/web/src/lib/api.ts`: `postDecisionRequest` and `postDecisionRequestDone`, with a response
  reader for `{ ok, id, requests }` beside `requestDecisions`.
- `apps/web/src/lib/decisionsHost.ts`: `request` and `endRequest` in `createDecisionsHost`.
- `docs/workspace-views.md`: the two optional host members, the read-only behaviour without them,
  the three routes and the new refusal codes, and that `decisionsApi` stays 1.

#### Deliverables

- [ ] The host members, store, form, card and group
- [ ] The dashboard host
- [ ] The views' README
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] With a host that has `request` and `endRequest`, the tab shows the form, the Requests group,
      reply and Done. Send clears the box on success and keeps the words with the reason on a
      refusal. A retry resends the same press id, and a change of words makes a new one.
- [ ] With a host without them (the existing `fakeHost`), the tab renders the Requests group
      read-only: no form, no reply box, no Done. A host object written to the old interface still
      type-checks as a `DecisionsViewHost`.
- [ ] With `requests.to === null`, the form is the one-line reason.
- [ ] A reply draft on a request that leaves is held with the ended wording.
- [ ] The header count includes waiting requests, and the group heading counts them.
- [ ] `pnpm test` passes in `packages/workspace-views` and `apps/web`. `npm run build` and
      `npm test` pass in `packages/codev` (which bundles the views).

#### Test Plan

- `packages/workspace-views/src/__tests__/DecisionsView.requests.test.tsx` (new), with
  `fakeHost.ts` extended by optional `request` and `endRequest` fakes: the form, the group, reply,
  Done, refusals, press-id reuse, held drafts, read-only rendering, counts.
- `decisions-api.test.ts`: the host's type surface (an old-shape host still assigns).
- `useDecisions.test.ts`: `applyRequests` and the generation.
- `apps/web/__tests__/createDecisionsHost.test.ts` (the host has `request` and `endRequest`, aimed at
  the workspace's base) and `apps/web/__tests__/fetchDecisions.test.ts`'s pattern for the two posts
  and their response reader, refusals and transport errors (in a new
  `apps/web/__tests__/postDecisionRequest.test.ts`).
- `apps/web/__tests__/DecisionsView.dashboard-host.test.tsx`: the tab with the dashboard's own host
  shows the form.

### Phase 5: Landing page: the workspace selector, request rows and counts

**Dependencies**: Phase 4

#### Objective

On the machine's landing page the owner chooses a workspace and sends its `main` a request, sees
every running workspace's open requests as rows that open in place, and sees them counted.

#### Files to Create / Modify

- `apps/web/src/machine/decisionsList.ts`:
  - `MachineRequestRow` (key, workspace, request, title from the first line of its first words,
    `waitingOn`, its state line, age).
  - `MachineDecisionsList.requests`, built in `buildDecisionsList`, oldest first.
  - `decisionsMenu` counts a workspace with a listed request, with waiting = items + requests
    waiting on the owner.
  - `narrowDecisionsList` narrows requests.
  - `initialDecisionExpansion` counts request rows.
  - `openDecisionCounts` adds waiting requests.
  - `requestTargets(report)` gives the selector's choices: workspaces whose `requests.to` is
    `main`, by name.
- `apps/web/src/machine/DecisionsPanel.tsx`:
  - `RequestForm` at the top with a `<select>` from `requestTargets`: preselected when there is
    one, otherwise "Choose a workspace" with Send disabled, and the "No running workspace has a
    main architect." line when there are none.
  - A Requests group above the kind groups, each row like `DecisionRowView`, expanding to
    `RequestCard` through the same portal slots.
  - One `useRequestState` per workspace inside `WorkspaceRulingScope`, so its held replies sit with
    that workspace's held drafts.
  - The header count is rows plus requests waiting on the owner.
  - The empty line only when nothing is listed and nothing is held.
  - After an action, the returned requests patch that workspace (as `patchedReport` does for a
    ruling's document) and the panel asks for a read at once (`onRuled`).
- `apps/web/src/machine/overview.ts` and `OverviewView.tsx`: the Overview's Attention block lists
  requests waiting on the owner after the items, and counts them. A line opens its row as an item's
  does.
- `apps/web/src/machine/reportShapes.ts`: the optional `requests` field accepted on a decisions
  workspace (the report's shape check).
- `apps/web/src/styles` (the machine page's stylesheet, wherever `codev-machine-decision` is
  styled): the form row and selector at phone width.

#### Deliverables

- [ ] The list model, the panel's form and rows, the Overview block
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] The selector lists only running workspaces with `requests.to === 'main'`. With one it is
      chosen. With several, Send is disabled until a choice. With none, the one line shows.
- [ ] A sent request appears as a row in its workspace's Requests group without waiting for the
      2 s read. A row opens to its card, where reply and Done work.
- [ ] The menu lists a workspace that has only a request, and narrows requests. A lone request opens.
- [ ] The panel's count, the tree chips and the Overview count requests only while they wait on
      the owner. The Overview lists them.
- [ ] A workspace with no decisions file (`open: null`) shows its requests.
- [ ] The page does not scroll sideways at 390 px (`machineContrast`/layout checks where they
      exist).
- [ ] `pnpm test` passes in `apps/web`. `npm run build` and `npm test` pass in `packages/codev`.

#### Test Plan

- `apps/web/__tests__/machine/decisionsList.test.ts`: request rows, menu, narrowing, expansion,
  counts, `requestTargets`.
- `apps/web/__tests__/machine/DecisionsPanel.test.tsx`: the selector rules, sending, the row and its
  card, a no-file workspace, held replies.
- `apps/web/__tests__/machine/overview.test.ts`: the block's lines and heading count.
- `apps/web/__tests__/machine/reportShapes.test.ts`: the optional field.
- The fixtures in `apps/web/__tests__/machine/fixtures.ts` gain request-bearing workspaces.

### Phase 6: Browser acceptance on a scratch Tower

**Dependencies**: Phases 1–5, and main merged with Issue #2268

#### Objective

The spec's acceptance path, run for real in a browser against a scratch Tower whose `main` is a
stand-in that makes no model call. Screenshots are taken at phone width first, then desktop.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/e2e/spec-2269-requests.test.ts` (new).
- `packages/codev/playwright.config.ts`: `REQUESTS_SUITE`, ignored by the default config.
- `packages/codev/playwright.decisions.config.ts`: `REQUESTS_SUITE` in its `testMatch`. That config
  already refuses port 4100 and demands `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`, and
  turns the Machine Manager off.
- `.github/workflows/dashboard-e2e.yml`: the decisions step's comment names the new suite (it runs
  through the same config).
- `codev/reviews/2269-attention-page-send-a-request-/` (new folder): the screenshots.

#### Deliverables

- [ ] The suite, in the decisions config
- [ ] Screenshots, phone width first, saved in the review folder
- [ ] The dashboard browser suite dispatched on the branch and its run named

#### Acceptance Criteria

The suite passes locally on a scratch Tower and in the dispatched `dashboard-e2e.yml` run. Each
scenario runs at 390 px and then 1440 px:

- [ ] **Landing page acceptance.** In a `mkdtemp` workspace whose `main` is
      `agent-stand-in.mjs … claude`, it does the following:
  - The owner chooses the workspace and sends a request.
  - The thread shows the delivered state, and the stand-in's `input.jsonl` holds `REQUEST <id> #1`.
  - The test answers as `main` (the answer route with `from: 'main'`, as the decisions suite
    does), and the answer appears.
  - The owner replies, `#2` reaches the stand-in, and the test answers again.
  - The owner presses Done. The row leaves, and the thread route still returns the thread with
    `open: false`.
- [ ] **The workspace tab:** the same path, with no selector.
- [ ] **`main` offline:** with the architect stub that draws no prompt (`architect-stub.mjs`), the
      thread says the request is not yet with `main`.
- [ ] **Done while `main` owes an answer:** the stand-in receives the `DONE` line.
- [ ] **No decisions file:** a workspace without one is offered by the selector and shows its
      request on the landing page.
- [ ] No sideways scroll at 390 px.
- [ ] Screenshots: a sent request, an answered thread (folded per #2268), a pending request, the
      selector.

#### Test Plan

Run locally only when the 1-minute load is under 30:

```
TOWER_TEST_PORT=<free port, not 4100> CODEV_AGENT_FARM_DIR=<scratch> SHELLPER_SOCKET_DIR=<scratch> \
  npx playwright test --config playwright.decisions.config.ts spec-2269
```

Afterwards, check nothing runs from the worktree or the scratch folders. Then
`gh workflow run dashboard-e2e.yml --ref builder/aspir-2269`, and name the run in the PR.

## Build, packaging and CI

- `packages/codev`'s build bundles `workspace-views` into the dashboard and the shipped
  `workspace-views/` folder (`scripts/build-workspace-views.mjs`). The new components ship there
  with their `.d.ts`, and no new dependency is added anywhere. No lock file change.
- `apps/vscode` bundles `workspace-views` too. It gains nothing to call, and the read-only group
  renders from the document. Its types are checked in Phase 4 (`pnpm --filter codev-vscode check-types`)
  because the views' public types change.
- `packages/types` and `packages/sdk` are built before `packages/codev` in CI's existing order.
  The new types are additive.
- The default PR CI runs every unit suite named above. The browser suite runs in
  `dashboard-e2e.yml`, which is dispatched by hand before the gate.

## Atomicity and restart

- A request and its first message are recorded in one immediate transaction, and so are a reply
  and its message. The message is offered after the response. One not delivered stays held in the
  inbox, and the drainer offers it again after a restart.
- Done is one `INSERT`. The notice is saved and offered after the response, and a crash between
  the two leaves Done recorded with no notice. That is the best-effort promise the spec makes.
- The id draw and its uniqueness check are in the same transaction as the insert.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| #2268 changes `Thread`'s props or class names, breaking the card or the suite | Medium | Low | The card only passes `entries`. Merge main when #2268 lands and before Phase 6, and re-run the views tests. |
| Migration number taken first | Medium | Low | Renumber in Phase 1's files and test. The PR names the number. |
| The landing panel's portal and store design gets tangled with a second store per workspace | Medium | Medium | The request store sits inside the existing `WorkspaceRulingScope`, so the per-workspace lifetime and held-draft placement already exist. |
| The stand-in does not record a multi-line pasted message as one line | Medium | Low | Assert on the heading line, which arrives first. If needed, assert delivery from the thread's delivered state instead. |
| A change to `DecisionsAnswerResponse` breaks a caller | Low | Medium | Repo-wide grep for `answerDecision` and `DecisionsAnswerResponse` in Phase 3. The only caller is `attention.ts`. |
| CSS at phone width (the selector inside the label) | Medium | Low | The phone screenshot comes first, with a sideways-scroll check in the suite. |

## Documentation Updates

- Phase 3: the decision protocol, the architect role, the command reference and the `afx` skill, in
  `codev/` and `codev-skeleton/`.
- Phase 4: `docs/workspace-views.md` (shipped as the folder's README).
- Review phase: `codev/resources/arch.md` (Attention View: requests, the routes, the Done table, the
  counts rule; the `attention_thread` paragraph: request rows), and the lessons. The PR body lists,
  for the embedding page, every changed prop, host member, export, route, response field and refusal
  code. It also says an install will run migration v32.
