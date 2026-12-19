# Plan: Attention: put an open item on ice

**Specification**: [codev/specs/2496-attention-the-owner-can-put-an.md](../specs/2496-attention-the-owner-can-put-an.md)

## Executive Summary

The spec's Approach 1: an ice record per park in a new table `attention_item_ice` (migration v39), tied
to the item's stay in the Attention log (`attention_item`, Spec 2303). The log's writer (`recordList`)
ends a leaving or newly ruled stay's open record in its own transaction. "On ice now" is derived from
the record, the stay, the word and the clock. A 5 s sweep claims the dated return's one `OFF ICE` line.
Items on ice stay in `items` and carry `onIce`. Every waiting count goes through one predicate per side:
`unruledCount` in Tower, `isWaiting` in the views.

The work is built bottom-up: storage, then Tower's routes and reads, then the Machine Manager's changes,
then the CLI, then the views, then docs and the browser run. Each phase is a commit and is tested alone.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "storage", "title": "Ice storage, migration v39 and the log hooks"},
    {"id": "tower", "title": "Tower routes, lines, and the reads and counts"},
    {"id": "sweep", "title": "The dated-return sweep"},
    {"id": "manager", "title": "Machine Manager changes: iced rides, thawed wakes"},
    {"id": "cli", "title": "afx attention ice/unice, show, history and afx machine"},
    {"id": "views", "title": "The card action, the On ice list and the batch control in both pages"},
    {"id": "docs_e2e", "title": "Docs in both trees and the browser run at phone and desktop width"}
  ]
}
```

## Phase Breakdown

### Phase 1: Ice storage, migration v39 and the log hooks

**Dependencies**: None

#### Objective

Persist ice records and the rules of "on ice now", with closing and ruling ending them atomically.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/db/schema.ts`: `ATTENTION_ICE_SCHEMA` (the table and partial unique index
  in the spec), embedded in `GLOBAL_SCHEMA` after `ATTENTION_LOG_SCHEMA`.
- `packages/codev/src/agent-farm/db/migrations.ts`: v39, one transaction with its marker.
- `packages/codev/src/agent-farm/db/types.ts`: `DbAttentionItemIce`, `IceEndedBy`.
- `packages/codev/src/agent-farm/db/attention-ice.ts` (new): every read and write of the table:
  - `openStayOf(db, workspacePath, itemId)`: the open stay row id, or null (none, or more than one).
  - `iceItems(db, { workspacePath, ids, until, now }, save)`: one immediate transaction in two steps.
    **Preflight**, with no write: every id has exactly one open stay, else the call returns
    `{ unsettled: id }` and writes nothing. **Write**: per id, claim an open record whose date has come
    (end `date`, `save` its `OFF ICE`), skip one on ice now, insert the new record; then `save` the
    `ON ICE` lines grouped per architect. A `save` that throws rolls the whole transaction back, so the
    batch is all or nothing. Returns per id `recorded | already`.
  - `uniceItems(db, …, save)`: end open records `owner`, at most once (`UPDATE … WHERE ended_at IS NULL`).
  - `endAnswered(db, …, save)`: the rule route's claim (`answered`).
  - `dueIce(db, now)` and `claimDueIce(db, record, now, save)`: for the sweep.
  - `iceNow(db, workspacePath, now)`: `Map<itemId, { since, until }>` for open stays with an open record
    whose date has not come (one indexed query, joining `attention_item`). An id with more than one open
    stay (the same id twice under `## Open`) is left out: none of its items shows on ice, and its record
    stays until the duplicate is resolved (`itemEntries` compares such items as one, so `iced` is
    absent for them too).
  - `icePeriods(db, stayIds)`: every record of the stays, for `show` and `history`.
- `packages/codev/src/agent-farm/db/attention-log.ts`: in `recordList`, step 5 (leave) ends the stay's
  open record `closed`; step 4 (a new non-empty ruling) ends it `answered`. Both in its transaction. A
  reopened stay's records stay ended.
- `packages/types/src/api.ts`: `ItemOnIce`, `DecisionItem.onIce?`, `DecisionsIceBody`,
  `DecisionsUniceBody`, `IcePeriod` (`since`, `until`, `endedAt`, `endedBy`), `DecisionThread.ice?`,
  `'item-unsettled'` in `DecisionsRefusalCode`, with its status (409) in the exhaustive
  `DECISIONS_REFUSAL_STATUS` record in the same commit, so the phase builds alone.
  `packages/types/src/peer-reads.ts`:
  `PeerDecisionItem.onIce?`. Exported from `index.ts`.

#### Deliverables

