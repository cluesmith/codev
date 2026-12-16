# Plan: The coordinator question as something the owner presses on the Attention tab, also through Codev Cloud

**Specification**: [codev/specs/2388-the-coordinator-question-as-so.md](../specs/2388-the-coordinator-question-as-so.md)

## Executive Summary

The spec's Approach 1, with the architect's additions:

- **Where the question comes from.** It rides on this Tower's own `GET /api/machine/decisions` as
  `coordinatorQuestion`, built from the same function that decides the reminder.
- **Where it shows.** The Machine view's Attention panel draws it above everything else. The Attention
  count and the Overview take it from the same list.
- **How it is answered.** Through the existing `POST /api/peer/coordinator`. The route loses its tunnel
  refusal and gains the JSON and `CROSS_SITE` checks. It records which way each answer came (`cloud`,
  `page`, `command`), kept with the answer and in a history `afx peer log` shows.
- **What else changes.** The reminder names the Attention tab, the Peers panel's cloud note names the
  exception, and the docs and role texts in both trees name the page's buttons as a route no agent uses.

The work runs server first (storage, then the route, then the report), then the page, then the
headline path end to end with the docs. Each phase is one commit with its own tests. Every phase
except the last is checked by porch's `npm run build` and `npm test`. The last phase's end-to-end
test runs on demand, as the existing coordinator walkthrough does.

**Before each `porch done`**, porch runs the whole unit suite. Per the architect, a whole suite runs
only with the 5-minute load under 30, after one line to the architect and their "go". The web app's
own suite (`pnpm --filter @cluesmith/codev-web test`) and any e2e or Playwright run are asked for the
same way.

**Sequencing.** The issue says to take `main` when #2376 (PR #2387) and PR #2379 merge; both change
the Tower page and the web app.
- **Phases 1–3** change none of the files those PRs change, except `tower-routes.ts`, where PR #2379
  changes another function (the page's build stamp) and this plan only `handleMachineDecisions`.
- **The branch takes `origin/main`** (a merge, never a rebase) as soon as both have merged, whatever
  phase is under way.
- **Phase 4**, the page and the panel, starts only after that merge. If they have not merged when
  Phase 4 is next, the architect is told and decides whether it waits.

The spec's Constraints and Assumptions say the same.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "phase_1", "title": "The record of which way an answer came: storage"},
    {"id": "phase_2", "title": "The answer through Codev Cloud's address: the route, its record and the CLI"},
    {"id": "phase_3", "title": "The question in this Tower's Attention report"},
    {"id": "phase_4", "title": "The question on the Attention tab"},
    {"id": "phase_5", "title": "The headline path end to end, and the docs"}
  ]
}
```

## Phase Breakdown

### Phase 1: The record of which way an answer came: storage

**Dependencies**: None

#### Objective

Give every recorded answer a `via` and a history line. Storage only; nothing writes a `via` other than
`command` until Phase 2.

#### Files to Create / Modify

- `packages/types/src/api.ts`:
  - `PeerCoordinatorVia = 'command' | 'page' | 'cloud'`;
  - `PeerCoordinatorAnswerView.via: PeerCoordinatorVia | null`;
  - `PeerCoordinatorRequest.via?: 'page'`.

  The log's types come in Phase 2 with the route that fills them, so this phase builds on its own.
- `packages/types/src/index.ts`: `PeerCoordinatorVia` in the explicit re-export list.
- `packages/codev/src/agent-farm/db/schema.ts`:
  - `peer_settings` gains `coordinator_answer_via TEXT` (last, after `read_cursor_key`);
  - a new `PEER_COORDINATOR_ANSWERS_SCHEMA` (`peer_coordinator_answers`: `id`, `at`, `answer`, `via`,
    `registration`, an index on `at`), embedded in `PEER_SCHEMA` after
    `PEER_COORDINATOR_CHANGES_SCHEMA`.
- `packages/codev/src/agent-farm/db/migrations.ts`: `GLOBAL_CURRENT_VERSION` 36; migration v36, one
  transaction. It adds the column, gated on `PRAGMA table_info` as v27's columns are, and skips a
  partial database. It creates the table from its shared text and records marker 36. Log line: "Added
  the coordinator answers' record (Spec 2388)".
- `packages/codev/src/agent-farm/peer/store.ts`:
  - `PEER_COORDINATOR_VIAS`;
  - `CoordinatorAnswerRecord.via` (`null` for a row written before v36);
  - `writeCoordinatorAnswer(db, answer, registration, now, via)` writes `peer_settings` and inserts the
    history row; callers run it inside their transaction, as today;
  - `listCoordinatorAnswers(db, { since?, limit })`, newest first;
  - `prunePeerStorage` prunes the history with the coordinator's changes (`PeerPruneResult.coordinatorAnswers`).
  The latest answer in `peer_settings` is never pruned.
- `packages/codev/src/agent-farm/peer/consent.ts`: `answerUnder` returns `via`.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`: the three existing `writeCoordinatorAnswer`
  calls pass `'command'`. This is today's behaviour; Phase 2 derives the real value.
