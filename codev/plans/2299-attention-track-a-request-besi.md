# Plan: Attention: Track a request, the Tracking list, and a Machine Manager that follows it

**Specification**: [codev/specs/2299-attention-track-a-request-besi.md](../specs/2299-attention-track-a-request-besi.md)

## Executive Summary

The spec's Approach 1: one insert-only row per press of Track, saying how many of the request's answers
it covers. "Set aside" is worked out from those rows wherever requests are read, and travels as a
second, optional list (`requests.tracked`) beside `open`.

Six phases, each one commit (or a few) in the one PR: storage; Tower's route, reads and messages;
command line, role and docs; the shared Attention view and the dashboard's host; the landing page; the
browser suite with screenshots. Every phase uses only what an earlier one delivered.

Facts this rests on, read in the code on this branch:

- `readRequests` (`db/attention-thread.ts`) is the one read of open requests. `recordedRequests`
  (`servers/decisions/thread.ts`) turns it into the wire shape for every route and for the machine read,
  and `waitingRequestCount` counts from it for `attention.waiting` and `openDecisions`.
- `withThreads` hashes the whole `requests` object into the document's `version`, so a field inside it is
  covered with no further change.
- `formatMessageForTarget` (`servers/tower-routes.ts`) returns from its machine-scope branch before the
  Attention tab's, so a line to `manager` would take the builder's frame today.
- `escalateHeldToSenders` (`servers/mailbox-wiring.ts`) tells each sender of held machine-scope mail, and
  `senderNoticeRecipient` falls back to the sender's workspace architect. When nobody is told it returns
  false and is asked again at each drainer tick, so what it skips must be skipped without a log line.
- `enqueue` tells the owner-time observer, so a message saved inside a transaction is saved last
  (`db/mailbox.ts`, the note on `setLocalEnqueueObserver`).
- `TowerClient.getAddressBook` gives every workspace's path, address name and whether it runs. The SDK
  has no method for `GET /api/machine/decisions`.
- The browser suite `spec-2269-requests.test.ts` runs through `playwright.decisions.config.ts`, which
  refuses port 4100 and demands its own state and socket folders. `dashboard-e2e.yml` runs that config.