- [ ] Table, migration, store module, log hooks, wire types.
- [ ] Tests: `packages/codev/src/agent-farm/__tests__/spec-2496-migration-v39.test.ts` (fresh and
      existing database; marker; no other table touched) and `attention-ice.test.ts` (every rule in spec
      test scenarios 1–5: repeat, claim-then-park, unice once, close ends `closed`, reopened stay not on
      ice, new stay not on ice, hand-written word ends `answered`, edit keeps it, due list skips ended,
      `iceNow` drops past-date records and duplicated ids, a valid id then an unsettled id writes nothing,
      a `save` that throws on the last line writes nothing). Removal (`workspace-removal`'s move of
      `attention_item` to the removed key) and path canonicalization leave the records attached to their
      stays: one test each, since the table references stays by id and needs no move. Export/import: a
      test that the archive's `attention` part is unchanged (ice is not carried, as the spec says). `peer-storage-migration.test.ts` passes (one number per step).

#### Acceptance Criteria

- [ ] `npm run build` and unit tests pass; the migration test proves v39 on both databases.

#### Test Plan

Unit, on in-memory `better-sqlite3` databases built by `GLOBAL_SCHEMA` and by the migration chain, as the
existing migration tests do.

### Phase 2: Tower routes, lines, dated-return sweep and the reads and counts

**Dependencies**: Phase 1

#### Objective

The owner's presses reach Tower, the architect is told once each way, and every Tower-side read and
count knows ice.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/decisions/routes.ts`: `handleDecisionsIce`,
  `handleDecisionsUnice` (validation, `openItem` for each id, `already-ruled`, `item-unsettled`, all or
  nothing, response `{ ok, document }` via `documentForPage`, delivery after the response).
  `handleDecisionsRule`: **after the splice is written and before `threads.log?.ruled(...)`** (which runs
  `recordList`, whose Phase 1 hook would end the record silently), `endAnswered` claims the record and
  saves its `OFF ICE …: answered by the owner` line in one transaction; the line is offered after the
  response. The log's hook then finds the record ended and does nothing. A route-level test pins this
  order.
- `packages/codev/src/agent-farm/servers/decisions/ice-lines.ts` (new): `onIceLine`, `offIceLine`,
  grouping per architect by `questionRecipient`, and `enqueueIceLine(db, workspacePath, to, body)`, the
  one writer of these lines: the same save as a question from the tab
  (`saveTabMessage` in `tower-routes.ts`, sender `DECISIONS_TAB_SENDER`, which renders the
  `[USER via Attention tab → <architect>]` frame), with no reply command. The routes reach it through
  `ThreadPorts.saveMessage`/`deliverMessage`; the sweep through the same save, injected. The routes and the Phase 3 sweep both use it.
- `packages/codev/src/agent-farm/servers/decisions/thread.ts`: `withItemThreads` lays `onIce` (from
  `iceNow`) on each item (`null` when not on ice; never on a ruled item) and folds it into `version`.
  The thread read gains `ice` periods.
- `packages/codev/src/agent-farm/servers/tower-routes.ts`: `POST decisions/ice` and `POST
  decisions/unice` in `DECISIONS_ROUTES` with new kinds `ice` and `unice`, each with its own
  workspace-stopped words ("… so nothing was put on ice" / "… so nothing was brought back"), and in the
  dispatcher. The key and tunnel rules are those of `rule`.
- `packages/codev/src/agent-farm/servers/machine-decisions.ts`: `unruledCount(open, iced)` leaves items
  on ice out; `overviewAttention`, `machineWorkspaceDecisions` and `towerWorkspaceAttention` pass the
  workspace's `iceNow`; `servers/machine-status.ts` (the caller of `machineWorkspaceDecisions` for
  `GET /api/machine`, `openDecisions`) passes it too, through a new `iceNow` source beside
  `requestCounts`; `readPeerAttention` (`db/attention-log.ts`) and `AttentionLogRecord`
  (`peer/reads.ts`) carry `onIce`, and the peer read sets `PeerDecisionItem.onIce` where it has a record.
- `packages/codev/src/agent-farm/servers/attention/comparer.ts`: its waiting line and
  `fileEntries` count with ice.
- `packages/codev/src/agent-farm/servers/attention-history.ts`: each item's `ice` periods.
- `packages/sdk/src/tower-client.ts`: `iceDecisionItems`, `uniceDecisionItems`.

#### Deliverables

- [ ] Routes, lines, reads, counts, SDK.
- [ ] Tests: `decisions-ice-routes.test.ts` (each refusal, all-or-nothing batch, repeat, one message per
      architect, no-recipient, save failure fails the press, delivery after the response, rule route's
      OFF ICE sent although the log runs after it; the stopped-workspace words), additions to the
      existing machine-decisions, machine-status, overview and peer-read tests (`onIce` present, counts
      lower, older read unchanged), and `tower-client.decisions.test.ts` for the SDK calls.

#### Acceptance Criteria

- [ ] Every Tower count in spec success criterion "attention.waiting, openDecisions…" leaves items on ice
      out, tested; build and tests pass.

#### Test Plan

Unit with the routes' existing fakes (`ThreadPorts`) and a scratch database; the sweep with an injected
clock.

### Phase 3: The dated-return sweep

**Dependencies**: Phase 2

#### Objective

A dated park returns by itself, with its one `OFF ICE` line.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/attention/ice-due.ts` (new): `sweepIceDue`/`startIceDue`, on the
  pattern of `followup-due.ts` (running workspaces only, copies awaiting cutover skipped, claim and line
  in one transaction), but writing its line through `ice-lines.ts`'s `enqueueIceLine` (the owner's
  sender and frame), not `formatAttentionChangesMessage`. Started beside `startFollowupDue` in
  `tower-server.ts`, after reconcile, and stopped with it.