- Tests:
  - new `packages/codev/src/agent-farm/__tests__/spec-2388-migration-v36.test.ts`;
  - `peer-coordinator.test.ts` (store);
  - every migration test that names the steps after it gains v36's log line and table:
    `spec-2136-migration-v28`, `spec-2209-migration`, `spec-2225-migration-v31`, `spec-2269-migration-v32`,
    `spec-2299-migration-v33`, `spec-2303-migration`, `spec-2296-migration`, `peer-storage-migration`.
    Found by grepping for v35's log line. `spec-2296-migration`'s "is the newest step" becomes "is not
    the newest step: v36 follows it", as `spec-2303-migration`'s is.
  - `peer-storage-migration.test.ts`'s prune assertion (`toEqual` on `prunePeerStorage`'s result)
    gains `coordinatorAnswers`.

#### Deliverables

- [ ] Types, schema, migration v36, store functions
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] On a v35 database holding an answer, migration v36:
  - keeps the answer and the coordinator's changes as they were, the answer reading `via: null`;
  - adds an empty history table;
  - records marker 36 once;
  - changes nothing when run twice;
  - in a failed run, leaves no column, no table and no marker.
- [ ] A fresh install and a migrated database have the same peer tables after normalisation.
- [ ] `writeCoordinatorAnswer` with each `via` reads back through `readCoordinatorAnswer` and
  `listCoordinatorAnswers`. A `via` outside the set is refused.
- [ ] Pruning removes history rows older than the retention and keeps the latest answer.
- [ ] `npm run build` and `npm test` pass.

#### Test Plan

Unit: `spec-2388-migration-v36.test.ts`, driven through the real `runGlobalMigrations` against a database
built at v35, compared with `GLOBAL_SCHEMA`, as `spec-2299-migration-v33.test.ts` does. Store tests in
`peer-coordinator.test.ts` on a temporary database.

### Phase 2: The answer through Codev Cloud's address: the route, its record and the CLI

**Dependencies**: Phase 1

#### Objective

`POST /api/peer/coordinator` answers through Codev Cloud's address, refuses what is not JSON or not
same-origin, and records which way each answer came. `afx peer coordinator`, `afx peer log` and
Tower's log show the record. The reminder names the Attention tab.

#### Files to Create / Modify