Paths below are from the repository root; `AF` stands for `packages/codev/src/agent-farm`.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "track_storage", "title": "Storage: the tracked table and what is set aside"},
    {"id": "tower_route_messages", "title": "Tower: the Track route, the tracked list on every read, and the Machine Manager's lines"},
    {"id": "cli_role_docs", "title": "Command line, the Machine Manager's role, and the docs"},
    {"id": "workspace_views", "title": "Attention view: Track, the Tracking group and the dashboard host"},
    {"id": "landing_page", "title": "Landing page: the Tracking group across workspaces"},
    {"id": "browser_acceptance", "title": "Browser acceptance on a scratch Tower, with screenshots"}
  ]
}
```

## Phase Breakdown

### Phase 1: Storage: the tracked table and what is set aside

**Dependencies**: None

#### Objective

Record a press of Track, and answer for any request whether it is set aside and when it was tracked.

#### Files to Create / Modify

- `AF/db/schema.ts`: `ATTENTION_REQUEST_TRACKED_SCHEMA` (the spec's table), embedded in `GLOBAL_SCHEMA`
  as its neighbours are.
- `AF/db/migrations.ts`: migration v33, one transaction, the v32 pattern. If main has taken 33 when it is
  merged in, this takes the next free number.
- `AF/db/types.ts`: `DbAttentionRequestTracked`.
- `AF/db/attention-thread.ts`:
  - `recordRequestTracked(db, { workspacePath, id, answers? }, saveMessage, now)`, one immediate
    transaction: status first (`request-unknown`, `request-done`); then the recorded answers are
    counted; `answers` absent means all of them, more than them is `answers-unknown`; a row that covers
    as many or more is `already`; otherwise the row is inserted and `saveMessage(firstWords)` called last,
    with the owner's first words, read with the thread, for the line's title.
  - `recordRequestDone` gains an optional callback, called last, with the first words too, and only when
    Done is newly recorded on a request that has a Track row. A throw rolls back Done, as the spec asks of a tracked request.
  - `StoredRequest` gains `trackedAt` (the latest row's time, or null) and `setAside`. `readRequests`
    fills them with one grouped query over the workspace's rows, leaving out ended requests unless
    `includeDone`, and not run when there are no requests.
  - `waitingRequestCount` leaves out requests set aside.
- `AF/db/canonicalize-workspace-paths.ts`: the table in its list, and its rows moved as
  `moveRequestsDone` moves its own (update or ignore, drop what both spellings hold, report).
- `AF/servers/workspace-removal.ts`, `AF/lib/workspace-removal-contract.ts`,
  `AF/commands/workspace-remove.ts`: delete the workspace's rows. They are part of `requestsEnded`'s
  kind of record, so the printed report names them in an optional count of its own.
- Tests: new `AF/__tests__/spec-2299-migration-v33.test.ts`; `attention-thread.test.ts`,
  `spec-1658-workspace-path-canonical.test.ts`, `spec-2041-purge-route.test.ts` extended; the tests that
  name the newest migration moved on by one (`issue-2126-migration-v25`, `spec-2209-migration`,
  `spec-2225-migration-v31`, `spec-2269-migration-v32`, `spec-2136-migration-v28`,
  `peer-storage-migration`, `send-architect-identity`, and any other a full run finds).

#### Deliverables

- [ ] Table, migration, storage functions, counts, canonicalization, removal
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] A request is set aside exactly while its answers are no more than its latest Track covered.
- [ ] A repeated or stale press records nothing and calls no save.
- [ ] A save that throws leaves no Track row, and no Done on a tracked request.
- [ ] Waiting counts leave out requests set aside.
- [ ] An existing v32 database gains the table and nothing else changes; a fresh one equals it.

#### Test Plan

`attention-thread.test.ts`, on in-memory databases: every row of the spec's rule and edges (answer before
and after the press; owner's reply; superseding answer; same answer again; Track again; Done first and
Track first; both refusals; `answers` absent, 0, equal, too many, fewer than a recorded row). Two
connections to one temporary file for the concurrent press. Migration tests run on temporary files under
the OS temp directory, never `~/.agent-farm`.

### Phase 2: Tower: the Track route, the tracked list on every read, and the Machine Manager's lines

**Dependencies**: Phase 1

#### Objective

A press of Track works over HTTP, every reader sees `tracked`, and the Machine Manager is told through
the inbox and the gate.

#### Files to Create / Modify

- `packages/types/src/api.ts`, `packages/types/src/index.ts`: `DecisionRequest.trackedAt`,
  `DecisionRequests.tracked`, `DecisionsRequestTrackBody`. `packages/types/src/machine-reads.ts`: its
  comment on `requests`.
- `AF/servers/decisions/thread.ts`:
  - `recordedRequests` splits stored requests into `open` and `tracked`, with `trackedAt` on either.
  - `ThreadPorts` gains `manager: { workspace(): { name: string | null; path: string }; save(message,
    messageId): void; deliver(messageId): Promise<void> }`.
  - `trackNotice` and `trackedDoneNotice`, the spec's two lines, and the title rule (first line of the
    first words, control characters removed, 120 characters by code point, "…" when cut). The command's
    words go through `shellWord`.
- `AF/servers/decisions/routes.ts`: `handleRequestsTrack`, which refuses as `invalid-request` an `id` that
  is no request's, an `answers` that is not a whole number from 0 (negative, fractional, a string, null,
  not safe as an integer), and one over the recorded count; `handleRequestsDone` saves the Machine
  Manager's line in Done's transaction for a tracked request and offers it after the response, apart from
  `main`'s own best-effort line; `'track'` in `DecisionsRouteKind` with its stopped wording. When the
  line cannot be saved, Track and Done both throw before answering, and the dispatcher answers its
  ordinary 500, as a request whose message cannot be saved does today. Nothing is recorded, and the card
  shows the failure.
- `AF/servers/tower-routes.ts`: the route in `DECISIONS_ROUTES` and the dispatch; `saveTabMessage` and
  `deliverTabMessage` take a machine-scope recipient (its log line names a workspace's folder today, and
  has none to name there: `scopeLabel`); the Attention tab's frame in
  `formatMessageForTarget`'s machine-scope branch; `decisionsThreadPorts` wires `manager`, with
  `printableAddressName` for the workspace's name.
- `AF/servers/mailbox-wiring.ts`: `escalateHeldToSenders` skips the Attention tab's rows, without a log
  line. (Saving the row with no sending workspace would also skip it, but that path logs a line at every
  drainer tick while the row is held, and the row would not say which workspace it came from.)
- Tests: `AF/__tests__/decisions-requests.test.ts`, `tower-routes.test.ts`, `message-format.test.ts`,
  `spec-2041-mailbox-machine-scope.test.ts` (delivery states and the held notice),
  `machine-decisions.test.ts`, and the fakes of `ThreadPorts` those files hold.

#### Deliverables

- [ ] Route, reads, two lines, frame, notice rule
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] `POST …/requests/track` answers as the spec's contract says, for success and each refusal, every
      malformed `answers` above and the workspace-stopped wording included.
- [ ] One mark and one line, saved together; a failure saving the line answers an error and leaves no
      mark; likewise Done on a tracked request, which stays open.
- [ ] The line is delivered at an empty prompt, held otherwise, in every state the spec lists.
- [ ] `open` and `tracked` in `GET decisions`, `GET decisions/requests`, both POST answers and
      `GET /api/machine/decisions`; the version changes on Track and on the return.
- [ ] No architect is told of the page's held lines, and an agent whose own mail is held still is.

#### Test Plan

Route tests with a scratch database and fake ports, as `decisions-requests.test.ts` does today. Frame and
wiring through `tower-routes.test.ts`'s Tower fixture, which has its own state folder. Delivery states
through the mailbox tests' fake sessions. The overview and machine counts with a tracked request that
waits on the owner.

**Atomicity:** the mark and its line are one `IMMEDIATE` transaction on `global.db`. After a restart
between commit and delivery the row is held and the drainer offers it. The response is sent before
delivery.

### Phase 3: Command line, the Machine Manager's role, and the docs

**Dependencies**: Phase 2

#### Objective

The Machine Manager can recover its list and read any thread, knows what tracking asks of it, and
architects and terminals have the same view.

#### Files to Create / Modify

- `packages/sdk/src/tower-client.ts`: `trackDecisionRequest`, `getMachineDecisions` (answers as
  `getMachineStatus` does: `unknownRoute` for an older Tower, `unanswered` for none); tests beside its
  others.
- `AF/commands/attention.ts`, `AF/cli.ts`: `track <id>`, `tracked`, `--workspace` on `show`, the
  "Tracking" part of `requests`. `--workspace` is a full path, or a name matched, lower-cased, to the
  address book's `addressName`. `tracked` joins the machine read to the address book by path, prints the
  address name or the path, prints threads with `renderThread`, and says when a workspace's requests
  could not be read.
- `codev-skeleton/roles/machine-manager.md`: the section **Requests the owner tracks** after "Workspace
  work goes to its architect", and two lines under Commands. Skeleton only: there is no copy in `codev/`.
  How to tell the owner comes last in it, so that #2296's paragraph on its notify command can follow or
  replace it; whichever of the two merges second fits its words to the first.
- `codev/resources/decision-protocol.md` and `codev-skeleton/resources/decision-protocol.md`, section 3f.
- `codev/resources/commands/agent-farm.md` and its skeleton copy.
- The four `afx` skill copies, and `packages/codev/src/lib/shipped-skill-hashes.ts`, regenerated with
  `pnpm --filter @cluesmith/codev generate-skill-hashes`, never edited by hand.
- `codev/roles/architect.md` and `codev-skeleton/roles/architect.md`, the bullet on answering a request:
  one sentence, that a tracked request takes answers as before and a new one brings it back.
- `codev/resources/arch.md`: the Attention view, the table, the frame, the role.
- Tests: `AF/__tests__/attention-cli.test.ts`, `decision-protocol-doc.test.ts`, new
  `AF/__tests__/spec-2299-machine-manager-role.test.ts`.

#### Deliverables

- [ ] SDK methods, commands, role section, docs in both trees
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] The command printed in a `TRACK` line runs as printed, from a directory in no workspace.
- [ ] `afx attention tracked` shows two workspaces' tracked requests with threads, set aside and returned.
- [ ] The role section carries its meaning and reason, no "never" and no digits, and is in the role Tower
      writes for a launch.
- [ ] The doc test holds section 3f to what Tower sends.

#### Test Plan

CLI tests with the fake Tower client `attention-cli.test.ts` uses. One test takes the command out of a
real `trackNotice`, splits it as a shell does, and runs it through the CLI's parser against the fake. The
role test reads the file through one function that normalises line endings, and runs its checks over a
CRLF copy too. The role text is written with the skill's and PR #2284's manner: guidance with reasons.

### Phase 4: Attention view: Track, the Tracking group and the dashboard host

**Dependencies**: Phase 2

#### Objective

On a workspace's Attention tab the owner can track a request, find it in the Tracking group, and see it
come back.

#### Files to Create / Modify

- `packages/workspace-views/src/host.ts`, `src/index.ts`: `trackRequest?`, the type exports.
- `packages/workspace-views/src/components/decisions/requests.ts`: `answersHeld(request)`, the number of
  `answer` entries in `qa`, superseded and folded included; nothing else counts them.
- `.../decisions/rulingState.ts`: `tracking`, `RequestHandlers.onTrack?`, one refusal slot for Done and
  Track, and `replyTarget` finding a request in either list, so a draft stays when it moves.
- `.../decisions/RequestCard.tsx`: Track before Done in the same row, with the same class; "Tracked" in
  the id line; a prop that says the card is in the Tracking group.
- `.../components/DecisionsView.tsx`: the Tracking group, a `<details>` above the Closed list. Track is
  offered only with `host.trackRequest` and a `requests.tracked`.
- `packages/workspace-views/src/styles.css`: the gap between the two buttons, and the group.
- `apps/web/src/lib/api.ts`, `apps/web/src/lib/decisionsHost.ts`: the call and the host member;
  `isDecisionRequests` accepts an absent `tracked` and refuses one that is not a list.
- `packages/codev/scripts/verify-workspace-views.mjs`: the consumer it type-checks keeps its old host as
  it is, and gains a second one with `trackRequest` and `DecisionsRequestTrackBody`.
- `docs/workspace-views.md`: the member, the route, the fields, the group, the mixed versions.
- Tests: `packages/workspace-views/src/__tests__/DecisionsView.requests.test.tsx`, `decisions-api.test.ts`,
  `fakeHost.ts`; `apps/web/__tests__/postDecisionRequest.test.ts`, `createDecisionsHost.test.ts`.

#### Deliverables

- [ ] Track, the group, the mark, the host member, the README
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Track sends the count of answer entries held, on a folded thread with superseded answers.
- [ ] Buttons and Send are disabled while a press is in flight; a refusal shows on the card.
- [ ] A host without `trackRequest`, and a document without `tracked`, render as today.
- [ ] A typed reply survives the request's move in both directions.

#### Test Plan

Component tests with the fake host. The packed check (`verify-workspace-views.mjs`, which CI's
`test.yml` runs, not the build) proves an old host still compiles and the new types are real; it is run
here once by hand too, if it needs no download. The VS Code webview gets the group through the shared view; its host is unchanged, and
a test with a host that has no request members shows the group read-only.

### Phase 5: Landing page: the Tracking group across workspaces

**Dependencies**: Phase 4

#### Objective

The landing page's Attention panel offers the same, over every running workspace.

#### Files to Create / Modify

- `apps/web/src/machine/decisionsList.ts`: a separate `tracked` list beside `requests`, not a flag inside
  it, so `waitingRequestCount`, `openDecisionCounts`, `decisionsWaiting` and `initialDecisionExpansion`
  leave it out with no change. What changes: `buildDecisionsList` fills it, `decisionsMenu` lists a
  workspace that has only tracked rows with a count of 0, `narrowDecisionsList` narrows it, and
  `rulingInputs` gives its requests to the cards.
- `apps/web/src/machine/DecisionsPanel.tsx`: the group, last in the panel, its rows open when the group is
  opened and foldable; `trackRequest` patched into the report as Done's answer is.
- `apps/web/src/machine/reportShapes.ts`: `tracked` accepted when absent, refused when not a list.
- `apps/web/src/machine/machine.css`.
- Tests: `apps/web/__tests__/machine/DecisionsPanel.test.tsx`, the `decisionsList` and overview tests.

#### Deliverables

- [ ] The group on the landing page, with counts unchanged by it
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Track moves a row to the collapsed group and every count on the page drops by one, with no reload.
- [ ] The menu keeps a workspace that has only a tracked request, with a count of 0, and narrows the group.
- [ ] A request only tracked does not open the lone row, and does not appear in Overview.

#### Test Plan

Component tests over a fixture of two workspaces; the list functions on their own for every count.

### Phase 6: Browser acceptance on a scratch Tower, with screenshots

**Dependencies**: Phases 1 to 5

#### Objective

The owner's path, run for real, at phone width first and then on a desktop.

#### Files to Create / Modify

- `AF/__tests__/e2e/spec-2299-track.test.ts`, with the stand-in `main` of `spec-2269-requests.test.ts`
  (shared helpers moved to a helper file only if both suites need the same code).
- `AF/__tests__/e2e/spec-2299-manager-line.test.ts`: a press with the stub Machine Manager stopped, the
  line held, then the stub started and given it.
- `packages/codev/playwright.config.ts`, `playwright.decisions.config.ts`: a name for the first suite,
  ignored by the default config and run by the Decisions one; the second matched by the name the Machine
  Manager config runs (`MACHINE_MANAGER_SUITE`). `dashboard-e2e.yml` runs both configs already.
- `codev/reviews/2299-attention-track-a-request-besi/`: screenshots.

#### Deliverables

- [ ] The suite, passing locally and on the branch's dispatched run
- [ ] Screenshots, phone first: the button, the collapsed group, the opened group

#### Acceptance Criteria

- [ ] The spec's browser scenarios 18 to 20 pass at both widths.

#### Test Plan

Landing page: send, answer, Track; the count drops, the group is collapsed with 1, and the scratch
database's inbox holds the line; open it, reply from it, answer again; the request is back, marked; Track
again; Done from the group. Then the same from a workspace's tab. This config's Tower has its Machine
Manager off, so here the line is asserted held. Its delivery is the second suite's, under
`playwright.machine-manager.config.ts`, whose Tower runs the stub Machine Manager in folders of its own;
it also runs the command in the delivered line from a directory in no workspace, against that Tower.

Run only while the machine's 1-minute load is under 30, with both folders in a scratch directory, a port
of its own and no IDE. Afterwards nothing is left running.

## What the PR says

Checked item by item before the `pr` gate: where this meets #2294 (page groups, migration number), #2295
(counts read `open` only) and #2296 (its "tracked" and "no longer tracked" lines beside this one's, and
the same role file); the migration number taken; every addition to the shared views package, by name
(host member, exports, route, fields, no new refusal code); that a running Machine Manager gets the role
section only with a new conversation, the owner's decision; the weak spot in how the owner is told; the
dispatched runs.

## Every criterion and its test

| Criterion (spec) | Test |
|---|---|
| Track moves the request, the count drops, one `TRACK` line, no reload; landing page and tab | `e2e/spec-2299-track.test.ts` |
| Opened group: title, folded thread, reply box, Done | same; `DecisionsView.requests.test.tsx`; `DecisionsPanel.test.tsx` |
| A new answer brings it back, marked; Track again | same; `attention-thread.test.ts` |
| Done on a tracked request: one `DONE` line; never tracked: none | `decisions-requests.test.ts`; e2e |
| In no waiting count | `attention-thread.test.ts`; `tower-routes.test.ts` (overview, machine); `DecisionsPanel.test.tsx` |
| Reply on a tracked request leaves it tracked | `attention-thread.test.ts`; e2e |
| An answer the page did not have; a folded thread with superseded answers | `attention-thread.test.ts`; `DecisionsView.requests.test.tsx` |
| Repeat records and sends nothing | `decisions-requests.test.ts` |
| Empty prompt at once; none running held, then delivered; no notice to an architect | `spec-2041-mailbox-machine-scope.test.ts`; `e2e/spec-2299-manager-line.test.ts` |
| Frame | `message-format.test.ts`, `tower-routes.test.ts` |
| The line's command works as printed | `attention-cli.test.ts`; `e2e/spec-2299-manager-line.test.ts` |
| `track`, `requests`, `tracked`, `show --workspace` | `attention-cli.test.ts` |
| Role section | `spec-2299-machine-manager-role.test.ts` |
| Existing host and older Tower unchanged | `decisions-api.test.ts`; `verify-workspace-views.mjs`; `DecisionsView.requests.test.tsx` |
| Removal deletes rows | `spec-2041-purge-route.test.ts` |
| New route needs the key | `tower-routes.test.ts` |
| Malformed `answers`; workspace stopped | `decisions-requests.test.ts`; `tower-routes.test.ts` |
| Screenshots; `dashboard-e2e.yml` | review folder; the run named in the PR |

## Build, packaging and CI

No new package, dependency, entry point or lock file change. `pnpm build` already copies the skeleton and
the shared views into the published package. CI's unit suites and `dashboard-e2e.yml` run everything
above. The change touches stored paths (canonicalization), so `windows.yml` is dispatched on the branch
too; what #2298 reports failing on main is named apart from anything new.

**Cost:** no new poll or request. One grouped query more per workspace read. It is timed once
on a scratch database, with a throwaway script that is not committed, and the figure goes in the review.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Main takes migration 33 first | Medium | Low | Merge main before the PR, take the next free number, say so in the PR. The migration-number test fails a duplicate. |
| #2294 or #2295 lands on the same page files | High | Medium | The group is its own component and list; `open` keeps its meaning. Merge main before Phase 4 and again before the PR. |
| A test fake of `ThreadPorts` is missed | Low | Low | The new member is required by its type, so the build finds each. |
| The held-mail rule hides an agent's own held mail | Low | Medium | It skips rows by their sender, and a test holds both kinds for one recipient. |
| Skill hash history made wrongly | Medium | Low | Generated by the script its header names; its own test checks it. |
| The machine's load stops a heavy run | High | Low | Focused tests while it is high; full suites when it is under 30, and in CI. |

## Documentation Updates

`docs/workspace-views.md`, the decision protocol, the command reference, the `afx` skill copies, the
architect's and Machine Manager's roles, `codev/resources/arch.md`. Any lesson goes in
`codev/resources/lessons-learned.md` at review.