#### Deliverables

- [ ] The sweep and its start.
- [ ] Tests: `attention-ice-due.test.ts` (running only, copies skipped, once, after a restart, a race
      with unice gives one line, a record closed before its date is never claimed, the frame).

#### Acceptance Criteria

- [ ] Build and tests pass.

#### Test Plan

Unit with an injected clock and a scratch database.

### Phase 4: Machine Manager changes: iced rides, thawed wakes

**Dependencies**: Phase 2

#### Objective

The Machine Manager is not woken for a park and is woken for a return.

#### Files to Create / Modify

- `servers/attention/snapshot.ts`: `AttentionState.iced?`; `itemEntries` takes the ice map; `waits` false
  on ice.
- `servers/attention/compare.ts`: `iced` (detail: until ISO or null) and `thawed` changes.
- `servers/attention/wake.ts`: `thawed` wakes as `waiting` when the item waits as last compared.
- `servers/attention/message.ts`: the words of each ("the person put it on ice until …", "back from
  ice").
- `db/types.ts`: `AttentionWhat` gains `iced`, `thawed`.
- `codev-skeleton/roles/machine-manager.md`: one sentence in the waking section: an item on ice was parked
  by the owner; do not raise it until it is back. The role has no copy in `codev/roles/` (it resolves
  from the package skeleton, as Spec 2299 found), so there is no second tree to change.

#### Deliverables

- [ ] The changes and their words.
- [ ] Tests: additions to the compare, wake and message tests (iced rides as `ALSO`; thawed wakes as
      `WAITING`; filed-then-iced does not wake; closed while on ice is `closed` only; ruled is
      `ruled`/`worded` only) and the role test (the sentence is there, no "never", no digits, CRLF-safe).

#### Acceptance Criteria

- [ ] Spec criterion "The Machine Manager is not woken…" holds in unit tests; build and tests pass.

#### Test Plan

Unit, pure functions with fixed clocks, as the existing tests do.

### Phase 5: afx attention ice/unice, show, history and afx machine

**Dependencies**: Phase 2

#### Objective

Someone acting on the owner's word can park and bring back from a terminal, and the CLI reads show ice.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/cli.ts`: `attention ice <ids...> [--until <date>]
  [--a-human-explicitly-approved-this]` (refused without the flag, before any call) and `attention unice
  <ids...>`.
- `packages/codev/src/agent-farm/commands/attention.ts`: `attentionIce`, `attentionUnice`, `--until`
  parsing (`YYYY-MM-DD` local midnight, or an ISO instant with zone; future only), the On ice lines in
  `renderThread`/`attentionShow`.
- `packages/codev/src/agent-farm/commands/attention-history.ts`: "Was on ice" lines and `--json` `ice`.
- `packages/codev/src/agent-farm/commands/machine-render.ts`: `renderMachineDecisions` counts without
  items on ice and lists them under "On ice".

#### Deliverables

- [ ] The commands and renders.
- [ ] Tests: additions to `attention-cli.test.ts` (flag refusal, `--until` forms and refusals, already on
      ice, not on ice, older Tower), render tests for show/history/machine with and without `onIce`.

#### Acceptance Criteria

- [ ] Spec criterion on the CLI holds; build and tests pass.

#### Test Plan

Unit with the SDK client mocked, as the existing CLI tests do.

### Phase 6: The card action, the On ice list and the batch control in both pages

**Dependencies**: Phase 2

#### Objective

The owner parks, lists, answers and brings back from the page, at phone and desktop width.

#### Files to Create / Modify

- `packages/workspace-views/src/components/decisions/kinds.ts`: `isWaiting` excludes `onIce`;
  `isOnIce`. `isWaiting` is for counts and grouping only: `DecisionCard`'s `asks`/`askUnder` keep testing
  `currentRuling === ''`, so a card on ice can still be asked about and answered.
- `packages/workspace-views/src/host.ts`: optional `iceItems`, `uniceItems`.
- `packages/workspace-views/src/components/decisions/rulingState.ts`: in-flight state and the two
  handlers (apply the returned document, show a refusal on the card).
- `packages/workspace-views/src/components/decisions/DecisionCard.tsx`: Put on ice and until… (date field
  in place), or Bring back on a card on ice; only with the host members and `onIce !== undefined`.
- `packages/workspace-views/src/components/decisions/OnIce.tsx` (new): the collapsed group, its rows
  (title, since, until, Bring back) opening to the card; and `IceManyForm`, the batch choices (all, or one
  architect's, with counts; until I say or a date; Put on ice, Cancel) without a frame.
- `packages/workspace-views/src/components/DecisionsView.tsx`: items on ice out of the kind groups and
  into the On ice group above Tracking; the batch control above the groups (in place); "Nothing needs
  your attention." with only items on ice.
- `packages/workspace-views/src/index.ts`: exports; `styles.css`: the group and the date field.
- `apps/web/src/lib/decisionsHost.ts` and the dashboard host: `iceItems`/`uniceItems`.
- `apps/web/src/machine/decisionsList.ts`: rows on ice in a list of their own (`iced`), in the open list's
  order, narrowed by the menu, counted nowhere.
- `apps/web/src/machine/DecisionsPanel.tsx`: the On ice group above Tracking; the Put on ice… control in
  the header, its `IceManyForm` inside the shared `AlertDialog` with the shared `Button`s
  (`apps/web/src/ui`), asking which workspace first when the menu shows all.
- `docs/workspace-views.md`: host members, `onIce`, `isOnIce`.

#### Deliverables

- [ ] The views and both pages.
- [ ] Tests: workspace-views unit tests (card action shown only with host and field; in flight; refusal;
      group absent/collapsed/counted; Bring back; answering from it; batch choices; `isWaiting`; an unsent
      ruling draft and an unsent question survive the card moving into and out of On ice), web
      tests for `decisionsList` and the panel (rows on ice, menu, counts, dialog). An existing host
      without the members compiles (a type test).

#### Acceptance Criteria

- [ ] Build (including `apps/web` and `workspace-views`) and tests pass; no count in either page counts
      an item on ice.

#### Test Plan

Unit with Testing Library and jsdom, as the existing views tests do.

### Phase 7: Docs in both trees and the browser run

**Dependencies**: Phases 3, 4, 5, 6

#### Objective

Architects and the afx skill know ice; the owner's path is pressed through in a browser.

#### Files to Create / Modify

- `codev/resources/decision-protocol.md`, `codev-skeleton/resources/decision-protocol.md`: a section on
  ice (the two lines; the architect neither acts on nor withdraws an item on ice).
- `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md` and their `codev-skeleton/` copies:
  `afx attention ice/unice` in the `afx attention` section.
- `codev/resources/commands/agent-farm.md` and its skeleton copy.
- `codev/resources/arch.md`: `attention_item_ice` beside the Attention log.
- `packages/codev/src/agent-farm/__tests__/e2e/decisions-ice.test.ts` (new) on the decisions Playwright
  config (`playwright.decisions.config.ts`, a scratch Tower and a scratch decisions file, as
  `decisions-tab.test.ts` does): at 390 px then desktop: park from the card, the counts drop, the On ice
  group, Bring back, a near-dated park returns by itself, the batch, the inbox holds one `ON ICE` and one
  `OFF ICE` line. Screenshots into `codev/reviews/2496-attention-the-owner-can-put-an/`.

#### Deliverables

- [ ] Docs; the e2e test; screenshots.

#### Acceptance Criteria

- [ ] The e2e run passes on a scratch Tower; screenshots committed; the doc grep across both trees finds
      `afx attention ice` in every place `afx attention track` is.

#### Test Plan

The Playwright run; a manual press-through at 390 px and desktop on the scratch Tower (the architect's
ask), recorded in the thread.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| A count still counts items on ice | Medium | Medium | One predicate per side, and each count site named in Phases 2, 5 and 6 has a test with an item on ice. The raw `currentRuling === ''` checks that are not counts (the card's ask/answer, `parse.ts`'s `writable`, the routes' `already-ruled`, `logged-list.ts`) stay as they are. |
| Log hook changes `recordList`'s behaviour | Low | High | Only adds updates to the new table; the existing log tests run unchanged. |
| Migration number taken by a merge first | Medium | Low | Renumber on merging main; the migration-number test fails a duplicate. |
| Large panel file conflicts | Medium | Low | Merge main before the PR. |

## Documentation Updates

Decision protocol, afx skill and command reference (both trees), the Machine Manager role, `arch.md`,
`docs/workspace-views.md`.