- `packages/types/src/api.ts`:
  - `PeerCoordinatorAnswerLogView { at; answer; via }`;
  - `PeerLogResponse.coordinatorAnswers?: PeerCoordinatorAnswerLogView[]`, optional because an older
    Tower's log has none;
  - `packages/types/src/index.ts` re-exports `PeerCoordinatorAnswerLogView`.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`, `postCoordinator`:
  - **Removed**: the `isOverTunnel` refusal.
  - **Added, before the body is read**:
    - `415 UNSUPPORTED_MEDIA_TYPE` unless the `Content-Type` media type is `application/json` (case
      ignored, parameters allowed);
    - `403 CROSS_SITE` when `Sec-Fetch-Site` is present and is not `same-origin`.
  - **`via`**: `400 INVALID_PARAMS` when it is present and is not `'page'`. The value recorded is
    `cloud` when the request carries the tunnel mark, else `page` for `via: 'page'`, else `command`.
  - **Recording**: `allowCoordinator` and `denyCoordinator` pass `via` to `writeCoordinatorAnswer`. A
    role grant in `postGrants` records `command`.
  - **Tower's log lines** gain the way, before anything else the line says:
    - "Peer: a person allowed the account's coordinator (through Codev Cloud's address)";
    - "Peer: a person said no to the account's coordinator (through Codev Cloud's address); N grant(s)
      removed".

    The way reads "on this Tower's page" or "at this machine" for the other two.
  - **`getLog`** returns `coordinatorAnswers` for the unfiltered log only.
  - The header comment's list of tunnel-refused acts is updated.
- `packages/codev/src/agent-farm/peer/surfaces.ts`: `readLog` gains `coordinatorAnswers`, in the window
  the rows cover (since the oldest row shown when older rows exist, at most `limit`); none with
  `peerTowerId`.
- `packages/codev/src/agent-farm/peer/coordinator-words.ts` (pure):
  - `coordinatorReminderText`'s second line becomes "A person allows it on the Attention tab of this
    Tower's page, or with: afx peer coordinator allow";
  - `answerViaWords(via)` gives "through Codev Cloud's address", "on this Tower's page at its own
    address" and "at this machine, with the command".
- `packages/codev/src/agent-farm/commands/peer.ts`:
  - `answerLine` ends with the way when it is known: "A person allowed it at <time>, through Codev
    Cloud's address." It is unchanged for an answer recorded before v36 (`via: null`);
  - `coordinatorAnswerLine`, one starred line per answer, as a change of coordinator has:
    - "a person allowed the account's coordinator, <way>";
    - "a person said no to the account's coordinator, <way>";
    - "a person chose what the account's coordinator may do (afx peer grant --coordinator), at this
      machine", for a role grant's answer;
  - `interleavedLog` merges entries, changes and answers by time, newest first (an entry above a starred
    line at the same moment, as today).
- `packages/codev/src/agent-farm/lib/tunnel-client.ts`: the `isOverTunnel` comment no longer lists the
  coordinator answer among the refusing routes.
- Tests:
  - `peer-commands.test.ts`: the route, through its existing harness. The old tunnel-refusal assertion
    for this route is flipped. Every scenario 1–6b of the spec is covered.
  - `peer-routes-wiring.test.ts`: through Tower's real `handleRequest`, the table of every other act
    still refused through the tunnel, and this answer admitted through it.
  - `peer-coordinator.test.ts`: the log lines.
  - Pinned texts updated: `doctor.test.ts`, `coordinator-consent.test.ts`, `peer-panel-template.test.ts`,
    `peer-connect.e2e.test.ts`, `peer-coordinator-walkthrough.e2e.test.ts`, `e2e/peers-panel.test.ts`.
    Found by grepping for the old reminder line and Tower's log line.

#### Deliverables

- [ ] The route's changes, the record written, the CLI's lines, the reminder's words
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Through the tunnel with the human marker:
  - allow turns the switch on, adds the bundle under the registration and records `allow`/`cloud`, in
    one transaction;
  - deny removes the role's grants and records `deny`/`cloud`.
  (`peer-commands.test.ts`, "Spec 2388: through Codev Cloud's address")
- [ ] Through the tunnel, each refusal (`NOT_CONNECTED`, `NO_COORDINATOR` ×2, `REGISTRATION_CHANGED`
  ×2) answers as it does locally and writes nothing.
- [ ] Without the human marker, locally and through the tunnel: allow is `403 HUMAN_APPROVAL_REQUIRED`
  and writes nothing; deny records no answer and the reminder stays.
- [ ] `text/plain` is `415` and writes nothing; `application/json; charset=utf-8` is admitted.
  `Sec-Fetch-Site` `cross-site` and `same-site` are `403 CROSS_SITE` and write nothing; `same-origin`
  and absent are admitted. A test each.
- [ ] `via`:
  - the tunnel mark gives `cloud` whatever the body says;
  - `via: 'page'` without the mark gives `page`;
  - neither gives `command`;
  - any other `via` is `400`;
  - a role grant gives `command`.
- [ ] `GET /api/peer/coordinator` carries `answer.via`. `GET /api/peer/log` carries
  `coordinatorAnswers`, and none with `?tower=`.
- [ ] Two answers at once (the spec's scenario 20): two allows sent together through the tunnel are each
  answered by Tower in turn, each 200. The grants are the bundle once, and the history has two lines. A
  read of the coordinator afterwards carries no reminder.
- [ ] Through the real dispatch, these still answer their refusal through the tunnel: switch on, grant
  to a Tower, grant to the role, inbox release, notification send, machine-wide Attention history,
  workspace import, cutover, shutdown. The same dispatch admits this answer through it.
- [ ] `afx peer coordinator`, `afx peer log`, `afx tower status`, `afx peer list` and `codev doctor` show
  the new words. The Peers panel still renders the command in its code face.
- [ ] `npm run build` and `npm test` pass.

#### Test Plan

Unit and integration over HTTP:

- the peer route harness in `peer-commands.test.ts`: real handlers, temporary database, a stub cloud;
- Tower's real dispatch in `peer-routes-wiring.test.ts`: an in-memory database, the standard
  tower-routes stubs, a loopback port.

Nothing reaches the live Tower or a real cloud.

### Phase 3: The question in this Tower's Attention report

**Dependencies**: Phase 2

#### Objective

`GET /api/machine/decisions` carries `coordinatorQuestion` for this Tower's own page, exactly when the
reminder shows, and never in what a peer reads.

#### Files to Create / Modify

- `packages/types/src/machine-reads.ts`:
  - `MachineCoordinatorQuestion { name; towerId; registration: PeerRegistrationView; remoteMessaging }`;
  - `MachineDecisionsReport.coordinatorQuestion?: MachineCoordinatorQuestion | null`, documented as
    this Tower's own read only and absent from an older Tower;
  - `packages/types/src/index.ts` re-exports `MachineCoordinatorQuestion`.
- `packages/codev/src/agent-farm/peer/consent.ts`: `coordinatorQuestion(view: PeerCoordinatorResponse)`.
  It returns the question when `view.reminder !== null` and the coordinator is `named`, else `null`.
  The condition stays in one place.
- `packages/codev/src/agent-farm/servers/machine-decisions.ts`: `withCoordinatorQuestion(report,
  question)`, an overlay like `withMachineStuck`.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `handleMachineDecisions` takes the route
  context and lays the question over its report, from `coordinatorView` with `peerRouteDeps(ctx)`'s
  database, world, registration and own name. `coordinatorView` reads only the database and makes no
  cloud call. The peer read's source (`towerPeerReadSources().decisions`) is unchanged.
- `apps/web/src/machine/reportShapes.ts`: the report's shape accepts the optional field.
- Tests:
  - new `packages/codev/src/agent-farm/__tests__/spec-2388-question-report.test.ts`;
  - `apps/web/__tests__/machine/reportShapes.test.ts`.
  - Updated, because they pin the report's keys:
    - `machine-decisions.test.ts`: the `REPORT_FIELDS` check's `Exclude` adds `coordinatorQuestion`,
      without which the build fails;
    - `tower-routes.test.ts`: the page's own read's exact key list gains `coordinatorQuestion`, `null`
      with no registration;
    - `packages/types/type-tests/stuck.type-test.ts`: a report without `coordinatorQuestion`, as an
      older Tower answers, still type-checks.

#### Deliverables

- [ ] The type, the builder, the overlay, the route wiring, the shape
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] The question is set when a coordinator other than this Tower is named and no answer is recorded
  under the registration held.
- [ ] It is `null`:
  - with none named, this Tower named or the cloud not saying;
  - with no registration;
  - after an answer of each kind.
  It is set again under a new registration.
- [ ] It carries the switch's state.
- [ ] A peer's `decisions` read of this Tower carries no `coordinatorQuestion`, held through the
  projection.
- [ ] The web shape accepts a report with the field, without it, and with `null`, and refuses a
  malformed one.
- [ ] `npm run build` and `npm test` pass; the web suite passes.

#### Test Plan

Unit: the builder and overlay on a temporary database (`spec-2388-question-report.test.ts`). The route
through the real dispatch with the tower-routes harness. The peer projection through `buildRead`. The
web shape in `reportShapes.test.ts`.

### Phase 4: The question on the Attention tab

**Dependencies**: Phase 3; `origin/main` merged after #2376 and PR #2379 (see Sequencing)

#### Objective

The owner sees the question on the Attention tab and answers it, at the Tower's own address and under
Codev Cloud's prefix, phone first. The count and the Overview include it, and the Peers panel's cloud
note names the exception.

#### Files to Create / Modify

- `apps/web/src/machine/coordinatorQuestion.ts` (pure):
  - the question's words, the confirming words (the switch sentence only while off) and the line
    texts;
  - the request body `{ answer, registration, humanApproved: true, via: 'page' }`, built only here.
- `apps/web/src/machine/CoordinatorQuestion.tsx`: the block.
  - Allow… and Deny; Allow… swaps in the confirming words with "Allow <name>" and Cancel.
  - Focus: Allow… moves it to Cancel, and Cancel returns it to Allow….
  - While an answer is sent: disabled buttons and "Allowing…" / "Saying no…".
  - The line under the question: a polite live region, a refusal as an alert.
  - It carries `data-row-key` so the Overview's landing finds it.
- `apps/web/src/lib/api.ts`: `postCoordinatorAnswer(endpoint: DecisionsEndpoint, body)`, the same
  endpoint (`base`, `authHeaders`) every other post of the Machine view takes. It posts JSON to
  `<base>api/peer/coordinator` and returns the answer, Tower's refusal (`error`, `message`) or a
  transport failure; it never throws.
- `apps/web/src/machine/decisionsList.ts`:
  - `MachineDecisionsList.coordinator`;
  - `COORDINATOR_ROW_KEY`, beside the list's other row keys, for the reveal;
  - `buildDecisionsList` takes it from the report;
  - `narrowDecisionsList` keeps it only for every workspace, as the Machine Manager's stuck row is kept;
  - `decisionsWaiting` counts it.
- `apps/web/src/machine/DecisionsPanel.tsx`:
  - the block first in the section, under the header and the not-found line, above the request form;
  - "Nothing needs your attention" not said while it shows;
  - after a successful answer the block stays hidden while the report's question names the
    registration just answered (server and Tower id), and `onRuled()` reads again at once. A read
    already in flight when the answer lands, carrying the question from before it, does not bring it
    back. A new registration's question shows;
  - the reveal takes `COORDINATOR_ROW_KEY`.
- `apps/web/src/machine/MachineView.tsx`: the label's count adds the question where it is summed from
  `/api/machine` (#2250's fallback), from the last decisions report.
- `apps/web/src/machine/overview.ts`, `OverviewView.tsx`: a `coordinator` line first in the Attention
  block (kind name "Coordinator"); the block is not empty while it shows.
- `apps/web/src/machine/machine.css`: the block's few rules, phone width first.
- `packages/codev/templates/tower.html`: one sentence in the Peers panel's note through Codev Cloud. It
  is the only change to the page's markup.
- Tests:
  - new `apps/web/__tests__/machine/CoordinatorQuestion.test.tsx`;
  - `DecisionsPanel.test.tsx`, `decisionsList.test.ts`, `overview.test.ts`, `MachineView.test.tsx`;
  - `packages/codev/src/agent-farm/__tests__/peer-panel-template.test.ts`;
  - new Playwright `packages/codev/src/agent-farm/__tests__/e2e/spec-2388-coordinator-question.test.ts`,
    added to `PEERS_SUITE` in `packages/codev/playwright.config.ts`.

#### Deliverables

- [ ] The block, its words, the post, the count, the Overview line, the Peers note
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] Component tests (`CoordinatorQuestion.test.tsx`, `DecisionsPanel.test.tsx`):
  - the block renders the name and words; absent or `null` renders nothing;
  - Cancel sends nothing;
  - "Allow <name>" and Deny each send exactly the body above, once;
  - nothing else on the page answers the question: a source test over `apps/web/src` finds the route
    named only in `lib/api.ts`'s `postCoordinatorAnswer`, called only from `CoordinatorQuestion.tsx`;
  - after a success, a report still carrying the question under the same registration shows nothing,
    and one under another registration shows the question;
  - focus moves as specified;
  - a refusal keeps the block with Tower's message;
  - a transport failure says the answer may not have been taken;
  - success hides it at once.
- [ ] The confirming words carry "This turns remote messaging on." only while the switch is off.
- [ ] The Attention label and header count it; the Overview lists it first and is not empty; the
  workspace menu narrowed to one workspace hides it.
- [ ] The Peers panel's note through Codev Cloud carries the sentence, and at the machine nothing new.
- [ ] Playwright, on the Peers suite's throwaway Tower through a prefix stand-in with the tunnel's mark,
  at 390 px then 1440 px. Route mocks supply the question in the report and Tower's answers to the
  post. This is the browser check CI runs; Phase 5's real-path run is on demand only. It takes no
  pictures (Phase 5's are of the real path).
  - the question, the confirming press and Cancel;
  - the request body as the page sent it;
  - a refusal line;
  - the question gone after a success;
  - the label's count and the Overview line.
- [ ] `npm run build` and `npm test` pass; the web suite passes; the Playwright test passes through
  `playwright.peers.config.ts`.

#### Test Plan

- Component tests in the web suite (vitest + jsdom, with `fetch` stubbed).
- Playwright through the Peers config, which refuses port 4100 and makes its own state, socket and home
  directories, plus a prefix stand-in started by the test. This is the suite CI's dashboard-e2e
  workflow runs.

### Phase 5: The headline path end to end, and the docs

**Dependencies**: Phase 4

#### Objective

The issue's trial-Tower path proven for real in a browser, with the pictures, and the docs and role
texts in both trees.

#### Files to Create / Modify

- New `packages/codev/src/agent-farm/__tests__/spec-2388-coordinator-question.e2e.test.ts`, on demand
  only (`vitest.e2e.config.ts`), like `peer-coordinator-walkthrough.e2e.test.ts`. Setup:
  - two scratch Towers and the stand-in relay (`startTwoTowers({ coordinator: 'a' })`);
  - a prefix stand-in in front of b with the tunnel's mark;
  - Chromium from the `playwright` library.

  It checks only what Phase 4's mocked suite cannot: a real report, a real answer through the tunnel,
  the grants it writes, and two Towers. The refusal lines, the count and the Overview stay Phase 4's.

  Steps:
  1. b's Attention tab under the prefix shows the question from b's real report, at 390 px and then
     1440 px. Allow… shows the confirming words.
  2. Two pages are open on b (the spec's scenario 20). "Allow mbp" is pressed on one. The question
     goes there at once and on the other at its next read. a's `machine` read of b, refused before,
     now answers.
  3. `afx peer coordinator` on b says "through Codev Cloud's address", and `afx peer log` has the line.
  4. b registers again and the question is back.
  5. Deny. The no is recorded and a's read is refused.

  When `SPEC_2388_PICTURES` names a folder, it saves step 1's question and confirming words at both
  widths there. The pictures are of the real path, not of a mock.
- `codev/reviews/2388-the-coordinator-question-as-so/` holds the four pictures from that run (phone
  first). The review document itself is written in the Review phase.
- Docs, both trees. The page's question and its two answers through Codev Cloud's address; the record
  of which way an answer came and what it does and does not prove (the spec's words); and the page's
  buttons named among the routes no agent uses.
  - `codev/resources/commands/agent-farm.md`, `codev-skeleton/resources/commands/agent-farm.md`;
  - the `afx` skill: `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
    `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`, kept
    identical;
  - the role texts: `codev/roles/builder.md`, `codev/roles/architect.md`,
    `codev-skeleton/roles/builder.md`, `codev-skeleton/roles/architect.md`;
  - the templates that state the rule: `codev/templates/CLAUDE.md`, `codev/templates/AGENTS.md`,
    `codev-skeleton/templates/CLAUDE.md`, `codev-skeleton/templates/AGENTS.md`, and the root
    `CLAUDE.md` / `AGENTS.md` twins, byte-identical.
- The thread (`codev/state/aspir-2388_thread.md`): what ran and what was seen.

#### Deliverables

- [ ] The end-to-end test and its pictures
- [ ] The docs and role texts in both trees
- [ ] Tests for this phase

#### Acceptance Criteria

- [ ] The e2e test passes on demand, and the four pictures exist on the branch.
- [ ] A repository-wide grep finds no doc, skill or role text that still says the coordinator question
  is answered only at the machine. Every text that lists the routes an agent never uses names the
  page's buttons. Nothing weakens the rule.
- [ ] The skill copies are identical, and the root `CLAUDE.md` and `AGENTS.md` are byte-identical.
- [ ] `npm run build` and `npm test` pass.

#### Test Plan

The on-demand e2e run, after the architect's "go" (load under 30). Builds first; never touches the live
Tower, a real registration or a real coordinator answer. Every Tower, database, socket folder and home
is the harness's scratch. A grep for each doc rule.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Migration v36 collides with a migration another branch lands first | Medium | Low | Check `origin/main`'s `GLOBAL_CURRENT_VERSION` before the PR; renumber the step, its test and the other tests' log lists if needed |
| Phase 4 conflicts with #2376 / PR #2379 | Medium | Low | Merge `origin/main` before Phase 4; keep `tower.html` to one sentence |
| A pinned text in a test is missed | Medium | Low | Grep for the old reminder line, Tower's old log line and the Peers note before each `porch done` |
| The e2e run is heavy | Medium | Low | On demand only, after the architect's "go"; one run |
| Chromium in the e2e test | Low | Low | The `playwright` library is already a dev dependency; the Chromium build is installed; no download |
| The architect's load rule delays phases | Medium | Low | Ask before each whole-suite run; work on the next phase's reading meanwhile |
| The page's read every 2 s now builds the coordinator's view, which also works out what the role may do (the registry's workspaces and architects, all in memory) | Low | Low | Timed once by hand in Phase 3, the read with and without it, written in the thread (no timing in a test, which would be flaky); if it shows, the question takes only the reminder's condition, which needs no registry read |

## Documentation Updates

- Command reference and the `afx` skill in both trees (Phase 5).
- The role texts and the agent-rule templates in both trees, and the root `CLAUDE.md` / `AGENTS.md`
  (Phase 5).
- `codev/resources/arch.md`: "Consent stays on the machine" is no longer true of the coordinator's yes.
  It is updated in the Review phase, routed as the review's Architecture Updates says, with the record
  and the tunnel-refusal list.
